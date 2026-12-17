// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The chat sources' own item declarations, end to end.
 *
 * The default universe is synced by the real sources through the real sync
 * engine. Nothing here renders a document: what is read is what each source's
 * normalizer declared about its fixture chats, as `GET /documents/:id` serves
 * it once the gateway has stored it, resolved its authors to people and its
 * replies to the documents that hold what they answer.
 *
 * The universe synced is a copy of the default one made when the suite starts,
 * with one chat source's messages moved, by whole days, to end within the last
 * day. A first sync then delivers messages recent enough to be announced were
 * they new, which is what makes its silence about them worth asserting.
 */

import "./synth-env.js";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { itemEvents, ledgerCaughtUp, until } from "./watch-items-helpers.js";

interface ItemView {
  id: string;
  at: string;
  start: number;
  end: number;
  textStart?: number;
  textEnd?: number;
  flags: string[];
  author: {
    name?: string;
    /** Absent while the author's handle resolves to nobody. */
    personId?: string;
    personName?: string;
    isSelf?: boolean;
    kind?: string;
  } | null;
  parent?: {
    id: string;
    documentId?: string | null;
    title?: string | null;
    at?: string | null;
    authorName?: string | null;
  } | null;
}

interface DocumentView {
  id: string;
  title: string;
  content: string;
  itemNoun?: string;
  items?: ItemView[];
  continuation?: { part: number; parts: number; documents: { id: string; part: number }[] };
}

interface StoredReply {
  document_id: string;
  item_id: string;
  parent_item_id: string;
  parent_external_id: string;
  source_id: string;
}

const CHAT_SOURCE_TYPES = ["whatsapp-messages", "apple-imessage", "slack", "beeper"] as const;

const DAY_SECONDS = 86_400;
const WEEK_MS = 7 * DAY_SECONDS * 1000;
/** The chat source whose fixture messages are moved to the days before the run. */
const RECENT_SOURCE_TYPE = "slack";

/**
 * A copy of the default universe whose Slack messages keep their times of day
 * and their distances from each other, and end within the day before `nowMs`.
 */
function universeWithRecentMessages(nowMs: number): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-watch-items-twins-"));
  cpSync(join(import.meta.dirname, "../../../..", "evals", "universes", "default"), dir, {
    recursive: true,
  });
  const fixture = join(dir, "sources", RECENT_SOURCE_TYPE, "messages.json");
  const text = readFileSync(fixture, "utf8");
  const stamp = /"(ts|thread_ts)": "(\d+)\.(\d+)"/g;
  const newest = Math.max(...[...text.matchAll(stamp)].map((match) => Number(match[2])));
  const days = Math.floor((nowMs / 1000 - 600 - newest) / DAY_SECONDS);
  writeFileSync(
    fixture,
    text.replace(
      stamp,
      (_whole, field: string, seconds: string, fraction: string) =>
        `"${field}": "${Number(seconds) + days * DAY_SECONDS}.${fraction}"`,
    ),
  );
  return dir;
}

describe("the chat sources' items as the gateway serves them", () => {
  let harness: SyntheticE2EHarness;
  let universe: string;
  let startedAtMs: number;

  function query<T>(sql: string, ...params: string[]): T[] {
    const db = new Database(harness.getDbPath(), { readonly: true, timeout: 10_000 });
    try {
      return db.prepare<string[], T>(sql).all(...params);
    } finally {
      db.close();
    }
  }

  const read = (id: string): Promise<DocumentView> =>
    harness.gatewayJson<DocumentView>(`/documents/${id}`);

  beforeAll(async () => {
    startedAtMs = Date.now();
    universe = universeWithRecentMessages(startedAtMs);
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { watches: true },
      universe,
    });
    await harness.start();
    await harness.syncAllSources(300_000);
  }, 900_000);

  afterAll(async () => {
    await harness?.destroy();
    if (universe) rmSync(universe, { recursive: true, force: true });
  }, 60_000);

  test.each(CHAT_SOURCE_TYPES)(
    "%s: messages reach the document read with their authors and the messages they answer",
    async (sourceType) => {
      const documents = query<{ id: string; source_id: string; item_count: number }>(
        `SELECT d.id AS id, d.source_id AS source_id, l.item_count AS item_count
           FROM documents d JOIN document_item_layouts l ON l.document_id = d.id
          WHERE d.source_id = ? OR d.source_id LIKE ?
          ORDER BY l.item_count DESC`,
        sourceType,
        `${sourceType}:%`,
      );
      expect(documents.length, `${sourceType} stored no document with items`).toBeGreaterThan(0);

      // The source's largest day: every message is a range of the served body.
      const largest = documents[0] as { id: string; item_count: number };
      const view = await read(largest.id);
      expect(view.itemNoun).toBe("message");
      expect(view.items).toHaveLength(largest.item_count);
      let previousEnd = 0;
      for (const item of view.items ?? []) {
        expect(item.id.length).toBeGreaterThan(0);
        expect(Number.isNaN(Date.parse(item.at)), item.id).toBe(false);
        expect(item.start, item.id).toBeGreaterThanOrEqual(previousEnd);
        expect(item.end, item.id).toBeGreaterThan(item.start);
        expect(item.end, item.id).toBeLessThanOrEqual(view.content.length);
        if (item.textStart !== undefined && item.textEnd !== undefined) {
          expect(item.textStart, item.id).toBeGreaterThanOrEqual(item.start);
          expect(item.textEnd, item.id).toBeLessThanOrEqual(item.end);
          expect(view.content.slice(item.textStart, item.textEnd).trim().length).toBeGreaterThan(0);
        }
        expect(Array.isArray(item.flags), item.id).toBe(true);
        previousEnd = item.end;
      }

      // Somebody else's message names the stored person who wrote it.
      // People are resolved in the background after a sync, and an author
      // whose handle no stored person carries yet is served without a person.
      const byResolvedOther = (item: ItemView): boolean =>
        item.author !== null && !item.author.isSelf && item.author.personId !== undefined;
      const all = await until(
        `${sourceType}'s authors to resolve to people`,
        async () =>
          (await Promise.all(documents.slice(0, 12).map((document) => read(document.id)))).flatMap(
            (document) => document.items ?? [],
          ),
        (items) => items.some(byResolvedOther),
        180_000,
      );
      const theirs = all.find(byResolvedOther);
      expect(theirs, `${sourceType}: no message by a resolved person`).toBeDefined();
      expect(theirs?.author?.personName ?? "").not.toBe("");
      const person = await harness.gatewayJson<{ id?: string; person?: { id: string } }>(
        `/people/${theirs?.author?.personId}`,
      );
      expect(person.person?.id ?? person.id).toBe(theirs?.author?.personId);

      // The owner's own message is marked as theirs, by flag and by author.
      const mine = all.find((item) => item.author?.isSelf === true);
      expect(mine, `${sourceType}: no message by the owner`).toBeDefined();
      expect(mine?.flags).toContain("fromSelf");
    },
    300_000,
  );

  test.each(CHAT_SOURCE_TYPES)(
    "%s: a reply to a message in another document names that document",
    async (sourceType) => {
      const replies = query<StoredReply>(
        `SELECT i.document_id AS document_id, i.item_id AS item_id,
                i.parent_item_id AS parent_item_id, i.parent_external_id AS parent_external_id,
                d.source_id AS source_id
           FROM document_items i JOIN documents d ON d.id = i.document_id
          WHERE i.parent_external_id IS NOT NULL AND (d.source_id = ? OR d.source_id LIKE ?)`,
        sourceType,
        `${sourceType}:%`,
      );
      expect(replies.length, `${sourceType}: no fixture reply crosses documents`).toBeGreaterThan(
        0,
      );

      let resolved = 0;
      for (const reply of replies.slice(0, 5)) {
        const [holder] = query<{ id: string; title: string }>(
          "SELECT id, title FROM documents WHERE source_id = ? AND external_id = ?",
          reply.source_id,
          reply.parent_external_id,
        );
        const item = (await read(reply.document_id)).items?.find(
          (each) => each.id === reply.item_id,
        );
        expect(item?.parent?.id, reply.item_id).toBe(reply.parent_item_id);
        // A reply to a message the gateway does not hold says only that it is one.
        if (!holder) continue;
        const parentDocument = await read(holder.id);
        // The answered message may be in a later part of a split day.
        const holders = parentDocument.continuation?.documents.map((each) => each.id) ?? [
          holder.id,
        ];
        expect(holders, reply.item_id).toContain(item?.parent?.documentId);
        const answered = (await read(item?.parent?.documentId as string)).items?.find(
          (each) => each.id === reply.parent_item_id,
        );
        expect(
          answered,
          `${reply.item_id}: the named document does not hold the parent`,
        ).toBeDefined();
        expect(item?.parent?.at).toBe(answered?.at);
        resolved += 1;
      }
      expect(resolved, `${sourceType}: no cross-document reply could be resolved`).toBeGreaterThan(
        0,
      );
    },
    300_000,
  );

  test("a day stored in parts is served with the parts it belongs to", async () => {
    const parts = query<{ document_id: string; part: number; parts: number }>(
      "SELECT document_id, part, parts FROM document_continuations ORDER BY base_external_id, part",
    );
    // No fixture day is long enough to split unless the universe says so.
    for (const row of parts) {
      const view = await read(row.document_id);
      expect(view.continuation).toMatchObject({ part: row.part, parts: row.parts });
      expect(view.continuation?.documents).toHaveLength(row.parts);
    }
    const [whole] = query<{ id: string }>(
      `SELECT d.id AS id FROM documents d JOIN document_item_layouts l ON l.document_id = d.id
        WHERE d.id NOT IN (SELECT document_id FROM document_continuations) LIMIT 1`,
    );
    expect(await read((whole as { id: string }).id)).not.toHaveProperty("continuation");
  }, 120_000);

  test("a first sync by the real sources announces none of their messages, however recent", async () => {
    // Messages a watch would be told about, were they new: the source stored
    // them dated within the week before the sync.
    const recent = query<{ at_ms: number }>(
      `SELECT i.at_ms AS at_ms FROM document_items i JOIN documents d ON d.id = i.document_id
        WHERE d.source_id = ? OR d.source_id LIKE ?`,
      RECENT_SOURCE_TYPE,
      `${RECENT_SOURCE_TYPE}:%`,
    ).filter((item) => item.at_ms > startedAtMs - WEEK_MS && item.at_ms <= startedAtMs);
    expect(
      recent.length,
      "no fixture message is recent, so the sync's silence proves nothing",
    ).toBeGreaterThan(10);

    const watchDb = join(harness.getConfigDir(), "watch.db");
    // The journal has read a source once the declaration its ledger holds for
    // each document is the one stored.
    const sources = query<{ source_id: string }>(
      `SELECT DISTINCT d.source_id AS source_id
         FROM documents d JOIN document_item_layouts l ON l.document_id = d.id`,
    ).map((row) => row.source_id);
    expect(sources.length).toBeGreaterThan(0);
    await until(
      "the journal to have read every document that declares items",
      () => sources.filter((source) => !ledgerCaughtUp(harness.getDbPath(), watchDb, source)),
      (behind) => behind.length === 0,
      180_000,
    );
    const announced = itemEvents(watchDb).filter((event) => event.item.change !== "removed");
    expect(
      announced.map((event) => `${event.sourceId} ${event.item.id}`),
      "a fixture message was announced as new by a first sync",
    ).toEqual([]);
  }, 240_000);
});
