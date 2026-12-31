// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Media end to end over the simulated server (`docs/telegram-source.md` §10,
 * §13 phase 3): voice notes transcribed inline, photos and documents as
 * attachment documents, the lifecycle across failures, and the budget that
 * keeps downloads lazy. The transcriber and extractor are deterministic stubs
 * standing in at the host seam; no model runs.
 */

import { documentItemsProblem } from "@omnesis/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakePictures } from "@omnesis/source-sdk/testing";
import {
  AUDIO_UNREADABLE,
  AudioUnreadableError,
  TRANSCRIBER_UNAVAILABLE,
  resolveAttachmentConfig,
} from "@omnesis/core";
import { TelegramError, type TgMediaRef, type TgMessage } from "./client/types.js";
import { MEDIA_MAX_ATTEMPTS } from "./limits.js";
import {
  JAMIE,
  T0,
  latestDocs,
  messageIn,
  messageRun,
  privateChatWith,
  syncAll,
  syncRig,
  type SyncRig,
} from "./testing/fixtures.js";
import type { AttachmentExtractFn, AudioTranscribeFn, ExtractionResult } from "@omnesis/core";
import type { TelegramMessagesSourceOptions } from "./messages.js";
import type { TelegramSyncCursor } from "./types.js";
import type { SyncResult } from "@omnesis/source-sdk";

const CHAT = privateChatWith(JAMIE);
const DAY = `${JAMIE.id}:2026-03-10`;
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (data: Uint8Array): string => new TextDecoder().decode(data);

/** The host's speech-to-text: speaks back the bytes it is given. */
function echoTranscriber(): AudioTranscribeFn & ReturnType<typeof vi.fn> {
  return vi.fn((data: Uint8Array) => Promise.resolve({ text: decode(data) })) as never;
}

/** The host's extractor: a photo reads as OCR text, a document as its bytes. */
function echoExtractor(): AttachmentExtractFn & ReturnType<typeof vi.fn> {
  return vi.fn((data: Uint8Array, mime: string) =>
    Promise.resolve({
      text: mime.startsWith("image/") ? `OCR ${decode(data)}` : decode(data),
      truncated: false,
    }),
  ) as never;
}

function voice(fileId: string, durationSec = 7): TgMediaRef {
  return { kind: "voice", fileId, mimeType: "audio/ogg", size: 64, durationSec, isViewOnce: false };
}

function doc(fileId: string, fileName: string, size = 64, mimeType = "text/plain"): TgMediaRef {
  return { kind: "document", fileId, fileName, mimeType, size, isViewOnce: false };
}

function photo(fileId: string, size = 64): TgMediaRef {
  return { kind: "photo", fileId, mimeType: "image/jpeg", size, isViewOnce: false };
}

function from(id: number, ts: number, media: TgMediaRef, text = ""): TgMessage {
  return messageIn(CHAT, id, ts, text, { senderId: JAMIE.id, senderName: "Jamie Lopez", media });
}

let rig: SyncRig | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await rig?.dispose();
  rig = undefined;
});

async function mediaRig(
  messages: TgMessage[],
  bytes: Record<string, string | "gone">,
  options: Partial<TelegramMessagesSourceOptions> = {},
): Promise<SyncRig> {
  rig = await syncRig(
    { users: [JAMIE], chats: [{ chat: CHAT, messages }] },
    {
      attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
      mediaAttemptsPerPage: 10,
      ...options,
    },
  );
  for (const [fileId, content] of Object.entries(bytes)) {
    rig.sim.setMedia(fileId, content === "gone" ? "gone" : utf8(content));
  }
  return rig;
}

/**
 * Archive the corpus first with no media processing (as a host without a
 * transcriber or extractor would), then rebuild the source with `options`.
 */
async function archiveThenEnable(
  r: SyncRig,
  options: Partial<TelegramMessagesSourceOptions>,
): Promise<TelegramSyncCursor> {
  r.remake({ extractAttachment: undefined, transcribeAudio: undefined });
  const { cursor } = await syncAll(r.source, null);
  r.remake(options);
  return cursor;
}

const downloads = (r: SyncRig): number => r.sim.calls.filter((c) => c.method === "download").length;

function dayDoc(pages: SyncResult<TelegramSyncCursor>[]) {
  return latestDocs(pages).get(DAY)!;
}

/** Move the clock past every backoff (Date only; the simulator's timers stay real). */
function advance(seconds: number): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + seconds * 1000);
}

describe("voice notes", () => {
  it("transcribes a voice note into the day's text, once", async () => {
    const transcribe = echoTranscriber();
    const r = await mediaRig(
      [from(1, T0, voice("v1", 7))],
      { v1: "Rehearsal moved to six" },
      { transcribeAudio: transcribe },
    );
    const boot = await syncAll(r.source, null);
    expect(dayDoc(boot.pages).content).toContain(
      "Jamie Lopez: [Voice note, 0:07]: Rehearsal moved to six",
    );
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(transcribe.mock.calls[0]![2]).toMatchObject({
      context: {
        purpose: "source-audio",
        speaker: {
          identifiers: [{ kind: "lid", value: `telegram-user:${JAMIE.id}` }, expect.anything()],
        },
        conversation: { threadId: String(JAMIE.id) },
      },
    });
    // A later re-render of the day keeps the transcript without downloading again.
    r.sim.pushNew(CHAT.id, { text: "See you there", date: T0 + 60 });
    const again = await r.source.sync(boot.cursor);
    expect(again.documents[0]!.content).toContain("Rehearsal moved to six");
    expect(downloads(r)).toBe(1);
  });

  it("degrades to a placeholder and a warning without a transcriber, and recovers when one appears", async () => {
    let available = false;
    const transcribe = vi.fn((data: Uint8Array) =>
      Promise.resolve(available ? { text: decode(data) } : null),
    );
    const r = await mediaRig(
      [from(1, T0, voice("v1", 65))],
      { v1: "Q4 budget review notes" },
      { transcribeAudio: transcribe },
    );
    const boot = await syncAll(r.source, null);
    expect(dayDoc(boot.pages).content).toContain("[Voice note, 1:05 — no transcriber available]");
    const last = boot.pages.at(-1)!;
    expect(last.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "transcription-awaiting", severity: "warning", count: 1 }),
      ]),
    );
    const stored = r.provider.getArchive().getMessages(CHAT.id, [1]).get(1)!;
    expect(stored).toMatchObject({
      mediaState: "pending",
      mediaLastError: TRANSCRIBER_UNAVAILABLE,
    });

    available = true;
    advance(3600);
    const later = await syncAll(r.source, boot.cursor);
    expect(dayDoc(later.pages).content).toContain("[Voice note, 1:05]: Q4 budget review notes");
    expect(later.pages.at(-1)!.issues ?? []).toEqual([]);
  });

  it("marks a voice note Telegram no longer has unavailable, without retrying it", async () => {
    const r = await mediaRig(
      [from(1, T0, voice("v1"))],
      { v1: "gone" },
      {
        transcribeAudio: echoTranscriber(),
      },
    );
    const boot = await syncAll(r.source, null);
    expect(dayDoc(boot.pages).content).toContain("[Voice note, 0:07 — audio unavailable]");
    expect(boot.pages.at(-1)!.issues).toEqual([
      expect.objectContaining({ code: "transcription-audio-unavailable", count: 1 }),
    ]);
    advance(86_400);
    await syncAll(r.source, boot.cursor);
    expect(downloads(r)).toBe(1);
  });

  it("gives up on audio that decodes to nothing until a resync, and reports it apart", async () => {
    let decodable = false;
    const transcribe = vi.fn((data: Uint8Array) =>
      decodable
        ? Promise.resolve({ text: decode(data) })
        : Promise.reject(new AudioUnreadableError()),
    );
    const r = await mediaRig(
      [from(1, T0, voice("v1"))],
      { v1: "Marathon entry form" },
      { transcribeAudio: transcribe },
    );
    const boot = await syncAll(r.source, null);
    expect(dayDoc(boot.pages).content).toContain("[Voice note, 0:07 — audio could not be decoded]");
    expect(boot.pages.at(-1)!.issues).toEqual([
      expect.objectContaining({ code: "transcription-audio-unreadable", count: 1 }),
    ]);
    expect(r.provider.getArchive().getMessages(CHAT.id, [1]).get(1)).toMatchObject({
      mediaState: "unavailable",
      mediaLastError: AUDIO_UNREADABLE,
    });
    advance(86_400);
    await syncAll(r.source, boot.cursor);
    expect(transcribe).toHaveBeenCalledTimes(1);

    decodable = true;
    r.source.onResync();
    const resynced = await syncAll(r.source, boot.cursor);
    expect(dayDoc(resynced.pages).content).toContain("[Voice note, 0:07]: Marathon entry form");
    expect(transcribe).toHaveBeenCalledTimes(2);
  });

  it("keeps audio, video, stickers and round videos as placeholders, never downloaded", async () => {
    const r = await mediaRig(
      [
        from(1, T0, { kind: "audio", fileId: "a1", durationSec: 200, isViewOnce: false }),
        from(2, T0 + 60, { kind: "video", fileId: "m1", durationSec: 12, isViewOnce: false }),
        from(3, T0 + 120, { kind: "sticker", summary: "🙂", isViewOnce: false }),
        from(4, T0 + 180, { kind: "video_note", fileId: "n1", durationSec: 9, isViewOnce: false }),
        from(5, T0 + 240, { ...photo("p-once"), isViewOnce: true }),
      ],
      {},
      { transcribeAudio: echoTranscriber(), extractAttachment: echoExtractor() },
    );
    const boot = await syncAll(r.source, null);
    const content = dayDoc(boot.pages).content;
    expect(content).toContain("[Audio, 3:20]");
    expect(content).toContain("[Video, 0:12]");
    expect(content).toContain("[Sticker 🙂]");
    expect(content).toContain("[Video message]");
    // View-once media is never stored at all.
    expect(content).not.toContain("[Photo]");
    expect(downloads(r)).toBe(0);
  });
});

describe("attachments", () => {
  it("emits a photo's OCR and a document's text as child documents dated by their message", async () => {
    const r = await mediaRig(
      [from(1, T0, photo("p1"), "floor plan"), from(2, T0 + 3600, doc("d1", "budget.txt"))],
      { p1: "Room 4 is the studio", d1: "Q4 budget review: approved" },
      { extractAttachment: echoExtractor() },
    );
    const boot = await syncAll(r.source, null);
    const docs = latestDocs(boot.pages);
    const children = [...docs.values()].filter((d) => d.metadata.documentType === "attachment");
    expect(children.map((d) => [d.title, d.content, d.sourceCreatedAt]).sort()).toEqual([
      ["budget.txt", "Q4 budget review: approved", new Date((T0 + 3600) * 1000).toISOString()],
      ["photo.jpg", "OCR Room 4 is the studio", new Date(T0 * 1000).toISOString()],
    ]);
    for (const child of children) {
      expect(child.externalId.startsWith(`${DAY}/att/`)).toBe(true);
      expect(child.metadata.extra?.parentExternalId).toBe(DAY);
    }
    const parent = docs.get(DAY)!;
    expect(parent.content).toContain("**Attachments:** photo.jpg");
    expect(parent.metadata.extra?.attachments).toHaveLength(2);
    // The attachment line follows the last message and belongs to no item.
    expect(documentItemsProblem(parent.content, parent.items)).toBeNull();
    const items = parent.items!.items;
    expect(parent.content.slice(items[0]!.textStart, items[0]!.textEnd)).toBe("floor plan");
    expect(items[1]!.textStart).toBeUndefined();
    expect(parent.content.slice(items[1]!.end)).toMatch(/^\n---\n\*\*Attachments:\*\* /u);
  });

  it("skips an attachment over the size limit without downloading it", async () => {
    const r = await mediaRig(
      [from(1, T0, doc("d1", "archive.pdf", 50 * 1024 * 1024, "application/pdf"))],
      { d1: "never fetched" },
      { extractAttachment: echoExtractor() },
    );
    const boot = await syncAll(r.source, null);
    expect(dayDoc(boot.pages).metadata.extra?.attachments).toEqual([
      expect.objectContaining({ filename: "archive.pdf", extracted: false, reason: "too-large" }),
    ]);
    expect(downloads(r)).toBe(0);
    expect(r.provider.getArchive().getMessages(CHAT.id, [1]).get(1)?.mediaState).toBe("skipped");
  });

  it("refreshes a stale file reference by fetching the message again", async () => {
    const r = await mediaRig([from(1, T0, doc("d1", "budget.txt"))], { d1: "Approved budget" });
    const cursor = await archiveThenEnable(r, { extractAttachment: echoExtractor() });
    // Hours later the reference the archive holds has expired.
    const fresh = r.sim.expireReference(CHAT.id, 1);
    const boot = await syncAll(r.source, cursor);
    const child = [...latestDocs(boot.pages).values()].find((d) => d.title === "budget.txt");
    expect(child?.content).toBe("Approved budget");
    const methods = r.sim.calls.map((c) => c.method);
    expect(methods.filter((m) => m === "download")).toHaveLength(2);
    expect(methods).toContain("getMessages");
    expect(r.provider.getArchive().getMessages(CHAT.id, [1]).get(1)?.media?.fileId).toBe(fresh);
  });

  it("retries an extraction that found no extractor, and keeps text flowing meanwhile", async () => {
    let ready = false;
    const extract = vi.fn((data: Uint8Array) =>
      Promise.resolve(ready ? { text: decode(data), truncated: false } : null),
    );
    const r = await mediaRig(
      [from(1, T0, photo("p1"), "whiteboard")],
      { p1: "ship on the fifth" },
      {
        extractAttachment: extract,
      },
    );
    const boot = await syncAll(r.source, null);
    expect(dayDoc(boot.pages).content).toContain("whiteboard");
    expect(dayDoc(boot.pages).metadata.extra?.attachments).toEqual([
      expect.objectContaining({ extracted: false, reason: "extraction-failed" }),
    ]);
    ready = true;
    advance(3600);
    const later = await syncAll(r.source, boot.cursor);
    expect([...latestDocs(later.pages).values()].map((d) => d.content)).toContain(
      "ship on the fifth",
    );
  });
});

describe("pictures no text was read from", () => {
  const noText: AttachmentExtractFn = () =>
    Promise.resolve({ text: "", truncated: false, noText: true });
  const children = (pages: SyncResult<TelegramSyncCursor>[]) =>
    [...latestDocs(pages).values()].filter((d) => d.metadata.documentType === "attachment");

  it("become documents saying what they are, on the first sync and on later ones", async () => {
    const pictures = fakePictures();
    const r = await mediaRig(
      [from(1, T0, photo("p1"))],
      { p1: "first", p2: "second" },
      { extractAttachment: noText, pictures },
    );
    const boot = await syncAll(r.source, null);
    const [child] = children(boot.pages);
    expect(child!.content).toMatch(/^Photo sent by Jamie Lopez on 2026-03-10 at \d\d:\d\d/u);
    expect(child!.sourceCreatedAt).toBe(new Date(T0 * 1000).toISOString());
    expect(pictures.considered).toEqual([
      expect.objectContaining({ externalId: child!.externalId, read: "no-text" }),
    ]);

    r.sim.pushNew(CHAT.id, { date: T0 + 600, media: photo("p2", 65) });
    const later = await syncAll(r.source, boot.cursor);
    // The day is written again whole, so the first picture's document is in it too.
    expect(children(later.pages).map((d) => d.externalId)).toContain(child!.externalId);
    expect(children(later.pages)).toHaveLength(2);
    expect(downloads(r)).toBe(2);
  });

  it("have a document with no OCR configured, which later text replaces in place", async () => {
    let extract: AttachmentExtractFn = () =>
      Promise.resolve({ text: "", truncated: false, noExtractor: true });
    const r = await mediaRig(
      [from(1, T0, photo("p1"))],
      { p1: "Platform 4" },
      { extractAttachment: (...args) => extract(...args), pictures: fakePictures() },
    );
    const boot = await syncAll(r.source, null);
    const [described] = children(boot.pages);
    expect(described!.content).toMatch(/^Photo sent by /u);

    extract = echoExtractor();
    advance(3600);
    const later = await syncAll(r.source, boot.cursor);
    expect(children(later.pages)).toEqual([
      expect.objectContaining({
        externalId: described!.externalId,
        content: "OCR Platform 4",
      }),
    ]);
  });

  it("stay markers when the host turns them down or keeps no small copies", async () => {
    for (const pictures of [fakePictures(() => false), undefined]) {
      const r = await mediaRig(
        [from(1, T0, photo("p1"))],
        { p1: "unreadable" },
        { extractAttachment: noText, pictures },
      );
      const boot = await syncAll(r.source, null);
      expect(children(boot.pages)).toEqual([]);
      const [marker] = dayDoc(boot.pages).metadata.extra!.attachments as Record<string, unknown>[];
      expect(marker).toMatchObject({ extracted: false, reason: "no-text" });
      expect(marker!.attachmentId).toBeUndefined();
      await r.dispose();
      rig = undefined;
    }
  });
});

describe("videos", () => {
  const video = (fileId: string): TgMediaRef => ({
    kind: "video",
    fileId,
    mimeType: "video/mp4",
    size: 64,
    durationSec: 5,
    isViewOnce: false,
  });
  const children = (pages: SyncResult<TelegramSyncCursor>[]) =>
    [...latestDocs(pages).values()].filter((d) => d.metadata.documentType === "attachment");
  const reading = {
    extractAttachment: echoExtractor(),
    readsVideos: true,
    attachmentConfig: resolveAttachmentConfig(undefined, {
      defaultEnabled: true,
      includeVideoTypes: true,
    }),
  };

  it("stay placeholders, never downloaded, unless the source reads them", async () => {
    const pictures = fakePictures();
    const r = await mediaRig(
      [from(1, T0, video("v1"))],
      { v1: "frames" },
      { extractAttachment: echoExtractor(), pictures },
    );
    const { pages } = await syncAll(r.source, null);
    expect(children(pages)).toEqual([]);
    expect(dayDoc(pages).metadata.extra?.attachments).toBeUndefined();
    expect(pictures.considered).toEqual([]);
    expect(downloads(r)).toBe(0);
  });

  it("get a document saying what they are once read, and keep it when turned off again", async () => {
    const pictures = fakePictures();
    const r = await mediaRig(
      [from(1, T0, video("v1"))],
      { v1: "frames" },
      { ...reading, pictures },
    );
    const boot = await syncAll(r.source, null);
    const [child] = children(boot.pages);
    expect(child!.title).toBe("video.mp4");
    expect(child!.content).toMatch(/^Video sent by Jamie Lopez on 2026-03-10 at /u);
    expect(pictures.considered).toEqual([
      expect.objectContaining({ externalId: child!.externalId, mimeType: "video/mp4" }),
    ]);

    r.remake({ extractAttachment: echoExtractor(), readsVideos: false, pictures });
    r.sim.pushNew(CHAT.id, { date: T0 + 600, text: "See you there" });
    const later = await syncAll(r.source, boot.cursor);
    expect(children(later.pages).map((d) => d.externalId)).toEqual([child!.externalId]);
    expect(downloads(r)).toBe(1);
  });

  it("archived before are read once the source reads videos", async () => {
    const pictures = fakePictures();
    const r = await mediaRig([from(1, T0, video("v1"))], { v1: "frames" }, {});
    const cursor = await archiveThenEnable(r, { ...reading, pictures });
    expect(children((await syncAll(r.source, cursor)).pages)).toHaveLength(1);
  });
});

describe("the media lifecycle", () => {
  it("treats a download flood wait as transient and stops every download until it ends", async () => {
    const r = await mediaRig(
      [from(1, T0, doc("d1", "a.txt")), from(2, T0 + 60, doc("d2", "b.txt"))],
      { d1: "first", d2: "second" },
      { extractAttachment: echoExtractor() },
    );
    r.sim.floodWait("download", 300);
    // The sync reads the clock while it runs, so the earliest retry it can record is this second plus the wait.
    const beforeSync = Math.floor(Date.now() / 1000);
    const boot = await syncAll(r.source, null);
    expect(downloads(r)).toBe(1);
    const archive = r.provider.getArchive();
    expect(archive.mediaFloodUntil()).toBeGreaterThan(Date.now() / 1000 + 250);
    const flooded = archive.getMessages(CHAT.id, [1]).get(1)!;
    expect(flooded.mediaState).toBe("pending");
    expect(flooded.mediaNextAttempt).toBeGreaterThanOrEqual(beforeSync + 300);
    // The other download was not even tried, and is not counted against it.
    expect(archive.getMessages(CHAT.id, [2]).get(2)).toMatchObject({
      mediaState: "pending",
      mediaNextAttempt: 0,
    });
    // The text was published all the same.
    expect(dayDoc(boot.pages)).toBeDefined();

    advance(301);
    const later = await syncAll(r.source, boot.cursor);
    const contents = [...latestDocs(later.pages).values()].map((d) => d.content);
    expect(contents).toEqual(expect.arrayContaining(["first", "second"]));
  });

  it("gives up on a file Telegram no longer has, and backs off a transient failure", async () => {
    const r = await mediaRig(
      [from(1, T0, doc("d1", "a.txt")), from(2, T0 + 60, doc("d2", "b.txt"))],
      { d1: "gone", d2: "kept" },
      { extractAttachment: echoExtractor() },
    );
    r.sim.failNext("download", new TelegramError("network", "Connection reset"));
    const boot = await syncAll(r.source, null);
    const archive = r.provider.getArchive();
    const state = (id: number) => archive.getMessages(CHAT.id, [id]).get(id)!;
    // The network failure fell on the first file: retried after the first step.
    expect(state(1)).toMatchObject({ mediaState: "pending", mediaLastError: "Connection reset" });
    expect(state(1).mediaNextAttempt).toBeGreaterThan(Date.now() / 1000);
    expect(state(2).mediaState).toBe("done");
    // Not before its backoff ends.
    await syncAll(r.source, boot.cursor);
    expect(downloads(r)).toBe(2);
    advance(30);
    await syncAll(r.source, boot.cursor);
    expect(downloads(r)).toBe(3);
    expect(state(1).mediaState).toBe("unavailable");
  });

  it("starts at most the page budget of downloads, so a bootstrap never bulk-downloads", async () => {
    const messages = Array.from({ length: 6 }, (_, i) =>
      from(i + 1, T0 + i * 86_400, doc(`d${i + 1}`, `note-${i + 1}.txt`)),
    );
    const bytes = Object.fromEntries(messages.map((m) => [m.media!.fileId!, `body ${m.id}`]));
    const r = await mediaRig(messages, bytes, {
      extractAttachment: echoExtractor(),
      mediaAttemptsPerPage: 1,
    });
    // Time for the walk, not for a media backlog: this run does one download.
    const page = await r.source.sync(null, {
      run: {
        id: "run-1",
        reason: "scheduled",
        start: "warm",
        page: 0,
        deadline: Date.now() + 10 * 60_000,
      },
    } as never);
    expect(page.documents.filter((d) => d.metadata.documentType === "conversation")).toHaveLength(
      6,
    );
    expect(downloads(r)).toBe(1);
    // Every later page spends one more, most recent day first.
    let cursor = page.cursor;
    for (let i = 0; i < 5; i++) cursor = (await r.source.sync(cursor)).cursor;
    expect(downloads(r)).toBe(6);
  });

  it("gives a voice note its own allowance, so a more recent attachment never holds it back", async () => {
    // The voice note's day is older: with one shared allowance the photo's
    // day, most recent first, would take it.
    const r = await mediaRig(
      [from(1, T0, voice("v1")), from(2, T0 + 86_400, photo("p1"))],
      { v1: "Rehearsal moved to six", p1: "receipt" },
      { mediaAttemptsPerPage: 1 },
    );
    const cursor = await archiveThenEnable(r, {
      transcribeAudio: echoTranscriber(),
      extractAttachment: echoExtractor(),
      mediaAttemptsPerPage: 1,
    });
    // One page with no time left for a media backlog: the retry sweep re-arms
    // each lane's day, and each lane spends its own download.
    const page = await r.source.sync(cursor, {
      run: { id: "run-1", reason: "scheduled", start: "warm", page: 0, deadline: Date.now() },
    } as never);
    expect(downloads(r)).toBe(2);
    expect(page.documents.find((d) => d.externalId === DAY)!.content).toContain(
      "Rehearsal moved to six",
    );
    expect(page.documents.map((d) => d.content)).toContain("OCR receipt");
  });

  it("keeps retrying a voice note's failed download, while an attachment is given up", async () => {
    const r = await mediaRig(
      [from(1, T0, voice("v1")), from(2, T0 + 60, doc("d1", "a.txt"))],
      { v1: "Rehearsal moved to six", d1: "body" },
      { transcribeAudio: echoTranscriber(), extractAttachment: echoExtractor() },
    );
    const archive = r.provider.getArchive();
    const state = (id: number) => archive.getMessages(CHAT.id, [id]).get(id)!;
    let cursor: TelegramSyncCursor | null = null;
    for (let i = 0; i < MEDIA_MAX_ATTEMPTS; i++) {
      r.sim.failNext("download", new TelegramError("network", "Request timed out"));
      r.sim.failNext("download", new TelegramError("network", "Request timed out"));
      cursor = (await syncAll(r.source, cursor)).cursor;
      advance(43_201);
    }
    expect(downloads(r)).toBe(2 * MEDIA_MAX_ATTEMPTS);
    expect(state(2).mediaState).toBe("unavailable");
    expect(state(1)).toMatchObject({ mediaState: "pending", mediaLastError: "Request timed out" });
    // Telegram serves the file again: the voice note is transcribed.
    const later = await syncAll(r.source, cursor);
    expect(dayDoc(later.pages).content).toContain("Rehearsal moved to six");
    expect(state(1).mediaState).toBe("done");
  });

  it("keeps a backlog going page after page while the run has time", async () => {
    const messages = Array.from({ length: 4 }, (_, i) =>
      from(i + 1, T0 + i * 86_400, doc(`d${i + 1}`, `note-${i + 1}.txt`)),
    );
    const bytes = Object.fromEntries(messages.map((m) => [m.media!.fileId!, `body ${m.id}`]));
    const r = await mediaRig(messages, bytes, {
      extractAttachment: echoExtractor(),
      mediaAttemptsPerPage: 1,
    });
    const run = await syncAll(r.source, null);
    expect(downloads(r)).toBe(4);
    // Never more downloads than pages: one per page, however large the backlog.
    expect(run.pages.length).toBeGreaterThanOrEqual(4);
    const children = [...latestDocs(run.pages).values()].filter(
      (d) => d.metadata.documentType === "attachment",
    );
    expect(children).toHaveLength(4);
  });

  it("leaves media pending when the sync is cancelled mid-download", async () => {
    const r = await mediaRig([from(1, T0, doc("d1", "a.txt"))], { d1: "body" });
    const cursor = await archiveThenEnable(r, { extractAttachment: echoExtractor() });
    const controller = new AbortController();
    controller.abort();
    const page = await r.source.sync(cursor, { signal: controller.signal });
    // The retry sweep re-armed the day; it renders without its attachment.
    expect(page.documents.map((d) => d.externalId)).toEqual([DAY]);
    const stored = r.provider.getArchive().getMessages(CHAT.id, [1]).get(1)!;
    expect(stored).toMatchObject({ mediaState: "pending", mediaNextAttempt: 0 });
    expect(stored.mediaLastError).toBeUndefined();
  });

  it("wakes a sync when the next retry comes due, and not before", async () => {
    const r = await mediaRig(
      [from(1, T0, doc("d1", "a.txt"))],
      { d1: "body" },
      {
        extractAttachment: echoExtractor(),
      },
    );
    r.sim.failNext("download", new TelegramError("network", "Connection reset"));
    await syncAll(r.source, null);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let wakes = 0;
    const off = r.source.onPushEvent(() => wakes++);
    vi.advanceTimersByTime(18_000);
    expect(wakes).toBe(0);
    vi.advanceTimersByTime(3_000);
    expect(wakes).toBe(1);
    off();
    r.source.dispose();
  });

  it("publishes the day's text while every download fails", async () => {
    const r = await mediaRig(
      [from(1, T0, doc("d1", "a.txt"), "Here is the contract")],
      { d1: "body" },
      { extractAttachment: echoExtractor(), transcribeAudio: echoTranscriber() },
    );
    for (let i = 0; i < 5; i++) r.sim.failNext("download", new TelegramError("unknown", "boom"));
    const boot = await syncAll(r.source, null);
    expect(dayDoc(boot.pages).content).toContain("Here is the contract");
  });
});

describe("attachment tombstones", () => {
  it("tombstones a deleted message's attachment and keeps a surviving one", async () => {
    const r = await mediaRig(
      [
        from(1, T0, doc("d1", "keep.txt"), "first"),
        from(2, T0 + 60, doc("d2", "drop.txt"), "second"),
        ...messageRun(CHAT, JAMIE, 3, 1, T0 + 120),
      ],
      { d1: "kept body", d2: "dropped body" },
      { extractAttachment: echoExtractor() },
    );
    const boot = await syncAll(r.source, null);
    const children = [...latestDocs(boot.pages).values()].filter(
      (d) => d.metadata.documentType === "attachment",
    );
    const keep = children.find((d) => d.title === "keep.txt")!.externalId;
    const drop = children.find((d) => d.title === "drop.txt")!.externalId;

    r.sim.pushDelete(CHAT.id, [2]);
    const page = await r.source.sync(boot.cursor);
    expect(page.deletedExternalIds).toEqual([drop]);
    // The surviving attachment is re-emitted from the archive, not downloaded again.
    expect(page.documents.map((d) => d.externalId).sort()).toEqual([DAY, keep].sort());
    expect(downloads(r)).toBe(2);

    // Acknowledged: nothing is tombstoned again.
    const next = await r.source.sync(page.cursor);
    expect(next.deletedExternalIds).toEqual([]);

    // The last messages go: the day and its remaining attachment are tombstoned.
    r.sim.pushDelete(CHAT.id, [1, 3]);
    const emptied = await r.source.sync(next.cursor);
    expect(emptied.deletedExternalIds.sort()).toEqual([DAY, keep].sort());
  });

  it("tombstones a retired attachment again when the page that retired it was not accepted", async () => {
    const r = await mediaRig(
      [from(1, T0, doc("d1", "keep.txt"), "first"), from(2, T0 + 60, doc("d2", "drop.txt"))],
      { d1: "kept", d2: "dropped" },
      { extractAttachment: echoExtractor() },
    );
    const boot = await syncAll(r.source, null);
    r.sim.pushDelete(CHAT.id, [2]);
    const lost = await r.source.sync(boot.cursor);
    expect(lost.deletedExternalIds).toHaveLength(1);
    // The gateway never saw that page: the next one starts from the old cursor.
    const retry = await r.source.sync(boot.cursor);
    expect(retry.deletedExternalIds).toEqual(lost.deletedExternalIds);
  });
});

describe("resync", () => {
  it("transcribes every voice note again with the current transcriber", async () => {
    const transcribe = echoTranscriber();
    const r = await mediaRig(
      [from(1, T0, voice("v1"))],
      { v1: "first take" },
      {
        transcribeAudio: transcribe,
      },
    );
    const boot = await syncAll(r.source, null);
    r.sim.setMedia("v1", utf8("second take"));
    r.source.onResync();
    const again = await syncAll(r.source, boot.cursor);
    expect(dayDoc(again.pages).content).toContain("[Voice note, 0:07]: second take");
    expect(transcribe).toHaveBeenCalledTimes(2);
  });

  it("keeps an attachment whose file is gone by the time a resync fetches it again", async () => {
    const r = await mediaRig(
      [from(1, T0, doc("d1", "plan.txt"))],
      { d1: "Floor plan v2" },
      {
        extractAttachment: echoExtractor(),
      },
    );
    const boot = await syncAll(r.source, null);
    const child = [...latestDocs(boot.pages).values()].find((d) => d.title === "plan.txt")!;
    r.sim.setMedia("d1", "gone");
    r.source.onResync();
    const again = await syncAll(r.source, boot.cursor);
    const all = again.pages.flatMap((p) => p.deletedExternalIds);
    expect(all).not.toContain(child.externalId);
    expect(latestDocs(again.pages).get(child.externalId)?.content).toBe("Floor plan v2");
  });

  it("keeps the words of a voice note when it hears none this time", async () => {
    let heard = "Rehearsal moved to six";
    const r = await mediaRig(
      [from(1, T0, voice("v1"))],
      { v1: "audio" },
      { transcribeAudio: () => Promise.resolve({ text: heard }) },
    );
    const boot = await syncAll(r.source, null);
    heard = "";
    r.source.onResync();
    const again = await syncAll(r.source, boot.cursor);
    expect(dayDoc(again.pages).content).toContain("Rehearsal moved to six");
  });

  it("keeps the text of a picture when reading it again finds none or less", async () => {
    let result: ExtractionResult = { text: "Platform 4", truncated: false };
    const r = await mediaRig(
      [from(1, T0, photo("p1"))],
      { p1: "bytes" },
      { extractAttachment: () => Promise.resolve(result), pictures: fakePictures() },
    );
    let { cursor, pages } = await syncAll(r.source, null);
    const child = [...latestDocs(pages).values()].find(
      (d) => d.metadata.documentType === "attachment",
    )!;
    for (const worse of [
      { text: "", truncated: false, noText: true },
      { text: "Plat", truncated: false, extra: { ocrIncomplete: true } },
    ] satisfies ExtractionResult[]) {
      result = worse;
      r.source.onResync();
      ({ cursor, pages } = await syncAll(r.source, cursor));
      expect(pages.flatMap((p) => p.deletedExternalIds)).toEqual([]);
      expect(latestDocs(pages).get(child.externalId)?.content).toBe("Platform 4");
    }
  });

  it("keeps a described picture whose record the host lost", async () => {
    const options = {
      extractAttachment: () =>
        Promise.resolve({ text: "", truncated: false, noText: true as const }),
    };
    const r = await mediaRig(
      [from(1, T0, photo("p1"))],
      { p1: "bytes" },
      { ...options, pictures: fakePictures() },
    );
    const boot = await syncAll(r.source, null);
    const child = [...latestDocs(boot.pages).values()].find(
      (d) => d.metadata.documentType === "attachment",
    )!;
    let { cursor } = boot;
    // Also once the host keeps no small copies any more.
    for (const pictures of [fakePictures(() => false), undefined]) {
      r.remake({ ...options, pictures });
      r.sim.pushNew(CHAT.id, { text: "See you there", date: T0 + 60 });
      const later = await syncAll(r.source, cursor);
      cursor = later.cursor;
      expect(later.pages.flatMap((p) => p.deletedExternalIds)).toEqual([]);
      expect(latestDocs(later.pages).get(child.externalId)?.content).toBe(child.content);
    }
  });

  it("removes the document of a file that no longer has text, unless it is a picture", async () => {
    // Two copies of one file: deleting the first gives its document's id to the second.
    let text = "Invented lease";
    const r = await mediaRig(
      [
        from(1, T0, doc("d1", "lease.pdf", 64, "application/pdf")),
        from(2, T0 + 60, doc("d2", "lease.pdf", 64, "application/pdf")),
      ],
      { d1: "first", d2: "second" },
      {
        extractAttachment: () => {
          const result = { text, truncated: false, ...(text ? {} : { noText: true as const }) };
          text = "";
          return Promise.resolve(result);
        },
      },
    );
    const boot = await syncAll(r.source, null);
    const [child] = [...latestDocs(boot.pages).values()].filter(
      (d) => d.metadata.documentType === "attachment",
    );
    expect(child!.content).toBe("Invented lease");
    r.sim.pushDelete(CHAT.id, [1]);
    const later = await syncAll(r.source, boot.cursor);
    expect(later.pages.flatMap((p) => p.deletedExternalIds)).toContain(child!.externalId);
    expect(latestDocs(later.pages).has(child!.externalId)).toBe(false);
  });
});

describe("a resync limited to pictures or PDFs", () => {
  const signal = new AbortController().signal;
  const PDF = "application/pdf";
  const noText: AttachmentExtractFn = () =>
    Promise.resolve({ text: "", truncated: false, noText: true });

  async function drainPass(r: SyncRig, content: "pictures" | "pdfs") {
    const documents = [];
    let cursor = null;
    for (let i = 0; i < 20; i++) {
      const page = await r.source.syncContent(cursor, { content, signal });
      documents.push(...page.documents);
      cursor = JSON.parse(JSON.stringify(page.cursor));
      if (!page.hasMore) return documents;
    }
    throw new Error("the pass never ended");
  }

  it("downloads the photo alone, reads no text, and describes it", async () => {
    const r = await mediaRig(
      [
        from(1, T0, photo("p1")),
        from(2, T0 + 60, doc("d1", "notes.txt")),
        from(3, T0, voice("v1")),
      ],
      { p1: "photo", d1: "Set list", v1: "Rehearsal at six" },
      { extractAttachment: noText },
    );
    // Copies were not kept when the photo was first synced.
    const boot = await syncAll(r.source, null);
    expect([...latestDocs(boot.pages).keys()]).toEqual([DAY]);
    r.sim.calls.length = 0;

    const extract = vi.fn();
    const transcribe = vi.fn();
    const pictures = fakePictures();
    r.remake({ pictures, extractAttachment: extract, transcribeAudio: transcribe });
    const page = await r.source.syncContent(null, { content: "pictures", signal });
    expect(downloads(r)).toBe(1);
    expect(pictures.considered.map((p) => p.read)).toEqual(["failed"]);
    expect(extract).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
    expect(page).toMatchObject({ hasMore: false, seen: 1, failed: 0 });
    expect(page.documents.map((d) => d.metadata.contentState)).toEqual(["description"]);
    expect(page.documents[0]!.externalId.startsWith(`${DAY}/att/`)).toBe(true);

    // A later render of the day keeps the document, though the host lost its record.
    r.remake({ pictures: fakePictures(), extractAttachment: noText });
    r.sim.pushNew(CHAT.id, { text: "See you there", date: T0 + 120 });
    const later = await syncAll(r.source, boot.cursor);
    expect(later.pages.flatMap((p) => p.deletedExternalIds)).toEqual([]);
    expect([...latestDocs(later.pages).keys()]).toContain(page.documents[0]!.externalId);

    // Once the message is deleted, the document goes with it.
    r.sim.pushDelete(CHAT.id, [1]);
    const gone = await syncAll(r.source, later.cursor);
    expect(gone.pages.flatMap((p) => p.deletedExternalIds)).toContain(
      page.documents[0]!.externalId,
    );
  });

  it("reads a PDF an earlier sync could not, and downloads one it has already read no more", async () => {
    let readable = false;
    const extract = vi.fn((data: Uint8Array): Promise<ExtractionResult> =>
      Promise.resolve(
        readable || decode(data) === "Invented lease"
          ? { text: decode(data), truncated: false }
          : { text: "", truncated: false, noText: true },
      ),
    );
    const r = await mediaRig(
      [
        from(1, T0, doc("d1", "lease.pdf", 64, PDF)),
        from(2, T0 + 60, doc("d2", "scan.pdf", 65, PDF)),
        from(3, T0 + 120, photo("p1")),
      ],
      { d1: "Invented lease", d2: "Invented scan", p1: "photo" },
      { extractAttachment: extract },
    );
    const boot = await syncAll(r.source, null);
    expect(latestDocs(boot.pages).size).toBe(2);
    readable = true;
    const before = downloads(r);
    const documents = await drainPass(r, "pdfs");
    expect(downloads(r)).toBe(before + 1);
    expect(documents.map((d) => d.content).sort()).toEqual(["Invented lease", "Invented scan"]);

    // The next render shows what the pass read.
    r.sim.pushNew(CHAT.id, { text: "Signed", date: T0 + 180 });
    const later = await syncAll(r.source, boot.cursor);
    expect(latestDocs(later.pages).size).toBe(3);
  });

  it("returns nothing for a file Telegram no longer has, and records nothing about it", async () => {
    const r = await mediaRig(
      [from(1, T0, photo("p1"))],
      { p1: "ticket" },
      { extractAttachment: echoExtractor() },
    );
    await syncAll(r.source, null);
    const stored = r.provider.getArchive().getMessages(CHAT.id, [1]).get(1);
    r.sim.setMedia("p1", "gone");
    r.remake({ pictures: fakePictures() });
    const page = await r.source.syncContent(null, { content: "pictures", signal });
    expect(page).toMatchObject({ documents: [], hasMore: false, seen: 1, failed: 1 });
    expect(r.provider.getArchive().getMessages(CHAT.id, [1]).get(1)).toEqual(stored);
  });

  it("goes on from the saved position after a restart, newest first", async () => {
    const photos = Array.from({ length: 13 }, (_, i) =>
      from(i + 1, T0 + i * 60, photo(`p${i}`, 64 + i)),
    );
    const bytes = Object.fromEntries(photos.map((_, i) => [`p${i}`, `photo ${i}`]));
    const r = await mediaRig(photos, bytes, { extractAttachment: noText });
    await syncAll(r.source, null);
    r.remake({ pictures: fakePictures() });
    const first = await r.source.syncContent(null, { content: "pictures", signal });
    expect(first).toMatchObject({ hasMore: true, seen: 10 });
    await r.restart({ pictures: fakePictures() });
    const second = await r.source.syncContent(JSON.parse(JSON.stringify(first.cursor)), {
      content: "pictures",
      signal,
    });
    expect(second).toMatchObject({ hasMore: false, seen: 3 });
    const ids = [...first.documents, ...second.documents].map((d) => d.externalId);
    expect(new Set(ids).size).toBe(13);
  });

  it("waits where it is when Telegram asks to slow down", async () => {
    const r = await mediaRig(
      [from(1, T0, photo("p1")), from(2, T0 + 60, photo("p2", 65))],
      { p1: "one", p2: "two" },
      { extractAttachment: noText },
    );
    await syncAll(r.source, null);
    r.remake({ pictures: fakePictures() });
    r.provider.getArchive().recordMediaFlood(600);
    const before = downloads(r);
    const page = await r.source.syncContent(null, { content: "pictures", signal });
    expect(page).toMatchObject({ documents: [], hasMore: true, wait: true });
    expect(downloads(r)).toBe(before);
  });

  it("asks Telegram for nothing when copies are switched off", async () => {
    const r = await mediaRig(
      [from(1, T0, photo("p1"))],
      { p1: "one" },
      { extractAttachment: noText },
    );
    await syncAll(r.source, null);
    const before = downloads(r);
    expect(await drainPass(r, "pictures")).toEqual([]);
    expect(downloads(r)).toBe(before);
  });
});
