// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { E2EHarness } from "./harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 180_000 });

const CHAT_COUNT = 12_000;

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
    await expect
      .poll(
        async () => {
          const status = await harness.gatewayJson<{
            running: boolean;
            lastResult?: typeof result;
          }>("/admin/backup/status");
          result = status.lastResult;
          return status.running;
        },
        { timeout: 120_000 },
      )
      .toBe(false);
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
