/**
 * Mapping index — ASIN -> Correct SKU, EAN, image; plus box size per Correct SKU.
 *
 * PERFORMANCE (Phase 1 defect D9)
 * The original dashboard rebuilds its ASIN map on every `srows()` call (8 call sites)
 * and, worse, `imgCands()` walks all 5,750 mapping rows PER PO LINE, which is roughly
 * 3.0 million iterations for one New Format render. This module builds every lookup
 * ONCE and answers in O(1). Phase 2 measures both (see tests/performance).
 *
 * Semantics are preserved exactly, including the original's "first non-empty wins"
 * rule, which is load-order dependent and therefore made explicit here.
 */
import type { MappingRecord } from "../types.js";

export interface MappingOverride {
  readonly correctSku?: string;
  readonly ean?: string;
  readonly imageUrl?: string;
}

export interface MappingIndexOptions {
  /** Operator corrections, layered OVER the uploaded sheet. Keyed by ASIN. */
  readonly overrides?: Readonly<Record<string, MappingOverride>>;
  /** Box size per Correct SKU, from the Box Details sheet. Keys upper-cased. */
  readonly boxSizes?: Readonly<Record<string, string>>;
  /** Operator box-size corrections, keyed by upper-cased Correct SKU. */
  readonly boxOverrides?: Readonly<Record<string, string>>;
  /** SKU -> image URL from inventory.product_images (last resort in the chain). */
  readonly dbImages?: Readonly<Record<string, string>>;
}

export class MappingIndex {
  /** ASIN -> Correct SKU (first non-empty wins, then overrides applied). */
  private readonly asinToSku = new Map<string, string>();
  /** ASIN -> image URL from the mapping sheet (first http(s) value wins). */
  private readonly asinToImage = new Map<string, string>();
  /** ASIN -> EAN. */
  private readonly asinToEan = new Map<string, string>();
  /** Upper-cased Correct SKU -> every mapping image seen for it (ordered, unique). */
  private readonly skuToImages = new Map<string, string[]>();
  /** Upper-cased ASIN -> every mapping image seen for it (ordered, unique). */
  private readonly asinToImages = new Map<string, string[]>();
  private readonly boxSizes: Readonly<Record<string, string>>;
  private readonly boxOverrides: Readonly<Record<string, string>>;
  private readonly dbImages: Readonly<Record<string, string>>;
  readonly overriddenAsins: ReadonlySet<string>;

  constructor(records: readonly MappingRecord[], options: MappingIndexOptions = {}) {
    this.boxSizes = options.boxSizes ?? {};
    this.boxOverrides = options.boxOverrides ?? {};
    this.dbImages = options.dbImages ?? {};

    for (const r of records) {
      const asin = (r.asin ?? "").trim();
      if (!asin) continue;
      const sku = (r.correctSku ?? "").trim();

      // "first non-empty wins" — matches the original `smap()`.
      if (sku && !this.asinToSku.has(asin)) this.asinToSku.set(asin, sku);
      if (!this.asinToEan.has(asin) && (r.ean ?? "").trim()) {
        this.asinToEan.set(asin, r.ean.trim());
      }

      const img = normaliseImageUrl(r.imageUrl);
      if (img) {
        if (!this.asinToImage.has(asin)) this.asinToImage.set(asin, img);
        pushUnique(this.asinToImages, asin.toUpperCase(), img);
        if (sku) pushUnique(this.skuToImages, sku.toUpperCase(), img);
      }
    }

    // Layer operator corrections over the sheet. Non-destructive by construction:
    // the uploaded records above are never mutated.
    const overridden = new Set<string>();
    for (const [asin, ov] of Object.entries(options.overrides ?? {})) {
      const a = asin.trim();
      if (!a) continue;
      overridden.add(a);
      if (ov.correctSku !== undefined && ov.correctSku.trim()) {
        this.asinToSku.set(a, ov.correctSku.trim());
      }
      if (ov.ean !== undefined && ov.ean.trim()) this.asinToEan.set(a, ov.ean.trim());
      const img = normaliseImageUrl(ov.imageUrl);
      if (img) {
        this.asinToImage.set(a, img);
        // An override image takes precedence, so it goes to the FRONT.
        const list = this.asinToImages.get(a.toUpperCase()) ?? [];
        this.asinToImages.set(a.toUpperCase(), [img, ...list.filter((x) => x !== img)]);
      }
    }
    this.overriddenAsins = overridden;
  }

  get size(): number {
    return this.asinToSku.size;
  }

  correctSku(asin: string): string {
    return this.asinToSku.get((asin ?? "").trim()) ?? "";
  }

  isMapped(asin: string): boolean {
    return this.asinToSku.has((asin ?? "").trim());
  }

  ean(asin: string): string {
    return this.asinToEan.get((asin ?? "").trim()) ?? "";
  }

  /** Box size for a Correct SKU, operator correction winning. */
  boxSize(correctSku: string): string {
    const k = (correctSku ?? "").trim().toUpperCase();
    return this.boxOverrides[k] ?? this.boxSizes[k] ?? "";
  }

  /**
   * Image candidates in the precedence the PDF (S8) specifies:
   * "use the Whole Mapping image; if the link fails, the Box Details image;
   *  then the Ledsone DB image."
   *
   * O(1) rather than the original's O(mapping rows) per call.
   */
  imageCandidates(asin: string, correctSku: string): string[] {
    const out: string[] = [];
    const add = (v: string | undefined) => {
      const u = normaliseImageUrl(v);
      if (u && !out.includes(u)) out.push(u);
    };
    for (const u of this.asinToImages.get((asin ?? "").trim().toUpperCase()) ?? []) add(u);
    for (const u of this.skuToImages.get((correctSku ?? "").trim().toUpperCase()) ?? []) add(u);
    add(this.dbImages[(correctSku ?? "").trim().toUpperCase()]);
    return out;
  }

  /** ASINs present in the PO but absent from the mapping (PDF S6 quick filter). */
  missingAsins(poAsins: readonly string[]): string[] {
    return [...new Set(poAsins.map((a) => (a ?? "").trim()))]
      .filter((a) => a && !this.asinToSku.has(a))
      .sort();
  }
}

/**
 * Normalises a mapping image URL exactly as the original `imgCands()` does:
 * rejects non-http(s), upgrades http -> https, and rewrites Amazon size suffixes.
 */
export function normaliseImageUrl(value: string | undefined): string | null {
  const v = String(value ?? "").trim();
  if (!/^https?:\/\//i.test(v)) return null;
  return v.replace(/^http:\/\//i, "https://").replace(/\._[A-Z]{2}\d+_\./, "._SL200_.");
}

function pushUnique(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (!list) {
    map.set(key, [value]);
  } else if (!list.includes(value)) {
    list.push(value);
  }
}

/** Builds `MappingRecord`s from a raw header + rows matrix. */
export function mappingRecordsFromRows(
  header: readonly string[],
  rows: readonly (readonly unknown[])[]
): MappingRecord[] {
  const h = header.map((x) => String(x ?? "").replace(/^﻿/, "").replace(/\s+/g, " ").trim());
  const i = (name: string) => h.indexOf(name);
  const imgIdx = h.findIndex((x) => /image/i.test(x));
  const get = (r: readonly unknown[], idx: number) =>
    idx < 0 || r[idx] === undefined || r[idx] === null ? "" : String(r[idx]);
  return rows.map((r) => ({
    asin: get(r, i("ASIN")).trim(),
    channel: get(r, i("Channel")),
    listingsSku: get(r, i("Listings SKU")),
    correctSku: get(r, i("Correct SKU")),
    ean: get(r, i("EAN")),
    imageUrl: get(r, imgIdx),
    fbmPrice: get(r, i("FBM Price")),
    vendorPrice: get(r, i("Vendor Price")),
  }));
}
