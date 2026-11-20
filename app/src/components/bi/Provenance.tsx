/**
 * The honesty primitives every Business Intelligence screen uses.
 *
 * These exist because Phase 5 discovery found that most of the ways this dashboard
 * could mislead are presentational, not arithmetic: a modelled cost rendered like a
 * measured one, a Seller figure under a Vendor heading, or an unreported metric
 * shown as `0`. Each component below makes one of those impossible to do by accident.
 */
import type { ReactNode } from "react";

/** Where a number came from, shown next to it rather than buried in a doc. */
export interface MetricSource {
  readonly source: string;
  readonly grain: string;
  readonly channel: string;
  readonly marketplace?: string | null;
  readonly currency?: string | null;
  readonly caveat?: string | null;
}

/**
 * A heading with its provenance one hover away.
 *
 * Brief section 15 asks every metric to carry its source, coverage and definition.
 * Putting that on the heading rather than in a footnote means the answer to "where
 * does this number come from" is always in the same place.
 */
export function MetricHeader({
  title,
  source,
  children,
}: {
  title: string;
  source: MetricSource;
  children?: ReactNode;
}) {
  const summary =
    `${source.source}\n${source.grain}\n${source.channel}` +
    (source.marketplace ? `\nmarketplace ${source.marketplace}` : "") +
    (source.currency ? `\ncurrency ${source.currency}` : "") +
    (source.caveat ? `\n\n${source.caveat}` : "");

  return (
    <div className="bi-head">
      <h2>{title}</h2>
      <span className="bi-src" title={summary} tabIndex={0} aria-label={`Source: ${summary}`}>
        {source.channel} · {source.grain}
      </span>
      {children}
    </div>
  );
}

/**
 * What to render INSTEAD of a number that does not exist.
 *
 * Never a 0, never a bare dash. The brief's rule is that missing data must not be
 * silently replaced with zero where that would mislead, and on a sales screen it
 * always would: "0 units" and "Amazon did not report this" lead to opposite actions.
 */
export function DataGap({
  reason,
  short,
}: {
  reason: string;
  short?: string | undefined;
}) {
  return (
    <span className="bi-gap" title={reason} tabIndex={0} aria-label={reason}>
      {short ?? "not reported"}
    </span>
  );
}

/**
 * Vendor 1P / Seller FBM / Seller FBA, on every table that could carry either.
 *
 * The most expensive mistake available in this project is showing Seller returns as
 * Vendor returns -- `customer_service.amazon_returns` is fbm/fba only, and the error
 * would look completely correct. A visible badge makes the channel impossible to
 * forget when reading a figure.
 */
export function ChannelBadge({ channel }: { channel: "Vendor 1P" | "Seller FBM" | "Seller FBA" }) {
  const key = channel === "Vendor 1P" ? "vendor" : "seller";
  return <span className={`bi-chan bi-chan-${key}`}>{channel}</span>;
}

/** States that an availability action is advice, not something done to Amazon. */
export function RecommendationNotice() {
  return (
    <div className="banner banner-warn" role="note">
      <strong>These are internal recommendations.</strong> No Amazon listing has been changed.
      We hold no authorised Vendor Central write access, so availability is reviewed and
      actioned by a person.
    </div>
  );
}

// --- value formatting --------------------------------------------------------

const NBSP = " ";

export function formatInt(value: number | null): string | null {
  return value === null ? null : value.toLocaleString("en-GB");
}

export function formatMoney(value: number | null, currency: string | null): string | null {
  if (value === null) return null;
  const n = value.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (!currency) return n;
  return currency === "GBP" ? `£${n}` : `${n}${NBSP}${currency}`;
}

export function formatPct(value: number | null): string | null {
  return value === null ? null : `${value.toLocaleString("en-GB", { maximumFractionDigits: 2 })}%`;
}

/**
 * A metric cell: the formatted value, or an explicit gap.
 *
 * The `reason` is required rather than optional on purpose — a gap with no
 * explanation is only marginally better than a zero.
 */
export function Value({
  text,
  reason,
  short,
}: {
  text: string | null;
  reason: string;
  short?: string | undefined;
}) {
  return text === null ? <DataGap reason={reason} short={short} /> : <>{text}</>;
}

export interface DeltaLike {
  readonly absolute: number | null;
  readonly percent: number | null;
}

/**
 * Change against the previous period.
 *
 * Direction is carried by a word and an arrow, not by colour alone, so it survives
 * both themes and colour-blind readers.
 */
export function DeltaBadge({
  delta,
  invert,
}: {
  delta: DeltaLike;
  invert?: boolean | undefined;
}) {
  if (delta.percent === null) {
    return (
      <span className="bi-delta bi-delta-flat" title="No comparable figure for the previous period">
        no baseline
      </span>
    );
  }
  const up = delta.percent > 0;
  const flat = delta.percent === 0;
  // `invert` is for metrics where up is bad (returns): the arrow still points up,
  // but the tone says whether that is good news.
  const good = invert ? !up : up;
  const tone = flat ? "flat" : good ? "good" : "bad";
  return (
    <span className={`bi-delta bi-delta-${tone}`}>
      {flat ? "=" : up ? "▲" : "▼"} {Math.abs(delta.percent).toLocaleString("en-GB", { maximumFractionDigits: 1 })}%
    </span>
  );
}
