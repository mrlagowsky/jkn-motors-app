import { and, eq, gte } from "drizzle-orm";
import { isOpenDay, needKey, requirementsFor } from "@/lib/booking";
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
 * the same services the app uses, so every rule holds. History first, oldest
 * first (Archiwum), then today:
 * - Marcin, Porsche 911: last spring's service; today in diagnosis with a
 *   quote waiting for him in the app.
 * - Ewa, BMW M3: air conditioning in August (the assistant's work, checked by
 *   Krzysztof — R4); booked online for the first free date; a reminder due.
 * - Ola, Ford Mustang (USA, miles): made road-legal in September; a repair in
 *   progress, extra work waiting in an additional quote; she asked a question.
 * - Tomasz, Mazda MX-5: timing belt in October; renovation finished and
 *   checked — ready to hand over; he sent an appointment request.
 * Booking days are set to Mon–Fri when the admin hasn't set them ([BRAK] for
 * the real workshop); cars are taken 8–18 (owner).
 */

const INTAKE = ["Pokrowce na fotele", "Folia na kierownicę", "Dywaniki ochronne"];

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
  const [kuba, bartek, krzysztof, asystent, marcin, ola, tomasz, ewa] = await Promise.all([
    byEmail("kuba@demo.jkn.test"),
    byEmail("bartek@demo.jkn.test"),
    byEmail("krzysztof@demo.jkn.test"),
    byEmail("asystent@demo.jkn.test"),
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
  // The assistant works alongside Krzysztof; his work is checked by Krzysztof (R4).
  const helperId = asystent?.id ?? krzysztof.id;
  const crew = [...new Set([krzysztof.id, helperId])];
  const actions = new Map((await db.select().from(serviceActions)).map((a) => [a.namePl, a]));
  const action = (name: string) => {
    const a = actions.get(name);
    if (!a) throw new Error(`Catalogue action missing: ${name} (run npm run db:seed first)`);
    return a;
  };
  const quality = (await getSettings("checklists")).quality;
  const today = warsawDay(new Date());

  // Booking on for the demo, unless the admin already set it.
  const booking = await getSettings("booking");
  if (booking.days.length === 0) {
    await updateSettings("booking", { ...booking, days: [1, 2, 3, 4, 5] }, auditContext(K));
    console.log(`✓ demo booking days: Mon–Fri, cars taken ${booking.openFrom}–${booking.openTo}`);
  }

  // The demo history goes through diagnosis and the quality check: both steps on while it is
  // written, then back to what the admin had (off by default since 1.2.0).
  // (A failed run leaves them on: switch them off in Ustawienia → Etapy zlecenia.)
  const workflow = await getSettings("workflow");
  const fullFlow = workflow.diagnosisStep && workflow.qualityCheckStep;
  if (!fullFlow) await updateSettings("workflow", { diagnosisStep: true, qualityCheckStep: true }, auditContext(K));

  // ---- History, oldest first.
  // Marcin, Porsche 911: last spring's service.
  const porsche = await at(workdayBefore(150), "08:00", async () => {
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

  // Ewa, BMW M3: air conditioning in August — the assistant's work, checked by Krzysztof.
  const bmw = await at(workdayBefore(75), "08:30", async () => {
    const { vehicle } = await createVehicle(K, ewa.id, { make: "BMW", model: "M3 E46", modelYear: 2003, colour: "Phoenix Yellow", plate: "WX 346EW", origin: "eu", engine: "3.2 R6", fuel: "benzyna", mileage: { value: 151900, unit: "km" } });
    const v = await checkIn(M, vehicle.id, { mileage: { value: 151900, unit: "km" }, intakeChecked: INTAKE, customerRequest: "Klimatyzacja słabo chłodzi.", assignedEmployeeIds: crew });
    await changeStatus(M, v.id, "diagnosing");
    await setDiagnosisNoVideoReason(M, v.id, "Wpis demonstracyjny");
    await addItem(M, v.id, { name: "Serwis klimatyzacji", kind: "replaced", component: "czynnik R134a, olej PAG", description: "Układ szczelny, parownik odgrzybiony — na nawiewie 6°C.", labourNetGrosze: 20000, partsNetGrosze: 15000, performedBy: helperId });
    await addItem(M, v.id, { serviceActionId: action("Filtr kabinowy").id, name: "Filtr kabinowy", kind: "replaced", component: "filtr z węglem aktywnym", labourNetGrosze: 5000, partsNetGrosze: 12000, performedBy: helperId });
    await recordScopeApproval(M, v.id, { method: "phone", note: "Serwis klimatyzacji + filtr kabinowy" });
    await changeStatus(M, v.id, "in_progress");
    await changeStatus(M, v.id, "quality_check");
    await recordQualityCheck(M, v.id, { checked: quality, comment: "Praca asystenta sprawdzona." });
    await handOver(K, v.id, { mileageOut: { value: 151904, unit: "km" }, partsShown: true, summary: "Klimatyzacja napełniona i odgrzybiona, nowy filtr kabinowy." });
    return vehicle;
  });

  // Ola, Ford Mustang (USA, miles): made road-legal in Poland in September.
  const usaDay = workdayBefore(42);
  const usaDone = workdayBefore(39) > usaDay ? workdayBefore(39) : usaDay;
  const mustang = await at(usaDay, "08:00", async () => {
    const { vehicle } = await createVehicle(K, ola.id, { make: "Ford", model: "Mustang GT", modelYear: 2018, colour: "Race Red", plate: "WX 150OL", origin: "usa", engine: "5.0 V8", fuel: "benzyna", mileage: { value: 41200, unit: "mi" } });
    const v = await checkIn(M, vehicle.id, { mileage: { value: 41200, unit: "mi" }, intakeChecked: INTAKE, customerRequest: "Auto prosto z USA — przygotowanie do rejestracji w Polsce.", assignedEmployeeIds: crew });
    await changeStatus(M, v.id, "diagnosing");
    await setDiagnosisNoVideoReason(M, v.id, "Wpis demonstracyjny");
    await addItem(M, v.id, { name: "Adaptacja oświetlenia do norm EU", kind: "replaced", component: "kierunkowskazy, światło przeciwmgielne tył", labourNetGrosze: 120000, partsNetGrosze: 85000, performedBy: helperId });
    await addItem(M, v.id, { name: "Przygotowanie do badania technicznego", kind: "inspected", description: "Geometria, hamulce i oświetlenie w normie.", labourNetGrosze: 30000, partsNetGrosze: 0, performedBy: krzysztof.id });
    await recordScopeApproval(M, v.id, { method: "in_person", note: "Konwersja wg oferty" });
    await changeStatus(M, v.id, "in_progress");
    await changeStatus(M, v.id, "quality_check");
    await recordQualityCheck(M, v.id, { checked: quality, comment: null });
    return Object.assign(vehicle, { visitId: v.id });
  });
  await at(usaDone, "16:00", () =>
    handOver(K, mustang.visitId, { mileageOut: { value: 41206, unit: "mi" }, partsShown: true, summary: "Oświetlenie przestawione na normy europejskie — auto gotowe do badania technicznego i rejestracji." }),
  );

  // Tomasz, Mazda MX-5: the timing belt early in October.
  const mx5 = await at(workdayBefore(31), "08:00", async () => {
    const { vehicle } = await createVehicle(K, tomasz.id, { make: "Mazda", model: "MX-5 NA", modelYear: 1991, colour: "Classic Red", plate: "WX 1991TD", origin: "other", engine: "1.6", fuel: "benzyna", mileage: { value: 182100, unit: "km" } });
    const v = await checkIn(M, vehicle.id, { mileage: { value: 182100, unit: "km" }, intakeChecked: INTAKE, customerRequest: "Rozrząd do wymiany — nie wiem, kiedy był robiony.", assignedEmployeeIds: [krzysztof.id] });
    await changeStatus(M, v.id, "diagnosing");
    await setDiagnosisNoVideoReason(M, v.id, "Wpis demonstracyjny");
    await addItem(M, v.id, { serviceActionId: action("Rozrząd (pasek/łańcuch)").id, name: "Rozrząd (pasek/łańcuch)", kind: "replaced", component: "pasek, rolki i pompa wody", labourNetGrosze: 90000, partsNetGrosze: 78000, performedBy: krzysztof.id });
    await addItem(M, v.id, { serviceActionId: action("Płyn chłodniczy").id, name: "Płyn chłodniczy", kind: "replaced", labourNetGrosze: 8000, partsNetGrosze: 6000, performedBy: krzysztof.id });
    await recordScopeApproval(M, v.id, { method: "phone", note: "Rozrząd z pompą wody" });
    await changeStatus(M, v.id, "in_progress");
    await changeStatus(M, v.id, "quality_check");
    await recordQualityCheck(M, v.id, { checked: quality, comment: null });
    await handOver(K, v.id, { mileageOut: { value: 182108, unit: "km" }, partsShown: true, summary: "Nowy rozrząd z pompą wody i świeży płyn chłodniczy." });
    return vehicle;
  });

  // ---- Today.
  // Tomasz: the MX-5 renovation done and checked, waiting for handover.
  await at(workdayBefore(8), "09:00", async () => {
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
    services: ["wulkanizacja"],
    what: "Wymiana opon na zimowe",
    slots: [{ date: addDaysToDay(today, 8), time: null }],
    note: "Opony mam swoje.",
  });

  // Ola: the Mustang's repair in progress, extra work in an additional quote.
  const olaVisit = await at(workdayBefore(1), "08:20", async () => {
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

  // Marcin: the Porsche in diagnosis, the quote sent to his app.
  const todayVisit = await checkIn(M, porsche.id, { mileage: { value: 68040, unit: "km" }, intakeChecked: INTAKE, customerRequest: "Piszczy z tyłu przy hamowaniu.", assignedEmployeeIds: [krzysztof.id] });
  await changeStatus(M, todayVisit.id, "diagnosing");
  await setDiagnosisNoVideoReason(M, todayVisit.id, "Wizyta demonstracyjna — nagraj własne wideo, żeby sprawdzić R3");
  await addItem(M, todayVisit.id, { name: "Klocki i tarcze hamulcowe tył", kind: "replaced", component: "oś tylna", description: "Klocki starte do wskaźnika, tarcze z rantem — stąd pisk.", labourHours: 2, labourNetGrosze: 50000, partsNetGrosze: 142000, torqueConfirmed: true, performedBy: null, resolvesRecommendationId: porsche.recId });
  await addItem(M, todayVisit.id, { serviceActionId: action("Płyn hamulcowy").id, name: "Płyn hamulcowy", kind: "replaced", component: "DOT 4", labourNetGrosze: 15000, partsNetGrosze: 9000, torqueConfirmed: true, performedBy: null });
  await sendQuote(K, todayVisit.id, { type: "initial", message: "Tylne hamulce do wymiany od razu, płyn przy okazji — po 2 latach traci właściwości." });

  // Ewa: the BMW booked online for the first free date; a reminder due.
  await createManualReminder(K, { vehicleId: bmw.id, title: "Przegląd techniczny", dueDate: addDaysToDay(today, 12), dueKm: null });
  const options = await bookingOptions();
  if (options.enabled) {
    // The first day a service is free; the hour she doesn't know yet when possible.
    const byDay = options.offers[needKey(requirementsFor(["serwis"], options.rules))] ?? {};
    const day = Object.keys(byDay).sort()[0];
    if (day) {
      const time = byDay[day].flexible ? null : byDay[day].hours[0];
      await bookAppointment(actorOf(ewa), { vehicleId: bmw.id, services: ["serwis"], what: "Wymiana oleju i filtrów", arrival: { day, time }, note: "Proszę o sprawdzenie wycieku spod pokrywy zaworów." });
    }
  }
  // A longer job booked by staff a few weeks ahead, on a lift.
  let later = addDaysToDay(today, 21);
  const days = (await getSettings("booking")).days;
  while (!isOpenDay(later, days)) later = addDaysToDay(later, 1);
  await bookAppointment(K, { vehicleId: porsche.id, services: ["tuning"], what: "Montaż wydechu sportowego i geometria", arrival: { day: later, time: "09:00" }, bay: "auto" });

  if (!fullFlow) await updateSettings("workflow", workflow, auditContext(K));

  console.log(`✓ demo workshop: 4 cars with their history, visits, a waiting quote, a car ready for handover, bookings (clock ${now().toISOString().slice(0, 10)})`);
}
