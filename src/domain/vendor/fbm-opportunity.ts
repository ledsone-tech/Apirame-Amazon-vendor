/**
 * Module 4 — FBM products worth considering for Vendor Central.
 *
 * WHAT THE SCORE IS, AND WHAT IT IS NOT
 * It is a RANKING AID over four signals we can actually measure. It is not an
 * eligibility decision and it never will be: whether Amazon would accept an ASIN
 * into the Vendor catalogue is Amazon's decision and appears in no data we hold. The
 * brief's own rule applies — an FBM SKU is not automatically eligible — so nothing
 * here marks a row approved. A person does that.
 *
 * THE FIFTH SIGNAL IS MISSING AND STAYS MISSING
 * The PDF asks for sales volume, stock availability, selling price, PROFIT MARGIN and
 * return rate. Margin needs a per-SKU cost, which does not exist in any readable
 * system (see docs/phase5/cost-source-investigation.md). It is therefore excluded
 * from the score rather than modelled into it: a 20% portfolio rate applied to every
 * candidate would move every score by the same amount and add nothing but false
 * precision. Each row reports which signals were missing, so a high score built on
 * two signals cannot be mistaken for one built on four.
 */

export interface FbmCandidate {
  readonly asin: string;
  readonly sku: string | null;
  /** Units sold through FBM in the lookback window. */
  readonly fbmUnits: number | null;
  readonly fbmOrders: number | null;
  /** Units on hand, or null when there is no stock record. */
  readonly stockQty: number | null;
  readonly sellingPrice: number | null;
  readonly currency: string | null;
  /** FBM return rate — the correct channel for `customer_service.amazon_returns`. */
  readonly returnRatePct: number | null;
  /** Units already sold 1P in the vendor window; null when the ASIN is absent from it. */
  readonly vendorUnits: number | null;
}

export type FbmEligibility = "REVIEW" | "ALREADY_VENDOR" | "INSUFFICIENT_SIGNALS";

export interface ScoredCandidate extends FbmCandidate {
  /** 0–100, or null when too few signals exist to rank honestly. */
  readonly score: number | null;
  /** Share of the four signals that were present, 0–1. */
  readonly confidence: number;
  readonly missingSignals: readonly string[];
  readonly reasons: readonly string[];
  readonly eligibility: FbmEligibility;
}

export interface ScoringWindow {
  /** Days the FBM figures cover, so velocity is comparable across candidates. */
  readonly days: number;
  /**
   * Minimum signals required before a score is offered. Below this the row is
   * returned with `score: null` and `INSUFFICIENT_SIGNALS` rather than a number that
   * three quarters of nothing produced.
   */
  readonly minSignals: number;
}

/**
 * Relative weights of the four measurable signals.
 *
 * These are RANKING weights, not business targets: they say "sales volume matters
 * more than stock depth when sorting a shortlist", which is a presentation choice a
 * reader can disagree with by re-sorting the table. No threshold here decides
 * anything on its own, and nothing is auto-approved.
 */
export interface FbmWeights {
  readonly velocity: number;
  readonly stock: number;
  readonly price: number;
  readonly returns: number;
}

export const DEFAULT_WEIGHTS: FbmWeights = {
  velocity: 0.45,
  stock: 0.25,
  price: 0.15,
  returns: 0.15,
};

/** Scales a value against the best in the set; returns null when it cannot. */
function relative(value: number | null, max: number): number | null {
  if (value === null || !Number.isFinite(value) || max <= 0) return null;
  return Math.max(0, Math.min(1, value / max));
}

export function scoreCandidates(
  candidates: readonly FbmCandidate[],
  window: ScoringWindow,
  weights: FbmWeights = DEFAULT_WEIGHTS
): ScoredCandidate[] {
  // Scales are taken from the candidate set itself, so a score answers "how does
  // this compare with the others on the list" rather than implying an absolute
  // standard nobody has set.
  const maxUnits = Math.max(0, ...candidates.map((c) => c.fbmUnits ?? 0));
  const maxStock = Math.max(0, ...candidates.map((c) => c.stockQty ?? 0));
  const maxPrice = Math.max(0, ...candidates.map((c) => c.sellingPrice ?? 0));

  return candidates.map((c) => {
    const missing: string[] = [];
    const reasons: string[] = [];

    const vel = relative(c.fbmUnits, maxUnits);
    if (vel === null) missing.push("FBM sales volume");
    else if ((c.fbmUnits ?? 0) > 0) {
      const perDay = (c.fbmUnits as number) / Math.max(1, window.days);
      reasons.push(`${c.fbmUnits} FBM units in ${window.days} days (${perDay.toFixed(2)}/day).`);
    }

    const stock = relative(c.stockQty, maxStock);
    if (stock === null) missing.push("stock on hand");
    else reasons.push(`${c.stockQty} unit(s) on hand.`);

    const price = relative(c.sellingPrice, maxPrice);
    if (price === null) missing.push("selling price");
    else reasons.push(`Selling at ${c.sellingPrice} ${c.currency ?? ""}`.trim() + ".");

    // Lower is better, so the signal is inverted. A rate above 100 would be
    // nonsense; clamping keeps one bad row from dominating the scale.
    const returns =
      c.returnRatePct === null ? null : Math.max(0, 1 - Math.min(100, c.returnRatePct) / 100);
    if (returns === null) missing.push("FBM return rate");
    else reasons.push(`FBM return rate ${c.returnRatePct}%.`);

    // Margin is named explicitly so its absence is visible on every single row,
    // rather than quietly dropping out of the list of what was considered.
    missing.push("profit margin (no per-SKU cost exists in any readable system)");

    const present: { value: number; weight: number }[] = [];
    if (vel !== null) present.push({ value: vel, weight: weights.velocity });
    if (stock !== null) present.push({ value: stock, weight: weights.stock });
    if (price !== null) present.push({ value: price, weight: weights.price });
    if (returns !== null) present.push({ value: returns, weight: weights.returns });

    const confidence = present.length / 4;

    let eligibility: FbmEligibility = "REVIEW";
    if ((c.vendorUnits ?? 0) > 0) {
      eligibility = "ALREADY_VENDOR";
      reasons.push(`Already selling 1P: ${c.vendorUnits} Vendor unit(s) in the window.`);
    } else if (present.length < window.minSignals) {
      eligibility = "INSUFFICIENT_SIGNALS";
    }

    // Re-weighted over the signals actually present, so a row missing one is not
    // silently penalised as though that signal had scored zero.
    const weightSum = present.reduce((s, p) => s + p.weight, 0);
    const score =
      eligibility === "INSUFFICIENT_SIGNALS" || weightSum <= 0
        ? null
        : Math.round((present.reduce((s, p) => s + p.value * p.weight, 0) / weightSum) * 1000) / 10;

    return {
      ...c,
      score,
      confidence: Math.round(confidence * 100) / 100,
      missingSignals: missing,
      reasons,
      eligibility,
    };
  });
}

/**
 * The shortlist: candidates worth a person's attention, best first.
 *
 * Already-Vendor ASINs are excluded — they are not conversion opportunities — and so
 * are rows with too few signals, which are returned separately so they can be fixed
 * rather than forgotten.
 */
export function shortlist(scored: readonly ScoredCandidate[]): ScoredCandidate[] {
  return scored
    .filter((c) => c.eligibility === "REVIEW" && c.score !== null)
    .sort((a, b) => (b.score as number) - (a.score as number) || b.confidence - a.confidence);
}
