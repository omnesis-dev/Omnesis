// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmodSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tableWrites } from "@omnesis/source-sdk";
import {
  documentContinuationProblem,
  documentItemsProblem,
  DOCUMENT_ITEM_LIMITS,
  itemFingerprint,
} from "@omnesis/types";
import {
  buildConversationDay,
  messageItemId,
  MESSAGES_RENDER_VERSION,
  syncMessages,
  type MessageRow,
  type MessagesSnapshot,
} from "./messages.js";
import {
  addConversation,
  addMessage,
  at,
  omatelFixture,
  providerId,
  sourceId,
  type OmatelFixture,
} from "./testing/fixtures.js";
import type { OmatelCursor } from "./group-sync.js";
import type { DocumentInput } from "@omnesis/types";

const PEER = "+12025550141";
const OTHER = "+12025550142";
const THIRD = "+12025550143";

let fx: OmatelFixture;
beforeEach(() => {
  fx = omatelFixture();
});
afterEach(() => fx.cleanup());

async function cycle(cursor: OmatelCursor | null, extra: { maxPartChars?: number } = {}) {
  const pages = [];
  let next = cursor;
  for (;;) {
    const page = await syncMessages(next, { dataDir: fx.dir, sourceId, providerId, ...extra });
    pages.push(page);
    next = page.cursor;
    if (!page.hasMore) return { pages, cursor: next, last: page };
  }
}

const write = (page: Awaited<ReturnType<typeof syncMessages>>) =>
  tableWrites(page.analytics)[0] ?? { tableName: "omatel_messages", records: [] };

describe("omatel messages", () => {
  it("renders one conversation document per contact and UTC day", async () => {
    const db = fx.messages();
    const c = addConversation(db, PEER, "maya");
    addMessage(db, c, {
      direction: "in",
      body: "are we still on for the run?",
      at: at("2026-03-04T07:50"),
    });
    addMessage(db, c, {
      direction: "out",
      body: "yes, 8 at the park",
      at: at("2026-03-04T07:52"),
      state: "delivered",
    });
    addMessage(db, c, { direction: "in", body: "see you", at: at("2026-03-05T06:00") });

    const { last } = await cycle(null);

    expect(last.documents?.map((d) => d.externalId)).toEqual([
      `sms:${PEER}:2026-03-04`,
      `sms:${PEER}:2026-03-05`,
    ]);
    const doc = last.documents![0]!;
    expect(doc.title).toBe("SMS with maya — 2026-03-04");
    expect(doc.content).toBe(
      ["**07:50** maya: are we still on for the run?", "**07:52** You: yes, 8 at the park"].join(
        "\n",
      ),
    );
    expect(doc.metadata).toMatchObject({
      documentType: "conversation",
      tags: ["SMS"],
      people: [
        { role: "participant", name: "You", isSelf: true },
        { role: "participant", phones: [PEER], name: "maya" },
      ],
      extra: {
        conversationId: PEER,
        chatName: "maya",
        isGroup: false,
        messageCount: 2,
        service: "SMS",
        participants: [PEER],
        date: "2026-03-04",
      },
    });
    expect(doc.sourceUpdatedAt).toBe("2026-03-04T07:52:00.000Z");

    const rows = write(last);
    expect(rows.tableName).toBe("omatel_messages");
    expect(rows.records![1]).toEqual({
      id: "2",
      date: "2026-03-04",
      time: "2026-03-04T07:52:00.000Z",
      conversation: PEER,
      direction: "outgoing",
      transport: "sms",
      state: "delivered",
      counterparty: PEER,
      characters: 18,
      attachments: 0,
    });
    // The text stays in the searchable documents, not the table.
    expect(rows.records!.every((r) => !("body" in r))).toBe(true);
    expect(rows.presentKeys).toEqual([{ id: "1" }, { id: "2" }, { id: "3" }]);
  });

  it("names the sender of each message in a group, and lists every member", async () => {
    const db = fx.messages();
    const c = addConversation(db, `${OTHER},${THIRD}`, "trail crew", [OTHER, THIRD]);
    addMessage(db, c, {
      direction: "in",
      sender: OTHER,
      body: "saturday?",
      at: at("2026-03-04T10:00"),
    });
    addMessage(db, c, {
      direction: "in",
      sender: THIRD,
      body: "works for me",
      at: at("2026-03-04T10:05"),
    });

    const doc = (await cycle(null)).last.documents![0]!;

    expect(doc.content).toBe(`**10:00** ${OTHER}: saturday?\n**10:05** ${THIRD}: works for me`);
    expect(doc.metadata.extra).toMatchObject({ isGroup: true, chatName: "trail crew" });
    expect(doc.metadata.people).toEqual([
      { role: "participant", name: "You", isSelf: true },
      { role: "participant", phones: [OTHER] },
      { role: "participant", phones: [THIRD] },
    ]);
  });

  it("marks outgoing messages that are not sent yet, and lists MMS attachments", async () => {
    const db = fx.messages();
    const c = addConversation(db, PEER);
    addMessage(db, c, {
      direction: "out",
      body: "on my way",
      at: at("2026-03-04T09:00"),
      state: "sending",
    });
    addMessage(db, c, {
      direction: "out",
      body: "hello?",
      at: at("2026-03-04T09:01"),
      state: "failed",
    });
    const mms = addMessage(db, c, {
      direction: "in",
      body: "",
      at: at("2026-03-04T09:02"),
      transport: "mms",
    });
    db.prepare("INSERT INTO parts (message_id, mime, file) VALUES (?, ?, ?)").run(
      mms,
      "image/jpeg",
      "parts/7/sunset.jpg",
    );

    const { last } = await cycle(null);
    const doc = last.documents![0]!;

    expect(doc.title).toBe(`SMS with ${PEER} — 2026-03-04`);
    expect(doc.content).toBe(
      [
        "**09:00** You: on my way _(sending)_",
        "**09:01** You: hello? _(not sent)_",
        `**09:02** ${PEER}: [Image: sunset.jpg]`,
      ].join("\n"),
    );
    expect(write(last).records![2]).toMatchObject({
      transport: "mms",
      attachments: 1,
      characters: 0,
    });
  });

  it("re-renders only the conversation day whose message was delivered", async () => {
    const db = fx.messages();
    const a = addConversation(db, PEER);
    const b = addConversation(db, OTHER);
    const pending = addMessage(db, a, {
      direction: "out",
      body: "running late",
      at: at("2026-03-04T09:00"),
      state: "sent",
    });
    addMessage(db, b, { direction: "in", body: "ok", at: at("2026-03-04T09:00") });
    const first = await cycle(null);

    db.prepare("UPDATE messages SET state = 'delivered' WHERE id = ?").run(pending);
    const next = await cycle(first.cursor);

    expect(next.last.documents?.map((d) => d.externalId)).toEqual([`sms:${PEER}:2026-03-04`]);
    expect(write(next.last).records).toEqual([
      expect.objectContaining({ id: String(pending), state: "delivered" }),
    ]);
  });

  it("deletes the documents of a conversation the owner deleted", async () => {
    const db = fx.messages();
    const a = addConversation(db, PEER);
    const b = addConversation(db, OTHER);
    addMessage(db, a, { direction: "in", body: "first", at: at("2026-03-04T09:00") });
    addMessage(db, a, { direction: "in", body: "second", at: at("2026-03-06T09:00") });
    const kept = addMessage(db, b, { direction: "in", body: "third", at: at("2026-03-06T09:00") });
    const first = await cycle(null);

    db.pragma("foreign_keys = ON");
    db.prepare("DELETE FROM conversations WHERE id = ?").run(a);
    const next = await cycle(first.cursor);

    expect(next.last.deletedExternalIds).toEqual([
      `sms:${PEER}:2026-03-04`,
      `sms:${PEER}:2026-03-06`,
    ]);
    expect(next.last.documents).toEqual([]);
    expect(write(next.last).presentKeys).toEqual([{ id: String(kept) }]);
  });

  it("names every message on a cycle where nothing changed", async () => {
    const db = fx.messages();
    const c = addConversation(db, PEER);
    const id = addMessage(db, c, { direction: "in", body: "hi", at: at("2026-03-04T09:00") });
    const first = await cycle(null);

    const again = await cycle(first.cursor);

    expect(again.last.documents).toEqual([]);
    expect(write(again.last).records).toEqual([]);
    expect(write(again.last).presentKeys).toEqual([{ id: String(id) }]);
    expect(again.last.issues).toEqual([]);
  });

  it("re-renders a conversation whose title changed", async () => {
    const db = fx.messages();
    const c = addConversation(db, PEER);
    addMessage(db, c, { direction: "in", body: "hi", at: at("2026-03-04T09:00") });
    const first = await cycle(null);

    db.prepare("UPDATE conversations SET title = 'dentist' WHERE id = ?").run(c);
    const next = await cycle(first.cursor);

    expect(next.last.documents![0]!.title).toBe("SMS with dentist — 2026-03-04");
  });

  it("reports a phone that has never had a message as empty, without asserting it", async () => {
    const { last } = await cycle(null);

    expect(last.documents).toEqual([]);
    expect(last.deletedExternalIds).toEqual([]);
    expect(tableWrites(last.analytics)).toEqual([]);
    expect(last.issues).toEqual([]);
  });

  describe("after bootstrap, a messages.db that cannot be read", () => {
    const bootstrap = async () => {
      const db = fx.messages();
      const a = addConversation(db, PEER);
      const b = addConversation(db, OTHER);
      addMessage(db, a, { direction: "in", body: "first", at: at("2026-03-04T09:00") });
      addMessage(db, b, { direction: "out", body: "second", at: at("2026-03-05T09:00") });
      return (await cycle(null)).cursor;
    };

    const expectRestored = async (cursor: OmatelCursor) => {
      const back = await cycle(cursor);
      expect(back.last.documents).toEqual([]);
      expect(back.last.deletedExternalIds).toEqual([]);
      expect(write(back.last).presentKeys).toEqual([{ id: "1" }, { id: "2" }]);
      expect(back.last.issues).toEqual([]);
      expect(back.cursor).toEqual(cursor);
    };

    it.each([
      ["the file is replaced", "messages.db" as const],
      ["its folder is moved", undefined],
    ])(
      "deletes nothing and keeps the cursor while %s, then picks up where it was",
      async (_, file) => {
        const cursor = await bootstrap();
        const restore = fx.hide(file);

        const gone = await cycle(cursor);

        expect(gone.pages).toHaveLength(1);
        expect(gone.last.documents).toEqual([]);
        expect(gone.last.deletedExternalIds).toEqual([]);
        expect(tableWrites(gone.last.analytics)).toEqual([]);
        expect(gone.last.issues).toEqual([expect.objectContaining({ code: "snapshot-withheld" })]);
        expect(gone.cursor).toEqual(cursor);

        restore();
        await expectRestored(cursor);
      },
    );

    // A folder's search permission is a POSIX mode bit: Windows grants every
    // user traverse access, so a store in a readable folder cannot be hidden
    // this way there.
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "fails the page as a permission problem when its folder may not be searched",
      async () => {
        const cursor = await bootstrap();
        chmodSync(fx.dir, 0o000);
        try {
          await expect(cycle(cursor)).rejects.toThrow(/for reading \(EACCES\)/);
        } finally {
          chmodSync(fx.dir, 0o700);
        }
        await expectRestored(cursor);
      },
    );
  });

  it("refuses a messages.db newer than the schema it reads", async () => {
    fx.messages().pragma("user_version = 2");

    await expect(cycle(null)).rejects.toThrow(/schema 2, newer than the 1/);
  });

  describe("items", () => {
    const row = (over: Partial<MessageRow> & Pick<MessageRow, "id" | "body">): MessageRow => ({
      conversation_id: 1,
      address: PEER,
      title: "",
      direction: "in",
      transport: "sms",
      sender: "",
      at: at("2026-03-04T09:00") + over.id * 60_000,
      state: "received",
      ...over,
    });
    const snapshotOf = (
      over: { participants?: [number, string[]][]; parts?: MessagesSnapshot["parts"] } = {},
    ): MessagesSnapshot => ({
      messages: [],
      participants: new Map(over.participants ?? []),
      parts: over.parts ?? new Map(),
    });
    const build = (
      rows: MessageRow[],
      snapshot = snapshotOf(),
      phoneRegion?: string,
    ): DocumentInput => {
      const parts = buildConversationDay("2026-03-04", rows, snapshot, {
        sourceId,
        providerId,
        phoneRegion,
      });
      expect(parts).toHaveLength(1);
      expect(parts[0]!.continuation).toEqual({ of: parts[0]!.externalId, part: 1, parts: 1 });
      return parts[0]!;
    };
    const buildParts = (rows: MessageRow[], maxPartChars?: number): DocumentInput[] =>
      buildConversationDay("2026-03-04", rows, snapshotOf(), {
        sourceId,
        providerId,
        maxPartChars,
      });
    /** The words each item points at, after checking the declaration is sound. */
    const words = (doc: DocumentInput): (string | undefined)[] => {
      expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
      return doc.items!.items.map((item) =>
        item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd),
      );
    };
    const shown = (doc: DocumentInput): string[] =>
      doc.items!.items.map((item) => doc.content.slice(item.start, item.end));

    it("declares each message of a one-to-one day with its author, time and words", async () => {
      const db = fx.messages();
      const c = addConversation(db, PEER, "maya");
      addMessage(db, c, { direction: "in", body: "are we on?", at: at("2026-03-04T07:50") });
      addMessage(db, c, { direction: "out", body: "yes", at: at("2026-03-04T07:52") });
      addMessage(db, c, { direction: "in", body: "see you", at: at("2026-03-05T06:00") });

      const docs = (await cycle(null)).last.documents!;

      expect(docs[0]!.content).toBe("**07:50** maya: are we on?\n**07:52** You: yes");
      expect(docs[0]!.items).toEqual({
        version: 1,
        items: [
          {
            id: `${PEER}:1:${at("2026-03-04T07:50")}`,
            at: "2026-03-04T07:50:00.000Z",
            author: { name: "maya", identifiers: [{ kind: "phone", value: PEER }] },
            start: 0,
            end: 26,
            textStart: 16,
            textEnd: 26,
            fingerprint: itemFingerprint("are we on?"),
          },
          {
            id: `${PEER}:2:${at("2026-03-04T07:52")}`,
            at: "2026-03-04T07:52:00.000Z",
            author: { name: "You", isSelf: true },
            flags: ["fromSelf"],
            start: 27,
            end: 45,
            textStart: 42,
            textEnd: 45,
            fingerprint: itemFingerprint("yes"),
          },
        ],
      });
      expect(words(docs[0]!)).toEqual(["are we on?", "yes"]);
      expect(words(docs[1]!)).toEqual(["see you"]);
      // No id repeats across the source's documents.
      const ids = docs.flatMap((d) => d.items!.items.map((item) => item.id));
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("names an incoming author by the phone their participant entry carries", () => {
      const doc = build(
        [row({ id: 1, body: "hi", address: "(202) 555-0141" })],
        snapshotOf(),
        "US",
      );

      const phones = (doc.metadata.people ?? []).flatMap((person) => person.phones ?? []);
      expect(phones).toEqual([PEER]);
      expect(doc.items!.items[0]!.author).toEqual({
        identifiers: [{ kind: "phone", value: PEER }],
      });
    });

    it("names a group's authors by their own numbers, never by the group's title", () => {
      const address = `${OTHER},${THIRD}`;
      const doc = build(
        [
          row({ id: 1, body: "saturday?", address, title: "trail crew", sender: OTHER }),
          row({ id: 2, body: "works", address, title: "trail crew", sender: THIRD }),
          row({ id: 3, body: "in", address, title: "trail crew", direction: "out" }),
          row({ id: 4, body: "who is this", address, title: "trail crew", sender: "" }),
        ],
        snapshotOf({ participants: [[1, [OTHER, THIRD]]] }),
      );

      expect(doc.content).toBe(
        [
          `**09:01** ${OTHER}: saturday?`,
          `**09:02** ${THIRD}: works`,
          "**09:03** You: in",
          "**09:04** Unknown: who is this",
        ].join("\n"),
      );
      expect(doc.items!.items.map((item) => item.author)).toEqual([
        { identifiers: [{ kind: "phone", value: OTHER }] },
        { identifiers: [{ kind: "phone", value: THIRD }] },
        { name: "You", isSelf: true },
        undefined,
      ]);
      expect(doc.items!.items.map((item) => item.flags)).toEqual([
        undefined,
        undefined,
        ["fromSelf"],
        undefined,
      ]);
      expect(words(doc)).toEqual(["saturday?", "works", "in", "who is this"]);
    });

    it("leaves a sender with no readable number without identifiers", () => {
      const doc = build([row({ id: 1, body: "promo", address: "INFO" })]);

      expect(doc.content).toBe("**09:01** INFO: promo");
      expect(doc.items!.items[0]!.author).toBeUndefined();
      expect(words(doc)).toEqual(["promo"]);
    });

    it("keeps attachment markers and send-state notes inside the item, outside its words", () => {
      const parts = new Map([
        [1, [{ message_id: 1, mime: "image/jpeg", file: "parts/1/sunset.jpg", size: 7 }]],
        [
          2,
          [
            { message_id: 2, mime: "video/mp4", file: "parts/2/clip.mp4", size: 7 },
            { message_id: 2, mime: "text/vcard", file: "parts/2/riley.vcf", size: 7 },
          ],
        ],
        [4, [{ message_id: 4, mime: "application/pdf", file: "parts/4/map.pdf", size: 7 }]],
      ]);
      const doc = build(
        [
          row({ id: 1, body: "", transport: "mms" }),
          row({ id: 2, body: "look", transport: "mms" }),
          row({ id: 3, body: "on my way", direction: "out", state: "sending" }),
          row({ id: 4, body: "the route", direction: "out", state: "failed" }),
          row({ id: 5, body: "", direction: "out", state: "failed" }),
        ],
        snapshotOf({ parts }),
      );

      expect(doc.content).toBe(
        [
          `**09:01** ${PEER}: [Image: sunset.jpg]`,
          `**09:02** ${PEER}: look\n[Video: clip.mp4]\n[Contact: riley.vcf]`,
          "**09:03** You: on my way _(sending)_",
          "**09:04** You: the route\n[Attachment: map.pdf] _(not sent)_",
          "**09:05** You:  _(not sent)_",
        ].join("\n"),
      );
      expect(shown(doc)).toEqual(doc.content.split(/\n(?=\*\*)/));
      expect(words(doc)).toEqual([undefined, "look", "on my way", "the route", undefined]);
      // A message without words still has a fingerprint, the one of no words.
      expect(doc.items!.items[0]!.fingerprint).toBe(itemFingerprint(""));
    });

    it("points at the exact words through emoji, CJK, right-to-left text and line breaks", () => {
      const bodies = [
        "👩‍👩‍👧‍👦 family 🎉",
        "明天见，带上地图",
        "مرحبا، أراك غدا",
        "line one\nline two\n**09:99** You: not a message",
        "\u{1F600}",
        " padded ",
      ];
      const doc = build(
        bodies.map((body, index) =>
          row({ id: index + 1, body, title: "ミラ 🌸", direction: index % 2 ? "out" : "in" }),
        ),
      );

      expect(doc.title).toBe("SMS with ミラ 🌸 — 2026-03-04");
      expect(words(doc)).toEqual(bodies);
      expect(doc.items!.items.map((item) => item.fingerprint)).toEqual(
        bodies.map((body) => itemFingerprint(body)),
      );
      expect(doc.items!.items[0]!.author?.name).toBe("ミラ 🌸");
    });

    it("keeps every other item's facts when a name change shifts the offsets", () => {
      const rows = [row({ id: 1, body: "first" }), row({ id: 2, body: "second" })];
      const before = build(rows);
      const after = build(rows.map((r) => ({ ...r, title: "maya 🌙" })));

      expect(after.content).not.toBe(before.content);
      expect(words(after)).toEqual(words(before));
      const stable = (doc: DocumentInput) =>
        doc.items!.items.map(({ id, at: time, fingerprint }) => ({ id, time, fingerprint }));
      expect(stable(after)).toEqual(stable(before));
      expect(after.items!.items[1]!.start).not.toBe(before.items!.items[1]!.start);
    });

    it("changes a fingerprint only when the words change", () => {
      const sent = build([row({ id: 1, body: "hello", direction: "out", state: "sending" })]);
      const delivered = build([row({ id: 1, body: "hello", direction: "out", state: "sent" })]);
      const edited = build([row({ id: 1, body: "hello!", direction: "out", state: "sent" })]);

      expect(delivered.items!.items[0]!.fingerprint).toBe(sent.items!.items[0]!.fingerprint);
      expect(edited.items!.items[0]!.fingerprint).not.toBe(sent.items!.items[0]!.fingerprint);
    });

    it("keeps the ids of the messages left when one is deleted, in body order", () => {
      const rows = [1, 2, 3].map((id) => row({ id, body: `m${id}` }));
      const without = build(rows.filter((r) => r.id !== 2));

      expect(without.items!.items.map((item) => item.id)).toEqual([
        messageItemId(rows[0]!),
        messageItemId(rows[2]!),
      ]);
      expect(words(without)).toEqual(["m1", "m3"]);
    });

    it("scopes an id by its conversation and instant, so a reused number is another item", () => {
      const first = row({ id: 7, body: "a" });
      expect(messageItemId(first)).toBe(`${PEER}:7:${first.at}`);
      expect(messageItemId({ ...first, address: OTHER })).not.toBe(messageItemId(first));
      expect(messageItemId({ ...first, at: first.at + 1 })).not.toBe(messageItemId(first));
      // The same message read again keeps its id whatever else changed.
      const later: MessageRow = { ...first, body: "b", state: "read", title: "maya" };
      expect(messageItemId(later)).toBe(messageItemId(first));
    });

    it("writes a repeated message once as an item and keeps the body whole", () => {
      const doc = build([row({ id: 1, body: "one" }), { ...row({ id: 1, body: "again" }) }]);

      expect(doc.content).toBe(`**09:01** ${PEER}: one\n**09:01** ${PEER}: again`);
      expect(words(doc)).toEqual(["one"]);
    });

    it("declares a message whose conversation address is too long for an id under its hash", () => {
      const address = "9".repeat(DOCUMENT_ITEM_LIMITS.idChars);
      const rows = [row({ id: 1, body: "long", address }), row({ id: 2, body: "er", address })];
      const doc = build(rows);

      expect(doc.content).toBe(`**09:01** ${address}: long\n**09:02** ${address}: er`);
      expect(words(doc)).toEqual(["long", "er"]);
      const ids = doc.items!.items.map((item) => item.id);
      expect(ids[0]).toMatch(/^sms:[0-9a-f]{32}:1:\d+$/);
      expect(ids[1]).toMatch(/^sms:[0-9a-f]{32}:2:\d+$/);
      expect(ids).toEqual(rows.map((r) => messageItemId(r)));
      // Another long address is another conversation.
      expect(messageItemId({ ...rows[0]!, address: "8".repeat(300) })).not.toBe(ids[0]);
    });

    it("continues a day with more messages than one document declares in a second part", () => {
      const rows = Array.from({ length: DOCUMENT_ITEM_LIMITS.items + 1 }, (_, index) =>
        row({ id: index + 1, body: `n${index}`, at: at("2026-03-04T00:00") + index }),
      );
      const parts = buildParts(rows);

      expect(parts.map((part) => part.externalId)).toEqual([
        `sms:${PEER}:2026-03-04`,
        `sms:${PEER}:2026-03-04#part-2`,
      ]);
      expect(parts.map((part) => part.title)).toEqual([
        `SMS with ${PEER} — 2026-03-04 (part 1 of 2)`,
        `SMS with ${PEER} — 2026-03-04 (part 2 of 2)`,
      ]);
      expect(parts.map((part) => part.items!.items.length)).toEqual([
        DOCUMENT_ITEM_LIMITS.items,
        1,
      ]);
      for (const part of parts) {
        expect(documentItemsProblem(part.content, part.items)).toBeNull();
        expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
      }
      expect(parts[1]!.content).toBe(`**00:00** ${PEER}: n${DOCUMENT_ITEM_LIMITS.items}`);
    });

    it("gives a message longer than a part a part of its own, uncut", () => {
      const long = `${"long words 🎉 ".repeat(400)}end`;
      const parts = buildParts(
        [row({ id: 1, body: "before" }), row({ id: 2, body: long }), row({ id: 3, body: "after" })],
        500,
      );

      expect(parts).toHaveLength(3);
      expect(parts.map((part) => words(part))).toEqual([["before"], [long], ["after"]]);
    });

    it("points at every message's exact words in every part, whatever the text and part size", () => {
      // A fixed-seed generator: the same inputs on every run.
      let seed = 0x2f6e2b1;
      const next = (bound: number): number => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed % bound;
      };
      const pieces = [
        "",
        "ok",
        "ok",
        "👩‍👩‍👧‍👦",
        "\u{1F600}",
        "🇯🇵 明天见，带上地图",
        "مرحبا، أراك غدا",
        "שלום \u202Eabc\u202C",
        "line one\nline two",
        "\n\nleading and trailing\n",
        "**09:99** You: not a message",
        "[Image: fake.jpg] _(not sent)_",
        " padded ",
        "e\u0301 n\u0303",
        "x".repeat(700),
      ];
      const rows = Array.from({ length: 120 }, (_, index) => {
        const body = Array.from({ length: next(3) }, () => pieces[next(pieces.length)]!).join(
          next(2) ? " " : "\n",
        );
        return row({
          id: index + 1,
          body,
          direction: next(2) ? "out" : "in",
          state: ["received", "sending", "failed", "sent"][next(4)]!,
          title: "ミラ 🌸",
        });
      });
      const parts = new Map(
        rows
          .filter((r) => r.id % 5 === 0)
          .map((r) => [
            r.id,
            [{ message_id: r.id, mime: "image/png", file: `p/${r.id}/图 🎨.png`, size: 7 }],
          ]),
      );
      const snapshot = snapshotOf({ parts });
      const whole = buildConversationDay("2026-03-04", rows, snapshot, { sourceId, providerId });
      expect(whole).toHaveLength(1);

      for (const maxPartChars of [1, 64, 333, 2_000, 10_000_000]) {
        const docs = buildConversationDay("2026-03-04", rows, snapshot, {
          sourceId,
          providerId,
          maxPartChars,
        });
        if (maxPartChars === 10_000_000) expect(docs).toEqual(whole);
        const seenWords: (string | undefined)[] = [];
        const seenIds: string[] = [];
        docs.forEach((doc, index) => {
          if (docs.length > 1) {
            expect(doc.continuation).toEqual({
              of: `sms:${PEER}:2026-03-04`,
              part: index + 1,
              parts: docs.length,
            });
            expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
          }
          seenWords.push(...words(doc));
          let previousEnd = 0;
          for (const item of doc.items!.items) {
            expect(item.start).toBeGreaterThanOrEqual(previousEnd);
            previousEnd = item.end;
            expect(doc.content.slice(item.start, item.end)).toMatch(/^\*\*\d\d:\d\d\*\* /);
            seenIds.push(item.id);
          }
        });
        // A message without words has no text range; every other one points
        // at exactly its body.
        expect(seenWords).toEqual(rows.map((r) => (r.body.length > 0 ? r.body : undefined)));
        expect(seenIds).toEqual(rows.map((r) => messageItemId(r)));
        expect(new Set(seenIds).size).toBe(seenIds.length);
        // The parts joined by the separator are the single document's body.
        expect(docs.map((doc) => doc.content).join("\n")).toBe(whole[0]!.content);
      }
    });

    it("names every part of a split day in the cursor, and deletes them all with the day", async () => {
      const db = fx.messages();
      const c = addConversation(db, PEER);
      for (let index = 0; index < 4; index += 1) {
        addMessage(db, c, {
          direction: "in",
          body: `message number ${index}`,
          at: at("2026-03-04T09:00") + index * 60_000,
        });
      }
      const d = addConversation(db, OTHER);
      addMessage(db, d, { direction: "in", body: "hi", at: at("2026-03-04T10:00") });
      const first = await cycle(null, { maxPartChars: 60 });

      const ids = first.last.documents!.map((doc) => doc.externalId);
      expect(ids).toEqual([
        `sms:${PEER}:2026-03-04`,
        `sms:${PEER}:2026-03-04#part-2`,
        `sms:${PEER}:2026-03-04#part-3`,
        `sms:${PEER}:2026-03-04#part-4`,
        `sms:${OTHER}:2026-03-04`,
      ]);
      expect(first.cursor!.parts).toEqual({ [`${PEER}:2026-03-04`]: 4 });

      const idle = await cycle(first.cursor, { maxPartChars: 60 });
      expect(idle.last.documents).toEqual([]);
      expect(idle.cursor!.parts).toEqual({ [`${PEER}:2026-03-04`]: 4 });

      db.prepare("DELETE FROM conversations WHERE id = ?").run(c);
      const gone = await cycle(idle.cursor, { maxPartChars: 60 });
      expect(gone.last.deletedExternalIds).toEqual(ids.slice(0, 4));
      expect(gone.cursor!.parts).toBeUndefined();
    });

    it("renders every day again for a cursor written before attachments were read", async () => {
      expect(MESSAGES_RENDER_VERSION).toBe(3);
      const db = fx.messages();
      addMessage(db, addConversation(db, PEER), {
        direction: "in",
        body: "hi",
        at: at("2026-03-04T10:00"),
      });
      const first = await cycle(null);
      expect((await cycle(first.cursor)).last.documents).toEqual([]);

      const again = await cycle({ ...first.cursor!, render: 2 });

      expect(again.last.documents?.map((d) => d.externalId)).toEqual([`sms:${PEER}:2026-03-04`]);
      expect(again.last.deletedExternalIds).toEqual([]);
      expect(again.last.documents![0]!.items!.items).toHaveLength(1);
    });
  });
});
