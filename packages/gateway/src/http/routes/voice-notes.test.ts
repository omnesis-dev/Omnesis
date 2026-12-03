// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * HTTP-level coverage for POST /notes/voice: stable-mode availability, the
 * operator's setting (on unless switched off), the transcriber requirement, the scope guard, multipart
 * validation, the size limit, and the save-now-transcribe-later contract. The
 * synthetic (replay) transcriber echoes the audio bytes back as text.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { SCOPE_ADMIN, SCOPE_READ, type Scope } from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { createServer } from "../../server.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { TranscribeService, MAX_AUDIO_BYTES } from "../../transcribe/index.js";
import { LOCAL_WHISPER_UNAVAILABLE } from "../../transcribe/whisper-transcriber.js";
import { dictationFeatureStatus } from "../../dictation/index.js";
import { TRANSCRIBING_PLACEHOLDER, type VoiceNoteService } from "../../voice-notes/index.js";
import { listRecordingMarks } from "../../recordings/storage.js";
import { setLabFlag } from "../../lab/store.js";
import { languageHint } from "./voice-notes.js";
import type { OmnesisConfig } from "@omnesis/config";
import type { ResolvedAssignment } from "@omnesis/core";
import type { OmnesisNotesRuntime } from "../../sources/omnesis-notes/index.js";
import type Database from "better-sqlite3";

let db: Database.Database;
let dbPath: string;
let app: ReturnType<typeof createServer>;
let serverOpts: Parameters<typeof createServer>[2];
let ADMIN_TOKEN: string;
let resolved: ResolvedAssignment;
/** The operator's setting; undefined leaves it unset (which means on). */
let optedIn: boolean | undefined;
let priorExperimental: string | undefined;
let voiceNotes: VoiceNoteService | undefined;
let notesRuntime: OmnesisNotesRuntime | undefined;
let languages: (string | undefined)[];
/** While set, a transcription waits for it. */
let held: Promise<void> | null = null;
/** Stands in for importing the optional Whisper runtime, which a local assignment probes. */
let loadWhisperRuntime: () => Promise<{ Whisper: unknown }>;
/** Decoder readiness is independent of the model runtime and supplied at its production seam. */
let checkAudioDecoder: () => Promise<boolean>;
const localWhisper: ResolvedAssignment = {
  role: "transcriber",
  kind: "local",
  catalogId: "whisper-small",
  modelPath: "/models/whisper-small.bin",
  available: true,
};

function mintToken(scopes: readonly Scope[]): string {
  const dev = createDevice(db, { name: `test-${randomUUID()}`, kind: "ios" });
  return createToken(db, dev.id, scopes).token;
}

function voiceNoteForm(
  note: Record<string, unknown>,
  audio: Uint8Array<ArrayBuffer> | null = new TextEncoder().encode("water the ferns on sunday"),
): FormData {
  const form = new FormData();
  form.set("note", JSON.stringify(note));
  if (audio) form.set("audio", new Blob([audio], { type: "audio/mp4" }), "note.m4a");
  return form;
}

function post(body: FormData | string, token = ADMIN_TOKEN) {
  return app.request("/notes/voice", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: body as unknown as BodyInit,
  });
}

function noteText(id: string): string | undefined {
  return notesRuntime?.listDay().find((entry) => entry.id === id)?.text;
}

beforeEach(() => {
  priorExperimental = process.env.OMNESIS_EXPERIMENTAL;
  delete process.env.OMNESIS_EXPERIMENTAL;
  dbPath = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  ADMIN_TOKEN = mintToken([SCOPE_ADMIN, SCOPE_READ]);
  resolved = { role: "transcriber", kind: "replay" };
  optedIn = undefined;
  languages = [];
  held = null;
  loadWhisperRuntime = async () => {
    throw new Error("Cannot find module 'smart-whisper'");
  };
  checkAudioDecoder = async () => true;
  const transcribeService = new TranscribeService({
    resolveAssignment: () => resolved,
    deps: {
      loadModule: () => loadWhisperRuntime(),
      checkAudioDecoder: () => checkAudioDecoder(),
    },
  });
  const transcribe = transcribeService.transcribe.bind(transcribeService);
  transcribeService.transcribe = async (audio, mime, opts) => {
    languages.push(opts?.language);
    if (held) await held;
    return transcribe(audio, mime, opts);
  };
  serverOpts = {
    transcribeService,
    getDictationStatus: () =>
      dictationFeatureStatus({
        transcriberReadiness: () => transcribeService.readiness(),
        getConfig: () =>
          (optedIn === undefined
            ? {}
            : { inference: { dictation: { transcribeOnGateway: optedIn } } }) as OmnesisConfig,
      }),
    onVoiceNoteService: (service) => {
      voiceNotes = service;
    },
    onOmnesisNotesRuntime: (runtime) => {
      notesRuntime = runtime;
    },
  };
  app = createServer(db, dbPath, serverOpts);
});

afterEach(async () => {
  voiceNotes?.dispose();
  await voiceNotes?.idle();
  await notesRuntime?.flushAll();
  notesRuntime?.dispose();
  if (priorExperimental === undefined) delete process.env.OMNESIS_EXPERIMENTAL;
  else process.env.OMNESIS_EXPERIMENTAL = priorExperimental;
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  }
});

describe("POST /notes/voice", () => {
  test("saves the note at once and replaces its text with the gateway's transcript", async () => {
    const id = randomUUID();
    const taskId = "loop_fictional_fern_watering";
    const res = await post(
      voiceNoteForm({ id, text: "water the ferns", language: "en-GB", surface: "ios-app", taskId }),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ id, transcription: "pending" });

    await vi.waitFor(() => expect(noteText(id)).toBe("water the ferns on sunday"));
    expect(notesRuntime!.listDay().find((entry) => entry.id === id)?.taskId).toBe(taskId);
    expect(languages).toEqual(["en"]);
  });

  test("a note without the device's transcript shows a placeholder first", async () => {
    const id = randomUUID();
    await voiceNotes!.idle();
    voiceNotes!.dispose();
    expect((await post(voiceNoteForm({ id }))).status).toBe(202);
    expect(noteText(id)).toBe(TRANSCRIBING_PLACEHOLDER);
  });

  test("note listings mark a voice note pending until its transcript lands", async () => {
    const listed = async (path: string) => {
      const res = await app.request(path, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
      return ((await res.json()) as { entries: { id: string; transcription?: string }[] }).entries;
    };
    let release!: () => void;
    held = new Promise((resolve) => (release = resolve));
    const id = randomUUID();
    expect((await post(voiceNoteForm({ id, text: "water the ferns" }))).status).toBe(202);
    const typed = await notesRuntime!.capture({ text: "a typed note" });

    for (const path of ["/notes", "/notes/history"]) {
      const entries = await listed(path);
      expect(entries.find((entry) => entry.id === id)?.transcription).toBe("pending");
      expect(entries.find((entry) => entry.id === typed.id)).not.toHaveProperty("transcription");
    }

    release();
    held = null;
    await vi.waitFor(async () =>
      expect((await listed("/notes/history")).find((entry) => entry.id === id)).not.toHaveProperty(
        "transcription",
      ),
    );
  });

  test("a retried capture is accepted again without a duplicate", async () => {
    const id = randomUUID();
    expect((await post(voiceNoteForm({ id, text: "water the ferns" }))).status).toBe(202);
    expect((await post(voiceNoteForm({ id, text: "water the ferns" }))).status).toBe(202);
    await voiceNotes!.idle();
    expect(notesRuntime!.listDay().filter((entry) => entry.id === id)).toHaveLength(1);
  });

  test.each([undefined, "0", "1"])(
    "accepts voice notes with experimental mode %s",
    async (mode) => {
      if (mode === undefined) delete process.env.OMNESIS_EXPERIMENTAL;
      else process.env.OMNESIS_EXPERIMENTAL = mode;
      const id = randomUUID();
      expect((await post(voiceNoteForm({ id, text: "water the ferns" }))).status).toBe(202);
      await voiceNotes!.idle();
      expect(noteText(id)).toBe("water the ferns on sunday");
      const unauthenticated = await app.request("/notes/voice", { method: "POST" });
      expect(unauthenticated.status).toBe(401);
    },
  );

  test("refuses with DICTATION_DISABLED once the operator switches it off", async () => {
    optedIn = false;
    const res = await post(voiceNoteForm({ id: randomUUID() }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("DICTATION_DISABLED");
  });

  test("refuses with TRANSCRIBER_UNAVAILABLE when no transcriber can run", async () => {
    resolved = { role: "transcriber", kind: "disabled" };
    const res = await post(voiceNoteForm({ id: randomUUID() }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      code: "TRANSCRIBER_UNAVAILABLE",
      error: "No transcriber model is assigned.",
    });
  });

  test("waits for the Whisper runtime probe instead of refusing on a not-yet", async () => {
    resolved = localWhisper;
    let finishProbe!: () => void;
    const probed = new Promise<void>((resolve) => (finishProbe = resolve));
    loadWhisperRuntime = async () => {
      await probed;
      throw new Error("Cannot find module 'smart-whisper'");
    };
    const response = post(voiceNoteForm({ id: randomUUID(), text: "call the plumber" }));
    finishProbe();
    const res = await response;
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      code: "TRANSCRIBER_UNAVAILABLE",
      error: LOCAL_WHISPER_UNAVAILABLE,
    });
  });

  test("requires the notes write scope", async () => {
    const reader = mintToken([SCOPE_READ]);
    expect((await post(voiceNoteForm({ id: randomUUID() }), reader)).status).toBe(403);
  });

  test("rejects a malformed body with 400", async () => {
    expect((await post("not multipart")).status).toBe(400);
    expect((await post(voiceNoteForm({ id: randomUUID() }, null))).status).toBe(400);
    expect((await post(voiceNoteForm({ id: randomUUID() }, new Uint8Array(0)))).status).toBe(400);
    expect((await post(voiceNoteForm({ id: "not-a-uuid" }))).status).toBe(400);
    expect((await post(voiceNoteForm({ id: randomUUID(), latitude: 51.5 }))).status).toBe(400);
    const badJson = new FormData();
    badJson.set("note", "{");
    badJson.set("audio", new Blob([new Uint8Array(4)]), "note.m4a");
    expect((await post(badJson)).status).toBe(400);
  });

  test("rejects audio over the limit with 413", async () => {
    const res = await post(
      voiceNoteForm({ id: randomUUID() }, new Uint8Array(MAX_AUDIO_BYTES + 1)),
    );
    expect(res.status).toBe(413);
  });
});

describe("GET /status dictation", () => {
  async function statusDictation(): Promise<Record<string, unknown>> {
    const res = await app.request("/status", {
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { dictation: Record<string, unknown> }).dictation;
  }

  test("is on by default in stable mode, and requires opt-in and a runnable model", async () => {
    expect(await statusDictation()).toEqual({
      visible: true,
      enabled: true,
      modelAssigned: true,
      active: true,
      maxAudioBytes: MAX_AUDIO_BYTES,
    });

    optedIn = false;
    expect(await statusDictation()).toMatchObject({ visible: true, enabled: false, active: false });

    optedIn = true;
    resolved = { role: "transcriber", kind: "disabled" };
    expect(await statusDictation()).toMatchObject({
      enabled: true,
      modelAssigned: false,
      active: false,
      reason: "No transcriber model is assigned.",
    });

    resolved = { role: "transcriber", kind: "replay" };
    process.env.OMNESIS_EXPERIMENTAL = "1";
    expect(await statusDictation()).toMatchObject({ visible: true, active: true });
  });

  test("a local model is not advertised until both runtime probes confirm it", async () => {
    resolved = localWhisper;
    let finishProbe!: (module: { Whisper: unknown }) => void;
    let finishDecoder!: (ready: boolean) => void;
    checkAudioDecoder = () => new Promise((resolve) => (finishDecoder = resolve));
    loadWhisperRuntime = () => new Promise((resolve) => (finishProbe = resolve));
    expect(await statusDictation()).toMatchObject({
      modelAssigned: false,
      active: false,
      reason: "Checking for the transcription runtime.",
    });

    finishProbe({ Whisper: class {} });
    await vi.waitFor(() => expect(finishDecoder).toBeTypeOf("function"));
    expect(await statusDictation()).toMatchObject({
      modelAssigned: false,
      active: false,
      reason: "Checking for the transcription runtime.",
    });
    finishDecoder(true);
    await vi.waitFor(async () =>
      expect(await statusDictation()).toMatchObject({ modelAssigned: true, active: true }),
    );
  });

  test("a local model without the Whisper runtime is never advertised", async () => {
    resolved = localWhisper;
    expect((await statusDictation()).active).toBe(false);
    await vi.waitFor(async () =>
      expect(await statusDictation()).toMatchObject({
        active: false,
        reason: LOCAL_WHISPER_UNAVAILABLE,
      }),
    );
  });

  test("a gateway without the gate wired advertises nothing to show", async () => {
    app = createServer(db, dbPath, {});
    expect(await statusDictation()).toEqual({
      visible: false,
      enabled: false,
      modelAssigned: false,
      active: false,
      maxAudioBytes: MAX_AUDIO_BYTES,
    });
  });
});

describe("POST /notes/voice naming a recording", () => {
  const recordingId = "4f0c1e8e-2b7a-4c55-9a51-3d2f6b7c8e90";
  const markedAt = "2026-03-02T09:05:00.000Z";

  test("records the marked moment in the recording when recorded conversations are on", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    setLabFlag(db, "recordings", true);
    app = createServer(db, dbPath, serverOpts);
    const id = randomUUID();
    const res = await post(voiceNoteForm({ id, text: "", capturedAt: markedAt, recordingId }));
    expect(res.status).toBe(202);
    expect(listRecordingMarks(db, recordingId)).toEqual([
      { sessionId: recordingId, noteId: id, markedAt },
    ]);
  });

  test("needs the recordings scope as well as the notes one", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    setLabFlag(db, "recordings", true);
    app = createServer(db, dbPath, serverOpts);
    const notesOnly = mintToken(["write:omnesis-notes" as Scope]);
    const res = await post(
      voiceNoteForm({ id: randomUUID(), text: "", capturedAt: markedAt, recordingId }),
      notesOnly,
    );
    expect(res.status).toBe(403);
    expect(listRecordingMarks(db, recordingId)).toEqual([]);
  });

  test("saves the note alone while the recordings opt-in is off", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    app = createServer(db, dbPath, serverOpts);
    const id = randomUUID();
    const res = await post(voiceNoteForm({ id, text: "", recordingId }));
    expect(res.status).toBe(202);
    expect(noteText(id)).toBeDefined();
    expect(listRecordingMarks(db, recordingId)).toEqual([]);
  });

  test("saves the note alone when recorded conversations are off", async () => {
    const id = randomUUID();
    const res = await post(voiceNoteForm({ id, text: "", recordingId }));
    expect(res.status).toBe(202);
    expect(noteText(id)).toBeDefined();
    expect(listRecordingMarks(db, recordingId)).toEqual([]);
  });
});

describe("languageHint", () => {
  test("keeps the ISO 639 part of a locale tag and drops anything else", () => {
    expect(languageHint("en-GB")).toBe("en");
    expect(languageHint("fr_FR")).toBe("fr");
    expect(languageHint("yue")).toBe("yue");
    expect(languageHint("english")).toBeUndefined();
    expect(languageHint(undefined)).toBeUndefined();
  });
});
