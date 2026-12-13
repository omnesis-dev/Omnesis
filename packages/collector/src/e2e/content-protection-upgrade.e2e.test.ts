// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import {
  clearSecretFileKeyCacheForTests,
  ensureInstallRootKey,
  isEncryptedSecretFile,
  markSecretFileEncryptionRequired,
  primeSecretFileKeyCache,
  readSecretTextFile,
} from "@omnesis/core";
import {
  FsCognitionTranscriptStore,
  type CognitionRunTranscript,
} from "@omnesis/gateway/src/brain/transcripts.js";
import { E2EHarness } from "./harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import type { ContentProtectionStatus } from "@omnesis/gateway/src/content-protection.js";

vi.setConfig({ testTimeout: 2 * gatewayBootBudgetMs() + 30_000 });

let harness: E2EHarness | undefined;
afterEach(async () => {
  await harness?.destroy();
  harness = undefined;
  clearSecretFileKeyCacheForTests();
});

function transcript(finalText = "Invented observatory result"): CognitionRunTranscript {
  return {
    runId: "fixture-run",
    attempt: 1,
    kind: "data",
    startedAt: 1,
    finishedAt: 2,
    prompt: "Invented observatory context",
    events: [],
    finalText,
    outcome: "completed",
    usage: null,
  };
}

async function protectedHarness(gatewayEntry?: string) {
  harness = new E2EHarness({
    ...(gatewayEntry ? { gatewayEntry } : {}),
    extraGatewayEnv: { OMNESIS_SECRET_STORE: "file" },
    readGatewayToken: (configDir) =>
      readSecretTextFile(join(configDir, "token"), { configDir, backend: "file" }),
  });
  const configDir = harness.getGatewayConfigDirectory();
  await ensureInstallRootKey({ configDir, backend: "file" });
  await markSecretFileEncryptionRequired(configDir);
  await primeSecretFileKeyCache({ configDir, backend: "file" });
  return { harness, configDir };
}

async function protectionComplete(h: E2EHarness) {
  let state: ContentProtectionStatus | undefined;
  await expect
    .poll(
      async () => {
        state = (await h.gatewayJson<{ contentProtection?: ContentProtectionStatus }>("/status"))
          .contentProtection;
        return state?.state;
      },
      { timeout: 30_000 },
    )
    .toBe("complete");
  return state!;
}

test("an upgrade reports oversized legacy history and protects ordinary files while the gateway serves", async () => {
  const { harness: h, configDir } = await protectedHarness();
  const directory = join(configDir, "briefs", "transcripts");
  mkdirSync(directory, { recursive: true });
  const largePath = join(directory, "1-large-a1.json");
  const large = JSON.stringify(transcript("x".repeat(16 * 1024 * 1024)));
  writeFileSync(largePath, large);
  const ordinaryPath = join(directory, "2-fixture-run-a1.json");
  writeFileSync(ordinaryPath, JSON.stringify(transcript()));
  await h.start();
  const status = await protectionComplete(h);
  expect(status.problems).toEqual([
    expect.objectContaining({ code: "too-large", path: "briefs/transcripts/1-large-a1.json" }),
  ]);
  expect(readFileSync(largePath, "utf8")).toBe(large);
  expect(isEncryptedSecretFile(readFileSync(ordinaryPath, "utf8"))).toBe(true);
  expect(await h.gatewayJson("/whoami")).toBeTruthy();
});

test("a Brain transcript published during legacy conversion survives the upgrade pass", async () => {
  const { harness: h, configDir } = await protectedHarness(
    fileURLToPath(new URL("./fixtures/content-protection-publication-entry.ts", import.meta.url)),
  );
  const directory = join(configDir, "briefs", "transcripts");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "2-fixture-run-a1.json");
  writeFileSync(path, JSON.stringify(transcript("x".repeat(4 * 1024 * 1024))));
  let store: FsCognitionTranscriptStore | undefined;
  try {
    await h.start();
    await protectionComplete(h);
    const publication = JSON.parse(
      readFileSync(join(configDir, "content-protection-publication-result.json"), "utf8"),
    ) as { wrote: boolean; stagedDuringPublication: boolean; writeError?: string };
    expect(publication.writeError).toBeUndefined();
    expect(publication.wrote).toBe(true);
    expect(publication.stagedDuringPublication).toBe(true);
    store = new FsCognitionTranscriptStore(directory, { configDir, backend: "file" });
    expect(store.load("2-fixture-run-a1.json")).toEqual(transcript("New completed Brain result"));
    expect(isEncryptedSecretFile(readFileSync(path, "utf8"))).toBe(true);
  } finally {
    await store?.close();
  }
});

test.skipIf(process.platform === "win32")(
  "one unreadable legacy file does not leave the rest of the history unprotected",
  async () => {
    const { harness: h, configDir } = await protectedHarness();
    const directory = join(configDir, "briefs", "transcripts");
    mkdirSync(directory, { recursive: true });
    const unreadable = join(directory, "1-unreadable-a1.json");
    writeFileSync(unreadable, JSON.stringify(transcript()));
    chmodSync(unreadable, 0);
    const ordinary = join(directory, "2-fixture-run-a1.json");
    writeFileSync(ordinary, JSON.stringify(transcript()));
    try {
      await h.start();
      const status = await protectionComplete(h);
      expect(status.problems).toEqual([
        expect.objectContaining({
          code: "unreadable",
          path: "briefs/transcripts/1-unreadable-a1.json",
        }),
      ]);
      expect(isEncryptedSecretFile(readFileSync(ordinary, "utf8"))).toBe(true);
      chmodSync(unreadable, 0o600);
      await h.restartGateway();
      expect(await protectionComplete(h)).toMatchObject({ encrypted: 1, problems: [] });
      expect(isEncryptedSecretFile(readFileSync(unreadable, "utf8"))).toBe(true);
    } finally {
      chmodSync(unreadable, 0o600);
    }
  },
);
