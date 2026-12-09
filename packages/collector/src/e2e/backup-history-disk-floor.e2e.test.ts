// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test } from "vitest";
import {
  backupConfigCopyNames,
  ensureInstallRootKey,
  markSecretFileEncryptionRequired,
  readSecretTextFile,
} from "@omnesis/core";
import { E2EHarness } from "./harness.js";

const MIB = 1024 ** 2;
const FLOOR_MB = 64;
let harness: E2EHarness | undefined;
afterEach(async () => {
  await harness?.destroy();
  harness = undefined;
});

function isolatedHarness() {
  harness = new E2EHarness({
    gatewayEntry: "packages/collector/src/e2e/fixtures/disk-space-entry.ts",
    extraGatewayEnv: { OMNESIS_SECRET_STORE: "file" },
    readGatewayToken: (configDir) =>
      readSecretTextFile(join(configDir, "token"), { configDir, backend: "file" }),
  });
  return harness;
}
async function headroom(bytes: number) {
  // First set the ordinary production floor while real host space is reported.
  // The fixture then supplies the same isolated starting budget on every run.
  await harness!.gatewayJson("/admin/config", {
    method: "PATCH",
    body: JSON.stringify({ gateway: { minFreeDiskMb: FLOOR_MB } }),
  });
  writeFileSync(
    join(harness!.getGatewayConfigDirectory(), "e2e-disk-budget.json"),
    JSON.stringify({ freeBytes: FLOOR_MB * MIB + bytes }),
  );
}
interface BackupResult {
  ok: boolean;
  error?: string;
  path: string;
}
async function runBackup() {
  await harness!.gatewayJson("/admin/backup", {
    method: "POST",
    body: JSON.stringify({ includeIndex: false }),
  });
  let result: BackupResult | undefined;
  await expect
    .poll(
      async () => {
        const status = await harness!.gatewayJson<{ running: boolean; lastResult?: BackupResult }>(
          "/admin/backup/status",
        );
        result = status.lastResult;
        return status.running;
      },
      { timeout: 180_000, interval: 500 },
    )
    .toBe(false);
  return result!;
}
async function protectionComplete() {
  let protection: { state: string; problems: Array<{ code: string; path: string }> } | undefined;
  await expect
    .poll(
      async () => {
        protection = (
          await harness!.gatewayJson<{ contentProtection: typeof protection }>("/status")
        ).contentProtection;
        return protection?.state;
      },
      { timeout: 30_000 },
    )
    .toBe("complete");
  return protection!;
}
function snapshotSizes() {
  const configDir = harness!.getGatewayConfigDirectory();
  return [
    harness!.getDbPath(),
    join(configDir, "analytics.db"),
    join(configDir, "watch.db"),
    join(configDir, "previews.db"),
  ]
    .filter(existsSync)
    .map((path) => statSync(path).size);
}

// A sparse history file measures the same bytes the copy must write, without
// filling the host's disk just to simulate a large chat archive.
test("a backup refuses chat history that would consume the gateway's free-disk floor", async () => {
  const h = isolatedHarness();
  await h.start();
  const configDir = h.getGatewayConfigDirectory();
  mkdirSync(join(configDir, "conversations"), { recursive: true });
  const fd = openSync(join(configDir, "conversations", "s_large.json"), "w");
  try {
    ftruncateSync(fd, 256 * MIB);
  } finally {
    closeSync(fd);
  }
  await headroom(96 * MIB);
  const result = await runBackup();
  expect(result.ok).toBe(false);
  expect(result.error).toContain("Not enough free disk space");
  expect(existsSync(result.path)).toBe(false);
  expect((await h.gatewayJson<{ backups: unknown[] }>("/admin/backups")).backups).toEqual([]);
}, 90_000);

test.each([
  { label: "already below its floor", bytes: -MIB },
  { label: "initially writable", bytes: 6 * MIB },
])(
  "automatic upgrade encryption preserves the budget on a library $label",
  async ({ bytes }) => {
    const h = isolatedHarness();
    await h.start();
    const configDir = h.getGatewayConfigDirectory();
    const path = join(configDir, "briefs", "transcripts", "2-fixture-a1.json");
    const original = JSON.stringify({ finalText: "x".repeat(8 * MIB - 1024) });
    await headroom(bytes);
    if (bytes > 0) expect(bytes).toBeLessThan(4 * Math.ceil(Buffer.byteLength(original) / 3));
    await h.restartGateway(async () => {
      await ensureInstallRootKey({ configDir, backend: "file" });
      await markSecretFileEncryptionRequired(configDir);
      mkdirSync(join(configDir, "briefs", "transcripts"), { recursive: true });
      writeFileSync(path, original);
    });
    expect((await protectionComplete()).problems).toContainEqual(
      expect.objectContaining({
        code: "insufficient-storage",
        path: "briefs/transcripts/2-fixture-a1.json",
      }),
    );
    expect(readFileSync(path, "utf8")).toBe(original);
    expect((await h.gatewayFetch("/health")).status).toBe(200);
  },
  90_000,
);

test("encrypted backups reserve the largest database envelope while plaintext backups still fit", async () => {
  const h = isolatedHarness();
  await h.start();
  const configDir = h.getGatewayConfigDirectory();
  await h.restartGateway(async () => {
    const db = new Database(h.getDbPath());
    try {
      db.exec("CREATE TABLE backup_space_fixture (body BLOB NOT NULL)");
      db.exec("INSERT INTO backup_space_fixture VALUES (zeroblob(33554432))");
      db.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
  });
  const sizes = snapshotSizes();
  const largest = Math.max(...sizes);
  const ordinaryEstimate = Math.ceil(sizes.reduce((sum, size) => sum + size, 0) * 1.1);
  const available = ordinaryEstimate + Math.floor(largest / 2);
  expect(available).toBeGreaterThan(ordinaryEstimate);
  expect(available).toBeLessThan(ordinaryEstimate + largest);
  await headroom(available);
  const plain = await runBackup();
  expect(plain.ok, plain.error).toBe(true);
  await rm(plain.path, { recursive: true, force: true });
  await ensureInstallRootKey({ configDir, backend: "file" });
  const encrypted = await runBackup();
  expect(encrypted.ok).toBe(false);
  expect(encrypted.error).toContain("Not enough free disk space");
  expect(existsSync(encrypted.path)).toBe(false);
}, 120_000);

test("encrypted tiny-chat backups reserve per-file envelopes and both manifests above database staging", async () => {
  const h = isolatedHarness();
  await h.start();
  const configDir = h.getGatewayConfigDirectory();
  const conversations = join(configDir, "conversations");
  await mkdir(conversations, { recursive: true });
  for (let offset = 0; offset < 12_000; offset += 100) {
    await Promise.all(
      Array.from({ length: 100 }, async () => {
        const id = `s_${randomUUID()}`;
        await writeFile(
          join(conversations, `${id}.json`),
          JSON.stringify({
            id,
            callerId: "fictional-caller",
            title: "Invented planning note",
            model: "fixture",
            backend: "fixture",
            createdAt: "2026-01-02T00:00:00.000Z",
            updatedAt: "2026-01-02T00:00:00.000Z",
            pinned: false,
            messages: [],
          }),
          { mode: 0o600 },
        );
      }),
    );
  }
  await ensureInstallRootKey({ configDir, backend: "file" });
  function bytes(path: string): number {
    const stat = statSync(path);
    return stat.isDirectory()
      ? readdirSync(path).reduce((sum, name) => sum + bytes(join(path, name)), 0)
      : stat.size;
  }
  const sizes = snapshotSizes();
  const copyBytes = backupConfigCopyNames(configDir).reduce(
    (sum, name) => sum + bytes(join(configDir, name)),
    0,
  );
  const oldEstimate = Math.ceil((sizes.reduce((sum, size) => sum + size, 0) + copyBytes) * 1.1);
  const largest = Math.max(...sizes);
  const available = oldEstimate + largest + MIB;
  expect(available).toBeGreaterThan(oldEstimate + largest);
  await headroom(available);
  const result = await runBackup();
  expect(result.ok).toBe(false);
  expect(result.error).toContain("Not enough free disk space");
  expect(existsSync(result.path)).toBe(false);
}, 240_000);
