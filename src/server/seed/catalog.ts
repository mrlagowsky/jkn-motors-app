/**
 * Service-action catalogue seed (build spec §5, "Default intervals for the
 * catalogue") — [PROPOZYCJA], to confirm with Bartek and Kuba. Admins edit
 * these; employees can override intervals on any item.
 *
 * `whyItMattersPl` texts are drafts for the owner to review (assumption A-08).
 */
export type CatalogSeed = {
  namePl: string;
  categoryId: "mechanika" | "renowacje" | "modyfikacje" | "usa";
  defaultKind: "replaced" | "repaired" | "inspected" | "adjusted" | "cleaned_protected" | "other";
  intervalMonths?: number;
  intervalKm?: number;
  seasonStart?: string;
  seasonEnd?: string;
  requiresTorque?: boolean;
  quickAdd?: boolean;
  reminderTemplateKey?: string;
  whyItMattersPl?: string;
  notePl?: string;
};

export const CATALOG_SEED: CatalogSeed[] = [
  {
    namePl: "Olej silnikowy i filtr",
    categoryId: "mechanika",
    defaultKind: "replaced",
    intervalMonths: 12,
    intervalKm: 15000,
    quickAdd: true,
    reminderTemplateKey: "reminder_by_date",
    whyItMattersPl: "Świeży olej chroni silnik przed zużyciem i przegrzaniem.",
    notePl: "Auta o wysokich osiągach mogą wymagać krótszego interwału.",
  },
  {
    namePl: "Kontrola hamulców (klocki, tarcze)",
    categoryId: "mechanika",
    defaultKind: "inspected",
    intervalMonths: 12,
    intervalKm: 15000,
    requiresTorque: true,
    quickAdd: true,
    reminderTemplateKey: "reminder_by_date",
    whyItMattersPl: "Sprawne hamulce to podstawa bezpieczeństwa — zużycie widać dopiero przy kontroli.",
  },
  {
    namePl: "Płyn hamulcowy",
    categoryId: "mechanika",
    defaultKind: "replaced",
    intervalMonths: 24,
    // No torque wrench when only the fluid is changed (owner feedback 26.11.2026; live rows: migration 0011).
    quickAdd: true,
    reminderTemplateKey: "reminder_by_date",
    whyItMattersPl: "Płyn hamulcowy chłonie wilgoć, przez co z czasem hamulce słabną.",
  },
  {
    namePl: "Filtr kabinowy",
    categoryId: "mechanika",
    defaultKind: "replaced",
    intervalMonths: 12,
    quickAdd: true,
    reminderTemplateKey: "reminder_by_date",
    whyItMattersPl: "Czyste powietrze w kabinie i sprawna klimatyzacja.",
  },
  {
    namePl: "Filtr powietrza",
    categoryId: "mechanika",
    defaultKind: "replaced",
    intervalMonths: 24,
    intervalKm: 30000,
    quickAdd: true,
    reminderTemplateKey: "reminder_by_date",
    whyItMattersPl: "Silnik oddycha swobodnie: lepsze osiągi i mniejsze spalanie.",
  },
  {
    namePl: "Rozrząd (pasek/łańcuch)",
    categoryId: "mechanika",
    defaultKind: "replaced",
    reminderTemplateKey: "reminder_by_date",
    whyItMattersPl: "Zerwany rozrząd może zniszczyć silnik — wymiana na czas jest dużo tańsza.",
    notePl: "Brak domyślnego interwału: wpisz km i/lub lata według harmonogramu producenta.",
  },
  {
    namePl: "Płyn chłodniczy",
    categoryId: "mechanika",
    defaultKind: "replaced",
    reminderTemplateKey: "reminder_by_date",
    notePl: "Brak domyślnego interwału: według zaleceń producenta.",
  },
  {
    namePl: "Świece zapłonowe",
    categoryId: "mechanika",
    defaultKind: "replaced",
    reminderTemplateKey: "reminder_by_date",
    notePl: "Brak domyślnego interwału: według zaleceń producenta.",
  },
  {
    namePl: "Olej w skrzyni biegów",
    categoryId: "mechanika",
    defaultKind: "replaced",
    reminderTemplateKey: "reminder_by_date",
    notePl: "Brak domyślnego interwału: według zaleceń producenta.",
  },
  {
    namePl: "Kontrola zabezpieczenia antykorozyjnego",
    categoryId: "renowacje",
    defaultKind: "inspected",
    intervalMonths: 12,
    seasonStart: "09-01",
    seasonEnd: "10-31",
    reminderTemplateKey: "reminder_by_date",
    whyItMattersPl: "Przed zimą sprawdzamy powłoki, zanim sól zacznie robić swoje.",
    notePl: "Kontrola przed zimą.",
  },
  {
    namePl: "Mycie podwozia po zimie",
    categoryId: "renowacje",
    defaultKind: "cleaned_protected",
    seasonStart: "03-15",
    seasonEnd: "04-30",
    reminderTemplateKey: "reminder_underbody_wash",
    whyItMattersPl: "Sól zostawiona pod autem po zimie przyspiesza korozję.",
    notePl: "Sugerowane po pracach antykorozyjnych; co roku.",
  },
  {
    namePl: "Kontrola przed sezonem torowym",
    categoryId: "modyfikacje",
    defaultKind: "inspected",
    seasonStart: "03-01",
    seasonEnd: "03-31",
    requiresTorque: true,
    reminderTemplateKey: "reminder_by_date",
    whyItMattersPl: "Hamulce, zawieszenie i płyny gotowe na tor, zanim zacznie się sezon.",
    notePl: "Tylko dla klientów modyfikacji i toru.",
  },
  {
    namePl: "Badanie techniczne",
    categoryId: "mechanika",
    defaultKind: "inspected",
    reminderTemplateKey: "reminder_inspection",
    notePl: "Tylko przypomnienie, z daty w dowodzie rejestracyjnym. JKN przygotowuje auto; samo badanie odbywa się na stacji kontroli pojazdów (SKP).",
  },
];
