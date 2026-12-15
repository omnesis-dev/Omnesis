// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";

import {
  JOURNAL_EVENT_KINDS,
  journalEventSchema,
  parseDocItemEvent,
  type JournalEvent,
} from "./event.js";
import { parseJournal } from "./read.js";

const DOC = "d0c00004-0000-4000-8000-000000000001";
const MAYA = "0a000000-0000-4000-8000-000000000002";

function itemEvent(item: Record<string, unknown> = {}, payload: Record<string, unknown> = {}) {
  return {
    seq: 1,
    kind: "doc.item",
    occurredAt: "2026-06-01T09:05:00.000Z",
    observedAt: "2026-06-01T09:05:02.000Z",
    payload: {
      docId: DOC,
      sourceId: "chat",
      providerId: "example",
      documentType: "chat",
      title: "Maya — 1 June",
      contentHash: "day-7",
      metadata: { extra: { channel: "maya" } },
      people: [{ personId: MAYA, role: "participant", isSelf: false }],
      item: {
        id: "msg-0001",
        at: "2026-06-01T09:05:00.000Z",
        change: "added",
        author: { personId: MAYA, isSelf: false, name: "Maya Reeves", kind: "person" },
        flags: ["mentionsSelf"],
        parent: { itemId: "msg-0000", docId: DOC, authorIsSelf: true },
        fingerprint: "f-1",
        hasText: true,
        ...item,
      },
      ...payload,
    },
  };
}

function parses(value: unknown): boolean {
  return journalEventSchema.safeParse(value).success;
}

describe("the doc.item journal event", () => {
  it("is a journal kind", () => {
    expect(JOURNAL_EVENT_KINDS).toContain("doc.item");
  });

  it("round-trips through the journal's text form unchanged", () => {
    const event = itemEvent();
    const [read] = parseJournal(JSON.stringify(event));
    expect(read).toEqual(event);
    expect(parseJournal(JSON.stringify(read))).toEqual([read]);
  });

  it.each(["added", "edited", "removed"])("accepts a '%s' change", (change) => {
    expect(parses(itemEvent({ change }))).toBe(true);
  });

  it("fills in what a producer may leave out", () => {
    const event = itemEvent();
    const { flags: _flags, parent: _parent, ...item } = event.payload.item;
    const { metadata: _metadata, people: _people, contentHash: _hash, ...payload } = event.payload;
    const parsed = journalEventSchema.parse({ ...event, payload: { ...payload, item } });

    expect(parsed.kind).toBe("doc.item");
    if (parsed.kind !== "doc.item") return;
    expect(parsed.payload.item.flags).toEqual([]);
    expect(parsed.payload.item.parent).toBeUndefined();
    expect(parsed.payload.metadata).toEqual({});
    expect(parsed.payload.people).toEqual([]);
  });

  it("accepts an item nobody wrote, and an author no person matched", () => {
    expect(parses(itemEvent({ author: null, flags: ["system"], hasText: false }))).toBe(true);
    expect(parses(itemEvent({ author: { personId: null, isSelf: false, kind: "person" } }))).toBe(
      true,
    );
    expect(
      parses(
        itemEvent({ author: { personId: null, isSelf: false, name: "Build bot", kind: "agent" } }),
      ),
    ).toBe(true);
  });

  it("accepts a flag this build has no name for, so a newer producer is still read", () => {
    expect(parses(itemEvent({ flags: ["mentionsSelf", "pinned"] }))).toBe(true);
  });

  it("carries ids as the source wrote them: emoji, CJK, right-to-left, punctuation", () => {
    for (const id of ["💬-1", "メッセージ:42", "رسالة/7", "1700000000.000100", " a b "]) {
      const [read] = parseJournal(JSON.stringify(itemEvent({ id, fingerprint: id })));
      expect((read as Extract<JournalEvent, { kind: "doc.item" }>).payload.item.id).toBe(id);
    }
  });

  it.each([
    ["no item id", { id: "" }],
    ["no fingerprint", { fingerprint: "" }],
    ["a change it does not know", { change: "moved" }],
    ["a time that is not an instant", { at: "yesterday" }],
    ["a time on no calendar", { at: "2026-99-99T09:00:00.000Z" }],
    ["a time with no zone", { at: "2026-06-01T09:05:00" }],
    ["an author of an unknown kind", { author: { personId: MAYA, isSelf: false, kind: "robot" } }],
    ["an author with no stance", { author: { personId: MAYA, kind: "person" } }],
    [
      "an author id that is not an id",
      { author: { personId: "maya", isSelf: false, kind: "person" } },
    ],
    ["a parent that names no item", { parent: { itemId: "" } }],
    ["an undeclared item field", { text: "the words themselves" }],
    ["no statement of whether it has words", { hasText: undefined }],
  ])("refuses %s", (_what, item) => {
    expect(parses(itemEvent(item))).toBe(false);
  });

  it("refuses a payload field it does not declare", () => {
    expect(parses(itemEvent({}, { body: "words do not travel in the journal" }))).toBe(false);
    expect(parses(itemEvent({}, { docId: "not-a-uuid" }))).toBe(false);
  });

  it("is refused by a reader that does not know the kind, which is how an older build skips it", () => {
    // A host decodes one journal row at a time and skips a row that does not
    // parse. This is what such a build makes of a kind added after it shipped.
    const unknown = { ...itemEvent(), kind: "doc.item.v9" };
    expect(journalEventSchema.safeParse(unknown).success).toBe(false);
    expect(() => parseJournal(JSON.stringify(unknown))).toThrow();
  });
});

describe("parseDocItemEvent", () => {
  it("reads back a payload it wrote", () => {
    const payload = journalEventSchema.parse(itemEvent()).payload;
    expect(parseDocItemEvent(JSON.parse(JSON.stringify(payload)))).toEqual(payload);
  });

  it("answers null for anything else rather than throwing", () => {
    for (const value of [null, undefined, "doc.item", 7, [], {}, { item: {} }, itemEvent()]) {
      expect(parseDocItemEvent(value)).toBeNull();
    }
  });
});
