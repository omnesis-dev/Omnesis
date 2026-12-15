// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The wraps-real twin with a scenario that scripts live events: the real
 * provider receives a reply, a mention, an edit, a deletion and a reaction
 * from the fake server, and its day documents declare the items to match.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { documentItemsProblem, ProviderId, SourceId } from "@omnesis/types";
import type { SourceInstance, SyncCursor } from "@omnesis/source-sdk";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { WhatsAppFakeCorpusFixture, WhatsAppWrapsRealController } from "./wraps-real.js";

/** JIDs are assembled from their parts so no literal reads as an address. */
const pn = (user: string): string => `${user}@s.whatsapp.net`;
const group = (id: string): string => `${id}@g.us`;

const ACCOUNT = "+12025550101";
const ME = pn("12025550101");
const MAYA = pn("12025550123");
const GROUP = group("120000000000000001");
const SOURCE = SourceId(`whatsapp-messages:${ACCOUNT}`);
const DAY_1 = Math.floor(Date.parse("2026-02-10T09:00:00Z") / 1000);
const DAY_2 = Math.floor(Date.parse("2026-02-11T09:00:00Z") / 1000);

const fixture: WhatsAppFakeCorpusFixture = {
  corpus: {
    meJid: pn("12025550101:0"),
    contacts: [{ id: MAYA, name: "Maya" }],
    chats: [
      {
        jid: GROUP,
        name: "Northstar crew",
        isGroup: true,
        participants: [ME, MAYA],
        messages: [
          { id: "own", ts: DAY_1, text: "I booked the room.", fromMe: true },
          { id: "typo", ts: DAY_1 + 60, text: "Thurdsay works.", senderJid: MAYA },
          { id: "oops", ts: DAY_1 + 120, text: "wrong chat", senderJid: MAYA },
        ],
      },
    ],
  },
  scenario: {
    mode: "complete",
    live: [
      {
        kind: "message",
        chatJid: GROUP,
        message: {
          id: "reply",
          ts: DAY_2,
          text: "@12025550101 which room?",
          senderJid: MAYA,
          replyTo: { id: "own", participant: ME, text: "I booked the room." },
          mentions: [ME],
        },
      },
      { kind: "edit", chatJid: GROUP, id: "typo", text: "Thursday works." },
      { kind: "delete", chatJid: GROUP, id: "oops" },
      {
        kind: "message",
        chatJid: GROUP,
        message: {
          id: "thumb",
          ts: DAY_2 + 60,
          fromMe: true,
          reaction: { targetId: "reply", emoji: "👍" },
        },
      },
    ],
  },
};

describe("wraps-real twin: scripted live events", () => {
  let root: string;
  let instance: SourceInstance;
  let controller: WhatsAppWrapsRealController;
  let cursor: SyncCursor | null = null;
  const previousUniverse = process.env.OMNESIS_SYNTH_UNIVERSE;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "omnesis-wa-twin-live-"));
    const universe = join(root, "universe");
    mkdirSync(join(universe, "sources", "whatsapp-messages"), { recursive: true });
    writeFileSync(
      join(universe, "universe.json"),
      JSON.stringify({
        name: "whatsapp-live",
        description: "Scripted live events for the wraps-real twin.",
        cast: "cast.json",
        agentDemos: null,
        devices: [{ id: "macbook", name: "collector", kind: "collector" }],
        sources: [{ descriptorId: "whatsapp-messages", accountIds: [ACCOUNT], device: "macbook" }],
      }),
    );
    writeFileSync(
      join(universe, "cast.json"),
      JSON.stringify({
        self: "p_self",
        people: [{ id: "p_self", name: "Jamie", phones: [ACCOUNT] }],
      }),
    );
    writeFileSync(
      join(universe, "sources", "whatsapp-messages", "fake-corpus.json"),
      JSON.stringify(fixture),
    );
    // The universe is read once, when the twin first asks for it.
    process.env.OMNESIS_SYNTH_UNIVERSE = universe;
    const twin = await import("./wraps-real.js");
    instance = await twin.createWrapsRealWhatsApp({
      accountId: ACCOUNT,
      sourceId: SOURCE,
      providerId: ProviderId(`whatsapp:${ACCOUNT}`),
      configDir: join(root, "config"),
    });
    controller = twin.getWhatsAppWrapsRealController(String(SOURCE))!;
  });

  afterAll(async () => {
    await instance?.dispose?.();
    controller?.provider.getStore().close();
    if (previousUniverse === undefined) delete process.env.OMNESIS_SYNTH_UNIVERSE;
    else process.env.OMNESIS_SYNTH_UNIVERSE = previousUniverse;
    rmSync(root, { recursive: true, force: true });
  });

  async function sync(): Promise<Map<string, DocumentInput>> {
    const page = await instance.sync(cursor);
    cursor = page.cursor;
    const docs = new Map<string, DocumentInput>();
    for (const doc of page.documents) {
      expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
      docs.set(doc.externalId, doc);
    }
    return docs;
  }

  const find = (doc: DocumentInput, id: string): DocumentItem | undefined =>
    doc.items!.items.find((item) => item.id === `${GROUP}:${id}`);

  test("the history renders with one item per message", async () => {
    const docs = await sync();
    const day = docs.get(`${GROUP}:2026-02-10`)!;
    expect(day.items!.items.map((item) => item.id)).toEqual(
      ["own", "typo", "oops"].map((id) => `${GROUP}:${id}`),
    );
    expect(find(day, "own")!.flags).toEqual(["fromSelf"]);
    expect(find(day, "typo")!.flags).toBeUndefined();
  });

  test("pushLive delivers the scripted events once, and the next sync declares their effect", async () => {
    expect(controller.pushLive()).toBe(4);
    expect(controller.pushLive()).toBe(0);

    const docs = await sync();
    const first = docs.get(`${GROUP}:2026-02-10`)!;
    expect(first.items!.items.map((item) => item.id)).toEqual(
      ["own", "typo"].map((id) => `${GROUP}:${id}`),
    );
    const edited = find(first, "typo")!;
    expect(edited.flags).toEqual(["edited"]);
    expect(first.content.slice(edited.textStart, edited.textEnd)).toBe("Thursday works.");
    expect(first.content).not.toContain("wrong chat");

    const second = docs.get(`${GROUP}:2026-02-11`)!;
    expect(second.items!.items).toHaveLength(1);
    expect(find(second, "reply")).toMatchObject({
      parent: { id: `${GROUP}:own`, externalId: `${GROUP}:2026-02-10` },
      flags: ["mentionsSelf", "repliesToSelf"],
      author: { name: "Maya" },
    });
    expect(second.content).toMatch(/You: 👍 _\(reaction\)_$/);
  });
});
