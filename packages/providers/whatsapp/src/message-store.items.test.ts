// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the durable store keeps for a message's item — the quoted id, the
 * mentions, the edited mark — and how it finds a quoted message's day.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import {
  DOCUMENT_ITEM_LIMITS,
  documentContinuationProblem,
  documentItemsProblem,
} from "@omnesis/types";
import { MessageStore } from "./message-store.js";
import { WhatsAppMessagesSource } from "./messages.js";
import type { StoredMessage } from "./types.js";

/** JIDs are assembled from their parts so no literal reads as an address. */
const pn = (user: string): string => `${user}@s.whatsapp.net`;
const group = (id: string): string => `${id}@g.us`;
const lid = (id: string): string => `${id}@lid`;

const CHAT = pn("12025550123");
const OTHER_CHAT = group("120000000000000001");

function msg(over: Partial<StoredMessage> & { id: string; timestamp: number }): StoredMessage {
  return {
    chatJid: CHAT,
    senderJid: CHAT,
    senderName: "Maya",
    fromMe: false,
    type: "text",
    text: "hello",
    ...over,
  };
}

/** Unix seconds for a fixed UTC instant on a given day. */
function ts(date: string, hour = 12): number {
  return Math.floor(Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00.000Z`) / 1000);
}

/** Drain a page and acknowledge it, returning the day keys it carried. */
function drainKeys(store: MessageStore): string[] {
  const page = store.drain();
  store.drain({ committedSeq: page.emitSeq, limit: 0 });
  return [...page.dirtyKeys].sort();
}

describe("MessageStore: item facts", () => {
  let dir: string;
  let store: MessageStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-wa-items-"));
    store = new MessageStore(dir);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function dayOf(date: string, chat = CHAT): StoredMessage[] {
    return store.drain().messagesByKey.get(`${chat}:${date}`) ?? [];
  }

  it("round-trips the quoted id, the mentions and the edited mark, across a reopen", () => {
    store.addMessages([
      msg({
        id: "r1",
        timestamp: ts("2026-01-02"),
        quotedId: "p1",
        quotedSender: pn("12025550101"),
        quotedText: "earlier",
        mentionedJids: [pn("12025550101"), lid("300000000000001")],
        edited: true,
      }),
      msg({ id: "plain", timestamp: ts("2026-01-02", 13) }),
    ]);
    store.close();
    store = new MessageStore(dir);
    const [reply, plain] = dayOf("2026-01-02");
    expect(reply).toMatchObject({
      id: "r1",
      quotedId: "p1",
      quotedSender: pn("12025550101"),
      quotedText: "earlier",
      mentionedJids: [pn("12025550101"), lid("300000000000001")],
      edited: true,
    });
    expect(plain!.quotedId).toBeUndefined();
    expect(plain!.mentionedJids).toBeUndefined();
    expect(plain!.edited).toBeUndefined();
  });

  it("an empty mention list is stored as no list", () => {
    store.addMessages([msg({ id: "m", timestamp: ts("2026-01-02"), mentionedJids: [] })]);
    expect(dayOf("2026-01-02")[0]!.mentionedJids).toBeUndefined();
  });

  it("a mention cell that is not a list of strings reads as no mentions", () => {
    store.addMessages([
      msg({ id: "a", timestamp: ts("2026-01-02", 1) }),
      msg({ id: "b", timestamp: ts("2026-01-02", 2) }),
      msg({ id: "c", timestamp: ts("2026-01-02", 3) }),
    ]);
    store.close();
    const raw = new Database(join(dir, "store.db"));
    raw.prepare(`UPDATE messages SET mentioned_json = ? WHERE id = ?`).run("{not json", "a");
    raw.prepare(`UPDATE messages SET mentioned_json = ? WHERE id = ?`).run('{"jid":"x"}', "b");
    raw
      .prepare(`UPDATE messages SET mentioned_json = ? WHERE id = ?`)
      .run(JSON.stringify([1, pn("12025550101"), null]), "c");
    raw.close();
    store = new MessageStore(dir);
    store.markAllDirty();
    const [a, b, c] = dayOf("2026-01-02");
    expect(a!.mentionedJids).toBeUndefined();
    expect(b!.mentionedJids).toBeUndefined();
    expect(c!.mentionedJids).toEqual([pn("12025550101")]);
  });

  describe("edits", () => {
    it("an edit rewrites the text, marks the message edited and re-emits its day", () => {
      store.addMessages([msg({ id: "e", timestamp: ts("2026-01-02"), text: "at 7" })]);
      expect(drainKeys(store)).toEqual([`${CHAT}:2026-01-02`]);
      expect(drainKeys(store)).toEqual([]);

      store.updateMessage(CHAT, "e", "at 8");
      const [edited] = dayOf("2026-01-02");
      expect(edited).toMatchObject({ text: "at 8", edited: true });
    });

    it("the edited mark survives the message being delivered again", () => {
      store.addMessages([msg({ id: "e", timestamp: ts("2026-01-02"), text: "at 7" })]);
      store.updateMessage(CHAT, "e", "at 8");
      // A history re-push delivers the message without any mark of its own.
      store.addMessages([msg({ id: "e", timestamp: ts("2026-01-02"), text: "at 8" })]);
      expect(dayOf("2026-01-02")[0]).toMatchObject({ text: "at 8", edited: true });
    });

    it("an edit of a message the archive does not hold changes nothing", () => {
      store.updateMessage(CHAT, "ghost", "text");
      expect(store.totalMessages).toBe(0);
      expect(drainKeys(store)).toEqual([]);
    });

    it("a message never edited is not marked, in either chat sharing its id", () => {
      store.addMessages([
        msg({ id: "same", timestamp: ts("2026-01-02") }),
        msg({ id: "same", chatJid: OTHER_CHAT, timestamp: ts("2026-01-02") }),
      ]);
      store.updateMessage(OTHER_CHAT, "same", "changed");
      expect(dayOf("2026-01-02", CHAT)[0]!.edited).toBeUndefined();
      store.markAllDirty();
      expect(dayOf("2026-01-02", OTHER_CHAT)[0]).toMatchObject({ text: "changed", edited: true });
    });
  });

  describe("locateMessages", () => {
    beforeEach(() => {
      store.addMessages([
        msg({ id: "mine", timestamp: ts("2026-01-01", 23), fromMe: true }),
        msg({ id: "theirs", timestamp: ts("2026-01-02", 0) }),
        msg({ id: "gone", timestamp: ts("2026-01-02", 5) }),
        msg({
          id: "react",
          timestamp: ts("2026-01-02", 6),
          type: "reaction",
          reactionEmoji: "👍",
          reactionTargetId: "mine",
        }),
        msg({ id: "mine", chatJid: OTHER_CHAT, timestamp: ts("2026-02-10") }),
      ]);
      store.markDeleted(CHAT, "gone", ts("2026-01-03"));
    });

    it("gives each message's UTC day, time and whether the account wrote it", () => {
      const found = store.locateMessages(CHAT, ["mine", "theirs"]);
      expect(found.get("mine")).toEqual({
        date: "2026-01-01",
        timestamp: ts("2026-01-01", 23),
        fromMe: true,
      });
      expect(found.get("theirs")).toEqual({
        date: "2026-01-02",
        timestamp: ts("2026-01-02", 0),
        fromMe: false,
      });
    });

    it("leaves out unknown ids, deleted messages and reactions", () => {
      const found = store.locateMessages(CHAT, ["nope", "gone", "react", "theirs"]);
      expect([...found.keys()]).toEqual(["theirs"]);
    });

    it("looks in the named chat only", () => {
      expect(store.locateMessages(OTHER_CHAT, ["mine"]).get("mine")?.date).toBe("2026-02-10");
      expect(store.locateMessages(OTHER_CHAT, ["theirs"]).size).toBe(0);
      expect(store.locateMessages(pn("nobody"), ["mine"]).size).toBe(0);
    });

    it("answers an empty question with nothing, and one far past a statement's bound in full", () => {
      expect(store.locateMessages(CHAT, []).size).toBe(0);
      const many = Array.from({ length: 1203 }, (_, index) =>
        msg({ id: `bulk-${index}`, timestamp: ts("2026-03-01") + index }),
      );
      store.addMessages(many);
      const ids = [...many.map((m) => m.id), "absent-1", "absent-2"];
      const found = store.locateMessages(CHAT, ids);
      expect(found.size).toBe(1203);
      expect(found.get("bulk-1202")?.timestamp).toBe(ts("2026-03-01") + 1202);
    });
  });

  describe("replies follow their parent", () => {
    const replyDay = `${CHAT}:2026-01-05`;
    const parentDay = `${CHAT}:2026-01-02`;

    beforeEach(() => {
      store.addMessages([msg({ id: "reply", timestamp: ts("2026-01-05"), quotedId: "parent" })]);
      expect(drainKeys(store)).toEqual([replyDay]);
    });

    it("a parent arriving after its reply re-emits the reply's day too", () => {
      store.addMessages([msg({ id: "parent", timestamp: ts("2026-01-02") })]);
      expect(drainKeys(store)).toEqual([parentDay, replyDay]);
    });

    it("a parent imported from a backup re-emits the reply's day too", () => {
      const result = store.importMessages([msg({ id: "parent", timestamp: ts("2026-01-02") })]);
      expect(result).toEqual({ imported: 1, merged: 0 });
      expect(drainKeys(store)).toEqual([parentDay, replyDay]);
    });

    it("deleting the parent re-emits the reply's day, so the reply stops naming it", () => {
      store.addMessages([msg({ id: "parent", timestamp: ts("2026-01-02") })]);
      drainKeys(store);
      // The deletion event is stamped on yet another day.
      store.markDeleted(CHAT, "parent", ts("2026-01-09"));
      expect(drainKeys(store)).toEqual([parentDay, replyDay, `${CHAT}:2026-01-09`].sort());
      expect(store.locateMessages(CHAT, ["parent"]).size).toBe(0);
    });

    it("a message nobody quotes re-emits its own day only", () => {
      store.addMessages([msg({ id: "bystander", timestamp: ts("2026-01-02") })]);
      expect(drainKeys(store)).toEqual([parentDay]);
    });

    it("a deleted reply is not re-emitted for its parent, and another chat's reply never is", () => {
      store.markDeleted(CHAT, "reply", ts("2026-01-05"));
      store.addMessages([
        msg({
          id: "foreign-reply",
          chatJid: OTHER_CHAT,
          timestamp: ts("2026-01-07"),
          quotedId: "parent",
        }),
      ]);
      drainKeys(store);
      store.addMessages([msg({ id: "parent", timestamp: ts("2026-01-02") })]);
      expect(drainKeys(store)).toEqual([parentDay]);
    });
  });
});

describe("MessageStore: a store.db from before the item columns", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-wa-preitems-"));
    const legacy = new Database(join(dir, "store.db"));
    legacy.exec(
      `CREATE TABLE messages (chat_jid TEXT NOT NULL, id TEXT NOT NULL, sender_jid TEXT NOT NULL,
        sender_name TEXT NOT NULL, from_me INTEGER NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL,
        text TEXT NOT NULL, media_json TEXT, reaction_emoji TEXT, reaction_target_id TEXT,
        quoted_text TEXT, quoted_sender TEXT, deleted INTEGER NOT NULL DEFAULT 0,
        transcript TEXT, media_state TEXT, media_attempts INTEGER NOT NULL DEFAULT 0,
        media_last_attempt INTEGER, media_next_attempt INTEGER, media_last_error TEXT,
        PRIMARY KEY (chat_jid, id));
       CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
       INSERT INTO meta (key, value) VALUES ('user_version', '1');`,
    );
    legacy
      .prepare(
        `INSERT INTO messages (chat_jid, id, sender_jid, sender_name, from_me, ts, type, text,
           quoted_text, quoted_sender)
         VALUES (?, ?, ?, 'Maya', 0, ?, 'text', ?, ?, ?)`,
      )
      .run(CHAT, "old-reply", CHAT, ts("2026-01-02"), "kept words", "quoted words", CHAT);
    legacy.close();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("opens, keeps every stored message, and reads the absent facts as absent", () => {
    const store = new MessageStore(dir);
    try {
      expect(store.totalMessages).toBe(1);
      store.markAllDirty();
      const [old] = store.drain().messagesByKey.get(`${CHAT}:2026-01-02`) ?? [];
      expect(old).toMatchObject({
        id: "old-reply",
        text: "kept words",
        quotedText: "quoted words",
        quotedSender: CHAT,
      });
      expect(old!.quotedId).toBeUndefined();
      expect(old!.mentionedJids).toBeUndefined();
      expect(old!.edited).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it("stores the facts for messages that arrive afterwards, and for the old one delivered again", () => {
    const store = new MessageStore(dir);
    try {
      store.addMessages([
        msg({ id: "old-reply", timestamp: ts("2026-01-02"), text: "kept words", quotedId: "root" }),
        msg({ id: "new", timestamp: ts("2026-01-02", 13), mentionedJids: [CHAT] }),
      ]);
      store.updateMessage(CHAT, "new", "rewritten");
      const day = store.drain().messagesByKey.get(`${CHAT}:2026-01-02`) ?? [];
      expect(day.map((m) => [m.id, m.quotedId, m.mentionedJids, m.edited])).toEqual([
        ["old-reply", "root", undefined, undefined],
        ["new", undefined, [CHAT], true],
      ]);
    } finally {
      store.close();
    }
  });

  it("opening twice adds the columns once", () => {
    new MessageStore(dir).close();
    const store = new MessageStore(dir);
    store.close();
    const raw = new Database(join(dir, "store.db"), { readonly: true });
    const columns = (raw.prepare(`PRAGMA table_info(messages)`).all() as { name: string }[]).map(
      (column) => column.name,
    );
    const indexes = (raw.prepare(`PRAGMA index_list(messages)`).all() as { name: string }[]).map(
      (index) => index.name,
    );
    raw.close();
    expect(
      columns.filter((name) => ["quoted_id", "mentioned_json", "edited"].includes(name)),
    ).toEqual(["quoted_id", "mentioned_json", "edited"]);
    expect(indexes).toContain("messages_by_quoted");
  });
});

describe("MessageStore: the days a message and a split day touch", () => {
  let dir: string;
  let store: MessageStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-wa-days-"));
    store = new MessageStore(dir);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("a message stored again under another day leaves the day it was in", () => {
    store.addMessages([
      msg({ id: "stays", timestamp: ts("2026-01-02", 9) }),
      msg({ id: "moves", timestamp: ts("2026-01-02", 10) }),
    ]);
    expect(drainKeys(store)).toEqual([`${CHAT}:2026-01-02`]);

    store.addMessages([msg({ id: "moves", timestamp: ts("2026-01-05", 10) })]);
    const page = store.drain();
    expect([...page.dirtyKeys].sort()).toEqual([`${CHAT}:2026-01-02`, `${CHAT}:2026-01-05`]);
    expect(page.messagesByKey.get(`${CHAT}:2026-01-02`)?.map((m) => m.id)).toEqual(["stays"]);
    expect(page.messagesByKey.get(`${CHAT}:2026-01-05`)?.map((m) => m.id)).toEqual(["moves"]);
  });

  it("a message stored again on its own day marks no other day", () => {
    store.addMessages([msg({ id: "a", timestamp: ts("2026-01-02", 9) })]);
    drainKeys(store);
    store.addMessages([msg({ id: "a", timestamp: ts("2026-01-02", 11), text: "again" })]);
    expect(drainKeys(store)).toEqual([`${CHAT}:2026-01-02`]);
  });

  it("publishes the days holding a transcript again, once, when their rendering changes", () => {
    store.addMessages([
      msg({ id: "typed", timestamp: ts("2026-01-02") }),
      msg({ id: "spoken", timestamp: ts("2026-01-05"), type: "audio", text: "" }),
      msg({ id: "unheard", timestamp: ts("2026-01-07"), type: "audio", text: "" }),
    ]);
    store.recordMediaOutcome(CHAT, "spoken", { kind: "transcribed", text: "Lanternshift" });
    drainKeys(store);
    const reopen = (): string[] => {
      store.close();
      store = new MessageStore(dir);
      return drainKeys(store);
    };
    expect(reopen()).toEqual([]);

    store.close();
    const db = new Database(join(dir, "store.db"));
    db.prepare("DELETE FROM meta WHERE key = 'transcript_render_version'").run();
    db.close();
    store = new MessageStore(dir);
    const page = store.drain();
    expect([...page.dirtyKeys]).toEqual([`${CHAT}:2026-01-05`]);
    const [spoken] = page.messagesByKey.get(`${CHAT}:2026-01-05`)!;
    expect(spoken).toMatchObject({ transcript: "Lanternshift", mediaState: "done" });
    // Until the page is acknowledged the day stays pending, across a restart.
    expect(reopen()).toEqual([`${CHAT}:2026-01-05`]);
    expect(reopen()).toEqual([]);
  });

  it("remembers the most parts a day went out as, across a reopen", () => {
    expect(store.dayParts(CHAT, "2026-01-02")).toBe(1);
    store.recordDayParts(CHAT, "2026-01-02", 1);
    expect(store.dayParts(CHAT, "2026-01-02")).toBe(1);
    store.recordDayParts(CHAT, "2026-01-02", 3);
    store.recordDayParts(CHAT, "2026-01-02", 2);
    store.recordDayParts(CHAT, "2026-01-02", 1);
    expect(store.dayParts(CHAT, "2026-01-02")).toBe(3);
    expect(store.dayParts(OTHER_CHAT, "2026-01-02")).toBe(1);
    store.close();
    store = new MessageStore(dir);
    expect(store.dayParts(CHAT, "2026-01-02")).toBe(3);
  });
});

describe("WhatsApp source: a day in parts", () => {
  let dir: string;
  let store: MessageStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-wa-parts-"));
    store = new MessageStore(dir);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("a day past the item bound goes out whole in two parts, and is deleted part by part", async () => {
    const count = DOCUMENT_ITEM_LIMITS.items + 3;
    const start = ts("2026-01-02", 0);
    store.addMessages(
      Array.from({ length: count }, (_, index) =>
        msg({ id: `m${index}`, timestamp: start + index, text: `line ${index}` }),
      ),
    );
    const source = new WhatsAppMessagesSource(store, "+12025550101");
    const first = await source.sync(null);
    const day = first.documents.filter((doc) => doc.metadata.documentType === "conversation");
    expect(day.map((doc) => doc.externalId)).toEqual([
      `${CHAT}:2026-01-02`,
      `${CHAT}:2026-01-02#part-2`,
    ]);
    for (const doc of day) {
      expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
    }
    const ids = day.flatMap((doc) => doc.items!.items.map((item) => item.id));
    expect(ids).toHaveLength(count);
    expect(new Set(ids).size).toBe(count);
    expect(ids[count - 1]).toBe(`${CHAT}:m${count - 1}`);
    expect(first.deletedExternalIds).toEqual([]);

    // The day shrinks to one document that declares part 1 of 1: the gateway
    // drops the second part itself.
    for (let index = 10; index < count; index += 1) store.markDeleted(CHAT, `m${index}`, start);
    const second = await source.sync(first.cursor);
    const shrunk = second.documents.filter((doc) => doc.metadata.documentType === "conversation");
    expect(shrunk.map((doc) => [doc.externalId, doc.continuation])).toEqual([
      [`${CHAT}:2026-01-02`, { of: `${CHAT}:2026-01-02`, part: 1, parts: 1 }],
    ]);
    expect(shrunk[0]!.items!.items).toHaveLength(10);

    // Every message gone: each document the day ever had is named.
    for (let index = 0; index < 10; index += 1) store.markDeleted(CHAT, `m${index}`, start);
    const third = await source.sync(second.cursor);
    expect(third.documents).toEqual([]);
    expect(third.deletedExternalIds).toEqual([`${CHAT}:2026-01-02`, `${CHAT}:2026-01-02#part-2`]);
  }, 60_000);

  it("a day that was never split is deleted under its one id", async () => {
    store.addMessages([msg({ id: "only", timestamp: ts("2026-01-02") })]);
    const source = new WhatsAppMessagesSource(store, "+12025550101");
    const first = await source.sync(null);
    store.markDeleted(CHAT, "only", ts("2026-01-02"));
    const second = await source.sync(first.cursor);
    expect(second.deletedExternalIds).toEqual([`${CHAT}:2026-01-02`]);
  });
});
