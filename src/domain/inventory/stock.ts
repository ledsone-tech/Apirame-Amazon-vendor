/**
 * Stock resolution: given a component SKU, which SKU's stock does it draw on, and
 * in what pack size? Ports `stockOf` from the original dashboard.
 */
import type { StockResolution, StockTable } from "../types.js";
import { isSpecialStockCode, parsePackSuffix, SPECIAL_STOCK_CODES } from "../mapping/sku.js";

/**
 * Ports the original `stockOf(sku)`:
 *
 *   1. If the SKU has a pack suffix AND its base exists in the stock table AND the
 *      SKU is not a WCB/CL/CNP code, use the base SKU's pieces with that pack size.
 *   2. Otherwise, if the SKU itself is in the stock table, use it with pack size 1.
 *   3. Otherwise, if the SKU has a pack suffix and its base exists, use the base.
 *   4. Otherwise: no stock record.
 *
 * Step 3 is unreachable given step 1 unless the SKU is a special code, in which case
 * it is the fallback that lets a WCB/CL/CNP pack fall back to its base when the pack
 * itself is not stocked. Ported exactly, including that ordering.
 */
export function resolveStock(
  sku: string,
  stock: StockTable,
  specialCodes: readonly string[] = SPECIAL_STOCK_CODES
): StockResolution | null {
  const s = String(sku ?? "").trim().toUpperCase();
  if (!s) return null;

  const pack = parsePackSuffix(s);
  const special = isSpecialStockCode(s, specialCodes);
  const baseRow = pack.isPack ? stock[pack.baseSku] : undefined;

  if (pack.isPack && baseRow && !special) {
    return {
      sku: pack.baseSku,
      packSize: pack.packSize,
      pieces: baseRow,
      isSpecialCode: special,
    };
  }

  const own = stock[s];
  if (own) {
    return { sku: s, packSize: 1, pieces: own, isSpecialCode: special };
  }

  if (pack.isPack && baseRow) {
    return {
      sku: pack.baseSku,
      packSize: pack.packSize,
      pieces: baseRow,
      isSpecialCode: special,
    };
  }

  return null;
}

/** Non-negative integer pieces in one market slot. */
export function piecesInSlot(res: StockResolution, slot: number): number {
  const v = res.pieces[slot];
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

/** Total pieces across every slot — how the DE "any stock" test is computed. */
export function totalPieces(res: StockResolution): number {
  return res.pieces.reduce((a, v) => {
    const n = typeof v === "number" ? v : Number(v);
    return a + (Number.isFinite(n) ? Math.max(0, n) : 0);
  }, 0);
}

/**
 * SKU set needed for a live stock query, mirroring `needSkus()`.
 * The `/^[A-Z0-9_\-]+$/` filter is the original's injection guard. Phase 1 verified
 * all 328 real components pass it, but the backend must still bind parameters rather
 * than rely on this (Phase 1 finding S2).
 */
export function stockQuerySkus(correctSkus: readonly string[]): string[] {
  const set = new Set<string>();
  for (const cs of correctSkus) {
    for (const part of String(cs ?? "").split("+")) {
      const c = part.trim().toUpperCase();
      if (!c) continue;
      set.add(c);
      const m = /^(.*?)(\d|A)PK$/.exec(c);
      if (m && m[1]) set.add(m[1]);
    }
  }
  return [...set].filter((x) => /^[A-Z0-9_\-]+$/.test(x));
}

/** SKUs rejected by the guard above — reported rather than silently dropped. */
export function rejectedStockQuerySkus(correctSkus: readonly string[]): string[] {
  const set = new Set<string>();
  for (const cs of correctSkus) {
    for (const part of String(cs ?? "").split("+")) {
      const c = part.trim().toUpperCase();
      if (!c) continue;
      set.add(c);
      const m = /^(.*?)(\d|A)PK$/.exec(c);
      if (m && m[1]) set.add(m[1]);
    }
  }
  return [...set].filter((x) => !/^[A-Z0-9_\-]+$/.test(x));
}
