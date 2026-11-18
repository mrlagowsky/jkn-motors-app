import { env, isLive } from "../env";

export type Channel = "sms" | "email" | "push";

/**
 * Whether a message on this channel can actually reach someone. In a live
 * install (production, DEMO_MODE off) the fake providers deliver nothing, so
 * their channels count as unavailable: messages aren't recorded as sent and
 * reminder steps aren't used up. Development, tests and demos treat the fake
 * providers as delivering.
 */
export function channelLive(channel: Channel): boolean {
  if (!isLive()) return true;
  const e = env();
  switch (channel) {
    case "sms":
      return e.SMS_PROVIDER !== "fake";
    case "email":
      return e.EMAIL_PROVIDER !== "fake";
    case "push":
      return e.PUSH_PROVIDER === "webpush" && !!e.VAPID_PUBLIC_KEY && !!e.VAPID_PRIVATE_KEY;
  }
}
