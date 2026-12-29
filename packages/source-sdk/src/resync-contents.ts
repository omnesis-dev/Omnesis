// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { RESYNC_CONTENT_NOTES, RESYNC_CONTENTS, isResyncContent } from "@omnesis/types";
import type { ResyncContent, ResyncContentNote, ResyncContentSupport } from "@omnesis/types";

/**
 * Whether a source keeps small copies of its pictures: always for one that
 * makes preview images, and only with the Image Understanding experiment on
 * for one that keeps copies of the pictures it finds.
 */
export function keepsPictureCopies(
  source: { documentPreviews?: unknown; pictureCopies?: unknown },
  imageUnderstanding: boolean,
): boolean {
  return (
    source.documentPreviews === true ||
    (imageUnderstanding && (source.pictureCopies === true || source.pictureCopies === "opt-in"))
  );
}

/**
 * Whether the owner has to turn on "Keep small image copies" before a source
 * keeps any, rather than turn it off to stop it.
 */
export function pictureCopiesAreOptIn(source: {
  documentPreviews?: unknown;
  pictureCopies?: unknown;
}): boolean {
  return source.documentPreviews !== true && source.pictureCopies === "opt-in";
}

/** Whether the owner's settings let a source keep its copies; see {@link pictureCopiesAreOptIn}. */
export function settingsKeepPictureCopies(
  settings: { readonly documentPreviews?: unknown } | null | undefined,
  optIn: boolean,
): boolean {
  return optIn ? settings?.documentPreviews === true : settings?.documentPreviews !== false;
}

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
  pictureCopies?: unknown;
  readsAttachments?: unknown;
}): ResyncContentSupport[] {
  return RESYNC_CONTENTS.flatMap((content): ResyncContentSupport[] => {
    const optIn =
      content === "pictures" && pictureCopiesAreOptIn(source) ? { optIn: true as const } : {};
    const own = source.contentPasses?.find((pass) => pass.content === content);
    if (own) return [{ ...own, narrow: true, ...optIn }];
    const comesAcross =
      content === "pictures" ? keepsPictureCopies(source, true) : source.readsAttachments === true;
    return comesAcross ? [{ content, narrow: false, note: "whole-source", ...optIn }] : [];
  });
}

/** The contents of a collector's announcement that this build knows. */
export function readResyncContents(raw: unknown): ResyncContentSupport[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown): ResyncContentSupport[] => {
    if (entry === null || typeof entry !== "object") return [];
    const { content, narrow, note, optIn } = entry as Record<string, unknown>;
    if (!isResyncContent(content)) return [];
    const known = RESYNC_CONTENT_NOTES.find((candidate) => candidate === note);
    return [
      {
        content,
        narrow: narrow === true,
        ...(known ? { note: known } : {}),
        ...(optIn === true ? { optIn: true as const } : {}),
      },
    ];
  });
}
