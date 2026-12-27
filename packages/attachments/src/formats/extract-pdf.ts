// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, type OcrFn, type OcrResult } from "@omnesis/core";
import { readPdfPages } from "./pdf-pages.js";
import { DEFAULT_MAX_TEXT_LENGTH } from "./types.js";
import type { ExtractionResult } from "./types.js";

const log = createLogger("attachments:pdf");

/**
 * A page with fewer than this many native-text characters is treated as
 * image-only (a scanned page, or a page whose content is a picture) and is a
 * candidate for OCR. Typed pages comfortably clear it; this keeps us from
 * rasterizing + OCR'ing text-heavy pages (the expensive part).
 */
const PAGE_TEXT_MIN_CHARS = 15;

/**
 * Extract text from a PDF buffer, **per page**, interleaving the native text
 * layer with OCR of image-only pages.
 *
 * For each page we take its native text (unpdf's per-page items, read in a
 * worker thread — see `pdf-pages.ts`; a page that fails to parse reads as
 * empty instead of failing the document). Pages
 * that carry little or no native text are image-only — when an `ocr` fn is
 * wired, only those pages are rasterized + OCR'd on the gateway and their
 * recognized text is spliced back in at the right page position. So a mixed PDF
 * (typed pages + scanned pages, or a page that is a photo of text) yields one
 * document with everything searchable, in reading order.
 *
 * Returns null if the PDF can't be read (encrypted or corrupt) and OCR is
 * unavailable. Successful OCR with no recognized text returns `noText`. A
 * corrupt file never throws and never leaves a rejection behind; the only
 * rejection is a PDF worker that cannot start, which is not the file's fault.
 */
export async function extractPdfText(
  data: Uint8Array,
  opts?: { maxTextLength?: number; ocr?: OcrFn; pageReferences?: boolean },
): Promise<ExtractionResult | null> {
  const maxLen = opts?.maxTextLength ?? DEFAULT_MAX_TEXT_LENGTH;

  const perPage = await readPdfPages(data);

  // The page structure couldn't be read (encrypted / corrupt / non-PDF):
  // whole-PDF OCR is the remaining chance.
  if (!perPage) {
    if (opts?.ocr) {
      try {
        const ocrResult = await opts.ocr(data, "application/pdf");
        const text = ocrResult?.text.trim();
        if (text) {
          log.debug(`PDF OCR'd (whole): ${ocrResult?.pages ?? "?"} page(s), ${text.length} chars`);
          return assemble([text], ocrResult?.pages ?? 1, maxLen, ocrResult?.pages ?? 1);
        }
        if (ocrResult) return ocrNoText(ocrResult.pages);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn(`Whole-PDF OCR failed, leaving attachment unextracted (non-fatal): ${msg}`);
      }
    }
    return null;
  }

  const ordered = (pages: string[]) =>
    opts?.pageReferences && pages.length > 1
      ? pages.map((page, i) => (page.trim() ? "[Page " + (i + 1) + "]\n" + page.trim() : ""))
      : pages;
  const sparse = perPage.flatMap((t, i) => (t.trim().length < PAGE_TEXT_MIN_CHARS ? [i] : []));

  // Every page has a real text layer, or OCR isn't wired → native text only.
  if (sparse.length === 0 || !opts?.ocr) {
    return assemble(ordered(perPage), perPage.length, maxLen, 0);
  }

  // OCR only the image-only pages; the gateway returns page-aligned `pageTexts`.
  let ocrResult: OcrResult | null;
  try {
    ocrResult = await opts.ocr(data, "application/pdf", { pages: sparse.map((i) => i + 1) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.warn(`Sparse-page PDF OCR failed, keeping native text (non-fatal): ${msg}`);
    return assemble(ordered(perPage), perPage.length, maxLen, 0, true);
  }
  if (ocrResult === null) {
    return assemble(ordered(perPage), perPage.length, maxLen, 0, true);
  }
  const pageTexts = ocrResult?.pageTexts;

  // Splice OCR back per page ONLY when the gateway's rasterized page count
  // matches unpdf's native page count — otherwise positional alignment is
  // unsafe (e.g. the rasterizer's MAX_PAGES cap, or the two libraries
  // disagreeing on the page tree) and we'd risk attaching a page's OCR to the
  // WRONG native page. On a mismatch we keep the native text and append the
  // OCR'd text as a block: content stays searchable, just not interleaved.
  if (!Array.isArray(pageTexts) || pageTexts.length !== perPage.length) {
    const ocrText = (ocrResult?.text ?? (pageTexts ?? []).join("\n\n")).trim();
    if (!ocrText) {
      return assemble(ordered(perPage), perPage.length, maxLen, 0) ?? ocrNoText(perPage.length);
    }
    log.warn(
      `PDF page-count mismatch (native=${perPage.length}, ocr=${pageTexts?.length ?? 0}) — appending OCR text instead of per-page interleave`,
    );
    const nativeText = perPage
      .map((p) => p.trim())
      .filter(Boolean)
      .join("\n\n");
    return assemble([nativeText, ocrText], perPage.length, maxLen, 1);
  }

  let ocrPageCount = 0;
  const merged = perPage.map((native, i) => {
    if (native.trim().length >= PAGE_TEXT_MIN_CHARS) return native.trim();
    const ocrText = (pageTexts[i] ?? "").trim();
    if (ocrText) ocrPageCount++;
    return ocrText;
  });

  log.debug(
    `PDF extracted: ${perPage.length} pages, ${ocrPageCount} OCR'd (of ${sparse.length} image-only)`,
  );
  return (
    assemble(ordered(merged), perPage.length, maxLen, ocrPageCount) ?? ocrNoText(perPage.length)
  );
}

function ocrNoText(pages?: number): ExtractionResult {
  return { text: "", pages, truncated: false, noText: true, extra: { ocr: true } };
}

/**
 * Join per-page text into one document body, truncated to `maxLen`. Returns
 * null when there's no text at all. `ocrPageCount > 0` stamps OCR provenance.
 */
function assemble(
  pages: string[],
  totalPages: number,
  maxLen: number,
  ocrPageCount: number,
  ocrIncomplete = false,
): ExtractionResult | null {
  let text = pages
    .map((p) => p.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim();
  if (!text) return null;
  let truncated = false;
  if (text.length > maxLen) {
    text = text.slice(0, maxLen);
    truncated = true;
  }
  const extra =
    ocrPageCount > 0 || ocrIncomplete
      ? {
          ...(ocrPageCount > 0 ? { ocr: true, ocrPageCount } : {}),
          ...(ocrIncomplete ? { ocrIncomplete: true as const } : {}),
        }
      : undefined;
  return { text, pages: totalPages, truncated, ...(extra ? { extra } : {}) };
}
