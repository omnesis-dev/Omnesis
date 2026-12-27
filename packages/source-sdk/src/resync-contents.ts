// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { RESYNC_CONTENT_NOTES, RESYNC_CONTENTS, isResyncContent } from "@omnesis/types";
import type { ResyncContent, ResyncContentNote, ResyncContentSupport } from "@omnesis/types";

/**
 * What a source's resync can be limited to.
 *
 * A content the source declares under `contentPasses` is read alone. One it
 * only comes across while it reads everything — pictures where it keeps small
 * copies, PDFs where it reads attachments — is offered too, and re-reads the
 * whole source. A source that never reads such files offers neither.
 */
export function resyncContentsOf(source: {
  contentPasses?: readonly { content: ResyncContent; note?: ResyncContentNote }[];
  documentPreviews?: unknown;
  readsAttachments?: unknown;
}): ResyncContentSupport[] {
  return RESYNC_CONTENTS.flatMap((content): ResyncContentSupport[] => {
    const own = source.contentPasses?.find((pass) => pass.content === content);
    if (own) return [{ ...own, narrow: true }];
    const comesAcross =
      content === "pictures" ? source.documentPreviews === true : source.readsAttachments === true;
    return comesAcross ? [{ content, narrow: false, note: "whole-source" }] : [];
  });
}

/** The contents of a collector's announcement that this build knows. */
export function readResyncContents(raw: unknown): ResyncContentSupport[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown): ResyncContentSupport[] => {
    if (entry === null || typeof entry !== "object") return [];
    const { content, narrow, note } = entry as Record<string, unknown>;
    if (!isResyncContent(content)) return [];
    const known = RESYNC_CONTENT_NOTES.find((candidate) => candidate === note);
    return [{ content, narrow: narrow === true, ...(known ? { note: known } : {}) }];
  });
}
