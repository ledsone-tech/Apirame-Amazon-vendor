/**
 * Header-to-column mapping on import.
 *
 * TWO BUGS THIS PINS, both of which imported the right number of rows and the
 * wrong data, with no error anywhere:
 *
 *   1. The PO import named its own columns — "Amazon warehouse", "Unit cost",
 *      "Expected quantity". The real Amazon export says "Warehouse", "Unit Cost",
 *      "Expected Quantity". `indexOf` returned -1 for each, the cell helper turned
 *      -1 into "", the numeric helper turned "" into 0, and a 517-line PO landed
 *      with expected_qty 0, unit_cost 0 and a blank fc_code on every line.
 *
 *   2. The mapping sheet looked for "Image" where the file says "Image Url",
 *      blanking all 6,235 image URLs.
 *
 * Both were invisible to every existing test, because the import reported success
 * and the row counts were right. The fix is structural rather than a corrected
 * string: the PO import now delegates to `parsePoRows`, the one definition of an
 * Amazon row, and the sheet import resolves columns case-insensitively with aliases
 * and REFUSES when a required column is absent.
 */
import { describe, expect, it } from "vitest";
import { columnResolver } from "../../src/server/store-actions.js";
import { parsePoRows } from "@domain/po/parser.js";

/** The real UK Weekly PO header, verbatim from the export. */
const PO_HEADER = [
  "PO", "Vendor", "Warehouse", "ASIN", "External ID", "External Id Type",
  "Model Number", "Title", "Availability", "Window Type", "Window start",
  "Window end", "Expected date", "Quantity Requested", "Expected Quantity",
  "Unit Cost", "Currency code",
];

const PO_ROW = [
  "6YNM3QHG", "EQ73N", "BHX4 - Coventry, West Midlands", "B0CZ5XYZ11",
  "5060998962044", "EAN", "LSA-1", "A lamp", "In Stock", "Delivery Window",
  "14/09/2026", "20/09/2026", "14/09/2026", "24", "24", "7.35", "GBP",
];

describe("the PO import reads the REAL Amazon column names", () => {
  const parsed = parsePoRows([PO_HEADER, PO_ROW]);
  const line = parsed.lines[0]!;

  it("reads the fulfilment centre from 'Warehouse'", () => {
    // The column the old code called "Amazon warehouse", and the field every
    // grouping, filename and WH number depends on.
    expect(line.amazonFc).toBe("BHX4 - Coventry, West Midlands");
  });

  it("reads Expected Quantity and Unit Cost, not zero", () => {
    // The exact failure: both silently became 0, so every FC value was 0 and every
    // line would have shipped nothing.
    expect(line.expectedQuantity).toBe(24);
    expect(line.unitCost).toBe(7.35);
    expect(line.quantityRequested).toBe(24);
  });

  it("reads the remaining identifying columns", () => {
    expect(line.po).toBe("6YNM3QHG");
    expect(line.asin).toBe("B0CZ5XYZ11");
    expect(line.externalId).toBe("5060998962044");
    expect(line.externalIdType).toBe("EAN");
    expect(line.modelNumber).toBe("LSA-1");
    expect(line.currencyCode).toBe("GBP");
  });

  it("REFUSES a file missing a required column instead of defaulting it", () => {
    // The property that makes the whole class of bug loud rather than silent.
    const broken = PO_HEADER.filter((h) => h !== "Expected Quantity");
    expect(() => parsePoRows([broken, PO_ROW.slice(0, broken.length)])).toThrow(
      /missing required column/i
    );
  });
});

describe("columnResolver", () => {
  it("matches regardless of case and spacing", () => {
    const { find } = columnResolver(["Unit Cost", "Expected  Quantity", "  ASIN "]);
    expect(find("unit cost")).toBe(0);
    expect(find("Expected Quantity")).toBe(1);
    expect(find("asin")).toBe(2);
  });

  it("accepts an alias, and the first name is the canonical one", () => {
    const { find, missing } = columnResolver(["Image Url"]);
    // "Image Url" is what the file says; "Image" is what the old code looked for.
    expect(find("Image Url", "Image URL", "Image")).toBe(0);
    expect(missing).toEqual([]);
  });

  it("reports a column it could not find, under its canonical name", () => {
    const { find, missing } = columnResolver(["ASIN", "Correct SKU"]);
    expect(find("Box Size", "BoxSize")).toBe(-1);
    expect(missing).toEqual(["Box Size"]);
  });

  it("keeps the FIRST occurrence of a duplicated header", () => {
    // A duplicated column is a real spreadsheet artefact; silently preferring the
    // last one would change which data is imported.
    const { find } = columnResolver(["EAN", "Channel", "EAN"]);
    expect(find("EAN")).toBe(0);
  });

  it("ignores an empty header cell rather than matching it", () => {
    const { find } = columnResolver(["", "ASIN", ""]);
    expect(find("ASIN")).toBe(1);
    expect(find("")).toBe(-1);
  });

  it("resolves every column of the real mapping sheet header", () => {
    const header = [
      "ASIN", "Channel", "Listings SKU", "Correct SKU", "EAN", "Image Url",
      "FBM Price", "Vendor Price",
    ];
    const { find, missing } = columnResolver(header);
    expect(find("ASIN")).toBe(0);
    expect(find("Correct SKU", "CorrectSKU")).toBe(3);
    expect(find("Image Url", "Image URL", "Image")).toBe(5);
    expect(find("Vendor Price", "VEN Price")).toBe(7);
    expect(missing).toEqual([]);
  });

  it("resolves the real box header, whose price column is spelled differently", () => {
    const header = [
      "ASIN", "EAN", "Channel", "Listings SKU", "Correct SKU", "Box Size",
      "Asin Link", "FBM Price", "VEN Price", "Image Url",
    ];
    const { find, missing } = columnResolver(header);
    expect(find("Correct SKU")).toBe(4);
    expect(find("Box Size", "BoxSize")).toBe(5);
    // "VEN Price" here against "Vendor Price" in the mapping sheet: the reason
    // aliases exist rather than one canonical spelling.
    expect(find("Vendor Price", "VEN Price")).toBe(8);
    expect(missing).toEqual([]);
  });
});
