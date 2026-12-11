// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  createRecoveryEnvelope,
  ensureInstallRootKey,
  generateRecoveryCode,
  invalidateSecretFileKeyCache,
  readInstallRootKey,
  sealSecretFileValueAsync,
} from "@omnesis/core";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import { execE2EBufferedCommand } from "./e2e-buffered-command.js";
import { e2eGatewayEnv, e2eTsxCommand, gatewayBootBudgetMs } from "./gateway-env.js";

vi.setConfig({ testTimeout: 3 * gatewayBootBudgetMs() + 90_000 });

let source: MultiCollectorHarness | undefined;
let target: MultiCollectorHarness | undefined;
afterEach(async () => {
  await target?.destroy();
  await source?.destroy();
});

test("the CLI restores an older backup from another installation without losing the destination's encrypted chats", async () => {
  const options = {
    extraGatewayEnv: { OMNESIS_SECRET_STORE: "file" },
    gatewayConfig: { inference: { assignments: { embedder: null } } },
  };
  source = new MultiCollectorHarness(options);
  target = new MultiCollectorHarness(options);
  await ensureInstallRootKey({ backend: "file", configDir: source.gatewayConfigDir });
  await ensureInstallRootKey({ backend: "file", configDir: target.gatewayConfigDir });
  const sourceKey = await readInstallRootKey({
    backend: "file",
    configDir: source.gatewayConfigDir,
  });
  const targetKey = await readInstallRootKey({
    backend: "file",
    configDir: target.gatewayConfigDir,
  });
  if (!sourceKey || !targetKey) throw new Error("Missing fixture root key");
  expect(targetKey).not.toBe(sourceKey);
  const code = generateRecoveryCode();
  await writeFile(
    join(source.gatewayConfigDir, "keyring/recovery-envelope.json"),
    JSON.stringify(createRecoveryEnvelope(sourceKey, code)),
    { mode: 0o600 },
  );
  const historyPath = join(target.gatewayConfigDir, "conversations/preserved_history.json");
  await mkdir(join(target.gatewayConfigDir, "conversations"), { mode: 0o700 });
  await writeFile(
    historyPath,
    await sealSecretFileValueAsync(
      JSON.stringify({
        id: "preserved_history",
        callerId: "invented-owner",
        backend: "invented",
        model: "invented",
        title: "Fictional destination chat",
        pinned: false,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        messages: [
          { role: "user", parts: [{ kind: "text", text: "Invented preserved amber marker." }] },
        ],
      }),
      { rootKey: targetKey, scope: "config:conversations/preserved_history.json" },
    ),
    { mode: 0o600 },
  );
  await source.start();
  await target.start();
  expect(await target.json("/agent/conversations/preserved_history")).toMatchObject({
    title: "Fictional destination chat",
  });
  await source.json("/admin/backup", {
    method: "POST",
    body: JSON.stringify({ includeIndex: false }),
  });
  let backup = "";
  await waitForCondition(
    async () => {
      const status = await source!.json<{
        running: boolean;
        lastResult?: { ok: boolean; path: string };
      }>("/admin/backup/status");
      if (status.running) return false;
      if (status.lastResult?.ok === false) throw new Error("The real source backup failed");
      backup = status.lastResult?.path ?? "";
      return backup !== "";
    },
    60_000,
    "the actual encrypted source backup completes",
  );
  // Legacy backups did not declare ownership of destination conversation files.
  const manifestPath = join(backup, "backup-manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  delete manifest.includesConversationHistory;
  await writeFile(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
  await target.restartGateway({
    whileStopped: async () => {
      // Put the harness's external SQLite store and sidecars at the normal installation
      // paths so the CLI replaces the whole store, including the old WAL generation.
      for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        try {
          await rename(
            target!.getDbPath() + suffix,
            join(target!.gatewayConfigDir, "omnesis.db") + suffix,
          );
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      const cli = e2eTsxCommand("packages/cli/src/index.ts");
      await execE2EBufferedCommand(
        cli.command,
        [
          ...cli.args,
          "restore",
          backup,
          "--target",
          target!.gatewayConfigDir,
          "--backend",
          "file",
          "--code",
          code,
          "--force",
          "--json",
        ],
        {
          cwd: process.cwd(),
          env: e2eGatewayEnv({
            ...process.env,
            OMNESIS_CONFIG_DIR: target!.gatewayConfigDir,
            OMNESIS_SECRET_STORE: "file",
          }),
          timeout: 30_000,
          maxBuffer: 1024 * 1024,
        },
      );
      // The harness deliberately locates SQLite outside config; install the restored snapshot there.
      await rename(join(target!.gatewayConfigDir, "omnesis.db"), target!.getDbPath());
      // The harness is a long-lived keyring client; the restarted product is a fresh process.
      invalidateSecretFileKeyCache();
    },
  });
  expect(await readInstallRootKey({ backend: "file", configDir: target.gatewayConfigDir })).toBe(
    sourceKey,
  );
  expect(await target.json("/agent/conversations/preserved_history")).toMatchObject({
    title: "Fictional destination chat",
    messages: [
      { role: "user", parts: [{ kind: "text", text: "Invented preserved amber marker." }] },
    ],
  });
  expect(await readFile(historyPath, "utf8")).not.toContain("Invented preserved amber marker.");
});
