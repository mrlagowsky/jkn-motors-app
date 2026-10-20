/**
 * Item cost arithmetic (spec §4). Integers in grosze; VAT per line; gross
 * computed, never typed. Client-safe so forms show the same totals the
 * server stores.
 */
export function grossOf(netGrosze: number, vatRate: number): number {
  return Math.round(netGrosze * (1 + vatRate / 100));
}

export function itemTotals(input: { labourNetGrosze: number; partsNetGrosze: number; vatRate: number }) {
  const net = input.labourNetGrosze + input.partsNetGrosze;
  const gross = grossOf(net, input.vatRate);
  return { net, vat: gross - net, gross };
}

export function sumTotals(items: { labourNetGrosze: number; partsNetGrosze: number; grossGrosze: number }[]) {
  const net = items.reduce((a, i) => a + i.labourNetGrosze + i.partsNetGrosze, 0);
  const gross = items.reduce((a, i) => a + i.grossGrosze, 0);
  return { net, vat: gross - net, gross };
}

/** "1 234,56" / "1234.5" / "150" → grosze, or null when empty/invalid. */
export function parseMoneyInput(raw: string): number | null {
  const v = raw.replace(/\s/g, "").replace(/zł$/i, "").replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

export function moneyToInput(grosze: number | null | undefined): string {
  return grosze == null ? "" : (grosze / 100).toFixed(2).replace(".", ",");
}
