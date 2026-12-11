// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { E2EHarness } from "./harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

const CHAT_COUNT = 12_000;
// These exercise twelve thousand distinct filesystem entries on cold CI disks.
// Windows private copies enforce access controls through native helper processes;
// measured CI copies take 125–195ms each. Keep a conservative platform budget
// while independently failing a backup that stops making progress.
const BACKUP_BUDGET_MS = CHAT_COUNT * (process.platform === "win32" ? 500 : 25);
const BACKUP_PROGRESS_BUDGET_MS = 60_000;
const DOWNLOAD_BUDGET_MS = CHAT_COUNT * 10;
const FIXTURE_AND_CLEANUP_BUDGET_MS = 90_000;
vi.setConfig({
  testTimeout:
    gatewayBootBudgetMs() + FIXTURE_AND_CLEANUP_BUDGET_MS + BACKUP_BUDGET_MS + DOWNLOAD_BUDGET_MS,
});

test("a completed backup with twelve thousand chats remains discoverable and downloadable", async () => {
  const harness = new E2EHarness();
  try {
    await harness.start();
    const configDir = harness.getGatewayConfigDirectory();
    const conversations = join(configDir, "conversations");
    await mkdir(conversations, { recursive: true });
    for (let offset = 0; offset < CHAT_COUNT; offset += 100) {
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
    await harness.gatewayJson("/admin/backup", {
      method: "POST",
      body: JSON.stringify({ includeIndex: false }),
    });
    let result: { ok: boolean; error?: string; path: string } | undefined;
    let completedFiles = 0;
    let currentFileBytes = 0;
    let completedDurationMs = 0;
    let lastCompletedDurationMs = 0;
    let encryptedCompletedFiles = 0;
    let lastProgressAt = performance.now();
    let stalled = false;
    try {
      await expect
        .poll(
          async () => {
            const status = await harness.gatewayJson<{
              running: boolean;
              current?: {
                files: Array<{ durationMs?: number; encrypted?: boolean }>;
                currentFileBytes?: number;
              };
              lastResult?: typeof result;
            }>("/admin/backup/status");
            const nextCompletedFiles = status.current?.files.length ?? completedFiles;
            const nextFileBytes = status.current?.currentFileBytes ?? currentFileBytes;
            if (nextCompletedFiles > completedFiles || nextFileBytes !== currentFileBytes) {
              lastProgressAt = performance.now();
            }
            completedFiles = nextCompletedFiles;
            currentFileBytes = nextFileBytes;
            completedDurationMs = (status.current?.files ?? []).reduce(
              (sum, file) => sum + (file.durationMs ?? 0),
              0,
            );
            lastCompletedDurationMs = status.current?.files.at(-1)?.durationMs ?? 0;
            encryptedCompletedFiles = (status.current?.files ?? []).filter(
              (file) => file.encrypted === true,
            ).length;
            result = status.lastResult;
            if (status.running && performance.now() - lastProgressAt > BACKUP_PROGRESS_BUDGET_MS) {
              stalled = true;
              return false;
            }
            return status.running;
          },
          // Status includes the completed-file list; avoid repeatedly serializing
          // twelve thousand rows at Vitest's default 50ms polling interval.
          { timeout: BACKUP_BUDGET_MS, interval: 1000 },
        )
        .toBe(false);
      if (stalled) throw new Error("Backup made no progress for sixty seconds");
    } catch (cause) {
      throw new Error(
        `Backup did not finish: completedFiles=${completedFiles} currentFileBytes=${currentFileBytes} ` +
          `completedDurationMs=${completedDurationMs} lastCompletedDurationMs=${lastCompletedDurationMs} ` +
          `encryptedCompletedFiles=${encryptedCompletedFiles}`,
        { cause },
      );
    }
    expect(result?.ok, result?.error).toBe(true);
    const manifest = await readFile(join(result!.path, "backup-manifest.json"), "utf8");
    expect(Buffer.byteLength(manifest)).toBeGreaterThan(1024 * 1024);
    const catalog = await harness.gatewayJson<{ items: Array<{ id: string; kind: string }> }>(
      "/admin/artifacts?kind=backup",
    );
    expect(catalog.items).toHaveLength(1);
    expect(catalog.items[0]!.kind).toBe("backup");
    const response = await harness.gatewayFetch(
      `/admin/artifacts/${catalog.items[0]!.id}/download`,
      {
        // The signal remains active while arrayBuffer drains the response body.
        signal: AbortSignal.timeout(DOWNLOAD_BUDGET_MS),
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-tar");
    // Drain the real archive, including every chat, so a lazy stream error
    // cannot masquerade as a successful HTTP response.
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(CHAT_COUNT * 512);
  } finally {
    await harness.destroy();
  }
});
