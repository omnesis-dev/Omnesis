// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The background runtime's handling of `brain.excludedSources`: runs queued
 * for an excluded subject settle in preflight without a model call, and every
 * tool a background run receives refuses a call naming an excluded document.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createLogger } from "@omnesis/core";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { resolveBrainSettings } from "../config.js";
import {
  insertTemporalAnnotation,
  updateTemporalAnnotation,
} from "../../enrichment/temporal-annotations/storage.js";
import { createCognitionRuntime, type CognitionRuntimeDeps } from "./runtime.js";
import { EXCLUDED_SOURCE_ERROR_CODE } from "./source-fence.js";
import type { ClaimedCognitionRun } from "../storage/types.js";
import type Database from "better-sqlite3";

const log = createLogger("test").child("runtime-excluded-sources");
const NOW = Date.parse("2026-07-02T10:00:00.000Z");

let path: string;
let db: Database.Database;
let excludedSources: string[];

beforeEach(() => {
  path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
  excludedSources = ["codex"];
  const insert = db.prepare(
    `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
       metadata, source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES (?, 'prov', ?, ?, 't', 'c', 'h', '{}', '2026-07-01', '2026-07-01', '2026-07-01', '2026-07-01')`,
  );
  insert.run("doc-session", "codex:local", "ext-session");
  insert.run("doc-mail", "gmail:maya@example.com", "ext-mail");
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
});

function runtime(clock = () => NOW) {
  return createCognitionRuntime({
    db,
    writeGate: directWriteGate(db),
    searchPipeline: {} as unknown as CognitionRuntimeDeps["searchPipeline"],
    syncStatus: {} as unknown as CognitionRuntimeDeps["syncStatus"],
    analyticsDb: {
      queryTemporalProjections: async () => [],
      getTemporalProjectionCoverage: async () => [],
      getTemporalSpecialistSources: async () => [],
    } as unknown as CognitionRuntimeDeps["analyticsDb"],
    getSettings: () => resolveBrainSettings({ excludedSources }),
    clock,
    log,
  });
}

function run(kind: ClaimedCognitionRun["kind"], payload: unknown): ClaimedCognitionRun {
  return { id: `run_${kind}`, kind, payload, payloadJson: JSON.stringify(payload), attempts: 1 };
}

describe("runs queued for an excluded subject", () => {
  test("five pages of hidden interpretations cannot crowd a visible appointment out of the brief", async () => {
    const hidden = 500;
    db.transaction(() => {
      for (let i = 0; i <= hidden; i++)
        insertTemporalAnnotation(
          db,
          {
            id: `ta_${i}`,
            intervalStartMs: NOW + 1000 + i,
            intervalEndMs: NOW + 2000 + i,
            precision: "range",
            canonical: null,
            sentence: i < hidden ? "Hidden interpretation" : "Visible appointment",
            createdByRun: "run_seed",
            documentIds: i < hidden ? ["doc-session", "doc-mail"] : ["doc-mail"],
          },
          NOW,
        );
    })();
    const rt = await runtime();
    const digest = run("daily", { digest: true, date: "2026-07-02" });
    expect(await rt.preflight!(digest)).toBe("continue");
    const prompt = await rt.promptBuilder(digest);
    expect(prompt).toContain("Visible appointment");
    expect(prompt).not.toMatch(/Hidden interpretation|Partial calendar/);
    const tool = rt.buildTools(digest).find((t) => t.name === "temporal_query")!;
    const read = () =>
      tool.invoke(
        { from: "2026-07-02", timeZone: "UTC", limit: 1 },
        { sessionId: "s", messageId: "m" },
      );
    expect(await read()).toMatchObject({
      data: {
        items: [{ label: "Visible appointment" }],
        summary: { anchored: 1, spanning: 0 },
        truncated: false,
      },
    });
    excludedSources = [];
    expect(await read()).toMatchObject({
      data: {
        items: [{ label: "Hidden interpretation" }],
        summary: { anchored: hidden + 1, spanning: 0 },
        truncated: true,
      },
    });
  });

  test("a restricted pair stops waiting immediately after its inclusive overlap ends", async () => {
    const day = 86_400_000;
    for (const [id, offset] of [
      ["ta_late", 8],
      ["ta_early", 7],
    ] as const)
      insertTemporalAnnotation(
        db,
        {
          id,
          intervalStartMs: NOW + offset * day,
          intervalEndMs: NOW + (offset + 2) * day - 1,
          precision: "range",
          canonical: null,
          sentence: "Workshop reservation",
          createdByRun: "run_seed",
          documentIds: id === "ta_late" ? ["doc-session"] : ["doc-mail"],
        },
        NOW,
      );
    const pair = run("synthesis", {
      focus: "collision",
      temporalAnnotationIds: ["ta_early", "ta_late"],
      temporalVersions: [1, 1],
    });
    let now = NOW + 9 * day - 1;
    const rt = await runtime(() => now);
    expect(await rt.preflight!(pair)).toEqual({ deferUntil: now + day });
    excludedSources = [];
    expect(await rt.preflight!(pair)).toBe("continue");
    expect(await rt.promptBuilder(pair)).toContain("Workshop reservation");
    // Time can advance after admission, even if neither revision changed.
    now++;
    expect(await rt.promptBuilder(pair)).not.toContain("Workshop reservation");
    expect(await rt.preflight!(pair)).toBe("complete");
    excludedSources = ["codex"];
    expect(await rt.preflight!(pair)).toBe("complete");
    now = NOW + 120 * day;
    expect(await rt.preflight!(pair)).toBe("complete");
  });

  test("a restricted collision waits for readmission and rechecks evidence and revisions before rendering", async () => {
    for (const id of ["ta_one", "ta_two"])
      insertTemporalAnnotation(
        db,
        {
          id,
          intervalStartMs: NOW + 1000,
          intervalEndMs: NOW + 2000,
          precision: "range",
          canonical: null,
          sentence: "Reserved recording booth",
          createdByRun: "run_seed",
          documentIds: id === "ta_one" ? ["doc-session"] : ["doc-mail"],
        },
        NOW,
      );
    const rt = await runtime();
    const pair = run("synthesis", {
      focus: "collision",
      temporalAnnotationIds: ["ta_one", "ta_two"],
      temporalVersions: [1, 1],
    });
    expect(await rt.preflight!(pair)).toEqual({ deferUntil: NOW + 86400000 });
    expect(await rt.promptBuilder(pair)).not.toContain("Reserved recording booth");
    excludedSources = [];
    expect(await rt.preflight!(pair)).toBe("continue");
    expect(await rt.promptBuilder(pair)).toContain("Reserved recording booth");
    excludedSources = ["codex"];
    expect(await rt.promptBuilder(pair)).not.toContain("doc-session");
    excludedSources = [];
    updateTemporalAnnotation(db, "ta_one", { sentence: "Rescheduled recording booth" }, NOW);
    expect(await rt.preflight!(pair)).toBe("complete");
    expect(await rt.promptBuilder(pair)).not.toContain("Rescheduled recording booth");
  });

  test("settle in preflight without a model call", async () => {
    const rt = await runtime();
    const data = (docId: string) => run("data", { docId, event: "created", datumAt: NOW - 1000 });
    expect(await rt.preflight!(data("doc-session"))).toBe("complete");
    expect(await rt.preflight!(run("bootstrap", { docId: "doc-session", datumAt: 1 }))).toBe(
      "complete",
    );
    expect(
      await rt.preflight!(
        run("daily", { sourceId: "codex:local", dateFrom: "2026-07-01", dateTo: "2026-07-02" }),
      ),
    ).toBe("complete");
    expect(await rt.preflight!(data("doc-mail"))).toBe("continue");
    expect(
      await rt.preflight!(
        run("daily", { sourceId: "bank:main", dateFrom: "2026-07-01", dateTo: "2026-07-02" }),
      ),
    ).toBe("continue");
  });

  test("continue again once the exclusion is lifted", async () => {
    const rt = await runtime();
    excludedSources = [];
    expect(
      await rt.preflight!(
        run("data", {
          docId: "doc-session",
          event: "created",
          datumAt: NOW - 1000,
        }),
      ),
    ).toBe("continue");
  });
});

describe("background tools", () => {
  test("refuse a call naming an excluded document before it runs", async () => {
    const rt = await runtime();
    const tools = rt.buildTools(run("synthesis", { focus: "synthesis" }));
    const fetchMany = tools.find((tool) => tool.name === "fetch_many")!;
    const result = await fetchMany.invoke(
      { documents: [{ documentId: "doc-session" }] },
      {} as never,
    );
    expect(result).toMatchObject({ kind: "error", code: EXCLUDED_SOURCE_ERROR_CODE });
  });
});

describe("the interactive agent's own tools", () => {
  test("are not fenced", async () => {
    const rt = await runtime();
    for (const tool of rt.buildOwnTools("user:conversation:test")) {
      const result = await tool.invoke({ docId: "doc-session" }, {} as never).catch(() => null);
      expect((result as { code?: string } | null)?.code).not.toBe(EXCLUDED_SOURCE_ERROR_CODE);
    }
  });
});
