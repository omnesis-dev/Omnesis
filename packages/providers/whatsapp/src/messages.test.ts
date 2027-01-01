// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect, beforeEach, vi } from "vitest";
import { fakePictures } from "@omnesis/source-sdk/testing";
import {
  AudioUnreadableError,
  attachmentDocumentIds,
  deriveAttachmentStableId,
  resolveAttachmentConfig,
} from "@omnesis/core";
import { SourceId, ProviderId, SyncError } from "@omnesis/types";
import { WhatsAppMessagesSource } from "./messages.js";
import { MessageStore } from "./message-store.js";
import type { MediaDownloadFn, WhatsAppMessagesSourceOptions } from "./messages.js";
import type { StoredMessage, WhatsAppConnectionFailure } from "./types.js";
import type { AttachmentExtractFn, AttachmentInfo } from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";

function makeMsg(overrides: Partial<StoredMessage> = {}): StoredMessage {
  return {
    id: "msg-1",
    chatJid: "1234@s.whatsapp.net",
    senderJid: "1234@s.whatsapp.net",
    senderName: "Alice",
    fromMe: false,
    timestamp: 1709900000,
    type: "text",
    text: "Hello",
    ...overrides,
  };
}

describe("WhatsAppMessagesSource", () => {
  let store: MessageStore;
  let source: WhatsAppMessagesSource;

  beforeEach(() => {
    store = new MessageStore();
    source = new WhatsAppMessagesSource(store);
  });

  test("enabling vocabulary replays archived metadata once without reprocessing media", async () => {
    let enabled = false;
    const download = vi.fn();
    source = new WhatsAppMessagesSource(store, undefined, {
      isTranscriptionVocabularyEnabled: () => enabled,
      downloadMedia: download,
    });
    store.addMessages([makeMsg({ fromMe: true, text: "Lanternshift" })]);
    const initial = await source.sync(null);
    const idle = await source.sync(initial.cursor);
    expect(idle.documents).toEqual([]);
    enabled = true;
    const replay = await source.sync(idle.cursor);
    expect(replay.documents[0].metadata.selfAuthoredText?.[0].text).toBe("Lanternshift");
    expect(replay.documents[0].contentHash).toBe(initial.documents[0].contentHash);
    expect(download).not.toHaveBeenCalled();
    // A rejected metadata POST is replayed using its previous committed cursor.
    const retry = await source.sync(idle.cursor);
    expect(retry.documents).toEqual(replay.documents);
    const committed = await source.sync(retry.cursor);
    expect(committed.documents).toEqual([]);
    const restarted = new WhatsAppMessagesSource(store, undefined, {
      isTranscriptionVocabularyEnabled: () => enabled,
    });
    expect((await restarted.sync(committed.cursor)).documents).toEqual([]);
    enabled = false;
    const disabled = await source.sync(committed.cursor);
    enabled = true;
    expect((await source.sync(disabled.cursor)).documents).toEqual([]);
  });

  test("interrupted metadata replay survives disable, successful ordinary sync and source restart", async () => {
    let enabled = false;
    const options = { isTranscriptionVocabularyEnabled: () => enabled };
    source = new WhatsAppMessagesSource(store, undefined, options);
    store.addMessages([makeMsg({ fromMe: true, text: "Lanternshift" })]);
    const initial = await source.sync(null);
    const idle = await source.sync(initial.cursor);
    enabled = true;
    const rejected = await source.sync(idle.cursor);
    expect(rejected.documents[0].metadata.selfAuthoredText?.[0].text).toBe("Lanternshift");
    // The enabled page is rejected; its cursor never reaches durable gateway state.
    enabled = false;
    const ordinary = await source.sync(idle.cursor);
    expect(ordinary.documents[0].metadata.selfAuthoredText).toBeUndefined();
    const ordinaryCommitted = await source.sync(ordinary.cursor);
    expect(ordinaryCommitted.documents).toEqual([]);
    source = new WhatsAppMessagesSource(store, undefined, options);
    enabled = true;
    const recovered = await source.sync(ordinaryCommitted.cursor);
    expect(recovered.documents[0].metadata.selfAuthoredText?.[0].text).toBe("Lanternshift");
    expect(recovered.documents[0].contentHash).toBe(initial.documents[0].contentHash);
    const completed = await source.sync(recovered.cursor);
    expect(completed.documents).toEqual([]);
    enabled = false;
    const disabled = await source.sync(completed.cursor);
    enabled = true;
    expect((await source.sync(disabled.cursor)).documents).toEqual([]);
  });

  test("sync fails while the link is down and drains the buffer once it is back", async () => {
    let failure: WhatsAppConnectionFailure | null = {
      kind: "network",
      message: "WhatsApp reconnect failed after 10 attempts",
    };
    source = new WhatsAppMessagesSource(store, undefined, { connectionFailure: () => failure });
    store.addMessages([makeMsg()]);

    await expect(source.sync(null)).rejects.toMatchObject({
      kind: "network",
      message: "WhatsApp reconnect failed after 10 attempts",
    });

    failure = null;
    const recovered = await source.sync(null);
    expect(recovered.documents).toHaveLength(1);
  });

  test("a sync before WhatsApp delivered its queue drains the store and dates no read", async () => {
    let caughtUp = false;
    source = new WhatsAppMessagesSource(store, undefined, { isCaughtUp: () => caughtUp });
    store.addMessages([makeMsg()]);
    const behind = await source.sync(null);
    expect(behind.documents).toHaveLength(1);
    expect(behind.frontier).toEqual({ upstreamRead: false });

    caughtUp = true;
    expect((await source.sync(behind.cursor)).frontier).toBeUndefined();
  });

  test("has correct id and providerId", () => {
    expect(source.id).toBe(SourceId("whatsapp-messages"));
    expect(source.providerId).toBe(ProviderId("whatsapp"));
  });

  test.each(["foreign", "legacy"])(
    "a %s cursor cannot acknowledge this archive's pending page",
    async (kind) => {
      store.addMessages([makeMsg()]);
      const first = await source.sync(null);
      const cursor = { ...first.cursor };
      if (kind === "legacy") delete cursor.storeId;
      else cursor.storeId = "another-archive";
      const replay = await source.sync(cursor);
      expect(replay.documents).toEqual(first.documents);
      expect(replay.cursor.storeId).toBe(store.storeId);
      const confirmed = await source.sync(replay.cursor);
      expect(confirmed.documents).toEqual([]);
    },
  );

  test("a failed post replays its page using the last confirmed archive cursor", async () => {
    const confirmed = await source.sync(null);
    store.addMessages([makeMsg()]);
    const failed = await source.sync(confirmed.cursor);
    const replay = await source.sync(confirmed.cursor);
    expect(replay.documents).toEqual(failed.documents);
    expect(replay.cursor.storeId).toBe(store.storeId);
    expect((await source.sync(replay.cursor)).documents).toEqual([]);
  });

  test("returns empty result when no messages buffered", async () => {
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(0);
    expect(result.deletedExternalIds).toHaveLength(0);
    expect(result.hasMore).toBe(true); // history sync not complete
  });

  test("produces documents from buffered messages", async () => {
    store.addMessages([
      makeMsg({ id: "1", text: "Hello" }),
      makeMsg({ id: "2", text: "World", timestamp: 1709900060 }),
    ]);
    store.addChats([{ jid: "1234@s.whatsapp.net", name: "Alice", isGroup: false }]);

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].externalId).toBe("1234@s.whatsapp.net:2024-03-08");
    expect(result.documents[0].content).toContain("Hello");
    expect(result.documents[0].content).toContain("World");
  });

  test("groups messages from different chats into separate documents", async () => {
    store.addMessages([
      makeMsg({ id: "1", chatJid: "aaa@s.whatsapp.net" }),
      makeMsg({ id: "2", chatJid: "bbb@s.whatsapp.net" }),
    ]);

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(2);
  });

  test("groups messages from different days into separate documents", async () => {
    store.addMessages([
      makeMsg({ id: "1", timestamp: 1709900000 }), // 2024-03-08
      makeMsg({ id: "2", timestamp: 1709900000 + 86400 }), // 2024-03-09
    ]);

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(2);
  });

  test("reports hasMore=true during bootstrap", async () => {
    store.addMessages([makeMsg()]);
    store.setHistorySyncState("streaming");

    const result = await source.sync(null);
    expect(result.hasMore).toBe(true);
    expect(result.progress?.phase).toBe("bootstrap");
  });

  test("reports incremental progress when new messages buffered", async () => {
    // Drain the bootstrap so we're firmly in incremental mode.
    store.setHistorySyncState("complete");
    store.addMessages([makeMsg({ id: "boot" })]);
    const r1 = await source.sync(null);
    expect(r1.hasMore).toBe(false);

    // Push a new message into the buffer (push-based incremental).
    store.addMessages([makeMsg({ id: "live", timestamp: 1709900000 + 60 })]);

    const r2 = await source.sync(r1.cursor);
    expect(r2.progress).toBeDefined();
    expect(r2.progress!.phase).toBe("incremental");
    expect(r2.progress!.processed).toBeGreaterThan(0);
  });

  test("reports hasMore=false after history sync complete and buffer empty", async () => {
    store.addMessages([makeMsg()]);
    store.setHistorySyncState("complete");

    const result = await source.sync(null);
    expect(result.hasMore).toBe(false);

    const cursor = result.cursor as any;
    expect(cursor.phase).toBe("incremental");
    expect(cursor.committedSeq).toBeGreaterThan(0);
  });

  test("second sync only returns new messages", async () => {
    store.addMessages([makeMsg({ id: "1" })]);
    const r1 = await source.sync(null);
    expect(r1.documents).toHaveLength(1);

    // No new messages
    store.setHistorySyncState("complete");
    const r2 = await source.sync(r1.cursor);
    expect(r2.documents).toHaveLength(0);

    // New message arrives
    store.addMessages([makeMsg({ id: "2", timestamp: 1709900100 })]);
    const r3 = await source.sync(r2.cursor);
    expect(r3.documents).toHaveLength(1);
  });

  test("re-emits a day when the prior POST failed (cursor not advanced)", async () => {
    store.setHistorySyncState("complete");
    store.addMessages([makeMsg({ id: "1" })]);
    const r1 = await source.sync(null);
    expect(r1.documents).toHaveLength(1);

    // Simulate a failed gateway POST: the engine does NOT persist r1.cursor, so
    // the next cycle calls sync() with the ORIGINAL cursor — the day must
    // re-emit (commit-gating; no silent loss).
    const r2 = await source.sync(null);
    expect(r2.documents).toHaveLength(1);

    // A confirmed commit (cursor advances) then clears it.
    const r3 = await source.sync(r2.cursor);
    expect(r3.documents).toHaveLength(0);
  });

  test("coverage reflects history-sync state: 'unknown' mid-bootstrap, 'complete' when sealed, 'partial' when interrupted", async () => {
    // Still streaming — the window may yet complete or stall, so the corpus's
    // wholeness genuinely isn't known yet.
    store.setHistorySyncState("streaming");
    store.addMessages([makeMsg({ id: "0" })]);
    const r0 = await source.sync(null);
    expect(r0.progress?.coverage).toBe("unknown");

    store.setHistorySyncState("complete");
    store.addMessages([makeMsg({ id: "1", timestamp: 1709900050 })]);
    const r1 = await source.sync(r0.cursor);
    // The recent-window sync is sealed → the synced corpus is whole.
    expect(r1.progress?.coverage).toBe("complete");

    // An interrupted bootstrap is truncated → surface "partial" so the UI can
    // point at re-pair / the backup import.
    store.setHistorySyncState("interrupted");
    store.addMessages([makeMsg({ id: "2", timestamp: 1709900100 })]);
    const r2 = await source.sync(r1.cursor);
    expect(r2.progress?.coverage).toBe("partial");
  });

  test("reports 'unknown' coverage even on a quiet poll with no new messages", async () => {
    // Still streaming, but this particular poll drains nothing (e.g. the
    // phone hasn't sent anything new since the last check). `progress` must
    // still surface the bootstrap's unresolved coverage rather than going
    // silent — an absent field reads as "not applicable", which is false here.
    store.setHistorySyncState("streaming");
    const r = await source.sync(null);
    expect(r.documents).toHaveLength(0);
    expect(r.progress?.coverage).toBe("unknown");
  });

  test("the page that first knows the history is whole says so, having drained nothing", async () => {
    // The seal fires on a quiet timer — no batches for two minutes, or a
    // settle window for an account that received none — so by construction the
    // page that first knows is a page with nothing to report. Gating the claim
    // on having processed something withheld precisely the all-clear, and left
    // a sealed account describing itself as unable to tell.
    store.setHistorySyncState("streaming");
    store.addMessages([makeMsg({ id: "0" })]);
    const r0 = await source.sync(null);
    expect(r0.progress?.coverage).toBe("unknown");

    store.setHistorySyncState("complete");
    const sealed = await source.sync(r0.cursor);
    expect(sealed.documents).toHaveLength(0);
    expect(sealed.progress?.coverage).toBe("complete");
  });

  test("every page names the same subject, so a revision reads as one", async () => {
    // The host combines claims from different subjects by keeping the weakest
    // and treats a repeat of one subject as a revision. WhatsApp has one
    // subject, so its bootstrap pages must agree on the name or the seal would
    // be outranked by the pages that preceded it.
    store.setHistorySyncState("streaming");
    store.addMessages([makeMsg({ id: "0" })]);
    const r0 = await source.sync(null);
    store.setHistorySyncState("complete");
    const r1 = await source.sync(r0.cursor);
    expect(r0.progress?.coverageSubject).toBeDefined();
    expect(r1.progress?.coverageSubject).toBe(r0.progress?.coverageSubject);
  });

  test("tombstones a day-doc when every message in it is deleted", async () => {
    store.setHistorySyncState("complete");
    store.addMessages([makeMsg({ id: "1", text: "see https://example.com" })]);
    const r1 = await source.sync(null);
    expect(r1.documents).toHaveLength(1);
    const dayKey = r1.documents[0].externalId; // 1234@s.whatsapp.net:2024-03-08

    // Delete the only message in the day, then sync again (committed cursor).
    store.markDeleted("1234@s.whatsapp.net", "1", makeMsg().timestamp);
    const r2 = await source.sync(r1.cursor);
    expect(r2.documents).toHaveLength(0);
    expect(r2.deletedExternalIds).toContain(dayKey);
  });

  test("cursor tracks lastTimestamp", async () => {
    store.addMessages([
      makeMsg({ id: "1", timestamp: 1000 }),
      makeMsg({ id: "2", timestamp: 2000 }),
    ]);

    const result = await source.sync(null);
    const cursor = result.cursor as any;
    expect(cursor.lastTimestamp).toBe(2000);
  });

  describe("attachment extraction", () => {
    function makeDocMsg(overrides: Partial<StoredMessage> = {}): StoredMessage {
      return {
        id: "doc-msg-1",
        chatJid: "1234@s.whatsapp.net",
        senderJid: "1234@s.whatsapp.net",
        senderName: "Alice",
        fromMe: false,
        timestamp: 1709900000,
        type: "document",
        text: "Here's the report",
        media: {
          mimetype: "application/pdf",
          filename: "report.pdf",
          fileLength: 2048,
          url: "https://mmg.whatsapp.net/doc/abc",
          directPath: "/v/t62.abc/doc",
          mediaKey: "AQID", // base64 of [1,2,3]
          mediaKeyTimestamp: 1709900000,
        },
        ...overrides,
      };
    }

    function createAttSource(opts: {
      downloadMedia?: MediaDownloadFn;
      extractAttachment?: AttachmentExtractFn;
      mediaAttemptsPerPage?: number;
      pictures?: SourcePictures;
      readsVideos?: boolean;
    }) {
      return new WhatsAppMessagesSource(store, undefined, {
        attachmentConfig: resolveAttachmentConfig(
          { extractAttachments: true },
          { includeVideoTypes: opts.readsVideos },
        ),
        ...opts,
      });
    }

    test("extracts document attachment and creates separate document", async () => {
      const mockDownload = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      }));
      const mockExtract = vi.fn(async () => ({
        text: "Extracted PDF text",
        pages: 3,
        truncated: false,
      }));
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
      });

      store.addMessages([makeDocMsg()]);
      store.addChats([{ jid: "1234@s.whatsapp.net", name: "Alice", isGroup: false }]);

      const result = await attSource.sync(null);
      expect(result.documents).toHaveLength(2);

      const convDoc = result.documents.find((d) => d.metadata.documentType === "conversation");
      const attDoc = result.documents.find((d) => d.metadata.documentType === "attachment");
      expect(convDoc).toBeDefined();
      expect(attDoc).toBeDefined();
      expect(attDoc!.title).toBe("report.pdf");
      expect(attDoc!.content).toBe("Extracted PDF text");
      expect(attDoc!.metadata.extra?.parentExternalId).toBe(convDoc!.externalId);
    });

    test("skips extraction when disabled", async () => {
      const defaultSource = new WhatsAppMessagesSource(store);
      store.addMessages([makeDocMsg()]);

      const result = await defaultSource.sync(null);
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].metadata.documentType).toBe("conversation");
    });

    test("handles download failure", async () => {
      const mockDownload = vi.fn(async () => ({
        kind: "transient" as const,
        error: "download-failed",
      }));
      const mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
      });

      store.addMessages([makeDocMsg()]);

      const result = await attSource.sync(null);
      expect(result.documents).toHaveLength(1);
      const atts = result.documents[0].metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("download-failed");
      expect(mockExtract).not.toHaveBeenCalled();
    });

    test("handles expired URL (download throws)", async () => {
      const mockDownload = vi.fn(async () => {
        throw new Error("URL expired");
      });
      const mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
      });

      store.addMessages([makeDocMsg()]);

      const result = await attSource.sync(null);
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].metadata.documentType).toBe("conversation");
      expect(mockExtract).not.toHaveBeenCalled();
    });

    test("OCRs an image attachment into a separate document", async () => {
      const mockDownload = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      }));
      const mockExtract = vi.fn(async () => ({
        text: "I like bananas",
        pages: 1,
        truncated: false,
      }));
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
      });

      // An image (a photo of text) flows through the same path as a document:
      // download → extract (OCR) → child attachment doc.
      store.addMessages([
        makeMsg({
          type: "image",
          text: "",
          media: {
            mimetype: "image/jpeg",
            fileLength: 1000,
            url: "https://mmg.whatsapp.net/img/abc",
            directPath: "/v/t62.abc/img",
            mediaKey: "AQID",
            mediaKeyTimestamp: 1709900000,
          },
        }),
      ]);
      store.addChats([{ jid: "1234@s.whatsapp.net", name: "Alice", isGroup: false }]);

      const result = await attSource.sync(null);
      expect(mockDownload).toHaveBeenCalledTimes(1);
      expect(mockExtract).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), "image/jpeg", {
        maxTextLength: expect.any(Number),
      });

      const attDoc = result.documents.find((d) => d.metadata.documentType === "attachment");
      expect(attDoc).toBeDefined();
      // No filename on the image → default "photo", matching the inline placeholder.
      expect(attDoc!.title).toBe("photo");
      expect(attDoc!.content).toBe("I like bananas");
    });

    describe("videos", () => {
      const CHAT = "1234@s.whatsapp.net";
      const video = (id: string, timestamp: number, keys = true): StoredMessage =>
        makeMsg({
          id,
          timestamp,
          type: "video",
          text: "",
          media: {
            mimetype: "video/mp4",
            fileLength: 90_000,
            seconds: 5,
            ...(keys
              ? { directPath: `/v/t62.abc/${id}`, mediaKey: "AQID", mediaKeyTimestamp: timestamp }
              : {}),
          },
        });
      const children = (docs: DocumentInput[]) =>
        docs.filter((d) => d.metadata.documentType === "attachment");
      const extractAttachment = vi.fn(async () => null) as unknown as AttachmentExtractFn;
      const downloading = () =>
        vi.fn(async () => ({ kind: "ok" as const, data: new Uint8Array([1, 2, 3]) }));

      beforeEach(() => {
        store.addChats([{ jid: CHAT, name: "Alice", isGroup: false }]);
      });

      test("stay placeholders, neither downloaded nor waited for, unless read", async () => {
        const downloadMedia = downloading();
        const pictures = fakePictures();
        const attSource = createAttSource({ downloadMedia, extractAttachment, pictures });
        store.addMessages([video("vid-1", 1709900000)]);
        const { documents } = await attSource.sync(null);
        expect(documents).toHaveLength(1);
        expect(documents[0]!.content).toContain("[Video 0:05]");
        expect(documents[0]!.metadata.extra?.attachments).toBeUndefined();
        expect(downloadMedia).not.toHaveBeenCalled();
        expect(store.hasDueMedia()).toBe(false);
        expect(store.mediaHealthStats().attachments.pending).toBe(0);
      });

      test("get a document saying what they are once read, those that waited included", async () => {
        const downloadMedia = downloading();
        const off = createAttSource({ downloadMedia, extractAttachment });
        store.addMessages([video("vid-1", 1709900000), video("keyless", 1709900001, false)]);
        const before = await off.sync(null);
        expect(children(before.documents)).toEqual([]);

        const pictures = fakePictures();
        const on = createAttSource({
          downloadMedia,
          extractAttachment,
          pictures,
          readsVideos: true,
        });
        const after = await on.sync(before.cursor);
        const [child] = children(after.documents);
        expect(child!.title).toBe("video");
        expect(child!.content).toMatch(/^Video sent by .+ on 2024-03-08 at /u);
        expect(pictures.considered).toEqual([
          expect.objectContaining({ externalId: child!.externalId, mimeType: "video/mp4" }),
        ]);
        // One that came without its key can never be had.
        expect(downloadMedia).toHaveBeenCalledTimes(1);
        // Settled: nothing is left to download or to wait for.
        expect(store.hasDueMedia()).toBe(false);
      });
    });

    describe("pictures no text was read from", () => {
      const DAY = 86_400;
      const picture = (id: string, timestamp: number, fileLength = 90_000): StoredMessage =>
        makeMsg({
          id,
          timestamp,
          type: "image",
          text: "",
          media: {
            mimetype: "image/jpeg",
            fileLength,
            url: `https://mmg.whatsapp.net/img/${id}`,
            directPath: `/v/t62.abc/${id}`,
            mediaKey: "AQID",
            mediaKeyTimestamp: timestamp,
          },
        });
      const downloadPicture: MediaDownloadFn = async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      });
      const noText: AttachmentExtractFn = async () => ({
        text: "",
        truncated: false,
        noText: true as const,
      });
      const noExtractor: AttachmentExtractFn = async () => ({
        text: "",
        truncated: false,
        noExtractor: true as const,
      });
      const attachmentsOf = (docs: DocumentInput[]) =>
        docs.filter((d) => d.metadata.documentType === "attachment");
      const markersOf = (docs: DocumentInput[]) =>
        docs.find((d) => d.metadata.documentType === "conversation")!.metadata.extra
          ?.attachments as AttachmentInfo[];

      beforeEach(() => {
        store.addChats([{ jid: "1234@s.whatsapp.net", name: "Alice", isGroup: false }]);
      });

      test("becomes a document saying what it is, on the first sync and on later ones", async () => {
        const pictures = fakePictures();
        const attSource = createAttSource({
          downloadMedia: downloadPicture,
          extractAttachment: noText,
          pictures,
        });
        store.addMessages([picture("img-1", 1709900000)]);
        const first = await attSource.sync(null);
        const [child] = attachmentsOf(first.documents);
        expect(child!.content).toMatch(/^Photo sent by .+ on 2024-03-08 at \d\d:\d\d/u);
        expect(child!.sourceCreatedAt).toBe(new Date(1709900000 * 1000).toISOString());
        expect(markersOf(first.documents)).toEqual([
          expect.objectContaining({
            extracted: false,
            reason: "no-text",
            attachmentId: expect.any(String),
          }),
        ]);
        expect(pictures.considered).toEqual([
          expect.objectContaining({
            externalId: child!.externalId,
            mimeType: "image/jpeg",
            read: "no-text",
          }),
        ]);

        store.addMessages([picture("img-2", 1709900000 + DAY)]);
        const second = await attSource.sync(first.cursor);
        expect(attachmentsOf(second.documents)).toHaveLength(1);
        expect(attachmentsOf(second.documents)[0]!.externalId).not.toBe(child!.externalId);
        // The first picture was settled: it is not downloaded or handed over again.
        expect(pictures.considered).toHaveLength(2);
      });

      test("has a document with no OCR configured, which later text replaces in place", async () => {
        let extract = noExtractor;
        const attSource = createAttSource({
          downloadMedia: downloadPicture,
          extractAttachment: (...args) => extract(...args),
          pictures: fakePictures(),
        });
        store.addMessages([picture("img-1", 1709900000)]);
        const first = await attSource.sync(null);
        const [described] = attachmentsOf(first.documents);
        expect(described).toBeDefined();
        expect(markersOf(first.documents)[0]).toMatchObject({ reason: "extraction-failed" });

        extract = async () => ({ text: "Platform 4", truncated: false });
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * DAY * 1000 });
        try {
          const later = await attSource.sync(first.cursor);
          expect(attachmentsOf(later.documents)).toEqual([
            expect.objectContaining({ externalId: described!.externalId, content: "Platform 4" }),
          ]);
        } finally {
          vi.useRealTimers();
        }
      });

      test("goes with its message, and only with the last one that carries it", async () => {
        const attSource = createAttSource({
          downloadMedia: downloadPicture,
          extractAttachment: noText,
          pictures: fakePictures(),
          mediaAttemptsPerPage: 5,
        });
        // Two copies of one photo published under one document keep sharing it;
        // another photo has its own.
        const chat = "1234@s.whatsapp.net";
        store.addMessages([
          makeMsg({ id: "hello", timestamp: 1709900000 }),
          picture("copy-1", 1709900001),
          picture("copy-2", 1709900002),
          picture("other", 1709900003, 120_000),
        ]);
        const copy = attachmentDocumentIds(
          `${chat}:2024-03-08`,
          deriveAttachmentStableId("photo", 90_000, "image/jpeg"),
        );
        for (const id of ["copy-1", "copy-2"]) {
          store.recordAttachmentDocuments(chat, "2024-03-08", id, copy);
        }
        const first = await attSource.sync(null);
        const [shared, other] = attachmentsOf(first.documents).map((doc) => doc.externalId);
        expect(attachmentsOf(first.documents)).toHaveLength(2);
        expect(first.deletedExternalIds).toEqual([]);

        store.markDeleted(chat, "copy-1", 1709900001);
        const second = await attSource.sync(first.cursor);
        expect(second.deletedExternalIds).toEqual([]);

        store.markDeleted(chat, "copy-2", 1709900002);
        const third = await attSource.sync(second.cursor);
        expect(third.deletedExternalIds).toEqual([shared]);
        // The page was refused: the next one names it again, and after that no more.
        const retry = await attSource.sync(second.cursor);
        expect(retry.deletedExternalIds).toEqual([shared]);
        store.addMessages([makeMsg({ id: "bye", timestamp: 1709900010 })]);
        const later = await attSource.sync(retry.cursor);
        expect(later.documents).toHaveLength(1);
        expect(later.deletedExternalIds).toEqual([]);
        expect(other).not.toBe(shared);
      });

      test("gives each copy of one file its own document, whichever is read again", async () => {
        let unavailable = "";
        const attSource = createAttSource({
          downloadMedia: async (msg) =>
            msg.id === unavailable
              ? { kind: "transient" as const, error: "timeout" }
              : { kind: "ok" as const, data: new TextEncoder().encode(msg.id) },
          extractAttachment: async (data) => ({
            text: `Text of ${new TextDecoder().decode(data)}`,
            truncated: false,
          }),
          mediaAttemptsPerPage: 5,
        });
        store.addMessages([picture("copy-1", 1709900001), picture("copy-2", 1709900002)]);
        const first = await attSource.sync(null);
        const ids = new Map(attachmentsOf(first.documents).map((d) => [d.content, d.externalId]));
        expect(new Set(ids.values()).size).toBe(2);

        // The first copy cannot be read again: the second does not take its place.
        unavailable = "copy-1";
        attSource.onResync();
        const again = await attSource.sync(first.cursor);
        expect(attachmentsOf(again.documents)).toEqual([
          expect.objectContaining({
            content: "Text of copy-2",
            externalId: ids.get("Text of copy-2"),
          }),
        ]);
      });

      test("goes with its message though attachments are no longer read", async () => {
        const reading = createAttSource({
          downloadMedia: downloadPicture,
          extractAttachment: async () => ({ text: "Platform 4", truncated: false }),
        });
        store.addMessages([makeMsg({ id: "hello" }), picture("img-1", 1709900001)]);
        const first = await reading.sync(null);
        const [child] = attachmentsOf(first.documents);
        store.markDeleted("1234@s.whatsapp.net", "img-1", 1709900001);
        const second = await source.sync(first.cursor);
        expect(second.deletedExternalIds).toEqual([child!.externalId]);
      });

      test("text read before documents were recorded goes with its message too", async () => {
        const attSource = createAttSource({
          downloadMedia: downloadPicture,
          extractAttachment: async () => ({ text: "Platform 4", truncated: false }),
        });
        store.addMessages([
          makeMsg({ id: "hello" }),
          picture("copy-1", 1709900001),
          picture("copy-2", 1709900002),
        ]);
        const first = await attSource.sync(null);
        const child = attachmentsOf(first.documents)[0]!;
        const forget = () =>
          (store as unknown as { db: { exec(sql: string): void } }).db.exec(
            "DELETE FROM attachment_documents",
          );
        forget();
        store.markDeleted("1234@s.whatsapp.net", "copy-1", 1709900001);
        const second = await attSource.sync(first.cursor);
        expect(second.deletedExternalIds).toEqual([]);
        forget();
        store.markDeleted("1234@s.whatsapp.net", "copy-2", 1709900002);
        const third = await attSource.sync(second.cursor);
        expect(third.deletedExternalIds).toEqual([child.externalId]);
      });

      test("the host turns down is a marker alone", async () => {
        const attSource = createAttSource({
          downloadMedia: downloadPicture,
          extractAttachment: async () => null,
          pictures: fakePictures(() => false),
        });
        store.addMessages([picture("img-1", 1709900000)]);
        const result = await attSource.sync(null);
        expect(attachmentsOf(result.documents)).toEqual([]);
        expect(markersOf(result.documents)[0]).toMatchObject({ reason: "extraction-failed" });
        expect(markersOf(result.documents)[0]!.attachmentId).toBeUndefined();
      });

      test("is a marker alone when the host keeps no small copies", async () => {
        const attSource = createAttSource({
          downloadMedia: downloadPicture,
          extractAttachment: noText,
        });
        store.addMessages([picture("img-1", 1709900000)]);
        const result = await attSource.sync(null);
        expect(attachmentsOf(result.documents)).toEqual([]);
        expect(markersOf(result.documents)).toEqual([
          {
            filename: "photo",
            mimeType: "image/jpeg",
            size: 90_000,
            extracted: false,
            reason: "no-text",
          },
        ]);
      });
    });

    describe("a resync limited to pictures or PDFs", () => {
      const signal = new AbortController().signal;
      const at = 1709900000;
      const media = (id: string, mimetype: string, fileLength: number, filename?: string) => ({
        mimetype,
        fileLength,
        ...(filename ? { filename } : {}),
        url: `https://mmg.whatsapp.net/m/${id}`,
        directPath: `/v/t62.abc/${id}`,
        mediaKey: "AQID",
        mediaKeyTimestamp: at,
      });
      const photo = (id: string, timestamp = at, size = 90_000) =>
        makeMsg({ id, timestamp, type: "image", text: "", media: media(id, "image/jpeg", size) });
      const pdf = (id: string, filename: string, timestamp = at) =>
        makeDocMsg({ id, timestamp, media: media(id, "application/pdf", 2048, filename) });
      const noText: AttachmentExtractFn = async () => ({
        text: "",
        truncated: false,
        noText: true,
      });
      const bytes: MediaDownloadFn = async (msg) => ({
        kind: "ok",
        data: new TextEncoder().encode(msg.id),
      });
      const children = (docs: DocumentInput[]) =>
        docs.filter((d) => d.metadata.documentType === "attachment");

      beforeEach(() => {
        store.addChats([{ jid: "1234@s.whatsapp.net", name: "Alice", isGroup: false }]);
      });

      test("downloads the photo alone, reads no text, and describes it", async () => {
        store.addMessages([
          photo("img-1"),
          pdf("doc-1", "agenda.pdf", at + 60),
          makeMsg({
            id: "voice-1",
            timestamp: at + 90,
            type: "audio",
            text: "",
            media: { ...media("voice-1", "audio/ogg", 900), isVoiceNote: true },
          }),
        ]);
        const before = createAttSource({
          downloadMedia: bytes,
          extractAttachment: noText,
          mediaAttemptsPerPage: 10,
        });
        const boot = await before.sync(null);
        expect(children(boot.documents)).toEqual([]);

        const download = vi.fn(bytes);
        const extract = vi.fn(noText);
        const transcribe = vi.fn();
        const pictures = fakePictures();
        const later = new WhatsAppMessagesSource(store, undefined, {
          attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
          downloadMedia: download,
          extractAttachment: extract,
          transcribeAudio: transcribe,
          pictures,
        });
        const page = await later.syncContent(null, { content: "pictures", signal });
        expect(download.mock.calls.map(([msg]) => msg.id)).toEqual(["img-1"]);
        expect(extract).not.toHaveBeenCalled();
        expect(transcribe).not.toHaveBeenCalled();
        expect(pictures.considered.map((p) => p.read)).toEqual(["failed"]);
        expect(page).toMatchObject({ hasMore: false, seen: 1, failed: 0 });
        expect(page.documents.map((d) => d.metadata.contentState)).toEqual(["description"]);
        const [child] = page.documents;

        // A later render of the day keeps the document.
        store.addMessages([makeMsg({ id: "msg-9", timestamp: at + 120, text: "See you there" })]);
        const next = await later.sync(boot.cursor);
        expect(next.documents).toHaveLength(1);
        expect(next.deletedExternalIds).toEqual([]);

        // Once the message is deleted, the document goes with it.
        store.markDeleted("1234@s.whatsapp.net", "img-1", at);
        const gone = await later.sync(next.cursor);
        expect(gone.deletedExternalIds).toContain(child!.externalId);
      });

      test("gives a picture the id an ordinary render would", async () => {
        store.addMessages([photo("img-1"), photo("img-2", at + 60)]);
        const pictures = fakePictures();
        const narrow = createAttSource({
          downloadMedia: bytes,
          extractAttachment: noText,
          pictures,
        });
        const page = await narrow.syncContent(null, { content: "pictures", signal });
        const full = createAttSource({
          downloadMedia: bytes,
          extractAttachment: noText,
          pictures: fakePictures(),
          mediaAttemptsPerPage: 10,
        });
        const ids = (docs: DocumentInput[]) => docs.map((d) => d.externalId).sort();
        expect(page.documents).toHaveLength(2);
        expect(ids(children((await full.sync(null)).documents))).toEqual(ids(page.documents));
      });

      test("reads a PDF an earlier sync could not", async () => {
        store.addMessages([pdf("doc-1", "scan.pdf"), photo("img-1", at + 60)]);
        let extract = noText;
        const download = vi.fn(bytes);
        const attSource = createAttSource({
          downloadMedia: download,
          extractAttachment: (...args) => extract(...args),
          mediaAttemptsPerPage: 10,
        });
        const boot = await attSource.sync(null);
        expect(children(boot.documents)).toEqual([]);
        extract = async () => ({ text: "Invented lease", truncated: false });
        download.mockClear();
        const page = await attSource.syncContent(null, { content: "pdfs", signal });
        expect(download.mock.calls.map(([msg]) => msg.id)).toEqual(["doc-1"]);
        expect(page.documents.map((d) => d.content)).toEqual(["Invented lease"]);
        page.committed!();
        expect(store.getMessageById("1234@s.whatsapp.net", "doc-1")?.mediaState).toBe("done");
      });

      test("a pass stopped or cut short before its page is committed leaves the PDF as it was", async () => {
        store.addMessages([pdf("doc-1", "scan.pdf")]);
        const make = (extractAttachment: AttachmentExtractFn) =>
          createAttSource({ downloadMedia: bytes, extractAttachment, mediaAttemptsPerPage: 10 });
        const stored = () => store.getMessageById("1234@s.whatsapp.net", "doc-1");
        await make(noText).sync(null);
        const before = stored();
        expect(before?.mediaState).toBe("empty");

        const readable: AttachmentExtractFn = async () => ({
          text: "Invented lease",
          truncated: false,
        });
        const lost = await make(readable).syncContent(null, { content: "pdfs", signal });
        expect(lost.documents.map((d) => d.content)).toEqual(["Invented lease"]);
        expect(stored()).toEqual(before);

        // The next pass, in a new process, reads the same file into the same document.
        const again = await make(readable).syncContent(null, { content: "pdfs", signal });
        expect(again.documents).toEqual(lost.documents);
        again.committed!();
        expect(stored()?.mediaState).toBe("done");
      });

      test("returns nothing for a file that is gone, and records nothing about it", async () => {
        store.addMessages([photo("img-1")]);
        const boot = createAttSource({ downloadMedia: bytes, extractAttachment: noText });
        await boot.sync(null);
        const stored = store.getMessageById("1234@s.whatsapp.net", "img-1");
        const later = createAttSource({
          downloadMedia: async () => ({ kind: "terminal", error: "gone" }),
          extractAttachment: noText,
          pictures: fakePictures(),
        });
        const page = await later.syncContent(null, { content: "pictures", signal });
        expect(page).toMatchObject({ documents: [], hasMore: false, seen: 1, failed: 1, gone: 1 });
        expect(store.getMessageById("1234@s.whatsapp.net", "img-1")).toEqual(stored);
      });

      test("goes on from the saved position, newest first", async () => {
        store.addMessages(
          Array.from({ length: 7 }, (_, i) => photo(`img-${i}`, at + i * 60, 90_000 + i)),
        );
        const download = vi.fn(bytes);
        const make = () =>
          createAttSource({
            downloadMedia: download,
            extractAttachment: noText,
            pictures: fakePictures(),
          });
        const first = await make().syncContent(null, { content: "pictures", signal });
        expect(first).toMatchObject({ hasMore: true, seen: 5 });
        const second = await make().syncContent(JSON.parse(JSON.stringify(first.cursor)), {
          content: "pictures",
          signal,
        });
        expect(second).toMatchObject({ hasMore: false, seen: 2 });
        expect(download.mock.calls.map(([msg]) => msg.id)).toEqual(
          [6, 5, 4, 3, 2, 1, 0].map((i) => `img-${i}`),
        );
      });

      test("leaves the rest for later when the phone answers for none, and always moves on", async () => {
        store.addMessages(
          Array.from({ length: 5 }, (_, i) => photo(`img-${i}`, at + i * 60, 90_000 + i)),
        );
        const asked: string[] = [];
        const attSource = createAttSource({
          downloadMedia: async (msg) => {
            asked.push(msg.id);
            return { kind: "transient", error: "the phone did not answer", phoneSilent: true };
          },
          extractAttachment: noText,
          pictures: fakePictures(),
        });
        const page = await attSource.syncContent(null, { content: "pictures", signal });
        expect(page).toMatchObject({ hasMore: true, wait: true, seen: 3, failed: 3, gone: 0 });
        const rest = await attSource.syncContent(page.cursor, { content: "pictures", signal });
        expect(rest).toMatchObject({ hasMore: false, seen: 2, failed: 2 });
        expect(asked).toEqual(["img-4", "img-3", "img-2", "img-1", "img-0"]);
      });

      test("goes on past files the phone does not answer for while it answers for others", async () => {
        store.addMessages(
          Array.from({ length: 5 }, (_, i) => photo(`img-${i}`, at + i * 60, 90_000 + i)),
        );
        const attSource = createAttSource({
          downloadMedia: async (msg) =>
            msg.id === "img-2"
              ? bytes(msg)
              : { kind: "transient", error: "the phone did not answer", phoneSilent: true },
          extractAttachment: noText,
          pictures: fakePictures(),
        });
        const page = await attSource.syncContent(null, { content: "pictures", signal });
        expect(page).toMatchObject({ hasMore: false, seen: 5, failed: 4 });
      });

      test("asks once more for a file the ordinary syncs gave up on", async () => {
        store.addMessages([photo("img-1")]);
        store.recordMediaOutcome("1234@s.whatsapp.net", "img-1", {
          kind: "terminal",
          error: "gave up",
        });
        expect(store.getMessageById("1234@s.whatsapp.net", "img-1")?.mediaState).toBe(
          "unavailable",
        );
        const attSource = createAttSource({
          downloadMedia: bytes,
          extractAttachment: noText,
          pictures: fakePictures(),
        });
        const page = await attSource.syncContent(null, { content: "pictures", signal });
        expect(page).toMatchObject({ seen: 1, failed: 0, gone: 0 });
        expect(page.documents).toHaveLength(1);
      });

      test("asks the phone for an expired file only while reading older content again", async () => {
        store.addMessages([photo("img-1")]);
        const download = vi.fn<MediaDownloadFn>(async () => ({ kind: "transient", error: "403" }));
        const attSource = createAttSource({
          downloadMedia: download,
          extractAttachment: noText,
          pictures: fakePictures(),
        });
        await attSource.sync(null);
        expect(download.mock.calls.map(([, options]) => options?.askPhone)).toEqual([undefined]);
        download.mockClear();
        await attSource.syncContent(null, { content: "pictures", signal });
        expect(download.mock.calls.map(([, options]) => options?.askPhone)).toEqual([true]);
      });

      test("counts a picture without a download key as gone, and one that may come later as not", async () => {
        const keyless = photo("img-1");
        store.addMessages([
          { ...keyless, media: { ...keyless.media!, mediaKey: undefined } },
          photo("img-2", at + 60, 91_000),
        ]);
        const attSource = createAttSource({
          downloadMedia: async () => ({ kind: "transient", error: "socket hang up" }),
          extractAttachment: noText,
          pictures: fakePictures(),
        });
        const page = await attSource.syncContent(null, { content: "pictures", signal });
        expect(page).toMatchObject({ hasMore: false, seen: 2, failed: 2, gone: 1 });
      });

      test("waits where it is while the link is down", async () => {
        store.addMessages([photo("img-1"), photo("img-2", at + 60, 91_000)]);
        const attSource = createAttSource({
          downloadMedia: async (msg) =>
            msg.id === "img-2"
              ? bytes(msg)
              : { kind: "transient", error: "socket-disconnected", offline: true },
          extractAttachment: noText,
          pictures: fakePictures(),
        });
        const page = await attSource.syncContent(null, { content: "pictures", signal });
        expect(page).toMatchObject({ hasMore: true, wait: true, seen: 1, failed: 0 });
        expect(page.cursor).toMatchObject({ id: "img-2" });
        const again = await attSource.syncContent(page.cursor, { content: "pictures", signal });
        expect(again).toMatchObject({ documents: [], hasMore: true, wait: true, seen: 0 });
      });

      test("asks WhatsApp for nothing when copies are switched off", async () => {
        store.addMessages([photo("img-1")]);
        const download = vi.fn(bytes);
        const attSource = createAttSource({ downloadMedia: download, extractAttachment: noText });
        const page = await attSource.syncContent(null, { content: "pictures", signal });
        expect(page).toMatchObject({ documents: [], hasMore: false, seen: 0 });
        expect(download).not.toHaveBeenCalled();
      });
    });

    test("does not extract audio or video messages (handled inline / no extractor)", async () => {
      const mockDownload = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      }));
      const mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
      });

      store.addMessages([
        makeMsg({
          id: "audio-1",
          type: "audio",
          media: { mimetype: "audio/ogg", fileLength: 1000, isVoiceNote: true },
        }),
        makeMsg({
          id: "video-1",
          type: "video",
          timestamp: 1709900060,
          media: { mimetype: "video/mp4", fileLength: 1000 },
        }),
      ]);

      const result = await attSource.sync(null);
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].metadata.documentType).toBe("conversation");
      expect(mockExtract).not.toHaveBeenCalled();
    });

    test("skips unsupported MIME types", async () => {
      const mockDownload = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      }));
      const mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
      });

      store.addMessages([
        makeDocMsg({
          media: {
            mimetype: "application/zip",
            filename: "archive.zip",
            fileLength: 1000,
            url: "https://example.com",
            mediaKey: "abc",
          },
        }),
      ]);

      const result = await attSource.sync(null);
      expect(result.documents).toHaveLength(1);
      const atts = result.documents[0].metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("type-excluded");
      expect(mockDownload).not.toHaveBeenCalled();
    });

    test("skips oversized documents", async () => {
      const mockDownload = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      }));
      const mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
      });

      store.addMessages([
        makeDocMsg({
          media: {
            mimetype: "application/pdf",
            filename: "huge.pdf",
            fileLength: 100_000_000,
            url: "https://example.com",
            mediaKey: "abc",
          },
        }),
      ]);

      const result = await attSource.sync(null);
      expect(result.documents).toHaveLength(1);
      const atts = result.documents[0].metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("too-large");
      expect(mockDownload).not.toHaveBeenCalled();
    });

    test("multiple document messages produce multiple attachment docs", async () => {
      const mockDownload = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      }));
      const mockExtract = vi.fn(async () => ({ text: "Extracted", pages: 1, truncated: false }));
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
        mediaAttemptsPerPage: 2,
      });

      store.addMessages([
        makeDocMsg({ id: "doc-1", timestamp: 1709900000 }),
        makeDocMsg({
          id: "doc-2",
          timestamp: 1709900060,
          media: {
            mimetype: "application/pdf",
            filename: "invoice.pdf",
            fileLength: 1024,
            url: "https://example.com",
            mediaKey: "abc",
          },
        }),
      ]);

      const result = await attSource.sync(null);
      expect(result.documents).toHaveLength(3); // 1 conversation + 2 attachments
      const attDocs = result.documents.filter((d) => d.metadata.documentType === "attachment");
      expect(attDocs).toHaveLength(2);
    });

    test("extraction failure returns null", async () => {
      const mockDownload = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      }));
      const mockExtract = vi.fn(async () => null);
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
      });

      store.addMessages([makeDocMsg()]);

      const result = await attSource.sync(null);
      expect(result.documents).toHaveLength(1);
      const atts = result.documents[0].metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("extraction-failed");
    });

    test("skips when no download keys", async () => {
      const mockDownload = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      }));
      const mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource({
        downloadMedia: mockDownload as MediaDownloadFn,
        extractAttachment: mockExtract as AttachmentExtractFn,
      });

      store.addMessages([
        makeDocMsg({
          media: {
            mimetype: "application/pdf",
            filename: "report.pdf",
            fileLength: 1024,
            // no url, directPath, or mediaKey
          },
        }),
      ]);

      const result = await attSource.sync(null);
      expect(result.documents).toHaveLength(1);
      const atts = result.documents[0].metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("download-failed");
      expect(mockDownload).not.toHaveBeenCalled();
    });
  });

  describe("dataCutoff", () => {
    test("filters out documents older than the cutoff", async () => {
      // timestamp 1709900000 = 2024-03-08T14:13:20Z
      const cutoff = "2024-03-09T00:00:00Z";
      const cutoffSource = new WhatsAppMessagesSource(store, undefined, { dataCutoff: cutoff });

      store.addMessages([
        makeMsg({ id: "1", timestamp: 1709900000 }), // 2024-03-08 — before cutoff
      ]);

      const result = await cutoffSource.sync(null);
      expect(result.documents).toHaveLength(0);
    });

    test("keeps documents at or after the cutoff", async () => {
      // 2024-03-09T00:00:00Z = 1709942400
      const cutoff = "2024-03-09T00:00:00Z";
      const cutoffSource = new WhatsAppMessagesSource(store, undefined, { dataCutoff: cutoff });

      store.addMessages([
        makeMsg({ id: "1", timestamp: 1709942400 }), // exactly at cutoff
        makeMsg({ id: "2", timestamp: 1709942460 }), // 1 minute after
      ]);

      const result = await cutoffSource.sync(null);
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].content).toContain("Hello");
    });

    test("filters old messages but keeps recent ones from the same day-chat", async () => {
      // Mix of old and new messages in different day-chat keys
      const cutoff = "2024-03-09T00:00:00Z";
      const cutoffSource = new WhatsAppMessagesSource(store, undefined, { dataCutoff: cutoff });

      store.addMessages([
        makeMsg({ id: "old", timestamp: 1709900000 }), // 2024-03-08 — before cutoff
        makeMsg({ id: "new", timestamp: 1709942400 + 3600 }), // 2024-03-09 — after cutoff
      ]);

      const result = await cutoffSource.sync(null);
      // Should have 1 document (2024-03-09) but not the 2024-03-08 one
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].externalId).toContain("2024-03-09");
    });

    test("does not filter when no cutoff is set", async () => {
      const noCutoffSource = new WhatsAppMessagesSource(store);

      store.addMessages([
        makeMsg({ id: "1", timestamp: 1000 }), // very old
      ]);

      const result = await noCutoffSource.sync(null);
      expect(result.documents).toHaveLength(1);
    });
  });

  describe("voice-note transcription", () => {
    function makeVoiceMsg(overrides: Partial<StoredMessage> = {}): StoredMessage {
      return makeMsg({
        id: "vn-1",
        type: "audio",
        text: "",
        media: {
          mimetype: "audio/ogg; codecs=opus",
          isVoiceNote: true,
          seconds: 7,
          fileLength: 4096,
          url: "https://mmg.whatsapp.net/aud/abc",
          directPath: "/v/t62.abc/aud",
          mediaKey: "AQID",
          mediaKeyTimestamp: 1709900000,
        },
        ...overrides,
      });
    }

    function makeSource(opts: {
      transcribeAudio?: WhatsAppMessagesSourceOptions["transcribeAudio"];
      downloadMedia?: MediaDownloadFn;
    }) {
      return new WhatsAppMessagesSource(store, undefined, opts);
    }

    test("self-authored audio uses self rather than the remote JID as speaker", async () => {
      const transcribeAudio = vi.fn<NonNullable<WhatsAppMessagesSourceOptions["transcribeAudio"]>>(
        async () => ({ text: "captured speech" }),
      );
      const src = new WhatsAppMessagesSource(store, "+15550100123", {
        transcribeAudio,
        downloadMedia: async () => ({ kind: "ok", data: new Uint8Array([1]) }),
      });
      store.addMessages([makeVoiceMsg({ fromMe: true })]);
      const result = await src.sync(null);
      expect(transcribeAudio.mock.calls[0][2]?.context?.speaker).toEqual({ isSelf: true });
      expect(transcribeAudio.mock.calls[0][2]?.context?.conversation?.sourceId).toBe(src.id);
      expect(result.documents[0].metadata.extra?.conversationId).toBe("1234@s.whatsapp.net");
    });

    test("LID audio carries a namespaced identity without fabricating a phone", async () => {
      const transcribeAudio = vi.fn<NonNullable<WhatsAppMessagesSourceOptions["transcribeAudio"]>>(
        async () => ({ text: "captured speech" }),
      );
      const src = makeSource({
        transcribeAudio,
        downloadMedia: async () => ({ kind: "ok", data: new Uint8Array([1]) }),
      });
      store.addMessages([makeVoiceMsg({ senderJid: "90001@lid" })]);
      await src.sync(null);
      expect(transcribeAudio.mock.calls[0][2]?.context?.speaker?.identifiers).toContainEqual({
        kind: "lid",
        value: "whatsapp:90001",
      });
    });

    test("keeps the words it has when a resync hears none", async () => {
      let heard = "Meet at the east gate";
      const src = makeSource({
        transcribeAudio: async () => ({ text: heard }),
        downloadMedia: async () => ({ kind: "ok", data: new Uint8Array([1]) }),
      });
      store.addMessages([makeVoiceMsg()]);
      const first = await src.sync(null);
      heard = "";
      src.onResync();
      const again = await src.sync(first.cursor);
      expect(again.documents[0].content).toContain("Meet at the east gate");
      store.addMessages([makeMsg({ id: "later" })]);
      const later = await src.sync(again.cursor);
      expect(later.documents[0].content).toContain("Meet at the east gate");
    });

    test("transcribes a voice note and injects the transcript inline into the day-chat", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => ({ text: "let's meet at noon tomorrow" }));
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.addMessages([makeVoiceMsg()]);

      const result = await src.sync(null);
      expect(downloadMedia).toHaveBeenCalledTimes(1);
      expect(transcribeAudio).toHaveBeenCalledWith(
        new Uint8Array([1, 2, 3]),
        "audio/ogg; codecs=opus",
        {
          context: expect.objectContaining({
            purpose: "source-audio",
            conversation: { sourceId: src.id, threadId: "1234@s.whatsapp.net" },
            recordedAt: new Date(1709900000 * 1000).toISOString(),
          }),
        },
      );
      const doc = result.documents.find((d) => d.metadata.documentType === "conversation")!;
      expect(doc.content).toContain("Voice note");
      expect(doc.content).toContain("let's meet at noon tomorrow");
    });

    test("renders just the placeholder when no transcriber is wired (no audio download)", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const src = makeSource({ downloadMedia }); // no transcribeAudio
      store.addMessages([makeVoiceMsg()]);

      const result = await src.sync(null);
      expect(downloadMedia).not.toHaveBeenCalled();
      const doc = result.documents[0];
      expect(doc.content).toContain("[Voice note, 0:07]");
    });

    test("does not re-transcribe an already-transcribed voice note on re-emit", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => ({ text: "first pass" }));
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.addMessages([makeVoiceMsg({ timestamp: 1709900000 })]);

      const r1 = await src.sync(null);
      expect(transcribeAudio).toHaveBeenCalledTimes(1);

      // Re-dirty the same day with a later message and re-emit.
      store.addMessages([makeMsg({ id: "txt", timestamp: 1709900100, text: "ok" })]);
      const r2 = await src.sync(r1.cursor);
      expect(transcribeAudio).toHaveBeenCalledTimes(1); // not re-transcribed
      const doc = r2.documents.find((d) => d.metadata.documentType === "conversation")!;
      expect(doc.content).toContain("first pass");
    });

    test("persists an empty (no-speech) transcript and does not retry it", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => ({ text: "   " })); // whitespace → ""
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.addMessages([makeVoiceMsg({ timestamp: 1709900000 })]);

      const r1 = await src.sync(null);
      expect(transcribeAudio).toHaveBeenCalledTimes(1);

      store.addMessages([makeMsg({ id: "txt", timestamp: 1709900100 })]);
      await src.sync(r1.cursor);
      expect(transcribeAudio).toHaveBeenCalledTimes(1); // "" is a final result
    });

    test("a null transcription result says no transcriber is available and reports it as a warning", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => null); // gateway disabled/unavailable
      const src = makeSource({ downloadMedia, transcribeAudio });
      // The backlog is reported on the page that ends a run, which history
      // still streaming never reaches.
      store.setHistorySyncState("complete");
      store.addMessages([makeVoiceMsg()]);

      const result = await src.sync(null);
      expect(result.hasMore).toBe(false);
      const doc = result.documents[0];
      expect(doc.content).toContain("[Voice note, 0:07 — no transcriber available]");
      expect(doc.content).not.toMatch(/\[Voice note, 0:07[^\]]*\]: ./);
      expect(result.issues).toEqual([
        expect.objectContaining({
          code: "transcription-awaiting",
          count: 1,
          severity: "warning",
          message: "1 voice note waiting for a transcriber",
          remediation: expect.objectContaining({
            summary: "No transcriber is currently available",
          }),
        }),
      ]);
    });

    test("a note under backoff keeps saying no transcriber is available on a re-render", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => null);
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.addMessages([makeVoiceMsg({ timestamp: 1709900000 })]);
      const r1 = await src.sync(null);
      expect(transcribeAudio).toHaveBeenCalledTimes(1);

      // A new message re-renders the day while the note's backoff has not
      // elapsed: no new attempt, and the placeholder still names the cause.
      store.addMessages([makeMsg({ id: "txt", timestamp: 1709900100, text: "ok" })]);
      const r2 = await src.sync(r1.cursor);
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      const doc = r2.documents.find((d) => d.metadata.documentType === "conversation")!;
      expect(doc.content).toContain("[Voice note, 0:07 — no transcriber available]");
    });

    test("audio that decodes to nothing is given up on, reported apart, and retried by a resync", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn<NonNullable<WhatsAppMessagesSourceOptions["transcribeAudio"]>>(
        async () => {
          throw new AudioUnreadableError();
        },
      );
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.setHistorySyncState("complete");
      store.addMessages([makeVoiceMsg({ timestamp: 1709900000 })]);

      const r1 = await src.sync(null);
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      expect(r1.documents[0].content).toContain("[Voice note, 0:07 — audio could not be decoded]");
      expect(r1.issues).toEqual([
        expect.objectContaining({
          code: "transcription-audio-unreadable",
          count: 1,
          message: "1 voice note could not be transcribed: the audio could not be decoded",
        }),
      ]);
      expect(store.mediaHealthStats().voiceNotes).toEqual({
        pending: 0,
        transcriberUnavailable: 0,
        unavailable: 0,
        unreadable: 1,
      });

      // A re-render of the day does not send the note again.
      store.addMessages([makeMsg({ id: "txt", timestamp: 1709900100, text: "ok" })]);
      const r2 = await src.sync(r1.cursor);
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      const doc = r2.documents.find((d) => d.metadata.documentType === "conversation")!;
      expect(doc.content).toContain("[Voice note, 0:07 — audio could not be decoded]");

      // A resync gives it another try.
      transcribeAudio.mockResolvedValue({ text: "decoded after all" });
      src.onResync();
      const r3 = await src.sync(r2.cursor);
      expect(transcribeAudio).toHaveBeenCalledTimes(2);
      expect(r3.documents[0].content).toContain("decoded after all");
    });

    test("a transient transcription failure keeps the note pending for a retry", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => {
        throw new SyncError("transient", "transcribe backend error 503");
      });
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.setHistorySyncState("complete");
      store.addMessages([makeVoiceMsg()]);

      const result = await src.sync(null);
      expect(result.documents[0].content).toContain("[Voice note, 0:07 — awaiting transcription]");
      expect(store.mediaHealthStats().voiceNotes).toMatchObject({ pending: 1, unreadable: 0 });
    });

    test("a transcribed backlog reports nothing and a working transcriber's backlog is information", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => ({ text: "hello" }));
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.setHistorySyncState("complete");
      store.addMessages([
        makeVoiceMsg({ id: "vn-1", timestamp: 1709900000 }),
        makeVoiceMsg({ id: "vn-2", timestamp: 1709900010 }),
      ]);

      // One media attempt per page: the first page transcribes one note and
      // continues the run, so the backlog is stated once, on the page that
      // ends it.
      const r1 = await src.sync(null);
      expect(r1.hasMore).toBe(true);
      expect(r1.issues).toBeUndefined();
      const r2 = await src.sync(r1.cursor);
      expect(r2.hasMore).toBe(false);
      expect(r2.issues).toEqual([]);
    });

    test("no transcriber wired means a bare placeholder and no transcription report", async () => {
      const src = makeSource({});
      store.addMessages([makeVoiceMsg()]);
      const result = await src.sync(null);
      expect(result.documents[0].content).toContain("[Voice note, 0:07]");
      expect(result.issues).toBeUndefined();
    });

    test("a failed download leaves the placeholder awaiting transcription", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "transient" as const,
        error: "download-failed",
      })) as MediaDownloadFn; // expired media
      const transcribeAudio = vi.fn(async () => ({ text: "should not happen" }));
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.addMessages([makeVoiceMsg()]);

      const result = await src.sync(null);
      expect(transcribeAudio).not.toHaveBeenCalled();
      expect(result.documents[0].content).toContain("[Voice note, 0:07 — awaiting transcription]");
    });

    test("an empty transcript renders as no speech detected", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => ({ text: "   " }));
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.addMessages([makeVoiceMsg()]);

      const result = await src.sync(null);
      expect(result.documents[0].content).toContain("[Voice note, 0:07 — no speech detected]");
    });

    test("skips a voice note lacking download descriptors (metadata-only / imported)", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => ({ text: "should not run" }));
      const src = makeSource({ downloadMedia, transcribeAudio });
      // No mediaKey / url / directPath — nothing to fetch or decrypt.
      store.addMessages([
        makeVoiceMsg({
          media: { mimetype: "audio/ogg; codecs=opus", isVoiceNote: true, seconds: 5 },
        }),
      ]);

      const result = await src.sync(null);
      expect(downloadMedia).not.toHaveBeenCalled();
      expect(transcribeAudio).not.toHaveBeenCalled();
      expect(result.documents[0].content).toContain("[Voice note, 0:05 — audio unavailable]");
    });

    test("resync re-transcribes existing voice notes with the new model", async () => {
      const downloadMedia = vi.fn(async () => ({
        kind: "ok" as const,
        data: new Uint8Array([1, 2, 3]),
      })) as MediaDownloadFn;
      let call = 0;
      const transcribeAudio = vi.fn(async () => ({
        text: call++ === 0 ? "old model" : "new model",
      }));
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.addMessages([makeVoiceMsg()]);

      const r1 = await src.sync(null);
      expect(r1.documents[0].content).toContain("old model");

      src.onResync(); // arms in-place re-transcription
      const r2 = await src.sync(r1.cursor);
      expect(transcribeAudio).toHaveBeenCalledTimes(2);
      expect(r2.documents[0].content).toContain("new model");
    });

    test("resync keeps the existing transcript when the audio can no longer be downloaded", async () => {
      let downloadOk = true;
      const downloadMedia = vi.fn(async () =>
        downloadOk
          ? { kind: "ok" as const, data: new Uint8Array([1, 2, 3]) }
          : { kind: "transient" as const, error: "expired" },
      ) as MediaDownloadFn;
      const transcribeAudio = vi.fn(async () => ({ text: "kept transcript" }));
      const src = makeSource({ downloadMedia, transcribeAudio });
      store.addMessages([makeVoiceMsg()]);

      const r1 = await src.sync(null);
      expect(r1.documents[0].content).toContain("kept transcript");

      downloadOk = false; // media now expired on the CDN
      src.onResync();
      const r2 = await src.sync(r1.cursor);
      // Re-transcription couldn't fetch the audio — the old transcript survives.
      expect(r2.documents[0].content).toContain("kept transcript");
    });
  });
});
