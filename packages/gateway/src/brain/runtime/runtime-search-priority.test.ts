// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createLogger } from "@omnesis/core";
import { getActivePriority } from "../../priority.js";
import { closeTempDb } from "../../search/test-utils.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { resolveBrainSettings } from "../config.js";
import { createCognitionRuntime, type CognitionRuntimeDeps } from "./runtime.js";
import type Database from "better-sqlite3";

let db: Database.Database;
beforeEach(() => {
  db = createFreshTestDatabase(join(tmpdir(), `omnesis-test-${randomUUID()}.db`));
});
afterEach(() => closeTempDb(db));

test("nobody waits for the searches a background run makes", async () => {
  const seen: (string | null)[] = [];
  const runtime = await createCognitionRuntime({
    db,
    writeGate: directWriteGate(db),
    searchPipeline: {
      search: async () => {
        seen.push(getActivePriority());
        return { timing: { totalMs: 1 }, results: [] };
      },
    } as unknown as CognitionRuntimeDeps["searchPipeline"],
    syncStatus: {} as unknown as CognitionRuntimeDeps["syncStatus"],
    analyticsDb: {} as unknown as CognitionRuntimeDeps["analyticsDb"],
    getSettings: () => resolveBrainSettings({}),
    clock: () => Date.parse("2026-07-02T10:00:00.000Z"),
    log: createLogger("test"),
  });
  const payload = { focus: "synthesis" };
  const run = {
    id: "run_synthesis",
    kind: "synthesis" as const,
    payload,
    payloadJson: JSON.stringify(payload),
    attempts: 1,
  };
  const searchMany = runtime.buildTools(run).find((tool) => tool.name === "search_many")!;
  await searchMany.invoke({ queries: [{ query: "workshop schedule" }] }, {} as never);
  expect(new Set(seen)).toEqual(new Set(["background"]));
});
