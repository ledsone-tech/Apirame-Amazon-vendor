/**
 * Tab 2 — Whole Mapping (requirements PDF S5 and S6).
 *
 * Mapping rows with box size and product image; inline edit of Correct SKU / EAN /
 * Image Url / Box Size with Undo; add a mapping for a PO ASIN that has none;
 * comma-separated multi-search; the four quick filters.
 *
 * Corrections are stored as an OVERRIDE layer, never written back over the uploaded
 * sheet, so re-uploading the sheet cannot discard an operator's work.
 */
import { useMemo, useState } from "react";
import { useStore } from "../state/store.js";
import { DataTable, type Column } from "./DataTable.js";
import { ingestFile, downloadCsv, isoDate } from "../state/ingest.js";
import { mappingRecordsFromRows } from "@domain/mapping/mapping-index.js";
import type { MappingRecord } from "@domain/types.js";

type Quick = "all" | "missing" | "mismatch" | "nobox" | "edited";

interface Row {
  readonly asin: string;
  readonly channel: string;
  readonly listingsSku: string;
  /** Effective Correct SKU: override if present, else the sheet's. */
  readonly correctSku: string;
  readonly sheetCorrectSku: string;
  readonly ean: string;
  readonly imageUrl: string;
  readonly boxSize: string;
  readonly isEdited: boolean;
  readonly isAdded: boolean;
}

export function WholeMapping() {
  const store = useStore();
  const { state, mapping, displayLines } = store;

  const [queryText, setQueryText] = useState("");
  const [applied, setApplied] = useState("");
  const [channel, setChannel] = useState("");
  const [quick, setQuick] = useState<Quick>("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const sheetRecords = useMemo<MappingRecord[]>(
    () =>
      state.mappingSheet
        ? mappingRecordsFromRows(state.mappingSheet.header, state.mappingSheet.rows)
        : [],
    [state.mappingSheet]
  );

  const poAsins = useMemo(() => new Set(displayLines.map((l) => l.asin)), [displayLines]);
  const missingAsins = useMemo(
    () => mapping.missingAsins([...poAsins]),
    [mapping, poAsins]
  );

  /** One row per ASIN: the sheet's rows, plus any operator-added ASINs. */
  const rows = useMemo<Row[]>(() => {
    const seen = new Set<string>();
    const out: Row[] = [];
    for (const r of sheetRecords) {
      if (!r.asin || seen.has(r.asin)) continue;
      seen.add(r.asin);
      const ov = state.mappingOverrides[r.asin];
      const effective = mapping.correctSku(r.asin) || r.correctSku;
      out.push({
        asin: r.asin,
        channel: r.channel,
        listingsSku: r.listingsSku,
        correctSku: effective,
        sheetCorrectSku: r.correctSku,
        ean: mapping.ean(r.asin) || r.ean,
        imageUrl: ov?.imageUrl ?? r.imageUrl,
        boxSize: mapping.boxSize(effective),
        isEdited: !!ov,
        isAdded: false,
      });
    }
    // ASINs the operator added that are not in the sheet at all.
    for (const [asin, ov] of Object.entries(state.mappingOverrides)) {
      if (seen.has(asin)) continue;
      const effective = mapping.correctSku(asin);
      out.push({
        asin,
        channel: "(added)",
        listingsSku: "",
        correctSku: effective,
        sheetCorrectSku: "",
        ean: mapping.ean(asin),
        imageUrl: ov.imageUrl ?? "",
        boxSize: mapping.boxSize(effective),
        isEdited: true,
        isAdded: true,
      });
    }
    return out;
  }, [sheetRecords, state.mappingOverrides, mapping]);

  const channels = useMemo(
    () => [...new Set(rows.map((r) => r.channel).filter(Boolean))].sort(),
    [rows]
  );

  const filtered = useMemo(() => {
    // Multi-search: several SKUs / ASINs / EANs separated by commas (PDF S6).
    const terms = applied
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);

    return rows.filter((r) => {
      if (channel && r.channel !== channel) return false;
      switch (quick) {
        case "missing":
          if (!(poAsins.has(r.asin) && !r.correctSku) && !missingAsins.includes(r.asin)) return false;
          break;
        case "mismatch":
          if (!r.listingsSku || !r.correctSku || r.listingsSku === r.correctSku) return false;
          break;
        case "nobox":
          if (r.boxSize) return false;
          break;
        case "edited":
          if (!r.isEdited) return false;
          break;
        case "all":
          break;
      }
      if (terms.length) {
        const hay = `${r.asin} ${r.listingsSku} ${r.correctSku} ${r.ean}`.toLowerCase();
        return terms.some((t) => hay.includes(t));
      }
      return true;
    });
  }, [rows, channel, quick, applied, poAsins, missingAsins]);

  const runSearch = () => {
    setApplied(queryText);
    // PDF S6: running the search resets the quick filter to All.
    setQuick("all");
  };

  const uploadSheet = async (file: File | undefined, which: "mapping" | "box") => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await ingestFile(file);
      if (which === "mapping") await store.loadMappingRows(file.name, r.rows);
      else await store.loadBoxRows(file.name, r.rows);
      if (r.warnings.length) store.notify(r.warnings.join(" · "));
    } catch (err) {
      store.fail(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<Column<Row>[]>(
    () => [
      {
        key: "img",
        header: "Image",
        width: 56,
        render: (r) => {
          const cands = mapping.imageCandidates(r.asin, r.correctSku);
          const first = cands[0];
          return first ? (
            <img
              className="thumb"
              src={first}
              alt=""
              loading="lazy"
              data-alt={cands.slice(1).join("|")}
              onError={(e) => {
                // Fall through the precedence chain: mapping -> box -> DB image.
                const img = e.currentTarget;
                const rest = (img.dataset["alt"] ?? "").split("|").filter(Boolean);
                if (rest.length) {
                  img.dataset["alt"] = rest.slice(1).join("|");
                  img.src = rest[0]!;
                } else {
                  img.style.visibility = "hidden";
                }
              }}
            />
          ) : null;
        },
      },
      { key: "asin", header: "ASIN", render: (r) => r.asin, sortValue: (r) => r.asin, className: "mono" },
      { key: "channel", header: "Channel", render: (r) => r.channel, sortValue: (r) => r.channel },
      {
        key: "listingsSku",
        header: "Listings SKU",
        render: (r) => r.listingsSku,
        sortValue: (r) => r.listingsSku,
      },
      {
        key: "correctSku",
        header: "Correct SKU",
        sortValue: (r) => r.correctSku,
        render: (r) =>
          editing === r.asin ? (
            <EditRow
              row={r}
              onCancel={() => setEditing(null)}
              onSave={async (patch) => {
                await store.setMappingOverride(r.asin, {
                  ...(state.mappingOverrides[r.asin] ?? {}),
                  ...patch,
                  ...(r.isAdded ? { isAdded: true } : {}),
                });
                setEditing(null);
              }}
            />
          ) : (
            <span>
              <strong>{r.correctSku || <em className="miss">not mapped</em>}</strong>
              {r.isEdited && <span className="edtag" style={{ marginLeft: 6 }}>edited</span>}
              <button
                className="edb"
                style={{ marginLeft: 6 }}
                title="Edit Correct SKU / EAN / Image / Box size"
                onClick={() => setEditing(r.asin)}
              >
                ✎
              </button>
              {r.isEdited && (
                <button
                  className="edu"
                  style={{ marginLeft: 4 }}
                  title="Undo this correction"
                  onClick={() => void store.setMappingOverride(r.asin, null)}
                >
                  Undo
                </button>
              )}
            </span>
          ),
      },
      { key: "ean", header: "EAN", render: (r) => r.ean, sortValue: (r) => r.ean, className: "mono" },
      {
        key: "boxSize",
        header: "Box Size",
        sortValue: (r) => r.boxSize,
        render: (r) =>
          r.boxSize ? (
            <span className="boxtag">{r.boxSize}</span>
          ) : (
            <em className="miss">Missing</em>
          ),
      },
    ],
    [editing, mapping, state.mappingOverrides, store]
  );

  if (!state.mappingSheet) {
    return (
      <div className="empty">
        <p style={{ fontSize: 15, fontWeight: 600 }}>No mapping sheet loaded for {state.market}.</p>
        <p>Upload the Whole Mapping export (ASIN, Channel, Listings SKU, Correct SKU, EAN, Image Url…).</p>
        <label className="drop" style={{ marginTop: 12 }}>
          {busy ? "Reading…" : "Upload mapping sheet"}
          <input
            type="file"
            accept=".csv,.xlsx,.xls"
            onChange={(e) => {
              void uploadSheet(e.target.files?.[0], "mapping");
              e.target.value = "";
            }}
          />
        </label>
      </div>
    );
  }

  return (
    <>
      <section className="filters">
        <input
          type="search"
          placeholder="SKUs / ASINs / EANs, comma separated"
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") runSearch();
          }}
          style={{ minWidth: 300 }}
        />
        <button className="dlb" onClick={runSearch}>Search</button>
        <button
          className="btn-clear"
          onClick={() => {
            setQueryText("");
            setApplied("");
          }}
        >
          Clear
        </button>
        <select value={channel} onChange={(e) => setChannel(e.target.value)}>
          <option value="">All channels ({channels.length})</option>
          {channels.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <div className="seg" aria-label="Quick filter">
          {(
            [
              ["all", "All"],
              ["missing", `PO ASINs not in mapping (${missingAsins.length})`],
              ["mismatch", "SKU mismatch"],
              ["nobox", "No box size"],
              ["edited", `Edited (${Object.keys(state.mappingOverrides).length})`],
            ] as const
          ).map(([v, label]) => (
            <button key={v} aria-pressed={quick === v} onClick={() => setQuick(v)}>
              {label}
            </button>
          ))}
        </div>
        <label className="drop">
          {busy ? "Reading…" : "Upload new mapping"}
          <input
            type="file"
            accept=".csv,.xlsx,.xls"
            onChange={(e) => {
              void uploadSheet(e.target.files?.[0], "mapping");
              e.target.value = "";
            }}
          />
        </label>
        <label className="drop">
          Upload box details
          <input
            type="file"
            accept=".csv,.xlsx,.xls"
            onChange={(e) => {
              void uploadSheet(e.target.files?.[0], "box");
              e.target.value = "";
            }}
          />
        </label>
        <button
          className="dlb"
          data-f="csv"
          style={{ marginLeft: "auto" }}
          onClick={() =>
            downloadCsv(
              `Whole_Mapping_${state.market}_${isoDate()}.csv`,
              ["ASIN", "Channel", "Listings SKU", "Correct SKU", "EAN", "Image Url", "Box Size", "Edited"],
              filtered.map((r) => [
                r.asin,
                r.channel,
                r.listingsSku,
                r.correctSku,
                r.ean,
                r.imageUrl,
                r.boxSize,
                r.isEdited ? "yes" : "",
              ])
            )
          }
        >
          Download CSV
        </button>
      </section>

      {missingAsins.length > 0 && quick !== "missing" && (
        <div className="banner banner-warn">
          <strong>{missingAsins.length} PO ASIN(s) have no Correct SKU.</strong> Those lines
          cannot be routed or shipped. Use the{" "}
          <button className="edb" onClick={() => setQuick("missing")}>
            PO ASINs not in mapping
          </button>{" "}
          filter to fix them.
        </div>
      )}

      {/* Always available, not only under the "missing" filter. An operator who
          knows an ASIN needs a mapping should not have to find the right filter
          first; it opens by itself when there ARE unmapped PO ASINs. */}
      <details className="fcbox" open={missingAsins.length > 0}>
        <summary>
          Add a mapping manually
          {missingAsins.length > 0 && (
            <span className="edtag" style={{ marginLeft: 8 }}>
              {missingAsins.length} PO ASIN(s) not in the sheet
            </span>
          )}
        </summary>
        <AddMapping
          asins={missingAsins}
          onAdd={async (asin, correctSku, imageUrl, ean, boxSize) => {
            // Stored as an OVERRIDE layered over the sheet, never as a sheet edit,
            // so re-uploading the mapping cannot discard it. `isAdded` marks an
            // ASIN the sheet does not contain at all.
            await store.setMappingOverride(asin, {
              correctSku,
              ...(imageUrl ? { imageUrl } : {}),
              ...(ean ? { ean } : {}),
              isAdded: true,
            });
            // Box size is keyed by Correct SKU, not by ASIN, so it is a separate
            // record — one box size serves every ASIN sharing that SKU.
            if (boxSize) await store.setBoxOverride(correctSku, boxSize);
            store.notify(
              `Mapped ${asin} to ${correctSku}` + (boxSize ? ` with box size ${boxSize}` : "")
            );
          }}
        />
      </details>

      <p className="count">
        Showing <strong>{filtered.length.toLocaleString()}</strong> of {rows.length.toLocaleString()}{" "}
        mapping rows
        {state.boxSheet ? ` · box details ${state.boxSheet.rows.length} rows` : " · no box details loaded"}
      </p>

      <DataTable
        rows={filtered}
        columns={columns}
        rowKey={(r) => r.asin}
        estimateRowHeight={46}
        maxHeight={640}
        emptyMessage="No mapping rows match."
      />
    </>
  );
}

/** Inline editor for one mapping row. */
function EditRow({
  row,
  onSave,
  onCancel,
}: {
  readonly row: Row;
  readonly onSave: (patch: { correctSku?: string; ean?: string; imageUrl?: string }) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const store = useStore();
  const [sku, setSku] = useState(row.correctSku);
  const [ean, setEan] = useState(row.ean);
  const [img, setImg] = useState(row.imageUrl);
  const [box, setBox] = useState(row.boxSize);

  return (
    <span style={{ display: "inline-flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}>
      <input type="text" className="edin" value={sku} onChange={(e) => setSku(e.target.value)} placeholder="Correct SKU" style={{ width: 230 }} />
      <input type="text" className="edin" value={ean} onChange={(e) => setEan(e.target.value)} placeholder="EAN" style={{ width: 130 }} />
      <input type="text" className="edin" value={img} onChange={(e) => setImg(e.target.value)} placeholder="Image Url" style={{ width: 190 }} />
      <input type="text" className="edin" value={box} onChange={(e) => setBox(e.target.value)} placeholder="Box size" style={{ width: 130 }} />
      <button
        className="dlb"
        onClick={async () => {
          await onSave({ correctSku: sku.trim(), ean: ean.trim(), imageUrl: img.trim() });
          const target = sku.trim() || row.correctSku;
          if (box.trim() !== row.boxSize) {
            await store.setBoxOverride(target, box.trim() || null);
          }
        }}
      >
        Save
      </button>
      <button className="btn-clear" onClick={onCancel}>Cancel</button>
    </span>
  );
}

/**
 * Adds a mapping by hand.
 *
 * The ASIN is a free-text field with the unmapped PO ASINs offered as suggestions,
 * rather than a dropdown limited to them: an operator may legitimately want to map
 * an ASIN that is not on today's PO at all, and a dropdown made that impossible.
 *
 * Everything is stored as an override layered over the uploaded sheet, so
 * re-uploading the sheet never discards an operator's work.
 */
function AddMapping({
  asins,
  onAdd,
}: {
  readonly asins: readonly string[];
  readonly onAdd: (
    asin: string,
    correctSku: string,
    imageUrl: string,
    ean: string,
    boxSize: string
  ) => Promise<void>;
}) {
  const [asin, setAsin] = useState("");
  const [sku, setSku] = useState("");
  const [img, setImg] = useState("");
  const [ean, setEan] = useState("");
  const [box, setBox] = useState("");
  const [busy, setBusy] = useState(false);

  const asinOk = /^[A-Z0-9]{10}$/i.test(asin.trim());
  const ready = asinOk && sku.trim() !== "" && !busy;

  return (
    <div className="fcctl" style={{ flexWrap: "wrap", gap: 8 }}>
      <input
        type="text"
        list="unmapped-asins"
        value={asin}
        onChange={(e) => setAsin(e.target.value.toUpperCase())}
        placeholder="ASIN (10 characters)"
        style={{ minWidth: 150 }}
        aria-label="ASIN"
      />
      <datalist id="unmapped-asins">
        {asins.map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>

      <input
        type="text"
        value={sku}
        onChange={(e) => setSku(e.target.value)}
        placeholder="Correct SKU (use + for a combo)"
        style={{ minWidth: 260 }}
        aria-label="Correct SKU"
      />
      <input
        type="text"
        value={ean}
        onChange={(e) => setEan(e.target.value)}
        placeholder="EAN (optional)"
        style={{ minWidth: 140 }}
        aria-label="EAN"
      />
      <input
        type="text"
        value={box}
        onChange={(e) => setBox(e.target.value)}
        placeholder="Box size (optional)"
        style={{ minWidth: 130 }}
        aria-label="Box size"
      />
      <input
        type="text"
        value={img}
        onChange={(e) => setImg(e.target.value)}
        placeholder="Image Url (optional)"
        style={{ minWidth: 190 }}
        aria-label="Image Url"
      />

      <button
        className="dlb"
        disabled={!ready}
        onClick={async () => {
          setBusy(true);
          try {
            await onAdd(asin.trim().toUpperCase(), sku.trim(), img.trim(), ean.trim(), box.trim());
            setAsin("");
            setSku("");
            setImg("");
            setEan("");
            setBox("");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Saving…" : "Add mapping"}
      </button>

      {asin.trim() !== "" && !asinOk && (
        <span className="miss">An ASIN is 10 letters or digits.</span>
      )}
    </div>
  );
}
