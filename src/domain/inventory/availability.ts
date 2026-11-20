/**
 * Module 6 — low-stock, back-in-stock, and availability RECOMMENDATIONS.
 *
 * REQUIREMENT 3.6 ASKS FOR SOMETHING WE MUST NOT DO
 * It asks the system to set a product Temporarily Unavailable automatically, and to
 * reactivate it when stock returns. Both are writes to a live Amazon listing. We
 * hold no authorised Vendor Central API, and brief section 17 forbids changing
 * Amazon listings outright.
 *
 * So this module computes ADVICE. Every state it can produce is advisory by
 * construction — there is no value in `AvailabilityState` that could assert Amazon
 * was changed, and the database enum matches, so the system cannot even record such
 * a claim. An operator reviews the queue and acts on Amazon themselves.
 *
 * TWO RULES CARRIED OVER FROM THE EXISTING SYSTEM, UNCHANGED
 *   - Absent is not zero. A SKU with no stock row is "unknown", and unknown never
 *     triggers a recommendation: advising delisting because a join missed would be
 *     worse than staying quiet.
 *   - Send Qty is never touched. Nothing here reduces an operator's quantity, and
 *     nothing here writes to LEDSone.
 */

/** Mirrors the `availability_state` enum in migration 0005. */
export type AvailabilityState = "AVAILABLE" | "RECOMMEND_UNAVAILABLE" | "RECOMMEND_REACTIVATE";

export interface ThresholdInput {
  readonly sku: string;
  /** Units on hand now, or null when no stock record exists. */
  readonly quantity: number | null;
  /** Units on hand at the previous snapshot, or null when unknown/first run. */
  readonly previousQuantity: number | null;
  /**
   * The minimum for THIS SKU, or the global default when no override exists.
   * Supplied by the caller; this module has no opinion about what a good level is.
   */
  readonly minQty: number;
  /** True when `minQty` came from a per-SKU override rather than the global default. */
  readonly isOverride: boolean;
}

export interface AvailabilityAssessment {
  readonly sku: string;
  readonly state: AvailabilityState | null;
  readonly quantity: number | null;
  readonly previousQuantity: number | null;
  readonly minQty: number;
  readonly isOverride: boolean;
  /** True when this crossed a boundary since the previous snapshot. */
  readonly changed: boolean;
  readonly reason: string;
}

/**
 * Assesses one SKU.
 *
 * Returns `state: null` when stock is unknown. That is not the same as AVAILABLE:
 * it means the question cannot be answered, and the UI shows it as a gap rather
 * than as a healthy product.
 */
export function assessAvailability(input: ThresholdInput): AvailabilityAssessment {
  const { sku, quantity, previousQuantity, minQty, isOverride } = input;

  const base = { sku, quantity, previousQuantity, minQty, isOverride };

  if (quantity === null) {
    return {
      ...base,
      state: null,
      changed: false,
      reason:
        "No stock record for this SKU, so availability cannot be assessed. This is not " +
        "the same as being out of stock, and no recommendation is made.",
    };
  }

  const below = quantity < minQty;
  const wasBelow = previousQuantity !== null ? previousQuantity < minQty : null;

  if (below) {
    return {
      ...base,
      state: "RECOMMEND_UNAVAILABLE",
      // A first sighting is not a change; without a previous figure we cannot say
      // whether this is new, and claiming it is would create a false alert.
      changed: wasBelow === false,
      reason:
        `${quantity} unit(s) on hand is below the minimum of ${minQty}` +
        `${isOverride ? " (set for this SKU)" : " (global default)"}. ` +
        `Recommend marking it temporarily unavailable on Amazon — this has NOT been done.`,
    };
  }

  // Back in stock: it was below the line at the previous snapshot and is not now.
  if (wasBelow === true) {
    return {
      ...base,
      state: "RECOMMEND_REACTIVATE",
      changed: true,
      reason:
        `Stock has recovered to ${quantity} unit(s), at or above the minimum of ${minQty}. ` +
        `Recommend reactivating the listing on Amazon — this has NOT been done.`,
    };
  }

  return {
    ...base,
    state: "AVAILABLE",
    changed: false,
    reason: `${quantity} unit(s) on hand, at or above the minimum of ${minQty}.`,
  };
}

/**
 * Resolves the minimum for a SKU: per-SKU override, else the global default.
 *
 * An inactive override falls back rather than being treated as zero — zero would
 * mean "never recommend unavailable", silently disabling the alert for that SKU.
 */
export function resolveMinQty(
  sku: string,
  overrides: ReadonlyMap<string, { minQty: number; isActive: boolean }>,
  globalDefault: number
): { minQty: number; isOverride: boolean } {
  const o = overrides.get(sku);
  if (o && o.isActive) return { minQty: o.minQty, isOverride: true };
  return { minQty: globalDefault, isOverride: false };
}

export interface StockHistoryPoint {
  readonly at: string;
  readonly quantity: number | null;
}

export interface StockTrend {
  readonly sku: string;
  readonly points: readonly StockHistoryPoint[];
  /** Change between the first and last REPORTED points, or null. */
  readonly change: number | null;
  /** Days of cover at the recent consumption rate, or null when it cannot be derived. */
  readonly daysOfCover: number | null;
}

/**
 * Stock history and a crude days-of-cover figure.
 *
 * Days of cover is derived from the OBSERVED fall in stock across the window, not
 * from sales: our warehouse stock serves every channel, so Vendor sales alone would
 * understate consumption badly. It is therefore an indicator, and the UI says so.
 * Returns null when stock rose or held steady — there is no meaningful run-out date
 * for something that is not going down.
 */
export function stockTrend(sku: string, points: readonly StockHistoryPoint[]): StockTrend {
  const reported = points.filter((p) => p.quantity !== null);
  if (reported.length < 2) {
    return { sku, points, change: null, daysOfCover: null };
  }

  const first = reported[0]!;
  const last = reported[reported.length - 1]!;
  const change = (last.quantity as number) - (first.quantity as number);

  const days = Math.max(
    1,
    Math.round(
      (Date.parse(`${last.at.slice(0, 10)}T00:00:00Z`) -
        Date.parse(`${first.at.slice(0, 10)}T00:00:00Z`)) /
        86_400_000
    )
  );

  const consumedPerDay = change < 0 ? -change / days : 0;
  const daysOfCover =
    consumedPerDay > 0 && last.quantity !== null
      ? Math.round(((last.quantity as number) / consumedPerDay) * 10) / 10
      : null;

  return { sku, points, change, daysOfCover };
}
