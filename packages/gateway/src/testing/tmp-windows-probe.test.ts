// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Temporary measurement probe; not for merge.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createDatabase } from "../db.js";
import { createFreshTestDatabase } from "./fresh-database.js";

function time(label: string, run: () => void): void {
  const start = performance.now();
  run();
  process.stderr.write(`[timing] probe ${label} ${Math.round(performance.now() - start)}ms\n`);
}

test("probe", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-probe-"));
  try {
    createFreshTestDatabase(join(dir, "warm.db")).close();
    for (let round = 0; round < 2; round += 1) {
      time(`r${round} replay-plain`, () => createDatabase(join(dir, `a${round}.db`)).close());
      time(`r${round} fresh-plain`, () =>
        createFreshTestDatabase(join(dir, `b${round}.db`)).close(),
      );
      const key = randomBytes(32);
      time(`r${round} replay-encrypted`, () =>
        createDatabase(join(dir, `c${round}.db`), { encryptionKey: key }).close(),
      );
      time(`r${round} fresh-encrypted`, () =>
        createFreshTestDatabase(join(dir, `d${round}.db`), { encryptionKey: key }).close(),
      );
      const db = createFreshTestDatabase(join(dir, `e${round}.db`));
      const insert = db.prepare(
        `INSERT INTO documents (id, provider_id, source_id, external_id, stream_id, title, content,
           content_hash, source_created_at, source_updated_at, ingested_at, updated_at)
         VALUES (?, 'notes', 'notes-a', ?, '', 'Title', 'Body', 'hash', '2025-01-01', '2025-01-01',
           '2025-01-01', '2025-01-01')`,
      );
      time(`r${round} insert-400-autocommit`, () => {
        for (let i = 0; i < 400; i += 1) insert.run(randomUUID(), `a-${i}`);
      });
      time(`r${round} insert-400-transaction`, () => {
        db.transaction(() => {
          for (let i = 0; i < 400; i += 1) insert.run(randomUUID(), `b-${i}`);
        })();
      });
      db.close();
    }
    expect(true).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 600_000);
