/**
 * How old the stock figures are, and where they came from.
 *
 * The requirements say the stock date must be on screen (PDF S9), and the reason is
 * not bookkeeping: rule 5 routes every line by stock level, so an operator deciding
 * whether to trust a warehouse assignment needs to know whether the numbers are
 * minutes or weeks old. The header used to print the raw `at` string, which since
 * stock became persistent is an ISO timestamp — accurate and unreadable.
 *
 * Three things are always said, because each answers a different question:
 *   WHEN   the retrieval time, in the operator's own timezone
 *   HOW    live from the database, or imported from a file
 *   HOW OLD a relative age, which is what actually prompts a refresh
 *
 * A cached figure is never described as live. `isLive` is stored with the snapshot
 * and is shown as it was recorded, so a snapshot fetched live an hour ago reads
 * "live, 1 hour ago" — true on both counts — and never just "live".
 */
import type { StockSnapshot } from "@domain/types.js";

/** "4 minutes", "3 hours", "2 days". Null when the timestamp is unusable. */
export function ageLabel(at: string, now = Date.now()): string | null {
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return null;
  const secs = Math.max(0, Math.round((now - t) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** Local date and time, or the original string when it is not a timestamp. */
export function whenLabel(at: string): string {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) {
    // Imported extracts carry a human label such as "18 Nov 2026 12:27". Showing it
    // unchanged is better than showing "Invalid Date".
    return at;
  }
  return d.toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Stock older than this is called out rather than merely dated. */
export const STALE_AFTER_HOURS = 12;

export function isStale(at: string, now = Date.now()): boolean {
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return false;
  return now - t > STALE_AFTER_HOURS * 3600_000;
}

export function StockAge({ stock }: { stock: StockSnapshot | null }) {
  if (!stock) {
    return (
      <span className="savebar savebar-failed" title="Every line will read as out of stock.">
        no stock loaded
      </span>
    );
  }

  const age = ageLabel(stock.at);
  const stale = isStale(stock.at);
  const source = stock.isLive ? "live" : "imported";
  const count = Object.keys(stock.table).length;

  return (
    <span
      className={`savebar ${stale ? "savebar-conflict" : "savebar-saved"}`}
      title={
        `${count.toLocaleString()} SKUs, retrieved ${whenLabel(stock.at)} (${source}).` +
        (stale
          ? ` Older than ${STALE_AFTER_HOURS} hours — refresh before approving a report.`
          : "")
      }
    >
      stock {whenLabel(stock.at)} · {source}
      {age ? ` · ${age}` : ""}
      {stale ? " · STALE" : ""}
    </span>
  );
}
