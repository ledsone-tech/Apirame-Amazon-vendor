/**
 * Module 1 — PO alerts and lifecycle tracking.
 *
 * WHAT THIS MODULE IS ALLOWED TO CLAIM
 * The requirement asks the system to "automatically detect new Purchase Orders
 * received from Amazon Vendor Central". We cannot: there is no PO table anywhere in
 * the LEDSone estate, and no authorised Vendor Central API. Searched every column of
 * all 18 schemas for `%purchase%` and `%po_number%` — the only hits are advertising
 * counters and `suppliers.orders`, which is inbound supplier containers with no
 * Amazon PO number, no ASIN and no unit price.
 *
 * What we CAN detect is an operator uploading a PO file. So every alert this module
 * produces says "New imported PO", never "New Amazon PO received". The difference is
 * not pedantry: the first is a fact about our own system, the second is a claim about
 * Amazon's that nobody here can stand behind.
 *
 * LIFECYCLE IS OPERATOR-MAINTAINED
 * Acceptance, dispatch, delivery and receiving are Amazon-side states that appear in
 * no source we hold. They are recorded by people, stamped `source: 'manual'`, and the
 * schema carries `'amazon'` from day one so a future authorised API can overwrite a
 * value without a migration and without silently relabelling a person's entry.
 */

/** The four Amazon-side states the PDF asks for, in the order they occur. */
export const LIFECYCLE_STEPS = ["accepted", "dispatched", "delivered", "received"] as const;
export type LifecycleStep = (typeof LIFECYCLE_STEPS)[number];

export type LifecycleSource = "manual" | "amazon";

export interface PoLineLike {
  readonly po: string;
  readonly asin: string;
  readonly amazonFc: string;
  readonly expectedQty: number;
  readonly unitCost: number;
  readonly currencyCode: string;
  readonly windowStart?: string | null;
  readonly windowEnd?: string | null;
}

export interface CurrencyTotal {
  readonly currency: string;
  readonly value: number;
  readonly lines: number;
  readonly units: number;
}

export interface PoBatchSummary {
  readonly poNumbers: readonly string[];
  readonly lineCount: number;
  readonly asinCount: number;
  readonly fcCount: number;
  readonly units: number;
  /**
   * Value PER CURRENCY, never one figure.
   *
   * The PO sample supplied with the brief is 100% EUR while Vendor sales are 100%
   * GBP. There is no exchange rate in this system and inventing one would fabricate
   * a financial metric, so a mixed batch reports two totals and the UI shows both.
   */
  readonly totals: readonly CurrencyTotal[];
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
}

export function summarisePoBatch(lines: readonly PoLineLike[]): PoBatchSummary {
  const poNumbers = new Set<string>();
  const asins = new Set<string>();
  const fcs = new Set<string>();
  const byCurrency = new Map<string, { value: number; lines: number; units: number }>();

  let units = 0;
  let windowStart: string | null = null;
  let windowEnd: string | null = null;

  for (const l of lines) {
    if (l.po) poNumbers.add(l.po);
    if (l.asin) asins.add(l.asin);
    if (l.amazonFc) fcs.add(l.amazonFc);

    const qty = Number.isFinite(l.expectedQty) ? l.expectedQty : 0;
    units += qty;

    const currency = (l.currencyCode || "").trim().toUpperCase() || "UNKNOWN";
    const bucket = byCurrency.get(currency) ?? { value: 0, lines: 0, units: 0 };
    bucket.value += qty * (Number.isFinite(l.unitCost) ? l.unitCost : 0);
    bucket.lines += 1;
    bucket.units += qty;
    byCurrency.set(currency, bucket);

    if (l.windowStart && (windowStart === null || l.windowStart < windowStart)) windowStart = l.windowStart;
    if (l.windowEnd && (windowEnd === null || l.windowEnd > windowEnd)) windowEnd = l.windowEnd;
  }

  const totals: CurrencyTotal[] = [...byCurrency.entries()]
    .map(([currency, b]) => ({
      currency,
      value: Math.round(b.value * 100) / 100,
      lines: b.lines,
      units: b.units,
    }))
    .sort((a, b) => b.value - a.value);

  return {
    poNumbers: [...poNumbers].sort(),
    lineCount: lines.length,
    asinCount: asins.size,
    fcCount: fcs.size,
    units,
    totals,
    windowStart,
    windowEnd,
  };
}

export interface PoAlertInput {
  readonly batchId: number | string;
  readonly market: string;
  readonly poType: string;
  readonly filename: string;
  readonly uploadedAt: string;
  readonly summary: PoBatchSummary;
}

export interface PoAlert {
  /** Stable per batch, so re-evaluating the same batch updates rather than duplicates. */
  readonly dedupeKey: string;
  readonly title: string;
  readonly severity: "high";
  readonly detail: Record<string, unknown>;
}

/**
 * Builds the alert for a newly imported batch.
 *
 * The title is deliberately plain and deliberately about US: an operator reading
 * "New imported PO" knows somebody uploaded a file. "New Amazon PO received" would
 * imply the system is watching Amazon, which it is not.
 */
export function buildPoAlert(input: PoAlertInput): PoAlert {
  const { summary } = input;
  const valueText = summary.totals
    .map((t) => `${t.currency} ${t.value.toLocaleString("en-GB", { minimumFractionDigits: 2 })}`)
    .join(" + ");

  const poText =
    summary.poNumbers.length === 1
      ? `PO ${summary.poNumbers[0]}`
      : `${summary.poNumbers.length} POs`;

  return {
    dedupeKey: `PO_IMPORTED:${input.market}:${input.batchId}`,
    title: `New imported PO — ${poText}, ${summary.lineCount} lines, ${valueText || "no value"}`,
    severity: "high",
    detail: {
      note:
        "Detected when an operator imported a PO file. This system has no connection " +
        "to Amazon Vendor Central and cannot know when Amazon issues a PO.",
      batchId: input.batchId,
      market: input.market,
      poType: input.poType,
      filename: input.filename,
      uploadedAt: input.uploadedAt,
      poNumbers: summary.poNumbers,
      lineCount: summary.lineCount,
      asinCount: summary.asinCount,
      fcCount: summary.fcCount,
      units: summary.units,
      totals: summary.totals,
      windowStart: summary.windowStart,
      windowEnd: summary.windowEnd,
    },
  };
}

export interface LifecycleRecord {
  readonly accepted_at?: string | null;
  readonly dispatched_at?: string | null;
  readonly delivered_at?: string | null;
  readonly received_at?: string | null;
  readonly source?: LifecycleSource | null;
}

export interface LifecycleView {
  readonly step: LifecycleStep;
  readonly at: string | null;
  readonly done: boolean;
  readonly source: LifecycleSource | null;
}

const COLUMN: Record<LifecycleStep, keyof LifecycleRecord> = {
  accepted: "accepted_at",
  dispatched: "dispatched_at",
  delivered: "delivered_at",
  received: "received_at",
};

/** The four steps with their timestamps, in order. */
export function lifecycleView(record: LifecycleRecord | null): LifecycleView[] {
  return LIFECYCLE_STEPS.map((step) => {
    const at = record ? ((record[COLUMN[step]] as string | null | undefined) ?? null) : null;
    return { step, at, done: at !== null, source: at !== null ? (record?.source ?? "manual") : null };
  });
}

/** The furthest step reached, or null when nothing has been recorded. */
export function furthestStep(record: LifecycleRecord | null): LifecycleStep | null {
  let furthest: LifecycleStep | null = null;
  for (const v of lifecycleView(record)) if (v.done) furthest = v.step;
  return furthest;
}

export class LifecycleOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LifecycleOrderError";
  }
}

/**
 * Validates a proposed lifecycle update.
 *
 * The steps are ordered in reality, so a delivery cannot predate its dispatch. This
 * refuses rather than reorders: a date out of order is far more likely to be a typo
 * than a genuine event, and silently sorting it would hide the mistake.
 *
 * It does NOT require the steps to be filled in order — a PO can be marked received
 * without anybody having recorded the dispatch, which happens constantly in practice.
 */
export function validateLifecycle(record: LifecycleRecord): void {
  const stamps = LIFECYCLE_STEPS.map((s) => ({
    step: s,
    at: (record[COLUMN[s]] as string | null | undefined) ?? null,
  })).filter((x) => x.at !== null) as { step: LifecycleStep; at: string }[];

  for (let i = 1; i < stamps.length; i++) {
    const previous = stamps[i - 1]!;
    const current = stamps[i]!;
    if (current.at < previous.at) {
      throw new LifecycleOrderError(
        `${current.step} (${current.at.slice(0, 10)}) cannot be earlier than ` +
          `${previous.step} (${previous.at.slice(0, 10)}). Check the dates rather than ` +
          `recording them out of order.`
      );
    }
  }
}
