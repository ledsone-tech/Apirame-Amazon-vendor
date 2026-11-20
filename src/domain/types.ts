/** Shared domain types. Deliberately free of any DOM, React, Supabase or MCP types:
 *  this module is imported by both the browser preview and the server-side authority. */

export type Market = "UK" | "DE";
export type PoType = "Weekly" | "Bulk";

/** UK units, DE unit, and the Bulk-only UK merged units (requirements PDF rule 10). */
export type UkUnit = "F2&F3" | "Unit 3" | "Unit 4";
export type DeUnit = "Germany";
export type Unit = UkUnit | DeUnit;
export type MergedUnit = "F2&F3 + Unit 3" | "F2&F3 + Unit 3 + Unit 4";

/** Statuses a line can carry instead of a unit. Strings match the original dashboard
 *  exactly, because they are shown to operators and used by the Out-of-stock filter. */
export type OutStatus =
  | "No stock"
  | "No stock record"
  | "Stock not loaded"
  | "Cut (manual)"
  | "Cut (low value)"
  | "Cut (MOS / stock)"
  | "Expected 0"
  | `Low stock (<${number})`
  | "Low stock (combo parts)";

export type WarehouseAssignment = Unit | OutStatus | "";

/** Warehouse ids verified against inventory.warehouse in Phase 1 (evidence/08 S3). */
export const WAREHOUSE_IDS = {
  UK: { "F2&F3": 33, "Unit 3": 1, "Unit 4": 8, "Unit 18": 6 },
  DE: { Duisburg: 5, "Trossingen S": 7, "Trossingen K": 10 },
} as const;

/** Per-market configuration. `slots` is the ORDER of the four stock columns that
 *  `StockTable` values carry, which is how the original dashboard indexes them. */
export interface MarketConfig {
  readonly market: Market;
  readonly units: readonly Unit[];
  /** Column labels shown in the Stock Check table. */
  readonly columns: readonly string[];
  /** Warehouse ids in slot order; -1 means the slot is unused for this market. */
  readonly warehouseIds: readonly [number, number, number, number];
  /** `order_management.orders.market_place` values, for the 30-day seller sales query. */
  readonly marketPlaceIds: readonly string[];
  /**
   * Amazon's own marketplace id, as `amazon_vendor_sales.marketplace_id` carries it.
   * Distinct from `marketPlaceIds` above, which are LEDSone's internal
   * `order_management.market_place` row ids — the two are easy to confuse and name
   * almost the same thing.
   */
  readonly amazonMarketplaceId: string;
  /** The currency vendor figures arrive in. Verified single-valued per market. */
  readonly vendorCurrency: string;
  /**
   * Whether Amazon Vendor (1P) sales exist for this market.
   *
   * UK only, and that is a FACT ABOUT THE BUSINESS, not a missing feed: confirmed
   * 2026-11-20 that LEDSone does not trade 1P in Germany. A DE vendor screen must
   * therefore say "no Vendor data for this market" rather than render as though
   * data were on its way. See docs/phase5/feasibility-matrix.md (RC3).
   */
  readonly hasVendorSales: boolean;
}

export const MARKETS: Record<Market, MarketConfig> = {
  UK: {
    market: "UK",
    units: ["F2&F3", "Unit 3", "Unit 4"],
    columns: ["F2&F3", "Unit 3", "Unit 4"],
    warehouseIds: [33, 1, 8, 6],
    // Corrected 2026-11-20: this read ["23", "10"], but 10 is GERMANY'S id, so a UK
    // seller-sales query would have silently included DE orders. Declared in Phase 1
    // and never consumed, so nothing depended on the wrong value; Phase 5 is the
    // first caller. Verified against order_management.market_place: UK = 23, DE = 10.
    marketPlaceIds: ["23"],
    amazonMarketplaceId: "A1F83G8C2ARO7P",
    vendorCurrency: "GBP",
    hasVendorSales: true,
  },
  DE: {
    market: "DE",
    units: ["Germany"],
    columns: ["Duisburg", "Trossingen S", "Trossingen K"],
    warehouseIds: [5, 7, 10, -1],
    marketPlaceIds: ["10"],
    amazonMarketplaceId: "A1PA6795UKMFR9",
    // Stated for completeness. No DE vendor row exists, so nothing reads it today.
    vendorCurrency: "EUR",
    hasVendorSales: false,
  },
};

/** One row of the Amazon Vendor Central "Edit Line Items" export, preserved verbatim.
 *  `raw` is authoritative; the typed fields are a projection for filtering only. */
export interface PoLine {
  /** 1-based position in the uploaded file. Part of the canonical identity. */
  readonly rowOrdinal: number;
  /** Every column exactly as parsed, as text. Never mutated. */
  readonly raw: Readonly<Record<string, string>>;
  readonly po: string;
  readonly vendor: string;
  /** Amazon fulfilment centre, e.g. "BHX4 - Coventry, West Midlands". */
  readonly amazonFc: string;
  readonly asin: string;
  readonly externalId: string;
  readonly externalIdType: string;
  readonly modelNumber: string;
  readonly title: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly quantityRequested: number;
  readonly expectedQuantity: number;
  readonly unitCost: number;
  readonly currencyCode: string;
}

export interface ParsedPo {
  readonly header: readonly string[];
  readonly lines: readonly PoLine[];
  /** Rows dropped as blank, with their original index, so nothing vanishes silently. */
  readonly droppedBlankRows: readonly number[];
  readonly parseErrors: readonly string[];
}

/** SKU -> stock in the four market slots. Keys are upper-cased. */
export type StockTable = Readonly<Record<string, readonly number[]>>;

export interface StockSnapshot {
  readonly table: StockTable;
  /** Human-readable as-at label. Never present a cached figure as live. */
  readonly at: string;
  readonly isLive: boolean;
}

/** Result of resolving one component SKU to the stock it draws on. */
export interface StockResolution {
  /** The SKU whose stock is actually used (a pack resolves to its base SKU). */
  readonly sku: string;
  /** Pack size: 1 for a single, 2 for `2PK`, 10 for `APK`. */
  readonly packSize: number;
  /** Stock in pieces, by market slot. */
  readonly pieces: readonly number[];
  /** True when the SKU is stocked in its own right (WCB/CL/CNP), so no base lookup. */
  readonly isSpecialCode: boolean;
}

export interface MappingRecord {
  readonly asin: string;
  readonly channel: string;
  readonly listingsSku: string;
  readonly correctSku: string;
  readonly ean: string;
  readonly imageUrl: string;
  readonly fbmPrice: string;
  readonly vendorPrice: string;
}

/** Operator decisions. Kept strictly separate from imported PO data. */
export interface LineDecision {
  /** null / absent means "follow rule 1": Send Qty = Expected Quantity. */
  readonly sendQty?: number | null;
  /** null / absent means "Auto": follow rules 5 and 6. */
  readonly warehouseManual?: Unit | null;
}

export type KeepCut = "keep" | "cut";

export interface WarehouseSelectionSettings {
  /** Default 50, editable, and switchable per requirements PDF rule 5. */
  readonly threshold: number;
  readonly thresholdEnabled: boolean;
}

export interface MinimumValueSettings {
  /** Default 30 per requirements PDF rule 8. */
  readonly minimum: number;
  readonly autoCutEnabled: boolean;
  /** Per-(batch, FC) overrides. Keyed by FC code within one batch. */
  readonly overrides: Readonly<Record<string, KeepCut>>;
}

/** A line after rules 1-9 have been applied. */
export interface ResolvedLine {
  readonly line: PoLine;
  readonly identity: string;
  readonly correctSku: string;
  readonly isMapped: boolean;
  readonly stockSkuLabel: string;
  readonly stockBySlot: readonly (number | "")[];
  /** Unit, or an out-of-stock status. */
  readonly assignment: WarehouseAssignment;
  /** The rule-derived assignment, before any manual override. */
  readonly autoAssignment: WarehouseAssignment;
  readonly isManualWarehouse: boolean;
  readonly sendQty: number;
  readonly isManualQty: boolean;
  readonly isFcCut: boolean;
  readonly tooltip: string;
}

export interface FcValueRow {
  readonly fc: string;
  readonly lines: number;
  readonly expectedUnits: number;
  readonly sendUnits: number;
  readonly value: number;
  readonly currency: string;
  readonly belowMinimum: boolean;
  readonly cut: boolean;
  readonly overridden: boolean;
}
