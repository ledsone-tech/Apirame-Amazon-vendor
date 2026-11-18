/**
 * EAN-13 encoding and barcode-label geometry.
 *
 * Ported from the original dashboard's hand-rolled encoder. Phase 1 confirmed it is a
 * correct EAN-13 implementation, including the UPC-12 -> GTIN-13 promotion that four
 * lines of the real PO depend on.
 *
 * Geometry is in PostScript points on A4 (595.28 x 841.89). The original's comment
 * records that these were "measured from the sample Barcode.pdf":
 *   label 171.5 x 76.9 pt = 60.50 x 27.13 mm, which matches the PDF's
 *   "60.5 x 27.1 mm" to within 0.03 mm.
 */

/** EAN-13 left-hand odd ("L") digit patterns. */
const L_PATTERNS = [
  "0001101", "0011001", "0010011", "0111101", "0100011",
  "0110001", "0101111", "0111011", "0110111", "0001011",
] as const;

/** First-digit parity table selecting L/G per left-hand position. */
const PARITY = [
  "LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG",
  "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL",
] as const;

/** Right-hand ("R") patterns are the complement of L. */
const R_PATTERNS = L_PATTERNS.map((c) => c.replace(/./g, (b) => (b === "0" ? "1" : "0")));
/** Left-hand even ("G") patterns are R reversed. */
const G_PATTERNS = R_PATTERNS.map((c) => [...c].reverse().join(""));

export const BARCODE_LAYOUT = {
  cols: 3,
  rows: 9,
  perPage: 27,
  x0: 28.8,
  y0: 28.8,
  w: 171.5,
  h: 76.9,
  px: 183.1,
  py: 88.4,
  head: 17.7,
  barTop: 21.7,
  barH: 34.7,
  barW: 124.8,
  num: 65.2,
  fsHead: 7.5,
  fsNum: 7.8,
} as const;

const PT_PER_MM = 72 / 25.4;

/** Label size in millimetres, for asserting against the PDF's "60.5 x 27.1 mm". */
export function labelSizeMm(): { width: number; height: number } {
  return {
    width: BARCODE_LAYOUT.w / PT_PER_MM,
    height: BARCODE_LAYOUT.h / PT_PER_MM,
  };
}

/** GTIN-13 check digit over the first 12 digits. */
export function ean13CheckDigit(first12: string): number {
  if (!/^\d{12}$/.test(first12)) throw new Error("ean13CheckDigit: need exactly 12 digits");
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return (10 - (sum % 10)) % 10;
}

export interface BarcodeEncoding {
  readonly bits: string;
  /** The GTIN-13 actually encoded, after any UPC-12 promotion. */
  readonly gtin13: string | null;
  readonly format: "EAN-13" | "UNSUPPORTED";
  /** True when a 12-digit UPC-A was promoted by prefixing "0". */
  readonly promotedFromUpc12: boolean;
  /** True when the supplied check digit disagrees with the computed one. */
  readonly checkDigitValid: boolean | null;
}

/**
 * Encodes `code` as EAN-13 bits.
 *
 * A 12-digit value is promoted to GTIN-13 by prefixing "0", which is the correct
 * UPC-A -> GTIN-13 conversion. The original falls back to CODE128 via JsBarcode for
 * anything else; that fallback is not ported here because it is a rendering concern
 * and the real data contains no such values. Unsupported input returns empty bits and
 * `format: "UNSUPPORTED"` rather than silently producing a wrong barcode.
 *
 * The original does NOT validate the check digit. This port reports validity without
 * changing the bits, so the information is available without altering behaviour.
 */
export function encodeEan13(code: string): BarcodeEncoding {
  let c = String(code ?? "").replace(/\s/g, "");
  let promoted = false;
  if (/^\d{12}$/.test(c)) {
    c = "0" + c;
    promoted = true;
  }
  if (!/^\d{13}$/.test(c)) {
    return {
      bits: "",
      gtin13: null,
      format: "UNSUPPORTED",
      promotedFromUpc12: promoted,
      checkDigitValid: null,
    };
  }

  const d = [...c].map(Number) as number[];
  const parity = PARITY[d[0]!]!;
  let bits = "101";
  for (let i = 1; i <= 6; i++) {
    const table = parity[i - 1] === "L" ? L_PATTERNS : G_PATTERNS;
    bits += table[d[i]!]!;
  }
  bits += "01010";
  for (let i = 7; i <= 12; i++) bits += R_PATTERNS[d[i]!]!;
  bits += "101";

  return {
    bits,
    gtin13: c,
    format: "EAN-13",
    promotedFromUpc12: promoted,
    checkDigitValid: ean13CheckDigit(c.slice(0, 12)) === d[12],
  };
}

/** Total label pages for a label count (the "1 / 25" footer). */
export function barcodePageCount(labelCount: number): number {
  return Math.ceil(labelCount / BARCODE_LAYOUT.perPage) || 1;
}

/** "1 / 25"-style page label for the i-th (0-based) label. */
export function barcodePageLabel(index: number, total: number): string {
  return `${Math.floor(index / BARCODE_LAYOUT.perPage) + 1} / ${barcodePageCount(total)}`;
}
