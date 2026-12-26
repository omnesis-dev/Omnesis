// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A document as readers and the index see it once its picture has a
 * description: the description beside the text, and without the line in which
 * the device that sent the picture described it itself. Two descriptions of
 * one picture read as two pieces of evidence and can disagree.
 *
 * Only the view changes. The stored text keeps the device's line, so it is
 * back as soon as the gateway's description goes.
 */

import { createLogger } from "@omnesis/core";
import { isDeviceCaptionPrefix, sourceTypeOf, type DocumentCaption } from "@omnesis/types";
import { readDocumentCaptions } from "./document-captions.js";
import { getSourceDocumentProfile } from "./repositories/SourceDocumentProfileRepository.js";
import type { Db } from "./types.js";

const log = createLogger("gateway").child("captions");

/** Opens a description wherever it is read as text: whose words these are, and that they are not a fact on record. */
export const CAPTION_LABEL = "Image description (written by AI):";

interface Captionable {
  id: string;
  sourceId: string;
  title: string;
  content: string;
}

/** `documents` with the descriptions they have; one without is returned as it is. */
export function withCaptions<T extends Captionable>(
  db: Db,
  documents: readonly T[],
): Array<T & { caption?: DocumentCaption }> {
  if (documents.length === 0) return [];
  const captions = readDocumentCaptions(
    db,
    documents.map(({ id }) => id),
  );
  if (captions.size === 0) return [...documents];
  const prefixes = new Map<string, string | null>();
  return documents.map((document) => {
    const caption = captions.get(document.id);
    if (!caption) return document;
    const sourceType = sourceTypeOf(document.sourceId);
    let prefix = prefixes.get(sourceType);
    if (prefix === undefined) {
      prefix = deviceCaptionPrefix(db, sourceType);
      prefixes.set(sourceType, prefix);
    }
    return { ...document, caption, content: withoutDeviceCaption(document, prefix) };
  });
}

/**
 * The same for rows as the document routes read them. A document with items
 * keeps its text as stored, which is what the items' offsets point into.
 */
export function withCaptionsOnRows<T extends object>(
  db: Db,
  rows: readonly T[],
  hasItems: (row: T) => boolean = () => false,
): Array<T & { caption?: DocumentCaption }> {
  const views = withCaptions(
    db,
    (rows as ReadonlyArray<T & DocumentRow>).map((row) => ({
      id: row.id,
      sourceId: row.source_id,
      title: row.title,
      content: row.content,
    })),
  );
  return rows.map((row, index) => {
    const { caption, content } = views[index]!;
    if (!caption) return row;
    return { ...row, caption, ...(hasItems(row) ? {} : { content }) };
  });
}

/** What a row of the documents table must carry to be described. */
interface DocumentRow {
  id: string;
  source_id: string;
  title: string;
  content: string;
}

/** The text without the lines the device's own description is on; the title when nothing else is left. */
function withoutDeviceCaption(document: Captionable, prefix: string | null): string {
  if (prefix === null || !document.content.includes(prefix)) return document.content;
  const lines = document.content.split("\n");
  const kept = lines.filter((line) => !line.startsWith(prefix));
  if (kept.length === lines.length) return document.content;
  return kept.join("\n").trim() || document.title;
}

/**
 * How `sourceType` marks its device's descriptions: what its descriptor
 * declares, or for a source a phone hosts, which has no descriptor here, what
 * a phone announced.
 */
function deviceCaptionPrefix(db: Db, sourceType: string): string | null {
  const declared = getSourceDocumentProfile(db, sourceType)?.deviceCaption?.linePrefix;
  if (declared) return declared;
  const devices = db
    .prepare<[], { capabilities: string }>(
      `SELECT capabilities FROM devices WHERE capabilities LIKE '%"deviceCaptions"%'
        ORDER BY COALESCE(last_seen_at, 0) DESC`,
    )
    .all();
  for (const { capabilities } of devices) {
    try {
      const marks = (JSON.parse(capabilities) as { deviceCaptions?: Record<string, unknown> })
        .deviceCaptions;
      const prefix = (marks?.[sourceType] as { linePrefix?: unknown } | undefined)?.linePrefix;
      if (typeof prefix === "string" && isDeviceCaptionPrefix(prefix)) return prefix;
    } catch {
      log.warn("Skipping a device whose stored capabilities cannot be read");
    }
  }
  return null;
}
