// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";

interface ModelsResponse {
  capabilities: { role: string }[];
  inference: { assignments: Record<string, { kind: string }> };
}

describe("real-time calling Lab opt-in", () => {
  let harness: SyntheticE2EHarness;

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      universe: "e2e-minimal",
      extraInference: {
        // Egress stays disabled and no credential exists: neither startup
        // discovery nor call admission may contact the speech provider.
        allowRemoteInference: false,
        backends: { speech: { type: "http", url: "https://api.openai.com" } },
        assignments: { "speech-to-speech": "speech/gpt-live-1" },
      },
    });
    try {
      await harness.start();
    } catch (error) {
      const path = harness.getGatewayLogPath();
      const log = existsSync(path)
        ? readFileSync(path, "utf8").slice(-12000)
        : "No gateway log was written.";
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${log}`, {
        cause: error,
      });
    }
  }, 240_000);

  afterAll(async () => {
    await harness?.destroy();
  });

  async function expectCallingVisible(enabled: boolean) {
    const status = await harness.gatewayJson<{
      experimental: boolean;
      lab: { realtimeCalling: boolean };
    }>("/status");
    expect(status.experimental).toBe(true);
    expect(status.lab.realtimeCalling).toBe(enabled);
    const models = await harness.gatewayJson<ModelsResponse>("/admin/models");
    expect(models.capabilities.some(({ role }) => role === "speech-to-speech")).toBe(enabled);
    expect(models.inference.assignments["speech-to-speech"]?.kind).toBe("unresolved");
  }

  async function setCalling(enabled: boolean) {
    await harness.gatewayJson("/admin/lab/realtimeCalling", {
      method: "PUT",
      body: JSON.stringify({ enabled }),
    });
  }

  async function expectCallRefused() {
    const capability = await harness.gatewayJson<{ available: boolean; live?: unknown }>(
      "/agent/realtime",
    );
    expect(capability.available).toBe(false);
    expect(capability.live).toBeUndefined();
    const response = await harness.gatewayFetch("/agent/realtime/sessions", {
      method: "POST",
      body: JSON.stringify({ transport: "websocket", clientSessionId: randomUUID() }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ failure: { code: "unavailable" } });
  }

  test("a saved speech assignment never opts in, and explicit choices survive restart", async () => {
    await expectCallingVisible(false);
    await expectCallRefused();

    await setCalling(true);
    await expectCallingVisible(true);
    // The card is where the operator configures a usable model; enabling
    // its experiment does not bypass missing consent or credentials.
    await expectCallRefused();
    await harness.restartGateway();
    await expectCallingVisible(true);

    await setCalling(false);
    await expectCallingVisible(false);
    await expectCallRefused();
    await harness.restartGateway();
    await expectCallingVisible(false);
    await expectCallRefused();
  }, 240_000);
});
