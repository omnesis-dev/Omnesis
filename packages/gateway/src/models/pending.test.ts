// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AccountId, SourceType, transcriptionSyncIssues } from "@omnesis/core";
import { upsertDocuments } from "../db.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { addSourceMember, createSource } from "../data/repositories/SourceRepository.js";
import { replaceSourceSyncIssues } from "../data/repositories/SourceSyncIssueRepository.js";
import {
  createBuildingIndexVersion,
  createIndexDatabase,
  recordIndexError,
  upsertChunksAndMarkIndexed,
} from "../indexer/db.js";
import { insertRecordingChunk, insertRecordingSession } from "../recordings/storage.js";
import { insertNoteEntry } from "../sources/omnesis-notes/storage.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { insertPendingVoiceNote } from "../voice-notes/storage.js";
import { readModelPending, type ModelPending, type ModelPendingDeps } from "./pending.js";
import type { CapabilityRole, ResolvedAssignment } from "@omnesis/core";
import type { ImageCaptionStatus } from "../image-captions/service.js";
import type { ImageSearchStatus } from "../image-search/service.js";

const NOW = "2026-06-01T10:00:00.000Z";
let dir: string;
let db: ReturnType<typeof createFreshTestDatabase>;
let indexDb: ReturnType<typeof createIndexDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-model-pending-"));
  db = createFreshTestDatabase(join(dir, "gateway.db"));
  indexDb = createIndexDatabase(join(dir, "index.db"));
});
afterEach(() => {
  db.close();
  indexDb.close();
  rmSync(dir, { recursive: true, force: true });
});

const model = (role: CapabilityRole, available = true) =>
  ({ role, kind: "replay", available }) as unknown as ResolvedAssignment;
const none = (role: CapabilityRole): ResolvedAssignment => ({ role, kind: "disabled" });

function read(
  role: CapabilityRole,
  deps: Partial<ModelPendingDeps> = {},
): ModelPending | undefined {
  return readModelPending({
    db,
    indexDb,
    getConfig: () => ({}),
    resolveModel: (asked) => model(asked),
    sourceClipsInHand: () => 0,
    ocrFilesInHand: () => 0,
    ...deps,
  }).find((entry) => entry.role === role);
}

function addDocuments(count: number, created = NOW): string[] {
  upsertDocuments(
    db,
    Array.from({ length: count }, (_, n) => ({
      providerId: "notes",
      sourceId: "notes:maya@example.org",
      externalId: `${created}-${n}`,
      title: `Invented note ${n}`,
      content: `Invented note ${n} about a marathon entry form.`,
      contentHash: `hash-${created}-${n}`,
      metadata: { documentType: "note" },
      sourceCreatedAt: created,
      sourceUpdatedAt: created,
    })) as never,
  );
  return db.prepare<[], string>("SELECT id FROM documents ORDER BY id").pluck().all();
}

describe("documents to embed", () => {
  test("are those the index has yet to take in, and one that failed for good is not", () => {
    const [failed, indexed] = addDocuments(5);
    expect(read("embedder")).toEqual({
      role: "embedder",
      state: "working",
      pending: 5,
      unit: "document",
      total: 5,
    });
    recordIndexError(indexDb, failed!, "notes:maya@example.org", "cannot be embedded");
    expect(read("embedder")).toMatchObject({ pending: 4, total: 5 });
    upsertChunksAndMarkIndexed(indexDb, indexed!, "hash", [
      {
        id: `${indexed}-c0`,
        documentId: indexed!,
        chunkIndex: 0,
        content: "Invented note about a marathon entry form.",
        embedding: null,
        sourceId: "notes:maya@example.org",
        title: "Invented note",
        sourceCreatedAt: NOW,
      },
    ]);
    expect(read("embedder")).toMatchObject({ pending: 3, total: 5 });
  });

  test("leave out those older than the source keeps searchable", () => {
    addDocuments(2);
    addDocuments(3, "2001-01-01T00:00:00.000Z");
    expect(
      read("embedder", { getConfig: () => ({ dataRetention: { maxAge: "3650d" } }) as never }),
    ).toMatchObject({ pending: 2, total: 2 });
  });

  test("are those of the next model while the library moves to it", () => {
    createBuildingIndexVersion(indexDb, {
      version: 2,
      embedModel: "next",
      embedDim: 4,
      docsTotal: 40,
    });
    expect(read("embedder")).toMatchObject({ state: "working", pending: 40, total: 40 });
  });

  test("wait while the model cannot run, and are not counted without one", () => {
    addDocuments(2);
    const paused = { state: "paused", pending: 2 };
    expect(read("embedder", { resolveModel: (role) => model(role, false) })).toMatchObject(paused);
    expect(
      read("embedder", { indexerReadiness: () => ({ status: "failed", reason: "no" }) }),
    ).toMatchObject(paused);
    expect(read("embedder", { resolveModel: none })).toEqual({
      role: "embedder",
      state: "off",
      pending: 0,
      unit: "document",
    });
  });
});

describe("recordings to transcribe", () => {
  function queueNote(noteId: string) {
    insertNoteEntry(db, {
      id: noteId,
      day: "2026-06-01",
      capturedAt: NOW,
      updatedAt: NOW,
      capturedTimeZoneId: null,
      capturedUtcOffsetSeconds: null,
      receivedAt: NOW,
      text: "Voice note",
      surface: "ios-app",
      deviceId: null,
      latitude: null,
      longitude: null,
      placeName: null,
    });
    insertPendingVoiceNote(db, {
      noteId,
      audio: new Uint8Array([1]),
      mimeType: "audio/ogg",
      language: null,
      allowVocabulary: false,
      savedText: "Voice note",
      placeholder: true,
      nextAttemptAt: NOW,
      createdAt: NOW,
    });
  }

  function sourceWaiting(name: string, ...counts: number[]) {
    const devices = counts.map((_, n) =>
      createDevice(db, { name: `Example ${name} ${n}`, kind: "collector" }),
    );
    const source = createSource(db, {
      type: SourceType(name),
      accountId: AccountId("local"),
      deviceId: devices[0]!.id,
      multiDeviceMode: "replicated",
    });
    counts.forEach((awaiting, n) => {
      if (n > 0) addSourceMember(db, source.id, devices[n]!.id);
      replaceSourceSyncIssues(
        db,
        source.id,
        devices[n]!.id,
        transcriptionSyncIssues({
          awaiting,
          transcriberUnavailable: 0,
          unavailable: 7,
          unreadable: 7,
        }),
      );
    });
  }

  test("add up voice notes, recorded conversations and the clips of sources", () => {
    queueNote("note-1");
    queueNote("note-2");
    insertRecordingSession(db, {
      id: "session",
      deviceId: null,
      title: null,
      origin: "manual",
      startedAt: NOW,
      startedTimeZoneId: null,
      startedUtcOffsetSeconds: null,
      language: null,
      allowVocabulary: false,
      createdAt: NOW,
    } as never);
    for (const [seq, audio] of [new Uint8Array([1]), null].entries()) {
      insertRecordingChunk(db, {
        sessionId: "session",
        seq,
        startedAt: NOW,
        durationMs: 60_000,
        silent: audio === null,
        interrupted: false,
        audio,
        mimeType: audio ? "audio/aac" : null,
        receivedAt: NOW,
      });
    }
    sourceWaiting("example-chat", 4);
    // Two hosts of one source wait for the same clips.
    sourceWaiting("example-messages", 5, 3);
    expect(read("transcriber")).toEqual({
      role: "transcriber",
      state: "working",
      pending: 2 + 1 + 4 + 5,
      unit: "recording",
    });
  });

  test("count the clips being sent once, whether or not the source has reported them", () => {
    expect(read("transcriber", { sourceClipsInHand: () => 6 })).toMatchObject({ pending: 6 });
    sourceWaiting("example-chat", 10);
    expect(read("transcriber", { sourceClipsInHand: () => 6 })).toMatchObject({ pending: 10 });
  });

  test("still show when no model is chosen, and pause when it cannot run", () => {
    queueNote("note-1");
    expect(read("transcriber", { resolveModel: none })).toMatchObject({ state: "off", pending: 1 });
    expect(read("transcriber", { resolveModel: (role) => model(role, false) })).toMatchObject({
      state: "paused",
      pending: 1,
    });
  });
});

test("files being read have no total", () => {
  expect(read("ocr")).toEqual({ role: "ocr", state: "idle", pending: 0, unit: "file" });
  expect(read("ocr", { ocrFilesInHand: () => 3 })).toEqual({
    role: "ocr",
    state: "working",
    pending: 3,
    unit: "file",
  });
});

describe("pictures", () => {
  const search = (fields: Partial<ImageSearchStatus>) => () =>
    ({
      state: "indexing",
      images: 9000,
      embedded: 3390,
      failed: 10,
      ...fields,
    }) as ImageSearchStatus;
  const captions = (fields: Partial<ImageCaptionStatus>) => () =>
    ({
      state: "describing",
      images: 9000,
      described: 100,
      nothing: 5,
      failed: 5,
      waiting: 20,
      ...fields,
    }) as ImageCaptionStatus;

  test("count one the model failed on as done", () => {
    expect(read("image-embedder", { imageSearch: search({}) })).toEqual({
      role: "image-embedder",
      state: "working",
      pending: 5600,
      unit: "picture",
      total: 9000,
    });
  });

  test("leave out older ones that are not to be described", () => {
    expect(read("image-captioner", { imageCaptions: captions({}) })).toMatchObject({
      state: "working",
      pending: 20,
      total: 130,
    });
  });

  test("follow the state of their model", () => {
    const at = (state: ImageSearchStatus["state"], embedded = 0) =>
      read("image-embedder", { imageSearch: search({ state, embedded, failed: 0 }) });
    expect(at("unavailable")).toMatchObject({ state: "paused", pending: 9000 });
    expect(at("ready", 9000)).toMatchObject({ state: "idle", pending: 0 });
    expect(at("off")).toEqual({
      role: "image-embedder",
      state: "off",
      pending: 0,
      unit: "picture",
    });
  });

  test("are absent while the gateway keeps none", () => {
    expect(read("image-embedder")).toBeUndefined();
    expect(read("image-captioner")).toBeUndefined();
  });
});
