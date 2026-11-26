/**
 * Where a customer's personal data lives and what the RODO tools do with it
 * (spec §10, §14). Every table that references users, vehicles or visits —
 * directly or through another table listed here — must have an entry:
 * tests/unit/rodo-policy.test.ts walks the schema and fails otherwise, so a
 * new table can't silently miss the export and the anonymisation.
 *
 * - `export`: the key under which exportCustomerData returns its rows (the
 *   integration test checks the key is there), or why it isn't exported.
 * - `anonymise`: what anonymise() does with the rows, or why they stay.
 */
export type PersonalDataPolicy = {
  export: string | { skip: string };
  anonymise: string;
};

export const PERSONAL_DATA: Record<string, PersonalDataPolicy> = {
  users: { export: "user", anonymise: "name „Klient usunięty”, e-mail, phone and photo removed, account deactivated" },
  customer_profiles: { export: "profile", anonymise: "company, NIP, billing address, VIP note, staff notes, contact person and preferences removed" },
  consents: { export: "consents", anonymise: "kept: append-only legal proof of what the customer agreed to" },
  auth_tokens: { export: { skip: "one-time sign-in secrets (hashes only)" }, anonymise: "deleted" },
  sessions: { export: { skip: "sign-in sessions (technical)" }, anonymise: "deleted" },
  push_subscriptions: { export: { skip: "device endpoints (technical)" }, anonymise: "deleted" },
  short_links: { export: { skip: "links inside messages (technical)" }, anonymise: "revoked" },
  outbound_messages: { export: "messages", anonymise: "recipient, subject and text removed; queued ones cancelled" },
  vehicles: { export: "vehicles", anonymise: "VIN, plate, nickname, staff notes and cover photo removed; make and model stay for the history" },
  vehicle_ownerships: { export: "ownerships", anonymise: "kept: periods without personal data beyond the id" },
  mileage_readings: { export: "mileageReadings", anonymise: "kept: car data" },
  vehicle_service_intervals: { export: { skip: "the workshop's service schedule for the car" }, anonymise: "kept: car data, no personal data" },
  recent_views: { export: { skip: "staff navigation history, not the customer's data" }, anonymise: "kept: holds only ids" },
  visits: { export: "visits", anonymise: "the customer's request text removed; records stay for tax and warranty" },
  visit_status_changes: { export: "statusChanges", anonymise: "kept: workshop records" },
  service_items: { export: "serviceItems", anonymise: "kept: workshop records (tax, warranty)" },
  recommendations: { export: "recommendations", anonymise: "staff call notes (declined reason) removed" },
  reminders: { export: "reminders", anonymise: "staff call notes removed" },
  reminder_notifications: { export: { skip: "engine decisions; the messages themselves are exported" }, anonymise: "kept: no personal data" },
  media_assets: { export: "media", anonymise: "deleted with their files" },
  progress_updates: { export: "progressUpdates", anonymise: "kept: workshop records; their media are deleted" },
  customer_requests: { export: "requests", anonymise: "contents, answer and outcome removed" },
  contact_logs: { export: "contactLogs", anonymise: "notes removed" },
  campaign_recipients: { export: { skip: "delivery rows per campaign run; the messages themselves are exported" }, anonymise: "kept: holds only ids" },
  event_rsvps: { export: "eventRsvps", anonymise: "deleted" },
  quotes: { export: "quotes", anonymise: "the customer's IP, device and note and the workshop's message removed; who, when and how stay as proof of approval" },
  appointments: { export: "appointments", anonymise: "descriptions and notes removed; bookings still ahead cancelled (bays freed)" },
};
