/**
 * @vitest-environment jsdom
 */
/**
 * APP INTEGRATION — mounts the real React dashboard, seeded with the real datasets,
 * and asserts the numbers an operator would see.
 *
 * This is the proof that the built system works, not just that it compiles. It drives
 * the actual components, the actual store and the actual domain rules, and checks the
 * figures against the Phase 2 golden baseline recorded from the ORIGINAL dashboard.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, within, waitFor, fireEvent } from "@testing-library/react";
import { StoreProvider } from "../../app/src/state/store.js";
import { App } from "../../app/src/App.js";
import {
  loadUkPo,
  loadMappingSheet,
  loadBoxDetails,
  loadStock,
  loadBaseline,
} from "../support/fixtures.js";

const baseline = loadBaseline();

/** Seeds the adapter's localStorage keys with the real datasets. */
function seed(): void {
  const po = loadUkPo();
  const mapping = loadMappingSheet("uk");
  const box = loadBoxDetails();

  localStorage.setItem(
    "v2.batch.UK.Weekly",
    JSON.stringify({
      id: "test-batch",
      market: "UK",
      poType: "Weekly",
      filename: "EditLineItems_test.csv",
      uploadedAt: new Date().toISOString(),
      lineCount: po.lines.length,
      header: po.header,
      // Reconstruct the raw matrix the adapter stores: header + every row verbatim.
      rows: [po.header, ...po.lines.map((l) => po.header.map((h) => l.raw[h] ?? ""))],
    })
  );
  localStorage.setItem(
    "v2.mapping.UK",
    JSON.stringify({
      filename: "mapping.csv",
      uploadedAt: new Date().toISOString(),
      header: mapping.header,
      rows: mapping.rows,
    })
  );
  localStorage.setItem(
    "v2.box.UK",
    JSON.stringify({
      filename: "box.csv",
      uploadedAt: new Date().toISOString(),
      header: box.header,
      rows: box.rows,
    })
  );
}

function renderApp() {
  return render(
    <StoreProvider>
      <App />
    </StoreProvider>
  );
}

/**
 * jsdom has no layout engine, so every element reports a zero-sized rect. The
 * virtualised table then computes a zero-height viewport and renders no rows at all,
 * which would make these tests silently vacuous. Giving elements a plausible size is
 * what lets the virtualizer window rows the way a real browser does.
 */
function giveJsdomLayout(): () => void {
  const originalRect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const isScroller = (this as HTMLElement).classList?.contains("tbl-wrap");
    const height = isScroller ? 620 : 31;
    return {
      width: 1280,
      height,
      top: 0,
      left: 0,
      right: 1280,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  };
  const defs: [string, number][] = [
    ["clientHeight", 620],
    ["clientWidth", 1280],
    ["offsetHeight", 620],
    ["offsetWidth", 1280],
  ];
  const saved = defs.map(
    ([prop]) => [prop, Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)] as const
  );
  for (const [prop, value] of defs) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value });
  }
  return () => {
    Element.prototype.getBoundingClientRect = originalRect;
    for (const [prop, desc] of saved) {
      if (desc) Object.defineProperty(HTMLElement.prototype, prop, desc);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
    }
  };
}

/**
 * Waits for a condition by polling OUTSIDE Testing Library's `act` wrapper.
 *
 * `waitFor` keeps `act` open for its whole polling window, which can prevent a state
 * update originating in an async effect from ever being committed — so it polls a DOM
 * that cannot change. Yielding to the macrotask queue between checks lets the store's
 * hydration settle, after which a plain synchronous query works.
 */
async function settleUntil(
  predicate: () => boolean,
  { timeout = 5000, interval = 50 }: { timeout?: number; interval?: number } = {}
): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error("settleUntil: condition never became true");
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

/** True when the page anywhere contains `text`. */
const pageHas = (text: string) => () => (document.body.textContent ?? "").includes(text);

let restoreLayout: (() => void) | null = null;

beforeEach(() => {
  localStorage.clear();
  // The app keeps the open tab in the URL hash, which survives cleanup() and would
  // otherwise leak the previous test's tab into the next one.
  window.history.replaceState(null, "", window.location.pathname);
  seed();
  restoreLayout = giveJsdomLayout();
  // jsdom has no matchMedia; the theme effect needs it.
  vi.stubGlobal(
    "matchMedia",
    (q: string) =>
      ({
        matches: false,
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null,
      }) as unknown as MediaQueryList
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  restoreLayout?.();
  restoreLayout = null;
});

describe("boot", () => {
  it("renders the header with market, PO type and the loaded file", async () => {
    renderApp();
    expect(await screen.findByText(/Amazon Vendor PO Dashboard/)).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText(/EditLineItems_test\.csv/)).toBeTruthy()
    );
    expect(screen.getByText(/517 lines, loaded as-is/)).toBeTruthy();
  });

  it("warns that business rules are still unconfirmed", async () => {
    renderApp();
    expect(
      await screen.findByText(/business rules are still unconfirmed/)
    ).toBeTruthy();
    // The six open questions from the policy registry.
    expect(screen.getByText(/Q1, Q2, Q5, Q6, Q8, Q9/)).toBeTruthy();
  });

  it("shows all three tabs with the market in the label", async () => {
    renderApp();
    expect(await screen.findByRole("tab", { name: "Edit Line Sheet" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Whole Mapping (UK)" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Stock Check (UK)" })).toBeTruthy();
  });
});

describe("PO Management groups the whole PO job in one place", () => {
  // Market, PO type and the three working screens used to be spread across a header
  // control and two separate navigation rows, so the pieces of one task were
  // scattered around the page. They are one section now.

  it("puts the market and PO type inside the PO section, not the header", async () => {
    renderApp();
    await screen.findByRole("tab", { name: "Edit Line Sheet" });

    const bar = document.querySelector(".po-bar");
    expect(bar, "the PO bar should be on screen").toBeTruthy();
    expect(bar!.querySelector('[aria-label="Market"]')).toBeTruthy();
    expect(bar!.querySelector('[aria-label="PO type"]')).toBeTruthy();

    // And no longer loose in the header.
    const header = document.querySelector("header.app")!;
    expect(header.querySelector('[aria-label="Market"]')).toBeNull();
    expect(header.querySelector('[aria-label="PO type"]')).toBeNull();
  });

  it("offers the four PO screens together", async () => {
    renderApp();
    await screen.findByRole("tab", { name: "Edit Line Sheet" });
    const bar = document.querySelector(".po-bar")!;
    const names = [...bar.querySelectorAll('[role="tab"]')].map((b) => b.textContent);
    expect(names).toEqual(["Alerts", "Edit Line Sheet", "Whole Mapping (UK)", "Stock Check (UK)"]);
  });

  it("keeps PO Management selected while any of its screens is open", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "Stock Check (UK)" }));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "PO Management" }).getAttribute("aria-selected")).toBe("true")
    );
  });

  it("hides the PO controls on a reporting screen, where they mean nothing", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "Sales Analytics" }));
    await waitFor(() => expect(document.querySelector(".po-bar")).toBeNull());
  });

  it("still answers the old #edit / #map / #stock links", async () => {
    // Existing bookmarks and every characterisation test rely on these.
    window.location.hash = "#map";
    renderApp();
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Whole Mapping (UK)" }).getAttribute("aria-selected")).toBe("true")
    );
    window.location.hash = "";
  });
});

describe("Edit Line Sheet", () => {
  it("shows the summary cards with the real PO's figures", async () => {
    renderApp();
    const stats = await waitFor(() => {
      const el = document.querySelector("section.stats");
      if (!el) throw new Error("stats not rendered");
      return el as HTMLElement;
    });
    const card = (label: string) => {
      const span = within(stats).getByText(label);
      return span.parentElement?.querySelector("b")?.textContent ?? "";
    };
    expect(card("PO LINES")).toBe("517");
    expect(card("POs")).toBe("25");
    expect(card("AMAZON FCs")).toBe("17");
    expect(card("UNIQUE ASINs")).toBe("297");
    expect(card("COMBO LINES")).toBe("231");
    expect(card("UNITS")).toBe("1,980");
  });

  it("renders the warehouse value check with all 17 FCs, none cut", async () => {
    renderApp();
    await waitFor(() => expect(screen.getByText(/Warehouse value check/)).toBeTruthy());
    // All 17 Amazon FCs appear in the value table.
    await waitFor(() => {
      const valueRows = document.querySelectorAll("details.fcbox table.dt tbody tr");
      expect(valueRows.length).toBe(17);
    });
    // With NO stock loaded nothing is routed to a unit, so every FC's send value is 0
    // and every FC therefore falls below the £30 minimum.
    //
    // CHANGED IN PHASE 4. This previously asserted "17 cut of 17": auto-cut defaulted
    // ON, so merely opening the dashboard before loading stock cut all 17 Amazon FCs
    // and emptied all five reports. Under the confirmed operator-control rule — "no
    // automatic quantity cuts" — the default is off, so the count is 0 and the 17
    // below-minimum FCs are flagged instead. The test's own name ("none cut") was
    // already describing the intended behaviour rather than the behaviour it pinned.
    const summary = [...document.querySelectorAll("details.fcbox > summary")].find((el) =>
      /Warehouse value check/.test(el.textContent ?? "")
    );
    expect(summary?.textContent).toMatch(/0 cut of 17/);

    // The warning survives the cut being removed: every FC still reports below-minimum.
    const belowMin = document.querySelectorAll("details.fcbox table.dt tbody tr .lowv");
    expect(belowMin.length).toBe(17);

    // And the banner still explains the real cause, without claiming a cut happened.
    expect(screen.getByText(/No stock is loaded/)).toBeTruthy();
    expect(screen.getByText(/Nothing has been cut/)).toBeTruthy();
  });

  it("filters the line table and reports the filtered count", async () => {
    renderApp();
    const search = await screen.findByPlaceholderText(/Search SKU, ASIN, EAN or title/);
    fireEvent.change(search, { target: { value: "EMA1" } });
    await waitFor(() => {
      // 136 lines ship to EMA1 - Derby, England in the real PO.
      expect(screen.getByText(/Showing/).textContent).toMatch(/136/);
    });
  });

  it("states that lines are shown exactly as uploaded", async () => {
    renderApp();
    expect(
      await screen.findByText(/exactly as uploaded, sorted by Amazon warehouse/)
    ).toBeTruthy();
  });
});

describe("Stock Check — without stock loaded", () => {
  it("tells the operator stock is not loaded", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "Stock Check (UK)" }));
    expect(
      await screen.findByText(/not loaded — every line will read/)
    ).toBeTruthy();
  });

  it("every line is out of stock, and nothing is approved", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "Stock Check (UK)" }));
    const outTab = await screen.findByRole("tab", { name: /Out of stock/ });
    // All 517 lines, because no stock table means "Stock not loaded".
    expect(within(outTab).getByText("517")).toBeTruthy();
  });
});

describe("Stock Check — with the real stock snapshot", () => {
  /** Mounts, switches to Stock Check, and imports the real UK snapshot. */
  async function withStock() {
    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "Stock Check (UK)" }));
    const paste = await screen.findByLabelText(/paste a stock extract/i);
    const stock = loadStock("uk");
    const text = Object.entries(stock.table)
      .map(([sku, q]) => `${sku}:${q[0] ?? 0}:${q[1] ?? 0}:${q[2] ?? 0}:${q[3] ?? 0}`)
      .join(",");
    fireEvent.change(paste, { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: /Import pasted stock/ }));
    await waitFor(() => expect(screen.getByText(/Imported stock for 341 SKUs/)).toBeTruthy());
  }

  it("imports the snapshot and reports the SKU count", async () => {
    await withStock();
  });

  it("assigns the SAME line counts per unit as the original dashboard", async () => {
    await withStock();
    for (const unit of ["F2&F3", "Unit 3", "Unit 4"] as const) {
      const want = baseline.units[unit]!.unitLines;
      const tab = await screen.findByRole("tab", { name: new RegExp(`^${escapeRe(unit)}`) });
      expect(within(tab).getByText(String(want)), `${unit} should show ${want}`).toBeTruthy();
    }
    // 168 + 202 + 44 = 414 approved lines, matching the golden baseline.
    expect(
      baseline.units["F2&F3"]!.unitLines +
        baseline.units["Unit 3"]!.unitLines +
        baseline.units["Unit 4"]!.unitLines
    ).toBe(414);
  });

  it("the report buttons show Packlist lines and Barcode = SUM(Send Qty)", async () => {
    await withStock();
    // Default unit is F2&F3: 168 lines, 542 labels.
    const packlist = await screen.findByRole("tab", { name: /^Packlist/ });
    expect(within(packlist).getByText("168")).toBeTruthy();
    const barcode = await screen.findByRole("tab", { name: /^Barcode/ });
    expect(within(barcode).getByText("542")).toBeTruthy();
    expect(baseline.units["F2&F3"]!.barcode.count).toBe(542);
  });

  it("shows the approved line and unit totals for the chosen unit", async () => {
    await withStock();
    await waitFor(() =>
      expect(screen.getByText(/168 approved/)).toBeTruthy()
    );
    expect(screen.getByText(/542 units to send/)).toBeTruthy();
  });

  it("Out of stock holds the 103 lines no rule could place", async () => {
    await withStock();
    const outTab = await screen.findByRole("tab", { name: /Out of stock/ });
    expect(within(outTab).getByText("103")).toBeTruthy();
  });

  it("a manual warehouse override moves a line and is persisted", async () => {
    await withStock();
    // Switch to Unit 4, which has the fewest lines, and move the first one to F2&F3.
    fireEvent.click(await screen.findByRole("tab", { name: /^Unit 4/ }));
    await waitFor(() => expect(screen.getByText(/44 approved/)).toBeTruthy());

    const selects = document.querySelectorAll<HTMLSelectElement>("table.dt select");
    expect(selects.length).toBeGreaterThan(0);
    fireEvent.change(selects[0]!, { target: { value: "F2&F3" } });

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("v2.decisions.line.test-batch") ?? "{}");
      const entries = Object.entries(stored) as [string, { warehouseManual?: string }][];
      expect(entries.length).toBe(1);
      expect(entries[0]![1].warehouseManual).toBe("F2&F3");
      // D1 fix: the key is batch + row ordinal, never PO|ASIN.
      expect(entries[0]![0]).toMatch(/^test-batch#\d+$/);
    });

    // Unit 4 now has one fewer line, F2&F3 one more.
    await waitFor(() => {
      const u4 = screen.getByRole("tab", { name: /^Unit 4/ });
      expect(within(u4).getByText("43")).toBeTruthy();
      const f2 = screen.getByRole("tab", { name: /^F2&F3/ });
      expect(within(f2).getByText("169")).toBeTruthy();
    });
  });

  it("a manual Send Qty is persisted and never exceeds Expected", async () => {
    await withStock();
    const inputs = document.querySelectorAll<HTMLInputElement>('table.dt input[type="number"]');
    expect(inputs.length).toBeGreaterThan(0);
    fireEvent.change(inputs[0]!, { target: { value: "3" } });

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("v2.decisions.line.test-batch") ?? "{}");
      const vals = Object.values(stored) as { sendQty?: number }[];
      expect(vals.length).toBe(1);
      expect(vals[0]!.sendQty).toBe(3);
    });
  });

  it("with stock loaded, all 17 Amazon FCs clear the £30 minimum", async () => {
    await withStock();
    // Back to the Edit Line Sheet, where the value check lives.
    fireEvent.click(screen.getByRole("tab", { name: "Edit Line Sheet" }));
    await waitFor(() => {
      const summary = [...document.querySelectorAll("details.fcbox > summary")].find((el) =>
        /Warehouse value check/.test(el.textContent ?? "")
      );
      expect(summary?.textContent).toMatch(/0 cut of 17/);
    });
    // And the "no stock" explanation is gone, because stock IS loaded.
    expect(screen.queryByText(/No stock is loaded/)).toBeNull();
    expect(baseline.fcSummary.filter((f) => f.cut).length).toBe(0);
  });

  it("Box Summary is SKU-grouped and says so", async () => {
    await withStock();
    fireEvent.click(await screen.findByRole("tab", { name: "Box Summary" }));
    expect(
      await screen.findByText(/grouped by/)
    ).toBeTruthy();
    expect(screen.getByText(/row count is expected to\s+differ/)).toBeTruthy();
    // The F2&F3 unit has 75 distinct Correct SKUs against 168 Packlist lines.
    await waitFor(() => expect(screen.getByText(/75 SKUs/)).toBeTruthy());
  });
});

describe("Whole Mapping", () => {
  it("renders the sheet and reports the row count", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "Whole Mapping (UK)" }));
    await waitFor(() => expect(screen.getByText(/mapping rows/)).toBeTruthy());
    expect(screen.getByText(/box details 1,401 rows|box details 1401 rows/)).toBeTruthy();
  });

  it("reports no unmapped PO ASINs for the real dataset", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "Whole Mapping (UK)" }));
    const tab = await screen.findByRole("button", { name: /PO ASINs not in mapping \(0\)/ });
    expect(tab).toBeTruthy();
    // And therefore no warning banner about unmapped lines.
    expect(screen.queryByText(/have no Correct SKU/)).toBeNull();
  });

  it("an inline correction is persisted as an override, not a sheet edit", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "Whole Mapping (UK)" }));
    const editButtons = await waitFor(() => {
      const b = document.querySelectorAll<HTMLButtonElement>('table.dt button[title^="Edit Correct SKU"]');
      if (!b.length) throw new Error("no edit buttons");
      return b;
    });
    fireEvent.click(editButtons[0]!);
    const skuInput = await screen.findByPlaceholderText("Correct SKU");
    fireEvent.change(skuInput, { target: { value: "OVERRIDDEN-SKU" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("v2.override.mapping.UK") ?? "{}");
      const vals = Object.values(stored) as { correctSku?: string }[];
      expect(vals.some((v) => v.correctSku === "OVERRIDDEN-SKU")).toBe(true);
    });
    // The uploaded sheet itself is untouched.
    const sheet = JSON.parse(localStorage.getItem("v2.mapping.UK") ?? "{}");
    expect(JSON.stringify(sheet.rows)).not.toContain("OVERRIDDEN-SKU");
  });
});

describe("market and PO type switching", () => {
  it("switching to DE shows the DE labels and no DE PO", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "DE" }));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Stock Check (DE)" })).toBeTruthy()
    );
    await settleUntil(pageHas("No PO loaded for DE Weekly"));
    expect(screen.getByText(/No PO loaded for DE Weekly/)).toBeTruthy();
  });

  it("switching to Bulk keeps the UK PO slot separate", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Bulk PO" }));
    await settleUntil(pageHas("No PO loaded for UK Bulk"));
    expect(screen.getByText(/No PO loaded for UK Bulk/)).toBeTruthy();
  });
});

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\&]/g, "\\$&");
}

describe("sample-data seeding", () => {
  /** Serves the seed files from disk, standing in for the dev/static server. */
  function stubSeedFetch(): void {
    const { readFileSync, existsSync } = require("node:fs") as typeof import("node:fs");
    const { join } = require("node:path") as typeof import("node:path");
    const dir = join(process.cwd(), "app", "public", "seed");
    vi.stubGlobal("fetch", async (url: string) => {
      const name = String(url).split("/").pop() ?? "";
      const file = join(dir, name);
      if (!existsSync(file)) return { ok: false, status: 404 } as Response;
      const text = readFileSync(file, "utf8");
      return { ok: true, status: 200, json: async () => JSON.parse(text) } as Response;
    });
  }

  it("seeds the MAPPING even when a PO is already loaded", async () => {
    // The reported bug: an operator had uploaded a PO, so the old all-or-nothing
    // gate skipped seeding entirely and Whole Mapping stayed empty for good.
    localStorage.clear();
    window.history.replaceState(null, "", window.location.pathname);
    const po = loadUkPo();
    localStorage.setItem(
      "v2.batch.UK.Weekly",
      JSON.stringify({
        id: "operator-upload",
        market: "UK",
        poType: "Weekly",
        filename: "their-own-po.csv",
        uploadedAt: new Date().toISOString(),
        lineCount: po.lines.length,
        header: po.header,
        rows: [po.header, ...po.lines.map((l) => po.header.map((h) => l.raw[h] ?? ""))],
      })
    );
    expect(localStorage.getItem("v2.mapping.UK")).toBeNull();

    stubSeedFetch();
    renderApp();

    await settleUntil(() => localStorage.getItem("v2.mapping.UK") !== null, { timeout: 10000 });
    const stored = JSON.parse(localStorage.getItem("v2.mapping.UK")!);
    expect(stored.rows.length).toBe(5750);

    // The operator's own PO is untouched.
    const batch = JSON.parse(localStorage.getItem("v2.batch.UK.Weekly")!);
    expect(batch.id).toBe("operator-upload");
    expect(batch.filename).toBe("their-own-po.csv");
  });

  it("never replaces a mapping the operator uploaded", async () => {
    localStorage.clear();
    window.history.replaceState(null, "", window.location.pathname);
    localStorage.setItem(
      "v2.mapping.UK",
      JSON.stringify({
        filename: "their-own-mapping.csv",
        uploadedAt: new Date().toISOString(),
        header: ["ASIN", "Channel", "Listings SKU", "Correct SKU", "EAN", "Image Url"],
        rows: [["B0OWN00001", "LEDSone", "OWN-SKU", "OWN-SKU", "1", ""]],
      })
    );
    stubSeedFetch();
    renderApp();

    await settleUntil(pageHas("Whole Mapping"));
    await settleUntil(() => {
      const m = JSON.parse(localStorage.getItem("v2.mapping.UK")!);
      return m.filename === "their-own-mapping.csv" && m.rows.length === 1;
    });
    const m = JSON.parse(localStorage.getItem("v2.mapping.UK")!);
    expect(m.filename).toBe("their-own-mapping.csv");
    expect(m.rows).toHaveLength(1);
  });

  it("retries seeding after a failed load instead of giving up for good", async () => {
    // The second bug: a 'seeded' marker was written even when every fetch failed,
    // so one bad load (files missing, server restarting) suppressed seeding forever.
    localStorage.clear();
    window.history.replaceState(null, "", window.location.pathname);
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 404 }) as Response);
    const first = renderApp();
    await settleUntil(pageHas("No PO loaded"), { timeout: 8000 });
    expect(localStorage.getItem("v2.mapping.UK")).toBeNull();
    first.unmount();

    // Now the files are available: the next load must seed.
    stubSeedFetch();
    renderApp();
    await settleUntil(() => localStorage.getItem("v2.mapping.UK") !== null, { timeout: 10000 });
    expect(JSON.parse(localStorage.getItem("v2.mapping.UK")!).rows.length).toBe(5750);
  });
});
