/**
 * Amazon Vendor (1P) sales — the normalised shape the rest of the application uses.
 *
 * The ONLY source of these figures is `order_management.amazon_vendor_sales` in the
 * `ledsone` replica. Everything else in that database named "amazon" is Seller
 * Central (3P), and the two must never be added together or shown under one label.
 * See docs/phase5/database-source-map.md.
 */

/**
 * The two reporting grains Amazon publishes. They OVERLAP — the same sale appears in
 * a DAY row and in that month's MONTH row — so a figure is always computed from one
 * grain or the other, never from both.
 *
 * Their coverage differs sharply, which decides which to use:
 *   MONTH  2023-09-01 onward  — 38 months. The only grain long enough for a
 *                               "last three months" rule.
 *   DAY    2026-08-16 onward  — about three months. Computing a 3-month window from
 *                               DAY would sit on the edge of its own history and
 *                               report every older product as a non-seller.
 */
export type VendorPeriodType = "DAY" | "MONTH";

/** One ASIN's figures for one period. The grain is (asin, periodType, startDate). */
export interface VendorPeriod {
  readonly asin: string;
  readonly periodType: VendorPeriodType;
  /** ISO date, inclusive. */
  readonly startDate: string;
  /** ISO date, inclusive. */
  readonly endDate: string;
  readonly marketplaceId: string;
  readonly currencyCode: string;

  /**
   * Every metric is `number | null`, and null means "Amazon did not report it" —
   * NOT zero. Zero is a real business fact ("nothing sold"); null is the absence of
   * one. Collapsing them would turn "we do not know" into "it did not sell", which
   * is the difference between a correct no-sales alert and a false one.
   */
  readonly orderedUnits: number | null;
  readonly orderedRevenue: number | null;
  readonly shippedUnits: number | null;
  /**
   * What AMAZON PAID LEDSONE for the units shipped — our vendor receipts.
   *
   * This is NOT our product cost, although both are called "COGS". Our own cost of
   * goods does not exist in any readable database; it is modelled at a 20% rate (see
   * docs/phase5/cost-source-investigation.md). Subtracting one from the other by
   * accident would produce a plausible, wrong margin, so the application calls this
   * `vendorReceipts` wherever it is presented.
   */
  readonly shippedCogs: number | null;
  /** What Amazon's customers paid — Amazon's retail price × units. */
  readonly shippedRevenue: number | null;
  /**
   * Vendor 1P returned units.
   *
   * Its denominator (`shippedUnits`) is on this same row, so a return rate built
   * from the two cannot be inflated by a join. Nothing from
   * `customer_service.amazon_returns` may be used here: that table is fbm/fba only.
   */
  readonly customerReturns: number | null;
  readonly lastUpdatedDate: string | null;
}

/** A problem found while normalising, recorded rather than silently dropped. */
export interface VendorDataIssue {
  readonly severity: "info" | "warning" | "error";
  readonly code: VendorIssueCode;
  readonly entity: "asin" | "period";
  readonly entityKey: string;
  readonly detail: string;
}

export type VendorIssueCode =
  /** Report-total rows, excluded at the boundary. Expected, hence info. */
  | "PERIOD_TOTAL_EXCLUDED"
  | "MISSING_ASIN"
  | "MISSING_DATE"
  | "UNKNOWN_PERIOD_TYPE"
  | "INVALID_WINDOW"
  /** A marketplace other than the one this market expects. */
  | "MARKETPLACE_MISMATCH"
  /** A currency other than the one this market expects — never silently converted. */
  | "CURRENCY_MISMATCH"
  | "NEGATIVE_UNITS"
  /** More returns than units shipped in the same period. */
  | "RETURNS_EXCEED_SHIPPED"
  | "DUPLICATE_PERIOD";

export interface VendorNormaliseResult {
  readonly periods: readonly VendorPeriod[];
  readonly issues: readonly VendorDataIssue[];
  readonly counts: {
    readonly read: number;
    readonly kept: number;
    readonly periodTotalsExcluded: number;
    readonly rejected: number;
  };
}
