// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import dns from "node:dns/promises";
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConfidentialInferenceError,
  LogLevel,
  setConfidentialChannelFactoryForTests,
  setLogLevel,
  summarizeTinfoilVerification,
  type ConfidentialChannel,
  type ConfidentialInferenceConfig,
} from "@omnesis/core";
import { InferenceRegistry } from "./registry.js";
import type { OmnesisConfig } from "@omnesis/config";
import type { LookupAddress } from "node:dns";

/**
 * A backend on Tinfoil's API: requests go through the verified, sealed
 * channel (a stand-in here; no test reaches Tinfoil), the backend's row
 * carries what was verified, and a failed verification makes it unreachable.
 */

beforeAll(() => setLogLevel(LogLevel.ERROR));
afterAll(() => setLogLevel(LogLevel.INFO));

let configDir: string;
let failVerification: string | undefined;
let channelsBuilt: ConfidentialInferenceConfig[];
let requests: { url: string; auth: string | null }[];
const originalFetch = globalThis.fetch;

const verifiedDoc = {
  steps: [{ layer: "provenance", status: "passed" }],
  verified_facts: {
    config_repo: "tinfoilsh/confidential-model-router",
    code_digest: "d".repeat(64),
    code_tag: "v9.9.9",
    enclave_measurement: { platform: "sev-snp", launch: "c".repeat(96) },
    crypto_material: [],
  },
  metadata: { verified_at: "2026-01-02T03:04:05.000Z", host: "router.enclave.example.com" },
};

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "omnesis-registry-confidential-"));
  failVerification = undefined;
  channelsBuilt = [];
  requests = [];
  vi.spyOn(dns, "lookup").mockImplementation((async () => [
    { address: "203.0.113.9", family: 4 },
  ]) as unknown as typeof dns.lookup);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, auth: request.headers.get("authorization") });
    return new Response(JSON.stringify({ data: [{ id: "nomic-embed-text" }, { id: "chat-1" }] }));
  }) as typeof fetch;
  setConfidentialChannelFactoryForTests((config, networkFetch) => {
    channelsBuilt.push(config);
    let verified = false;
    let error: string | undefined;
    const channel: ConfidentialChannel = {
      async ready() {
        if (failVerification) {
          error = failVerification;
          throw new ConfidentialInferenceError("tinfoil", failVerification);
        }
        verified = true;
        error = undefined;
      },
      async reverify() {
        verified = false;
        await this.ready();
      },
      async fetch(url, init) {
        await this.ready();
        const source = new URL(url);
        return networkFetch(`https://router.enclave.example.com${source.pathname}`, init);
      },
      attestation: () =>
        summarizeTinfoilVerification(
          verified ? verifiedDoc : undefined,
          "tinfoilsh/confidential-model-router",
          error,
        ),
    };
    return channel;
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setConfidentialChannelFactoryForTests(undefined);
  vi.restoreAllMocks();
  rmSync(configDir, { recursive: true, force: true });
});

function makeRegistry(): InferenceRegistry {
  return new InferenceRegistry({
    modelsDir: configDir,
    configDir,
    manifest: () => ({ version: 1, models: [] }),
    hasAnthropicApiKey: () => false,
  });
}

function tinfoilConfig(overrides: { allowRemoteInference?: boolean } = {}): OmnesisConfig {
  return {
    inference: {
      allowRemoteInference: overrides.allowRemoteInference ?? true,
      backends: {
        tinfoil: {
          type: "http",
          preset: "tinfoil",
          url: "https://inference.tinfoil.sh",
          apiKey: "tk-test",
        },
        plain: { type: "http", url: "http://127.0.0.1:18099" },
      },
      assignments: { embedder: "tinfoil/nomic-embed-text", agent: "plain/chat-1" },
      entailment: { promptStyle: "judge" },
    },
  };
}

describe("InferenceRegistry — confidential backends", () => {
  it("resolves a backend on Tinfoil's API as confidential, and others as not", async () => {
    const reg = makeRegistry();
    reg.loadConfig(tinfoilConfig());
    await reg.probeBackends();

    const embedder = reg.resolve("embedder");
    expect(embedder).toMatchObject({ kind: "http", confidential: { provider: "tinfoil" } });
    const agent = reg.resolve("agent");
    expect(agent.kind).toBe("http");
    expect(agent.kind === "http" && agent.confidential).toBeFalsy();
  });

  it("probes through the verified enclave with the backend's key and reports the evidence", async () => {
    const reg = makeRegistry();
    reg.loadConfig(tinfoilConfig());
    await reg.probeBackends();

    expect(requests).toContainEqual({
      url: "https://router.enclave.example.com/v1/models",
      auth: "Bearer tk-test",
    });
    expect(requests.some((r) => r.url.startsWith("https://inference.tinfoil.sh"))).toBe(false);
    const row = reg.getOverview().backends["tinfoil"];
    expect(row.status).toBe("ok");
    expect(row.confidential).toMatchObject({
      provider: "tinfoil",
      state: "verified",
      enclaveHost: "router.enclave.example.com",
      releaseTag: "v9.9.9",
    });
    expect(row.confidential).not.toHaveProperty("report");
    expect(reg.getOverview().backends["plain"].confidential).toBeUndefined();
  });

  it("makes the backend unreachable, and its roles unavailable, when verification fails", async () => {
    failVerification = "code measurement does not match the signed release";
    const reg = makeRegistry();
    reg.loadConfig(tinfoilConfig());
    await reg.probeBackends();

    const row = reg.getOverview().backends["tinfoil"];
    expect(row.status).toBe("unreachable");
    expect(row.reason).toMatch(/code measurement does not match/);
    expect(row.confidential).toMatchObject({ state: "failed" });
    expect(reg.resolve("embedder")).toMatchObject({ kind: "http", available: false });
    expect(requests.filter((r) => r.url.includes("enclave"))).toEqual([]);
  });

  it("contacts nothing, attestation included, while remote inference is off", async () => {
    const reg = makeRegistry();
    reg.loadConfig(tinfoilConfig({ allowRemoteInference: false }));
    await reg.probeBackends();

    expect(channelsBuilt).toEqual([]);
    expect(reg.getOverview().backends["tinfoil"]).toMatchObject({
      status: "unreachable",
      reasonCode: "remote_inference_disabled",
    });
    const fresh = await reg.backendAttestation("tinfoil", { fresh: true });
    expect(fresh).toMatchObject({ state: "failed" });
    expect(channelsBuilt).toEqual([]);
  });

  it("serves the full evidence and verifies again on request", async () => {
    const reg = makeRegistry();
    reg.loadConfig(tinfoilConfig());
    await reg.probeBackends();

    const current = await reg.backendAttestation("tinfoil");
    expect(current).toMatchObject({ state: "verified", report: verifiedDoc });

    failVerification = "enclave restarted with an unsigned image";
    const fresh = await reg.backendAttestation("tinfoil", { fresh: true });
    expect(fresh).toMatchObject({ state: "failed", error: /unsigned image/ });
    expect(reg.getOverview().backends["tinfoil"].status).toBe("unreachable");

    expect(await reg.backendAttestation("plain")).toBeUndefined();
    expect(await reg.backendAttestation("missing")).toBeUndefined();
  });

  it("seals decisions served by the same enclave, and ignores a decision API elsewhere", async () => {
    const reg = makeRegistry();
    const config = tinfoilConfig();
    config.inference!.backends!.tinfoil = {
      ...config.inference!.backends!.tinfoil!,
      decision: { url: "https://inference.tinfoil.sh/v1/decisions", protocol: "openai-decisions" },
    };
    config.inference!.backends!.elsewhere = {
      type: "http",
      preset: "tinfoil",
      url: "https://inference.tinfoil.sh",
      decision: { url: "https://decisions.example.com/v1/systemone" },
    };
    reg.loadConfig(config);
    await reg.probeBackends();
    expect(reg.getOverview().backends["tinfoil"].decision).toBeDefined();
    expect(reg.resolveValue("decision", "tinfoil/decision-small")).toMatchObject({
      kind: "decision",
      confidential: { provider: "tinfoil" },
    });
    // Tinfoil takes text input; the preset supplies it when the config does not.
    expect(reg.getDecisionEndpoint("tinfoil")).toMatchObject({
      confidential: { provider: "tinfoil" },
      inputFormat: "text",
    });
    expect(reg.getOverview().backends["elsewhere"].decision).toBeUndefined();
    expect(reg.resolveValue("decision", "elsewhere/decision-small").kind).not.toBe("decision");
  });

  it("re-probes when only the backend's confidential setting changes", async () => {
    const reg = makeRegistry();
    const config = tinfoilConfig();
    reg.loadConfig(config);
    await reg.probeBackends();
    const probe = vi.spyOn(reg, "probeBackends");

    const dedicated = structuredClone(config);
    dedicated.inference!.backends!.tinfoil = {
      ...dedicated.inference!.backends!.tinfoil!,
      confidential: {
        provider: "tinfoil",
        enclaveUrl: "https://dedicated.example.com",
        configRepo: "example-org/enclave-config",
      },
    };
    reg.loadConfig(dedicated);
    expect(probe).toHaveBeenCalledTimes(1);
    await probe.mock.results[0]!.value;
    expect(reg.resolve("embedder")).toMatchObject({
      confidential: { enclaveUrl: "https://dedicated.example.com" },
    });
  });
});
