// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Execute each end from its own checkout. Only the outbox and the two host
// runtimes are fixtures. No external agent, credentials or inference required.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createFakeOpenClawHost } from "../../test-fixtures/openclaw-host-fixture.mjs";

import { compareTags } from "../../upgrade-compat/cohort.mjs";
import { claude } from "./claude.mjs";

const [checkout, tag, sha, direction] = process.argv.slice(2);
const baseline = resolve(checkout);
const candidate = process.cwd();
assert.equal(
  execFileSync("git", ["-C", baseline, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  sha,
);
assert.equal(
  "v" +
    JSON.parse(readFileSync(join(baseline, "packages/agent-integration/package.json"), "utf8"))
      .version,
  tag,
);
assert.notEqual(baseline, candidate);

async function openclaw(plugin) {
  const src = join(plugin, "packages/agent-integration/src");
  const { registerOpenClawIntegration } = await import(join(src, "openclaw.ts"));
  const { AgentIntegrationClient } = await import(join(src, "client.ts"));
  const { DurableTranscriptIngestor } = await import(join(src, "ingestion.ts"));
  const stateDir = mkdtempSync(join(tmpdir(), "omnesis-watch-skew-"));
  const messages = [];
  const host = createFakeOpenClawHost({ runId: "run_fixture" });
  host.api.runtime.subagent.run = async ({ message }) => {
    messages.push(message);
    return { runId: "run_fixture" };
  };
  const { PinnedGatewayHttpClient } = await import(join(src, "http.ts"));
  const posts = [];
  PinnedGatewayHttpClient.prototype.postJson = async function (endpoint, body) {
    posts.push([endpoint, this.token, body]);
    return {};
  };
  host.api.runtime.subagent.getSessionMessages = async () => ({
    messages: [{ role: "assistant", content: "Filed the bulletin." }],
  });
  const clients = [];
  let reply;
  AgentIntegrationClient.prototype.start = function () {
    clients.push(this);
  };
  AgentIntegrationClient.prototype.stop = async () => {};
  DurableTranscriptIngestor.prototype.start = () => {};
  DurableTranscriptIngestor.prototype.stop = async () => {};
  mkdirSync(join(stateDir, "omnesis"), { mode: 0o700 });
  writeFileSync(
    join(stateDir, "omnesis/integration.json"),
    JSON.stringify({
      gatewayUrl: "http://127.0.0.1:1",
      deliveryToken: "omn_fictional_delivery",
      ingestionToken: "omn_fictional_ingestion",
      managementToken: "omn_fictional_management",
      oauth: {
        redirectUri: "http://127.0.0.1:48123/callback",
        clientInformation: { client_id: "client_fictional" },
        tokens: {
          access_token: "omn_fictional_agent",
          refresh_token: "refresh_fictional",
          token_type: "Bearer",
        },
      },
    }),
    { mode: 0o600 },
  );
  registerOpenClawIntegration(host.api);
  const [service] = host.services;
  await service.start({ stateDir, logger: host.logger });
  assert.equal(clients.length, 1);
  const [client] = clients;
  const socket = {
    send(raw) {
      reply = JSON.parse(raw);
    },
  };
  Object.assign(client, { socket, state: "ready", stopped: false });
  return {
    async send(frame) {
      await client.handleMessage(socket, JSON.stringify(frame));
      return { reply, messages, posts };
    },
    async close() {
      await service.stop();
      rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

function hermes(plugin) {
  const child = spawn(
    "python3",
    [
      "-B",
      join(import.meta.dirname, "hermes.py"),
      join(plugin, "packages/agent-integration/hermes/test_adapter.py"),
    ],
    { stdio: ["pipe", "pipe", "inherit"], timeout: 30000 },
  );
  const responses = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const exited = new Promise((resolve) => child.once("exit", resolve));
  return {
    async send(frame) {
      child.stdin.write(JSON.stringify(frame) + "\n");
      return JSON.parse((await responses.next()).value);
    },
    async close() {
      child.stdin.end();
      assert.equal(await exited, 0);
    },
  };
}

async function exercise(gateway, plugin, harness) {
  const { SubscriptionDeliveryService } = await import(
    join(gateway, "packages/gateway/src/subscriptions/delivery.ts")
  );
  const host = await (harness === "hermes" ? hermes(plugin) : openclaw(plugin));
  try {
    let count = 0;
    let reports = 0;
    for (const [version, report] of [
      [3, false],
      [4, true],
      [4, false],
    ]) {
      const id = crypto.randomUUID();
      const delivery = {
        integrationDeviceId: id,
        id: "sdel_" + id,
        firingId: "sfiring_" + id,
        subscriptionId: "sub_" + id,
        workflowId: "wf_fictional",
        phase: "prepare",
        reaction: {
          kind: "agent-workflow",
          instruction: "File a fictional bulletin.",
          bindings: { channel: "fictional-channel" },
        },
      };
      const frames = [];
      const results = [];
      const service = new SubscriptionDeliveryService({
        getDevice: () => ({
          kind: "agent",
          capabilities: {
            agentIntegration: {
              harness,
              deliveryProtocolMin: 3,
              deliveryProtocolMax: version,
              maxConcurrentRuns: 1,
            },
          },
        }),
        policyStore: { get: async () => ({ revision: "a" }), runIfRevision: (_, op) => op() },
        writeGate: {
          expireSubscriptions: async () => 0,
          reconcileSubscriptionsPolicy: async () => 0,
          claimSubscriptionDeliveries: async () => [delivery],
          createToken: async (_device, _scopes, label) => ({
            id: crypto.randomUUID(),
            token: "omn_" + label,
          }),
          issueSubscriptionFiringAnswerAuthority: async (authority) => ({
            outcome: "issued",
            authority,
          }),
          issueSubscriptionFiringOutcomeAuthority: async () => ({
            outcome: report ? "issued" : "inactive",
          }),
          revokeToken: async () => {},
          authorizeSubscriptionDeliveryCommit: async () => ({ outcome: "authorized" }),
          settleSubscriptionDelivery: async () => ({ outcome: "settled" }),
        },
        transport: {
          isConnected: () => true,
          sendCommand: async (_device, type, payload) => {
            const frame = { kind: "command", id: crypto.randomUUID(), type, payload };
            frames.push(frame);
            const result = await host.send(frame);
            results.push(result);
            return result.reply.result;
          },
        },
        log: { info() {}, warn() {} },
      });
      const outcome = await service.drainOnce();
      assert.deepEqual(
        frames.map((f) => f.type),
        ["subscription.prepare", "subscription.commit"],
      );
      assert.equal(frames[0].payload.protocolVersion, version);
      assert.equal(outcome.delivered, 1);
      for (const frame of frames) results.push(await host.send(frame));
      for (const [i, { reply }] of results.entries()) {
        assert.equal(reply.correlationId, frames[i % 2].id);
        assert.equal(reply.ok, true, JSON.stringify(reply.error));
        if (i % 2 === 1) assert.equal(reply.result.duplicate, i === 3);
      }
      const { messages, posts } = results.at(-1);
      assert.equal(messages.length, ++count);
      const message = messages.at(-1);
      assert.match(message, /File a fictional bulletin/);
      if (version === 4) assert.match(message, /fictional-channel/);
      assert.doesNotMatch(message, /omn_subscription/);
      if (report) reports++;
      assert.equal(posts.length, reports);
      if (report) {
        const { outcome } = frames[0].payload;
        assert.deepEqual(posts.at(-1), [
          outcome.endpoint,
          outcome.token,
          { status: "completed", report: "Filed the bulletin." },
        ]);
      }
    }
  } finally {
    await host.close();
  }
}
// Different OpenClaw SDKs use incompatible process-global worker registries.
// Each direction needs its own host, just as it has in a real installation.
if (direction === undefined) {
  for (const target of ["released-plugin", "candidate-plugin"]) {
    execFileSync(
      process.execPath,
      ["--import", "tsx", import.meta.filename, baseline, tag, sha, target],
      {
        stdio: "inherit",
      },
    );
  }
} else {
  assert.ok(direction === "released-plugin" || direction === "candidate-plugin");
  const [gateway, plugin] =
    direction === "released-plugin" ? [candidate, baseline] : [baseline, candidate];
  for (const harness of ["openclaw", "hermes"]) {
    await exercise(gateway, plugin, harness);
    process.stdout.write(
      `PASS ${gateway === candidate ? "candidate" : tag} gateway → ${plugin === candidate ? "candidate" : tag} ${harness} v3/v4, outcome unavailable, replay\n`,
    );
  }
  // MCP watches first shipped in 0.9.
  if (compareTags(tag, "v0.9.0") >= 0) {
    await claude(gateway, plugin);
    process.stdout.write(
      `PASS ${gateway === candidate ? "candidate" : tag} gateway → ${plugin === candidate ? "candidate" : tag} Claude ticket, SSE firing and replay\n`,
    );
  }
}
