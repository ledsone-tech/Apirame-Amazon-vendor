/**
 * Virtualised data table.
 *
 * The PDF's performance target is 517 PO lines x 17 columns with live filtering, so
 * rows are windowed with @tanstack/react-virtual rather than all mounted. Sorting and
 * column visibility are handled here; filtering is the caller's job, because filter
 * semantics differ per tab.
 */
import { useMemo, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

export interface Column<T> {
  readonly key: string;
  readonly header: string;
  /** Cell contents. Keep cheap: this runs for every visible row. */
  readonly render: (row: T, index: number) => ReactNode;
  /** Sort value. Omit to make the column unsortable. */
  readonly sortValue?: (row: T) => string | number;
  readonly numeric?: boolean;
  readonly width?: number;
  readonly className?: string;
}

export interface DataTableProps<T> {
  readonly rows: readonly T[];
  readonly columns: readonly Column<T>[];
  readonly rowKey: (row: T, index: number) => string;
  readonly hiddenColumns?: ReadonlySet<string>;
  readonly rowClassName?: (row: T) => string | undefined;
  readonly estimateRowHeight?: number;
  readonly maxHeight?: number;
  readonly emptyMessage?: string;
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  hiddenColumns,
  rowClassName,
  estimateRowHeight = 31,
  maxHeight = 620,
  emptyMessage = "Nothing to show.",
}: DataTableProps<T>) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<1 | -1>(1);
  const scrollRef = useRef<HTMLDivElement>(null);

  const visible = useMemo(
    () => columns.filter((c) => !hiddenColumns?.has(c.key)),
    [columns, hiddenColumns]
  );

  const sorted = useMemo(() => {
    if (!sortKey) return rows;
    const col = columns.find((c) => c.key === sortKey);
    if (!col?.sortValue) return rows;
    const get = col.sortValue;
    return [...rows].sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * sortDir;
      return String(va).localeCompare(String(vb)) * sortDir;
    });
  }, [rows, columns, sortKey, sortDir]);

  const virtualizer = useVirtualizer({
    count: sorted.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimateRowHeight,
    overscan: 14,
  });

  const items = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const padTop = items.length ? (items[0]?.start ?? 0) : 0;
  const padBottom = items.length ? totalSize - (items[items.length - 1]?.end ?? 0) : 0;

  const toggleSort = (key: string) => {
    const col = columns.find((c) => c.key === key);
    if (!col?.sortValue) return;
    if (sortKey === key) {
      if (sortDir === 1) setSortDir(-1);
      else {
        setSortKey(null);
        setSortDir(1);
      }
    } else {
      setSortKey(key);
      setSortDir(1);
    }
  };

  if (!sorted.length) return <div className="card empty">{emptyMessage}</div>;

  return (
    <div className="tbl-wrap" ref={scrollRef} style={{ maxHeight }}>
      <table className="dt">
        <thead>
          <tr>
            {visible.map((c) => (
              <th
                key={c.key}
                onClick={() => toggleSort(c.key)}
                style={c.width ? { width: c.width } : undefined}
                aria-sort={
                  sortKey === c.key ? (sortDir === 1 ? "ascending" : "descending") : "none"
                }
                title={c.sortValue ? "Click to sort" : undefined}
              >
                {c.header}
                {sortKey === c.key ? (sortDir === 1 ? " ▲" : " ▼") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {padTop > 0 && (
            <tr style={{ height: padTop }}>
              <td colSpan={visible.length} />
            </tr>
          )}
          {items.map((vi) => {
            const row = sorted[vi.index];
            if (row === undefined) return null;
            return (
              <tr
                key={rowKey(row, vi.index)}
                className={rowClassName?.(row)}
                data-index={vi.index}
              >
                {visible.map((c) => (
                  <td
                    key={c.key}
                    className={[c.numeric ? "num" : "", c.className ?? ""]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    {c.render(row, vi.index)}
                  </td>
                ))}
              </tr>
            );
          })}
          {padBottom > 0 && (
            <tr style={{ height: padBottom }}>
              <td colSpan={visible.length} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Show/hide column control, shared by the tabs that offer it. */
export function ColumnPicker({
  columns,
  hidden,
  onToggle,
}: {
  readonly columns: readonly { key: string; header: string }[];
  readonly hidden: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
}) {
  return (
    <details className="box" style={{ display: "inline-block", marginBottom: 0, padding: "4px 10px" }}>
      <summary>Columns ({columns.length - hidden.size}/{columns.length})</summary>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, padding: "8px 0", maxWidth: 680 }}>
        {columns.map((c) => (
          <label key={c.key} style={{ display: "inline-flex", gap: 5, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={!hidden.has(c.key)}
              onChange={() => onToggle(c.key)}
            />
            {c.header}
          </label>
        ))}
      </div>
    </details>
  );
}
