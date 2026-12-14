// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { describe, it, expect } from "vitest";
import { SourceId, ProviderId, documentItemsProblem } from "@omnesis/types";
import { SlackSource } from "./source.js";
import { CREDENTIAL, FakeSlack, MemoryAnalytics } from "./fake-slack.js";
import { DAY, slackTs } from "./types.js";
import type { SlackCursor } from "./state.js";
import type { StructuredSyncResult } from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";
import type { Message } from "./types.js";

const NOW = Date.parse("2026-05-20T12:00:00Z");
const midnight = (ms: number): number => Math.floor(ms / DAY) * DAY;
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * A source, its fake workspace and tables, and the documents a gateway would
 * hold after every page so far: a tombstone removes one, a write replaces one.
 */
function harness() {
  const server = new FakeSlack();
  const db = new MemoryAnalytics();
  let now = NOW;
  const options = {
    accountId: "TEXAMPLE-USELF00",
    sourceId: SourceId("slack:TEXAMPLE-USELF00"),
    providerId: ProviderId("slack:TEXAMPLE-USELF00"),
    session: false,
    historyDays: 180,
    host: { now: () => new Date(now), analytics: db },
    acquire: () => Promise.resolve(CREDENTIAL),
    clientOptions: { fetchImpl: server.fetch, paceMs: 0 },
  };
  const h = {
    server,
    db,
    options,
    source: new SlackSource(options),
    held: new Map<string, DocumentInput>(),
    advance: (ms: number) => {
      now += ms;
    },
    restart: () => {
      h.source = new SlackSource(options);
    },
  };
  return h;
}
type Harness = ReturnType<typeof harness>;

async function cycle(h: Harness, prior: SlackCursor | null) {
  let cursor = prior;
  const pages: StructuredSyncResult<SlackCursor>[] = [];
  for (let i = 0; i < 500; i++) {
    const r = await h.source.syncStructured(cursor);
    h.db.commit(r.analytics);
    for (const id of r.deletedExternalIds ?? []) h.held.delete(id);
    for (const doc of r.documents ?? []) h.held.set(doc.externalId, doc);
    cursor = r.cursor;
    pages.push(r);
    if (!r.hasMore)
      return {
        cursor: cursor,
        docs: pages.flatMap((p) => p.documents ?? []),
        deleted: pages.flatMap((p) => p.deletedExternalIds ?? []),
      };
  }
  throw new Error("cycle did not terminate");
}

/** What the held documents must say about the workspace's messages, whatever happened before. */
function expectHeldMatches(h: Harness, messages: Message[] = h.server.messages): void {
  const seen: string[] = [];
  for (const doc of h.held.values()) {
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    for (const item of doc.items!.items) {
      seen.push(item.id);
      // An item sits in the document of the day it was written on.
      expect(doc.externalId.split("#")[0]).toBe(`CEXAMPLE:${dayOf(Date.parse(item.at))}`);
      if (item.parent) {
        const parentDoc = item.parent.externalId ?? doc.externalId;
        const holders = [...h.held.values()].filter(
          (d) =>
            d.externalId.split("#")[0] === parentDoc.split("#")[0] &&
            d.items!.items.some((i) => i.id === item.parent!.id),
        );
        // The parent is an item of exactly one held document of the day it names.
        expect(holders, `${item.id} -> ${item.parent.id}`).toHaveLength(1);
      }
    }
  }
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen.sort()).toEqual(messages.map((m) => `CEXAMPLE:${m.ts}`).sort());
  // One row per message, kept under its thread root's day.
  const rows = h.db.tables.get("slack_messages") ?? [];
  expect(rows.map((r) => r.ts).sort()).toEqual(messages.map((m) => m.ts).sort());
  for (const row of rows) expect(row.day).toBe(dayOf(Number(row.thread_ts) * 1000));
}

const msg = (ms: number, text: string, user = "UOTHER0"): Message => ({
  ts: slackTs(ms),
  user,
  text,
});
/** Set a root's reply bookkeeping the way Slack reports it. */
function threaded(messages: Message[]): Message[] {
  return messages.map((m) => {
    if (m.thread_ts) return m;
    const replies = messages.filter((r) => r.thread_ts === m.ts);
    const { reply_count: _count, latest_reply: _latest, ...bare } = m;
    return replies.length
      ? { ...bare, reply_count: replies.length, latest_reply: replies.at(-1)!.ts }
      : bare;
  });
}

describe("Slack threads across days", () => {
  it("files a week-long thread one message per day, and follows an edit, a deleted reply and a deleted root", async () => {
    const h = harness();
    const root = msg(NOW - 8 * DAY, "Root question", "USELF00");
    const replies = Array.from({ length: 8 }, (_, n) => ({
      ...msg(NOW - (7 - n) * DAY - 60_000, `Reply ${n}`),
      thread_ts: root.ts,
    }));
    h.server.messages = threaded([root, ...replies, msg(NOW - 3 * DAY, "Another root")]);
    const first = await cycle(h, null);
    expectHeldMatches(h);
    expect(first.docs).toHaveLength(9);
    for (const reply of replies) {
      const doc = h.held.get(`CEXAMPLE:${dayOf(Number(reply.ts) * 1000)}`)!;
      expect(doc.items!.items.find((i) => i.id === `CEXAMPLE:${reply.ts}`)).toMatchObject({
        parent: { id: `CEXAMPLE:${root.ts}`, externalId: `CEXAMPLE:${dayOf(NOW - 8 * DAY)}` },
        flags: ["repliesToSelf"],
      });
    }
    expect((await cycle(h, first.cursor)).docs).toEqual([]);

    // A reply in the middle of the thread is edited: only the root tells Slack nothing changed,
    // so the daily deep pass finds it and re-emits the day the reply was written on.
    const edited = { ...replies[3], text: "Reply 3, reworded", edited: { ts: slackTs(NOW) } };
    h.server.messages = threaded(h.server.messages.map((m) => (m.ts === edited.ts ? edited : m)));
    h.advance(DAY + 1000);
    const afterEdit = await cycle(h, first.cursor);
    expectHeldMatches(h);
    expect(afterEdit.docs.map((d) => d.externalId)).toContain(
      `CEXAMPLE:${dayOf(Number(edited.ts) * 1000)}`,
    );
    expect(h.held.get(`CEXAMPLE:${dayOf(Number(edited.ts) * 1000)}`)!.content).toContain(
      "Reply 3, reworded _(edited)_",
    );

    // A reply is deleted in an ordinary cycle: its day, which held nothing else, goes.
    const dropped = replies[6];
    h.server.messages = threaded(h.server.messages.filter((m) => m.ts !== dropped.ts));
    h.advance(60_000);
    const afterDelete = await cycle(h, afterEdit.cursor);
    expect(afterDelete.deleted).toEqual([`CEXAMPLE:${dayOf(Number(dropped.ts) * 1000)}`]);
    expectHeldMatches(h);

    // The root goes with its thread. Its day is older than a week, which an ordinary
    // cycle reads from stored rows, so the daily deep pass is the one that sees it gone:
    // every day the thread reached lets go of its replies.
    h.server.messages = h.server.messages.filter((m) => (m.thread_ts ?? m.ts) !== root.ts);
    h.advance(DAY + 1000);
    await cycle(h, afterDelete.cursor);
    expectHeldMatches(h);
    expect([...h.held.keys()]).toEqual([`CEXAMPLE:${dayOf(NOW - 3 * DAY)}`]);
  });

  it("finds the first reply to a root older than a week at the next daily deep pass, never twice", async () => {
    const h = harness();
    const root = msg(NOW - 10 * DAY, "Quiet root");
    h.server.messages = [root];
    const first = await cycle(h, null);
    const reply = { ...msg(NOW + 60_000, "First reply, ten days on"), thread_ts: root.ts };
    h.server.messages = threaded([root, reply]);
    h.advance(120_000);
    // Between deep passes a day older than a week is read from its stored rows.
    const ordinary = await cycle(h, first.cursor);
    expect(ordinary.deleted).toEqual([]);
    h.advance(DAY);
    await cycle(h, ordinary.cursor);
    expectHeldMatches(h);
    expect(h.held.get("CEXAMPLE:2026-05-20")!.items!.items).toEqual([
      expect.objectContaining({
        id: `CEXAMPLE:${reply.ts}`,
        at: new Date(NOW + 60_000).toISOString(),
        parent: { id: `CEXAMPLE:${root.ts}`, externalId: "CEXAMPLE:2026-05-10" },
      }),
    ]);
  });

  it("renders replies kept under a root older than any window, from rows an earlier build stored", async () => {
    const h = harness();
    const root = { ...msg(NOW - 40 * DAY, "Old root", "USELF00"), reply_count: 1 };
    const reply = { ...msg(NOW - 2 * DAY, "Recent reply"), thread_ts: root.ts };
    const row = (m: Message) => ({
      source_account_id: "TEXAMPLE-USELF00",
      conversation_id: "CEXAMPLE",
      day: dayOf(NOW - 40 * DAY),
      ts: m.ts,
      thread_ts: root.ts,
      user_id: m.user ?? null,
      text: m.text,
      raw: JSON.stringify(m),
      posted_at: new Date(Number(m.ts) * 1000).toISOString(),
      source_url: "https://example-workshop.slack.com/archives/CEXAMPLE/p1",
      self_id: "USELF00",
    });
    // What a build that rendered a thread under its root's day left behind:
    // both rows under the root's day, a signature of another shape, no part count.
    h.db.tables.set("slack_messages", [row(root), row(reply)]);
    h.db.tables.set("slack_days", [
      {
        source_account_id: "TEXAMPLE-USELF00",
        conversation_id: "CEXAMPLE",
        day: dayOf(NOW - 40 * DAY),
        hash: "an-earlier-signature",
      },
    ]);
    h.server.messages = [root, reply];
    const settled: SlackCursor = {
      v: 1,
      startedAt: NOW - 60 * DAY,
      // The daily deep pass is due: it is the one that reaches every day of the last thirty.
      lastDeepAt: NOW - 2 * DAY,
      channels: {
        CEXAMPLE: {
          newest: root.ts,
          through: new Date(NOW - 3_600_000).toISOString(),
          complete: true,
        },
      },
    };
    const result = await cycle(h, settled);
    // The root's day is outside every window and is not written again; the reply's day is.
    expect(result.docs.map((d) => d.externalId)).toEqual(["CEXAMPLE:2026-05-18"]);
    expect(result.deleted).toEqual([]);
    expect(result.docs[0].items!.items).toEqual([
      expect.objectContaining({
        id: `CEXAMPLE:${reply.ts}`,
        parent: { id: `CEXAMPLE:${root.ts}`, externalId: `CEXAMPLE:${dayOf(NOW - 40 * DAY)}` },
        flags: ["repliesToSelf"],
      }),
    ]);
    expect(h.db.tables.get("slack_messages")).toHaveLength(2);
    expect((await cycle(h, result.cursor)).docs).toEqual([]);
  });
});

describe("Slack part bookkeeping", () => {
  const many = (count: number): Message[] =>
    Array.from({ length: count }, (_, n) =>
      msg(midnight(NOW - DAY) + n * 1000, `Long ${n} ${"x".repeat(1000)}`),
    );
  const parts = (h: Harness): string[] => [...h.held.keys()].sort();

  it("removes every part of a vanished day after a restart and a cursor reset", async () => {
    const h = harness();
    h.server.messages = many(450);
    await cycle(h, null);
    expect(parts(h)).toEqual([
      "CEXAMPLE:2026-05-19",
      "CEXAMPLE:2026-05-19#part-2",
      "CEXAMPLE:2026-05-19#part-3",
    ]);
    // A new process with no cursor: the part count is read from the day's row.
    h.restart();
    h.server.messages = [];
    const emptied = await cycle(h, null);
    expect(emptied.deleted.sort()).toEqual([
      "CEXAMPLE:2026-05-19",
      "CEXAMPLE:2026-05-19#part-2",
      "CEXAMPLE:2026-05-19#part-3",
    ]);
    expect(parts(h)).toEqual([]);
  });

  it("tombstones the parts a shorter day lost when the cursor was reset between the two reads", async () => {
    const h = harness();
    h.server.messages = many(450);
    await cycle(h, null);
    h.restart();
    h.server.messages = many(250);
    const shorter = await cycle(h, null);
    expect(shorter.deleted).toEqual(["CEXAMPLE:2026-05-19#part-3"]);
    expect(shorter.docs.map((d) => d.continuation)).toEqual([
      { of: "CEXAMPLE:2026-05-19", part: 1, parts: 2 },
      { of: "CEXAMPLE:2026-05-19", part: 2, parts: 2 },
    ]);
    expectHeldMatches(h);
  });

  it("writes a day again in full when its row was lost, leaving stale parts to the declared count", async () => {
    const h = harness();
    h.server.messages = many(450);
    await cycle(h, null);
    // The tables were emptied (a resync from scratch) while the day got shorter.
    h.db.tables.clear();
    h.restart();
    h.server.messages = many(250);
    const again = await cycle(h, null);
    // Nothing records the third part, so no tombstone names it: each document
    // written says there are two parts, which is what removes it downstream.
    expect(again.deleted).toEqual([]);
    expect(again.docs.map((d) => [d.externalId, d.continuation?.parts])).toEqual([
      ["CEXAMPLE:2026-05-19", 2],
      ["CEXAMPLE:2026-05-19#part-2", 2],
    ]);
  });

  it("moves a reply's parent to the part its root landed in when the day is split differently", async () => {
    const h = harness();
    const base = many(300);
    const reply = {
      ...msg(midnight(NOW - DAY) + 400_000, "Answer at the end"),
      thread_ts: base[0].ts,
    };
    h.server.messages = threaded([...base, reply]);
    const first = await cycle(h, null);
    expectHeldMatches(h);
    // A thread's messages stay together, so the reply follows its root into part 1.
    expect(first.docs[0].items!.items[1]).toMatchObject({
      id: `CEXAMPLE:${reply.ts}`,
      parent: { id: `CEXAMPLE:${base[0].ts}` },
    });
    expect(first.docs[0].items!.items[1].parent).not.toHaveProperty("externalId");
    // The root grows past a whole document: it takes a part to itself and its reply the next.
    h.server.messages = threaded(
      h.server.messages.map((m) => (m.ts === base[0].ts ? { ...m, text: "y".repeat(210_000) } : m)),
    );
    const second = await cycle(h, first.cursor);
    expectHeldMatches(h);
    const holder = second.docs.find((d) =>
      d.items!.items.some((i) => i.id === `CEXAMPLE:${reply.ts}`),
    )!;
    expect(holder.externalId).toBe("CEXAMPLE:2026-05-19#part-2");
    expect(holder.items!.items[0].parent).toEqual({
      id: `CEXAMPLE:${base[0].ts}`,
      externalId: "CEXAMPLE:2026-05-19",
    });
  });
});
