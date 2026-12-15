// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Items end to end inside the provider: a fake WhatsApp server delivers
 * history, replies, mentions, edits, deletions and reactions through the real
 * socket handlers and the durable store, and the source's sync pages are read
 * for what each day document declares.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { documentItemsProblem } from "@omnesis/types";
import { WhatsAppProvider } from "./provider.js";
import { WhatsAppMessagesSource } from "./messages.js";
import { FakeWhatsAppServer, type FakeCorpus } from "./testing/fake-server.js";
import type { SyncCursor } from "@omnesis/source-sdk";
import type { DocumentInput, DocumentItem } from "@omnesis/types";

/** JIDs are assembled from their parts so no literal reads as an address. */
const pn = (user: string): string => `${user}@s.whatsapp.net`;
const group = (id: string): string => `${id}@g.us`;

const ACCOUNT = "+12025550101";
const ME = pn("12025550101");
const ME_DEVICE = pn("12025550101:0");
const MAYA = pn("12025550123");
const JAMIE = pn("12025550142");
const GROUP = group("120000000000000001");

function ts(date: string, hour = 12, minute = 0): number {
  return Math.floor(
    Date.parse(
      `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`,
    ) / 1000,
  );
}

function corpus(): FakeCorpus {
  return {
    meJid: ME_DEVICE,
    contacts: [
      { id: MAYA, name: "Maya" },
      { id: JAMIE, name: "Jamie" },
    ],
    chats: [
      {
        jid: GROUP,
        name: "Northstar crew",
        isGroup: true,
        participants: [ME, MAYA, JAMIE],
        messages: [
          { id: "g-own", ts: ts("2026-01-02", 9), text: "I can bring the cables.", fromMe: true },
          { id: "g-maya", ts: ts("2026-01-02", 10), text: "Great.", senderJid: MAYA },
          {
            id: "g-reply",
            ts: ts("2026-01-03", 8),
            text: "Three cables if you have them.",
            senderJid: JAMIE,
            replyTo: { id: "g-own", participant: ME_DEVICE, text: "I can bring the cables." },
          },
          {
            id: "g-mention",
            ts: ts("2026-01-03", 9),
            text: "@12025550101 and the stands?",
            senderJid: MAYA,
            mentions: [ME, JAMIE],
          },
          {
            id: "g-same-day",
            ts: ts("2026-01-03", 10),
            text: "Stands too.",
            fromMe: true,
            replyTo: { id: "g-mention", participant: MAYA, text: "@12025550101 and the stands?" },
          },
          {
            id: "g-orphan",
            ts: ts("2026-01-03", 11),
            text: "As I said last month",
            senderJid: JAMIE,
            replyTo: { id: "never-synced", participant: JAMIE, text: "Bring tape" },
          },
          {
            id: "g-react",
            ts: ts("2026-01-03", 12),
            senderJid: MAYA,
            reaction: { targetId: "g-same-day", emoji: "👍" },
          },
        ],
      },
      {
        jid: MAYA,
        name: "Maya",
        messages: [{ id: "d-1", ts: ts("2026-01-02", 15), text: "Lift on Saturday?" }],
      },
    ],
  };
}

describe("WhatsApp items through the provider", () => {
  let dir: string;
  let provider: WhatsAppProvider;
  let fake: FakeWhatsAppServer;
  let source: WhatsAppMessagesSource;
  let cursor: SyncCursor | null;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-wa-item-flow-"));
    fake = new FakeWhatsAppServer(corpus());
    provider = new WhatsAppProvider(ACCOUNT, dir, fake.factory);
    await provider.initialize();
    const authenticated = provider.authenticate();
    await Promise.resolve();
    fake.connect();
    await authenticated;
    fake.pushInitialHistory({ terminate: "isLatest" });
    source = new WhatsAppMessagesSource(provider.getStore(), ACCOUNT);
    cursor = null;
  });

  afterEach(async () => {
    await provider.disconnect();
    provider.getStore().close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** One sync page: its conversation documents by `externalId`, and its tombstones. */
  async function sync(
    from = source,
  ): Promise<{ docs: Map<string, DocumentInput>; deleted: string[] }> {
    const page = await from.sync(cursor);
    cursor = page.cursor;
    const docs = new Map<string, DocumentInput>();
    for (const doc of page.documents) {
      if (doc.metadata.documentType !== "conversation") continue;
      expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
      docs.set(doc.externalId, doc);
    }
    return { docs, deleted: page.deletedExternalIds ?? [] };
  }

  function item(doc: DocumentInput | undefined, messageId: string): DocumentItem | undefined {
    return doc?.items?.items.find((entry) => entry.id.endsWith(`:${messageId}`));
  }

  function words(doc: DocumentInput, entry: DocumentItem): string | undefined {
    return entry.textStart === undefined
      ? undefined
      : doc.content.slice(entry.textStart, entry.textEnd);
  }

  it("history renders into days whose items carry ids, authors, parents and flags", async () => {
    const { docs } = await sync();
    expect([...docs.keys()].sort()).toEqual([
      `${GROUP}:2026-01-02`,
      `${GROUP}:2026-01-03`,
      `${MAYA}:2026-01-02`,
    ]);

    const first = docs.get(`${GROUP}:2026-01-02`)!;
    expect(first.items!.items.map((entry) => entry.id)).toEqual([
      `${GROUP}:g-own`,
      `${GROUP}:g-maya`,
    ]);
    expect(item(first, "g-own")).toMatchObject({
      at: new Date(ts("2026-01-02", 9) * 1000).toISOString(),
      author: { name: "You", isSelf: true, identifiers: [{ kind: "phone", value: ACCOUNT }] },
      flags: ["fromSelf"],
    });
    expect(item(first, "g-maya")!.author).toEqual({
      name: "Maya",
      identifiers: [{ kind: "phone", value: "+12025550123" }],
    });

    const second = docs.get(`${GROUP}:2026-01-03`)!;
    // The reaction is rendered but is not an item.
    expect(second.items!.items.map((entry) => entry.id)).toEqual(
      ["g-reply", "g-mention", "g-same-day", "g-orphan"].map((id) => `${GROUP}:${id}`),
    );
    expect(second.content).toMatch(/Maya: 👍 _\(reaction\)_$/);

    // A reply to the owner's message of the day before.
    expect(item(second, "g-reply")).toMatchObject({
      parent: { id: `${GROUP}:g-own`, externalId: `${GROUP}:2026-01-02` },
      flags: ["repliesToSelf"],
    });
    expect(words(second, item(second, "g-reply")!)).toBe("Three cables if you have them.");
    // A mention of the owner among others.
    expect(item(second, "g-mention")!.flags).toEqual(["mentionsSelf"]);
    expect(item(second, "g-mention")!.parent).toBeUndefined();
    // A reply within the day.
    expect(item(second, "g-same-day")).toMatchObject({
      parent: { id: `${GROUP}:g-mention` },
      flags: ["fromSelf"],
    });
    // A reply to a message the archive never received.
    expect(item(second, "g-orphan")!.parent).toBeUndefined();
    expect(item(second, "g-orphan")!.flags).toBeUndefined();
    expect(second.content).toContain("> _Jamie: Bring tape_\n");

    const direct = docs.get(`${MAYA}:2026-01-02`)!;
    expect(direct.items!.items.map((entry) => entry.id)).toEqual([`${MAYA}:d-1`]);
  });

  it("several live messages from one sender on one day are separate items", async () => {
    await sync();
    for (const [index, text] of ["one", "two", "three"].entries()) {
      fake.deliver(GROUP, {
        id: `live-${index}`,
        ts: ts("2026-01-04", 9, index),
        text,
        senderJid: MAYA,
      });
    }
    const { docs } = await sync();
    const doc = docs.get(`${GROUP}:2026-01-04`)!;
    expect(doc.items!.items.map((entry) => words(doc, entry))).toEqual(["one", "two", "three"]);
    expect(new Set(doc.items!.items.map((entry) => entry.author?.name))).toEqual(new Set(["Maya"]));
  });

  it("an edit keeps the item's id, changes its fingerprint and sets the flag", async () => {
    const before = item((await sync()).docs.get(`${GROUP}:2026-01-02`), "g-maya")!;
    fake.edit(GROUP, "g-maya", "Great, thank you.");
    const { docs } = await sync();
    expect([...docs.keys()]).toEqual([`${GROUP}:2026-01-02`]);
    const doc = docs.get(`${GROUP}:2026-01-02`)!;
    const after = item(doc, "g-maya")!;
    expect(after.id).toBe(before.id);
    expect(after.fingerprint).not.toBe(before.fingerprint);
    expect(after.flags).toEqual(["edited"]);
    expect(words(doc, after)).toBe("Great, thank you.");
    // The untouched message of the same day is unchanged.
    expect(item(doc, "g-own")!.flags).toEqual(["fromSelf"]);
  });

  it("a deleted message leaves the day and its item goes with it", async () => {
    await sync();
    fake.delete(GROUP, "g-maya");
    const { docs } = await sync();
    const doc = docs.get(`${GROUP}:2026-01-02`)!;
    expect(doc.items!.items.map((entry) => entry.id)).toEqual([`${GROUP}:g-own`]);
    expect(doc.content).not.toContain("Great.");
  });

  it("deleting a quoted message re-emits the reply's day without the parent", async () => {
    await sync();
    fake.delete(GROUP, "g-own");
    const { docs } = await sync();
    const replyDay = docs.get(`${GROUP}:2026-01-03`);
    expect(replyDay, "the reply's day is emitted again").toBeDefined();
    const reply = item(replyDay, "g-reply")!;
    expect(reply.parent).toBeUndefined();
    // WhatsApp named the owner as the quoted participant, and that still holds.
    expect(reply.flags).toEqual(["repliesToSelf"]);
    expect(item(docs.get(`${GROUP}:2026-01-02`), "g-own")).toBeUndefined();
  });

  it("deleting a day's only message tombstones the day", async () => {
    await sync();
    fake.delete(MAYA, "d-1");
    const { docs, deleted } = await sync();
    expect(docs.has(`${MAYA}:2026-01-02`)).toBe(false);
    expect(deleted).toContain(`${MAYA}:2026-01-02`);
  });

  it("a quoted message that arrives after its reply gives the reply its parent", async () => {
    await sync();
    fake.deliver(MAYA, {
      id: "late-reply",
      ts: ts("2026-01-06", 9),
      text: "Yes, that one.",
      replyTo: { id: "late-parent", participant: ME_DEVICE, text: "The blue van?" },
    });
    const early = (await sync()).docs.get(`${MAYA}:2026-01-06`)!;
    expect(item(early, "late-reply")!.parent).toBeUndefined();
    expect(item(early, "late-reply")!.flags).toEqual(["repliesToSelf"]);

    // The quoted message is older and reaches this device afterwards.
    fake.deliver(MAYA, {
      id: "late-parent",
      ts: ts("2026-01-05", 20),
      text: "The blue van?",
      fromMe: true,
    });
    const { docs } = await sync();
    expect([...docs.keys()].sort()).toEqual([`${MAYA}:2026-01-05`, `${MAYA}:2026-01-06`]);
    const late = docs.get(`${MAYA}:2026-01-06`)!;
    expect(item(late, "late-reply")!.parent).toEqual({
      id: `${MAYA}:late-parent`,
      externalId: `${MAYA}:2026-01-05`,
    });
    expect(late.content).toBe(early.content);
    expect(item(late, "late-reply")!.fingerprint).toBe(item(early, "late-reply")!.fingerprint);
  });

  it("an older message delivered into a rendered day shifts offsets, not ids or fingerprints", async () => {
    const before = (await sync()).docs.get(`${GROUP}:2026-01-02`)!;
    fake.deliver(GROUP, {
      id: "g-backfill",
      ts: ts("2026-01-02", 9, 30),
      text: "Which cables? 🎸",
      senderJid: JAMIE,
    });
    const after = (await sync()).docs.get(`${GROUP}:2026-01-02`)!;
    expect(after.items!.items.map((entry) => entry.id)).toEqual(
      ["g-own", "g-backfill", "g-maya"].map((id) => `${GROUP}:${id}`),
    );
    expect(item(after, "g-maya")!.fingerprint).toBe(item(before, "g-maya")!.fingerprint);
    expect(item(after, "g-maya")!.start).toBeGreaterThan(item(before, "g-maya")!.start);
    expect(words(after, item(after, "g-backfill")!)).toBe("Which cables? 🎸");
  });

  it("a live reaction adds a line to the body and no item", async () => {
    const before = (await sync()).docs.get(`${GROUP}:2026-01-02`)!;
    fake.deliver(GROUP, {
      id: "live-react",
      ts: ts("2026-01-02", 18),
      senderJid: JAMIE,
      reaction: { targetId: "g-own", emoji: "🙌" },
    });
    const after = (await sync()).docs.get(`${GROUP}:2026-01-02`)!;
    expect(after.content).toContain("Jamie: 🙌 _(reaction)_");
    expect(after.items).toEqual(before.items);
  });

  it("a reply whose parent is older than the cutoff names no parent", async () => {
    const cut = new WhatsAppMessagesSource(provider.getStore(), ACCOUNT, {
      dataCutoff: "2026-01-03T00:00:00.000Z",
    });
    const { docs } = await sync(cut);
    expect([...docs.keys()]).toEqual([`${GROUP}:2026-01-03`]);
    const reply = item(docs.get(`${GROUP}:2026-01-03`), "g-reply")!;
    expect(reply.parent).toBeUndefined();
    expect(reply.flags).toEqual(["repliesToSelf"]);
  });

  it("a history re-push after an edit keeps the edited mark", async () => {
    await sync();
    fake.edit(GROUP, "g-maya", "Great, thank you.");
    fake.pushInitialHistory({ terminate: "bootstrap-only" });
    const { docs } = await sync();
    const doc = docs.get(`${GROUP}:2026-01-02`)!;
    expect(item(doc, "g-maya")!.flags).toEqual(["edited"]);
    expect(words(doc, item(doc, "g-maya")!)).toBe("Great, thank you.");
  });

  it("scripted live events run in order through applyLive", async () => {
    await sync();
    fake.applyLive({
      kind: "message",
      chatJid: MAYA,
      message: { id: "d-2", ts: ts("2026-01-02", 16), text: "Yes, at ten.", fromMe: true },
    });
    fake.applyLive({ kind: "edit", chatJid: MAYA, id: "d-2", text: "Yes, at eleven." });
    fake.applyLive({ kind: "delete", chatJid: MAYA, id: "d-1" });
    const doc = (await sync()).docs.get(`${MAYA}:2026-01-02`)!;
    expect(doc.items!.items).toHaveLength(1);
    expect(item(doc, "d-2")!.flags).toEqual(["fromSelf", "edited"]);
    expect(words(doc, item(doc, "d-2")!)).toBe("Yes, at eleven.");
  });
});
