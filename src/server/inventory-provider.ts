/**
 * Server-side READ-ONLY inventory provider.
 *
 * The browser never connects to PostgreSQL. This module turns a set of component
 * SKUs into the `StockTable` the domain already understands, and it is the only
 * place that knows how inventory is shaped.
 *
 * It takes an injected `QueryFn` rather than opening its own connection, for two
 * reasons: every branch below is testable without a database, and the credential
 * handling stays in one small file (`db.ts`) that this one cannot leak.
 *
 * WHAT IS VERIFIED, AND WHEN
 * The facts this file relies on were re-checked against the live `ledsone` replica
 * on 2026-11-19, not taken from the Phase 2 report:
 *
 *   - role `dbhub_readonly`; SELECT true, INSERT/UPDATE/DELETE false on
 *     inventory.products and inventory.physical_product_stock. Read-only is
 *     enforced by GRANTs, which is stronger than a read-only transaction: the
 *     server refuses a write whatever the client sends.
 *   - `inventory.physical_product_stock` columns are (inventory, warehouse,
 *     quantity, reserved_quantity, …). `inventory` is the product id; there is NO
 *     foreign key to products, so a join can silently drop rows.
 *   - all seven approved warehouse ids exist in `inventory.warehouse`.
 *
 * THE WAREHOUSE 33 LABEL
 * The approved business mapping calls warehouse 33 "F2&F3". The database calls it
 * "unit5". The business mapping wins — `WAREHOUSE_IDS` in src/domain/types.ts is the
 * authority and this module never reads a warehouse NAME from the database, only an
 * id. A future reader comparing the two should not "correct" either one.
 *
 * ABSENT IS NOT ZERO
 * A SKU with no product row is OMITTED from the table, never written as 0. The
 * domain treats an absent key as "no stock record" (`resolveStock` returns null) and
 * a zero as "genuinely out of stock". Conflating them would turn "we do not know"
 * into "do not ship", which is a quantity decision this code has no business making.
 */
import { MARKETS, type Market, type StockSnapshot } from "../domain/types.js";

/** One row as returned by the driver. Deliberately loose: the driver decides types. */
export type QueryRow = Record<string, unknown>;

/**
 * A parameterised query. Values are ALWAYS bound, never interpolated — the SKU set
 * originates in an operator-uploaded spreadsheet.
 */
export type QueryFn = (sql: string, params: readonly unknown[]) => Promise<{ rows: QueryRow[] }>;

/** Hard ceiling on one request. ~500 PO lines expand to a few hundred components. */
export const MAX_SKUS = 5_000;
/** Longest SKU seen in inventory.products is far below this. */
export const MAX_SKU_LENGTH = 128;

export interface SkuValidation {
  readonly accepted: readonly string[];
  /** Rejected inputs with the reason, so nothing is dropped silently. */
  readonly rejected: readonly { readonly sku: string; readonly reason: string }[];
}

/**
 * Validates and de-duplicates the requested SKUs.
 *
 * Note what this does NOT do: it does not apply the original dashboard's
 * `/^[A-Z0-9_\-]+$/` whitelist. That whitelist was the legacy injection guard, and
 * because this provider binds parameters it is no longer needed for safety. It is
 * also wrong as a filter: real rows in `inventory.products` contain spaces and lower
 * case (e.g. "3528 blue 5m Strip light"), so the whitelist would discard legitimate
 * SKUs. Phase 1 verified that all 328 components of the sample PO happen to pass it,
 * so this is a latent gap rather than a live defect — but it is not one worth
 * rebuilding into the replacement.
 *
 * What is still rejected is anything that cannot be a SKU at all: empty, over-long,
 * or carrying control characters.
 */
export function validateSkus(skus: readonly string[]): SkuValidation {
  const accepted: string[] = [];
  const rejected: { sku: string; reason: string }[] = [];
  const seen = new Set<string>();

  for (const raw of skus) {
    const sku = String(raw ?? "").trim();
    if (!sku) {
      rejected.push({ sku: String(raw ?? ""), reason: "empty" });
      continue;
    }
    if (sku.length > MAX_SKU_LENGTH) {
      rejected.push({ sku: sku.slice(0, 32) + "…", reason: `longer than ${MAX_SKU_LENGTH}` });
      continue;
    }
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(sku)) {
      rejected.push({ sku, reason: "control characters" });
      continue;
    }
    const key = sku.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    accepted.push(sku);

    if (accepted.length >= MAX_SKUS) {
      rejected.push({ sku: "…", reason: `request capped at ${MAX_SKUS} SKUs` });
      break;
    }
  }

  return { accepted, rejected };
}

export interface StockDiagnostics {
  readonly requested: number;
  readonly matched: number;
  /** Requested SKUs with no product row. Absent from the table, NOT zeroed. */
  readonly unmatched: readonly string[];
  /** Matched only after case/whitespace folding, with what they matched. */
  readonly folded: readonly { readonly requested: string; readonly matched: string }[];
  /**
   * Requested SKUs whose folded form matches more than one product. Deliberately
   * left UNRESOLVED and reported: picking one arbitrarily would attach a quantity to
   * the wrong product. Zero such keys exist in inventory.products today, but that is
   * a property of the data and not a guarantee.
   */
  readonly ambiguous: readonly { readonly requested: string; readonly candidates: number }[];
  /** SKUs with a negative quantity in at least one slot — a source-data anomaly. */
  readonly negative: readonly string[];
  readonly rejected: readonly { readonly sku: string; readonly reason: string }[];
}

export interface StockFetchResult {
  readonly snapshot: StockSnapshot;
  readonly diagnostics: StockDiagnostics;
}

/**
 * Pass 1 — exact match. Uses the unique index on `inventory.products(sku)`, measured
 * at 21.6 ms for the real 328-SKU refresh (Phase 2 §4); the case-folded form costs
 * 5-18x more, which is why it is a fallback over the misses rather than the
 * predicate for everything.
 *
 * `$2..$5` are the market's warehouse ids in SLOT ORDER, so the four output columns
 * line up with the `StockTable` slot order the domain indexes by. `$6` is the same
 * ids as an array, which lets the inner scan restrict to the market's warehouses.
 */
const PASS_1_SQL = `
  select p.sku                                                      as matched,
         w.sku                                                      as requested,
         coalesce(t.s1, 0)                                          as s1,
         coalesce(t.s2, 0)                                          as s2,
         coalesce(t.s3, 0)                                          as s3,
         coalesce(t.s4, 0)                                          as s4
  from unnest($1::text[]) w(sku)
  join inventory.products p on p.sku = w.sku
  join lateral (
    select sum(case when s.warehouse = $2 then s.quantity end) s1,
           sum(case when s.warehouse = $3 then s.quantity end) s2,
           sum(case when s.warehouse = $4 then s.quantity end) s3,
           sum(case when s.warehouse = $5 then s.quantity end) s4
    from inventory.physical_product_stock s
    where s.inventory = p.id and s.warehouse = any($6::int[])
  ) t on true
`;

/**
 * Pass 2 — case- and whitespace-insensitive, over the misses only.
 *
 * 23 products are not upper-case and 17 carry whitespace padding, so an exact match
 * alone silently misses up to 40 of 45,998. `candidates` is carried out of the query
 * so an ambiguous fold is reported rather than resolved by luck.
 */
const PASS_2_SQL = `
  select p.sku                                                      as matched,
         w.sku                                                      as requested,
         count(*) over (partition by upper(btrim(w.sku)))           as candidates,
         coalesce(t.s1, 0)                                          as s1,
         coalesce(t.s2, 0)                                          as s2,
         coalesce(t.s3, 0)                                          as s3,
         coalesce(t.s4, 0)                                          as s4
  from unnest($1::text[]) w(sku)
  join inventory.products p on upper(btrim(p.sku)) = upper(btrim(w.sku))
  join lateral (
    select sum(case when s.warehouse = $2 then s.quantity end) s1,
           sum(case when s.warehouse = $3 then s.quantity end) s2,
           sum(case when s.warehouse = $4 then s.quantity end) s3,
           sum(case when s.warehouse = $5 then s.quantity end) s4
    from inventory.physical_product_stock s
    where s.inventory = p.id and s.warehouse = any($6::int[])
  ) t on true
`;

function toInt(v: unknown): number {
  // pg returns bigint/numeric as a string to avoid precision loss.
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/**
 * Reads stock for `skus` in one market. Read-only: nothing here writes, and the role
 * it runs as could not write if it tried.
 */
export async function fetchStock(
  options: { readonly market: Market; readonly skus: readonly string[] },
  query: QueryFn,
  now: () => Date = () => new Date()
): Promise<StockFetchResult> {
  const { market } = options;
  const ids = MARKETS[market].warehouseIds;
  const { accepted, rejected } = validateSkus(options.skus);

  const table: Record<string, number[]> = {};
  const folded: { requested: string; matched: string }[] = [];
  const ambiguous: { requested: string; candidates: number }[] = [];
  const negative: string[] = [];

  // `-1` marks an unused slot (DE has three warehouses, not four). No warehouse has
  // id -1, so the sum is simply always NULL -> 0 for that slot.
  const params = [accepted, ids[0], ids[1], ids[2], ids[3], ids.filter((i) => i >= 0)];

  const record = (requestedSku: string, row: QueryRow): void => {
    const slots = [toInt(row.s1), toInt(row.s2), toInt(row.s3), toInt(row.s4)];
    const key = requestedSku.trim().toUpperCase();
    table[key] = slots;
    if (slots.some((n) => n < 0)) negative.push(key);
  };

  if (accepted.length > 0) {
    const pass1 = await query(PASS_1_SQL, params);
    for (const row of pass1.rows) record(String(row.requested ?? ""), row);

    // Only the misses go through the expensive predicate.
    const misses = accepted.filter((s) => !(s.trim().toUpperCase() in table));
    if (misses.length > 0) {
      const pass2 = await query(PASS_2_SQL, [misses, ...params.slice(1)]);
      for (const row of pass2.rows) {
        const requested = String(row.requested ?? "");
        const candidates = toInt(row.candidates);
        if (candidates > 1) {
          // Report, do not guess. Recorded once per requested SKU.
          if (!ambiguous.some((a) => a.requested === requested)) {
            ambiguous.push({ requested, candidates });
          }
          continue;
        }
        record(requested, row);
        folded.push({ requested, matched: String(row.matched ?? "") });
      }
    }
  }

  const unmatched = accepted.filter((s) => !(s.trim().toUpperCase() in table));

  return {
    snapshot: {
      table,
      // A retrieval timestamp, not a data timestamp. The figures were true at the
      // moment of the query; the UI shows this next to the stock so an operator can
      // judge for themselves whether it is stale.
      at: now().toISOString(),
      // True only because this came from the database in this request. The import
      // path sets false, and nothing may present a cached figure as live.
      isLive: true,
    },
    diagnostics: {
      requested: accepted.length,
      matched: Object.keys(table).length,
      unmatched,
      folded,
      ambiguous,
      negative,
      rejected,
    },
  };
}
