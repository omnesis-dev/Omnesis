// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A fleet update of an agent harness across a gateway restart.
 *
 * The agent here is the shipped `AgentIntegrationClient` — its hello, its
 * reconnects, its `device.update` handler and its result delivery — with only
 * the updater replaced by one the test releases. The gateway is a real one,
 * attesting the checkout it runs from so it can command an exact commit, and
 * it is stopped and started again while the update runs, which is when a
 * plugin's result used to be lost and its row left reading "dispatched" for
 * an hour.
 *
 * What this proves that the unit suites cannot: the update status a plugin
 * puts in its hello survives the hello's schema and the capability write, is
 * read by the reconnect hook against the request the restarted gateway
 * persisted, and settles the row on the plugin's first connection to it.
 */

import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  AgentIntegrationClient,
  DurableIntegrationInbox,
  defaultIntegrationCapability,
  type HarnessSelfUpdater,
} from "@omnesis/agent-integration";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../../..");
/** The commit the plugin started from: invented, and never the gateway's. */
const OLD_COMMIT = "0123456789abcdef0123456789abcdef01234567";

interface FleetRow {
  id: string;
  online: boolean;
  desiredVersion: string | null;
  updateState: string | null;
  updateDetail: string | null;
}

/** An updater whose every run waits for the test to say how it ended. */
function heldUpdater(): HarnessSelfUpdater & {
  runs: number;
  finish(attempt: { state: "failed"; detail: string }): void;
} {
  let finish: (attempt: { state: "failed"; detail: string }) => void = () => {};
  const updater = {
    runs: 0,
    finish: (attempt: { state: "failed"; detail: string }) => finish(attempt),
    run: () => {
      updater.runs += 1;
      return new Promise<{ state: "failed"; detail: string }>((resolve) => (finish = resolve));
    },
  };
  return updater;
}

describe("a fleet update of an agent harness across a gateway restart", () => {
  let harness: MultiCollectorHarness;
  let targetCommit: string;
  const clients: AgentIntegrationClient[] = [];
  const inboxes: DurableIntegrationInbox[] = [];

  beforeAll(async () => {
    harness = new MultiCollectorHarness();
    // The gateway attests the commit it runs only from a completed source
    // update record older than its own start, naming the checkout it runs in.
    targetCommit = execFileSync("git", ["-C", REPOSITORY_ROOT, "rev-parse", "HEAD^{commit}"], {
      encoding: "utf8",
    }).trim();
    writeFileSync(
      join(harness.gatewayConfigDir, "update-state.json"),
      JSON.stringify({
        version: 1,
        method: "source",
        rootDir: REPOSITORY_ROOT,
        phase: "complete",
        commit: targetCommit,
      }),
    );
    await new Promise((settle) => setTimeout(settle, 20));
    await harness.start();
  }, 180_000);

  afterAll(async () => {
    for (const client of clients) await client.stop();
    for (const inbox of inboxes) inbox.close();
    await harness?.destroy();
  });

  /** Pair an agent device and start the shipped plugin client for it. */
  async function startAgent(
    name: string,
    selfUpdater: HarnessSelfUpdater,
    token?: string,
  ): Promise<{ id: string; token: string; client: AgentIntegrationClient }> {
    let id = "";
    let deliveryToken = token ?? "";
    if (!token) {
      const paired = await harness.json<{ device: { id: string }; token: string }>(
        "/admin/devices",
        {
          method: "POST",
          body: JSON.stringify({ name, kind: "agent", scopes: ["subscriptions:receive"] }),
        },
      );
      id = paired.device.id;
      deliveryToken = paired.token;
    }
    const caPem = readFileSync(join(harness.gatewayConfigDir, "tls", "cert.pem"), "utf8");
    const inbox = new DurableIntegrationInbox(":memory:");
    inboxes.push(inbox);
    const client = new AgentIntegrationClient({
      gatewayUrl: harness.gatewayUrl,
      deliveryToken,
      tls: {
        caPem,
        leafFingerprintSha256: createHash("sha256")
          .update(new X509Certificate(caPem).raw)
          .digest("hex"),
      },
      capability: defaultIntegrationCapability("hermes"),
      inbox,
      starter: async () => ({ localRunId: "run-fictional", nativeSessionId: "session-fictional" }),
      selfUpdater,
      sourceCommit: OLD_COMMIT,
      reconnectInitialMs: 100,
      reconnectMaxMs: 500,
    });
    clients.push(client);
    client.start();
    await waitForCondition(async () => client.getState() === "ready", 15_000, `${name} to connect`);
    return { id, token: deliveryToken, client };
  }

  const rowOf = async (id: string): Promise<FleetRow> => {
    const plan = await harness.json<{ devices: FleetRow[] }>("/admin/fleet/update/plan", {
      method: "POST",
      body: JSON.stringify({ commit: targetCommit }),
    });
    const row = plan.devices.find((device) => device.id === id);
    if (!row) throw new Error(`device ${id} is not in the fleet plan`);
    return row;
  };

  const command = async (id: string): Promise<Array<{ state: string; detail?: string }>> =>
    (
      await harness.json<{ devices: Array<{ state: string; detail?: string }> }>(
        "/admin/fleet/update",
        { method: "POST", body: JSON.stringify({ deviceIds: [id], commit: targetCommit }) },
      )
    ).devices;

  test("a result that finished while the gateway was down settles the row on reconnect", async () => {
    const updater = heldUpdater();
    const agent = await startAgent("fictional-hermes-result", updater);
    expect(await command(agent.id)).toEqual([expect.objectContaining({ state: "dispatched" })]);
    await waitForCondition(async () => updater.runs === 1, 10_000, "the update to start");

    // The update ends while no gateway answers: the plugin has nowhere to send
    // its result, and keeps it for its next hello.
    await harness.restartGateway({
      whileStopped: async () => {
        await waitForCondition(
          async () => agent.client.getState() !== "ready",
          10_000,
          "the plugin to notice the gateway is gone",
        );
        updater.finish({ state: "failed", detail: "The hermes plugin refresh failed." });
      },
    });

    await waitForCondition(
      async () => (await rowOf(agent.id)).updateState === "failed",
      20_000,
      "the reconnect to record the result",
    );
    expect(await rowOf(agent.id)).toMatchObject({
      online: true,
      desiredVersion: `commit:${targetCommit}`,
      updateDetail: "The hermes plugin refresh failed.",
    });

    // Nothing is left under way, so the next fleet run commands it again.
    expect(await command(agent.id)).toEqual([expect.objectContaining({ state: "dispatched" })]);
    await waitForCondition(async () => updater.runs === 2, 10_000, "the second update to start");
    updater.finish({ state: "failed", detail: "Invented second failure." });
    await waitForCondition(
      async () => (await rowOf(agent.id)).updateDetail === "Invented second failure.",
      10_000,
      "the second result to land",
    );
  }, 120_000);

  test("an update still running across the restart is left to report on the new connection", async () => {
    const updater = heldUpdater();
    const agent = await startAgent("fictional-hermes-running", updater);
    expect(await command(agent.id)).toEqual([expect.objectContaining({ state: "dispatched" })]);
    await waitForCondition(async () => updater.runs === 1, 10_000, "the update to start");

    await harness.restartGateway();
    await waitForCondition(
      async () => (await rowOf(agent.id)).online,
      20_000,
      "the plugin to reconnect",
    );
    expect(await rowOf(agent.id)).toMatchObject({ updateState: "dispatched" });

    updater.finish({ state: "failed", detail: "Invented failure after the restart." });
    await waitForCondition(
      async () => (await rowOf(agent.id)).updateDetail === "Invented failure after the restart.",
      10_000,
      "the result to land on the new connection",
    );
  }, 120_000);

  test("a plugin that came back with no update running and no result is failed at once", async () => {
    const updater = heldUpdater();
    const agent = await startAgent("fictional-hermes-lost", updater);
    expect(await command(agent.id)).toEqual([expect.objectContaining({ state: "dispatched" })]);
    await waitForCondition(async () => updater.runs === 1, 10_000, "the update to start");

    // The harness process restarts while the gateway is down — a new plugin
    // instance, holding nothing of the update the old one was running.
    await harness.restartGateway({
      whileStopped: async () => {
        await agent.client.stop();
      },
    });
    await startAgent("fictional-hermes-lost", heldUpdater(), agent.token);

    await waitForCondition(
      async () => (await rowOf(agent.id)).updateState === "failed",
      20_000,
      "the reconnect to settle the row",
    );
    expect((await rowOf(agent.id)).updateDetail).toBe(
      `Reconnected without commit ${targetCommit.slice(0, 12)}, with no update to it running — the update did not land.`,
    );
  }, 120_000);
});
