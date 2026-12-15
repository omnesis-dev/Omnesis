// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { readWatchOwnerSample } from "./owner-sample.js";
import type { JournalEvent } from "@omnesis/watch/journal";
import type { WatchJournalStore } from "./store.js";

const DOC = "d1e2f3a4-0000-4000-8000-000000000001";
const when = "2026-02-01T12:00:00.000Z";
const document: Extract<JournalEvent, { kind: "doc.event" }> = {
  seq: 4,
  kind: "doc.event",
  occurredAt: when,
  observedAt: when,
  payload: {
    op: "created",
    docId: DOC,
    sourceId: "example",
    providerId: "example",
    documentType: null,
    title: "Fictional delivery memo",
    semanticTime: when,
    changedFields: [],
    contentChanged: false,
    metadata: {},
    people: [],
  },
};

it("reads one exact sequence and resolves indexed samples at their historical bound", () => {
  const read = vi.fn((): JournalEvent[] => [document]);
  const documentAt = vi.fn(() => ({ event: document.payload, seq: document.seq }));
  const journal = { read, documentAt } satisfies Pick<WatchJournalStore, "read" | "documentAt">;
  expect(readWatchOwnerSample(journal, 4)).toEqual({
    docId: DOC,
    sourceId: "example",
    title: "Fictional delivery memo",
  });
  expect(read).toHaveBeenLastCalledWith(3, 1);
  read.mockReturnValue([
    {
      seq: 5,
      kind: "doc.indexed",
      occurredAt: when,
      observedAt: when,
      payload: { docId: DOC, eventIndexedAt: when },
    },
  ]);
  expect(readWatchOwnerSample(journal, 5)).toEqual({
    docId: DOC,
    sourceId: "example",
    title: "Fictional delivery memo",
  });
  expect(documentAt).toHaveBeenCalledWith(DOC, 5);
  expect(read).toHaveBeenLastCalledWith(4, 1);
  // A retention gap must not silently display the next event as the sample.
  expect(readWatchOwnerSample(journal, 4)).toBeNull();
  expect(readWatchOwnerSample(journal, -1)).toBeNull();
  expect(readWatchOwnerSample(journal, Number.POSITIVE_INFINITY)).toBeNull();
});

it("samples the document an item event is about", () => {
  const item: Extract<JournalEvent, { kind: "doc.item" }> = {
    seq: 6,
    kind: "doc.item",
    occurredAt: when,
    observedAt: when,
    payload: {
      docId: DOC,
      sourceId: "example-chat",
      providerId: "example",
      documentType: null,
      title: "Fictional team chat",
      metadata: {},
      people: [],
      item: {
        id: "m-1",
        at: when,
        change: "added",
        author: null,
        flags: [],
        fingerprint: "f1",
        hasText: true,
      },
    },
  };
  const journal = {
    read: (): JournalEvent[] => [item],
    documentAt: () => null,
  } satisfies Pick<WatchJournalStore, "read" | "documentAt">;

  expect(readWatchOwnerSample(journal, 6)).toEqual({
    docId: DOC,
    sourceId: "example-chat",
    title: "Fictional team chat",
  });
});
