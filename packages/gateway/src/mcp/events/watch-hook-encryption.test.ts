// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch hook's signing secret and a Claude task's token are kept in the
 * gateway database, which is encrypted at rest with the rest of the owner's
 * credentials: they read back through the key and never appear in the file.
 * Fixture values are invented.
 */

import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import { openEncryptedSqlite } from "../../sqlite-encryption.js";
import { claimWebhookDeliveries, webhookTestTarget } from "./store.js";
import { setWatchHook } from "./watch-hook.js";
import type { Db } from "../../data/types.js";

const NOW = 1_800_000_000_000;
const TOKEN = "sk-example-roundtrip-token-ABCDEFGHIJ";
const SECRET = `whsec_${Buffer.alloc(32, 5).toString("base64")}`;

let dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

describe("a watch hook's credentials at rest", () => {
  it("round-trip through the encrypted database and never appear in its files", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-watch-hook-encryption-"));
    dirs.push(dir);
    const path = join(dir, "omnesis.db");
    const key = randomBytes(32);

    const db = openEncryptedSqlite(path, { key }) as Db;
    runSchemaSetup(db);
    db.prepare(
      "INSERT INTO access_principals (id, name, kind, created_at, updated_at, revoked_at) VALUES ('p-a', 'Northstar', 'interactive', ?, ?, NULL)",
    ).run(NOW, NOW);
    db.prepare(
      "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at, revoked_at) VALUES ('grant-a', 'p-a', 'Northstar', ?, ?, NULL)",
    ).run(NOW, NOW);
    const task = setWatchHook(db, {
      grantId: "grant-a",
      watchId: "watch-task",
      format: "claude_task",
      url: "https://api.anthropic.com/v1/claude_code/routines/trig_roundtrip/fire",
      secret: TOKEN,
      rotate: false,
      purpose: null,
      askGrantId: "grant-a",
      actorTokenId: null,
      now: NOW,
    });
    const signed = setWatchHook(db, {
      grantId: "grant-a",
      watchId: "watch-signed",
      format: "signed",
      url: "http://receiver.internal.example/omnesis",
      secret: SECRET,
      rotate: false,
      purpose: null,
      askGrantId: null,
      actorTokenId: null,
      now: NOW,
    });
    if (task.outcome !== "saved" || signed.outcome !== "saved") throw new Error("not saved");
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.close();

    for (const file of readdirSync(dir)) {
      const raw = readFileSync(join(dir, file), "latin1");
      expect(raw, file).not.toContain(TOKEN);
      expect(raw, file).not.toContain(SECRET.slice("whsec_".length));
    }

    const reopened = openEncryptedSqlite(path, { key }) as Db;
    expect(webhookTestTarget(reopened, task.hook.id, "grant-a", NOW)?.hook?.token).toBe(TOKEN);
    expect(webhookTestTarget(reopened, signed.hook.id, "grant-a", NOW)?.secrets).toEqual([SECRET]);
    expect(claimWebhookDeliveries(reopened, { now: NOW, limit: 5 })).toEqual([]);
    reopened.close();
  });
});
