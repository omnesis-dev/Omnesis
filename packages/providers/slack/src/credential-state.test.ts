// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import { writeProviderAccountCredentials } from "@omnesis/core";
import { ProviderId, SourceId } from "@omnesis/types";
import { IDENTITY } from "./fake-slack.js";
import { accountKey } from "./types.js";
import provider from "./index.js";
import type { SourceHost } from "@omnesis/source-sdk";

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const key = accountKey(IDENTITY);
async function stateOf(index: 0 | 1, configDir: string) {
  const entry = provider.sources[index];
  const instance = await entry.create!(
    {
      sourceId: SourceId(`${entry.id}:${key}`),
      providerId: ProviderId(`slack:${key}`),
      host: { now: () => new Date(), analytics: undefined } as unknown as SourceHost,
    } as never,
    { accountId: key, configDir },
  );
  return instance.credentialState!();
}

describe("Slack credential state", () => {
  it("answers the official token mode from storage, never from Slack", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "omnesis-slack-state-"));
    temp.push(configDir);
    await expect(stateOf(0, configDir)).resolves.toEqual({ status: "never-connected" });
    await writeProviderAccountCredentials(
      "slack",
      key,
      { token: "xoxp-fictional", identity: JSON.stringify(IDENTITY) },
      configDir,
    );
    await expect(stateOf(0, configDir)).resolves.toEqual({ status: "connected" });
  });

  it("reports unknown when the stored token names another account", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "omnesis-slack-state-"));
    temp.push(configDir);
    await writeProviderAccountCredentials(
      "slack",
      key,
      { token: "xoxp-fictional", identity: JSON.stringify({ ...IDENTITY, user_id: "UOTHER0" }) },
      configDir,
    );
    await expect(stateOf(0, configDir)).resolves.toMatchObject({ status: "unknown" });
  });

  it("leaves session mode unknown until a sync checks the borrowed sign-in", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "omnesis-slack-state-"));
    temp.push(configDir);
    await expect(stateOf(1, configDir)).resolves.toMatchObject({ status: "unknown" });
  });
});
