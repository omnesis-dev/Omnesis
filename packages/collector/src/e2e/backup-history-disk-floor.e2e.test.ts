// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  ensureInstallRootKey,
  markSecretFileEncryptionRequired,
  readSecretTextFile,
} from "@omnesis/core";
import { E2EHarness } from "./harness.js";

let harness: E2EHarness | undefined;
afterEach(async () => {
  await harness?.destroy();
  harness = undefined;
});

// A sparse history file measures the same byte count the copy must write,
// without filling the test host's disk just to simulate a large chat archive.
test("a backup refuses chat history that would consume the gateway's free-disk floor", async () => {
  harness = new E2EHarness();
  await harness.start();
  const configDir = harness.getGatewayConfigDirectory();
  const history = join(configDir, "conversations");
  mkdirSync(history, { recursive: true });
  const fd = openSync(join(history, "s_large.json"), "w");
  try {
    ftruncateSync(fd, 256 * 1024 * 1024);
  } finally {
    closeSync(fd);
  }
  const disk = statfsSync(configDir);
  const floorMb = Math.max(1, Math.ceil((disk.bavail * disk.bsize - 96 * 1024 * 1024) / 1024 ** 2));
  await harness.gatewayJson("/admin/config", {
    method: "PATCH",
    body: JSON.stringify({ gateway: { minFreeDiskMb: floorMb } }),
  });
  const response = await harness.gatewayFetch("/admin/backup", {
    method: "POST",
    body: JSON.stringify({ includeIndex: false }),
    headers: { "content-type": "application/json" },
  });
  // The small database-only preflight may refuse immediately; the full history
  // scan is asynchronous so a large archive cannot stall every HTTP request.
  expect([202, 507]).toContain(response.status);
  if (response.status === 202) {
    let result: { ok: boolean; error?: string } | undefined;
    await expect
      .poll(
        async () => {
          const status = await harness!.gatewayJson<{
            running: boolean;
            lastResult?: typeof result;
          }>("/admin/backup/status");
          result = status.lastResult;
          return status.running;
        },
        { timeout: 60_000 },
      )
      .toBe(false);
    expect(result?.ok).toBe(false);
    expect(result?.error).toContain("Not enough free disk space");
  }
  expect((await harness.gatewayJson<{ backups: unknown[] }>("/admin/backups")).backups).toEqual([]);
}, 90_000);

test("automatic upgrade encryption respects the gateway's disk floor and reports the skipped history", async () => {
  harness = new E2EHarness({
    extraGatewayEnv: { OMNESIS_SECRET_STORE: "file" },
    readGatewayToken: (configDir) =>
      readSecretTextFile(join(configDir, "token"), { configDir, backend: "file" }),
  });
  await harness.start();
  const configDir = harness.getGatewayConfigDirectory();
  const disk = statfsSync(configDir);
  const floorMb = Math.ceil((disk.bavail * disk.bsize) / 1024 ** 2) + 1024;
  await harness.gatewayJson("/admin/config", {
    method: "PATCH",
    body: JSON.stringify({ gateway: { minFreeDiskMb: floorMb } }),
  });
  const path = join(configDir, "briefs", "transcripts", "2-fixture-a1.json");
  const original = JSON.stringify({ finalText: "Invented history" });
  await harness.restartGateway(async () => {
    await ensureInstallRootKey({ configDir, backend: "file" });
    await markSecretFileEncryptionRequired(configDir);
    mkdirSync(join(configDir, "briefs", "transcripts"), { recursive: true });
    writeFileSync(path, original);
  });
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
  expect(protection?.problems).toContainEqual(
    expect.objectContaining({
      code: "insufficient-storage",
      path: "briefs/transcripts/2-fixture-a1.json",
    }),
  );
  expect(readFileSync(path, "utf8")).toBe(original);
  expect((await harness.gatewayFetch("/health")).status).toBe(200);
}, 90_000);

test("upgrade conversion preserves free disk headroom on an initially writable library", async () => {
  harness = new E2EHarness({
    extraGatewayEnv: { OMNESIS_SECRET_STORE: "file" },
    readGatewayToken: (configDir) =>
      readSecretTextFile(join(configDir, "token"), { configDir, backend: "file" }),
  });
  await harness.start();
  const configDir = harness.getGatewayConfigDirectory();
  const path = join(configDir, "briefs", "transcripts", "2-fixture-a1.json");
  const original = JSON.stringify({ finalText: "x".repeat(8 * 1024 * 1024 - 1024) });
  await harness.restartGateway(async () => {
    await ensureInstallRootKey({ configDir, backend: "file" });
    await markSecretFileEncryptionRequired(configDir);
    mkdirSync(join(configDir, "briefs", "transcripts"), { recursive: true });
    writeFileSync(path, original);
    const disk = statfsSync(configDir);
    const freeBytes = disk.bavail * disk.bsize;
    const floorMb = Math.floor((freeBytes - 6 * 1024 * 1024) / 1024 ** 2);
    const configPath = join(configDir, "omnesis.json");
    const config = (existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {}) as {
      gateway?: Record<string, unknown>;
    };
    config.gateway = { ...config.gateway, minFreeDiskMb: floorMb };
    writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
    // The existing library is above its write-admission floor, but the whole
    // envelope cannot coexist with its original without crossing that floor.
    const headroom = freeBytes - floorMb * 1024 ** 2;
    expect(headroom).toBeGreaterThan(0);
    expect(headroom).toBeLessThan(4 * Math.ceil(Buffer.byteLength(original) / 3));
  });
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
  expect(protection?.problems).toContainEqual(
    expect.objectContaining({
      code: "insufficient-storage",
      path: "briefs/transcripts/2-fixture-a1.json",
    }),
  );
  expect(readFileSync(path, "utf8")).toBe(original);
}, 90_000);
