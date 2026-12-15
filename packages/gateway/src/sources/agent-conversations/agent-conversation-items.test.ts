// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localDayKey } from "@omnesis/core";
import {
  continuationExternalId,
  documentContinuationProblem,
  documentItemsProblem,
  itemFingerprint,
  type DocumentInput,
  type DocumentItem,
} from "@omnesis/types";
import { readDocumentItems } from "../../data/document-items.js";
import { upsertDocuments } from "../../db.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { insertAgentMessage } from "./storage.js";
import { bootAgentConversations, type PushMessageInput } from "./wiring.js";
import type Database from "better-sqlite3";

/** A local instant in July 2026, so its ledger day reads the same in any timezone. */
function at(day: number, hour: number, minute = 0): string {
  return new Date(2026, 6, day, hour, minute).toISOString();
}

function itemsOf(document: DocumentInput): DocumentItem[] {
  expect(documentItemsProblem(document.content, document.items)).toBeNull();
  return document.items!.items;
}

function wordsOf(document: DocumentInput, item: DocumentItem): string | undefined {
  return item.textStart === undefined
    ? undefined
    : document.content.slice(item.textStart, item.textEnd);
}

describe("items of pushed agent conversations", () => {
  let db: Database.Database;
  let ingested: DocumentInput[];

  beforeEach(() => {
    db = createFreshTestDatabase(join(tmpdir(), `omnesis-test-${randomUUID()}.db`));
    ingested = [];
  });
  afterEach(() => {
    const path = db.name;
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
  });

  function boot() {
    return bootAgentConversations({
      writeGate: {
        appendAgentMessage: async (m: Parameters<typeof insertAgentMessage>[1]) =>
          insertAgentMessage(db, m),
        setSourceMeta: async () => {},
      } as never,
      readDb: db,
      // The production write path, so what is asserted is what is stored.
      ingest: async (documents) => {
        ingested.push(...documents);
        upsertDocuments(db, documents);
      },
      deleteByIds: async () => {
        throw new Error("unexpected deletion");
      },
      debounceMs: 0,
    });
  }

  /** Push, project, and return the latest projection of each touched document. */
  async function project(messages: PushMessageInput[]): Promise<Map<string, DocumentInput>> {
    const runtime = boot();
    await runtime.ingest(messages);
    await runtime.flushAll();
    runtime.dispose();
    return new Map(ingested.map((document) => [document.externalId, document]));
  }

  const turn = (over: Partial<PushMessageInput>): PushMessageInput => ({
    harness: "hermes",
    channel: "telegram",
    chatId: "allotment",
    chatName: "Allotment rota",
    chatType: "group",
    role: "user",
    text: "hello",
    occurredAt: at(20, 9),
    ...over,
  });

  const day20 = `telegram:allotment:${localDayKey(Date.parse(at(20, 9)))}`;
  const day21 = `telegram:allotment:${localDayKey(Date.parse(at(21, 9)))}`;

  const batch: PushMessageInput[] = [
    turn({
      id: "tg-0001",
      author: { kind: "owner" },
      text: "Who waters the allotment 🥕 this weekend?",
      occurredAt: at(20, 9, 0),
    }),
    turn({
      id: "tg-0002",
      role: "assistant",
      text: "The rota has `David Lin` on Saturday — 土曜日.",
      occurredAt: at(20, 9, 1),
    }),
    turn({
      id: "tg-0003",
      author: { kind: "participant", id: "tg-david", name: "David Lin" },
      text: "أستطيع يوم الأحد 𝒳",
      occurredAt: at(20, 9, 2),
    }),
    turn({ id: "tg-0004", text: "nobody said who wrote this", occurredAt: at(20, 9, 3) }),
    turn({
      id: "tg-0005",
      author: { kind: "owner" },
      text: "Did the swap go through?",
      occurredAt: at(21, 9, 0),
    }),
  ];

  it("declares each pushed turn as an item under its ledger id", async () => {
    const documents = await project(batch);
    const first = documents.get(day20)!;
    const items = itemsOf(first);
    expect(items.map((item) => item.id)).toEqual(["tg-0001", "tg-0002", "tg-0003", "tg-0004"]);
    expect(items.map((item) => item.at)).toEqual(batch.slice(0, 4).map((m) => m.occurredAt));
    expect(items.map((item) => wordsOf(first, item))).toEqual(batch.slice(0, 4).map((m) => m.text));
    expect(items.map((item) => item.fingerprint)).toEqual(
      batch.slice(0, 4).map((m) => itemFingerprint(m.text)),
    );
    expect(items.map((item) => [item.author, item.flags])).toEqual([
      [{ name: "You", isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "Hermes" }, ["automated"]],
      [{ name: "David Lin" }, undefined],
      [undefined, undefined],
    ]);
    // The harness reports no link between turns.
    expect(items.every((item) => item.parent === undefined)).toBe(true);
    expect(itemsOf(documents.get(day21)!).map((item) => item.id)).toEqual(["tg-0005"]);
  });

  it("uses the id the gateway derived for a turn pushed without one, and derives it again on a retry", async () => {
    const withoutId = turn({ text: "pushed without an id", occurredAt: at(20, 10) });
    const [first] = itemsOf((await project([withoutId])).get(day20)!);
    expect(first!.id).toMatch(/^hermes:telegram:allotment:[0-9a-f]{32}$/);
    const ledger = db.prepare<[], { id: string }>("SELECT id FROM agent_messages").all();
    expect(ledger).toEqual([{ id: first!.id }]);
    const again = itemsOf((await project([withoutId, ...batch.slice(0, 1)])).get(day20)!);
    expect(again.map((item) => item.id)).toEqual(["tg-0001", first!.id]);
  });

  it("keeps ids, instants and fingerprints when a turn arrives earlier in the day", async () => {
    const before = itemsOf((await project(batch.slice(1, 4))).get(day20)!);
    const afterDocument = (await project([batch[0]!])).get(day20)!;
    const after = itemsOf(afterDocument).slice(1);
    expect(after.map(({ id, at: instant, fingerprint }) => [id, instant, fingerprint])).toEqual(
      before.map(({ id, at: instant, fingerprint }) => [id, instant, fingerprint]),
    );
    for (const [index, item] of after.entries()) {
      expect(item.start).toBeGreaterThan(before[index]!.start);
    }
    expect(wordsOf(afterDocument, after[0]!)).toBe(batch[1]!.text);
  });

  it("projects a day longer than one document as parts, and stores each with its items", async () => {
    const long = Array.from({ length: 9 }, (_, index) =>
      turn({
        id: `tg-long-${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        text: `${index} ${"日本 𝒳 ".repeat(100_000)}${index}`,
        occurredAt: at(20, 11, index),
      }),
    );
    const documents = [...(await project(long)).values()];
    expect(documents.length).toBeGreaterThan(1);
    expect(documents.map((document) => document.externalId)).toEqual(
      documents.map((_, index) => continuationExternalId(day20, index + 1)),
    );
    for (const [index, document] of documents.entries()) {
      expect(document.continuation).toEqual({
        of: day20,
        part: index + 1,
        parts: documents.length,
      });
      expect(documentContinuationProblem(document.externalId, document.continuation)).toBeNull();
    }
    expect(
      documents.flatMap((document) => itemsOf(document).map((item) => wordsOf(document, item))),
    ).toEqual(long.map((message) => message.text));
    const stored = db
      .prepare<[], { external_id: string; part: number; parts: number }>(
        `SELECT d.external_id, c.part, c.parts FROM documents d
           JOIN document_continuations c ON c.document_id = d.id ORDER BY c.part`,
      )
      .all();
    expect(stored).toEqual(
      documents.map((document, index) => ({
        external_id: document.externalId,
        part: index + 1,
        parts: documents.length,
      })),
    );
    const items = db
      .prepare<[], { item_id: string }>("SELECT item_id FROM document_items ORDER BY item_id")
      .all();
    expect(items.map((row) => row.item_id)).toEqual(long.map((message) => message.id));
  });

  it("stores the items with the document, readable against the stored body", async () => {
    const documents = await project(batch);
    for (const document of documents.values()) {
      const row = db
        .prepare<[string], { id: string; content: string; content_hash: string }>(
          "SELECT id, content, content_hash FROM documents WHERE external_id = ?",
        )
        .get(document.externalId)!;
      const stored = readDocumentItems(db, row.id, row.content_hash)!;
      const declared = itemsOf(document);
      expect(stored.map((item) => item.id)).toEqual(declared.map((item) => item.id));
      expect(
        stored.map((item) =>
          item.textStart === null ? undefined : row.content.slice(item.textStart, item.textEnd!),
        ),
      ).toEqual(declared.map((item) => wordsOf(document, item)));
      expect(stored.map((item) => item.flags)).toEqual(declared.map((item) => item.flags ?? []));
    }
  });
});
