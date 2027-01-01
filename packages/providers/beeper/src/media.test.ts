// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AudioUnreadableError, resolveAttachmentConfig } from "@omnesis/core";
import { ChatFileStore } from "@omnesis/source-sdk";
import { fakePictures } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId } from "@omnesis/types";
import { BeeperClient } from "./client.js";
import { MemoryTokens } from "./credentials.js";
import { beeperFileReader } from "./media.js";
import { BeeperSource } from "./source.js";
import { FakeBeeper, LINKEDIN_ACCOUNT, MAYA, msg } from "./testing/fake-beeper.js";
import { DEFAULT_TUNING } from "./types.js";
import type { AttachmentExtractFn, AudioTranscribeFn, ExtractionResult } from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput, SyncIssue } from "@omnesis/types";
import type { BeeperCursor } from "./state.js";
import type { BeeperTuning } from "./types.js";

const CHAT = "!li-maya:beeper.example";
const DAY = `${CHAT}:2026-03-08`;
const MINUTE = 60_000;

const bytes = (text: string) => new TextEncoder().encode(text);
const textOf = (data: Uint8Array) => new TextDecoder().decode(data);

const extracted = (text: string, extra: Partial<ExtractionResult> = {}): ExtractionResult =>
  ({ text, truncated: false, ...extra }) as ExtractionResult;

/** Reads a file's bytes back as its text; an empty file holds none. */
const readText: AttachmentExtractFn = (data) => {
  const text = textOf(data);
  return Promise.resolve(extracted(text, text ? {} : { noText: true }));
};
const hear: AudioTranscribeFn = (data) => Promise.resolve({ text: textOf(data) });

interface Setup {
  transcribeAudio?: AudioTranscribeFn;
  extractAttachment?: AttachmentExtractFn;
  pictures?: SourcePictures;
  extractAttachments?: boolean;
  includeVideoTypes?: boolean;
  tuning?: Partial<BeeperTuning>;
  dataCutoff?: string;
  downloadTimeoutMs?: number;
  disk?: { stateDir: string; configDir: string };
}

function setup(fake: FakeBeeper, opts: Setup = {}) {
  const clock = { now: Date.parse("2026-03-10T12:00:00.000Z") };
  const token = fake.issueToken();
  const make = (over: Setup = {}): BeeperSource => {
    const o = { transcribeAudio: hear, extractAttachment: readText, ...opts, ...over };
    const client = new BeeperClient(new MemoryTokens({ accessToken: token }), {
      fetchImpl: fake.fetch,
    });
    const store = new ChatFileStore("beeper", o.disk);
    const sourceId = SourceId("beeper:linkedin");
    return new BeeperSource({
      client,
      providerId: ProviderId("beeper:linkedin"),
      sourceId,
      account: LINKEDIN_ACCOUNT.accountID,
      now: () => clock.now,
      tuning: o.tuning,
      ...(o.dataCutoff ? { dataCutoff: o.dataCutoff } : {}),
      media: {
        store,
        reader: beeperFileReader({
          store,
          sourceId,
          attachmentConfig: resolveAttachmentConfig(
            o.extractAttachments === undefined ? {} : { extractAttachments: o.extractAttachments },
            { defaultEnabled: true, includeVideoTypes: o.includeVideoTypes },
          ),
          transcribeAudio: o.transcribeAudio,
          extractAttachment: o.extractAttachment,
          pictures: o.pictures,
          now: () => clock.now,
          downloadTimeoutMs: o.downloadTimeoutMs ?? DEFAULT_TUNING.downloadTimeoutMs,
        }),
      },
    });
  };
  return { clock, make, src: make() };
}

function chatWith(...messages: ReturnType<typeof msg>[]): FakeBeeper {
  const fake = new FakeBeeper();
  fake.accounts = [LINKEDIN_ACCOUNT];
  fake.addChat({
    id: CHAT,
    accountID: LINKEDIN_ACCOUNT.accountID,
    participants: [LINKEDIN_ACCOUNT.user, MAYA],
    messages,
  });
  return fake;
}

const MXC = "mxc://beeper.example/";
/** An attachment as Beeper lists it, whose file it serves. */
function file(fake: FakeBeeper, name: string, content: string, extra: object = {}) {
  fake.files.set(MXC + name, bytes(content));
  return { type: "img", id: MXC + name, fileName: name, mimeType: "image/jpeg", ...extra };
}
const voice = (fake: FakeBeeper, name: string, content: string, extra: object = {}) =>
  file(fake, name, content, {
    type: "audio",
    isVoiceNote: true,
    fileName: undefined,
    mimeType: "audio/ogg",
    duration: 12,
    ...extra,
  });

interface Cycle {
  /** The last version of each document. */
  docs: Map<string, DocumentInput>;
  deleted: string[];
  issues: SyncIssue[];
  cursor: BeeperCursor;
  pages: number;
}

async function cycle(src: BeeperSource, start: BeeperCursor | null): Promise<Cycle> {
  const docs = new Map<string, DocumentInput>();
  const deleted: string[] = [];
  let cursor = start;
  for (let pages = 1; pages <= 300; pages++) {
    const page = await src.sync(cursor);
    for (const doc of page.documents) docs.set(doc.externalId, doc);
    deleted.push(...(page.deletedExternalIds ?? []));
    cursor = page.cursor;
    if (!page.hasMore) return { docs, deleted, issues: page.issues ?? [], cursor, pages };
  }
  throw new Error("the cycle never finished");
}

const attachments = (docs: Map<string, DocumentInput>) =>
  [...docs.values()].filter((doc) => doc.metadata.documentType === "attachment");
const downloads = (fake: FakeBeeper) =>
  fake.requests.filter((r) => r.path === "/v1/assets/serve").map((r) => r.query.url);

describe("Beeper voice notes", () => {
  test("a voice note becomes the words of its message, downloaded once", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:00:00.000Z", ""));
    const [message] = fake.chats.get(CHAT)!.messages;
    message!.attachments = [voice(fake, "note", "Bring the blue rope.")];
    const { src } = setup(fake);
    const first = await cycle(src, null);
    const day = first.docs.get(DAY)!;
    expect(day.content).toContain("[voice note 0:12] Bring the blue rope.");
    expect(day.items!.items[0]!.transcribed).toBe(true);
    expect(attachments(first.docs)).toEqual([]);
    expect(first.issues).toEqual([]);

    fake.chats.get(CHAT)!.messages.push(msg("self", "2026-03-08T09:00:00.000Z", "Will do."));
    const second = await cycle(src, first.cursor);
    expect(second.docs.get(DAY)!.content).toContain("Bring the blue rope.");
    expect(downloads(fake)).toEqual([`${MXC}note`]);
  });

  test("a voice note Beeper transcribed is not downloaded", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:00:00.000Z", ""));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [
      voice(fake, "note", "ours", { transcription: { transcription: "Beeper's words" } }),
    ];
    const { docs } = await cycle(setup(fake).src, null);
    expect(docs.get(DAY)!.content).toContain("[voice note 0:12] Beeper's words");
    expect(downloads(fake)).toEqual([]);
  });

  test("without a transcriber it says so, and is transcribed once there is one", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:00:00.000Z", ""));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [voice(fake, "note", "Hello again.")];
    const transcribeAudio = vi.fn<AudioTranscribeFn>(() => Promise.resolve(null));
    const { src, clock } = setup(fake, { transcribeAudio });
    const first = await cycle(src, null);
    expect(first.docs.get(DAY)!.content).toContain("[voice note 0:12 — no transcriber available]");
    expect(first.issues).toMatchObject([{ code: "transcription-awaiting", severity: "warning" }]);

    // Not tried again before its pause is over.
    transcribeAudio.mockImplementation(hear);
    expect((await cycle(src, first.cursor)).docs.size).toBe(0);
    clock.now += 5 * MINUTE;
    const later = await cycle(src, first.cursor);
    expect(later.docs.get(DAY)!.content).toContain("Hello again.");
    expect(later.issues).toEqual([]);
  });

  test("audio that cannot be decoded is not sent again", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:00:00.000Z", ""));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [voice(fake, "note", "x")];
    const transcribeAudio = vi.fn<AudioTranscribeFn>(() =>
      Promise.reject(new AudioUnreadableError()),
    );
    const { src, clock } = setup(fake, { transcribeAudio });
    const first = await cycle(src, null);
    expect(first.docs.get(DAY)!.content).toContain("audio could not be decoded");
    clock.now += 48 * 60 * MINUTE;
    await cycle(src, first.cursor);
    expect(transcribeAudio).toHaveBeenCalledTimes(1);
  });
});

describe("Beeper files", () => {
  test("a picture with text and a document each become an attachment of their day", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:15:00.000Z", "Both here"));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [
      file(fake, "sign.jpg", "TRAIL CLOSED"),
      file(fake, "plan.pdf", "The plan.", { type: "unknown", mimeType: "application/pdf" }),
      file(fake, "clip.mp4", "…", { type: "video", mimeType: "video/mp4" }),
      file(fake, "wave.webp", "…", { isSticker: true, mimeType: "image/webp" }),
    ];
    const { docs } = await cycle(setup(fake).src, null);
    const day = docs.get(DAY)!;
    expect(attachments(docs).map((d) => [d.title, d.content, d.sourceCreatedAt])).toEqual([
      ["sign.jpg", "TRAIL CLOSED", "2026-03-08T08:15:00.000Z"],
      ["plan.pdf", "The plan.", "2026-03-08T08:15:00.000Z"],
    ]);
    for (const doc of attachments(docs)) {
      expect(doc.externalId.startsWith(`${DAY}/att/`)).toBe(true);
      expect(doc.metadata.extra?.parentExternalId).toBe(DAY);
    }
    expect(day.metadata.extra?.attachments).toMatchObject([
      { filename: "sign.jpg", extracted: true },
      { filename: "plan.pdf", extracted: true },
      { filename: "clip.mp4", extracted: false, reason: "type-excluded" },
    ]);
    // A kind Omnesis cannot read is never downloaded, nor is a sticker.
    expect(downloads(fake).sort()).toEqual([`${MXC}plan.pdf`, `${MXC}sign.jpg`]);
  });

  test("a picture without text is handed over and described, and keeps its document", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:15:00.000Z", ""));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [file(fake, "ridge.jpg", "")];
    const pictures = fakePictures();
    const { src, make } = setup(fake, { pictures });
    const first = await cycle(src, null);
    const [picture] = attachments(first.docs);
    expect(pictures.considered).toMatchObject([
      { externalId: picture!.externalId, mimeType: "image/jpeg", read: "no-text" },
    ]);
    expect(picture!.content).toBe("Photo sent by Maya on 2026-03-08 at 08:15");
    expect(picture!.metadata.contentState).toBe("description");

    fake.chats.get(CHAT)!.messages.push(msg("self", "2026-03-08T09:00:00.000Z", "Lovely."));
    const second = await cycle(src, first.cursor);
    expect(attachments(second.docs).map((d) => d.externalId)).toEqual([picture!.externalId]);
    expect(second.deleted).toEqual([]);

    // One the host turns down, or a host that keeps none, gets no document.
    expect(attachments((await cycle(make({ pictures: undefined }), null)).docs)).toEqual([]);
    const none = fakePictures(() => false);
    expect(attachments((await cycle(make({ pictures: none }), null)).docs)).toEqual([]);
  });

  test("a video is downloaded and described only while previews of it are saved", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:15:00.000Z", "Look"));
    const clip = { type: "video", fileName: undefined, mimeType: undefined };
    fake.chats.get(CHAT)!.messages[0]!.attachments = [file(fake, "clip", "", clip)];
    const pictures = fakePictures();
    const { src, make } = setup(fake, { pictures });
    expect(attachments((await cycle(src, null)).docs)).toEqual([]);
    expect(downloads(fake)).toEqual([]);

    const saving = make({ includeVideoTypes: true });
    const first = await cycle(saving, null);
    const [video] = attachments(first.docs);
    expect(video).toMatchObject({
      title: "video.mp4",
      content: "Video sent by Maya on 2026-03-08 at 08:15",
    });
    expect(pictures.considered).toMatchObject([
      { externalId: video!.externalId, mimeType: "video/mp4", read: "no-text" },
    ]);

    fake.chats.get(CHAT)!.messages.push(msg("self", "2026-03-08T09:00:00.000Z", "Lovely."));
    const second = await cycle(saving, first.cursor);
    expect(attachments(second.docs).map((d) => d.externalId)).toEqual([video!.externalId]);
    expect(second.deleted).toEqual([]);
    expect(downloads(fake)).toEqual([`${MXC}clip`]);
  });

  test("a size Beeper left out is no reason to skip a file; one too large is", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:15:00.000Z", ""));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [
      file(fake, "a.jpg", "unsized"),
      file(fake, "b.jpg", "huge", { fileSize: 900_000_000 }),
    ];
    const { docs } = await cycle(setup(fake).src, null);
    expect(attachments(docs).map((d) => d.content)).toEqual(["unsized"]);
    expect(downloads(fake)).toEqual([`${MXC}a.jpg`]);
  });

  test("only Beeper's own addresses are asked for, never a web address", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:15:00.000Z", "Look"));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [
      { type: "img", id: "https://tracker.example/x.jpg", srcURL: "https://tracker.example/x.jpg" },
      { type: "img", srcURL: "file:///tmp/example.jpg" },
    ];
    fake.files.set("file:///tmp/example.jpg", bytes("local"));
    const { docs } = await cycle(setup(fake).src, null);
    expect(downloads(fake)).toEqual(["file:///tmp/example.jpg"]);
    expect(attachments(docs).map((d) => d.content)).toEqual(["local"]);
  });

  test("a failed download is retried on a pause, and one that is gone is not", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:15:00.000Z", "Two"));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [
      file(fake, "a.jpg", "first"),
      file(fake, "b.jpg", "second"),
    ];
    fake.fileStatus.set(`${MXC}a.jpg`, 502);
    fake.files.delete(`${MXC}b.jpg`);
    const { src, clock } = setup(fake);
    const first = await cycle(src, null);
    expect(attachments(first.docs)).toEqual([]);
    fake.fileStatus.clear();
    clock.now += 5 * MINUTE;
    const second = await cycle(src, first.cursor);
    expect(attachments(second.docs).map((d) => d.content)).toEqual(["first"]);
    expect(downloads(fake).filter((url) => url === `${MXC}b.jpg`)).toHaveLength(1);
  });

  test("files Beeper refuses to hand over are reported with a remedy", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:15:00.000Z", "One"));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [file(fake, "a.jpg", "text")];
    fake.fileStatus.set(`${MXC}a.jpg`, 403);
    const { issues, docs } = await cycle(setup(fake).src, null);
    expect(docs.get(DAY)!.content).toContain("One");
    expect(issues).toMatchObject([
      { code: "beeper-files-refused", kind: "permission", count: 1, remediation: {} },
    ]);
  });

  test("a rate limit ends the cycle's downloads", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:15:00.000Z", "Many"));
    fake.chats.get(CHAT)!.messages[0]!.attachments = ["a", "b", "c"].map((name) => {
      fake.fileStatus.set(`${MXC}${name}.jpg`, 429);
      return file(fake, `${name}.jpg`, name);
    });
    await cycle(setup(fake).src, null);
    expect(downloads(fake)).toHaveLength(1);
  });

  test("a deleted message takes its file's document with it; one no longer listed does not", async () => {
    const fake = chatWith(
      msg(MAYA, "2026-03-08T08:00:00.000Z", "First"),
      msg(MAYA, "2026-03-08T08:01:00.000Z", "Second"),
      msg(MAYA, "2026-03-08T08:02:00.000Z", "Third"),
    );
    const messages = fake.chats.get(CHAT)!.messages;
    messages[0]!.attachments = [file(fake, "a.jpg", "aaa")];
    messages[1]!.attachments = [file(fake, "b.jpg", "bbb")];
    const { src } = setup(fake);
    const first = await cycle(src, null);
    const idOf = (content: string) =>
      attachments(first.docs).find((d) => d.content === content)!.externalId;

    messages[0]!.isDeleted = true;
    messages.splice(1, 1);
    messages.push(msg(MAYA, "2026-03-08T09:00:00.000Z", "Fourth"));
    const second = await cycle(src, first.cursor);
    expect(second.deleted).toEqual([idOf("aaa")]);
    expect(attachments(second.docs)).toEqual([]);
  });
});

describe("Beeper files: pacing and progress", () => {
  /** `count` pictures, one a day back from 8 March. */
  function album(count: number): FakeBeeper {
    const fake = chatWith();
    for (let i = 0; i < count; i++) {
      const at = new Date(Date.UTC(2026, 2, 8 - i, 8)).toISOString();
      const message = msg(MAYA, at, `Photo ${i}`);
      message.attachments = [file(fake, `p${i}.jpg`, `text ${i}`)];
      fake.chats.get(CHAT)!.messages.push(message);
    }
    return fake;
  }

  test("text is delivered before any file is downloaded, then files newest first", async () => {
    const fake = album(3);
    const { src } = setup(fake, { tuning: { filesPerCall: 1 } });
    let page = await src.sync(null);
    while (page.documents.length === 0) page = await src.sync(page.cursor);
    expect(page.documents).toHaveLength(3);
    expect(downloads(fake)).toEqual([]);
    const rest = await cycle(src, page.cursor);
    expect(downloads(fake)).toEqual([0, 1, 2].map((i) => `${MXC}p${i}.jpg`));
    expect(attachments(rest.docs)).toHaveLength(3);
    // The chat is read again once for its files, not once per file.
    expect(fake.requests.filter((r) => r.path.endsWith("/messages"))).toHaveLength(2);
  });

  test("a cycle reads its share and later cycles the rest, with new messages in between", async () => {
    const fake = album(5);
    const { src } = setup(fake, { tuning: { filesPerCall: 1, filesPerCycle: 2 } });
    const first = await cycle(src, null);
    expect(attachments(first.docs)).toHaveLength(2);
    fake.chats.get(CHAT)!.messages.push(msg(MAYA, "2026-03-09T08:00:00.000Z", "News"));
    const second = await cycle(src, first.cursor);
    expect(second.docs.has(`${CHAT}:2026-03-09`)).toBe(true);
    const third = await cycle(src, second.cursor);
    expect(
      new Set([first, second, third].flatMap((c) => attachments(c.docs)).map((d) => d.externalId))
        .size,
    ).toBe(5);
    const settled = await cycle(src, third.cursor);
    expect(settled.docs.size).toBe(0);
  });

  test("a page that never reached the gateway is rendered again without a new download", async () => {
    const fake = album(1);
    const { src } = setup(fake);
    let cursor = (await src.sync(null)).cursor;
    while (!cursor.pass?.filesOf) cursor = (await src.sync(cursor)).cursor;
    const lost = await src.sync(cursor);
    const again = await src.sync(cursor);
    expect(attachments(new Map(lost.documents.map((d) => [d.externalId, d])))).toHaveLength(1);
    expect(again.documents).toEqual(lost.documents);
    expect(downloads(fake)).toHaveLength(1);
  });

  test("days indexed before files were read are walked once more, and only once", async () => {
    const fake = album(3);
    const off: Setup = { transcribeAudio: undefined, extractAttachment: undefined };
    const { make } = setup(fake);
    const before = await cycle(make(off), null);
    expect(attachments(before.docs)).toEqual([]);
    expect(before.docs.get(DAY)!.metadata.extra?.attachments).toBeUndefined();
    const src = make();
    const after = await cycle(src, before.cursor);
    expect(attachments(after.docs)).toHaveLength(3);
    fake.requests.length = 0;
    expect((await cycle(src, after.cursor)).docs.size).toBe(0);
    expect(fake.requests.some((r) => r.path.endsWith("/messages"))).toBe(false);
  });

  test("a network that is not connected is walked for its files only once too", async () => {
    const fake = album(3);
    const { make } = setup(fake);
    const before = await cycle(
      make({ transcribeAudio: undefined, extractAttachment: undefined }),
      null,
    );
    fake.accounts = [{ ...LINKEDIN_ACCOUNT, status: "needs-attention" }];
    const src = make();
    const after = await cycle(src, before.cursor);
    expect(attachments(after.docs)).toHaveLength(3);
    fake.requests.length = 0;
    await cycle(src, after.cursor);
    expect(fake.requests.some((r) => r.path.endsWith("/messages"))).toBe(false);
  });

  test("reading switched off with files still waiting ends the cycle, and stops asking", async () => {
    const fake = album(4);
    const { make, clock } = setup(fake, { tuning: { filesPerCall: 1, filesPerCycle: 1 } });
    const root = mkdtempSync(join(tmpdir(), "omnesis-beeper-media-"));
    dirs.push(root);
    const disk = { stateDir: join(root, "beeper", "linkedin"), configDir: root };
    const first = await cycle(make({ disk }), null);
    const before = downloads(fake).length;
    const off = make({ disk, extractAttachments: false, tuning: {} });
    const second = await cycle(off, first.cursor);
    expect(second.pages).toBeLessThan(20);
    expect(second.deleted).toEqual([]);
    expect(downloads(fake)).toHaveLength(before);
    clock.now += MINUTE;
    expect((await cycle(off, second.cursor)).pages).toBeLessThan(second.pages);
  });

  test("nothing before the data cutoff is downloaded", async () => {
    const fake = album(4);
    const { src } = setup(fake, { dataCutoff: "2026-03-07T00:00:00.000Z" });
    await cycle(src, null);
    expect(downloads(fake).sort()).toEqual([`${MXC}p0.jpg`, `${MXC}p1.jpg`]);
  });

  test("a resync reads every file again, and keeps the text of one that is gone", async () => {
    const fake = album(2);
    const { src } = setup(fake);
    await cycle(src, null);
    fake.files.set(`${MXC}p0.jpg`, bytes("better"));
    fake.files.delete(`${MXC}p1.jpg`);
    const again = await cycle(src, null);
    expect(
      attachments(again.docs)
        .map((d) => d.content)
        .sort(),
    ).toEqual(["better", "text 1"]);
    expect(downloads(fake)).toHaveLength(4);
  });
});

describe("Beeper files: nothing read is lost or repeated", () => {
  test("a run cut off part-way through a day keeps what it had transcribed", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:00:00.000Z", "Listen"));
    fake.chats.get(CHAT)!.messages[0]!.attachments = ["a", "b", "c"].map((name) =>
      voice(fake, name, `words ${name}`),
    );
    const stop = new AbortController();
    let heard = 0;
    const transcribeAudio: AudioTranscribeFn = (data) => {
      if (++heard === 3) {
        stop.abort(new Error("run over"));
        return Promise.reject(new Error("aborted"));
      }
      return Promise.resolve({ text: textOf(data) });
    };
    const { src } = setup(fake, { transcribeAudio });
    let cursor = (await src.sync(null)).cursor;
    while (!cursor.pass?.filesOf) cursor = (await src.sync(cursor)).cursor;
    await expect(src.sync(cursor, { signal: stop.signal })).rejects.toThrow();
    const { docs } = await cycle(src, cursor);
    expect(docs.get(DAY)!.content).toMatch(/words a[^]*words b[^]*words c/);
    expect(heard).toBe(4);
  });

  test("a run about to be cut off starts no further file", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:00:00.000Z", "Look"));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [file(fake, "a.jpg", "text")];
    const { src } = setup(fake);
    let cursor = (await src.sync(null)).cursor;
    while (!cursor.pass?.filesOf) cursor = (await src.sync(cursor)).cursor;
    const run = { deadline: Date.now() + 1_000 } as NonNullable<
      NonNullable<Parameters<BeeperSource["sync"]>[1]>["run"]
    >;
    let page = await src.sync(cursor, { run });
    while (page.hasMore) page = await src.sync(page.cursor, { run });
    expect(downloads(fake)).toEqual([]);
    expect(attachments((await cycle(src, page.cursor)).docs)).toHaveLength(1);
  });

  test("going back for files never replaces a whole day with part of it", async () => {
    const lines = [1, 2, 3, 4].map((n) => msg(MAYA, `2026-03-07T0${n}:00:00.000Z`, `line ${n}`));
    const fake = chatWith(...lines, msg(MAYA, "2026-03-08T08:00:00.000Z", "today"));
    lines[3]!.attachments = [file(fake, "a.jpg", "text")];
    const { make } = setup(fake, { tuning: { historyWaitMs: 0, maxHistoryWaits: 1 } });
    const off: Setup = {
      transcribeAudio: undefined,
      extractAttachment: undefined,
      tuning: { historyWaitMs: 0, maxHistoryWaits: 1 },
    };
    const before = await cycle(make(off), null);
    expect(before.docs.get(`${CHAT}:2026-03-07`)!.content).toContain("line 1");

    // Beeper was set up again and holds only the newest three messages for now.
    fake.loading = { messages: 3, emptyAnswers: Infinity };
    const src = make();
    const partial = await cycle(src, before.cursor);
    expect([...partial.docs.keys()]).toEqual([DAY]);
    expect(partial.deleted).toEqual([]);
  });

  /** Two photos Beeper gives no name or size, so they look alike. */
  function twins(first: string, second: string) {
    const fake = chatWith(
      msg(MAYA, "2026-03-08T08:00:00.000Z", "First"),
      msg(MAYA, "2026-03-08T09:00:00.000Z", "Second"),
    );
    const messages = fake.chats.get(CHAT)!.messages;
    messages[0]!.attachments = [file(fake, "a", first, { fileName: undefined })];
    messages[1]!.attachments = [file(fake, "b", second, { fileName: undefined })];
    return { fake, messages };
  }

  test.each(["deleted", "no longer listed"])(
    "files that look alike keep their own documents when the first is %s",
    async (how) => {
      const { fake, messages } = twins("aaa", "bbb");
      const { src } = setup(fake);
      const first = await cycle(src, null);
      const [a, b] = attachments(first.docs);
      expect([a!.content, b!.content]).toEqual(["aaa", "bbb"]);
      if (how === "deleted") messages[0]!.isDeleted = true;
      else messages.shift();
      messages.push(msg(MAYA, "2026-03-08T10:00:00.000Z", "Third"));
      const second = await cycle(src, first.cursor);
      expect(attachments(second.docs).map((d) => [d.externalId, d.content])).toEqual([
        [b!.externalId, "bbb"],
      ]);
      expect(second.deleted).toEqual(how === "deleted" ? [a!.externalId] : []);
    },
  );

  test("a file that arrives late among files alike moves none of them", async () => {
    const { fake, messages } = twins("aaa", "bbb");
    const { src } = setup(fake);
    const first = await cycle(src, null);
    const late = msg(MAYA, "2026-03-08T07:00:00.000Z", "Late");
    late.attachments = [file(fake, "z", "zzz", { fileName: undefined })];
    messages.push(late, msg(MAYA, "2026-03-08T10:00:00.000Z", "Third"));
    const second = await cycle(src, first.cursor);
    const byText = (docs: Map<string, DocumentInput>) =>
      Object.fromEntries(attachments(docs).map((d) => [d.content, d.externalId]));
    expect(byText(second.docs)).toMatchObject(byText(first.docs));
    expect(new Set(Object.values(byText(second.docs))).size).toBe(3);
  });

  test("a kind of file left out later keeps the documents it has", async () => {
    const { fake, messages } = twins("aaa", "bbb");
    const { make } = setup(fake);
    const first = await cycle(make(), null);
    messages.push(msg(MAYA, "2026-03-08T10:00:00.000Z", "Third"));
    const second = await cycle(make({ extractAttachments: false }), first.cursor);
    expect(second.docs.size).toBeGreaterThan(0);
    expect(second.deleted).toEqual([]);
  });

  test("a file that never downloads does not hold up the next, and is given up on", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:00:00.000Z", "Two"));
    fake.chats.get(CHAT)!.messages[0]!.attachments = [
      file(fake, "hangs.jpg", "never"),
      file(fake, "fine.jpg", "fine"),
    ];
    fake.hanging.add(`${MXC}hangs.jpg`);
    const { src, clock } = setup(fake, { downloadTimeoutMs: 5 });
    let last = await cycle(src, null);
    expect(attachments(last.docs).map((d) => d.content)).toEqual(["fine"]);
    for (let i = 0; i < 20; i++) {
      clock.now += 24 * 60 * MINUTE;
      last = await cycle(src, last.cursor);
    }
    expect(downloads(fake).filter((url) => url === `${MXC}hangs.jpg`)).toHaveLength(12);
  });

  test("two time-outs in a row leave the rest for the next cycle", async () => {
    const fake = chatWith(msg(MAYA, "2026-03-08T08:00:00.000Z", "Three"));
    fake.chats.get(CHAT)!.messages[0]!.attachments = ["a", "b", "c"].map((name) => {
      fake.hanging.add(MXC + name);
      return file(fake, name, name);
    });
    await cycle(setup(fake, { downloadTimeoutMs: 5 }).src, null);
    expect(downloads(fake)).toHaveLength(2);
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Beeper media records", () => {
  test("survive a restart, and a damaged one costs a download", async () => {
    const root = mkdtempSync(join(tmpdir(), "omnesis-beeper-media-"));
    dirs.push(root);
    const disk = { stateDir: join(root, "beeper", "linkedin"), configDir: root };
    const fake = chatWith(msg(MAYA, "2026-03-08T08:00:00.000Z", ""));
    const messages = fake.chats.get(CHAT)!.messages;
    messages[0]!.attachments = [voice(fake, "note", "Kept words.")];
    const { make } = setup(fake, { disk });
    const first = await cycle(make(), null);
    messages.push(msg("self", "2026-03-08T09:00:00.000Z", "Ok."));
    const second = await cycle(make(), first.cursor);
    expect(second.docs.get(DAY)!.content).toContain("Kept words.");
    expect(downloads(fake)).toHaveLength(1);

    const dir = join(disk.stateDir, "media");
    const [name] = readdirSync(dir);
    writeFileSync(join(dir, name!), "{ damaged");
    messages.push(msg("self", "2026-03-08T09:30:00.000Z", "Really."));
    const third = await cycle(make(), second.cursor);
    expect(third.docs.get(DAY)!.content).toContain("Kept words.");
    expect(downloads(fake)).toHaveLength(2);
  });

  test("one that cannot be read now fails the sync and is left as it is", async () => {
    const root = mkdtempSync(join(tmpdir(), "omnesis-beeper-media-"));
    dirs.push(root);
    const store = new ChatFileStore("beeper", { stateDir: root, configDir: root });
    // A directory where the record belongs: an I/O error, not a damaged file.
    await store.write(record("words"));
    const [name] = readdirSync(join(root, "media"));
    rmSync(join(root, "media", name!));
    mkdirSync(join(root, "media", name!));
    await expect(store.read(CHAT, "2026-03-08")).rejects.toThrow();
    // Opening is tried again rather than failing until a restart.
    const reopened = new ChatFileStore("beeper", { stateDir: root, configDir: root });
    await expect(reopened.open()).rejects.toThrow();
    rmSync(join(root, "media", name!), { recursive: true });
    await expect(reopened.open()).resolves.toBeUndefined();
  });

  test("the words of a deleted message do not stay behind", async () => {
    const root = mkdtempSync(join(tmpdir(), "omnesis-beeper-media-"));
    dirs.push(root);
    const disk = { stateDir: root, configDir: root };
    const fake = chatWith(
      msg(MAYA, "2026-03-07T08:00:00.000Z", ""),
      msg(MAYA, "2026-03-08T08:00:00.000Z", ""),
      msg(MAYA, "2026-03-08T09:00:00.000Z", "Stays"),
    );
    const messages = fake.chats.get(CHAT)!.messages;
    messages[0]!.attachments = [voice(fake, "a", "alone"), file(fake, "p.jpg", "alone")];
    messages[1]!.attachments = [voice(fake, "b", "with others"), file(fake, "q.jpg", "others")];
    const { src } = setup(fake, { disk });
    const first = await cycle(src, null);
    expect(readdirSync(join(root, "media"))).toHaveLength(2);
    messages[0]!.isDeleted = true;
    messages[1]!.isDeleted = true;
    messages.push(msg(MAYA, "2026-03-08T10:00:00.000Z", "News"));
    const second = await cycle(src, first.cursor);
    expect(second.deleted).toContain(`${CHAT}:2026-03-07`);
    for (const name of readdirSync(join(root, "media"))) {
      const kept = readFileSync(join(root, "media", name), "utf8");
      expect(kept).not.toMatch(/alone|others/);
    }
  });
});

function record(transcript: string) {
  return {
    v: 1 as const,
    chatId: CHAT,
    day: "2026-03-08",
    items: {
      a: {
        lane: "voice" as const,
        state: "done" as const,
        attempts: 0,
        messageId: "m",
        transcript,
      },
    },
    published: {},
    retired: [],
  };
}
