/**
 * Rule 8 — the per-Amazon-FC minimum value, and rule 9 — WH numbering.
 *
 * Rule 8, verbatim: "Send Qty x Unit Cost per Amazon FC must be at least GBP 30.00
 * (2 x GBP 15 = GBP 30 is kept). Below that the whole FC is cut from all units
 * (auto-cut can be switched off; Keep / Cut can be set per FC)."
 *
 * The GBP 30 boundary is INCLUSIVE: the original uses a strict `<` comparison, so
 * exactly 30.00 is kept. That is pinned by test.
 *
 * Currency is delegated entirely to `resolveMinimumThreshold` (question Q9). This
 * module never compares a EUR figure to a bare GBP number on its own authority.
 */
import type { FcValueRow, KeepCut, MinimumValueSettings } from "../types.js";
import { fcCode } from "../po/parser.js";
import {
  MINIMUM_VALUE_POLICY,
  resolveMinimumThreshold,
  type MinimumValuePolicy,
} from "../policy/policies.js";

export interface FcValueInput {
  readonly amazonFc: string;
  readonly expectedQuantity: number;
  readonly sendQty: number;
  readonly unitCost: number;
  readonly currencyCode: string;
}

/**
 * Aggregates lines per Amazon FC and decides Keep/Cut.
 *
 * Ordering note, preserved from the original: the value check runs AFTER the stock
 * check, and the `sendQty` passed in must have been computed with NO warehouse cut
 * applied. The original achieves this by temporarily emptying its cut set while
 * recomputing rows. Callers must honour that or the result oscillates.
 */
export function summariseFcValues(
  lines: readonly FcValueInput[],
  settings: MinimumValueSettings,
  policy: MinimumValuePolicy = MINIMUM_VALUE_POLICY
): FcValueRow[] {
  const byFc = new Map<
    string,
    { fc: string; lines: number; expectedUnits: number; sendUnits: number; value: number; currencies: Set<string> }
  >();

  for (const l of lines) {
    const key = l.amazonFc;
    let acc = byFc.get(key);
    if (!acc) {
      acc = { fc: key, lines: 0, expectedUnits: 0, sendUnits: 0, value: 0, currencies: new Set() };
      byFc.set(key, acc);
    }
    acc.lines++;
    acc.expectedUnits += l.expectedQuantity || 0;
    acc.sendUnits += l.sendQty || 0;
    acc.value += (l.sendQty || 0) * (l.unitCost || 0);
    if (l.currencyCode) acc.currencies.add(l.currencyCode.trim().toUpperCase());
  }

  return [...byFc.values()]
    .sort((a, b) => a.fc.localeCompare(b.fc))
    .map((acc) => {
      const value = Math.round(acc.value * 100) / 100;
      const currency = acc.currencies.size === 1 ? [...acc.currencies][0]! : "MIXED";

      // A mixed-currency FC cannot be compared to any single threshold.
      if (currency === "MIXED") {
        throw new Error(
          `Amazon FC "${acc.fc}" has lines in more than one currency ` +
            `(${[...acc.currencies].join(", ")}). The minimum-value rule is undefined for ` +
            `this case; it must be referred to the business (see Q9).`
        );
      }

      const { threshold } = resolveMinimumThreshold(currency, policy);
      // Strict `<`: exactly the threshold is KEPT (PDF rule 8).
      const belowMinimum = value < threshold;
      const override: KeepCut | undefined = settings.overrides[fcCode(acc.fc)] ?? settings.overrides[acc.fc];

      return {
        fc: acc.fc,
        lines: acc.lines,
        expectedUnits: acc.expectedUnits,
        sendUnits: acc.sendUnits,
        value,
        currency,
        belowMinimum,
        cut: override ? override === "cut" : settings.autoCutEnabled && belowMinimum,
        overridden: override !== undefined,
      };
    });
}

/**
 * Rule 9 — "Shipped (not cut) Amazon warehouses are numbered A-Z across the whole PO
 * file: WH 01, WH 02 ... The same number is used on every screen, dropdown, file name,
 * New Format and barcode label."
 *
 * Returns FC code -> 1-based number. Cut FCs get no number, and the remaining numbers
 * stay contiguous.
 */
export function warehouseNumbers(
  allAmazonFcs: readonly string[],
  cutFcCodes: ReadonlySet<string>
): Record<string, number> {
  const out: Record<string, number> = {};
  const distinct = [...new Set(allAmazonFcs)]
    .filter((fc) => !cutFcCodes.has(fcCode(fc)) && !cutFcCodes.has(fc))
    .sort((a, b) => a.localeCompare(b));
  for (const fc of distinct) {
    const code = fcCode(fc);
    if (!(code in out)) out[code] = Object.keys(out).length + 1;
  }
  return out;
}

export function formatWhNumber(n: number): string {
  return String(n).padStart(2, "0");
}
