// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, describe, expect, test } from "vitest";
import { MessageStore } from "./message-store.js";
import { WhatsAppMessagesSource } from "./messages.js";
import type { DocumentInput } from "@omnesis/types";
import type { SyncCursor } from "@omnesis/source-sdk";
import type { StoredMessage } from "./types.js";

const PHONE_JID = "14155550142@s.whatsapp.net";
const LID = "987650001112233";
const LID_JID = `${LID}@lid`;
const OTHER_JID = "14155550199@s.whatsapp.net";
const MASKED = "+1∙∙∙∙∙∙∙∙42";

/** Unix seconds at noon UTC on a day. */
function noon(date: string): number {
  return Math.floor(Date.parse(`${date}T12:00:00.000Z`) / 1000);
}

function message(chatJid: string, id: string, date: string): StoredMessage {
  return {
    id,
    chatJid,
    senderJid: chatJid,
    senderName: chatJid === PHONE_JID ? MASKED : "",
    fromMe: false,
    timestamp: noon(date),
    type: "text",
    text: `message ${id}`,
  };
}

function titles(docs: DocumentInput[]): Record<string, string> {
  return Object.fromEntries(docs.map((d) => [d.externalId, d.title]));
}

/**
 * Drives the source the way the collector does: each sync starts from the
 * cursor the previous one returned, which is how the gateway confirms the
 * days it received. The test store never finishes WhatsApp's history download,
 * so `hasMore` stays true; every test page fits in one drain, so one sync
 * plus one confirming sync is a full round.
 */
class Collector {
  private cursor: SyncCursor | null = null;
  constructor(private readonly source: WhatsAppMessagesSource) {}

  async sync(): Promise<DocumentInput[]> {
    const docs: DocumentInput[] = [];
    for (let page = 0; page < 2; page++) {
      const result = await this.source.sync(this.cursor);
      this.cursor = result.cursor;
      docs.push(...result.documents);
    }
    return docs;
  }
}

describe("a contact's name arriving after their days were sent", () => {
  let store: MessageStore;
  let collector: Collector;

  beforeEach(async () => {
    store = new MessageStore();
    collector = new Collector(new WhatsAppMessagesSource(store));
    store.addChats([
      { jid: PHONE_JID, name: MASKED, isGroup: false },
      { jid: OTHER_JID, name: "Jamie Lopez", isGroup: false },
    ]);
    store.addMessages([
      message(PHONE_JID, "a1", "2026-11-20"),
      message(PHONE_JID, "a2", "2026-11-21"),
      message(OTHER_JID, "b1", "2026-11-21"),
    ]);
    const first = titles(await collector.sync());
    // Nothing names this person yet: the full number, never the masked one.
    expect(first).toEqual({
      [`${PHONE_JID}:2026-11-20`]: "+14155550142 — 2026-11-20",
      [`${PHONE_JID}:2026-11-21`]: "+14155550142 — 2026-11-21",
      [`${OTHER_JID}:2026-11-21`]: "Jamie Lopez — 2026-11-21",
    });
    expect(await collector.sync()).toEqual([]);
  });

  test("re-sends that person's days in place with the new name, and nobody else's", async () => {
    store.addContacts([{ jid: PHONE_JID, name: "Maya Reeves" }]);
    expect(titles(await collector.sync())).toEqual({
      [`${PHONE_JID}:2026-11-20`]: "Maya Reeves — 2026-11-20",
      [`${PHONE_JID}:2026-11-21`]: "Maya Reeves — 2026-11-21",
    });
    expect(await collector.sync()).toEqual([]);
  });

  test("a name saved under the LID re-sends the chat keyed by the phone number", async () => {
    store.setLIDPhone(LID, "+14155550142");
    expect(await collector.sync()).toEqual([]);
    store.addContacts([{ jid: LID_JID, name: "Maya Reeves" }]);
    expect(Object.values(titles(await collector.sync())).sort()).toEqual([
      "Maya Reeves — 2026-11-20",
      "Maya Reeves — 2026-11-21",
    ]);
  });

  test("a LID learned for a named contact re-sends the chat it now names", async () => {
    store.addContacts([{ jid: LID_JID, name: "Maya Reeves" }]);
    // No link between the LID and this chat yet, so nothing changes.
    expect(await collector.sync()).toEqual([]);
    store.addContacts([{ jid: LID_JID, name: "", phoneNumber: PHONE_JID }]);
    expect(Object.values(titles(await collector.sync())).sort()).toEqual([
      "Maya Reeves — 2026-11-20",
      "Maya Reeves — 2026-11-21",
    ]);
  });

  test("contacts re-sent unchanged on a reconnect re-send nothing", async () => {
    store.addContacts([
      { jid: PHONE_JID, name: "Maya Reeves", lid: LID_JID },
      { jid: OTHER_JID, name: "Jamie Lopez" },
    ]);
    expect(await collector.sync()).toHaveLength(3);
    for (let reconnect = 0; reconnect < 3; reconnect++) {
      store.addContacts([
        { jid: PHONE_JID, name: "Maya Reeves", lid: LID_JID },
        // A partial update that carries less must not count as a change.
        { jid: PHONE_JID, name: "" },
        { jid: OTHER_JID, name: "Jamie Lopez" },
      ]);
      expect(await collector.sync()).toEqual([]);
    }
    expect(store.dirtyCount).toBe(0);
  });

  test("a new push name under a saved name re-sends nothing", async () => {
    store.addContacts([{ jid: PHONE_JID, name: "Maya Reeves" }]);
    await collector.sync();
    store.addContacts([{ jid: PHONE_JID, name: "", pushName: "maya_waves" }]);
    expect(await collector.sync()).toEqual([]);
  });

  test("a masked or empty name re-sends nothing", async () => {
    store.addContacts([
      { jid: PHONE_JID, name: MASKED, pushName: MASKED },
      { jid: "14155550123@s.whatsapp.net", name: "" },
    ]);
    expect(await collector.sync()).toEqual([]);
  });

  test("a name for someone with no chat marks nothing", async () => {
    store.addContacts([{ jid: "14155550177@s.whatsapp.net", name: "Sarah Mendez" }]);
    expect(store.dirtyCount).toBe(0);
  });

  test("a deleted day is not brought back by a name change", async () => {
    store.markDeleted(PHONE_JID, "a1", noon("2026-11-20"));
    const afterDelete = await collector.sync();
    expect(afterDelete.map((d) => d.externalId)).toEqual([]);
    store.addContacts([{ jid: PHONE_JID, name: "Maya Reeves" }]);
    expect(Object.keys(titles(await collector.sync()))).toEqual([`${PHONE_JID}:2026-11-21`]);
  });
});

describe("chat names", () => {
  test("a nameless or masked upsert keeps the chat's real name", async () => {
    const store = new MessageStore();
    const collector = new Collector(new WhatsAppMessagesSource(store));
    store.addChats([{ jid: PHONE_JID, name: "Maya (running club)", isGroup: false }]);
    store.addChats([{ jid: PHONE_JID, name: PHONE_JID, isGroup: false }]);
    store.addChats([{ jid: PHONE_JID, name: MASKED, isGroup: false }]);
    store.addMessages([message(PHONE_JID, "a1", "2026-11-20")]);
    expect(titles(await collector.sync())).toEqual({
      [`${PHONE_JID}:2026-11-20`]: "Maya (running club) — 2026-11-20",
    });

    store.addChats([{ jid: PHONE_JID, name: "Maya Reeves", isGroup: false }]);
    store.addMessages([message(PHONE_JID, "a2", "2026-11-20")]);
    expect(titles(await collector.sync())).toEqual({
      [`${PHONE_JID}:2026-11-20`]: "Maya Reeves — 2026-11-20",
    });
  });
});
