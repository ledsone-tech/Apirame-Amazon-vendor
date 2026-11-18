/**
 * SKU decomposition — combos, packs and the WCB/CL/CNP exception.
 * Ports requirements PDF rules 3 and 4 from the original dashboard verbatim.
 */

/**
 * PDF rule 4 exception: "WCB / CL / CNP packs are stocked as their own SKU."
 *
 * The original dashboard narrows "CL" to four specific codes:
 *   /^(WCB|CL2R|CL2T|CL3R|CL3T|CNP)/i
 *
 * Phase 1 verified this against all 3,033 distinct components in the 5,750-row UK
 * mapping: the only CL prefixes present are CL2R, CL2T, CL3R, CL3T (200 components,
 * 0 missed). The narrowing is therefore correct for current data — but it is a silent
 * assumption about future product codes, so the list is configuration, not a literal.
 */
export const SPECIAL_STOCK_CODES: readonly string[] = [
  "WCB",
  "CL2R",
  "CL2T",
  "CL3R",
  "CL3T",
  "CNP",
];

export function isSpecialStockCode(
  sku: string,
  codes: readonly string[] = SPECIAL_STOCK_CODES
): boolean {
  const s = String(sku ?? "").trim().toUpperCase();
  return codes.some((c) => s.startsWith(c.toUpperCase()));
}

/** Splits a Correct SKU into its component SKUs (PDF rule 3: split on "+"). */
export function splitCombo(correctSku: string): string[] {
  return String(correctSku ?? "")
    .split("+")
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * PDF rule 3: "Main = the Lamp Shade part (LS...); if none, the wire cage (WC...);
 * else the first part."
 *
 * Note the original uses `.find()`, so with several LS parts the FIRST wins. Ported
 * as-is; recorded as an ambiguity because the PDF does not say.
 */
export function mainComponent(components: readonly string[]): string | undefined {
  return (
    components.find((c) => /^LS/i.test(c)) ??
    components.find((c) => /^WC/i.test(c)) ??
    components[0]
  );
}

export interface PackParse {
  /** The base SKU whose stock is drawn on, or the SKU itself when not a pack. */
  readonly baseSku: string;
  readonly packSize: number;
  readonly isPack: boolean;
  /**
   * Set when the suffix parses to a pack size of 0 — i.e. a two-digit pack such as
   * "10PK", which the single-character regex misreads. Phase 1 defect D3 / question Q3.
   */
  readonly anomaly?: "zero-pack-size";
}

/**
 * Pack suffix parse. Mirrors the original regex `/^(.*?)(\d|A)PK$/` with `A` = 10.
 *
 * The single-character capture is DELIBERATE and correct for the common case:
 * `CCBC122PK` is `CCBC12` x 2, not `CCBC1` x 22. The consequence is that genuine
 * two-digit packs are misread: `STCD4845SL10PK` parses as base `STCD4845SL1`,
 * size 0. Two such SKUs exist in the real mapping; Phase 1 verified neither the
 * parsed base nor the full SKU exists in `inventory.products`, so the defect is
 * latent rather than live. The anomaly is surfaced here instead of being silently
 * swallowed.
 */
export function parsePackSuffix(sku: string): PackParse {
  const s = String(sku ?? "").trim().toUpperCase();
  const m = /^(.*?)(\d|A)PK$/.exec(s);
  if (!m) return { baseSku: s, packSize: 1, isPack: false };
  const size = m[2] === "A" ? 10 : Number(m[2]);
  const base = m[1] ?? "";
  if (size === 0) {
    return { baseSku: base, packSize: 0, isPack: true, anomaly: "zero-pack-size" };
  }
  return { baseSku: base, packSize: size, isPack: true };
}

/** `pkN` from the original: "A" -> 10, otherwise numeric. */
export function packSizeFromChar(ch: string): number {
  return ch === "A" ? 10 : Number(ch);
}
