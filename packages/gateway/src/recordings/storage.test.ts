// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import Sqlite from "better-sqlite3";
import { createDatabase } from "../db.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import {
  addRecordingParticipant,
  assignRecordingVoices,
  closeRecordingConversations,
  createRecordingTables,
  deleteRecordingKnownVoices,
  deleteRecordingVoiceProfile,
  getRecordingKnownVoice,
  getRecordingVoiceProfile,
  listRecordingKnownVoices,
  listRecordingVoiceProfiles,
  rejectedRecordingVoices,
  setRecordingKnownVoice,
  listOpenAmbientRecordingSessions,
  listRecordingConversations,
  listRecordingSpeakers,
  listUnprojectedOpenRecordingSessions,
  markRecordingConversationProjected,
  setRecordingConversationTitle,
  setRecordingSpeaker,
  setRecordingVoiceProfile,
  deleteRecordingSession,
  finishRecordingSession,
  getRecordingSession,
  insertRecordingChunk,
  insertRecordingMark,
  insertRecordingSession,
  listRecordingChunks,
  listRecordingMarks,
  listRecordingParticipants,
  purgeRecordingAudio,
  removeRecordingParticipant,
  readRecordingChunkAudio,
  settleRecordingChunk,
} from "./storage.js";
import type Database from "better-sqlite3";

let dbPath: string;
let db: Database.Database;
const NOW = "2026-03-02T09:00:00.000Z";
const LATER = "2026-03-02T09:05:00.000Z";
const dropAudio = { settledAt: LATER, keepAudio: false };

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  }
});

function session(id: string, origin: "explicit" | "ambient" = "explicit"): boolean {
  return insertRecordingSession(db, {
    id,
    deviceId: null,
    title: null,
    origin,
    startedAt: NOW,
    startedTimeZoneId: null,
    startedUtcOffsetSeconds: null,
    language: null,
    allowVocabulary: false,
    createdAt: NOW,
  });
}

function chunk(sessionId: string, seq: number, audio: Uint8Array | null) {
  return insertRecordingChunk(db, {
    sessionId,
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

describe("recording storage", () => {
  test("sessions and chunks are idempotent, and a chunk needs its session", () => {
    expect(session("s1")).toBe(true);
    expect(session("s1")).toBe(false);
    expect(chunk("s1", 0, new Uint8Array([1, 2]))).toBe("stored");
    expect(chunk("s1", 0, new Uint8Array([1, 2]))).toBe("duplicate");
    expect(chunk("nope", 0, new Uint8Array([1]))).toBe("missing");
    expect(getRecordingSession(db, "s1")?.revision).toBe(1);
  });

  test("a silent chunk is settled on arrival; settling drops a chunk's audio", () => {
    session("s1");
    chunk("s1", 0, null);
    chunk("s1", 1, new Uint8Array([7]));
    expect(listRecordingChunks(db, "s1").map((c) => c.status)).toEqual(["silent", "pending"]);
    expect(readRecordingChunkAudio(db, "s1", 1)).toEqual(new Uint8Array([7]));
    expect(listRecordingChunks(db, "s1")[0]).toMatchObject({ settledAt: NOW, hasAudio: false });
    expect(listRecordingChunks(db, "s1")[1]).toMatchObject({ settledAt: null, hasAudio: true });
    expect(
      settleRecordingChunk(db, "s1", 1, { status: "transcribed", text: "hi" }, dropAudio),
    ).toBe(true);
    expect(settleRecordingChunk(db, "s1", 1, { status: "failed" }, dropAudio)).toBe(false);
    expect(readRecordingChunkAudio(db, "s1", 1)).toBeNull();
    expect(listRecordingChunks(db, "s1")[1]).toMatchObject({
      status: "transcribed",
      text: "hi",
      segments: null,
      settledAt: LATER,
      hasAudio: false,
    });
  });

  test("kept audio outlives settling until the retention sweep passes its date", () => {
    session("s1");
    chunk("s1", 0, new Uint8Array([7]));
    chunk("s1", 1, new Uint8Array([8]));
    settleRecordingChunk(db, "s1", 0, { status: "failed" }, { settledAt: LATER, keepAudio: true });
    expect(listRecordingChunks(db, "s1")[0]).toMatchObject({
      status: "failed",
      settledAt: LATER,
      hasAudio: true,
    });
    // Before the chunk settled: nothing to drop. A pending chunk is never touched.
    expect(purgeRecordingAudio(db, NOW)).toBe(0);
    expect(purgeRecordingAudio(db, LATER)).toBe(1);
    expect(readRecordingChunkAudio(db, "s1", 0)).toBeNull();
    expect(readRecordingChunkAudio(db, "s1", 1)).toEqual(new Uint8Array([8]));
  });

  test("the retention sweep reads only the chunks whose audio is kept", () => {
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN UPDATE recording_chunks SET audio = NULL
          WHERE audio IS NOT NULL AND status != 'pending' AND settled_at <= ?`,
      )
      .all(LATER) as { detail: string }[];
    expect(plan.map((row) => row.detail).join(" ")).toContain("idx_recording_chunks_kept_audio");
  });

  test("a transcript's timed segments are kept with it", () => {
    session("s1");
    chunk("s1", 0, new Uint8Array([7]));
    const segments = [{ startMs: 250, endMs: 1_000, text: "hi" }];
    settleRecordingChunk(db, "s1", 0, { status: "transcribed", text: "hi", segments }, dropAudio);
    expect(listRecordingChunks(db, "s1")[0]!.segments).toEqual(segments);
  });

  test("a chunk table from before timed segments and voices gains their columns at startup", () => {
    session("s1");
    // The table as it first shipped, holding a chunk a phone already sent.
    db.exec(`
      DROP TABLE recording_chunks;
      CREATE TABLE recording_chunks (
        session_id TEXT NOT NULL REFERENCES recording_sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        silent INTEGER NOT NULL DEFAULT 0,
        interrupted INTEGER NOT NULL DEFAULT 0,
        audio BLOB,
        mime_type TEXT,
        status TEXT NOT NULL,
        text TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT NOT NULL,
        received_at TEXT NOT NULL,
        PRIMARY KEY (session_id, seq)
      );
      INSERT INTO recording_chunks
        (session_id, seq, started_at, duration_ms, audio, mime_type, status, next_attempt_at, received_at)
        VALUES ('s1', 0, '${NOW}', 60000, x'07', 'audio/aac', 'pending', '${NOW}', '${NOW}');
    `);
    db.close();
    db = createDatabase(dbPath);

    expect(listRecordingChunks(db, "s1").map((c) => [c.seq, c.segments, c.voices])).toEqual([
      [0, null, null],
    ]);
    const segments = [{ startMs: 0, endMs: 500, text: "hi" }];
    settleRecordingChunk(db, "s1", 0, { status: "transcribed", text: "hi", segments }, dropAudio);
    expect(listRecordingChunks(db, "s1")[0]!.segments).toEqual(segments);
  });

  test("the device's count is checked against stored chunks inside the write", () => {
    session("s1");
    chunk("s1", 0, new Uint8Array([1]));
    chunk("s1", 1, new Uint8Array([1]));
    expect(finishRecordingSession(db, "s1", 1, NOW, NOW)).toBe("conflict");
    expect(finishRecordingSession(db, "s1", 2, NOW, NOW)).toBe("finished");
    expect(chunk("s1", 2, new Uint8Array([1]))).toBe("beyond");
  });

  test("the projection sweep reads only the sessions whose document is behind", () => {
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT s.* FROM recording_sessions s
          WHERE s.finished_at IS NOT NULL
            AND (s.projected_revision IS NULL OR s.projected_revision < s.revision)
          ORDER BY s.finished_at`,
      )
      .all() as { detail: string }[];
    expect(plan.map((row) => row.detail).join(" ")).toContain("idx_recording_sessions_unprojected");
  });

  test("deleting a session deletes its chunks and marks", () => {
    session("s1");
    chunk("s1", 0, new Uint8Array([1]));
    insertRecordingMark(db, { sessionId: "s1", noteId: "n1", markedAt: NOW });
    expect(deleteRecordingSession(db, "s1")).toBe(true);
    expect(listRecordingChunks(db, "s1")).toEqual([]);
    expect(listRecordingMarks(db, "s1")).toEqual([]);
    expect(deleteRecordingSession(db, "s1")).toBe(false);
  });

  test("a session keeps how it began", () => {
    session("s1");
    session("s2", "ambient");
    expect(getRecordingSession(db, "s1")?.origin).toBe("explicit");
    expect(getRecordingSession(db, "s2")?.origin).toBe("ambient");
  });

  test("a mark is idempotent, may come before its session, and changes the session", () => {
    const mark = { sessionId: "s1", noteId: "n1", markedAt: "2026-03-02T09:05:00.000Z" };
    // The note can reach the gateway before the phone opens the session.
    expect(insertRecordingMark(db, mark)).toBe(true);
    session("s1");
    const before = getRecordingSession(db, "s1")!.revision;
    expect(insertRecordingMark(db, mark)).toBe(false);
    expect(insertRecordingMark(db, { ...mark, noteId: "n0", markedAt: NOW })).toBe(true);
    expect(getRecordingSession(db, "s1")!.revision).toBe(before + 1);
    expect(listRecordingMarks(db, "s1").map((m) => m.noteId)).toEqual(["n0", "n1"]);
  });

  test("a participant is kept once, changes the session only when added or removed, and goes with it", () => {
    expect(addRecordingParticipant(db, "s1", { name: "Maya" }, NOW)).toBe(false);
    session("s1");
    const revision = () => getRecordingSession(db, "s1")!.revision;
    const before = revision();
    expect(addRecordingParticipant(db, "s1", { personId: "p-1" }, NOW)).toBe(true);
    expect(addRecordingParticipant(db, "s1", { name: " Maya Reeves " }, LATER)).toBe(true);
    expect(revision()).toBe(before + 2);
    // The same person, or the same name in another case, is not added again.
    expect(addRecordingParticipant(db, "s1", { personId: "p-1" }, LATER)).toBe(true);
    expect(addRecordingParticipant(db, "s1", { name: "maya reeves" }, LATER)).toBe(true);
    expect(revision()).toBe(before + 2);
    expect(listRecordingParticipants(db, "s1")).toEqual([
      { key: "person:p-1", personId: "p-1", name: null, addedAt: NOW },
      { key: "name:maya reeves", personId: null, name: "Maya Reeves", addedAt: LATER },
    ]);

    expect(removeRecordingParticipant(db, "s1", "person:p-1")).toBe(true);
    expect(removeRecordingParticipant(db, "s1", "person:p-1")).toBe(false);
    expect(revision()).toBe(before + 3);

    expect(deleteRecordingSession(db, "s1")).toBe(true);
    expect(listRecordingParticipants(db, "s1")).toEqual([]);
  });
});

describe("the owner's voice in recording storage", () => {
  const windows = (speakers: number[]) =>
    speakers.map((speaker, i) => ({ startMs: i * 1_000, endMs: i * 1_000 + 900, speaker }));

  test("keeps one profile per device, replaced by the next there and deleted on request", () => {
    expect(getRecordingVoiceProfile(db, "phone-1")).toBeNull();
    const voice = (
      deviceId: string | null,
      model: string,
      speechMs: number,
      enrolledAt: string,
    ) => ({
      deviceId,
      model,
      vector: Float32Array.from([0.6, 0.8]),
      speechMs,
      enrolledAt,
    });
    setRecordingVoiceProfile(db, voice("phone-1", "m1", 25_000, NOW));
    setRecordingVoiceProfile(db, voice(null, "m1", 22_000, NOW));
    setRecordingVoiceProfile(db, voice("phone-1", "m2", 30_000, LATER));
    expect(getRecordingVoiceProfile(db, "phone-1")).toEqual(voice("phone-1", "m2", 30_000, LATER));
    expect(getRecordingVoiceProfile(db, null)).toEqual(voice(null, "m1", 22_000, NOW));
    expect(listRecordingVoiceProfiles(db).map((p) => p.deviceId)).toEqual([null, "phone-1"]);

    expect(deleteRecordingVoiceProfile(db, { deviceId: "phone-1" })).toBe(true);
    expect(deleteRecordingVoiceProfile(db, { deviceId: "phone-1" })).toBe(false);
    expect(getRecordingVoiceProfile(db, null)).not.toBeNull();
    setRecordingVoiceProfile(db, voice("phone-1", "m2", 30_000, LATER));
    expect(deleteRecordingVoiceProfile(db, "all")).toBe(true);
    expect(deleteRecordingVoiceProfile(db, "all")).toBe(false);
    expect(listRecordingVoiceProfiles(db)).toEqual([]);
  });

  test("the single voice an older gateway kept becomes the one with no device", () => {
    const old = new Sqlite(":memory:");
    createRecordingTables(old);
    old.exec(`
      DROP TABLE recording_voice_profiles;
      CREATE TABLE recording_voice_profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        model TEXT NOT NULL,
        vector BLOB NOT NULL,
        speech_ms INTEGER NOT NULL,
        enrolled_at TEXT NOT NULL
      );
    `);
    old
      .prepare(`INSERT INTO recording_voice_profile VALUES (1, 'm1', ?, 25000, '${NOW}')`)
      .run(Buffer.from(Float32Array.from([0.6, 0.8]).buffer));
    try {
      createRecordingTables(old);
      createRecordingTables(old);
      expect(listRecordingVoiceProfiles(old)).toEqual([
        {
          deviceId: null,
          model: "m1",
          vector: Float32Array.from([0.6, 0.8]),
          speechMs: 25_000,
          enrolledAt: NOW,
        },
      ]);
      expect(
        old.prepare("SELECT name FROM sqlite_master WHERE name = 'recording_voice_profile'").get(),
      ).toBeUndefined();
    } finally {
      old.close();
    }
  });

  test("a recognised speaker is the owner until the owner says otherwise, then never again", () => {
    const id = randomUUID();
    session(id);
    assignRecordingVoices(
      db,
      id,
      [{ seq: 0, windows: windows([1, 2]) }],
      [{ speaker: 2, self: true }],
    );
    expect(listRecordingSpeakers(db, id).map((s) => [s.speaker, s.isSelf, s.selfMatch])).toEqual([
      [1, false, null],
      [2, true, "matched"],
    ]);

    // Confirming it as the owner makes it the owner's own mapping.
    expect(setRecordingSpeaker(db, id, 2, { kind: "self" })).toBe(true);
    expect(listRecordingSpeakers(db, id)[1]).toMatchObject({ isSelf: true, selfMatch: null });

    // A later grouping recognises a new speaker; the owner clears it.
    assignRecordingVoices(
      db,
      id,
      [{ seq: 1, windows: windows([3]) }],
      [{ speaker: 3, self: true }],
    );
    expect(listRecordingSpeakers(db, id)[2]).toMatchObject({ isSelf: true, selfMatch: "matched" });
    expect(setRecordingSpeaker(db, id, 3, { kind: "clear" })).toBe(true);
    expect(listRecordingSpeakers(db, id)[2]).toMatchObject({
      isSelf: false,
      selfMatch: "rejected",
    });

    // Nothing in this session is recognised again, nor is an existing speaker remapped.
    assignRecordingVoices(
      db,
      id,
      [{ seq: 2, windows: windows([1, 4]) }],
      [
        { speaker: 1, self: true },
        { speaker: 4, self: true },
      ],
    );
    expect(listRecordingSpeakers(db, id).map((s) => [s.speaker, s.isSelf, s.selfMatch])).toEqual([
      [1, false, null],
      [2, true, null],
      [3, false, "rejected"],
      [4, false, null],
    ]);
  });

  test("an existing speaker table gains the recognition columns on upgrade", () => {
    // The tables as a gateway from before the columns left them.
    const old = new Sqlite(":memory:");
    createRecordingTables(old);
    old.exec(`
      ALTER TABLE recording_speakers DROP COLUMN self_match;
      ALTER TABLE recording_speakers DROP COLUMN voice_id;
      ALTER TABLE recording_speakers DROP COLUMN voice_match;
      DROP TABLE recording_voice_profiles;
      DROP TABLE recording_known_voices;
      INSERT INTO recording_sessions (id, started_at, last_activity_at, created_at)
        VALUES ('s', '${NOW}', '${NOW}', '${NOW}');
      INSERT INTO recording_speakers (session_id, speaker, is_self) VALUES ('s', 1, 1);
    `);
    try {
      createRecordingTables(old);
      createRecordingTables(old);
      expect(listRecordingSpeakers(old, "s")).toEqual([
        {
          sessionId: "s",
          speaker: 1,
          personId: null,
          isSelf: true,
          name: null,
          selfMatch: null,
          voiceId: null,
          voiceMatch: null,
        },
      ]);
      expect(listRecordingVoiceProfiles(old)).toEqual([]);
      expect(listRecordingKnownVoices(old)).toEqual([]);
    } finally {
      old.close();
    }
  });
});

describe("other people's voices in recording storage", () => {
  const windows = (speakers: number[]) =>
    speakers.map((speaker, i) => ({ startMs: i * 1_000, endMs: i * 1_000 + 900, speaker }));
  const voice = (id: string, who: { personId: string } | { name: string }) => ({
    id,
    personId: "personId" in who ? who.personId : null,
    name: "name" in who ? who.name : null,
    model: "m1",
    vector: Float32Array.from([0.6, 0.8]),
    speechMs: 25_000,
    enrolledAt: NOW,
  });

  test("keeps each voice under its id, replaced on enrolling again and deleted on request", () => {
    const a = randomUUID();
    const b = randomUUID();
    setRecordingKnownVoice(db, voice(a, { personId: "person-maya" }));
    setRecordingKnownVoice(db, { ...voice(b, { name: "grandma" }), enrolledAt: LATER });
    setRecordingKnownVoice(db, { ...voice(a, { name: "maya" }), speechMs: 31_000 });
    expect(listRecordingKnownVoices(db).map((v) => [v.id, v.personId, v.name, v.speechMs])).toEqual(
      [
        [a, null, "maya", 31_000],
        [b, null, "grandma", 25_000],
      ],
    );
    expect(getRecordingKnownVoice(db, b)?.vector).toEqual(Float32Array.from([0.6, 0.8]));
    expect(deleteRecordingKnownVoices(db, a)).toBe(1);
    expect(deleteRecordingKnownVoices(db, a)).toBe(0);
    expect(getRecordingKnownVoice(db, a)).toBeNull();
    expect(deleteRecordingKnownVoices(db)).toBe(1);
    expect(listRecordingKnownVoices(db)).toEqual([]);
  });

  test("a voice names exactly one of a person and a name", () => {
    expect(() =>
      setRecordingKnownVoice(db, { ...voice(randomUUID(), { name: "x" }), personId: "p" }),
    ).toThrow();
    expect(() =>
      setRecordingKnownVoice(db, { ...voice(randomUUID(), { name: "x" }), name: null }),
    ).toThrow();
  });

  test("a recognised speaker takes the voice's person or name until the owner says otherwise", () => {
    const person = randomUUID();
    const named = randomUUID();
    setRecordingKnownVoice(db, voice(person, { personId: "person-maya" }));
    setRecordingKnownVoice(db, voice(named, { name: "grandma" }));
    const id = randomUUID();
    session(id);
    assignRecordingVoices(
      db,
      id,
      [{ seq: 0, windows: windows([1, 2, 3]) }],
      [
        { speaker: 1, self: true },
        { speaker: 2, voiceId: person },
        { speaker: 3, voiceId: named },
      ],
    );
    const row = (s: {
      speaker: number;
      isSelf: boolean;
      personId: string | null;
      name: string | null;
      voiceId: string | null;
      voiceMatch: string | null;
    }) => [s.speaker, s.isSelf, s.personId, s.name, s.voiceId, s.voiceMatch];
    expect(listRecordingSpeakers(db, id).map(row)).toEqual([
      [1, true, null, null, null, null],
      [2, false, "person-maya", null, person, "matched"],
      [3, false, null, "grandma", named, "matched"],
    ]);

    // Naming the speaker as the same person confirms it; as anyone else rejects it.
    expect(setRecordingSpeaker(db, id, 2, { kind: "person", personId: "person-maya" })).toBe(true);
    expect(setRecordingSpeaker(db, id, 3, { kind: "name", name: "aunt" })).toBe(true);
    expect(listRecordingSpeakers(db, id).map(row).slice(1)).toEqual([
      [2, false, "person-maya", null, person, null],
      [3, false, null, "aunt", named, "rejected"],
    ]);
    expect(rejectedRecordingVoices(db, id)).toEqual(new Set([named]));

    // The rejected voice names nobody new in this session; the others still do.
    assignRecordingVoices(
      db,
      id,
      [{ seq: 1, windows: windows([4, 5]) }],
      [
        { speaker: 4, voiceId: named },
        { speaker: 5, voiceId: person },
      ],
    );
    expect(listRecordingSpeakers(db, id).map(row).slice(3)).toEqual([
      [4, false, null, null, null, null],
      [5, false, "person-maya", null, person, "matched"],
    ]);
  });

  test("an existing speaker is never remapped, and a deleted voice names nobody", () => {
    const gone = randomUUID();
    const kept = randomUUID();
    setRecordingKnownVoice(db, voice(kept, { name: "grandma" }));
    const id = randomUUID();
    session(id);
    assignRecordingVoices(db, id, [{ seq: 0, windows: windows([1]) }]);
    assignRecordingVoices(
      db,
      id,
      [{ seq: 1, windows: windows([1, 2]) }],
      [
        { speaker: 1, voiceId: kept },
        { speaker: 2, voiceId: gone },
      ],
    );
    expect(listRecordingSpeakers(db, id).map((s) => [s.speaker, s.name, s.voiceMatch])).toEqual([
      [1, null, null],
      [2, null, null],
    ]);
  });
});

describe("conversations of a split session", () => {
  const span = (n: number, firstSeq: number, lastSeq: number) => ({
    n,
    firstSeq,
    lastSeq,
    startedAt: NOW,
    endedAt: LATER,
  });

  test("closing is idempotent, only ever reaches further, and changes the session", () => {
    session("s1", "ambient");
    const before = getRecordingSession(db, "s1")!.revision;
    expect(closeRecordingConversations(db, "s1", [span(1, 0, 2)], LATER)).toBe(1);
    expect(getRecordingSession(db, "s1")!.revision).toBe(before + 1);

    expect(closeRecordingConversations(db, "s1", [span(1, 0, 2)], LATER)).toBe(0);
    expect(closeRecordingConversations(db, "s1", [span(1, 0, 1)], LATER)).toBe(0);
    expect(getRecordingSession(db, "s1")!.revision).toBe(before + 1);
    expect(closeRecordingConversations(db, "s1", [span(1, 0, 4), span(2, 6, 7)], LATER)).toBe(2);
    expect(listRecordingConversations(db, "s1").map((c) => [c.n, c.firstSeq, c.lastSeq])).toEqual([
      [1, 0, 4],
      [2, 6, 7],
    ]);
    expect(closeRecordingConversations(db, "nope", [span(1, 0, 0)], LATER)).toBe(0);
  });

  test("a conversation keeps the owner's title and the hash of its document", () => {
    session("s1", "ambient");
    closeRecordingConversations(db, "s1", [span(1, 0, 0)], LATER);
    const before = getRecordingSession(db, "s1")!.revision;
    expect(setRecordingConversationTitle(db, "s1", 1, "Stand-up")).toBe(true);
    expect(setRecordingConversationTitle(db, "s1", 2, "Nope")).toBe(false);
    expect(getRecordingSession(db, "s1")!.revision).toBe(before + 1);
    markRecordingConversationProjected(db, "s1", 1, "abc");
    expect(listRecordingConversations(db, "s1")[0]).toMatchObject({
      title: "Stand-up",
      contentHash: "abc",
    });
  });

  test("the sweeps read open all-day sessions, and open ones with a conversation behind", () => {
    session("explicit");
    session("ambient", "ambient");
    expect(listOpenAmbientRecordingSessions(db, 10).map((x) => x.id)).toEqual(["ambient"]);
    expect(listUnprojectedOpenRecordingSessions(db, 10)).toEqual([]);
    closeRecordingConversations(db, "ambient", [span(1, 0, 0)], LATER);
    expect(listUnprojectedOpenRecordingSessions(db, 10).map((x) => x.id)).toEqual(["ambient"]);
    finishRecordingSession(db, "ambient", 1, LATER, LATER);
    expect(listOpenAmbientRecordingSessions(db, 10)).toEqual([]);
    expect(listUnprojectedOpenRecordingSessions(db, 10)).toEqual([]);
  });

  test("deleting a session deletes its conversations", () => {
    session("s1", "ambient");
    closeRecordingConversations(db, "s1", [span(1, 0, 0)], LATER);
    deleteRecordingSession(db, "s1");
    expect(listRecordingConversations(db, "s1")).toEqual([]);
  });
});
