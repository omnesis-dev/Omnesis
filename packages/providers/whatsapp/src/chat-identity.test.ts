// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One person, two chat ids: WhatsApp may deliver a one-to-one chat under a
 * phone JID or a LID, and re-sends history under one that arrived live under
 * the other. All names, numbers and ids are invented.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resolveAttachmentConfig } from "@omnesis/core";
import { MessageStore } from "./message-store.js";
import { WhatsAppMessagesSource } from "./messages.js";
import type { SyncCursor } from "@omnesis/source-sdk";
import type { StoredMessage } from "./types.js";

const PHONE = "+12025550123";
const PN = "12025550123@s.whatsapp.net";
const LID = "200000000000077@lid";
const OTHER_LID = "200000000000088@lid";
const DAY = "2026-03-02";
const NEXT_DAY = "2026-03-03";

const ts = (date: string, hour = 12): number =>
  Date.parse(`${date}T00:00:00Z`) / 1000 + hour * 3600;

function msg(id: string, chatJid: string, over: Partial<StoredMessage> = {}): StoredMessage {
  return {
    id,
    chatJid,
    senderJid: chatJid,
    senderName: "Maya Reeves",
    fromMe: false,
    timestamp: ts(DAY),
    type: "text",
    text: `text of ${id}`,
    ...over,
  };
}

const media = (over: Partial<NonNullable<StoredMessage["media"]>> = {}) => ({
  mimetype: "audio/ogg",
  isVoiceNote: true,
  fileLength: 4096,
  url: "https://mmg.whatsapp.net/x",
  directPath: "/x",
  mediaKey: "AQID",
  ...over,
});
const voice = (id: string, chatJid: string, over: Partial<StoredMessage> = {}) =>
  msg(id, chatJid, { type: "audio", text: "", media: media(), ...over });
const pdf = (id: string, chatJid: string) =>
  msg(id, chatJid, {
    type: "document",
    text: "",
    media: media({ mimetype: "application/pdf", isVoiceNote: false, filename: "plan.pdf" }),
  });

let store: MessageStore;
beforeEach(() => {
  store = new MessageStore(undefined, { mediaRetryWake: false });
});
afterEach(() => store.close());

/** Days and message ids of the next page, after acknowledging everything before it. */
function days(from: MessageStore = store): Record<string, string[]> {
  const page = from.drain();
  from.drain({ committedSeq: page.emitSeq });
  return Object.fromEntries(
    [...page.dirtyKeys].map((key) => [
      key,
      (page.messagesByKey.get(key) ?? []).map((m) => m.id).sort(),
    ]),
  );
}

describe("a message arriving under the chat's other id", () => {
  beforeEach(() => store.setLIDPhone(LID, PHONE));

  test("updates the stored message instead of adding a second one", () => {
    store.addMessages([msg("a", LID)]);
    const [filed] = store.addMessages([msg("a", PN), msg("b", PN)]);
    expect(filed).toMatchObject({ chatJid: LID, senderJid: LID, addressJid: PN });
    expect(days()).toEqual({ [`${LID}:${DAY}`]: ["a", "b"] });
    expect(store.totalMessages).toBe(2);
  });

  test("keeps a transcript already made, so the voice note is not due again", () => {
    store.addMessages([voice("v", LID)]);
    store.setTranscript(LID, "v", "lunch at noon");
    store.addMessages([voice("v", PN)]);
    expect(store.getMessageById(PN, "v")).toMatchObject({
      chatJid: LID,
      transcript: "lunch at noon",
      mediaState: "done",
    });
    expect(store.hasDueMedia()).toBe(false);
  });

  test("continues a conversation held only under the phone JID", () => {
    store.addMessages([msg("a", PN)]);
    store.addMessages([msg("b", LID, { timestamp: ts(NEXT_DAY) })]);
    expect(days()).toEqual({ [`${PN}:${DAY}`]: ["a"], [`${PN}:${NEXT_DAY}`]: ["b"] });
  });

  test("uses the id WhatsApp chose when both already hold other days", () => {
    store.close();
    store = new MessageStore();
    store.addMessages([msg("a", PN), msg("b", LID, { timestamp: ts(NEXT_DAY) })]);
    store.setLIDPhone(LID, PHONE);
    store.addMessages([msg("c", LID, { timestamp: ts("2026-03-04") })]);
    expect(Object.keys(days()).sort()).toEqual(
      [`${PN}:${DAY}`, `${LID}:${NEXT_DAY}`, `${LID}:2026-03-04`].sort(),
    );
  });

  test("edits, deletions and media outcomes reach the stored message", () => {
    store.addMessages([msg("a", LID), msg("b", LID), voice("v", LID)]);
    store.updateMessage(PN, "a", "corrected");
    store.markDeleted(PN, "b", ts(DAY));
    store.setTranscript(PN, "v", "hello");
    expect(store.getMessageById(LID, "a")).toMatchObject({ text: "corrected", edited: true });
    expect(store.getMessageById(LID, "b")?.deleted).toBe(true);
    expect(store.getMessageById(LID, "v")?.transcript).toBe("hello");
  });

  test.each([
    ["the same id", LID],
    ["the other id", PN],
  ])("history re-sent under %s undoes neither an edit nor a deletion", (_name, jid) => {
    store.addMessages([msg("a", LID), msg("b", LID)]);
    store.updateMessage(LID, "a", "corrected");
    store.markDeleted(LID, "b", ts(DAY));
    store.addMessages([msg("a", jid), msg("b", jid)]);
    expect(store.getMessageById(LID, "a")).toMatchObject({ text: "corrected", edited: true });
    expect(store.getMessageById(LID, "b")?.deleted).toBe(true);
    store.addMessages([msg("a", jid, { text: "corrected again", edited: true })]);
    expect(store.getMessageById(LID, "a")?.text).toBe("corrected again");
  });

  test("a poorer copy blanks nothing, and a richer one fills the gaps", () => {
    store.addMessages([
      msg("a", LID, { quotedId: "q", quotedText: "when?" }),
      msg("undecrypted", LID, { type: "unknown", text: "" }),
    ]);
    store.addMessages([
      msg("a", PN, { type: "system", text: "", senderName: "" }),
      { ...pdf("undecrypted", PN), senderName: "" },
    ]);
    expect(store.getMessageById(LID, "a")).toMatchObject({
      type: "text",
      text: "text of a",
      senderName: "Maya Reeves",
      quotedId: "q",
      quotedText: "when?",
    });
    expect(store.getMessageById(LID, "undecrypted")).toMatchObject({
      type: "document",
      senderName: "Maya Reeves",
      mediaState: "pending",
      media: { filename: "plan.pdf" },
      addressJid: PN,
    });
  });

  test("an imported backup counts it as already present", () => {
    store.addMessages([msg("a", LID)]);
    expect(store.importMessages([msg("a", PN), msg("b", PN)])).toEqual({ imported: 1, merged: 1 });
    expect(store.totalMessages).toBe(2);
  });

  test("a group is never refiled", () => {
    const group = "120000000000000001@g.us";
    const [filed] = store.addMessages([msg("a", group, { senderJid: LID })]);
    expect(filed).toMatchObject({ chatJid: group, senderJid: LID });
  });
});

describe("ids that must stay apart", () => {
  test("an unmapped LID", () => {
    store.addMessages([msg("a", LID), msg("a", PN)]);
    expect(Object.keys(days())).toHaveLength(2);
  });

  test("a LID given two phones", () => {
    store.setLIDPhone(LID, PHONE);
    store.setLIDPhone(LID, "+12025550188");
    store.addMessages([msg("a", LID), msg("b", PN)]);
    expect(Object.keys(days())).toHaveLength(2);
  });

  test("two LIDs on one phone, as after a number is reassigned", () => {
    store.setLIDPhone(LID, PHONE);
    store.setLIDPhone(OTHER_LID, PHONE);
    store.addMessages([msg("a", LID), msg("b", OTHER_LID), msg("c", PN)]);
    expect(Object.keys(days())).toHaveLength(3);
  });
});

describe("days already stored under both ids", () => {
  test("fold into the copy stored first once the ids are linked", () => {
    store.addMessages([msg("a", PN), msg("b", PN)]);
    store.addMessages([msg("b", LID), msg("c", LID), msg("d", LID, { timestamp: ts(NEXT_DAY) })]);
    days();
    store.setLIDPhone(LID, PHONE);
    // The emptied day drains with no messages, which the source sends as a deletion.
    expect(days()).toEqual({ [`${PN}:${DAY}`]: ["a", "b", "c"], [`${LID}:${DAY}`]: [] });
    expect(store.getMessageById(PN, "c")).toMatchObject({ senderJid: PN, addressJid: LID });
    expect(store.getMessageById(LID, "d")?.chatJid).toBe(LID);
  });

  test("keep a transcript, an edit and a deletion made on either copy", () => {
    store.addMessages([voice("v", LID), msg("e", LID), msg("x", LID)]);
    store.addMessages([voice("v", PN), msg("e", PN), msg("x", PN)]);
    store.setTranscript(PN, "v", "see you there");
    store.updateMessage(PN, "e", "corrected");
    store.markDeleted(PN, "x", ts(DAY));
    store.setLIDPhone(LID, PHONE);
    expect(store.getMessageById(LID, "v")).toMatchObject({
      transcript: "see you there",
      mediaState: "done",
    });
    expect(store.getMessageById(LID, "e")).toMatchObject({ text: "corrected", edited: true });
    expect(store.getMessageById(LID, "x")?.deleted).toBe(true);
    expect(store.hasDueMedia()).toBe(false);
  });

  test("take from the other copy what the kept one lacks", () => {
    store.addMessages([
      msg("a", LID),
      msg("undecrypted", LID, { type: "unknown", text: "" }),
      msg("notice", LID, { type: "system", text: "Message deleted" }),
    ]);
    store.addMessages([
      msg("a", PN, { senderName: "", quotedId: "q", quotedSender: PN }),
      { ...pdf("undecrypted", PN), senderName: "" },
      msg("notice", PN, { type: "system", text: "" }),
    ]);
    store.setLIDPhone(LID, PHONE);
    expect(store.getMessageById(LID, "a")).toMatchObject({
      senderName: "Maya Reeves",
      quotedId: "q",
      quotedSender: PN,
    });
    expect(store.getMessageById(LID, "undecrypted")).toMatchObject({
      type: "document",
      mediaState: "pending",
      media: { filename: "plan.pdf" },
      addressJid: PN,
    });
    expect(store.getMessageById(LID, "notice")?.text).toBe("Message deleted");
  });

  test("read an attachment again when its text went with the other day's document", () => {
    store.addMessages([msg("a", LID), pdf("p", PN)]);
    store.recordMediaOutcome(PN, "p", { kind: "extracted" });
    store.setLIDPhone(LID, PHONE);
    expect(store.getMessageById(LID, "p")?.mediaState).toBe("pending");
  });

  test("read a picture without text again, since its description went the same way", () => {
    store.addMessages([msg("a", LID), pdf("p", PN), pdf("both", LID), pdf("both", PN)]);
    store.recordMediaOutcome(PN, "p", { kind: "empty" });
    store.recordMediaOutcome(LID, "both", { kind: "terminal", error: "gone" });
    store.recordMediaOutcome(PN, "both", { kind: "empty" });
    for (const id of ["p", "both"]) {
      store.recordAttachmentDocuments(PN, DAY, id, [`${PN}:${DAY}/att/${id}`]);
    }
    store.setLIDPhone(LID, PHONE);
    expect(store.getMessageById(LID, "p")?.mediaState).toBe("pending");
    expect(store.getMessageById(LID, "both")?.mediaState).toBe("pending");
  });

  test("leave a file without text that has no document alone", () => {
    store.addMessages([msg("a", LID), pdf("p", PN), pdf("both", LID), pdf("both", PN)]);
    store.recordMediaOutcome(PN, "p", { kind: "empty" });
    store.recordMediaOutcome(LID, "both", { kind: "terminal", error: "gone" });
    store.recordMediaOutcome(PN, "both", { kind: "empty" });
    store.setLIDPhone(LID, PHONE);
    expect(store.getMessageById(LID, "p")?.mediaState).toBe("empty");
    expect(store.getMessageById(LID, "both")?.mediaState).toBe("empty");
    expect(store.hasDueMedia()).toBe(false);
  });

  test("leave an attachment read under the kept day alone", () => {
    store.addMessages([pdf("p", LID), pdf("p", PN)]);
    store.recordMediaOutcome(LID, "p", { kind: "extracted" });
    store.setLIDPhone(LID, PHONE);
    expect(store.getMessageById(LID, "p")?.mediaState).toBe("done");
  });

  test("retry unavailable media with the other copy's keys", () => {
    store.addMessages([voice("v", LID)]);
    store.recordMediaOutcome(LID, "v", { kind: "terminal", error: "gone" });
    store.addMessages([voice("v", PN, { media: media({ directPath: "/fresh" }) })]);
    store.setLIDPhone(LID, PHONE);
    expect(store.getMessageById(LID, "v")).toMatchObject({
      mediaState: "pending",
      addressJid: PN,
      media: { directPath: "/fresh" },
    });
  });

  test("a chat's own LID is offered for resolution", () => {
    store.addMessages([msg("a", LID)]);
    expect(store.collectUnmappedLidJids()).toContain(LID);
  });

  test("an archive from before this rule is merged when it opens, once", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-wa-identity-"));
    let durable = new MessageStore(dir, { mediaRetryWake: false });
    try {
      durable.addMessages([msg("a", LID), msg("a", PN), msg("b", PN)]);
      days(durable);
      durable.close();
      const db = new Database(join(dir, "store.db"));
      db.prepare("INSERT INTO lid_phone (lid, phone) VALUES (?, ?)").run(LID.split("@")[0], PHONE);
      db.prepare("DELETE FROM meta WHERE key = 'split_days_merged'").run();
      db.exec("ALTER TABLE messages DROP COLUMN address_jid");
      db.close();
      durable = new MessageStore(dir, { mediaRetryWake: false });
      const merged = { [`${LID}:${DAY}`]: ["a", "b"], [`${PN}:${DAY}`]: [] };
      expect(days(durable)).toEqual(merged);
      durable.close();
      durable = new MessageStore(dir, { mediaRetryWake: false });
      expect(days(durable)).toEqual({});
    } finally {
      durable.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the documents a sync sends", () => {
  const transcribeAudio = vi.fn(async () => ({ text: "bring the tickets" }));
  const downloadMedia = vi.fn(async () => ({ kind: "ok" as const, data: new Uint8Array([1]) }));

  function source(): WhatsAppMessagesSource {
    return new WhatsAppMessagesSource(store, "+12025550101", {
      attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
      transcribeAudio,
      downloadMedia,
    });
  }
  beforeEach(() => {
    vi.clearAllMocks();
    store.setHistorySyncState("complete");
  });

  test("history re-sent under the phone JID neither adds a day nor transcribes again", async () => {
    store.setLIDPhone(LID, PHONE);
    store.addMessages([voice("v", LID)]);
    const wa = source();
    const first = await wa.sync(null);
    expect(first.documents.map((d) => d.externalId)).toEqual([`${LID}:${DAY}`]);
    expect(transcribeAudio).toHaveBeenCalledTimes(1);

    store.addMessages([voice("v", PN)]);
    const again = await wa.sync(first.cursor as SyncCursor);
    expect(again.documents.map((d) => d.externalId)).toEqual([`${LID}:${DAY}`]);
    expect(again.documents[0].content).toContain("bring the tickets");
    expect(again.deletedExternalIds).toEqual([]);
    expect(transcribeAudio).toHaveBeenCalledTimes(1);
  });

  test("a duplicate day already sent is deleted and the kept one completed", async () => {
    store.addMessages([msg("a", LID), msg("a", PN), msg("b", PN)]);
    const wa = source();
    const first = await wa.sync(null);
    expect(first.documents).toHaveLength(2);
    store.setLIDPhone(LID, PHONE);
    const merged = await wa.sync(first.cursor as SyncCursor);
    expect(merged.documents.map((d) => d.externalId)).toEqual([`${LID}:${DAY}`]);
    expect(merged.documents[0].content).toContain("text of b");
    expect(merged.deletedExternalIds).toEqual([`${PN}:${DAY}`]);
  });

  test("a reply names its parent under the id that day is filed under", async () => {
    store.addMessages([msg("parent", PN)]);
    store.addMessages([msg("other", LID, { timestamp: ts(NEXT_DAY) })]);
    store.setLIDPhone(LID, PHONE);
    store.addMessages([msg("reply", LID, { timestamp: ts(NEXT_DAY), quotedId: "parent" })]);
    const { documents } = await source().sync(null);
    const day = documents.find((d) => d.externalId === `${LID}:${NEXT_DAY}`);
    const reply = day?.items?.items.find((item) => item.id === `${LID}:reply`);
    expect(reply?.parent).toEqual({ id: `${PN}:parent`, externalId: `${PN}:${DAY}` });
  });
});
