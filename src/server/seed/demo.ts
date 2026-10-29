import { and, eq, gte } from "drizzle-orm";
import { isOpenDay, parseSlotKey } from "@/lib/booking";
import { addDaysToDay, isWorkingDay, warsawDay, warsawTime } from "@/lib/calendar";
import type { SessionUser } from "../auth/sessions";
import { auditContext, type Actor } from "../authz/actor";
import { bookAppointment, bookingOptions } from "../booking/service";
import { now, setClock } from "../clock";
import { db } from "../db/client";
import { outboundMessages, serviceActions, users, vehicles } from "../db/schema";
import { sendQuote } from "../quotes/service";
import { createManualReminder } from "../reminders/service";
import { askQuestion, createAppointmentRequest } from "../requests/service";
import { getSettings, updateSettings } from "../settings/service";
import { createVehicle } from "../vehicles/service";
import { addItem, addRecommendation } from "../visits/items";
import {
  changeStatus,
  checkIn,
  handOver,
  recordQualityCheck,
  recordScopeApproval,
  setDiagnosisNoVideoReason,
  updateVisitDetails,
} from "../visits/service";
import { postProgressUpdate } from "../visits/updates";

/**
 * A small working workshop for demos (`npm run db:seed:demo`), built through
 * the same services the app uses, so every rule holds:
 * - Marcin, Porsche 911: last spring's service in the history; today in
 *   diagnosis with a quote waiting for him in the app.
 * - Ola, Ford Mustang (USA, miles): repair in progress, a progress update,
 *   extra work waiting in an additional quote; she asked a question.
 * - Tomasz, Mazda MX-5: renovation finished and checked — ready to hand over;
 *   he sent an appointment request.
 * - Ewa, BMW M3: booked online for the first free date; a reminder due.
 * Booking days and drop-off times are set to Mon–Fri 8:00 / 13:00 when the
 * admin hasn't set them ([BRAK] for the real workshop).
 */

const INTAKE = ["Pokrowce na fotele", "Folia na kierownicę", "Rękawiczki"];

function actorOf(u: typeof users.$inferSelect): Actor {
  const user: SessionUser = {
    id: u.id,
    role: u.role,
    status: u.status,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    phone: u.phone,
    photoUrl: u.photoUrl,
    capabilities: u.capabilities,
  };
  return { user, sessionId: "00000000-0000-0000-0000-000000000000", mfaAt: new Date(), ip: "127.0.0.1", userAgent: "demo-seed" };
}

/** The working day `n` days before today (Warsaw), stepping back over weekends and holidays. */
function workdayBefore(n: number) {
  let d = addDaysToDay(warsawDay(new Date()), -n);
  while (!isWorkingDay(d)) d = addDaysToDay(d, -1);
  return d;
}

/**
 * Run past history at a past time. Its notifications would only arrive now,
 * out of order in the customer's inbox, so they are dropped.
 */
async function at<T>(day: string, time: string, fn: () => Promise<T>): Promise<T> {
  const since = new Date();
  setClock(() => warsawTime(day, time));
  try {
    return await fn();
  } finally {
    setClock(null);
    await db.delete(outboundMessages).where(and(gte(outboundMessages.createdAt, since), eq(outboundMessages.status, "queued")));
  }
}

const byEmail = async (email: string) => (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];
const byPhone = async (phone: string) => (await db.select().from(users).where(eq(users.phone, phone)).limit(1))[0];

export async function seedDemoWorkshop() {
  const [kuba, bartek, krzysztof, marcin, ola, tomasz, ewa] = await Promise.all([
    byEmail("kuba@demo.jkn.test"),
    byEmail("bartek@demo.jkn.test"),
    byEmail("krzysztof@demo.jkn.test"),
    byPhone("+48600000101"),
    byPhone("+48600000102"),
    byPhone("+48600000103"),
    byPhone("+48600000104"),
  ]);
  if (!kuba || !bartek || !krzysztof || !marcin || !ola || !tomasz || !ewa) throw new Error("Demo team and customers must exist first");
  const [already] = await db.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.currentOwnerId, marcin.id)).limit(1);
  if (already) {
    console.log("✓ demo workshop already present");
    return;
  }

  const K = actorOf(kuba);
  const B = actorOf(bartek);
  const M = actorOf(krzysztof);
  const actions = new Map((await db.select().from(serviceActions)).map((a) => [a.namePl, a]));
  const action = (name: string) => {
    const a = actions.get(name);
    if (!a) throw new Error(`Catalogue action missing: ${name} (run npm run db:seed first)`);
    return a;
  };
  const quality = (await getSettings("checklists")).quality;

  // Booking on for the demo, unless the admin already set it.
  const booking = await getSettings("booking");
  if (booking.days.length === 0 || !booking.morningAt || !booking.afternoonAt) {
    await updateSettings("booking", { ...booking, days: [1, 2, 3, 4, 5], morningAt: "08:00", afternoonAt: "13:00" }, auditContext(K));
    console.log("✓ demo booking hours: Mon–Fri, drop-off 08:00 / 13:00");
  }

  // ---- Marcin: Porsche 911 — a finished service in the history, a quote waiting today.
  const spring = workdayBefore(150);
  const porsche = await at(spring, "08:00", async () => {
    const { vehicle } = await createVehicle(K, marcin.id, {
      make: "Porsche",
      model: "911 Carrera S",
      modelYear: 2015,
      colour: "Srebrny GT",
      plate: "WX 911MD",
      vin: "WP0ZZZ99ZFS111234",
      origin: "eu",
      engine: "3.8 boxer",
      fuel: "benzyna",
      mileage: { value: 61200, unit: "km" },
    });
    const v = await checkIn(M, vehicle.id, { mileage: { value: 61200, unit: "km" }, intakeChecked: INTAKE, customerRequest: "Przegląd przed sezonem, coś piszczy przy hamowaniu.", assignedEmployeeIds: [krzysztof.id] });
    await changeStatus(M, v.id, "diagnosing");
    await setDiagnosisNoVideoReason(M, v.id, "Wpis demonstracyjny");
    await addItem(M, v.id, { serviceActionId: action("Olej silnikowy i filtr").id, name: "Olej silnikowy i filtr", kind: "replaced", component: "Mobil 1 0W-40, filtr Mann", labourNetGrosze: 25000, partsNetGrosze: 68000, performedBy: krzysztof.id });
    await addItem(M, v.id, { serviceActionId: action("Kontrola hamulców (klocki, tarcze)").id, name: "Kontrola hamulców (klocki, tarcze)", kind: "inspected", description: "Przód 60%, tył 25% — tył do wymiany przy następnej wizycie.", torqueConfirmed: true, labourNetGrosze: 15000, partsNetGrosze: 0, performedBy: krzysztof.id });
    await recordScopeApproval(M, v.id, { method: "phone", note: "Serwis olejowy + kontrola hamulców" });
    await changeStatus(M, v.id, "in_progress");
    await changeStatus(M, v.id, "quality_check");
    await recordQualityCheck(B, v.id, { checked: quality, comment: null });
    const rec = await addRecommendation(M, vehicle.id, v.id, { title: "Klocki hamulcowe tył", reason: "Zużycie ok. 75% — wymiana przy następnej wizycie.", severity: "soon", dueKm: 70000, costMinGrosze: 90000, costMaxGrosze: 130000, visibleToCustomer: true });
    await handOver(K, v.id, { mileageOut: { value: 61212, unit: "km" }, partsShown: true, summary: "Wymieniony olej i filtr. Hamulce sprawne, tylne klocki do wymiany za kilka tysięcy km." });
    return { vehicle, rec };
  }).then(({ vehicle, rec }) => Object.assign(vehicle, { recId: rec.id }));
  // Today: in diagnosis, the quote sent to Marcin's app.
  const today = warsawDay(new Date());
  const todayVisit = await checkIn(M, porsche.id, { mileage: { value: 68040, unit: "km" }, intakeChecked: INTAKE, customerRequest: "Piszczy z tyłu przy hamowaniu.", assignedEmployeeIds: [krzysztof.id] });
  await changeStatus(M, todayVisit.id, "diagnosing");
  await setDiagnosisNoVideoReason(M, todayVisit.id, "Wizyta demonstracyjna — nagraj własne wideo, żeby sprawdzić R3");
  await addItem(M, todayVisit.id, { name: "Klocki i tarcze hamulcowe tył", kind: "replaced", component: "oś tylna", description: "Klocki starte do wskaźnika, tarcze z rantem — stąd pisk.", labourHours: 2, labourNetGrosze: 50000, partsNetGrosze: 142000, torqueConfirmed: true, performedBy: null, resolvesRecommendationId: porsche.recId });
  await addItem(M, todayVisit.id, { serviceActionId: action("Płyn hamulcowy").id, name: "Płyn hamulcowy", kind: "replaced", component: "DOT 4", labourNetGrosze: 15000, partsNetGrosze: 9000, torqueConfirmed: true, performedBy: null });
  await sendQuote(K, todayVisit.id, { type: "initial", message: "Tylne hamulce do wymiany od razu, płyn przy okazji — po 2 latach traci właściwości." });

  // ---- Ola: Ford Mustang (USA, miles) — repair in progress, extra work in an additional quote.
  const olaDay = workdayBefore(1);
  const mustang = await at(addDaysToDay(olaDay, -40), "12:00", async () => (await createVehicle(K, ola.id, { make: "Ford", model: "Mustang GT", modelYear: 2018, colour: "Race Red", plate: "WX 150OL", origin: "usa", engine: "5.0 V8", fuel: "benzyna", mileage: { value: 41200, unit: "mi" } })).vehicle);
  const olaVisit = await at(olaDay, "08:20", async () => {
    const v = await checkIn(M, mustang.id, { mileage: { value: 41820, unit: "mi" }, intakeChecked: INTAKE, customerRequest: "Szarpie na zimnym silniku.", assignedEmployeeIds: [krzysztof.id] });
    await changeStatus(M, v.id, "diagnosing");
    await setDiagnosisNoVideoReason(M, v.id, "Wizyta demonstracyjna");
    await addItem(M, v.id, { serviceActionId: action("Świece zapłonowe").id, name: "Świece zapłonowe", kind: "replaced", component: "komplet 8 szt., Motorcraft", labourNetGrosze: 40000, partsNetGrosze: 96000, performedBy: krzysztof.id });
    await recordScopeApproval(M, v.id, { method: "in_person", note: "Świece + diagnostyka zapłonu" });
    await changeStatus(M, v.id, "in_progress");
    return v;
  });
  await updateVisitDetails(M, olaVisit.id, { eta: addDaysToDay(today, 2) });
  await postProgressUpdate(M, olaVisit.id, { text: "Świece wymienione — stare były mocno zużyte. Sprawdzamy jeszcze cewki zapłonowe.", stage: "in_progress", notify: "push_email" });
  await addItem(M, olaVisit.id, { name: "Cewka zapłonowa cylindra 3", kind: "replaced", description: "Przebicie na cewce — to ona daje szarpanie.", labourNetGrosze: 10000, partsNetGrosze: 38000, extraApproval: { method: "quote" }, performedBy: null });
  await sendQuote(K, olaVisit.id, { type: "additional", reason: "Przy wymianie świec wyszło przebicie na cewce cylindra 3 — to ona powoduje szarpanie.", message: null });
  await askQuestion(actorOf(ola), { question: "Czy mogę odebrać auto po 17:00?", vehicleId: mustang.id });

  // ---- Tomasz: Mazda MX-5 — renovation done and checked, waiting for handover.
  const mx5Day = workdayBefore(8);
  const mx5 = await at(addDaysToDay(mx5Day, -20), "12:00", async () => (await createVehicle(K, tomasz.id, { make: "Mazda", model: "MX-5 NA", modelYear: 1991, colour: "Classic Red", plate: "WX 1991TD", origin: "other", engine: "1.6", fuel: "benzyna", mileage: { value: 182100, unit: "km" } })).vehicle);
  await at(mx5Day, "09:00", async () => {
    const v = await checkIn(M, mx5.id, { mileage: { value: 182300, unit: "km" }, intakeChecked: INTAKE, customerRequest: "Renowacja podwozia i progów.", assignedEmployeeIds: [krzysztof.id] });
    await changeStatus(M, v.id, "diagnosing");
    await setDiagnosisNoVideoReason(M, v.id, "Wizyta demonstracyjna");
    await addItem(M, v.id, { serviceActionId: action("Kontrola zabezpieczenia antykorozyjnego").id, name: "Kontrola zabezpieczenia antykorozyjnego", kind: "inspected", labourNetGrosze: 20000, partsNetGrosze: 0, performedBy: krzysztof.id });
    await addItem(M, v.id, { name: "Wymiana progów", kind: "replaced", component: "progi L+P", description: "Przerdzewiałe progi wycięte, wspawane nowe, zabezpieczone.", labourNetGrosze: 320000, partsNetGrosze: 110000, performedBy: krzysztof.id });
    await addItem(M, v.id, { name: "Zabezpieczenie podwozia", kind: "cleaned_protected", component: "całe podwozie", description: "Piaskowanie, podkład epoksydowy, wosk.", labourNetGrosze: 180000, partsNetGrosze: 60000, performedBy: krzysztof.id });
    await recordScopeApproval(M, v.id, { method: "in_person", note: "Zakres wg oględzin" });
    await changeStatus(M, v.id, "in_progress");
    await changeStatus(M, v.id, "quality_check");
    await recordQualityCheck(B, v.id, { checked: quality, comment: "Wszystko gotowe" });
  });
  await createAppointmentRequest(actorOf(tomasz), {
    vehicleId: mx5.id,
    what: "Wymiana opon na zimowe",
    slots: [{ date: addDaysToDay(today, 8), part: "morning" }],
    note: "Opony mam swoje.",
  });

  // ---- Ewa: BMW M3 — booked online for the first free date; a reminder due.
  const bmw = (await createVehicle(K, ewa.id, { make: "BMW", model: "M3 E46", modelYear: 2003, colour: "Phoenix Yellow", plate: "WX 346EW", origin: "eu", engine: "3.2 R6", fuel: "benzyna", mileage: { value: 154000, unit: "km" } })).vehicle;
  await createManualReminder(K, { vehicleId: bmw.id, title: "Przegląd techniczny", dueDate: addDaysToDay(today, 12), dueKm: null });
  const options = await bookingOptions();
  const first = options.enabled ? parseSlotKey(options.free.mechanika[0] ?? "") : null;
  if (first) {
    await bookAppointment(actorOf(ewa), { vehicleId: bmw.id, categoryId: "mechanika", what: "Wymiana oleju i filtrów", slot: first, note: "Proszę o sprawdzenie wycieku spod pokrywy zaworów." });
  }
  // A longer job booked by staff a few weeks ahead, on a lift.
  let later = addDaysToDay(today, 21);
  const days = (await getSettings("booking")).days;
  while (!isOpenDay(later, days)) later = addDaysToDay(later, 1);
  await bookAppointment(K, { vehicleId: porsche.id, categoryId: "modyfikacje", what: "Montaż wydechu sportowego i geometria", slot: { day: later, part: "morning" }, bay: "auto" });

  console.log(`✓ demo workshop: 4 cars, visits, a waiting quote, a car ready for handover, bookings (clock ${now().toISOString().slice(0, 10)})`);
}
