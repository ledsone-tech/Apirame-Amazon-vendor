/**
 * UNRESOLVED BUSINESS DECISIONS — Q1, Q2, Q9
 * ==========================================
 * Phase 1 found three questions that the requirements PDF does not answer, and in
 * one case contradicts itself on. They are isolated here so that:
 *
 *   - no rule engine hard-codes an unapproved answer;
 *   - each option is executable, so the business can be shown real numbers from the
 *     real PO instead of being asked to decide in the abstract;
 *   - finalising a decision is a one-line configuration change, not a code change.
 *
 * Every policy therefore carries an explicit `status` of "UNRESOLVED" plus the
 * behaviour the ORIGINAL dashboard exhibits, so "what does it do today?" and "what
 * should it do?" never get conflated.
 *
 * NOTHING HERE MAY BE PROMOTED TO "APPROVED" WITHOUT WRITTEN BUSINESS SIGN-OFF.
 */

export type DecisionStatus = "UNRESOLVED" | "APPROVED";

// ---------------------------------------------------------------------------
// Q1 — canonical PO line identity
// ---------------------------------------------------------------------------
/**
 * The PDF (S4.3) keys manual Send Qty and manual warehouse on "PO + ASIN".
 * Phase 1 found that this is unique across all 530 available PO lines, but only
 * because no PO in either sample spans more than one Amazon FC. A Bulk PO that did
 * would make two lines share one manual quantity, silently.
 *
 * `batch-row-ordinal` is unique by construction for any file. It is the recommended
 * option and it cannot be wrong; `po-asin` is retained only so the collision risk
 * can be measured and demonstrated.
 */
export type LineIdentityMode = "batch-row-ordinal" | "po-asin" | "po-asin-fc-window";

export interface LineIdentityPolicy {
  readonly status: DecisionStatus;
  readonly mode: LineIdentityMode;
  /** What the original dashboard does: `row.key = PO + "|" + ASIN`. */
  readonly legacyMode: "po-asin";
  readonly question: string;
}

export const LINE_IDENTITY_POLICY: LineIdentityPolicy = {
  status: "UNRESOLVED",
  mode: "batch-row-ordinal",
  legacyMode: "po-asin",
  question:
    "Q1: Can one PO ever contain the same ASIN twice (two FCs, two delivery windows, " +
    "or two line items at different unit costs)? Until answered, decisions are keyed " +
    "on batch id + source row ordinal, which is safe under either answer.",
};

export interface IdentityInput {
  readonly batchId: string;
  readonly rowOrdinal: number;
  readonly po: string;
  readonly asin: string;
  readonly amazonFc: string;
  readonly windowStart: string;
}

export function lineIdentity(
  input: IdentityInput,
  policy: LineIdentityPolicy = LINE_IDENTITY_POLICY
): string {
  switch (policy.mode) {
    case "batch-row-ordinal":
      return `${input.batchId}#${input.rowOrdinal}`;
    case "po-asin":
      return `${input.po}|${input.asin}`;
    case "po-asin-fc-window":
      return `${input.po}|${input.asin}|${input.amazonFc}|${input.windowStart}`;
  }
}

/** Reproduces the legacy key exactly, for characterisation and collision measurement. */
export function legacyLineKey(po: string, asin: string): string {
  return `${po}|${asin}`;
}

// ---------------------------------------------------------------------------
// Q2 — is the 50-piece threshold evaluated in pieces or in equivalent packs?
// ---------------------------------------------------------------------------
/**
 * The PDF says both:
 *   rule 4 — packs "use the single SKU's stock in pieces DIVIDED BY THE PACK SIZE";
 *   rule 5 — take the first warehouse where the main product has "at least 50 PIECES".
 *
 * The original dashboard implements rule 5: it compares raw pieces and never divides
 * (the only division by pack size is inside the undocumented months-of-stock cap).
 *
 * Worked example, SKU `ABC2PK`, base stock 60 pieces, threshold 50:
 *   "pieces" -> 60 >= 50            -> warehouse qualifies
 *   "packs"  -> floor(60/2) = 30    -> 30 < 50 -> warehouse does NOT qualify
 *
 * This changes routing for a large share of lines, so it must not be guessed.
 */
export type PackThresholdMode = "pieces" | "equivalent-packs";

export interface PackThresholdPolicy {
  readonly status: DecisionStatus;
  readonly mode: PackThresholdMode;
  /** What the original dashboard does. */
  readonly legacyMode: "pieces";
  readonly question: string;
}

export const PACK_THRESHOLD_POLICY: PackThresholdPolicy = {
  status: "UNRESOLVED",
  // Defaults to the legacy behaviour so that extracting logic changes nothing.
  mode: "pieces",
  legacyMode: "pieces",
  question:
    "Q2: For a pack SKU, is the 50-unit threshold measured in individual pieces of the " +
    "base SKU (PDF rule 5) or in equivalent whole packs (PDF rule 4)? The PDF states " +
    "both. The dashboard currently uses pieces.",
};

/**
 * Converts a slot's piece count into the figure the threshold is compared against.
 * This is the single place where Q2 takes effect.
 */
export function thresholdBasis(
  pieces: number,
  packSize: number,
  policy: PackThresholdPolicy = PACK_THRESHOLD_POLICY
): number {
  const p = Number.isFinite(pieces) ? Math.max(0, pieces) : 0;
  if (policy.mode === "pieces") return p;
  // equivalent-packs: a partial pack cannot be shipped, so floor.
  // packSize <= 0 is a data defect (see Q3 / defect D3); treat as a single to avoid
  // dividing by zero, and let the pack parser report the anomaly separately.
  const size = packSize > 0 ? packSize : 1;
  return Math.floor(p / size);
}

// ---------------------------------------------------------------------------
// Q9 — how does the GBP 30.00 minimum apply to EUR (or any non-GBP) purchase orders?
// ---------------------------------------------------------------------------
/**
 * PDF rule 8 sets a GBP 30.00 minimum per Amazon FC. The original dashboard carries
 * `Currency code` as a display column only and never uses it: it compares
 * sum(Send Qty x Unit Cost) against a bare number labelled "GBP" in the UI.
 *
 * The PO file supplied with Phase 2 is 100% EUR, shipping to Polish FCs. EUR 30 is
 * roughly GBP 26, so the two readings can disagree on whether an FC is cut.
 *
 * `per-currency-threshold` is the recommendation: it needs no FX rate in the critical
 * path of a cut decision, and it keeps a past decision reproducible. `convert` is
 * implemented but REFUSES to run without an explicitly supplied, sourced rate — it
 * will never invent one.
 */
export type MinimumValueMode =
  | "native-currency-threshold"
  | "per-currency-threshold"
  | "convert-to-gbp";

export interface ExchangeRate {
  /** e.g. "EUR" */
  readonly from: string;
  /** e.g. "GBP" */
  readonly to: string;
  readonly rate: number;
  /** Where this rate came from. Required: unsourced rates are rejected. */
  readonly source: string;
  readonly asOf: string;
}

export interface MinimumValuePolicy {
  readonly status: DecisionStatus;
  readonly mode: MinimumValueMode;
  /** The GBP minimum from PDF rule 8. */
  readonly gbpMinimum: number;
  /** Used by `per-currency-threshold`. No EUR figure has been supplied by the business. */
  readonly thresholdsByCurrency: Readonly<Record<string, number>>;
  /** Used by `convert-to-gbp`. Empty: no verified rate source exists. */
  readonly rates: readonly ExchangeRate[];
  readonly legacyMode: "native-currency-threshold";
  readonly question: string;
}

export const MINIMUM_VALUE_POLICY: MinimumValuePolicy = {
  status: "UNRESOLVED",
  // Defaults to legacy behaviour: compare the raw number, whatever the currency.
  mode: "native-currency-threshold",
  gbpMinimum: 30,
  thresholdsByCurrency: { GBP: 30 },
  rates: [],
  legacyMode: "native-currency-threshold",
  question:
    "Q9: How does the GBP 30.00 per-FC minimum apply to a EUR PO? Options: compare the " +
    "bare number in the PO's own currency (current behaviour); a separate EUR threshold " +
    "(recommended, needs the figure from the business); or convert at a rate (needs a " +
    "sourced rate and a refresh policy). No rate has been supplied, so conversion is " +
    "refused rather than estimated.",
};

export class UnresolvedCurrencyPolicyError extends Error {
  constructor(
    readonly currency: string,
    readonly mode: MinimumValueMode,
    message: string
  ) {
    super(message);
    this.name = "UnresolvedCurrencyPolicyError";
  }
}

export interface MinimumThresholdResult {
  /** The figure the FC's value is compared against, in the FC's own currency. */
  readonly threshold: number;
  readonly currency: string;
  /** True when the threshold is the documented GBP 30 applied to a non-GBP currency. */
  readonly isUnverifiedForCurrency: boolean;
  readonly explanation: string;
}

/**
 * Resolves the minimum-value threshold for one currency.
 * Throws rather than guessing when the configured mode cannot be honoured.
 */
export function resolveMinimumThreshold(
  currency: string,
  policy: MinimumValuePolicy = MINIMUM_VALUE_POLICY
): MinimumThresholdResult {
  const cur = (currency || "").trim().toUpperCase() || "GBP";

  if (cur === "GBP") {
    return {
      threshold: policy.gbpMinimum,
      currency: "GBP",
      isUnverifiedForCurrency: false,
      explanation: `PDF rule 8: GBP ${policy.gbpMinimum.toFixed(2)} minimum per Amazon FC.`,
    };
  }

  switch (policy.mode) {
    case "native-currency-threshold":
      return {
        threshold: policy.gbpMinimum,
        currency: cur,
        isUnverifiedForCurrency: true,
        explanation:
          `Q9 UNRESOLVED: comparing ${cur} values against the bare number ` +
          `${policy.gbpMinimum} with no conversion. This reproduces the current ` +
          `dashboard behaviour and is NOT a verified business rule.`,
      };

    case "per-currency-threshold": {
      const t = policy.thresholdsByCurrency[cur];
      if (t === undefined) {
        throw new UnresolvedCurrencyPolicyError(
          cur,
          policy.mode,
          `Q9: no minimum-value threshold has been configured for ${cur}. ` +
            `Obtain the figure from the business and add it to ` +
            `MINIMUM_VALUE_POLICY.thresholdsByCurrency. Refusing to substitute the GBP figure.`
        );
      }
      return {
        threshold: t,
        currency: cur,
        isUnverifiedForCurrency: false,
        explanation: `Business-approved ${cur} minimum of ${t.toFixed(2)} per Amazon FC.`,
      };
    }

    case "convert-to-gbp": {
      const r = policy.rates.find(
        (x) => x.from.toUpperCase() === cur && x.to.toUpperCase() === "GBP"
      );
      if (!r) {
        throw new UnresolvedCurrencyPolicyError(
          cur,
          policy.mode,
          `Q9: no sourced ${cur}->GBP exchange rate is configured. Refusing to invent a ` +
            `rate. Supply an ExchangeRate with a documented source, or choose the ` +
            `per-currency-threshold mode.`
        );
      }
      if (!(r.rate > 0) || !Number.isFinite(r.rate)) {
        throw new UnresolvedCurrencyPolicyError(
          cur,
          policy.mode,
          `Q9: configured ${cur}->GBP rate is not a positive finite number.`
        );
      }
      // threshold expressed in the PO's currency, so FC values need no conversion
      const threshold = policy.gbpMinimum / r.rate;
      return {
        threshold,
        currency: cur,
        isUnverifiedForCurrency: false,
        explanation:
          `GBP ${policy.gbpMinimum.toFixed(2)} converted to ${threshold.toFixed(2)} ${cur} ` +
          `at ${r.rate} (${r.source}, as of ${r.asOf}).`,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Months-of-stock auto-cut (undocumented feature, Phase 1 defect D6 / question Q5)
// ---------------------------------------------------------------------------
/**
 * The original dashboard contains a months-of-stock cap that automatically reduces
 * Send Qty. The requirements PDF forbids this outright (rule 1, S1, S10 criterion 2).
 * It defaults to OFF in the original, so the default behaviour is compliant.
 *
 * It is modelled here only so its behaviour can be characterised. `allowInReports`
 * is hard-wired to `false`: even when the feature is enabled for planning, it must
 * never alter an approved report. That is the "disabled or isolated pending approval"
 * requirement.
 */
export interface MonthsOfStockPolicy {
  readonly status: DecisionStatus;
  readonly enabled: boolean;
  readonly months: number;
  /** Always false. A planning aid may not change what ships. */
  readonly allowInReports: false;
  readonly question: string;
}

export const MONTHS_OF_STOCK_POLICY: MonthsOfStockPolicy = {
  status: "UNRESOLVED",
  enabled: false,
  months: 2,
  allowInReports: false,
  question:
    "Q5: The dashboard contains an undocumented months-of-stock cap that automatically " +
    "reduces Send Qty, contradicting PDF rule 1. It defaults to off. Keep it as an " +
    "explicitly labelled planning aid that can never change an approved report, or remove it?",
};

// ---------------------------------------------------------------------------
// Q8 — may an operator send MORE than Expected Quantity?
// ---------------------------------------------------------------------------
/**
 * The original dashboard clamps a manual quantity upward:
 * `Math.min(expectedQty, enteredValue)`. The PDF neither permits nor forbids it;
 * rule 1 only guarantees the system will not cut downward on its own.
 */
export interface ManualQuantityPolicy {
  readonly status: DecisionStatus;
  readonly allowAboveExpected: boolean;
  readonly legacyAllowAboveExpected: false;
  readonly question: string;
}

export const MANUAL_QUANTITY_POLICY: ManualQuantityPolicy = {
  status: "UNRESOLVED",
  allowAboveExpected: false,
  legacyAllowAboveExpected: false,
  question:
    "Q8: May an operator enter a Send Qty above Expected Quantity? The dashboard " +
    "currently clamps to Expected. The PDF is silent.",
};

// ---------------------------------------------------------------------------
// Q6 — is available stock `quantity`, or `quantity - reserved_quantity`?
// ---------------------------------------------------------------------------
export interface AvailableStockPolicy {
  readonly status: DecisionStatus;
  readonly subtractReserved: boolean;
  readonly legacySubtractReserved: false;
  readonly question: string;
}

export const AVAILABLE_STOCK_POLICY: AvailableStockPolicy = {
  status: "UNRESOLVED",
  subtractReserved: false,
  legacySubtractReserved: false,
  question:
    "Q6: Is available stock `quantity` or `quantity - reserved_quantity`? The PDF names " +
    "only quantity and the dashboard uses only quantity. Verified immaterial today " +
    "(reserved is 0.009% of UK stock) but undefined as a rule.",
};

/** Every unresolved decision in one place, for the UI banner and for reporting. */
export const UNRESOLVED_DECISIONS = [
  { id: "Q1", policy: LINE_IDENTITY_POLICY },
  { id: "Q2", policy: PACK_THRESHOLD_POLICY },
  { id: "Q5", policy: MONTHS_OF_STOCK_POLICY },
  { id: "Q6", policy: AVAILABLE_STOCK_POLICY },
  { id: "Q8", policy: MANUAL_QUANTITY_POLICY },
  { id: "Q9", policy: MINIMUM_VALUE_POLICY },
] as const;

export function unresolvedDecisionIds(): string[] {
  return UNRESOLVED_DECISIONS.filter((d) => d.policy.status === "UNRESOLVED").map((d) => d.id);
}
