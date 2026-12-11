// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { writeFileSync } from "node:fs";
import { createDatabase } from "../db.js";

type GatewayDb = ReturnType<typeof createDatabase>;

export type FreshDatabaseSetupStage =
  "schema.create" | "schema.serialize" | "schema.close" | "image.write" | "database.open";
export type FreshDatabaseSetupObserver = (
  stage: FreshDatabaseSetupStage,
  elapsedMs: number,
) => void;

function measured<T>(
  stage: FreshDatabaseSetupStage,
  operation: () => T,
  observe?: FreshDatabaseSetupObserver,
): T {
  if (!observe) return operation();
  const started = performance.now();
  try {
    return operation();
  } finally {
    try {
      observe(stage, performance.now() - started);
    } catch {
      // Diagnostics must not change the operation's outcome or hide its error.
    }
  }
}

let schemaImage: Buffer | undefined;

/**
 * The image of a gateway database that `createDatabase` has just built,
 * produced once per test process. It is built in memory from the code under
 * test, so it always carries the current migrations and never waits on a disk.
 */
function migratedSchemaImage(observe?: FreshDatabaseSetupObserver): Buffer {
  if (!schemaImage) {
    const seed = measured("schema.create", () => createDatabase(":memory:"), observe);
    try {
      schemaImage = measured("schema.serialize", () => seed.serialize(), observe);
    } finally {
      measured("schema.close", () => seed.close(), observe);
    }
  }
  return schemaImage;
}

/**
 * Create a new gateway database file at `path` for a test, equivalent to
 * `createDatabase(path)` on a path that does not exist yet.
 *
 * Building a gateway database from nothing replays every schema migration as
 * a long series of small synchronous writes, and on a slow disk that can take
 * longer than a test hook may run. This writes a copy of a schema built once in
 * memory instead and then opens the file with `createDatabase`, which applies
 * the connection settings (WAL, foreign keys, busy timeout, no mmap) and finds
 * every migration already applied. Each call gets its own independent file.
 *
 * Use `createDatabase` itself for tests about migrations, encryption or
 * reopening an existing file. The path must not exist yet.
 */
export function createFreshTestDatabase(
  path: string,
  observe?: FreshDatabaseSetupObserver,
): GatewayDb {
  const image = migratedSchemaImage(observe);
  measured("image.write", () => writeFileSync(path, image, { flag: "wx" }), observe);
  return measured("database.open", () => createDatabase(path), observe);
}
