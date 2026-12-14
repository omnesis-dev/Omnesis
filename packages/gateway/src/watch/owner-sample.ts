// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { WatchJournalStore } from "./store.js";

export interface WatchOwnerSample {
  readonly docId: string;
  readonly sourceId: string;
  readonly title: string;
}

/** Owner-only corpus projection; never attach it to connection lifecycle events. */
export function readWatchOwnerSample(
  journal: Pick<WatchJournalStore, "read" | "documentAt">,
  seq: number,
): WatchOwnerSample | null {
  if (!Number.isSafeInteger(seq) || seq <= 0) return null;
  const event = journal.read(seq - 1, 1)[0];
  if (!event || event.seq !== seq) return null;
  const document =
    event.kind === "doc.event" || event.kind === "doc.item"
      ? event.payload
      : event.kind === "doc.indexed"
        ? journal.documentAt(event.payload.docId, seq)?.event
        : null;
  return document
    ? { docId: document.docId, sourceId: document.sourceId, title: document.title }
    : null;
}
