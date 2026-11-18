# Sample data — generated locally, never committed

This directory holds the datasets the dashboard loads on first run so it opens with
something on screen instead of an empty state.

**The `.json` files here are deliberately git-ignored.** They contain real company
data — vendor pricing, purchase-order volumes and warehouse stock levels — and must
not enter version control, even in a private repository.

The app works without them: every tab shows an upload prompt, and operators load
their own files as normal. Seeding is best-effort and never blocks the UI.

---

## Regenerating

### 1. PO, mapping and box sheets

```bash
npm run seed
```

Reads the datasets embedded in the original dashboard and writes:

| File | Contents |
|---|---|
| `po-uk-weekly.json` | the sample UK Weekly PO (517 lines) |
| `mapping-uk.json` | UK Whole Mapping (5,750 rows) |
| `mapping-de.json` | DE Whole Mapping (487 rows) |
| `box-uk.json` | Box Details (1,401 rows) |
| `stock-uk.json` / `stock-de.json` | stock snapshots |

The source file is read **read-only** and defaults to
`C:\Users\LED 222\Downloads\vendor_dashboard (37).html`. Override with:

```bash
VD_SOURCE_HTML="/path/to/vendor_dashboard (37).html" npm run seed
```

### 2. Fresher stock from Ledsone

Stock changes daily, so a snapshot goes stale. To refresh it:

1. In a Claude session with the **Ledsone Database MCP** connected, run the query in
   `docs/mcp-integration-plan.md` §5 for the SKUs your PO needs. It is a `SELECT`:
   inventory access is read-only and the dashboard never writes stock.
2. Save the returned `SKU:f2f3:unit3:unit4:unit18,…` string to a file.
3. Import it:

```bash
node tools/import-stock.mjs <file> --market UK --at "18 Nov 2026 12:27"
node tools/import-stock.mjs <file> --market UK --at "..." --merge   # top-up only
```

The result is labelled **"imported from Ledsone"**, not "live": the figures were
queried at that moment, but the app cannot refresh them itself until the server-side
`/api/stock/refresh` endpoint exists. The UI already calls that endpoint when it is
available, so nothing changes in the app when it lands.

> **Why this is a manual step.** The Ledsone MCP is a claude.ai connector — reachable
> from a Claude session, not from a browser or a Vercel function. See
> `docs/mcp-integration-plan.md`, open item **I3**.

### 3. Test fixtures

Separate from this directory, and also git-ignored:

```bash
npm run fixtures
node tools/record-baseline.mjs
```

Required before `npm test`; the suite fails with a clear message if they are absent.

---

## What must never be committed

- any `*.json` in this directory
- `tests/fixtures/*.json` and `*.csv`
- stock extracts (`*stock*.txt`)
- anything containing vendor prices, PO volumes, stock levels or credentials
