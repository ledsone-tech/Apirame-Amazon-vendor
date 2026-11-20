/**
 * Product cost — and the honest admission that we do not measure it.
 *
 * WHAT WE ACTUALLY HAVE
 * No per-SKU measured cost exists anywhere we can read. `inventory.products` has no
 * cost column; `development.sku_cogs` in BLOS is correctly designed and EMPTY (0
 * rows, verified 2026-11-20); `cppc_cogs_truth_model_v1` has 0 verified values. What
 * does exist is one portfolio rate in `public.thresholds`:
 *
 *     amz_merch_all_uk_cogs_pct = 20   (percentage of selling price)
 *     fulfillment = 'merchant', channel = 'amazon', site = 'uk'
 *
 * Note the scope: that rate is for MERCHANT (seller) business. There is no
 * Vendor-specific rate, so applying it to Vendor economics is an assumption and is
 * labelled as one everywhere it surfaces.
 *
 * WHY `basis` TRAVELS WITH EVERY FIGURE
 * A modelled number rendered like a measured one is precisely the "estimated data
 * presented as verified Amazon Vendor data" the brief forbids. Rather than relying
 * on each screen to remember, the basis is part of the value's type, and the
 * database refuses a row that carries a number without one.
 *
 * A NAMING TRAP THIS FILE EXISTS TO PREVENT
 * Two different things in this project are called "COGS":
 *   - `amazon_vendor_sales.shipped_cogs` — what AMAZON PAID US (our vendor receipts)
 *   - product cost                       — what the goods COST US (modelled here)
 * They are not the same number. Subtracting one from the other by accident produces
 * a plausible, wrong margin, so this module never uses the bare word.
 */

/** How a monetary figure was arrived at. Mirrors the `metric_basis` enum in 0005. */
export type MetricBasis = "MEASURED" | "MODELLED_RATE" | "NONE";

export interface UnitCost {
  /** Cost per unit, or null when none can be established. */
  readonly value: number | null;
  readonly basis: MetricBasis;
  /** Shown next to the figure. Never empty for a modelled value. */
  readonly note: string;
}

export const NO_COST: UnitCost = {
  value: null,
  basis: "NONE",
  note: "No cost is known for this SKU, so no value can be shown.",
};

/**
 * The BLOS rate, as read from `public.thresholds`.
 *
 * Passed in rather than hardcoded: the rate is live configuration owned by another
 * system, and baking 20 into this file would mean a change there silently failing to
 * reach here.
 */
export interface CostRate {
  readonly pctOfSellingPrice: number;
  readonly sourceKey: string;
  /** What the rate is scoped to, e.g. "amazon / merchant / uk". */
  readonly scope: string;
}

/**
 * Models a unit cost from a selling price and the portfolio rate.
 *
 * Returns NONE — not zero — when either input is missing. A SKU with no price would
 * otherwise be valued at 20% of nothing, and a warehouse full of it would read as
 * costing nothing to hold.
 */
export function modelledUnitCost(
  sellingPrice: number | null | undefined,
  rate: CostRate | null
): UnitCost {
  if (rate === null) {
    return {
      value: null,
      basis: "NONE",
      note: "No cost rate is configured, so no cost can be modelled.",
    };
  }
  if (sellingPrice === null || sellingPrice === undefined || !Number.isFinite(sellingPrice) || sellingPrice <= 0) {
    return {
      value: null,
      basis: "NONE",
      note: "No selling price is known for this SKU, so the cost rate has nothing to apply to.",
    };
  }

  return {
    value: Math.round(sellingPrice * (rate.pctOfSellingPrice / 100) * 1e4) / 1e4,
    basis: "MODELLED_RATE",
    note:
      `Modelled at ${rate.pctOfSellingPrice}% of selling price using ${rate.sourceKey} ` +
      `(${rate.scope}). This is a portfolio rate, not a measured cost for this SKU, and ` +
      `its scope is merchant rather than Vendor.`,
  };
}

/**
 * Parses a price from the Whole Mapping sheet.
 *
 * The sheet is operator-maintained, so the same column holds `109.89` and `£62.64`
 * and occasionally a stray space or a comma. Returns null rather than NaN or 0 for
 * anything it cannot read, so an unparseable price becomes a visible gap instead of
 * a free product.
 */
export function parseSheetPrice(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).replace(/[£$€\s,]/g, "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  // A negative or zero price is not a price; it is almost always a placeholder.
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** A measured cost supplied and approved by a person. */
export function measuredUnitCost(value: number, source: string): UnitCost {
  return {
    value: Math.round(value * 1e4) / 1e4,
    basis: "MEASURED",
    note: `Measured cost from ${source}.`,
  };
}

/**
 * Extends a unit cost over a quantity.
 *
 * Both inputs must be present. The brief's rule — never silently replace missing
 * data with zero where that would mislead — bites hardest here, because a total of
 * £0 is the most reassuring possible way to render "we have no idea".
 */
export function extendCost(
  quantity: number | null,
  unit: UnitCost
): { value: number | null; basis: MetricBasis; note: string } {
  if (quantity === null || unit.value === null) {
    return {
      value: null,
      basis: "NONE",
      note:
        quantity === null
          ? "No stock record for this SKU, so there is nothing to value."
          : unit.note,
    };
  }
  return {
    value: Math.round(quantity * unit.value * 100) / 100,
    basis: unit.basis,
    note: unit.note,
  };
}
