import { describe, expect, it, vi } from "vitest";
import { createTransport } from "nodemailer";
import { maskRecipient } from "@/server/messaging/providers";
import { smsapiProvider } from "@/server/messaging/smsapi";
import { smtpOptions, smtpProvider } from "@/server/messaging/smtp";

const SMTP_ENV = { SMTP_HOST: "smtp.example.test", SMTP_PORT: 587, SMTP_SECURE: "off", SMTP_USER: "biuro@example.test", SMTP_PASSWORD: "pw" } as const;

describe("SMTP e-mail provider", () => {
  it("connects with STARTTLS required on 587, implicit TLS on 465, and time limits", () => {
    expect(smtpOptions(SMTP_ENV)).toMatchObject({
      host: "smtp.example.test",
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: "biuro@example.test", pass: "pw" },
      connectionTimeout: 15_000,
      socketTimeout: 30_000,
    });
    expect(smtpOptions({ ...SMTP_ENV, SMTP_PORT: 465, SMTP_SECURE: "on" })).toMatchObject({ port: 465, secure: true, requireTLS: false });
    expect(smtpOptions({ ...SMTP_ENV, SMTP_USER: undefined }).auth).toBeUndefined();
  });

  it("sends from EMAIL_FROM with the reply-to, text and HTML", async () => {
    const sendMail = vi.fn(async () => ({ messageId: "<abc@example.test>" }));
    const provider = smtpProvider({ sendMail }, { from: "JKN Motors <biuro@example.test>", replyTo: "serwis@example.test" });
    const res = await provider.send({ to: "jan@example.test", subject: "Twoje auto jest gotowe", text: "Tekst", html: "<p>Tekst</p>" });
    expect(res).toEqual({ providerMessageId: "<abc@example.test>" });
    expect(sendMail).toHaveBeenCalledWith({
      from: "JKN Motors <biuro@example.test>",
      to: "jan@example.test",
      replyTo: "serwis@example.test",
      subject: "Twoje auto jest gotowe",
      text: "Tekst",
      html: "<p>Tekst</p>",
    });
    await provider.send({ to: "jan@example.test", subject: "S", text: "T", html: null });
    expect(sendMail).toHaveBeenLastCalledWith({ from: "JKN Motors <biuro@example.test>", to: "jan@example.test", replyTo: "serwis@example.test", subject: "S", text: "T" });
  });

  it("passes the server's refusal on (the worker retries, then falls back)", async () => {
    const provider = smtpProvider(
      { sendMail: async () => Promise.reject(new Error("Invalid login: 535 5.7.8 Authentication failed")) },
      { from: "biuro@example.test", replyTo: null },
    );
    await expect(provider.send({ to: "jan@example.test", subject: "S", text: "T" })).rejects.toThrow(/535/);
  });

  it("builds a real message with nodemailer", async () => {
    const provider = smtpProvider(createTransport({ jsonTransport: true }), { from: "JKN Motors <biuro@example.test>", replyTo: null });
    const res = await provider.send({ to: "jan@example.test", subject: "Zażółć", text: "Gęślą jaźń", html: "<p>Gęślą jaźń</p>" });
    expect(res.providerMessageId).toMatch(/^<.+@.+>$/);
  });
});

function smsapiResponse(body: unknown, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("SMSAPI.pl SMS provider", () => {
  it("posts the form SMSAPI expects with the token and returns its message id", async () => {
    const fetchStub = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      smsapiResponse({ count: 1, list: [{ id: "1460969715572091219", points: 0.16, number: "48600000101", status: "QUEUE", error: null }] }),
    );
    const provider = smsapiProvider({ token: "tok", url: "https://api.smsapi.pl/sms.do", test: false, fetch: fetchStub as unknown as typeof fetch });
    const res = await provider.send({ to: "+48600000101", body: "Twoje auto jest gotowe. Zażółć.", senderName: "JKN Motors" });
    expect(res).toEqual({ providerMessageId: "1460969715572091219" });
    const [url, init] = fetchStub.mock.calls[0];
    expect(url).toBe("https://api.smsapi.pl/sms.do");
    expect(init).toMatchObject({ method: "POST", headers: { Authorization: "Bearer tok", "Content-Type": "application/x-www-form-urlencoded" } });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
    const form = new URLSearchParams(String(init!.body));
    expect(Object.fromEntries(form)).toEqual({
      to: "48600000101",
      message: "Twoje auto jest gotowe. Zażółć.",
      from: "JKN Motors",
      encoding: "utf-8",
      format: "json",
    });
  });

  it("no sender name: SMSAPI's default; SMSAPI_TEST=on: test=1 (checked, not sent)", async () => {
    const fetchStub = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => smsapiResponse({ count: 1, list: [{ id: 7 }] }));
    const provider = smsapiProvider({ token: "tok", url: "https://api.smsapi.pl/sms.do", test: true, fetch: fetchStub as unknown as typeof fetch });
    expect(await provider.send({ to: "+48600000101", body: "Test", senderName: null })).toEqual({ providerMessageId: "7" });
    const form = new URLSearchParams(String(fetchStub.mock.calls[0][1]!.body));
    expect(form.get("from")).toBeNull();
    expect(form.get("test")).toBe("1");
  });

  it("throws SMSAPI's own message on an error", async () => {
    const fail = (body: unknown, status?: number) =>
      smsapiProvider({ token: "tok", url: "https://api.smsapi.pl/sms.do", test: false, fetch: (async () => smsapiResponse(body, status)) as unknown as typeof fetch });
    const msg = { to: "+48600000101", body: "Test", senderName: "JKN Motors" };
    await expect(fail({ invalid_numbers: [{ number: "48600000101" }], error: 13, message: "No correct phone numbers" }).send(msg)).rejects.toThrow(
      "SMSAPI 13: No correct phone numbers",
    );
    await expect(fail({ error: 101, message: "Authorization failed" }, 401).send(msg)).rejects.toThrow("SMSAPI 101: Authorization failed");
    await expect(fail({ error: 14, message: "Invalid sender name" }).send(msg)).rejects.toThrow(/Invalid sender name/);
    await expect(fail("<html>Bad gateway</html>", 502).send(msg)).rejects.toThrow(/SMSAPI HTTP 502/);
    await expect(fail({ count: 0, list: [] }).send(msg)).rejects.toThrow(/SMSAPI HTTP 200/);
  });
});

describe("log lines", () => {
  it("mask recipients", () => {
    expect(maskRecipient("+48600000101")).toBe("+48******101");
    expect(maskRecipient("jan.kowalski@example.test")).toBe("j***@example.test");
    expect(maskRecipient("push")).toBe("push");
  });
});
