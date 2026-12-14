// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmodSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tableWrites } from "@omnesis/source-sdk";
import { documentItemsProblem, DOCUMENT_ITEM_LIMITS, itemFingerprint } from "@omnesis/types";
import { buildCallDay, CALLS_RENDER_VERSION, syncCalls, type CallRow } from "./calls.js";
import {
  addCall,
  at,
  callsSourceId,
  omatelFixture,
  providerId,
  type OmatelFixture,
} from "./testing/fixtures.js";
import type { OmatelCursor } from "./group-sync.js";

const PEER = "+12025550141";
const OTHER = "+12025550142";

let fx: OmatelFixture;
beforeEach(() => {
  fx = omatelFixture();
});
afterEach(() => fx.cleanup());

const options = (extra: { dataCutoff?: string; phoneRegion?: string } = {}) => ({
  dataDir: fx.dir,
  sourceId: callsSourceId,
  providerId,
  ...extra,
});

/** Run pages until the cycle ends, as the host does. */
function cycle(cursor: OmatelCursor | null, extra = {}) {
  const pages = [];
  let next = cursor;
  for (;;) {
    const page = syncCalls(next, options(extra));
    pages.push(page);
    next = page.cursor;
    if (!page.hasMore) return { pages, cursor: next, last: page };
  }
}

const records = (page: ReturnType<typeof syncCalls>) =>
  tableWrites(page.analytics)[0] ?? { tableName: "omatel_call_log", records: [] };

describe("omatel call log", () => {
  it("bootstraps one call-log document per UTC day and one row per call", () => {
    const db = fx.calls();
    addCall(db, {
      number: PEER,
      direction: "in",
      outcome: "answered",
      startedAt: at("2026-03-04T09:15"),
      duration: 185,
    });
    addCall(db, {
      number: OTHER,
      direction: "out",
      outcome: "unanswered",
      startedAt: at("2026-03-04T18:02"),
    });
    addCall(db, {
      number: PEER,
      direction: "in",
      outcome: "missed",
      startedAt: at("2026-03-05T07:30"),
    });

    const { last } = cycle(null);

    expect(last.documents?.map((d) => d.externalId)).toEqual([
      "call-log:2026-03-04",
      "call-log:2026-03-05",
    ]);
    const day = last.documents![0]!;
    expect(day.content).toBe(
      [
        "# Calls — 2026-03-04",
        "",
        "**Total:** 2 calls, 3m 5s",
        "",
        `- 09:15 Incoming call ← ${PEER}, 3m 5s`,
        `- 18:02 Outgoing call → ${OTHER} (no answer)`,
      ].join("\n"),
    );
    expect(day.metadata.documentType).toBe("call-log");
    expect(day.metadata.rollingAggregate).toBe(true);
    expect(day.metadata.people).toEqual([
      { role: "participant", name: "You", isSelf: true },
      { role: "participant", phones: [PEER] },
      { role: "participant", phones: [OTHER] },
    ]);
    expect(day.metadata.extra).toMatchObject({
      date: "2026-03-04",
      callCount: 2,
      totalDurationSeconds: 185,
    });

    const write = records(last);
    expect(write.tableName).toBe("omatel_call_log");
    expect(write.records).toHaveLength(3);
    expect(write.records![0]).toEqual({
      id: "1",
      date: "2026-03-04",
      time: "2026-03-04T09:15:00.000Z",
      direction: "incoming",
      outcome: "answered",
      duration_seconds: 185,
      connected: true,
      counterparty: PEER,
    });
    expect(write.presentKeys).toEqual([{ id: "1" }, { id: "2" }, { id: "3" }]);
    expect(last.progress).toMatchObject({ coverage: "complete", percentComplete: 100 });
  });

  it("renders nothing on a cycle where no call changed, and still names every call", () => {
    addCall(fx.calls(), {
      number: PEER,
      direction: "in",
      outcome: "answered",
      startedAt: at("2026-03-04T09:15"),
      duration: 60,
    });
    const first = cycle(null);

    const again = cycle(first.cursor);

    expect(again.pages).toHaveLength(1);
    expect(again.last.documents).toEqual([]);
    expect(again.last.deletedExternalIds).toEqual([]);
    expect(records(again.last).records).toEqual([]);
    // The gateway removes a deleted call only after several spaced snapshots
    // omit it, so an unchanged cycle still sends one.
    expect(records(again.last).presentKeys).toEqual([{ id: "1" }]);
    expect(again.last.issues).toEqual([]);
    expect(again.cursor).toEqual(first.cursor);
  });

  it("re-renders only the day a new call lands on", () => {
    const db = fx.calls();
    addCall(db, {
      number: PEER,
      direction: "in",
      outcome: "answered",
      startedAt: at("2026-03-04T09:15"),
      duration: 60,
    });
    addCall(db, {
      number: PEER,
      direction: "in",
      outcome: "answered",
      startedAt: at("2026-03-05T09:15"),
      duration: 60,
    });
    const first = cycle(null);

    addCall(db, {
      number: OTHER,
      direction: "in",
      outcome: "rejected",
      startedAt: at("2026-03-05T20:00"),
    });
    const next = cycle(first.cursor);

    expect(next.last.documents?.map((d) => d.externalId)).toEqual(["call-log:2026-03-05"]);
    expect(next.last.documents![0]!.content).toContain(
      `- 20:00 Incoming call ← ${OTHER} (declined)`,
    );
    expect(records(next.last).records?.map((r) => r.id)).toEqual(["2", "3"]);
    expect(records(next.last).presentKeys).toEqual([{ id: "1" }, { id: "2" }, { id: "3" }]);
  });

  it("deletes a day whose calls the owner removed, and names the calls left", () => {
    const db = fx.calls();
    addCall(db, {
      number: PEER,
      direction: "in",
      outcome: "missed",
      startedAt: at("2026-03-04T09:15"),
    });
    const kept = addCall(db, {
      number: PEER,
      direction: "out",
      outcome: "answered",
      startedAt: at("2026-03-06T09:15"),
      duration: 30,
    });
    const first = cycle(null);

    db.prepare("DELETE FROM calls WHERE started_at < ?").run(at("2026-03-05T00:00"));
    const next = cycle(first.cursor);

    expect(next.last.deletedExternalIds).toEqual(["call-log:2026-03-04"]);
    expect(next.last.documents).toEqual([]);
    expect(records(next.last).presentKeys).toEqual([{ id: String(kept) }]);
    expect(Object.keys(next.cursor!.groups)).toEqual(["2026-03-06"]);
  });

  it("pages a long history and sends presence only on the last page", () => {
    const db = fx.calls();
    for (let day = 0; day < 130; day++) {
      addCall(db, {
        number: PEER,
        direction: "in",
        outcome: "answered",
        startedAt: Date.UTC(2025, 0, 1 + day, 12),
        duration: 10,
      });
    }

    const { pages, cursor } = cycle(null);

    expect(pages).toHaveLength(2);
    expect(pages[0]!.documents).toHaveLength(100);
    expect(records(pages[0]!).presentKeys).toBeUndefined();
    expect(pages[0]!.issues).toBeUndefined();
    expect(pages[1]!.documents).toHaveLength(30);
    expect(records(pages[1]!).presentKeys).toHaveLength(130);
    expect(Object.keys(cursor!.groups)).toHaveLength(130);
  });

  it("reads nothing before the data cutoff", () => {
    const db = fx.calls();
    addCall(db, {
      number: PEER,
      direction: "in",
      outcome: "answered",
      startedAt: at("2026-03-04T09:15"),
      duration: 5,
    });
    addCall(db, {
      number: PEER,
      direction: "in",
      outcome: "answered",
      startedAt: at("2026-03-04T12:00"),
      duration: 5,
    });

    const { last } = cycle(null, { dataCutoff: "2026-03-04T10:00:00.000Z" });

    expect(last.documents![0]!.metadata.extra).toMatchObject({ callCount: 1 });
    expect(records(last).records).toHaveLength(1);
    expect(last.progress?.coverage).toBe("partial");
  });

  it("renders again every day when the rendering version changes", () => {
    addCall(fx.calls(), {
      number: PEER,
      direction: "in",
      outcome: "answered",
      startedAt: at("2026-03-04T09:15"),
    });
    const first = cycle(null);

    const next = cycle({ ...first.cursor!, render: 0 });

    expect(next.last.documents?.map((d) => d.externalId)).toEqual(["call-log:2026-03-04"]);
    expect(next.last.deletedExternalIds).toEqual([]);
  });

  it("treats a phone that has never placed a call as empty, without asserting it", () => {
    const { last } = cycle(null);

    expect(last.documents).toEqual([]);
    expect(last.deletedExternalIds).toEqual([]);
    expect(last.hasMore).toBe(false);
    expect(tableWrites(last.analytics)).toEqual([]);
    expect(last.issues).toEqual([]);
    expect(last.progress).toMatchObject({ percentComplete: 100 });
  });

  describe("after bootstrap, a calls.db that cannot be read", () => {
    const bootstrap = () => {
      const db = fx.calls();
      addCall(db, {
        number: PEER,
        direction: "in",
        outcome: "missed",
        startedAt: at("2026-03-04T09:15"),
      });
      addCall(db, {
        number: OTHER,
        direction: "out",
        outcome: "answered",
        startedAt: at("2026-03-05T10:00"),
        duration: 42,
      });
      return cycle(null).cursor;
    };

    /** The store reads again: nothing re-renders, nothing is deleted, every call is named. */
    const expectRestored = (cursor: OmatelCursor) => {
      const back = cycle(cursor);
      expect(back.last.documents).toEqual([]);
      expect(back.last.deletedExternalIds).toEqual([]);
      expect(records(back.last).presentKeys).toEqual([{ id: "1" }, { id: "2" }]);
      expect(back.last.issues).toEqual([]);
      expect(back.cursor).toEqual(cursor);
    };

    it.each([
      ["the file is replaced", "calls.db" as const],
      ["its folder is moved", undefined],
    ])("deletes nothing and keeps the cursor while %s, then picks up where it was", (_, file) => {
      const cursor = bootstrap();
      const restore = fx.hide(file);

      const gone = cycle(cursor);

      expect(gone.pages).toHaveLength(1);
      expect(gone.last.documents).toEqual([]);
      expect(gone.last.deletedExternalIds).toEqual([]);
      expect(tableWrites(gone.last.analytics)).toEqual([]);
      expect(gone.last.issues).toEqual([expect.objectContaining({ code: "snapshot-withheld" })]);
      expect(gone.cursor).toEqual(cursor);

      restore();
      expectRestored(cursor);
    });

    // A folder's search permission is a POSIX mode bit: Windows grants every
    // user traverse access, so a store in a readable folder cannot be hidden
    // this way there.
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "fails the page as a permission problem when its folder may not be searched",
      () => {
        const cursor = bootstrap();
        chmodSync(fx.dir, 0o000);
        try {
          expect(() => syncCalls(cursor, options())).toThrow(/for reading \(EACCES\)/);
        } finally {
          chmodSync(fx.dir, 0o700);
        }
        expectRestored(cursor);
      },
    );
  });

  it("normalizes a national number with the phone's region, and keeps one it cannot parse", () => {
    const rows: CallRow[] = [
      {
        id: 1,
        number: "07700 000000",
        raw_number: "07700 000000",
        direction: "in",
        outcome: "answered",
        started_at: at("2026-03-04T09:15"),
        duration: 1,
      },
      {
        id: 2,
        number: "",
        raw_number: "BANK",
        direction: "in",
        outcome: "missed",
        started_at: at("2026-03-04T10:00"),
        duration: 0,
      },
    ];

    const doc = buildCallDay("2026-03-04", rows, {
      sourceId: callsSourceId,
      providerId,
      phoneRegion: "GB",
    });

    expect(doc.metadata.people).toContainEqual({ role: "participant", phones: ["+447700000000"] });
    expect(doc.content).toContain("- 10:00 Incoming call ← BANK (missed)");
    expect(doc.metadata.people).toHaveLength(2);
  });

  describe("items", () => {
    const call = (over: Partial<CallRow> & Pick<CallRow, "id">): CallRow => ({
      number: PEER,
      raw_number: PEER,
      direction: "in",
      outcome: "answered",
      started_at: at("2026-03-04T09:00") + over.id * 60_000,
      duration: 0,
      ...over,
    });
    const build = (rows: CallRow[], phoneRegion?: string) =>
      buildCallDay("2026-03-04", rows, { sourceId: callsSourceId, providerId, phoneRegion });

    it("declares each call with its line, time and party, and no words", () => {
      const db = fx.calls();
      addCall(db, {
        number: PEER,
        direction: "in",
        outcome: "answered",
        startedAt: at("2026-03-04T09:15"),
        duration: 185,
      });
      addCall(db, {
        number: OTHER,
        direction: "out",
        outcome: "unanswered",
        startedAt: at("2026-03-04T18:02"),
      });
      addCall(db, {
        number: PEER,
        direction: "in",
        outcome: "missed",
        startedAt: at("2026-03-05T07:30"),
      });

      const docs = cycle(null).last.documents!;
      const day = docs[0]!;

      expect(documentItemsProblem(day.content, day.items)).toBeNull();
      const header = "# Calls — 2026-03-04\n\n**Total:** 2 calls, 3m 5s\n\n";
      const first = `- 09:15 Incoming call ← ${PEER}, 3m 5s`;
      const second = `- 18:02 Outgoing call → ${OTHER} (no answer)`;
      expect(day.items).toEqual({
        version: 1,
        items: [
          {
            id: "1",
            at: "2026-03-04T09:15:00.000Z",
            author: { identifiers: [{ kind: "phone", value: PEER }] },
            start: header.length,
            end: header.length + first.length,
            fingerprint: itemFingerprint("incoming|185|answered"),
          },
          {
            id: "2",
            at: "2026-03-04T18:02:00.000Z",
            author: { isSelf: true },
            flags: ["fromSelf"],
            start: header.length + first.length + 1,
            end: header.length + first.length + 1 + second.length,
            fingerprint: itemFingerprint("outgoing|0|unanswered"),
          },
        ],
      });
      expect(day.items!.items.map((item) => day.content.slice(item.start, item.end))).toEqual([
        first,
        second,
      ]);
      expect(documentItemsProblem(docs[1]!.content, docs[1]!.items)).toBeNull();
      expect(docs[1]!.items!.items.map((item) => item.id)).toEqual(["3"]);
    });

    it("declares every outcome, the same number called repeatedly, and a peer with no number", () => {
      const rows = [
        call({ id: 1, duration: 59 }),
        call({ id: 2, outcome: "missed" }),
        call({ id: 3, outcome: "rejected" }),
        call({ id: 4, outcome: "blocked" }),
        call({ id: 5, direction: "out", outcome: "unanswered" }),
        call({ id: 6, direction: "out", outcome: "failed" }),
        call({ id: 7, direction: "out", duration: 3600 }),
        call({ id: 8, outcome: "voicemail" }),
        call({ id: 9, number: "", raw_number: "" }),
        call({ id: 10, number: "", raw_number: "Müller 📞 局" }),
      ];
      const day = build(rows);

      expect(day.content).toBe(
        [
          "# Calls — 2026-03-04",
          "",
          "**Total:** 10 calls, 60m 59s",
          "",
          `- 09:01 Incoming call ← ${PEER}, 59s`,
          `- 09:02 Incoming call ← ${PEER} (missed)`,
          `- 09:03 Incoming call ← ${PEER} (declined)`,
          `- 09:04 Incoming call ← ${PEER} (blocked)`,
          `- 09:05 Outgoing call → ${PEER} (no answer)`,
          `- 09:06 Outgoing call → ${PEER} (failed)`,
          `- 09:07 Outgoing call → ${PEER}, 60m`,
          `- 09:08 Incoming call ← ${PEER} (voicemail)`,
          "- 09:09 Incoming call ← Unknown, 0s",
          "- 09:10 Incoming call ← Müller 📞 局, 0s",
        ].join("\n"),
      );
      expect(documentItemsProblem(day.content, day.items)).toBeNull();
      const items = day.items!.items;
      expect(items.map((item) => day.content.slice(item.start, item.end))).toEqual(
        day.content.split("\n").slice(4),
      );
      expect(items.map((item) => item.id)).toEqual(rows.map((row) => String(row.id)));
      expect(
        items.every((item) => item.textStart === undefined && item.textEnd === undefined),
      ).toBe(true);
      expect(items.map((item) => item.flags)).toEqual(
        rows.map((row) => (row.direction === "out" ? ["fromSelf"] : undefined)),
      );
      expect(items[4]!.author).toEqual({ isSelf: true });
      expect(items[8]!.author).toBeUndefined();
      expect(items[9]!.author).toBeUndefined();
      expect(new Set(items.map((item) => item.fingerprint)).size).toBe(9);
    });

    it("names an incoming caller by the phone their participant entry carries", () => {
      const day = build([call({ id: 1, number: "", raw_number: "(202) 555-0141" })], "US");

      expect(day.metadata.people).toContainEqual({ role: "participant", phones: [PEER] });
      expect(day.items!.items[0]!.author).toEqual({
        identifiers: [{ kind: "phone", value: PEER }],
      });
    });

    it("changes a call's fingerprint with its direction, length or outcome, and with nothing else", () => {
      const print = (over: Partial<CallRow>) =>
        build([call({ id: 1, ...over })]).items!.items[0]!.fingerprint;
      const base = print({});

      expect(print({ number: OTHER, raw_number: OTHER })).toBe(base);
      expect(print({ started_at: at("2026-03-04T23:00") })).toBe(base);
      expect(print({ direction: "out" })).not.toBe(base);
      expect(print({ duration: 1 })).not.toBe(base);
      expect(print({ outcome: "missed" })).not.toBe(base);
    });

    it("keeps each call's range right when the total above it grows", () => {
      const one = build([call({ id: 1, duration: 5 })]);
      const eleven = build(
        Array.from({ length: 11 }, (_, index) => call({ id: index + 1, duration: 600 })),
      );

      expect(eleven.content.split("\n")[2]).toBe("**Total:** 11 calls, 110m");
      for (const day of [one, eleven]) {
        expect(documentItemsProblem(day.content, day.items)).toBeNull();
        for (const item of day.items!.items) {
          expect(day.content.slice(item.start, item.end)).toMatch(/^- \d\d:\d\d Incoming call ← /);
          expect(day.content[item.end] ?? "\n").toBe("\n");
        }
      }
    });

    it("declares an empty list for a day with no calls", () => {
      const day = build([]);

      expect(day.content).toBe("# Calls — 2026-03-04\n\n**Total:** 0 calls, 0s\n");
      expect(day.items).toEqual({ version: 1, items: [] });
      expect(documentItemsProblem(day.content, day.items)).toBeNull();
    });

    it("declares a very long day in full, and nothing past the limit one document allows", () => {
      const many = (count: number) =>
        Array.from({ length: count }, (_, index) => call({ id: index + 1 }));
      const full = build(many(DOCUMENT_ITEM_LIMITS.items));
      expect(full.items!.items).toHaveLength(DOCUMENT_ITEM_LIMITS.items);
      expect(documentItemsProblem(full.content, full.items)).toBeNull();

      const over = build(many(DOCUMENT_ITEM_LIMITS.items + 1));
      expect(over.items).toBeUndefined();
      expect(over.content.split("\n")).toHaveLength(DOCUMENT_ITEM_LIMITS.items + 5);
    });

    it("renders every day again for a cursor written before documents declared items", () => {
      expect(CALLS_RENDER_VERSION).toBe(2);
      addCall(fx.calls(), {
        number: PEER,
        direction: "in",
        outcome: "answered",
        startedAt: at("2026-03-04T09:15"),
      });
      const first = cycle(null);

      const again = cycle({ ...first.cursor!, render: 1 });

      expect(again.last.documents?.map((d) => d.externalId)).toEqual(["call-log:2026-03-04"]);
      expect(again.last.documents![0]!.items!.items).toHaveLength(1);
    });
  });
});
