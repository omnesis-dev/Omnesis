// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveAttachmentConfig } from "@omnesis/core";
import { ChatFileStore, tableWrites } from "@omnesis/source-sdk";
import { fakePictures } from "@omnesis/source-sdk/testing";
import { documentItemsProblem, itemFingerprint } from "@omnesis/types";
import { isOmatelCursor, type OmatelCursor } from "./group-sync.js";
import { omatelFileReader } from "./media.js";
import { syncMessages, type MessagesSyncOptions } from "./messages.js";
import {
  addConversation,
  addMessage,
  at,
  omatelFixture,
  providerId,
  sourceId,
  type OmatelFixture,
} from "./testing/fixtures.js";
import type { AttachmentExtractFn, AudioTranscribeFn, ExtractionResult } from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";

const PEER = "+12025550141";
const OTHER = "+12025550142";
const DAY = `sms:${PEER}:2026-03-04`;

const textOf = (data: Uint8Array) => new TextDecoder().decode(data);
/** Reads a file's bytes back as its text; an empty file holds none. */
const readText: AttachmentExtractFn = (data) => {
  const text = textOf(data);
  return Promise.resolve({
    text,
    truncated: false,
    ...(text ? {} : { noText: true }),
  } as ExtractionResult);
};

let fx: OmatelFixture;
let clock: number;
let downloads: string[];
beforeEach(() => {
  fx = omatelFixture();
  clock = Date.parse("2026-03-10T12:00:00.000Z");
  downloads = [];
});
afterEach(() => fx.cleanup());

interface Reads {
  transcribeAudio?: AudioTranscribeFn;
  extractAttachment?: AttachmentExtractFn;
  pictures?: SourcePictures;
}

/** A collector's life: its own store of what was read, kept between syncs. */
function phone(reads: Reads = {}, over: Partial<MessagesSyncOptions> = {}) {
  const store = new ChatFileStore("omatel-messages");
  const seen =
    <A extends unknown[], R>(fn: (data: Uint8Array, ...rest: A) => R) =>
    (data: Uint8Array, ...rest: A): R => {
      downloads.push(textOf(data));
      return fn(data, ...rest);
    };
  const reader = omatelFileReader({
    store,
    sourceId,
    attachmentConfig: resolveAttachmentConfig({}, { defaultEnabled: true }),
    transcribeAudio: seen(
      reads.transcribeAudio ?? ((data) => Promise.resolve({ text: textOf(data) })),
    ),
    extractAttachment: seen(reads.extractAttachment ?? readText),
    ...(reads.pictures ? { pictures: reads.pictures } : {}),
    now: () => clock,
  });
  const options: MessagesSyncOptions = {
    dataDir: fx.dir,
    sourceId,
    providerId,
    media: { reader, store, now: () => clock },
    ...over,
  };
  const page = (cursor: OmatelCursor | null, run?: Parameters<typeof syncMessages>[2]) =>
    syncMessages(cursor, options, run);
  /** Pages until the cycle ends, and what the gateway then holds of them. */
  const cycle = async (
    cursor: OmatelCursor | null,
    held = new Map<string, DocumentInput>(),
  ): Promise<{
    pages: Awaited<ReturnType<typeof page>>[];
    cursor: OmatelCursor;
    held: Map<string, DocumentInput>;
  }> => {
    const pages = [];
    let next = cursor;
    for (let i = 0; i < 50; i++) {
      const result = await page(next);
      pages.push(result);
      for (const doc of result.documents ?? []) held.set(doc.externalId, doc);
      for (const id of result.deletedExternalIds ?? []) held.delete(id);
      next = result.cursor;
      expect(isOmatelCursor(next)).toBe(true);
      if (!result.hasMore) return { pages, cursor: next!, held };
    }
    throw new Error("the cycle did not end");
  };
  return { page, cycle, store };
}

function attach(
  message: number,
  name: string,
  content: string,
  mime: string,
  size = content.length,
): string {
  const file = `parts/folder-${message}/${name}`;
  mkdirSync(dirname(join(fx.dir, file)), { recursive: true });
  writeFileSync(join(fx.dir, file), content);
  fx.messages()
    .prepare("INSERT INTO parts (message_id, mime, file, size) VALUES (?, ?, ?, ?)")
    .run(message, mime, file, size);
  return file;
}

function mms(
  conversation: number,
  body: string,
  when: string,
  direction: "in" | "out" = "in",
): number {
  return addMessage(fx.messages(), conversation, {
    direction,
    body,
    at: at(when),
    transport: "mms",
  });
}

const children = (held: Map<string, DocumentInput>) =>
  [...held.values()].filter((doc) => doc.metadata.documentType === "attachment");

describe("the attachments of messages", () => {
  it("writes every conversation first, then reads the files of an import, newest first", async () => {
    const c = addConversation(fx.messages(), PEER, "maya");
    attach(mms(c, "", "2026-03-04T09:00"), "old.pdf", "the older plan", "application/pdf");
    attach(mms(c, "", "2026-03-05T09:00"), "new.pdf", "the newer plan", "application/pdf");
    const { cycle } = phone({}, { filesPerPage: 1 });

    const { pages, held, cursor } = await cycle(null);

    expect(pages[0]!.documents!.map((d) => d.externalId)).toEqual([DAY, `sms:${PEER}:2026-03-05`]);
    expect(downloads).toEqual(["the newer plan", "the older plan"]);
    expect(children(held).map((d) => d.content)).toEqual([
      expect.stringContaining("the newer plan"),
      expect.stringContaining("the older plan"),
    ]);
    // Rows go out once, and only the last page names what the store holds.
    expect(pages.map((p) => tableWrites(p.analytics)[0]?.records?.length ?? 0)).toEqual(
      pages.map((_, index) => (index === 0 ? 2 : 0)),
    );
    expect(pages.map((p) => tableWrites(p.analytics)[0]?.presentKeys !== undefined)).toEqual(
      pages.map((_, index) => index === pages.length - 1),
    );
    expect(cursor.files).toBeUndefined();

    const idle = await cycle(cursor);
    expect(idle.pages).toHaveLength(1);
    expect(idle.pages[0]!.documents).toEqual([]);
    expect(downloads).toHaveLength(2);
  });

  it("puts what a recording says in the conversation, as its sender's words", async () => {
    const c = addConversation(fx.messages(), PEER, "maya");
    attach(mms(c, "", "2026-03-04T09:00"), "note.amr", "meet at the bridge", "audio/amr");
    attach(mms(c, "listen", "2026-03-04T09:05", "out"), "song.amr", "la la", "audio/amr");
    const speakers: unknown[] = [];
    const { cycle } = phone({
      transcribeAudio: (data, _mime, opts) => {
        speakers.push(opts?.context?.speaker);
        return Promise.resolve({ text: textOf(data) });
      },
    });

    const doc = (await cycle(null)).held.get(DAY)!;

    expect(doc.content).toBe(
      [
        "**09:00** maya: [Audio: note.amr] meet at the bridge",
        "**09:05** You: listen",
        "[Audio: song.amr] la la",
      ].join("\n"),
    );
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    const [note, song] = doc.items!.items;
    expect(doc.content.slice(note!.textStart, note!.textEnd)).toBe("meet at the bridge");
    expect(note!.transcribed).toBe(true);
    expect(doc.content.slice(song!.textStart, song!.textEnd)).toBe("listen");
    expect(song!.fingerprint).toBe(itemFingerprint("listen\nla la"));
    expect(speakers).toEqual([{ identifiers: [{ kind: "phone", value: PEER }] }, { isSelf: true }]);
  });

  it("says why a recording has no words, and hears it once it can", async () => {
    const c = addConversation(fx.messages(), PEER);
    attach(mms(c, "", "2026-03-04T09:00"), "note.amr", "hello", "audio/amr");
    let ready = false;
    const { cycle } = phone({
      transcribeAudio: (data) => Promise.resolve(ready ? { text: textOf(data) } : null),
    });

    const first = await cycle(null);
    expect(first.held.get(DAY)!.content).toBe(
      `**09:00** ${PEER}: [Audio: note.amr — no transcriber available]`,
    );
    expect(first.pages.at(-1)!.issues).toHaveLength(1);

    ready = true;
    clock += 24 * 60 * 60_000;
    const second = await cycle(first.cursor, first.held);
    expect(second.held.get(DAY)!.content).toBe(`**09:00** ${PEER}: [Audio: note.amr] hello`);
    expect(second.pages.at(-1)!.issues).toEqual([]);
  });

  it("reads the file of a new message with its message, and no file twice", async () => {
    const c = addConversation(fx.messages(), PEER);
    attach(mms(c, "", "2026-03-04T09:00"), "a.pdf", "first", "application/pdf");
    const { cycle } = phone();
    const first = await cycle(null);

    attach(mms(c, "and this", "2026-03-04T10:00"), "b.pdf", "second", "application/pdf");
    const second = await cycle(first.cursor, first.held);

    expect(second.pages).toHaveLength(1);
    expect(children(second.held).map((d) => d.content)).toEqual([
      expect.stringContaining("first"),
      expect.stringContaining("second"),
    ]);
    expect(downloads).toEqual(["first", "second"]);
  });

  it("renders a day again when the page that read its files was lost", async () => {
    const c = addConversation(fx.messages(), PEER);
    attach(mms(c, "", "2026-03-04T09:00"), "a.pdf", "the plan", "application/pdf");
    const { page, cycle } = phone();
    const imported = await page(null);
    expect(imported.cursor!.files!.reading).toEqual([`${PEER}:2026-03-04`]);
    // Read, and never committed.
    expect(
      children(new Map((await page(imported.cursor)).documents!.map((d) => [d.externalId, d]))),
    ).toHaveLength(1);

    const { held } = await cycle(imported.cursor);

    expect(children(held)).toHaveLength(1);
    expect(downloads).toEqual(["the plan"]);
  });

  it("removes the document of a deleted message's file, and keeps its neighbours'", async () => {
    const db = fx.messages();
    const c = addConversation(db, PEER);
    const gone = mms(c, "", "2026-03-04T09:00");
    attach(gone, "a.pdf", "first", "application/pdf");
    attach(mms(c, "", "2026-03-04T10:00"), "b.pdf", "second", "application/pdf");
    const { cycle } = phone();
    const first = await cycle(null);
    expect(children(first.held)).toHaveLength(2);

    db.prepare("DELETE FROM parts WHERE message_id = ?").run(gone);
    db.prepare("DELETE FROM messages WHERE id = ?").run(gone);
    const second = await cycle(first.cursor, first.held);

    expect(children(second.held).map((d) => d.content)).toEqual([
      expect.stringContaining("second"),
    ]);
  });

  it("forgets the files of a conversation that was deleted", async () => {
    const db = fx.messages();
    const c = addConversation(db, PEER);
    addMessage(db, addConversation(db, OTHER), {
      direction: "in",
      body: "hi",
      at: at("2026-03-04T08:00"),
    });
    const file = attach(mms(c, "", "2026-03-04T09:00"), "a.pdf", "first", "application/pdf");
    rmSync(join(fx.dir, file));
    const { cycle, store } = phone();
    const first = await cycle(null);
    expect(store.counts().filesPending).toBe(1);

    db.prepare("DELETE FROM conversations WHERE id = ?").run(c);
    const second = await cycle(first.cursor, first.held);

    expect(second.pages[0]!.deletedExternalIds).toEqual([DAY]);
    expect(store.counts().filesPending).toBe(0);
  });

  it("reads the files of history an earlier build indexed without them", async () => {
    const c = addConversation(fx.messages(), PEER);
    attach(mms(c, "", "2026-03-04T09:00"), "a.pdf", "the plan", "application/pdf");
    const before = (await phone().page(null)).cursor!;
    downloads = [];

    const { pages, held } = await phone().cycle({ render: 2, groups: before.groups });

    expect(pages[0]!.documents!.map((d) => d.externalId)).toEqual([DAY]);
    expect(children(held)).toHaveLength(1);
  });

  it("stops at the files one cycle may read and goes on in the next", async () => {
    const c = addConversation(fx.messages(), PEER);
    for (let day = 1; day <= 5; day++)
      attach(mms(c, "", `2026-03-0${day}T09:00`), "a.pdf", `plan ${day}`, "application/pdf");
    const { cycle } = phone({}, { filesPerPage: 1, filesPerCycle: 2 });

    const first = await cycle(null);
    expect(downloads).toEqual(["plan 5", "plan 4"]);
    const second = await cycle(first.cursor);
    expect(downloads).toEqual(["plan 5", "plan 4", "plan 3", "plan 2"]);
    await cycle(second.cursor);
    expect(downloads).toHaveLength(5);
  });

  it("leaves files for the next cycle when the run is about to be cut off", async () => {
    const c = addConversation(fx.messages(), PEER);
    attach(mms(c, "", "2026-03-04T09:00"), "a.pdf", "the plan", "application/pdf");
    const { page } = phone();

    const first = await page(null, {
      run: { id: "r", reason: "scheduled", start: "resume", page: 0, deadline: Date.now() + 1000 },
    });

    expect(first.hasMore).toBe(false);
    expect(first.documents).toHaveLength(1);
    expect(downloads).toEqual([]);
  });

  it("finds a picture without text by who sent it and when", async () => {
    const c = addConversation(fx.messages(), PEER, "maya");
    attach(mms(c, "", "2026-03-04T09:00"), "IMG_1.jpg", "", "image/jpeg");
    const { cycle } = phone({ pictures: fakePictures() });

    const { held } = await cycle(null);

    expect(children(held)[0]!.content).toContain("Photo sent by maya on 2026-03-04 at 09:00");
  });

  it("only names attachments when nothing on this device can read them", async () => {
    const c = addConversation(fx.messages(), PEER);
    attach(mms(c, "", "2026-03-04T09:00"), "note.amr", "hello", "audio/amr");

    const page = await syncMessages(null, { dataDir: fx.dir, sourceId, providerId });

    expect(page.hasMore).toBe(false);
    expect(page.documents!.map((d) => d.content)).toEqual([`**09:00** ${PEER}: [Audio: note.amr]`]);
  });

  describe("a path in the store", () => {
    async function readingOf(file: string) {
      const c = addConversation(fx.messages(), PEER);
      const id = mms(c, "", "2026-03-04T09:00");
      fx.messages()
        .prepare("INSERT INTO parts (message_id, mime, file, size) VALUES (?, ?, ?, 0)")
        .run(id, "application/pdf", file);
      const { cycle, store } = phone();
      const { held, pages } = await cycle(null);
      expect(children(held)).toEqual([]);
      expect(downloads).toEqual([]);
      return { pending: store.counts().filesPending, issues: pages.at(-1)!.issues };
    }

    it("is not followed outside the attachments folder", async () => {
      mkdirSync(join(fx.dir, "parts"));
      writeFileSync(join(fx.dir, "secret.pdf"), "private");
      expect((await readingOf("parts/../secret.pdf")).pending).toBe(0);
    });

    it("is not followed when absolute", async () => {
      mkdirSync(join(fx.dir, "parts"));
      writeFileSync(join(fx.dir, "secret.pdf"), "private");
      expect((await readingOf(join(fx.dir, "secret.pdf"))).pending).toBe(0);
    });

    it.skipIf(process.platform === "win32")("is not followed through a link", async () => {
      mkdirSync(join(fx.dir, "parts"));
      writeFileSync(join(fx.dir, "secret.pdf"), "private");
      symlinkSync(join(fx.dir, "secret.pdf"), join(fx.dir, "parts", "a.pdf"));
      expect((await readingOf("parts/a.pdf")).pending).toBe(0);
    });

    it("is tried again later when its file is missing", async () => {
      expect((await readingOf("parts/x/a.pdf")).pending).toBe(1);
    });

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "is reported when the collector may not open it",
      async () => {
        mkdirSync(join(fx.dir, "parts"));
        writeFileSync(join(fx.dir, "parts", "a.pdf"), "x");
        chmodSync(join(fx.dir, "parts", "a.pdf"), 0o000);
        const { pending, issues } = await readingOf("parts/a.pdf");
        expect(pending).toBe(1);
        expect(issues).toEqual([expect.objectContaining({ code: "omatel-files-refused" })]);
      },
    );
  });
});
