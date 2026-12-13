// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The recorded-conversation queue against a real database, with a scripted
 * transcriber and a controllable clock: chunks transcribed as they arrive,
 * one document per finished session, retries, give-ups, sessions abandoned
 * by their device, and deletion racing transcription.
 */

import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { directWriteGate } from "../write-gate.js";
import { buildRecordingDocument } from "../sources/omnesis-recordings/index.js";
import { findOrCreatePerson } from "../people.js";
import {
  ABANDONED_AFTER_MS,
  MAX_ATTEMPTS,
  MIN_ENROLMENT_SPEECH_MS,
  MISSING_GRACE_MS,
  RecordingTranscriptionService,
  type RecordingChunkInput,
} from "./service.js";
import {
  getRecordingChunk,
  getRecordingVoiceProfile,
  listRecordingKnownVoices,
  readRecordingChunkAudio,
} from "./storage.js";
import * as recordingStorage from "./storage.js";
import { createVoiceSeparatorSource, type VoiceSeparatorSource } from "./voices/loader.js";
import { ReplayVoiceSeparator } from "./voices/replay-voice-separator.js";
import type { VoiceSeparator } from "./voices/voices.js";
import type { CalendarEventCandidate } from "./suggestions.js";
import type {
  TranscriberReadiness,
  TranscribeOptions,
  TranscriptionOutcome,
} from "../transcribe/index.js";
import type { TranscriptionResult } from "@omnesis/core";
import type { DocumentInput } from "@omnesis/types";
import type Database from "better-sqlite3";

let dbPath: string;
let db: Database.Database;
let service: RecordingTranscriptionService;
let now: Date;
let readiness: TranscriberReadiness;
/**
 * Scripted transcriber answers, in call order: a result is a transcript, an
 * outcome is returned as is, an Error is thrown, and null or an empty queue
 * is a failed run.
 */
let transcripts: (TranscriptionResult | TranscriptionOutcome | Error | null)[];
/** Documents whose ingest throws. */
let failingIngest: Set<string>;
let calls: { mimeType: string; opts?: TranscribeOptions }[];
let docs: Map<string, DocumentInput>;
let held: Promise<void> | null;
let beforeIngest: (() => Promise<void>) | undefined;
let beforeAssignVoices: (() => Promise<void>) | undefined;
let beforeCloseConversations: (() => Promise<void>) | undefined;
let separator: VoiceSeparator | null;
let release: () => void;
/** The operator's `inference.recordings.keepAudioDays`. */
let keepDays: number;
let review: boolean | undefined;
let voiceSelections: number;
let voiceSource: VoiceSeparatorSource | undefined;
/** The operator's `inference.recordings.selfVoice`. */
let selfVoice: "off" | "match";
/** The operator's `inference.recordings.knownVoices`. */
let knownVoices: "off" | "match";
/** The operator's `inference.recordings.conversationGapSeconds`, in ms; 0 never splits. */
let gapMs: number;
/** What the owner's calendar holds for any window; a function to see the window asked for. */
let calendar: (from: string, to: string) => CalendarEventCandidate[];
/** While set, storing the owner's voice waits for `until`; `reached` once it does. */
let voiceWrite: { until: Promise<void>; reached: boolean } | null;

const START = "2026-03-02T09:00:00.000Z";
const at = (offsetMs: number) => new Date(Date.parse(START) + offsetMs).toISOString();

function hold(): void {
  held = new Promise((resolve) => {
    release = () => {
      held = null;
      resolve();
    };
  });
}

async function pass(): Promise<void> {
  service.kick();
  await service.idle();
}

function advance(ms: number): void {
  now = new Date(now.getTime() + ms);
}

async function start(
  id = randomUUID(),
  title?: string,
  origin?: "explicit" | "ambient",
): Promise<string> {
  await service.startSession({
    id,
    ...(title ? { title } : {}),
    ...(origin ? { origin } : {}),
    startedAt: START,
    startedUtcOffsetSeconds: 3600,
    language: "en",
    allowVocabulary: true,
  });
  return id;
}

function chunk(sessionId: string, seq: number, overrides: Partial<RecordingChunkInput> = {}) {
  return {
    sessionId,
    seq,
    startedAt: at(seq * 60_000),
    durationMs: 60_000,
    silent: false,
    interrupted: false,
    audio: new TextEncoder().encode(`audio-${seq}`),
    mimeType: "audio/aac",
    ...overrides,
  } satisfies RecordingChunkInput;
}

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  now = new Date(at(10 * 60_000));
  readiness = { runnable: true };
  transcripts = [];
  calls = [];
  docs = new Map();
  failingIngest = new Set();
  held = null;
  beforeIngest = undefined;
  beforeAssignVoices = undefined;
  beforeCloseConversations = undefined;
  separator = null;
  keepDays = 0;
  review = false;
  voiceSelections = 0;
  voiceSource = undefined;
  selfVoice = "off";
  voiceWrite = null;
  knownVoices = "off";
  gapMs = 0;
  calendar = () => [];
  const gate = directWriteGate(db);
  const assignVoices = gate.assignRecordingVoices;
  gate.assignRecordingVoices = async (id, chunks, selfSpeakers) => {
    if (beforeAssignVoices) await beforeAssignVoices();
    await assignVoices(id, chunks, selfSpeakers);
  };
  const closeConversations = gate.closeRecordingConversations;
  gate.closeRecordingConversations = async (id, spans, closedAt) => {
    if (beforeCloseConversations) await beforeCloseConversations();
    return closeConversations(id, spans, closedAt);
  };
  const setVoiceProfile = gate.setRecordingVoiceProfile;
  gate.setRecordingVoiceProfile = async (profile) => {
    if (voiceWrite) {
      voiceWrite.reached = true;
      await voiceWrite.until;
    }
    return setVoiceProfile(profile);
  };
  const setKnownVoice = gate.setRecordingKnownVoice;
  gate.setRecordingKnownVoice = async (voice) => {
    if (voiceWrite) {
      voiceWrite.reached = true;
      await voiceWrite.until;
    }
    return setKnownVoice(voice);
  };
  service = new RecordingTranscriptionService({
    writeGate: gate,
    readDb: db,
    transcribe: async (_audio, mimeType, opts) => {
      calls.push({ mimeType, opts });
      if (held) await held;
      const next = transcripts.length > 0 ? transcripts.shift()! : null;
      if (next instanceof Error) throw next;
      if (next === null) return { kind: "failed" };
      if ("kind" in next) return next;
      return { kind: "transcribed", result: next };
    },
    readiness: async () => readiness,
    ingest: async (input) => {
      if (beforeIngest) await beforeIngest();
      for (const doc of input) {
        if (failingIngest.has(doc.externalId)) throw new Error("disk full");
        docs.set(doc.externalId, doc);
      }
    },
    deleteDocument: async (externalId) => {
      docs.delete(externalId);
    },
    buildDocument: buildRecordingDocument,
    voices: () => {
      voiceSelections += 1;
      return voiceSource?.current() ?? separator;
    },
    voicesReady: () => voiceSource?.settled() ?? Promise.resolve("off"),
    voicesRevision: () => voiceSource?.revision() ?? 0,
    keepAudioDays: () => keepDays,
    reviewRequired: () => {
      if (review === undefined) throw new Error("Unavailable review metadata");
      return review;
    },
    selfVoice: () => selfVoice,
    knownVoices: () => knownVoices,
    conversationGapMs: () => gapMs,
    calendarEvents: async (from, to) => calendar(from, to),
    now: () => now,
  });
});

afterEach(async () => {
  service.dispose();
  await service.idle();
  await voiceSource?.dispose();
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  }
});

describe("RecordingTranscriptionService", () => {
  test("transcribes chunks as they arrive and writes one document once the session is finished", async () => {
    const id = await start(undefined, "Q4 budget review");

    transcripts.push({ text: " Let's start with the travel budget. " });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    // Transcribed at background priority, with the session's language.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.opts).toMatchObject({
      priority: "background",
      language: "en",
      allowVocabulary: true,
      segments: true,
      context: { purpose: "source-audio" },
    });
    // The audio is gone once the chunk is settled; the transcript stays.
    expect(readRecordingChunkAudio(db, id, 0)).toBeNull();
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "transcribed" });
    // Nothing is written while the device is still recording.
    expect(docs.size).toBe(0);
    expect(service.status(id)?.state).toBe("recording");

    transcripts.push({ text: "Agreed, we cut it by ten percent." });
    await service.addChunk(chunk(id, 1));
    expect(await service.finish(id, 2, at(120_000))).toBe("finished");
    await service.idle();

    const doc = docs.get(id)!;
    expect(doc.title).toBe("Q4 budget review");
    expect(doc.content).toContain("[00:00:00] Let's start with the travel budget.");
    expect(doc.content).toContain("[00:01:00] Agreed, we cut it by ten percent.");
    expect(doc.metadata.documentType).toBe("conversation");
    expect(doc.metadata.people).toEqual([{ name: "You", role: "participant", isSelf: true }]);
    expect(service.status(id)).toMatchObject({
      state: "done",
      chunkCount: 2,
      chunks: { received: 2, transcribed: 2, pending: 0 },
    });
  });

  test("a marked moment is written into the episode, also after it was written", async () => {
    const id = await start(undefined, undefined, "ambient");
    transcripts.push({ text: "We should book the venue by Friday." });
    await service.addChunk(chunk(id, 0));
    await service.finish(id, 1, at(60_000));
    await service.idle();
    expect(docs.get(id)!.content).toContain("Conversation captured by a wearable");
    expect(docs.get(id)!.metadata.extra).toEqual({ recordingOrigin: "ambient" });
    expect(docs.get(id)!.content).not.toContain("★");

    // The note's upload can land after the session's document was written.
    const noteId = randomUUID();
    await service.mark(id, noteId, at(45_000));
    await service.mark(id, noteId, at(45_000));
    await service.idle();
    const doc = docs.get(id)!;
    expect(doc.content.split("\n").slice(-2)).toEqual([
      "[00:00:00] We should book the venue by Friday.",
      "[00:00:45] ★ Marked moment, saved as a note",
    ]);
    expect(doc.metadata.extra).toEqual({ recordingOrigin: "ambient", markedMoments: 1 });
  });

  test("keeps the transcriber's segment timings in the document", async () => {
    const id = await start();
    transcripts.push({
      text: "Morning. Coffee first?",
      segments: [
        { startMs: 1_000, endMs: 2_000, text: "Morning." },
        { startMs: 31_000, endMs: 32_500, text: "Coffee first?" },
      ],
    });
    await service.addChunk(chunk(id, 0));
    await service.finish(id, 1, at(60_000));
    await service.idle();
    expect(docs.get(id)!.content).toContain("[00:00:01] Morning.\n[00:00:31] Coffee first?");
  });

  test("a retried start, chunk or finish changes nothing", async () => {
    const id = await start();
    expect(await service.startSession({ id, startedAt: START, allowVocabulary: false })).toEqual({
      created: false,
    });
    transcripts.push({ text: "hello" });
    expect(await service.addChunk(chunk(id, 0))).toBe("stored");
    expect(await service.addChunk(chunk(id, 0))).toBe("duplicate");
    expect(await service.finish(id, 1, at(60_000))).toBe("finished");
    expect(await service.finish(id, 1, at(60_000))).toBe("already");
    expect(await service.finish(id, 3, at(60_000))).toBe("conflict");
    await service.idle();
    expect(calls).toHaveLength(1);
  });

  test("refuses a chunk for an unknown session or past the declared count", async () => {
    expect(await service.addChunk(chunk(randomUUID(), 0))).toBe("missing");
    const id = await start();
    await service.finish(id, 1, at(60_000));
    expect(await service.addChunk(chunk(id, 1))).toBe("beyond");
  });

  test("a finish declaring fewer chunks than already arrived is a conflict", async () => {
    const id = await start();
    transcripts.push({ text: "a" }, { text: "b" }, { text: "c" });
    await service.addChunk(chunk(id, 0));
    await service.addChunk(chunk(id, 2));
    expect(await service.finish(id, 2, at(180_000))).toBe("conflict");
  });

  test("silent chunks are never transcribed and render as one silence line", async () => {
    const id = await start();
    transcripts.push({ text: "Before the break." }, { text: "After the break." });
    await service.addChunk(chunk(id, 0));
    for (const seq of [1, 2, 3]) {
      await service.addChunk(chunk(id, seq, { silent: true, audio: null, mimeType: null }));
    }
    await service.addChunk(chunk(id, 4));
    await service.finish(id, 5, at(300_000));
    await service.idle();
    expect(calls).toHaveLength(2);
    const content = docs.get(id)!.content;
    expect(content).toContain("[00:01:00] — silence, 3 min —");
    expect(content).toContain("[00:04:00] After the break.");
  });

  test("chunks arriving out of order are written in recording order, after the last one", async () => {
    const id = await start();
    transcripts.push({ text: "second" }, { text: "first" });
    await service.addChunk(chunk(id, 1));
    await service.finish(id, 2, at(120_000));
    await service.idle();
    // Chunk 0 has not arrived: nothing is written yet.
    expect(docs.size).toBe(0);
    expect(service.status(id)?.state).toBe("transcribing");

    await service.addChunk(chunk(id, 0));
    await service.idle();
    const content = docs.get(id)!.content;
    expect(content.indexOf("first")).toBeLessThan(content.indexOf("second"));
  });

  test("a failed transcription is retried with backoff, then given up on", async () => {
    const id = await start();
    await service.addChunk(chunk(id, 0));
    await service.finish(id, 1, at(60_000));
    await service.idle();
    expect(calls).toHaveLength(1);
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "pending", attempts: 1 });

    // Not due again before its backoff.
    await pass();
    expect(calls).toHaveLength(1);

    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      advance(13 * 60 * 60 * 1000);
      await pass();
    }
    expect(calls).toHaveLength(MAX_ATTEMPTS);
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "failed" });
    expect(readRecordingChunkAudio(db, id, 0)).toBeNull();
    // A session with no understood speech is not worth a document.
    expect(docs.size).toBe(0);
    expect(service.status(id)?.state).toBe("done");
  });

  test("a failed chunk is named in the document beside the ones that worked", async () => {
    const id = await start();
    transcripts.push({ text: "This part was heard." });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    await service.addChunk(chunk(id, 1));
    await service.finish(id, 2, at(120_000));
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      advance(13 * 60 * 60 * 1000);
      await pass();
    }
    expect(docs.get(id)!.content).toContain("[00:01:00] — this part could not be transcribed —");
  });

  test("while no transcriber can run, chunks wait without spending attempts", async () => {
    readiness = { runnable: false, reason: "no model" };
    const id = await start();
    await service.addChunk(chunk(id, 0));
    await service.idle();
    expect(calls).toHaveLength(0);
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "pending", attempts: 0 });

    readiness = { runnable: true };
    transcripts.push({ text: "finally" });
    advance(31 * 60_000);
    await pass();
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "transcribed" });
  });

  test("a session its device stopped talking to is finished with the chunks it sent", async () => {
    const id = await start();
    transcripts.push({ text: "only part" });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    expect(docs.size).toBe(0);

    advance(ABANDONED_AFTER_MS + 60_000);
    await pass();
    expect(service.status(id)).toMatchObject({ state: "done", chunkCount: 1 });
    expect(docs.get(id)!.content).toContain("only part");
  });

  test("a device back after the gateway finished its session for it loses nothing", async () => {
    const id = await start();
    transcripts.push({ text: "before the drive home" });
    await service.addChunk(chunk(id, 0, { durationMs: 45_000 }));
    advance(ABANDONED_AFTER_MS + 60_000);
    await pass();
    // Finished for the device, ending where its last chunk ends.
    expect(service.status(id)).toMatchObject({ state: "done", chunkCount: 1 });
    const db0 = db
      .prepare<[string], { ended_at: string }>(
        `SELECT ended_at FROM recording_sessions WHERE id = ?`,
      )
      .get(id)!;
    expect(db0.ended_at).toBe(at(45_000));

    // The phone reaches Wi-Fi a day later with the rest of the recording.
    transcripts.push({ text: "after the break" });
    expect(await service.addChunk(chunk(id, 1))).toBe("stored");
    await service.idle();
    expect(service.status(id)).toMatchObject({ state: "recording", chunkCount: null });
    expect(await service.finish(id, 2, at(120_000))).toBe("finished");
    await service.idle();
    expect(service.status(id)).toMatchObject({ state: "done", chunkCount: 2 });
    expect(docs.get(id)!.content).toContain("after the break");
  });

  test("the device's own finish replaces the count the gateway declared for it", async () => {
    const id = await start();
    transcripts.push({ text: "one" });
    await service.addChunk(chunk(id, 0));
    advance(ABANDONED_AFTER_MS + 60_000);
    await pass();
    expect(service.status(id)?.chunkCount).toBe(1);
    // The phone never uploaded its second chunk but knows it recorded it.
    expect(await service.finish(id, 2, at(120_000))).toBe("finished");
    expect(await service.finish(id, 3, at(180_000))).toBe("conflict");
    expect(service.status(id)?.chunkCount).toBe(2);
  });

  test("audio that decodes to nothing is given up on at once", async () => {
    const id = await start();
    transcripts.push({ kind: "unreadable" });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    expect(calls).toHaveLength(1);
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "failed", attempts: 0 });
  });

  test("a transcriber gone mid-run spends no attempt", async () => {
    const id = await start();
    transcripts.push({ kind: "unavailable" });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "pending", attempts: 0 });
  });

  test("a transcriber that throws backs the chunk off instead of holding the queue", async () => {
    const id = await start();
    transcripts.push(new Error("boom"), { text: "second" });
    await service.addChunk(chunk(id, 0));
    await service.addChunk(chunk(id, 1));
    await service.idle();
    // The throwing chunk counted an attempt and waits; the next one went on.
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "pending", attempts: 1 });
    expect(getRecordingChunk(db, id, 1)).toMatchObject({ status: "transcribed" });
  });

  test("a document that cannot be written does not hold the other sessions", async () => {
    const stuck = await start();
    const fine = await start();
    failingIngest.add(stuck);
    transcripts.push({ text: "stuck" }, { text: "fine" });
    await service.addChunk(chunk(stuck, 0));
    await service.finish(stuck, 1, at(60_000));
    await service.idle();
    await service.addChunk(chunk(fine, 0));
    await service.finish(fine, 1, at(60_000));
    await service.idle();
    expect(docs.has(fine)).toBe(true);
    expect(service.status(stuck)?.state).toBe("transcribing");

    failingIngest.clear();
    await pass();
    expect(service.status(stuck)?.state).toBe("done");
  });

  test("a finished session still missing chunks is written with the gap after the grace period", async () => {
    const id = await start();
    transcripts.push({ text: "opening" }, { text: "closing" });
    await service.addChunk(chunk(id, 0));
    await service.addChunk(chunk(id, 2));
    await service.finish(id, 3, at(180_000));
    await service.idle();
    expect(docs.size).toBe(0);

    advance(MISSING_GRACE_MS + 60_000);
    await pass();
    const content = docs.get(id)!.content;
    expect(content).toContain("— a part of the recording did not arrive —");

    // The late chunk still lands, and the document is written again.
    transcripts.push({ text: "middle" });
    await service.addChunk(chunk(id, 1));
    await service.idle();
    expect(docs.get(id)!.content).not.toContain("did not arrive");
    expect(docs.get(id)!.content).toContain("middle");
  });

  test("deleting a session mid-transcription leaves no chunk and no document", async () => {
    const id = await start();
    await service.addChunk(chunk(id, 0, {}));
    hold();
    transcripts.push({ text: "secret" });
    service.kick();
    // The transcription is in flight; delete underneath it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await service.delete(id)).toBe(true);
    release();
    await service.idle();
    expect(getRecordingChunk(db, id, 0)).toBeNull();
    expect(docs.size).toBe(0);
    expect(service.status(id)).toBeNull();
    expect(await service.delete(id)).toBe(false);
  });
});

describe("RecordingTranscriptionService kept audio", () => {
  const DAY = 24 * 60 * 60 * 1000;

  test("by default the audio is gone once a chunk is settled, and nothing can be played", async () => {
    const id = await start();
    transcripts.push({ text: "hello" });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    expect(service.chunks(id)).toEqual([
      {
        seq: 0,
        startedAt: at(0),
        durationMs: 60_000,
        status: "transcribed",
        interrupted: false,
        audio: false,
        audioDeletedAt: null,
      },
    ]);
    expect(service.chunkAudio(id, 0)).toBeNull();
  });

  test("kept audio can be played until its retention ends, then is deleted", async () => {
    keepDays = 2;
    const id = await start();
    transcripts.push({ text: "hello" }, null);
    await service.addChunk(chunk(id, 0));
    await service.addChunk(chunk(id, 1, { silent: true, audio: null, mimeType: null }));
    await service.idle();
    const settledAt = now.toISOString();

    // Kept with its type, and dated for deletion two days after it settled.
    expect(service.chunkAudio(id, 0)).toEqual({
      audio: new TextEncoder().encode("audio-0"),
      mimeType: "audio/aac",
    });
    expect(service.chunks(id)?.[0]).toMatchObject({
      audio: true,
      audioDeletedAt: new Date(Date.parse(settledAt) + 2 * DAY).toISOString(),
    });
    // A silent chunk never had audio to keep.
    expect(service.chunks(id)?.[1]).toMatchObject({ status: "silent", audio: false });

    advance(2 * DAY - 1);
    await pass();
    expect(service.chunkAudio(id, 0)).not.toBeNull();
    advance(1);
    await pass();
    expect(service.chunkAudio(id, 0)).toBeNull();
    expect(service.chunks(id)?.[0]).toMatchObject({ audio: false, audioDeletedAt: null });
    // The transcript stays.
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "transcribed", text: "hello" });
  });

  test("a chunk given up on keeps its audio too", async () => {
    keepDays = 1;
    const id = await start();
    transcripts.push({ kind: "unreadable" });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    expect(getRecordingChunk(db, id, 0)).toMatchObject({ status: "failed" });
    expect(service.chunkAudio(id, 0)?.mimeType).toBe("audio/aac");
  });

  test("a pending chunk's audio is never played nor deleted by the retention sweep", async () => {
    keepDays = 1;
    readiness = { runnable: false, reason: "no model" };
    const id = await start();
    await service.addChunk(chunk(id, 0));
    await service.idle();
    advance(3 * DAY);
    await pass();
    expect(service.chunks(id)?.[0]).toMatchObject({
      status: "pending",
      audio: true,
      audioDeletedAt: null,
    });
    expect(service.chunkAudio(id, 0)).toBeNull();
    expect(readRecordingChunkAudio(db, id, 0)).not.toBeNull();
  });

  test("lowering the retention to nothing deletes the kept audio at the next pass", async () => {
    keepDays = 30;
    const id = await start();
    transcripts.push({ text: "hello" });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    expect(service.chunkAudio(id, 0)).not.toBeNull();
    keepDays = 0;
    review = false;
    voiceSelections = 0;
    voiceSource = undefined;
    await pass();
    expect(service.chunkAudio(id, 0)).toBeNull();
  });

  test("a retention past a year is held to a year", async () => {
    keepDays = 10_000;
    const id = await start();
    transcripts.push({ text: "hello" });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    expect(service.chunks(id)?.[0]?.audioDeletedAt).toBe(
      new Date(now.getTime() + 365 * DAY).toISOString(),
    );
  });

  test("deleting a recording deletes its kept audio", async () => {
    keepDays = 7;
    const id = await start();
    transcripts.push({ text: "hello" });
    await service.addChunk(chunk(id, 0));
    await service.idle();
    expect(await service.delete(id)).toBe(true);
    expect(readRecordingChunkAudio(db, id, 0)).toBeNull();
    expect(service.chunks(id)).toBeNull();
  });

  test("the list of recordings carries chunk counts and the recorded time", async () => {
    const id = await start(undefined, "Standup");
    transcripts.push({ text: "hello" }, null, null, null, null, null, null);
    await service.addChunk(chunk(id, 0));
    await service.addChunk(
      chunk(id, 1, { silent: true, audio: null, mimeType: null, durationMs: 30_000 }),
    );
    await service.idle();
    expect(service.recent(10)).toEqual([
      {
        id,
        title: "Standup",
        startedAt: START,
        state: "recording",
        chunkCount: null,
        chunks: { received: 2, pending: 0, transcribed: 1, failed: 0, silent: 1 },
        durationMs: 90_000,
        speakers: 0,
        namedSpeakers: 0,
        documentId: null,
        conversations: [],
      },
    ]);
  });
});

describe("RecordingTranscriptionService speakers", () => {
  /** A chunk whose "audio" scripts who says what, for the replay transcriber and separator. */
  type Line = { startMs: number; endMs: number; text: string; voice: string };
  function spoken(sessionId: string, seq: number, lines: Line[]) {
    const script = { segments: lines };
    transcripts.push({
      text: lines.map((l) => l.text).join(" "),
      segments: lines.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
    });
    return chunk(sessionId, seq, { audio: new TextEncoder().encode(JSON.stringify(script)) });
  }

  async function twoSpeakerSession(): Promise<string> {
    const id = await start();
    await service.addChunk(
      spoken(id, 0, [
        { startMs: 0, endMs: 3_000, text: "Shall we look at the budget?", voice: "maya" },
        { startMs: 4_000, endMs: 7_000, text: "Yes, travel first.", voice: "owner" },
      ]),
    );
    await service.addChunk(
      spoken(id, 1, [
        { startMs: 0, endMs: 2_000, text: "Travel is up ten percent.", voice: "maya" },
        { startMs: 2_000, endMs: 5_000, text: "Then we cut it.", voice: "maya" },
      ]),
    );
    await service.finish(id, 2, at(120_000));
    await service.idle();
    return id;
  }

  test("tells voices apart across chunks and deletes the vectors once grouped", async () => {
    separator = new ReplayVoiceSeparator();
    const id = await twoSpeakerSession();

    const lines = docs.get(id)!.content.split("\n").slice(4);
    expect(lines).toEqual([
      "[00:00:00] Speaker 1: Shall we look at the budget?",
      "[00:00:04] Speaker 2: Yes, travel first.",
      "[00:01:00] Speaker 1: Travel is up ten percent. Then we cut it.",
    ]);
    const vectors = db
      .prepare<[string], { n: number }>(
        "SELECT COUNT(*) AS n FROM recording_chunks WHERE session_id = ? AND voice_vectors IS NOT NULL",
      )
      .get(id)!.n;
    expect(vectors).toBe(0);
    expect(service.speakers(id)).toEqual([
      expect.objectContaining({
        speaker: 1,
        talkMs: 8_000,
        samples: ["Shall we look at the budget?", "Travel is up ten percent. Then we cut it."],
      }),
      expect.objectContaining({ speaker: 2, talkMs: 3_000, samples: ["Yes, travel first."] }),
    ]);
  });

  test("the owner's mapping names the lines and makes the person a participant", async () => {
    separator = new ReplayVoiceSeparator();
    const maya = findOrCreatePerson(
      db,
      { role: "sender", name: "Maya", emails: ["maya@example.com"] },
      "gmail:test",
      "2026-01-01",
    )!;
    const id = await twoSpeakerSession();

    expect(await service.setSpeaker(id, 1, { kind: "person", personId: maya })).toBe("set");
    expect(await service.setSpeaker(id, 2, { kind: "self" })).toBe("set");
    await service.idle();

    const doc = docs.get(id)!;
    expect(doc.content).toContain("[00:00:00] Maya: Shall we look at the budget?");
    expect(doc.content).toContain("[00:00:04] You: Yes, travel first.");
    expect(doc.metadata.people).toEqual([
      { name: "You", role: "participant", isSelf: true },
      { role: "participant", personId: maya, name: "Maya" },
    ]);

    expect(await service.setSpeaker(id, 1, { kind: "name", name: "Guest" })).toBe("set");
    await service.idle();
    expect(docs.get(id)!.content).toContain("Guest: Shall we look at the budget?");
    expect(docs.get(id)!.metadata.people).toEqual([
      { name: "You", role: "participant", isSelf: true },
    ]);
  });

  test("suggests the overlapping event's title and attendees, never a name heard in the transcript", async () => {
    separator = new ReplayVoiceSeparator();
    const jamie = findOrCreatePerson(
      db,
      { role: "sender", name: "Jamie R.", emails: ["jamie@example.com"] },
      "gmail:test",
      "2026-01-01",
    )!;
    const asked: string[][] = [];
    calendar = (from, to) => {
      asked.push([from, to]);
      return [
        // Overlaps half a minute; the sync below overlaps the whole recording.
        {
          documentId: "doc-coffee",
          title: "Coffee",
          start: at(-30 * 60_000),
          end: at(30_000),
          attendees: [],
        },
        {
          documentId: "doc-sync",
          title: "Weekly sync",
          start: at(-5 * 60_000),
          end: at(55 * 60_000),
          attendees: [{ personId: "p-priya", name: "Priya S." }],
        },
        // Ends before the recording starts: not taken, whatever the reader says.
        {
          documentId: "doc-early",
          title: "Standup",
          start: at(-60 * 60_000),
          end: at(-30 * 60_000),
          attendees: [],
        },
      ];
    };
    const id = await start();
    await service.addChunk(
      spoken(id, 0, [
        { startMs: 0, endMs: 3_000, text: "Thanks, Jamie. Where are we?", voice: "owner" },
        { startMs: 4_000, endMs: 7_000, text: "Nearly done.", voice: "jamie" },
      ]),
    );
    await service.finish(id, 1, at(60_000));
    await service.idle();

    const result = await service.suggestions(id);
    expect(asked).toEqual([[START, at(60_000)]]);
    expect(result?.suggestions).toEqual([
      {
        key: "title:doc-sync",
        kind: "title",
        source: "calendar",
        title: "Weekly sync",
        documentId: "doc-sync",
      },
      {
        key: "person:p-priya",
        kind: "person",
        source: "calendar",
        speaker: null,
        personId: "p-priya",
        name: "Priya S.",
        evidence: "Weekly sync",
      },
      // The coffee overlaps too, with nobody invited.
    ]);

    // Accepting is the mapping and title routes; each suggestion then goes.
    expect(await service.setSpeaker(id, 2, { kind: "person", personId: jamie })).toBe("set");
    expect(await service.setTitle(id, "  Weekly sync ")).toBe(true);
    expect(await service.dismissSuggestion(id, "person:p-priya")).toBe(true);
    expect((await service.suggestions(id))?.suggestions).toEqual([]);
    await service.idle();
    expect(docs.get(id)!.title).toBe("Weekly sync");

    // Clearing the title goes back to the date-based one and brings the suggestion back.
    expect(await service.setTitle(id, null)).toBe(true);
    expect((await service.suggestions(id))?.suggestions.map((s) => s.key)).toEqual([
      "title:doc-sync",
    ]);
  });

  test("a calendar that cannot be read leaves nothing to suggest; an unknown recording has none", async () => {
    separator = new ReplayVoiceSeparator();
    calendar = () => {
      throw new Error("analytics offline");
    };
    const id = await start();
    await service.addChunk(
      spoken(id, 0, [
        { startMs: 0, endMs: 3_000, text: "Alex, your turn.", voice: "owner" },
        { startMs: 4_000, endMs: 7_000, text: "Right.", voice: "alex" },
      ]),
    );
    await service.finish(id, 1, at(60_000));
    await service.idle();
    expect((await service.suggestions(id))?.suggestions).toEqual([]);
    expect(await service.suggestions(randomUUID())).toBeNull();
    expect(await service.dismissSuggestion(randomUUID(), "x")).toBe(false);
    expect(await service.setTitle(randomUUID(), "x")).toBe(false);
  });

  test("refuses a speaker the session does not have and a person nobody is", async () => {
    separator = new ReplayVoiceSeparator();
    const id = await twoSpeakerSession();
    expect(await service.setSpeaker(id, 3, { kind: "self" })).toBe("missing");
    expect(await service.setSpeaker(id, 1, { kind: "person", personId: "nobody" })).toBe(
      "no-such-person",
    );
    expect(service.speakers(randomUUID())).toBeNull();
  });

  test("without a separator, or when it fails, the transcript is written unattributed", async () => {
    const id = await twoSpeakerSession();
    expect(docs.get(id)!.content).toContain("[00:00:00] Shall we look at the budget?");
    expect(service.speakers(id)).toEqual([]);

    separator = {
      name: "broken",
      model: "broken",
      separate: () => Promise.reject(new Error("model crashed")),
      group: () => Promise.reject(new Error("model crashed")),
      dispose: async () => {},
    };
    const other = await twoSpeakerSession();
    expect(docs.get(other)!.content).toContain("[00:00:04] Yes, travel first.");
  });

  test("voices are deleted even when grouping fails", async () => {
    const replay = new ReplayVoiceSeparator();
    separator = {
      name: "flaky",
      model: "flaky",
      separate: (audio) => replay.separate(audio),
      group: () => Promise.reject(new Error("worker died")),
      dispose: async () => {},
    };
    const id = await twoSpeakerSession();
    expect(docs.get(id)!.content).toContain("[00:00:00] Shall we look at the budget?");
    const vectors = db
      .prepare<[string], { n: number }>(
        "SELECT COUNT(*) AS n FROM recording_chunks WHERE session_id = ? AND voice_vectors IS NOT NULL",
      )
      .get(id)!.n;
    expect(vectors).toBe(0);
  });
});

test("restored review holds all recording work and preserves pending/completed history and audio", async () => {
  review = true;
  const id = await start(undefined, undefined, "ambient");
  await service.addChunk(chunk(id, 0));
  db.prepare(
    "INSERT INTO recording_chunks(session_id,seq,started_at,duration_ms,audio,status,text,voice_vectors,next_attempt_at,received_at,settled_at) VALUES(?,1,?,1000,?,'transcribed','Invented saved transcript',?,?,?,?)",
  ).run(
    id,
    START,
    Buffer.from("invented audio"),
    Buffer.from("invented vectors"),
    START,
    START,
    START,
  );
  db.prepare(
    "INSERT INTO recording_speakers(session_id,speaker,name) VALUES(?,1,'Invented speaker')",
  ).run(id);
  db.prepare(
    "INSERT INTO recording_marks(session_id,note_id,marked_at) VALUES(?,'invented-note',?)",
  ).run(id, START);
  db.prepare(
    "INSERT INTO recording_suggestion_dismissals(session_id,key,dismissed_at) VALUES(?,'invented-choice',?)",
  ).run(id, START);
  const completed = await start(undefined, undefined, "ambient");
  db.prepare("UPDATE recording_sessions SET finished_at=?,chunk_count=1,revision=2 WHERE id=?").run(
    START,
    completed,
  );
  db.prepare(
    "INSERT INTO recording_chunks(session_id,seq,started_at,duration_ms,audio,status,text,voice_vectors,next_attempt_at,received_at,settled_at) VALUES(?,0,?,1000,?,'transcribed','Invented completed transcript',?,?,?,?)",
  ).run(
    completed,
    START,
    Buffer.from("invented completed audio"),
    Buffer.from("invented completed vectors"),
    START,
    START,
    START,
  );
  db.prepare(
    "INSERT INTO recording_participants(session_id,key,name,added_at) VALUES(?,'name:invented observer','Invented observer',?)",
  ).run(id, START);
  db.prepare(
    "INSERT INTO recording_conversations(session_id,n,first_seq,last_seq,started_at,ended_at,title,content_hash,closed_at) VALUES(?,1,0,1,?,?,'Invented reviewed title','saved-content-hash',?)",
  ).run(id, START, at(120_000), START);
  db.prepare(
    "INSERT INTO recording_conversations(session_id,n,first_seq,last_seq,started_at,ended_at,closed_at) VALUES(?,1,0,0,?,?,?)",
  ).run(completed, START, at(1000), START);
  gapMs = 90_000;
  const tables = [
    "recording_sessions",
    "recording_chunks",
    "recording_marks",
    "recording_speakers",
    "recording_participants",
    "recording_conversations",
    "recording_suggestion_dismissals",
  ];
  const before = tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  advance(20 * 24 * 60 * 60 * 1000);
  await pass();
  expect(tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all())).toEqual(before);
  expect(calls).toEqual([]);
  expect(voiceSelections).toBe(0);
  expect(docs.size).toBe(0);
  expect(service.status(id)?.reviewRequired).toBe(true);
  expect(service.recent(1)[0]?.reviewRequired).toBe(true);
  review = undefined;
  await pass();
  expect(tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all())).toEqual(before);
});

test("review raised during transcription prevents settlement, projection and audio deletion", async () => {
  const id = await start();
  hold();
  transcripts.push({ text: "Invented pending transcript" });
  await service.addChunk(chunk(id, 0));
  while (calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  review = true;
  release();
  await service.idle();
  expect(getRecordingChunk(db, id, 0)?.status).toBe("pending");
  expect(readRecordingChunkAudio(db, id, 0)).not.toBeNull();
  expect(docs.size).toBe(0);
});

async function savedVoiceHistory(): Promise<string> {
  const id = await start();
  db.prepare("UPDATE recording_sessions SET finished_at=?,chunk_count=1,revision=2 WHERE id=?").run(
    START,
    id,
  );
  db.prepare(
    "INSERT INTO recording_chunks(session_id,seq,started_at,duration_ms,status,text,voices,voice_vectors,next_attempt_at,received_at) VALUES(?,0,?,1000,'transcribed','Invented voice history',?,?,?,?)",
  ).run(
    id,
    START,
    JSON.stringify([{ startMs: 0, endMs: 1000 }]),
    Buffer.from(new Float32Array([1, 0]).buffer),
    START,
    START,
  );
  return id;
}

test("real loader readiness holds projection and vectors until reviewed local preparation completes", async () => {
  review = true;
  let releaseModels!: () => void;
  const models = new Promise<void>((resolve) => {
    releaseModels = resolve;
  });
  const available = vi.fn(async () => {
    await models;
    return true;
  });
  const group = vi.fn(async () => [0]);
  const create = vi.fn(() => ({
    name: "invented",
    model: "invented-scripted-model",
    separate: async () => ({ windows: [], vectors: [] }),
    group,
    dispose: async () => {},
  }));
  voiceSource = createVoiceSeparatorSource({
    modelsDir: dbPath + ".models",
    policy: () => ({ mode: "local", reviewRequired: review !== false }),
    available,
    download: async () => {},
    create,
  });
  const id = await savedVoiceHistory();
  await pass();
  expect(available).not.toHaveBeenCalled();
  review = false;
  const running = pass();
  try {
    await vi.waitFor(() => expect(available).toHaveBeenCalledOnce());
    expect(
      db.prepare("SELECT voice_vectors FROM recording_chunks WHERE session_id=?").pluck().get(id),
    ).not.toBeNull();
    expect(service.status(id)?.projected).toBe(false);
    expect(docs.has(id)).toBe(false);
    expect(create).not.toHaveBeenCalled();
  } finally {
    releaseModels();
    await running;
  }
  expect(group).toHaveBeenCalledOnce();
  expect(service.status(id)?.projected).toBe(true);
  expect(docs.has(id)).toBe(true);
});

test("unavailable local preparation preserves ungrouped history without same-pass retry or false completion", async () => {
  review = true;
  voiceSource = createVoiceSeparatorSource({
    modelsDir: dbPath + ".models",
    policy: () => ({ mode: "local", reviewRequired: review !== false }),
    available: async () => false,
    download: async () => {
      throw new Error("Unexpected download");
    },
  });
  const id = await savedVoiceHistory();
  review = false;
  await pass();
  expect(service.status(id)?.projected).toBe(false);
  expect(docs.has(id)).toBe(false);
  expect(
    db.prepare("SELECT voice_vectors FROM recording_chunks WHERE session_id=?").pluck().get(id),
  ).not.toBeNull();
});

test("mode generation change while grouping cannot publish or discard stale voice vectors", async () => {
  review = true;
  let mode: "local" | "off" = "local";
  let releaseGroup!: (value: number[]) => void;
  const labels = new Promise<number[]>((resolve) => {
    releaseGroup = resolve;
  });
  const group = vi.fn(() => labels);
  voiceSource = createVoiceSeparatorSource({
    modelsDir: dbPath + ".models",
    policy: () => ({ mode, reviewRequired: review !== false }),
    available: async () => true,
    download: async () => {},
    create: () => ({
      name: "invented",
      model: "invented-scripted-model",
      separate: async () => ({ windows: [], vectors: [] }),
      group,
      dispose: async () => {},
    }),
  });
  const id = await savedVoiceHistory();
  review = false;
  const running = pass();
  try {
    await vi.waitFor(() => expect(group).toHaveBeenCalledOnce());
    mode = "off";
    voiceSource.refresh();
  } finally {
    releaseGroup([0]);
    await running;
  }
  expect(service.status(id)?.projected).toBe(false);
  expect(docs.has(id)).toBe(false);
  expect(
    db.prepare("SELECT voice_vectors FROM recording_chunks WHERE session_id=?").pluck().get(id),
  ).not.toBeNull();
});

test("choice change at preparation completion is fenced before reading a separator or publishing history", async () => {
  review = true;
  let mode: "local" | "off" = "local";
  const group = vi.fn(async () => [0]);
  voiceSource = createVoiceSeparatorSource({
    modelsDir: dbPath + ".models",
    policy: () => ({ mode, reviewRequired: review !== false }),
    available: async () => true,
    download: async () => {},
    create: () => ({
      name: "invented",
      model: "invented-scripted-model",
      separate: async () => ({ windows: [], vectors: [] }),
      group,
      dispose: async () => {},
    }),
  });
  const settled = voiceSource.settled.bind(voiceSource);
  voiceSource.settled = async () => {
    const state = await settled();
    mode = "off";
    voiceSource!.refresh();
    return state;
  };
  const id = await savedVoiceHistory();
  review = false;
  await pass();
  expect(group).not.toHaveBeenCalled();
  expect(service.status(id)?.projected).toBe(false);
  expect(
    db.prepare("SELECT voice_vectors FROM recording_chunks WHERE session_id=?").pluck().get(id),
  ).not.toBeNull();
});

describe("RecordingTranscriptionService conversations of an all-day session", () => {
  type Line = { startMs: number; endMs: number; text: string; voice: string };
  function spoken(sessionId: string, seq: number, lines: Line[]) {
    transcripts.push({
      text: lines.map((l) => l.text).join(" "),
      segments: lines.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
    });
    const script = { segments: lines };
    return chunk(sessionId, seq, { audio: new TextEncoder().encode(JSON.stringify(script)) });
  }
  const silence = (sessionId: string, seq: number) =>
    chunk(sessionId, seq, { silent: true, audio: null, mimeType: null });
  const vectorsOf = (id: string) =>
    db
      .prepare<[string], { seq: number }>(
        "SELECT seq FROM recording_chunks WHERE session_id = ? AND voice_vectors IS NOT NULL ORDER BY seq",
      )
      .all(id)
      .map((r) => r.seq);

  /**
   * Two minutes of talk, two minutes of silence, then more talk, all in
   * minute-long chunks; the session is left open.
   */
  async function morning(origin: "explicit" | "ambient" = "ambient"): Promise<string> {
    const id = await start(undefined, undefined, origin);
    await service.addChunk(
      spoken(id, 0, [
        { startMs: 0, endMs: 3_000, text: "Shall we look at the budget?", voice: "maya" },
        { startMs: 4_000, endMs: 7_000, text: "Yes, travel first.", voice: "owner" },
      ]),
    );
    await service.addChunk(silence(id, 1));
    await service.addChunk(silence(id, 2));
    await service.addChunk(
      spoken(id, 3, [
        { startMs: 10_000, endMs: 14_000, text: "Is the projector free?", voice: "jamie" },
      ]),
    );
    await service.idle();
    return id;
  }

  beforeEach(() => {
    separator = new ReplayVoiceSeparator();
    gapMs = 90_000;
  });

  test("a conversation a long silence ended is written, with its speakers, while the session goes on", async () => {
    const id = await morning();

    expect(service.status(id)!.state).toBe("recording");
    const doc = docs.get(id)!;
    expect(doc.title).toBe("Conversation, 2026-03-02 10:00");
    expect(doc.content.split("\n").slice(4)).toEqual([
      "[00:00:00] Speaker 1: Shall we look at the budget?",
      "[00:00:04] Speaker 2: Yes, travel first.",
    ]);
    expect(doc.metadata.extra).toMatchObject({ recordingOrigin: "ambient", conversation: 1 });
    expect(docs.size).toBe(1);
    expect(service.speakers(id)!.map((s) => [s.speaker, s.conversation])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    // Only the closed conversation's vectors are gone; the talk still going on keeps its own.
    expect(vectorsOf(id)).toEqual([3]);
    expect(service.summary(id)!.conversations).toEqual([
      expect.objectContaining({ n: 1, title: "Conversation, 2026-03-02 10:00", titled: false }),
    ]);
    // The session itself reads as the day's recording.
    expect(service.summary(id)!.title).toBe("All-day recording, 2026-03-02 10:00");
  });

  test("finishing the session writes its last conversation, timed from its own start", async () => {
    const id = await morning();
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();

    const second = docs.get(`${id}:2`)!;
    expect(second.title).toBe("Conversation, 2026-03-02 10:03");
    // Speakers are numbered on across the session: voices of one conversation
    // are never compared with another's.
    expect(second.content.split("\n").slice(4)).toEqual([
      "[00:00:10] Speaker 3: Is the projector free?",
    ]);
    expect(docs.get(id)!.content).not.toContain("projector");
    expect(vectorsOf(id)).toEqual([]);
    expect(service.status(id)!.state).toBe("done");
  });

  test("finishing after an open projection snapshot still publishes its last conversation", async () => {
    const id = await morning();
    const first = docs.get(id);
    db.prepare("UPDATE recording_sessions SET revision=revision+1 WHERE id=?").run(id);
    const getSession = recordingStorage.getRecordingSession;
    let finishing: Promise<unknown> | undefined;
    const snapshot = vi
      .spyOn(recordingStorage, "getRecordingSession")
      .mockImplementation((handle, sessionId) => {
        const session = getSession(handle, sessionId);
        if (sessionId === id && session?.finishedAt === null && !finishing) {
          // The read already holds an open snapshot when the device's finish commits.
          snapshot.mockRestore();
          finishing = service.finish(id, 4, at(4 * 60_000));
        }
        return session;
      });
    try {
      await pass();
      expect(finishing).toBeDefined();
      await finishing;
      await service.idle();
      expect(service.status(id)!.state).toBe("done");
      expect([...docs.keys()]).toEqual([id, `${id}:2`]);
      expect(docs.get(id)).toBe(first);
      expect(docs.get(`${id}:2`)).toMatchObject({
        content: expect.stringContaining("Is the projector free?"),
      });
      expect(service.summary(id)!.conversations.map((c) => c.n)).toEqual([1, 2]);
      expect(
        db
          .prepare("SELECT revision = projected_revision FROM recording_sessions WHERE id=?")
          .pluck()
          .get(id),
      ).toBe(1);
    } finally {
      snapshot.mockRestore();
    }
  });

  test("a recording the owner started stays one document, however long its silences", async () => {
    const id = await morning("explicit");
    expect(docs.size).toBe(0);
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();

    expect([...docs.keys()]).toEqual([id]);
    expect(docs.get(id)!.content).toContain("projector");
    expect(service.summary(id)!.conversations).toEqual([]);
  });

  test("with no gap set, an all-day session is one document as before", async () => {
    gapMs = 0;
    const id = await morning();
    expect(docs.size).toBe(0);
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();

    expect([...docs.keys()]).toEqual([id]);
  });

  test("an all-day session that was one conversation stays one document under its own id", async () => {
    const id = await start(undefined, undefined, "ambient");
    await service.addChunk(
      spoken(id, 0, [{ startMs: 0, endMs: 3_000, text: "Morning, all.", voice: "maya" }]),
    );
    await service.finish(id, 1, at(60_000));
    await service.idle();

    expect([...docs.keys()]).toEqual([id]);
    expect(service.summary(id)!.conversations).toEqual([]);
  });

  test("naming a speaker writes again only the conversation they spoke in", async () => {
    const id = await morning();
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();
    const second = docs.get(`${id}:2`);

    expect(await service.setSpeaker(id, 2, { kind: "self" })).toBe("set");
    await service.idle();

    expect(docs.get(id)!.content).toContain("[00:00:04] You: Yes, travel first.");
    expect(docs.get(`${id}:2`)).toBe(second);
  });

  const someone = (name: string, email: string) =>
    findOrCreatePerson(db, { role: "sender", name, emails: [email] }, "gmail:test", "2026-01-01")!;
  const linked = (externalId: string) =>
    docs.get(externalId)!.metadata.people!.flatMap((p) => (p.personId ? [p.personId] : []));

  test("each conversation links only the people who spoke in it", async () => {
    const maya = someone("Maya", "maya@example.com");
    const jamie = someone("Jamie", "jamie@example.com");
    const id = await morning();
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();

    expect(await service.setSpeaker(id, 1, { kind: "person", personId: maya })).toBe("set");
    expect(await service.setSpeaker(id, 3, { kind: "person", personId: jamie })).toBe("set");
    await service.idle();

    expect(linked(id)).toEqual([maya]);
    expect(linked(`${id}:2`)).toEqual([jamie]);
  });

  test("someone present without a turn is a participant of every conversation", async () => {
    const david = someone("David", "david@example.com");
    const id = await morning();
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();

    expect(await service.addParticipant(id, { personId: david })).toBe("added");
    await service.idle();

    expect(linked(id)).toEqual([david]);
    expect(linked(`${id}:2`)).toEqual([david]);
  });

  test("a speaker remapped to someone else of the same name moves the conversation's link", async () => {
    const first = someone("Maya", "maya@example.com");
    const second = someone("Maya", "maya@example.org");
    expect(second).not.toBe(first);
    const id = await morning();
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();

    await service.setSpeaker(id, 1, { kind: "person", personId: first });
    await service.idle();
    const content = docs.get(id)!.content;
    expect(linked(id)).toEqual([first]);

    await service.setSpeaker(id, 1, { kind: "person", personId: second });
    await service.idle();
    // Not a word of the text changed, but the link did.
    expect(docs.get(id)!.content).toBe(content);
    expect(linked(id)).toEqual([second]);
  });

  test("someone mapped in one conversation is still suggested for the next they attend", async () => {
    const maya = someone("Maya", "maya@example.com");
    calendar = () => [
      {
        documentId: "doc-facilities",
        title: "Facilities sync",
        start: at(3 * 60_000),
        end: at(4 * 60_000),
        attendees: [{ personId: maya, name: "Maya" }],
      },
    ];
    const id = await morning();
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();
    await service.setSpeaker(id, 1, { kind: "person", personId: maya });
    await service.idle();

    expect((await service.suggestions(id, 2))!.suggestions).toContainEqual(
      expect.objectContaining({ kind: "person", personId: maya, key: `c2:person:${maya}` }),
    );
  });

  test("a conversation takes the owner's title", async () => {
    const id = await morning();
    expect(await service.setConversationTitle(id, 1, " Budget chat ")).toBe(true);
    expect(await service.setConversationTitle(id, 7, "Nope")).toBe(false);
    await service.idle();

    expect(docs.get(id)!.title).toBe("Budget chat");
    expect(service.summary(id)!.conversations[0]).toMatchObject({
      title: "Budget chat",
      titled: true,
    });
  });

  test("a marked moment goes to its conversation, and waits while its conversation goes on", async () => {
    const id = await morning();
    await service.mark(id, "note-1", at(5_000));
    await service.mark(id, "note-2", at(3 * 60_000 + 12_000));
    await service.idle();

    expect(docs.get(id)!.content).toContain("★ Marked moment");
    expect(docs.get(id)!.content.match(/★/g)).toHaveLength(1);

    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();
    expect(docs.get(`${id}:2`)!.content).toContain("[00:00:12] ★ Marked moment");
  });

  test("deleting the session deletes every conversation's document", async () => {
    const id = await morning();
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();
    expect(docs.size).toBe(2);

    expect(await service.delete(id)).toBe(true);
    expect(docs.size).toBe(0);
  });

  test("suggestions are made per conversation, and dismissed per conversation", async () => {
    calendar = () => [
      {
        documentId: "doc-standup",
        title: "Facilities sync",
        start: at(3 * 60_000),
        end: at(4 * 60_000),
        attendees: [],
      },
    ];
    const id = await morning();
    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();

    expect((await service.suggestions(id, 1))!.suggestions).toEqual([]);
    const [title] = (await service.suggestions(id, 2))!.suggestions;
    expect(title).toMatchObject({
      kind: "title",
      title: "Facilities sync",
      key: "c2:title:doc-standup",
    });
    expect(await service.suggestions(id, 9)).toBeNull();

    await service.dismissSuggestion(id, title!.key);
    expect((await service.suggestions(id, 2))!.suggestions).toEqual([]);
  });
});

describe("RecordingTranscriptionService participants without a turn", () => {
  async function finishedSession(): Promise<string> {
    const id = await start(undefined, "Q4 budget review");
    transcripts.push({ text: "Let's start with the travel budget." });
    await service.addChunk(chunk(id, 0));
    await service.finish(id, 1, at(60_000));
    await service.idle();
    return id;
  }

  function person(name: string, email: string): string {
    return findOrCreatePerson(
      db,
      { role: "sender", name, emails: [email] },
      "gmail:test",
      "2026-01-01",
    )!;
  }

  test("a person added as present becomes a participant and is named under the header", async () => {
    const david = person("David Lin", "david@example.com");
    const id = await finishedSession();

    expect(await service.addParticipant(id, { personId: david })).toBe("added");
    expect(await service.addParticipant(id, { name: "Sarah Mendez" })).toBe("added");
    await service.idle();

    const doc = docs.get(id)!;
    expect(doc.content.split("\n").slice(0, 4)).toEqual([
      "# Q4 budget review",
      "",
      "Recorded conversation · 2026-03-02 10:00 · 1 min",
      "Also present: David Lin, Sarah Mendez",
    ]);
    // A name without a person is text only, as for a speaker.
    expect(doc.metadata.people).toEqual([
      { name: "You", role: "participant", isSelf: true },
      { role: "participant", personId: david, name: "David Lin" },
    ]);
    expect(service.participants(id)).toEqual([
      { key: `person:${david}`, personId: david, name: "David Lin" },
      { key: "name:sarah mendez", personId: null, name: "Sarah Mendez" },
    ]);
  });

  test("adding someone twice changes nothing, and removing them writes the document again", async () => {
    const david = person("David Lin", "david@example.com");
    const id = await finishedSession();
    await service.addParticipant(id, { personId: david });
    await service.idle();
    const revision = () =>
      db
        .prepare<[string], { revision: number }>(
          "SELECT revision FROM recording_sessions WHERE id = ?",
        )
        .get(id)!.revision;
    const before = revision();

    expect(await service.addParticipant(id, { personId: david })).toBe("added");
    expect(revision()).toBe(before);
    expect(service.participants(id)).toHaveLength(1);

    expect(await service.removeParticipant(id, `person:${david}`)).toBe(true);
    await service.idle();
    expect(docs.get(id)!.content).not.toContain("Also present");
    expect(docs.get(id)!.metadata.people).toEqual([
      { name: "You", role: "participant", isSelf: true },
    ]);
    expect(await service.removeParticipant(id, `person:${david}`)).toBe(false);
  });

  test("refuses an unknown person and an unknown recording", async () => {
    const id = await finishedSession();
    expect(await service.addParticipant(id, { personId: "nobody" })).toBe("no-such-person");
    expect(await service.addParticipant("missing", { name: "Maya Reeves" })).toBe("missing");
    expect(service.participants("missing")).toBeNull();
  });

  test("someone who is also a speaker is linked once and not named again", async () => {
    separator = new ReplayVoiceSeparator();
    const maya = person("Maya Reeves", "maya@example.com");
    const id = await start();
    const lines = [
      { startMs: 0, endMs: 3_000, text: "Shall we look at the budget?", voice: "maya" },
    ];
    transcripts.push({
      text: lines[0]!.text,
      segments: [{ startMs: 0, endMs: 3_000, text: lines[0]!.text }],
    });
    await service.addChunk(
      chunk(id, 0, { audio: new TextEncoder().encode(JSON.stringify({ segments: lines })) }),
    );
    await service.finish(id, 1, at(60_000));
    await service.idle();

    await service.setSpeaker(id, 1, { kind: "person", personId: maya });
    await service.addParticipant(id, { personId: maya });
    await service.idle();

    const doc = docs.get(id)!;
    expect(doc.content).not.toContain("Also present");
    expect(doc.metadata.people).toEqual([
      { name: "You", role: "participant", isSelf: true },
      { role: "participant", personId: maya, name: "Maya Reeves" },
    ]);
  });

  test("a calendar attendee already present is not suggested again", async () => {
    const jamie = person("Jamie Lopez", "jamie@example.com");
    const id = await finishedSession();
    calendar = () => [
      {
        documentId: "doc-sync",
        title: "Q4 budget review",
        start: at(-5 * 60_000),
        end: at(55 * 60_000),
        attendees: [{ personId: jamie, name: "Jamie Lopez" }],
      },
    ];
    expect((await service.suggestions(id))!.suggestions).toEqual([
      expect.objectContaining({
        kind: "person",
        source: "calendar",
        personId: jamie,
        speaker: null,
      }),
    ]);

    await service.addParticipant(id, { personId: jamie });
    expect((await service.suggestions(id))!.suggestions).toEqual([]);
  });

  test("deleting the recording deletes its participants", async () => {
    const id = await finishedSession();
    await service.addParticipant(id, { name: "Sarah Mendez" });
    await service.delete(id);
    const left = db
      .prepare<[string], { n: number }>(
        "SELECT COUNT(*) AS n FROM recording_participants WHERE session_id = ?",
      )
      .get(id)!.n;
    expect(left).toBe(0);
  });
});

/** Settled restored chunks with two genuine closed ranges; no transcriber/model runs. */
async function savedSplitVoiceHistory(): Promise<string> {
  const id = await start(undefined, undefined, "ambient");
  keepDays = 365;
  gapMs = 90_000;
  db.prepare("UPDATE recording_sessions SET finished_at=?,chunk_count=3,revision=3 WHERE id=?").run(
    at(180_000),
    id,
  );
  for (const seq of [0, 2]) {
    db.prepare(
      "INSERT INTO recording_chunks(session_id,seq,started_at,duration_ms,audio,status,text,voices,voice_vectors,next_attempt_at,received_at,settled_at) VALUES(?,?,?,60000,?,'transcribed','Invented restored conversation',?,?,?,?,?)",
    ).run(
      id,
      seq,
      at(seq * 60_000),
      Buffer.from("invented retained audio"),
      JSON.stringify([{ startMs: 0, endMs: 1000 }]),
      Buffer.from(new Float32Array(seq === 0 ? [1, 0] : [0, 1]).buffer),
      START,
      START,
      START,
    );
  }
  db.prepare(
    "INSERT INTO recording_chunks(session_id,seq,started_at,duration_ms,silent,status,next_attempt_at,received_at,settled_at) VALUES(?,1,?,60000,1,'silent',?,?,?)",
  ).run(id, at(60_000), START, START, START);
  await directWriteGate(db).closeRecordingConversations(
    id,
    [
      { n: 1, firstSeq: 0, lastSeq: 1, startedAt: START, endedAt: at(120_000) },
      { n: 2, firstSeq: 2, lastSeq: 2, startedAt: at(120_000), endedAt: at(180_000) },
    ],
    START,
  );
  return id;
}

function savedVectors(id: string): unknown[] {
  return db
    .prepare("SELECT seq, voice_vectors FROM recording_chunks WHERE session_id=? ORDER BY seq")
    .all(id);
}

function savedConversationHashes(id: string): unknown[] {
  return db
    .prepare("SELECT n, content_hash FROM recording_conversations WHERE session_id=? ORDER BY n")
    .all(id);
}

test("restored split ranges stay dirty with their vectors while local preparation is unavailable", async () => {
  review = true;
  const create = vi.fn(() => {
    throw new Error("Unexpected separator construction");
  });
  voiceSource = createVoiceSeparatorSource({
    modelsDir: dbPath + ".models",
    policy: () => ({ mode: "local", reviewRequired: review !== false }),
    available: async () => false,
    download: async () => {
      throw new Error("Unexpected model download");
    },
    create,
  });
  const id = await savedSplitVoiceHistory();
  const vectors = savedVectors(id);
  const hashes = savedConversationHashes(id);
  review = false;
  await pass();
  expect(savedVectors(id)).toEqual(vectors);
  expect(savedConversationHashes(id)).toEqual(hashes);
  expect(docs.size).toBe(0);
  expect(service.status(id)?.projected).toBe(false);
  expect(create).not.toHaveBeenCalled();
});

test.each(["review", "mode"] as const)(
  "split grouping stops without vector consumption when %s changes while labels are held",
  async (change) => {
    review = true;
    let mode: "local" | "off" = "local";
    let releaseGroup!: (value: number[]) => void;
    const labels = new Promise<number[]>((resolve) => {
      releaseGroup = resolve;
    });
    const group = vi.fn(() => labels);
    voiceSource = createVoiceSeparatorSource({
      modelsDir: dbPath + ".models",
      policy: () => ({ mode, reviewRequired: review !== false }),
      available: async () => true,
      download: async () => {},
      create: () => ({
        name: "invented",
        model: "invented-scripted-model",
        separate: async () => ({ windows: [], vectors: [] }),
        group,
        dispose: async () => {},
      }),
    });
    const id = await savedSplitVoiceHistory();
    const vectors = savedVectors(id);
    review = false;
    const running = pass();
    try {
      await vi.waitFor(() => expect(group).toHaveBeenCalledOnce());
      if (change === "review") review = true;
      else {
        mode = "off";
        voiceSource.refresh();
      }
    } finally {
      releaseGroup([0]);
      await running;
    }
    expect(savedVectors(id)).toEqual(vectors);
    expect(docs.size).toBe(0);
    expect(service.status(id)?.projected).toBe(false);
    expect(savedConversationHashes(id)).toEqual([
      { n: 1, content_hash: null },
      { n: 2, content_hash: null },
    ]);
  },
);

test.each(["review", "mode"] as const)(
  "%s raised while an admitted range assignment finishes prevents the next range and projection",
  async (change) => {
    review = true;
    let mode: "local" | "off" = "off";
    voiceSource = createVoiceSeparatorSource({
      modelsDir: dbPath + ".models",
      policy: () => ({ mode, reviewRequired: review !== false }),
      available: async () => false,
      download: async () => {
        throw new Error("Unexpected model download");
      },
    });
    const id = await savedSplitVoiceHistory();
    let releaseAssignment!: () => void;
    const assignment = new Promise<void>((resolve) => {
      releaseAssignment = resolve;
    });
    beforeAssignVoices = vi.fn(() => assignment);
    review = false;
    const running = pass();
    try {
      await vi.waitFor(() => expect(beforeAssignVoices).toHaveBeenCalledOnce());
      if (change === "review") review = true;
      else {
        mode = "local";
        voiceSource.refresh();
      }
    } finally {
      releaseAssignment();
      await running;
    }
    expect(getRecordingChunk(db, id, 0)?.voices).not.toBeNull();
    expect(
      db
        .prepare("SELECT voice_vectors FROM recording_chunks WHERE session_id=? AND seq=0")
        .pluck()
        .get(id),
    ).toBeNull();
    expect(
      db
        .prepare("SELECT voice_vectors FROM recording_chunks WHERE session_id=? AND seq=2")
        .pluck()
        .get(id),
    ).not.toBeNull();
    expect(beforeAssignVoices).toHaveBeenCalledOnce();
    expect(docs.size).toBe(0);
    expect(service.status(id)?.projected).toBe(false);
  },
);

test("review raised during the first admitted conversation ingest leaves hashes dirty and resumes after acknowledgement", async () => {
  review = true;
  const id = await savedSplitVoiceHistory();
  let releaseIngest!: () => void;
  const ingest = new Promise<void>((resolve) => {
    releaseIngest = resolve;
  });
  beforeIngest = vi.fn(() => ingest);
  review = false;
  const running = pass();
  try {
    await vi.waitFor(() => expect(beforeIngest).toHaveBeenCalledOnce());
    review = true;
  } finally {
    releaseIngest();
    await running;
  }
  expect([...docs.keys()]).toEqual([id]); // The admitted first write may finish.
  expect(beforeIngest).toHaveBeenCalledOnce();
  expect(savedConversationHashes(id)).toEqual([
    { n: 1, content_hash: null },
    { n: 2, content_hash: null },
  ]);
  expect(service.status(id)?.projected).toBe(false);
  review = false;
  beforeIngest = undefined;
  await pass();
  expect([...docs.keys()]).toEqual([id, `${id}:2`]);
  expect(service.status(id)?.projected).toBe(true);
});

test.each([false, true])(
  "explicit delete still removes an admitted late document when review rises (split=%s)",
  async (split) => {
    review = true;
    const id = split ? await savedSplitVoiceHistory() : await savedVoiceHistory();
    let releaseIngest!: () => void;
    const ingest = new Promise<void>((resolve) => {
      releaseIngest = resolve;
    });
    beforeIngest = vi.fn(() => ingest);
    review = false;
    const running = pass();
    try {
      await vi.waitFor(() => expect(beforeIngest).toHaveBeenCalledOnce());
      expect(await service.delete(id)).toBe(true);
      review = true;
    } finally {
      releaseIngest();
      await running;
    }
    expect(docs.size).toBe(0);
    expect(service.status(id)).toBeNull();
    expect(savedConversationHashes(id)).toEqual([]);
  },
);

test("review raised while split history awaits real loader readiness prevents grouping and projection", async () => {
  review = true;
  let releaseModels!: () => void;
  const models = new Promise<void>((resolve) => {
    releaseModels = resolve;
  });
  const available = vi.fn(async () => {
    await models;
    return true;
  });
  const group = vi.fn(async () => [0]);
  const create = vi.fn(() => ({
    name: "invented",
    model: "invented-scripted-model",
    separate: async () => ({ windows: [], vectors: [] }),
    group,
    dispose: async () => {},
  }));
  voiceSource = createVoiceSeparatorSource({
    modelsDir: dbPath + ".models",
    policy: () => ({ mode: "local", reviewRequired: review !== false }),
    available,
    download: async () => {},
    create,
  });
  const id = await savedSplitVoiceHistory();
  const vectors = savedVectors(id);
  review = false;
  const running = pass();
  try {
    await vi.waitFor(() => expect(available).toHaveBeenCalledOnce());
    expect(savedVectors(id)).toEqual(vectors);
    expect(docs.size).toBe(0);
    review = true;
  } finally {
    releaseModels();
    await running;
  }
  expect(create).not.toHaveBeenCalled();
  expect(group).not.toHaveBeenCalled();
  expect(savedVectors(id)).toEqual(vectors);
  expect(docs.size).toBe(0);
  expect(service.status(id)?.projected).toBe(false);
});

async function closableAmbientHistory(finished: boolean): Promise<string> {
  const id = await start(undefined, undefined, "ambient");
  keepDays = 365;
  gapMs = 90_000;
  for (const seq of [0, 1, 2, 3]) {
    const silent = seq === 1 || seq === 2;
    db.prepare(
      "INSERT INTO recording_chunks(session_id,seq,started_at,duration_ms,silent,audio,status,text,voices,voice_vectors,next_attempt_at,received_at,settled_at) VALUES(?,?,?,60000,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      seq,
      at(seq * 60_000),
      silent ? 1 : 0,
      silent ? null : Buffer.from("invented retained audio"),
      silent ? "silent" : "transcribed",
      silent ? null : "Invented closable speech",
      silent ? null : JSON.stringify([{ startMs: 0, endMs: 1000 }]),
      silent ? null : Buffer.from(new Float32Array([1, 0]).buffer),
      START,
      START,
      START,
    );
  }
  if (finished) {
    db.prepare(
      "UPDATE recording_sessions SET finished_at=?,ended_at=?,chunk_count=4,revision=4 WHERE id=?",
    ).run(at(240_000), at(240_000), id);
  }
  return id;
}

test.each([false, true])(
  "review after an admitted conversation close prevents later closure/grouping/projection (finished=%s)",
  async (finished) => {
    review = true;
    const first = await closableAmbientHistory(finished);
    const second = await closableAmbientHistory(finished);
    const vectors = [savedVectors(first), savedVectors(second)];
    let releaseClose!: () => void;
    const closing = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    beforeCloseConversations = vi.fn(() => closing);
    review = false;
    const running = pass();
    try {
      await vi.waitFor(() => expect(beforeCloseConversations).toHaveBeenCalledOnce());
      review = true;
    } finally {
      releaseClose();
      await running;
    }
    expect(beforeCloseConversations).toHaveBeenCalledOnce();
    const counts = [first, second].map((id) =>
      Number(
        db
          .prepare("SELECT count(*) FROM recording_conversations WHERE session_id=?")
          .pluck()
          .get(id),
      ),
    );
    expect(counts.filter((count) => count > 0)).toHaveLength(1); // One admitted close may finish; no next submission.
    expect(counts.filter((count) => count === 0)).toHaveLength(1);
    expect([savedVectors(first), savedVectors(second)]).toEqual(vectors);
    expect(docs.size).toBe(0);
    expect(voiceSelections).toBe(0);
    expect([service.status(first)?.projected, service.status(second)?.projected]).toEqual([
      false,
      false,
    ]);
  },
);

/** A chunk whose "audio" scripts who says what, for the replay transcriber and separator. */
type Line = { startMs: number; endMs: number; text: string; voice: string };
const encode = (lines: Line[]) => new TextEncoder().encode(JSON.stringify({ segments: lines }));
function spoken(sessionId: string, seq: number, lines: Line[]) {
  transcripts.push({
    text: lines.map((l) => l.text).join(" "),
    segments: lines.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
  });
  return chunk(sessionId, seq, { audio: encode(lines) });
}
/** A read-aloud clip: `seconds` of one voice, in eight-second windows. */
function clip(voice: string, seconds: number, other?: { voice: string; seconds: number }) {
  const lines: Line[] = [];
  let t = 0;
  const add = (v: string, s: number) => {
    for (let left = s * 1000; left > 0; left -= 8_000) {
      const len = Math.min(8_000, left);
      lines.push({ startMs: t, endMs: t + len, text: "", voice: v });
      t += len;
    }
  };
  add(voice, seconds);
  if (other) add(other.voice, other.seconds);
  return encode(lines);
}

describe("RecordingTranscriptionService recognising the owner's voice", () => {
  const conversation: Line[] = [
    { startMs: 0, endMs: 3_000, text: "Shall we look at the budget?", voice: "maya" },
    { startMs: 4_000, endMs: 7_000, text: "Yes, travel first.", voice: "owner" },
  ];

  async function recorded(lines: Line[] = conversation): Promise<string> {
    const id = await start();
    await service.addChunk(spoken(id, 0, lines));
    await service.finish(id, 1, at(60_000));
    await service.idle();
    return id;
  }

  beforeEach(() => {
    separator = new ReplayVoiceSeparator();
    selfVoice = "match";
  });

  test("enrols the owner from a read-aloud clip, keeping one mean vector and no audio", async () => {
    const outcome = await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    expect(outcome).toEqual({
      kind: "enrolled",
      status: {
        setting: "match",
        ready: true,
        minSpeechMs: MIN_ENROLMENT_SPEECH_MS,
        profile: { enrolledAt: now.toISOString(), speechMs: 24_000, current: true },
        profiles: [
          {
            deviceId: null,
            deviceName: null,
            enrolledAt: now.toISOString(),
            speechMs: 24_000,
            current: true,
          },
        ],
      },
    });
    const profile = getRecordingVoiceProfile(db, null)!;
    expect(profile.model).toBe("replay");
    expect(Math.hypot(...profile.vector)).toBeCloseTo(1, 6);
    // Nothing of the clip is stored as a recording.
    expect(service.recent(10)).toEqual([]);
  });

  test("refuses a clip it cannot enrol, and enrols nothing while it cannot", async () => {
    expect(await service.enrollSelfVoice(clip("owner", 12), "audio/webm", null)).toEqual({
      kind: "too-short",
      speechMs: 12_000,
    });
    expect(await service.enrollSelfVoice(new Uint8Array([1, 2]), "audio/webm", null)).toEqual({
      kind: "too-short",
      speechMs: 0,
    });
    expect(
      await service.enrollSelfVoice(
        clip("owner", 16, { voice: "maya", seconds: 16 }),
        "audio/webm",
        null,
      ),
    ).toEqual({ kind: "several-voices" });

    separator = null;
    expect(await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null)).toEqual({
      kind: "unavailable",
    });
    separator = {
      name: "broken",
      model: "broken",
      separate: () => Promise.reject(new Error("ffmpeg could not decode")),
      group: () => Promise.reject(new Error("unused")),
      dispose: async () => {},
    };
    expect(await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null)).toEqual({
      kind: "unreadable",
    });
    const replay = new ReplayVoiceSeparator();
    separator = {
      name: "flaky",
      model: "flaky",
      separate: (audio) => replay.separate(audio),
      group: () => Promise.reject(new Error("worker died")),
      dispose: async () => {},
    };
    expect(await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null)).toEqual({
      kind: "unavailable",
    });
    selfVoice = "off";
    separator = new ReplayVoiceSeparator();
    expect(await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null)).toEqual({
      kind: "off",
    });
    expect(getRecordingVoiceProfile(db, null)).toBeNull();
  });

  test("a stray voice in the clip is left out of the enrolled voice", async () => {
    const outcome = await service.enrollSelfVoice(
      clip("owner", 40, { voice: "maya", seconds: 8 }),
      "audio/webm",
      null,
    );
    expect(outcome).toMatchObject({ kind: "enrolled", status: { profile: { speechMs: 40_000 } } });
    // Enrolled from the owner alone: Maya is never taken for the owner.
    const id = await recorded();
    expect(service.speakers(id)!.map((s) => [s.speaker, s.isSelf])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  test("names the owner in a new recording with no tap, marked as recognised", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    const id = await recorded();

    expect(service.speakers(id)!.map((s) => [s.speaker, s.isSelf, s.selfMatched])).toEqual([
      [1, false, false],
      [2, true, true],
    ]);
    expect(docs.get(id)!.content).toContain("[00:00:04] You: Yes, travel first.");
    expect(docs.get(id)!.metadata.people).toEqual([
      { name: "You", role: "participant", isSelf: true },
    ]);
    expect(service.recent(1)[0]).toMatchObject({ speakers: 2, namedSpeakers: 1 });

    // Confirming it makes it the owner's own mapping.
    expect(await service.setSpeaker(id, 2, { kind: "self" })).toBe("set");
    expect(service.speakers(id)![1]).toMatchObject({ isSelf: true, selfMatched: false });
  });

  test("a recording without the owner's voice names nobody", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    const id = await recorded([
      { startMs: 0, endMs: 3_000, text: "Shall we look at the budget?", voice: "maya" },
      { startMs: 4_000, endMs: 7_000, text: "Yes, travel first.", voice: "guest" },
    ]);
    expect(service.speakers(id)!.every((s) => !s.isSelf)).toBe(true);
  });

  /** A recording the gateway finished, then a chunk from its device after it. */
  async function withLateChunk(undo: boolean): Promise<string> {
    const id = await start();
    await service.addChunk(spoken(id, 0, conversation));
    advance(ABANDONED_AFTER_MS);
    await pass();
    expect(service.speakers(id)![1]).toMatchObject({ speaker: 2, isSelf: true });
    if (undo) expect(await service.setSpeaker(id, 2, { kind: "clear" })).toBe("set");
    await service.addChunk(
      spoken(id, 1, [{ startMs: 0, endMs: 4_000, text: "Agreed, then.", voice: "owner" }]),
    );
    await service.finish(id, 2, at(120_000));
    await service.idle();
    return id;
  }

  test("a late chunk's owner is recognised, unless the owner undid it in that session", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    const kept = await withLateChunk(false);
    // The late voice cannot be compared with deleted vectors, but it is the owner's.
    expect(service.speakers(kept)!.map((s) => [s.speaker, s.isSelf])).toEqual([
      [1, false],
      [2, true],
      [3, true],
    ]);

    const undone = await withLateChunk(true);
    expect(service.speakers(undone)!.map((s) => [s.speaker, s.isSelf])).toEqual([
      [1, false],
      [2, false],
      [3, false],
    ]);
    expect(docs.get(undone)!.content).not.toContain("You:");
  });

  test("in an all-day session the owner is recognised in each conversation, as it closes", async () => {
    gapMs = 90_000;
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    const id = await start(undefined, undefined, "ambient");
    await service.addChunk(spoken(id, 0, conversation));
    for (const seq of [1, 2]) {
      await service.addChunk(chunk(id, seq, { silent: true, audio: null, mimeType: null }));
    }
    await service.addChunk(
      spoken(id, 3, [
        { startMs: 0, endMs: 3_000, text: "Is the projector free?", voice: "jamie" },
        { startMs: 4_000, endMs: 6_000, text: "It is now.", voice: "owner" },
      ]),
    );
    await service.idle();
    // The first conversation is written while the session goes on, the owner named.
    expect(service.status(id)!.state).toBe("recording");
    expect(docs.get(id)!.content).toContain("[00:00:04] You: Yes, travel first.");

    await service.finish(id, 4, at(4 * 60_000));
    await service.idle();
    // The second groups its own voices, numbered on, and finds the owner again.
    expect(
      service.speakers(id)!.map((s) => [s.speaker, s.conversation, s.isSelf, s.selfMatched]),
    ).toEqual([
      [1, 1, false, false],
      [2, 1, true, true],
      [3, 2, false, false],
      [4, 2, true, true],
    ]);
    const second = docs.get(`${id}:2`)!;
    expect(second.content).toContain("[00:00:04] You: It is now.");
    expect(second.metadata.people).toEqual([{ name: "You", role: "participant", isSelf: true }]);
  });

  test("a voice enrolled with another model is not used, and says so", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    const other = new ReplayVoiceSeparator();
    Object.defineProperty(other, "model", { value: "replay-v2" });
    separator = other;
    expect(service.selfVoiceStatus(null).profile).toMatchObject({ current: false });
    const id = await recorded();
    expect(service.speakers(id)!.some((s) => s.isSelf)).toBe(false);
  });

  test("with the setting off nobody is recognised and the enrolled voice is deleted", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    selfVoice = "off";
    const id = await recorded();
    expect(service.speakers(id)!.some((s) => s.isSelf)).toBe(false);
    expect(getRecordingVoiceProfile(db, null)).toBeNull();
    expect(service.selfVoiceStatus(null)).toMatchObject({ setting: "off", profile: null });
  });

  test("the owner can delete the enrolled voice", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    expect(await service.deleteSelfVoice()).toBe(true);
    expect(await service.deleteSelfVoice()).toBe(false);
    const id = await recorded();
    expect(service.speakers(id)!.some((s) => s.isSelf)).toBe(false);
  });

  /**
   * A separator that reads each clip only when the test lets it: `read(n)`
   * lets the n-th clip it was given (from 0) be read, and resolves once
   * `started` clips are waiting.
   */
  function deferredSeparator() {
    const replay = new ReplayVoiceSeparator();
    const waiting: (() => void)[] = [];
    separator = {
      name: replay.name,
      model: replay.model,
      separate: async (audio) => {
        await new Promise<void>((resolve) => waiting.push(resolve));
        return replay.separate(audio);
      },
      group: (vectors, durations) => replay.group(vectors, durations),
      dispose: async () => {},
    };
    return {
      started: (n: number) => vi.waitFor(() => expect(waiting).toHaveLength(n)),
      read: (n: number) => waiting[n]!(),
    };
  }

  test("an enrolment under way when the owner deletes the voice stores nothing", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    const clips = deferredSeparator();
    const again = service.enrollSelfVoice(clip("owner", 32), "audio/webm", null);
    await clips.started(1);

    expect(await service.deleteSelfVoice()).toBe(true);
    expect(getRecordingVoiceProfile(db, null)).toBeNull();
    clips.read(0);
    expect(await again).toEqual({ kind: "superseded" });
    expect(getRecordingVoiceProfile(db, null)).toBeNull();

    // Enrolling again after the deletion works.
    const next = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    await clips.started(2);
    clips.read(1);
    expect(await next).toMatchObject({ kind: "enrolled" });
    expect(getRecordingVoiceProfile(db, null)).toMatchObject({ speechMs: 24_000 });
  });

  test("a deletion asked for while the voice is being stored lands after it", async () => {
    let store!: () => void;
    voiceWrite = { until: new Promise((resolve) => (store = resolve)), reached: false };
    const enrolment = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    // Past its last check, at the writer.
    await vi.waitFor(() => expect(voiceWrite!.reached).toBe(true));
    const deletion = service.deleteSelfVoice();
    store();
    expect(await enrolment).toMatchObject({ kind: "enrolled" });
    expect(await deletion).toBe(true);
    expect(getRecordingVoiceProfile(db, null)).toBeNull();
  });

  test("switching recognition off refuses an enrolment under way, even once on again", async () => {
    const clips = deferredSeparator();
    const whileOff = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    await clips.started(1);
    selfVoice = "off";
    await service.selfVoiceSettingChanged(selfVoice);
    clips.read(0);
    expect(await whileOff).toEqual({ kind: "off" });
    expect(getRecordingVoiceProfile(db, null)).toBeNull();

    selfVoice = "match";
    await service.selfVoiceSettingChanged(selfVoice);
    const offAndOn = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    await clips.started(2);
    selfVoice = "off";
    await service.selfVoiceSettingChanged(selfVoice);
    selfVoice = "match";
    await service.selfVoiceSettingChanged(selfVoice);
    clips.read(1);
    expect(await offAndOn).toEqual({ kind: "superseded" });
    expect(getRecordingVoiceProfile(db, null)).toBeNull();

    // Off with no change heard yet: the write reads the setting itself.
    const unheard = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    await clips.started(3);
    selfVoice = "off";
    clips.read(2);
    expect(await unheard).toEqual({ kind: "off" });
    expect(getRecordingVoiceProfile(db, null)).toBeNull();
  });

  test("of two enrolments under way, the one started later is the voice kept", async () => {
    const clips = deferredSeparator();
    // The later one is read first: the earlier, finishing after it, stores nothing.
    const older = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    await clips.started(1);
    const newer = service.enrollSelfVoice(clip("owner", 32), "audio/webm", null);
    await clips.started(2);
    clips.read(1);
    expect(await newer).toMatchObject({ kind: "enrolled" });
    clips.read(0);
    expect(await older).toEqual({ kind: "superseded" });
    expect(getRecordingVoiceProfile(db, null)).toMatchObject({ speechMs: 32_000 });

    // Read in the order they started, the later one replaces the earlier.
    const first = service.enrollSelfVoice(clip("owner", 40), "audio/webm", null);
    await clips.started(3);
    const last = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    await clips.started(4);
    clips.read(2);
    expect(await first).toMatchObject({ kind: "enrolled" });
    clips.read(3);
    expect(await last).toMatchObject({ kind: "enrolled" });
    expect(getRecordingVoiceProfile(db, null)).toMatchObject({ speechMs: 24_000 });
  });

  /** A recording made on `deviceId`, finished and grouped. */
  async function recordedOn(deviceId: string, lines: Line[] = conversation): Promise<string> {
    const id = randomUUID();
    await service.startSession({
      id,
      deviceId,
      startedAt: START,
      language: "en",
      allowVocabulary: false,
    });
    await service.addChunk(spoken(id, 0, lines));
    await service.finish(id, 1, at(60_000));
    await service.idle();
    return id;
  }

  test("keeps one voice per device, each replaced only by an enrolment on that device", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", "phone-1");
    now = new Date(at(11 * 60_000));
    await service.enrollSelfVoice(clip("owner", 32), "audio/webm", null);
    now = new Date(at(12 * 60_000));
    await service.enrollSelfVoice(clip("owner", 40), "audio/webm", "phone-1");

    expect(getRecordingVoiceProfile(db, "phone-1")).toMatchObject({ speechMs: 40_000 });
    expect(getRecordingVoiceProfile(db, null)).toMatchObject({ speechMs: 32_000 });
    const status = service.selfVoiceStatus("phone-1");
    expect(status.profile).toMatchObject({ speechMs: 40_000 });
    expect(status.profiles.map((p) => [p.deviceId, p.speechMs])).toEqual([
      [null, 32_000],
      ["phone-1", 40_000],
    ]);
    // A device with nothing enrolled sees every voice, and none as its own.
    expect(service.selfVoiceStatus("watch-2")).toMatchObject({ profile: null });
  });

  test("a recording is compared with the voice enrolled on its own device first", async () => {
    // The voice enrolled with no device is somebody else's: the phone's own wins.
    await service.enrollSelfVoice(clip("maya", 24), "audio/webm", null);
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", "phone-1");

    const onPhone = await recordedOn("phone-1");
    expect(service.speakers(onPhone)!.map((s) => [s.speaker, s.isSelf])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  test("a device with no voice of its own is compared with every other enrolled voice, naming at most one speaker as the owner", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", "phone-1");

    const onWatch = await recordedOn("watch-2");
    expect(service.speakers(onWatch)!.map((s) => [s.speaker, s.isSelf, s.selfMatched])).toEqual([
      [1, false, false],
      [2, true, true],
    ]);
    // Several enrolled device profiles for the owner still name at most one speaker.
    await service.enrollSelfVoice(clip("maya", 24), "audio/webm", null);
    const twoProfiles = await recordedOn("watch-2");
    expect(service.speakers(twoProfiles)!.filter((s) => s.isSelf)).toHaveLength(1);
    // Nobody alike among them: nobody is named.
    const strangers = await recordedOn("watch-2", [
      { startMs: 0, endMs: 3_000, text: "Shall we look at the budget?", voice: "jamie" },
      { startMs: 4_000, endMs: 7_000, text: "Yes, travel first.", voice: "guest" },
    ]);
    expect(service.speakers(strangers)!.every((s) => !s.isSelf)).toBe(true);
  });

  test("a device's own voice from another model gives way to the other enrolled voices", async () => {
    const old = new ReplayVoiceSeparator();
    Object.defineProperty(old, "model", { value: "replay-v0" });
    separator = old;
    await service.enrollSelfVoice(clip("maya", 24), "audio/webm", "phone-1");
    separator = new ReplayVoiceSeparator();
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);

    const onPhone = await recordedOn("phone-1");
    expect(service.speakers(onPhone)!.map((s) => [s.speaker, s.isSelf])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  test("deleting one device's voice keeps the others, and refuses only that device's enrolments", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", "phone-1");
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    const clips = deferredSeparator();
    const onPhone = service.enrollSelfVoice(clip("owner", 32), "audio/webm", "phone-1");
    const onPortal = service.enrollSelfVoice(clip("owner", 40), "audio/webm", null);
    await clips.started(2);

    expect(await service.deleteSelfVoice({ deviceId: "phone-1" })).toBe(true);
    expect(await service.deleteSelfVoice({ deviceId: "phone-1" })).toBe(false);
    clips.read(0);
    clips.read(1);
    expect(await onPhone).toEqual({ kind: "superseded" });
    expect(await onPortal).toMatchObject({ kind: "enrolled" });
    expect(getRecordingVoiceProfile(db, "phone-1")).toBeNull();
    expect(getRecordingVoiceProfile(db, null)).toMatchObject({ speechMs: 40_000 });
  });

  test("enrolments under way on two devices are both kept, whichever is read first", async () => {
    const clips = deferredSeparator();
    const onPhone = service.enrollSelfVoice(clip("owner", 24), "audio/webm", "phone-1");
    await clips.started(1);
    const onPortal = service.enrollSelfVoice(clip("owner", 32), "audio/webm", null);
    await clips.started(2);
    clips.read(1);
    expect(await onPortal).toMatchObject({ kind: "enrolled" });
    clips.read(0);
    expect(await onPhone).toMatchObject({ kind: "enrolled" });
    expect(getRecordingVoiceProfile(db, "phone-1")).toMatchObject({ speechMs: 24_000 });
    expect(getRecordingVoiceProfile(db, null)).toMatchObject({ speechMs: 32_000 });
  });

  test("switching recognition off deletes the voice of every device", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", "phone-1");
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    selfVoice = "off";
    await service.selfVoiceSettingChanged(selfVoice);
    expect(service.selfVoiceStatus("phone-1")).toMatchObject({ profile: null, profiles: [] });
  });

  test("restore review pauses enrolment and automatic off cleanup without revoking explicit deletion", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    const profile = getRecordingVoiceProfile(db, null);
    const separate = vi.spyOn(separator!, "separate");
    review = true;
    expect(await service.enrollSelfVoice(clip("owner", 32), "audio/webm", null)).toEqual({
      kind: "unavailable",
    });
    expect(separate).not.toHaveBeenCalled();
    selfVoice = "off";
    await pass();
    expect(getRecordingVoiceProfile(db, null)).toEqual(profile);
    expect(await service.deleteSelfVoice()).toBe(true);
    expect(getRecordingVoiceProfile(db, null)).toBeNull();
  });

  test("an automatic off sweep queued behind an admitted enrolment rechecks pending restore review", async () => {
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    let releaseWrite!: () => void;
    voiceWrite = {
      until: new Promise<void>((resolve) => (releaseWrite = resolve)),
      reached: false,
    };
    const admitted = service.enrollSelfVoice(clip("owner", 32), "audio/webm", null);
    let sweeping: Promise<void> | undefined;
    try {
      await vi.waitFor(() => expect(voiceWrite!.reached).toBe(true));
      selfVoice = "off";
      // kick enters the pass synchronously, queuing its sweep behind the held writer.
      sweeping = pass();
      review = true;
      releaseWrite();
      expect(await admitted).toMatchObject({ kind: "enrolled" });
      await sweeping;
      expect(getRecordingVoiceProfile(db, null)).toMatchObject({ speechMs: 32_000 });
    } finally {
      releaseWrite();
      await admitted;
      await sweeping;
    }
  });

  test("review raised while a clip is read prevents grouping and profile publication", async () => {
    const clips = deferredSeparator();
    const group = vi.spyOn(separator!, "group");
    const enrolment = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    try {
      await clips.started(1);
      review = true;
      clips.read(0);
      expect(await enrolment).toEqual({ kind: "unavailable" });
      expect(group).not.toHaveBeenCalled();
      expect(getRecordingVoiceProfile(db, null)).toBeNull();
    } finally {
      clips.read(0);
      await enrolment;
    }
  });

  test("a queued enrolment rechecks restore review but preserves a profile write already admitted", async () => {
    let releaseWrite!: () => void;
    voiceWrite = {
      until: new Promise<void>((resolve) => (releaseWrite = resolve)),
      reached: false,
    };
    const group = vi.spyOn(separator!, "group");
    const admitted = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    let queued: ReturnType<typeof service.enrollSelfVoice> | undefined;
    try {
      await vi.waitFor(() => expect(voiceWrite!.reached).toBe(true));
      queued = service.enrollSelfVoice(clip("owner", 32), "audio/webm", null);
      await vi.waitFor(() => expect(group).toHaveBeenCalledTimes(2));
      review = true;
      releaseWrite();
      expect(await admitted).toMatchObject({ kind: "enrolled" });
      expect(await queued).toEqual({ kind: "unavailable" });
      expect(getRecordingVoiceProfile(db, null)).toMatchObject({ speechMs: 24_000 });
    } finally {
      releaseWrite();
      await admitted;
      await queued;
    }
  });

  test("an old clip cannot publish after the restore-review voice generation changes back", async () => {
    voiceSource = createVoiceSeparatorSource({
      modelsDir: join(tmpdir(), "invented-unused-voice-models"),
      policy: () => ({ mode: "replay", reviewRequired: review !== false }),
    });
    expect(await voiceSource.settled()).toBe("ready");
    const original = voiceSource.current()!;
    const replay = new ReplayVoiceSeparator();
    let releaseClip!: () => void;
    const heldClip = new Promise<void>((resolve) => (releaseClip = resolve));
    const read = vi.spyOn(original, "separate").mockImplementation(async (audio) => {
      await heldClip;
      return replay.separate(audio);
    });
    const group = vi.spyOn(original, "group");
    const enrolment = service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
      review = true;
      voiceSource.refresh();
      review = false;
      voiceSource.refresh();
      expect(await voiceSource.settled()).toBe("ready");
      releaseClip();
      expect(await enrolment).toEqual({ kind: "unavailable" });
      expect(group).not.toHaveBeenCalled();
      expect(getRecordingVoiceProfile(db, null)).toBeNull();
    } finally {
      releaseClip();
      await enrolment;
      await replay.dispose();
    }
  });
});

describe("RecordingTranscriptionService recognising other people's voices", () => {
  const family: Line[] = [
    { startMs: 0, endMs: 3_000, text: "Dinner is at eight.", voice: "sister" },
    { startMs: 4_000, endMs: 7_000, text: "I will bring dessert.", voice: "owner" },
    { startMs: 8_000, endMs: 11_000, text: "And I will bring the kids.", voice: "cousin" },
    { startMs: 12_000, endMs: 15_000, text: "Who is driving?", voice: "guest" },
  ];

  async function recorded(lines: Line[] = family): Promise<string> {
    const id = await start();
    await service.addChunk(spoken(id, 0, lines));
    await service.finish(id, 1, at(60_000));
    await service.idle();
    return id;
  }

  function person(name: string): string {
    return findOrCreatePerson(
      db,
      { role: "sender", name, emails: [`${name.toLowerCase()}@example.com`] },
      "gmail:test",
      "2026-01-01",
    )!;
  }

  async function enrol(voice: string, who: { personId: string } | { name: string }) {
    const outcome = await service.enrollKnownVoice(clip(voice, 24), "audio/webm", who);
    if (outcome.kind !== "enrolled") throw new Error(`not enrolled: ${outcome.kind}`);
    return outcome.voice;
  }

  beforeEach(() => {
    separator = new ReplayVoiceSeparator();
    knownVoices = "match";
  });

  test("a pending restore review refuses a known-voice enrolment and stores nothing", async () => {
    review = true;
    const outcome = await service.enrollKnownVoice(clip("sister", 24), "audio/webm", {
      name: "Maya",
    });
    expect(outcome.kind).toBe("unavailable");
    expect(listRecordingKnownVoices(db)).toEqual([]);
  });

  test("the switched-off sweep waits for a pending restore review", async () => {
    await enrol("sister", { name: "Maya" });
    knownVoices = "off";
    review = true;
    await pass();
    expect(listRecordingKnownVoices(db)).toHaveLength(1);
    review = false;
    await pass();
    expect(listRecordingKnownVoices(db)).toEqual([]);
  });

  test("enrols a person's voice from a clip they read, keeping one mean vector and no audio", async () => {
    const maya = person("Maya");
    const outcome = await service.enrollKnownVoice(clip("sister", 24), "audio/webm", {
      personId: maya,
    });
    expect(outcome).toEqual({
      kind: "enrolled",
      voice: {
        id: expect.any(String),
        personId: maya,
        name: "Maya",
        enrolledAt: now.toISOString(),
        speechMs: 24_000,
        current: true,
      },
    });
    const [stored] = listRecordingKnownVoices(db);
    expect(stored).toMatchObject({ personId: maya, name: null, model: "replay" });
    expect(Math.hypot(...stored!.vector)).toBeCloseTo(1, 6);
    expect(service.recent(10)).toEqual([]);
    expect(service.knownVoicesStatus()).toEqual({
      setting: "match",
      ready: true,
      minSpeechMs: MIN_ENROLMENT_SPEECH_MS,
      voices: [expect.objectContaining({ personId: maya, name: "Maya" })],
    });
  });

  test("refuses what it cannot enrol, and enrols nothing while off", async () => {
    expect(
      await service.enrollKnownVoice(clip("sister", 12), "audio/webm", { name: "grandma" }),
    ).toEqual({ kind: "too-short", speechMs: 12_000 });
    expect(
      await service.enrollKnownVoice(
        clip("sister", 16, { voice: "cousin", seconds: 16 }),
        "audio/webm",
        { name: "grandma" },
      ),
    ).toEqual({ kind: "several-voices" });
    expect(
      await service.enrollKnownVoice(clip("sister", 24), "audio/webm", { personId: "nobody" }),
    ).toEqual({ kind: "no-such-person" });
    expect(
      await service.enrollKnownVoice(
        clip("sister", 24),
        "audio/webm",
        { name: "grandma" },
        randomUUID(),
      ),
    ).toEqual({ kind: "missing" });
    separator = null;
    expect(
      await service.enrollKnownVoice(clip("sister", 24), "audio/webm", { name: "grandma" }),
    ).toEqual({ kind: "unavailable" });
    separator = new ReplayVoiceSeparator();
    knownVoices = "off";
    expect(
      await service.enrollKnownVoice(clip("sister", 24), "audio/webm", { name: "grandma" }),
    ).toEqual({ kind: "off" });
    expect(listRecordingKnownVoices(db)).toEqual([]);
  });

  test("names the owner and each enrolled person in a new recording, with no tap", async () => {
    selfVoice = "match";
    await service.enrollSelfVoice(clip("owner", 24), "audio/webm", null);
    const maya = person("Maya");
    await enrol("sister", { personId: maya });
    await enrol("cousin", { name: "grandma" });
    const id = await recorded();

    expect(
      service
        .speakers(id)!
        .map((s) => [s.speaker, s.isSelf, s.personId, s.name, s.selfMatched, s.voiceMatched]),
    ).toEqual([
      [1, false, maya, "Maya", false, true],
      [2, true, null, null, true, false],
      [3, false, null, "grandma", false, true],
      [4, false, null, null, false, false],
    ]);
    const doc = docs.get(id)!;
    expect(doc.content).toContain("Maya: Dinner is at eight.");
    expect(doc.content).toContain("You: I will bring dessert.");
    expect(doc.content).toContain("grandma: And I will bring the kids.");
    expect(doc.content).toContain("Speaker 4: Who is driving?");
    expect(doc.metadata.people).toEqual(
      expect.arrayContaining([{ role: "participant", personId: maya, name: "Maya" }]),
    );
  });

  test("a voice the owner names otherwise names nobody else in that recording", async () => {
    await enrol("sister", { name: "aunt" });
    const id = await start();
    await service.addChunk(spoken(id, 0, family));
    advance(ABANDONED_AFTER_MS);
    await pass();
    expect(service.speakers(id)![0]).toMatchObject({ name: "aunt", voiceMatched: true });
    expect(await service.setSpeaker(id, 1, { kind: "name", name: "neighbour" })).toBe("set");
    expect(service.speakers(id)![0]).toMatchObject({ name: "neighbour", voiceMatched: false });

    // A late chunk of the same voice is a new speaker, left unnamed.
    await service.addChunk(
      spoken(id, 1, [{ startMs: 0, endMs: 4_000, text: "See you then.", voice: "sister" }]),
    );
    await service.finish(id, 2, at(120_000));
    await service.idle();
    const late = service.speakers(id)!.at(-1)!;
    expect(late).toMatchObject({ name: null, voiceMatched: false });

    // A new recording still recognises the voice.
    const next = await recorded();
    expect(service.speakers(next)![0]).toMatchObject({ name: "aunt", voiceMatched: true });
  });

  test("enrolling again replaces the voice; deleting it, or switching off, stops recognising it", async () => {
    const first = await enrol("guest", { name: "grandma" });
    const again = await service.enrollKnownVoice(
      clip("cousin", 30),
      "audio/webm",
      { name: "grandma" },
      first.id,
    );
    expect(again).toMatchObject({ kind: "enrolled", voice: { id: first.id, speechMs: 30_000 } });
    expect(listRecordingKnownVoices(db)).toHaveLength(1);
    expect(service.speakers(await recorded())![2]).toMatchObject({ name: "grandma" });

    expect(await service.deleteKnownVoice(first.id)).toBe(true);
    expect(await service.deleteKnownVoice(first.id)).toBe(false);
    expect(service.speakers(await recorded())![2]).toMatchObject({ name: null });

    await enrol("cousin", { name: "grandma" });
    knownVoices = "off";
    await pass();
    expect(listRecordingKnownVoices(db)).toEqual([]);
  });

  test("a voice linked to a person no longer in Omnesis names nobody", async () => {
    const maya = person("Maya");
    await enrol("sister", { personId: maya });
    db.prepare("DELETE FROM people WHERE id = ?").run(maya);
    expect(service.knownVoicesStatus().voices[0]).toMatchObject({ personId: maya, name: null });
    expect(service.speakers(await recorded())![0]).toMatchObject({
      personId: null,
      voiceMatched: false,
    });
  });

  test("a clip read while its voice is deleted or switched off is not stored", async () => {
    const voice = await enrol("sister", { name: "aunt" });
    let open!: () => void;
    voiceWrite = { until: new Promise((resolve) => (open = resolve)), reached: false };
    const pending = service.enrollKnownVoice(
      clip("cousin", 24),
      "audio/webm",
      { name: "aunt" },
      voice.id,
    );
    const deleted = service.deleteKnownVoice(voice.id);
    open();
    expect(await pending).toEqual({ kind: "superseded" });
    expect(await deleted).toBe(true);

    voiceWrite = { until: new Promise((resolve) => (open = resolve)), reached: false };
    const fresh = service.enrollKnownVoice(clip("cousin", 24), "audio/webm", { name: "uncle" });
    await service.knownVoicesSettingChanged("off");
    await service.knownVoicesSettingChanged("match");
    open();
    expect(await fresh).toEqual({ kind: "superseded" });
    expect(listRecordingKnownVoices(db)).toEqual([]);
  });
});
