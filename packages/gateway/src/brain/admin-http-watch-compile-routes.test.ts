// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch compile and its transcript are served to the Watches pages while the
 * Brain is hidden, and only compile runs are: the route is not a way round the
 * Brain's own gate for its other runs.
 */

import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { createServer } from "../server.js";
import { createToken } from "../data/repositories/TokenRepository.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { setLabFlag } from "../lab/store.js";
import { recordSettledCognitionRun } from "./storage/run-queue.js";
import { FsCognitionTranscriptStore, cognitionTranscriptsDir } from "./transcripts.js";
import type Database from "better-sqlite3";

const HIDDEN = { visible: false, enabled: false, modelAssigned: false, active: false };

let db: Database.Database;
let dbPath: string;
let configDir: string;
let app: ReturnType<typeof createServer>;
let admin: string;
let store: FsCognitionTranscriptStore;

function settle(
  id: string,
  kind: "subscription_compile" | "data",
  payload: unknown,
  model?: string,
) {
  recordSettledCognitionRun(db, {
    runId: id,
    kind,
    payload,
    startedAt: 1_000,
    now: 2_000,
    day: "1970-01-01",
    mechanism: "subscription-compile",
    modelId: null,
    usage: null,
    outcome: {
      kind: "failed",
      errorMessage: "refused (ambiguous_request)",
      failureCode: "refused",
    },
  } as never);
  store.save({
    runId: id,
    attempt: 1,
    kind,
    startedAt: 1_000,
    finishedAt: 2_000,
    prompt: "Compile this watch.",
    events: [{ type: "text", payload: { text: "No person record for that organisation." } }],
    finalText: "Refused.",
    outcome: "failed",
    ...(model ? { model } : {}),
  } as never);
}

async function get(path: string) {
  const res = await app.request(path, { headers: { authorization: `Bearer ${admin}` } });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  vi.stubEnv("OMNESIS_SYNTHETIC", "0");
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  configDir = mkdtempSync(join(tmpdir(), "omnesis-watch-compile-"));
  db = createFreshTestDatabase(dbPath);
  const device = createDevice(db, { name: `test-${randomUUID()}`, kind: "cli" });
  admin = createToken(db, device.id, [SCOPE_ADMIN, SCOPE_READ]).token;
  store = new FsCognitionTranscriptStore(cognitionTranscriptsDir(configDir));
  app = createServer(db, dbPath, { configDir, getBriefsStatus: () => HIDDEN });
  settle("run_compile", "subscription_compile", {
    request: "An email from a fictional supplier arrives.",
    authoredBy: "integration",
    path: "session",
    requester: { kind: "connection", grantId: "grant-a" },
    refusalCodes: ["ambiguous_request"],
  });
  settle("run_data", "data", { docId: "doc-1", datumAt: 1 });
});

afterEach(async () => {
  await app.close();
  // Join directory/index handles before removing the fixture tree.
  await store.close();
  db.close();
  vi.unstubAllEnvs();
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  }
  rmSync(configDir, { recursive: true, force: true });
});

describe("watch compiles without the Brain", () => {
  test("serve a compile run and its transcript while Watches is on and the Brain hidden", async () => {
    setLabFlag(db, "watches", true);
    const detail = await get("/admin/watch/compiles/run_compile");
    expect(detail.status).toBe(200);
    expect(detail.body.compile).toMatchObject({
      id: "run_compile",
      status: "failed",
      failureCode: "refused",
      request: "An email from a fictional supplier arrives.",
      refusals: [{ code: "ambiguous_request", sentence: expect.any(String) }],
    });
    expect(detail.body.transcripts).toHaveLength(1);
    const fileName = detail.body.transcripts[0].fileName as string;
    const transcript = await get(`/admin/watch/compiles/run_compile/transcripts/${fileName}`);
    expect(transcript.status).toBe(200);
    expect(transcript.body.transcript.finalText).toBe("Refused.");
    // the Brain's own route stays closed.
    expect((await get("/admin/brain/runs/run_compile")).status).toBe(404);
  });

  test("name the model a compile ran on, and nothing for one that never said", async () => {
    setLabFlag(db, "watches", true);
    settle(
      "run_named",
      "subscription_compile",
      { request: "A fictional parcel ships.", authoredBy: "integration", path: "session" },
      "fictional-backend/fictional-model",
    );
    const named = await get("/admin/watch/compiles/run_named");
    expect(named.body.compile.model).toBe("fictional-backend/fictional-model");
    const fileName = named.body.transcripts[0].fileName as string;
    const transcript = await get(`/admin/watch/compiles/run_named/transcripts/${fileName}`);
    expect(transcript.body.transcript.model).toBe("fictional-backend/fictional-model");
    expect((await get("/admin/watch/compiles/run_compile")).body.compile.model).toBeNull();
  });

  test("refuse any other kind of run, another run's transcript, and Watches off", async () => {
    setLabFlag(db, "watches", true);
    expect((await get("/admin/watch/compiles/run_data")).status).toBe(404);
    const other = (await get("/admin/brain/transcripts")).status;
    expect(other).toBe(404);
    const dataFile = `2000-run_data-a1.json`;
    expect((await get(`/admin/watch/compiles/run_compile/transcripts/${dataFile}`)).status).toBe(
      404,
    );

    setLabFlag(db, "watches", false);
    expect((await get("/admin/watch/compiles/run_compile")).status).toBe(404);
  });
});
