// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tinfoil's channel adapter against a stand-in for the SDK's SecureClient: what it
 * is constructed with, where requests go, and how a failed verification
 * surfaces. No test reaches Tinfoil.
 */

const sdk = vi.hoisted(() => ({
  instances: [] as {
    options: Record<string, unknown>;
    fetchCalls: [string, RequestInit | undefined][];
    failWith?: Error;
    resets: number;
    readies: number;
  }[],
  failNext: undefined as Error | undefined,
}));

vi.mock("tinfoil", () => {
  class SecureClient {
    private readonly record: (typeof sdk.instances)[number];
    private verified = false;
    constructor(options: Record<string, unknown>) {
      this.record = { options, fetchCalls: [], resets: 0, readies: 0, failWith: sdk.failNext };
      sdk.failNext = undefined;
      sdk.instances.push(this.record);
    }
    async ready() {
      this.record.readies += 1;
      if (this.record.failWith) throw this.record.failWith;
      this.verified = true;
    }
    reset() {
      this.verified = false;
      this.record.resets += 1;
    }
    getVerificationDocument() {
      return {
        configRepo: "tinfoilsh/confidential-model-router",
        enclaveHost: this.verified ? "router.enclave.example.com" : "",
        securityVerified: this.verified,
        steps: {
          fetchDigest: { status: this.verified ? "success" : "pending" },
        },
      };
    }
    get fetch() {
      return async (url: string, init?: RequestInit) => {
        this.record.fetchCalls.push([url, init]);
        return new Response("sealed-ok");
      };
    }
  }
  return { SecureClient };
});

const { tinfoilChannelFactory, ConfidentialInferenceError } =
  await import("./confidential-inference.js");

beforeEach(() => {
  sdk.instances.length = 0;
  sdk.failNext = undefined;
});

describe("tinfoilChannelFactory", () => {
  it("builds an EHBP client on the given network fetch with a gateway cache secret", async () => {
    const networkFetch = vi.fn() as unknown as typeof fetch;
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, networkFetch);
    await channel.ready();
    const [{ options }] = sdk.instances;
    expect(options.transport).toBe("ehbp");
    expect(options.fetch).toBe(networkFetch);
    expect(options.userCacheSecret).toMatch(/^[0-9a-f]{64}$/);
    // The router is verified against its default repository.
    expect(options.enclaveURL).toBeUndefined();
    expect(options.configRepo).toBeUndefined();
  });

  it("names a dedicated enclave and its repository together", async () => {
    const channel = tinfoilChannelFactory(
      { provider: "tinfoil", enclaveUrl: "https://dedicated.example.com", configRepo: "ex/enc" },
      fetch,
    );
    await channel.ready();
    expect(sdk.instances[0].options).toMatchObject({
      enclaveURL: "https://dedicated.example.com",
      configRepo: "ex/enc",
    });
  });

  it("hands the SDK each request's path and query, for it to send to the enclave it verified", async () => {
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    const init = { method: "POST", body: "{}" };
    const response = await channel.fetch(
      "https://inference.tinfoil.sh/v1/embeddings?trace=1",
      init,
    );
    expect(await response.text()).toBe("sealed-ok");
    expect(sdk.instances[0].fetchCalls).toEqual([["/v1/embeddings?trace=1", init]]);
    expect(channel.attestation()).toMatchObject({
      state: "verified",
      enclaveHost: "router.enclave.example.com",
    });
  });

  it("turns a failed verification into a refusal that says nothing was sent", async () => {
    sdk.failNext = new Error("SEV-SNP report signature invalid");
    const channel = tinfoilChannelFactory({ provider: "tinfoil" }, fetch);
    const failure = await channel.fetch("https://inference.tinfoil.sh/v1/models").catch((e) => e);
    expect(failure).toBeInstanceOf(ConfidentialInferenceError);
    expect(String(failure.message)).toMatch(/nothing was sent: SEV-SNP report signature invalid/);
    expect(sdk.instances[0].fetchCalls).toHaveLength(0);
    const report = channel.attestation();
    expect(report).toMatchObject({ state: "failed", error: "SEV-SNP report signature invalid" });
    // The SDK's document has started over by now; its pending steps are not shown.
    expect(report.steps).toEqual({});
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
    const [record] = sdk.instances;
    expect(record.resets).toBe(1);
    expect(record.readies).toBe(2);
    expect(channel.attestation().state).toBe("verified");
  });
});
