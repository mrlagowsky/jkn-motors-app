import type { SmsProvider } from "./providers";

/**
 * SMS through SMSAPI.pl (SMS_PROVIDER=smsapi): an EU provider with a data
 * processing agreement. One POST to sms.do per message, authorised with an
 * OAuth token (SMSAPI panel → API → Tokeny API). The sender name is the one
 * from Ustawienia → SMS; it must be registered in the SMSAPI panel.
 */

type SmsapiResponse = {
  count?: number;
  list?: { id?: string | number; error?: unknown }[];
  /** Set on failure: SMSAPI's error code and its message. */
  error?: number | string;
  message?: string;
};

export function smsapiProvider(opts: {
  token: string;
  url: string;
  /** SMSAPI checks the message without sending or charging it (SMSAPI_TEST=on). */
  test: boolean;
  /** For tests; the global fetch otherwise. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}): SmsProvider {
  return {
    async send(m) {
      const form = new URLSearchParams({
        // E.164 digits without the plus: 48600000101.
        to: m.to.replace(/\D/g, ""),
        message: m.body,
        encoding: "utf-8",
        format: "json",
      });
      if (m.senderName) form.set("from", m.senderName);
      if (opts.test) form.set("test", "1");
      const res = await (opts.fetch ?? fetch)(opts.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.token}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: form,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });
      const raw = await res.text();
      let data: SmsapiResponse | null = null;
      try {
        data = JSON.parse(raw) as SmsapiResponse;
      } catch {
        data = null;
      }
      if (data?.error != null) throw new Error(`SMSAPI ${data.error}: ${data.message ?? "unknown error"}`);
      const item = data?.list?.[0];
      if (item?.error) throw new Error(`SMSAPI: ${String(item.error)}`);
      if (!res.ok || item?.id == null) throw new Error(`SMSAPI HTTP ${res.status}: ${raw.slice(0, 200)}`);
      return { providerMessageId: String(item.id) };
    },
  };
}
