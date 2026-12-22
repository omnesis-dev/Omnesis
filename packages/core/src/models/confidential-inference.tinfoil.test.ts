// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tinfoil's channel adapter against a stand-in for the SDK's HTTP clients:
 * which client it builds and with what, where requests go, and how
 * verification and its failures surface. No test reaches Tinfoil.
 */

interface ClientRecord {
  kind: "router" | "enclave";
  host?: string;
  trust?: unknown;
  options: { transport?: { kind: string; fetch?: unknown }; userCacheSecret?: string };
  fetchCalls: [string, RequestInit | undefined][];
  ensures: number;
  reverifies: number;
  /** Makes the next `reverify` fail, keeping or discarding the verification. */
  failReverify?: { error: Error; discards: boolean };
  /** Whether the verification requests are bound to has expired. */
  expired: boolean;
}

const sdk = vi.hoisted(() => ({
  clients: [] as ClientRecord[],
  /** Makes the next client's creation, which verifies, fail. */
  failNextCreate: undefined as Error | undefined,
}));

function reportJSON(host: string, verifiedAt: string) {
  return {
    schema_version: 1,
    steps: [
      { layer: "envelope", status: "passed" },
      { layer: "policy", status: "passed" },
    ],
    verified_facts: {
      config_repo: "tinfoilsh/confidential-model-router",
      code_digest: "d".repeat(64),
      code_tag: "v1.2.3",
      enclave_measurement: { platform: "sev-snp", launch: "c".repeat(96) },
      crypto_material: [],
    },
    metadata: { verified_at: verifiedAt, host },
  };
}

vi.mock("tinfoil", () => {
  class FakeClient {
    readonly baseURL: string;
    private verifications = 1;
    private current = true;
    private lastError: Error | undefined;
    constructor(
      private readonly record: ClientRecord,
      private readonly host: string,
    ) {
      this.baseURL = `https://${host}/`;
    }
    private report() {
      const verifiedAt = `2026-01-02T03:04:0${this.verifications}.000Z`;
      return { toJSON: () => reportJSON(this.host, verifiedAt) };
    }
    async ensureVerified() {
      this.record.ensures += 1;
      if (!this.current || this.record.expired) {
        this.verifications += 1;
        this.current = true;
        this.record.expired = false;
        this.lastError = undefined;
      }
    }
    async reverify() {
      this.record.reverifies += 1;
      const failure = this.record.failReverify;
      if (failure) {
        this.record.failReverify = undefined;
        this.lastError = failure.error;
        if (failure.discards) this.current = false;
        throw failure.error;
      }
      this.verifications += 1;
      this.current = true;
      this.lastError = undefined;
    }
    currentVerification() {
      return this.current && !this.record.expired ? this.report() : undefined;
    }
    lastVerificationAttempt() {
      return this.lastError ? { error: this.lastError } : { report: this.report() };
    }
    get fetch() {
      return async (url: URL | string, init?: RequestInit) => {
        this.record.fetchCalls.push([String(url), init]);
        return new Response("sealed-ok");
      };
    }
  }
  const create = async (
    record: Omit<ClientRecord, "fetchCalls" | "ensures" | "reverifies" | "expired">,
    host: string,
  ) => {
    const failure = sdk.failNextCreate;
    sdk.failNextCreate = undefined;
    if (failure) throw failure;
    const full: ClientRecord = {
      ...record,
      fetchCalls: [],
      ensures: 0,
      reverifies: 0,
      expired: false,
    };
    sdk.clients.push(full);
    return new FakeClient(full, host);
  };
  return {
    RouterHTTPClient: {
      create: (options: ClientRecord["options"]) =>
        create({ kind: "router", options }, "router.enclave.example.com"),
    },
    EnclaveHTTPClient: {
      create: (host: string, trust: unknown, options: ClientRecord["options"]) =>
        create({ kind: "enclave", host, trust, options }, host),
    },
  };
});

const { tinfoilChannelFactory, ConfidentialInferenceError } =
  await import("./confidential-inference.js");

/** An error shaped like the SDK's: the verifier's rejection, with its report, as the cause. */
function attestationError(message: string, failedLayer: string): Error {
  const rejection = Object.assign(new Error(`verification error: ${failedLayer}: ${message}`), {
    layer: failedLayer,
    report: {
      toJSON: () => ({
        schema_version: 1,
        steps: [
          { layer: "envelope", status: "passed" },
          { layer: failedLayer, status: "failed", message },
          { layer: "policy", status: "not_run" },
        ],
        partial_facts: {},
        metadata: { verified_at: "2026-01-02T03:04:05.000Z", host: "router.enclave.example.com" },
      }),
    },
  });
  return new Error(`attestation error: ${rejection.message}`, { cause: rejection });
}

beforeEach(() => {
  sdk.clients.length = 0;
  sdk.failNextCreate = undefined;
});

describe("tinfoilChannelFactory", () => {
  it("builds a router client that seals bodies over the given network fetch, with a gateway cache secret", async () => {
    const networkFetch = vi.fn() as unknown as typeof fetch;
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, networkFetch);
    expect(channel.attestation()).toMatchObject({ state: "pending", steps: {} });
    await channel.ready();
    const [client] = sdk.clients;
    expect(client.kind).toBe("router");
    expect(client.options.transport).toEqual({ kind: "ehbp", fetch: networkFetch });
    expect(client.options.userCacheSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(channel.attestation()).toMatchObject({
      state: "verified",
      enclaveHost: "router.enclave.example.com",
      releaseTag: "v1.2.3",
      steps: { envelope: { status: "success" }, policy: { status: "success" } },
    });
  });

  it("pins a dedicated enclave to its repository", async () => {
    const networkFetch = vi.fn() as unknown as typeof fetch;
    const channel = tinfoilChannelFactory(
      { provider: "tinfoil", enclaveUrl: "https://dedicated.example.com", configRepo: "ex/enc" },
      networkFetch,
    );
    await channel.ready();
    expect(sdk.clients[0]).toMatchObject({
      kind: "enclave",
      host: "dedicated.example.com",
      trust: { kind: "repoPin", repo: "ex/enc" },
      options: { transport: { kind: "ehbp", fetch: networkFetch } },
    });
    // The SDK adds a cache secret only on its router.
    expect(sdk.clients[0].options.userCacheSecret).toBeUndefined();
  });

  it("sends each request's path and query to the enclave the client verified", async () => {
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    const init = { method: "POST", body: "{}" };
    const response = await channel.fetch(
      "https://inference.tinfoil.sh/v1/embeddings?trace=1",
      init,
    );
    expect(await response.text()).toBe("sealed-ok");
    expect(sdk.clients[0].fetchCalls).toEqual([
      ["https://router.enclave.example.com/v1/embeddings?trace=1", init],
    ]);
  });

  it("verifies once for every request and lets the client decide when to verify again", async () => {
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    await channel.fetch("https://inference.tinfoil.sh/v1/models");
    await channel.fetch("https://inference.tinfoil.sh/v1/models");
    expect(sdk.clients).toHaveLength(1);
    expect(sdk.clients[0].ensures).toBe(1);
    expect(sdk.clients[0].reverifies).toBe(0);
  });

  it("turns a failed verification into a refusal that says nothing was sent, with the step that failed", async () => {
    sdk.failNextCreate = attestationError("SEV-SNP report signature invalid", "quote");
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    const failure = await channel.fetch("https://inference.tinfoil.sh/v1/models").catch((e) => e);
    expect(failure).toBeInstanceOf(ConfidentialInferenceError);
    expect(String(failure.message)).toMatch(/nothing was sent: .*SEV-SNP report signature invalid/);
    expect(sdk.clients).toHaveLength(0);
    const report = channel.attestation();
    expect(report).toMatchObject({
      state: "failed",
      error: "attestation error: verification error: quote: SEV-SNP report signature invalid",
      enclaveHost: "router.enclave.example.com",
    });
    // The step that never ran is not shown.
    expect(report.steps).toEqual({
      envelope: { status: "success" },
      quote: { status: "failed", error: "SEV-SNP report signature invalid" },
    });
    expect(report.verifiedAt).toBeUndefined();
  });

  it("verifies from scratch on the next request after a failure", async () => {
    sdk.failNextCreate = new Error("network error: fetch failed");
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    await expect(channel.ready()).rejects.toBeInstanceOf(ConfidentialInferenceError);
    expect(channel.attestation()).toMatchObject({
      state: "failed",
      error: "network error: fetch failed",
      steps: {},
    });
    await channel.ready();
    expect(sdk.clients).toHaveLength(1);
    expect(channel.attestation().state).toBe("verified");
  });

  it("stops a caller waiting on verification when its signal aborts", async () => {
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    const controller = new AbortController();
    controller.abort(new Error("deadline"));
    await expect(
      channel.fetch("https://inference.tinfoil.sh/v1/models", { signal: controller.signal }),
    ).rejects.toThrow("deadline");
  });

  it("re-verifies after the verification already under way, never alongside it", async () => {
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    const first = channel.ready();
    const again = channel.reverify();
    await Promise.all([first, again]);
    expect(sdk.clients).toHaveLength(1);
    expect(sdk.clients[0].reverifies).toBe(1);
    expect(channel.attestation()).toMatchObject({
      state: "verified",
      verifiedAt: "2026-01-02T03:04:02.000Z",
    });
  });

  it("does not verify a second time when asked to re-verify before the first verification", async () => {
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    await channel.reverify();
    expect(sdk.clients).toHaveLength(1);
    expect(sdk.clients[0].reverifies).toBe(0);
  });

  it("stays verified when a re-verification fails without discarding the verification in use", async () => {
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    await channel.ready();
    sdk.clients[0].failReverify = { error: new Error("network error: timed out"), discards: false };
    await expect(channel.reverify()).rejects.toBeInstanceOf(ConfidentialInferenceError);
    expect(channel.attestation()).toMatchObject({
      state: "verified",
      verifiedAt: "2026-01-02T03:04:01.000Z",
    });
  });

  it("reports a re-verification the enclave fails, then recovers on the next request", async () => {
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    await channel.ready();
    sdk.clients[0].failReverify = {
      error: attestationError("measurement mismatch", "policy"),
      discards: true,
    };
    await expect(channel.reverify()).rejects.toBeInstanceOf(ConfidentialInferenceError);
    expect(channel.attestation()).toMatchObject({
      state: "failed",
      steps: { policy: { status: "failed", error: "measurement mismatch" } },
    });
    await channel.fetch("https://inference.tinfoil.sh/v1/models");
    expect(channel.attestation().state).toBe("verified");
  });

  it("still shows the last verification after it expires, until the client verifies again", async () => {
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    await channel.ready();
    sdk.clients[0].expired = true;
    expect(channel.attestation()).toMatchObject({
      state: "verified",
      verifiedAt: "2026-01-02T03:04:01.000Z",
    });
    await channel.fetch("https://inference.tinfoil.sh/v1/models");
    expect(channel.attestation()).toMatchObject({
      state: "verified",
      verifiedAt: "2026-01-02T03:04:02.000Z",
    });
  });
});
