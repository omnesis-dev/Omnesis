// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  ensureInstallRootKey,
  isEncryptedSecretFile,
  markSecretFileEncryptionRequired,
  readSecretTextFile,
} from "@omnesis/core";
import { FsCognitionTranscriptStore } from "@omnesis/gateway/src/brain/transcripts.js";
import { E2EHarness } from "./harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 60_000 });

test("the real gateway serves while a large encrypted Brain transcript is published atomically", async () => {
  const harness = new E2EHarness({
    gatewayEntry: "packages/collector/src/e2e/fixtures/transcript-publication-entry.ts",
    extraGatewayEnv: { OMNESIS_SECRET_STORE: "file" },
    readGatewayToken: (configDir) =>
      readSecretTextFile(join(configDir, "token"), { configDir, backend: "file" }),
  });
  const configDir = harness.getGatewayConfigDirectory();
  await ensureInstallRootKey({ configDir, backend: "file" });
  await markSecretFileEncryptionRequired(configDir);
  try {
    await harness.start();
    const control = `http://127.0.0.1:${readFileSync(join(configDir, "transcript-publication-control"), "utf8")}`;
    const publishing = fetch(`${control}/publish`, { method: "POST" });
    let servedDuringPublication = false;
    let state: { inFlight: boolean; finished: boolean; error?: string };
    const deadline = Date.now() + 30_000;
    do {
      const [health, status] = await Promise.all([
        harness.gatewayFetch("/health"),
        fetch(`${control}/state`).then((response) => response.json()) as Promise<typeof state>,
      ]);
      state = status;
      if (state.inFlight && health.status === 200) servedDuringPublication = true;
      if (!state.finished) await new Promise((resolve) => setTimeout(resolve, 1));
    } while (!state.finished && Date.now() < deadline);
    expect(state.finished).toBe(true);
    expect((await publishing).status).toBe(202);
    expect(state.error).toBeUndefined();
    expect(servedDuringPublication).toBe(true);
    const fileName = "2-large-publication-a1.json";
    const path = join(configDir, "briefs", "transcripts", fileName);
    expect(isEncryptedSecretFile(readFileSync(path, "utf8"))).toBe(true);
    const store = new FsCognitionTranscriptStore(join(configDir, "briefs", "transcripts"), {
      configDir,
      backend: "file",
    });
    try {
      const transcript = await store.loadAsync(fileName);
      expect(transcript.finalText).toBe("x".repeat(32 * 1024 * 1024));
      expect(await store.listForRun("large-publication")).toHaveLength(1);
    } finally {
      await store.close();
    }
  } finally {
    await harness.destroy();
  }
});
