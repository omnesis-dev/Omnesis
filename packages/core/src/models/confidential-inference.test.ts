// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConfidentialInferenceError,
  confidentialAttestation,
  confidentialSignature,
  sameConfidentialConfig,
  setConfidentialChannelFactoryForTests,
  summarizeTinfoilVerification,
  untilAborted,
  verifyConfidentialChannel,
  type ConfidentialAttestationReport,
  type ConfidentialChannel,
  type ConfidentialInferenceConfig,
} from "./confidential-inference.js";
import {
  fetchWithInferenceUrlPolicy,
  InferenceUrlPolicyError,
  sealedRequestFetch,
} from "./inference-url-policy.js";
import { backendConfidential } from "./provider-presets.js";
import type { LookupAddress } from "node:dns";

const TINFOIL: ConfidentialInferenceConfig = { provider: "tinfoil" };
const publicLookup = async (): Promise<LookupAddress[]> => [{ address: "203.0.113.7", family: 4 }];

const verifiedDoc = {
  schema_version: 1,
  steps: [
    { layer: "envelope", status: "passed" },
    { layer: "provenance", status: "passed" },
    { layer: "quote", status: "passed" },
    { layer: "policy", status: "passed" },
  ],
  verified_facts: {
    config_repo: "tinfoilsh/confidential-model-router",
    code_digest: "d".repeat(64),
    code_tag: "v1.2.3",
    code_measurement: { platform: "sev-snp", launch: "c".repeat(96) },
    enclave_measurement: { platform: "sev-snp", launch: "c".repeat(96) },
    crypto_material: [
      { id: "tls", format: "https://tinfoil.sh/key/spki-fp-sha256/v1", data: "a".repeat(64) },
      { id: "hpke", format: "https://tinfoil.sh/key/x25519-hpke/v1", data: "b".repeat(64) },
    ],
  },
  metadata: {
    verified_at: "2026-01-02T03:04:05.000Z",
    verifier: { name: "@tinfoilsh/verifier", version: "2.1.0" },
    host: "enclave.example.com",
  },
};

/** The report of a verification whose policy step rejected the document. */
const rejectedDoc = {
  schema_version: 1,
  steps: [
    { layer: "envelope", status: "passed" },
    { layer: "provenance", status: "passed" },
    { layer: "quote", status: "passed" },
    { layer: "policy", status: "failed", message: "measurement mismatch" },
    { layer: "later", status: "not_run" },
  ],
  partial_facts: { expected: { config_repo: "tinfoilsh/confidential-model-router" } },
  metadata: { verified_at: "2026-01-02T03:04:05.000Z", host: "enclave.example.com" },
};

/**
 * A channel standing in for a provider: it "verifies" by flipping a flag,
 * moves each request to its enclave origin, and sends it through the
 * network fetch it was built with — the seam the real provider uses.
 */
function fakeChannels(opts: { failVerification?: string } = {}) {
  const built: { config: ConfidentialInferenceConfig; channel: ConfidentialChannel }[] = [];
  setConfidentialChannelFactoryForTests((config, networkFetch) => {
    let verified = false;
    const channel: ConfidentialChannel = {
      async ready() {
        if (opts.failVerification) {
          throw new ConfidentialInferenceError("tinfoil", opts.failVerification);
        }
        verified = true;
      },
      async reverify() {
        verified = false;
        await this.ready();
      },
      async fetch(url, init) {
        await this.ready();
        const source = new URL(url);
        return networkFetch(
          new Request(`https://enclave.example.com${source.pathname}${source.search}`, {
            ...init,
            ...(init?.body ? { duplex: "half" } : {}),
          } as RequestInit),
        );
      },
      attestation(): ConfidentialAttestationReport {
        return summarizeTinfoilVerification(
          verified ? verifiedDoc : undefined,
          verifiedDoc.verified_facts.config_repo,
          opts.failVerification,
        );
      },
    };
    built.push({ config, channel });
    return channel;
  });
  return built;
}

afterEach(() => setConfidentialChannelFactoryForTests(undefined));

describe("summarizeTinfoilVerification", () => {
  it("reports a fully verified enclave with its evidence", () => {
    const summary = summarizeTinfoilVerification(verifiedDoc, "fallback/repo");
    expect(summary).toMatchObject({
      provider: "tinfoil",
      state: "verified",
      enclaveHost: "enclave.example.com",
      configRepo: "tinfoilsh/confidential-model-router",
      releaseTag: "v1.2.3",
      releaseDigest: "d".repeat(64),
      codeFingerprint: "c".repeat(96),
      enclaveFingerprint: "c".repeat(96),
      tlsPublicKey: "a".repeat(64),
      hpkePublicKey: "b".repeat(64),
      verifiedAt: "2026-01-02T03:04:05.000Z",
      verifier: { name: "@tinfoilsh/verifier", version: "2.1.0" },
    });
    expect(summary.steps).toEqual({
      envelope: { status: "success" },
      provenance: { status: "success" },
      quote: { status: "success" },
      policy: { status: "success" },
    });
    expect(summary.error).toBeUndefined();
    expect(summary.report).toBe(verifiedDoc);
  });

  it("joins a TDX measurement's registers in order", () => {
    const summary = summarizeTinfoilVerification(
      {
        ...verifiedDoc,
        verified_facts: {
          ...verifiedDoc.verified_facts,
          code_measurement: undefined,
          enclave_measurement: { platform: "tdx", mrtd: "aa", rtmr0: "bb", rtmr1: "cc" },
        },
      },
      "fallback/repo",
    );
    expect(summary.enclaveFingerprint).toBe("aa:bb:cc");
    expect(summary.codeFingerprint).toBeUndefined();
  });

  it("reports the failing step's reason and no verification time when a check fails", () => {
    const summary = summarizeTinfoilVerification(rejectedDoc, "fallback/repo");
    expect(summary.state).toBe("failed");
    expect(summary.error).toBe("measurement mismatch");
    expect(summary.verifiedAt).toBeUndefined();
    expect(summary.configRepo).toBe("tinfoilsh/confidential-model-router");
    // A step that never ran is left out.
    expect(summary.steps).toEqual({
      envelope: { status: "success" },
      provenance: { status: "success" },
      quote: { status: "success" },
      policy: { status: "failed", error: "measurement mismatch" },
    });
  });

  it("is pending before any check has run, and failed with the reason after an error", () => {
    expect(summarizeTinfoilVerification(undefined, "a/b")).toMatchObject({
      state: "pending",
      configRepo: "a/b",
      steps: {},
    });
    expect(summarizeTinfoilVerification(undefined, "a/b", "network down")).toMatchObject({
      state: "failed",
      error: "network down",
    });
  });

  it("does not call an enclave verified when the latest attempt failed", () => {
    const summary = summarizeTinfoilVerification(verifiedDoc, "a/b", "enclave keys rotated");
    expect(summary).toMatchObject({ state: "failed", error: "enclave keys rotated" });
    expect(summary.verifiedAt).toBeUndefined();
    expect(summary.hpkePublicKey).toBeUndefined();
  });
});

describe("fetchWithInferenceUrlPolicy on a confidential backend", () => {
  it("sends the request to the verified enclave through the caller's network fetch", async () => {
    const built = fakeChannels();
    const seen: { url: string; body: string; auth: string | null }[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      seen.push({
        url: request.url,
        body: await request.text(),
        auth: request.headers.get("authorization"),
      });
      return new Response('{"ok":true}', { status: 200 });
    });

    const response = await fetchWithInferenceUrlPolicy(
      "https://inference.example.com/v1/chat/completions?x=1",
      { method: "POST", headers: { Authorization: "Bearer k" }, body: '{"model":"m"}' },
      { allowRemoteInference: true, lookup: publicLookup, fetchFn, confidential: TINFOIL },
    );

    expect(await response.json()).toEqual({ ok: true });
    expect(built).toHaveLength(1);
    expect(seen).toEqual([
      {
        url: "https://enclave.example.com/v1/chat/completions?x=1",
        body: '{"model":"m"}',
        auth: "Bearer k",
      },
    ]);
  });

  it("refuses before verifying when remote inference is off, even on a loopback address", async () => {
    const built = fakeChannels();
    for (const url of [
      "https://inference.example.com/v1/models",
      "http://127.0.0.1:8080/v1/models",
    ]) {
      const refusal = await fetchWithInferenceUrlPolicy(
        url,
        {},
        { allowRemoteInference: false, lookup: publicLookup, confidential: TINFOIL },
      ).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(InferenceUrlPolicyError);
      expect((refusal as InferenceUrlPolicyError).code).toBe("remote_inference_disabled");
    }
    expect(built).toHaveLength(0);
  });

  it("sends nothing when the enclave fails verification", async () => {
    fakeChannels({ failVerification: "measurement mismatch" });
    const fetchFn = vi.fn(async () => new Response("{}"));
    await expect(
      fetchWithInferenceUrlPolicy(
        "https://inference.example.com/v1/embeddings",
        { method: "POST", body: "{}" },
        { allowRemoteInference: true, lookup: publicLookup, fetchFn, confidential: TINFOIL },
      ),
    ).rejects.toBeInstanceOf(ConfidentialInferenceError);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("shares one channel per enclave while each caller keeps its own network fetch", async () => {
    const built = fakeChannels();
    const first = vi.fn(async () => new Response("first"));
    const second = vi.fn(async () => new Response("second"));
    const policy = { allowRemoteInference: true, lookup: publicLookup, confidential: TINFOIL };

    const [a, b] = await Promise.all([
      fetchWithInferenceUrlPolicy(
        "https://inference.example.com/v1/a",
        {},
        {
          ...policy,
          fetchFn: first,
        },
      ),
      fetchWithInferenceUrlPolicy(
        "https://inference.example.com/v1/b",
        {},
        {
          ...policy,
          fetchFn: second,
        },
      ),
    ]);

    expect(await a.text()).toBe("first");
    expect(await b.text()).toBe("second");
    expect(built).toHaveLength(1);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("gives a different enclave its own channel", async () => {
    const built = fakeChannels();
    const policy = {
      allowRemoteInference: true,
      lookup: publicLookup,
      fetchFn: async () => new Response("{}"),
    };
    await fetchWithInferenceUrlPolicy(
      "https://inference.example.com/v1/models",
      {},
      {
        ...policy,
        confidential: TINFOIL,
      },
    );
    await fetchWithInferenceUrlPolicy(
      "https://inference.example.com/v1/models",
      {},
      {
        ...policy,
        confidential: {
          provider: "tinfoil",
          enclaveUrl: "https://dedicated.example.com",
          configRepo: "example/enclave",
        },
      },
    );
    expect(built.map((b) => b.config.enclaveUrl)).toEqual([
      undefined,
      "https://dedicated.example.com",
    ]);
  });
});

describe("verifyConfidentialChannel", () => {
  it("returns the evidence of a verified enclave", async () => {
    fakeChannels();
    const report = await verifyConfidentialChannel(TINFOIL, fetch);
    expect(report.state).toBe("verified");
    expect(confidentialAttestation(TINFOIL).state).toBe("verified");
  });

  it("stops waiting for a verification when the caller aborts, without failing others", async () => {
    let finish: () => void = () => {};
    setConfidentialChannelFactoryForTests(() => ({
      ready: (signal) =>
        untilAborted(
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
          signal,
        ),
      reverify: async () => {},
      async fetch(_url, init) {
        await this.ready(init?.signal);
        return new Response("late");
      },
      attestation: () => summarizeTinfoilVerification(undefined, "a/b"),
    }));
    const controller = new AbortController();
    const request = fetchWithInferenceUrlPolicy(
      "https://inference.example.com/v1/models",
      { signal: controller.signal },
      { allowRemoteInference: true, lookup: publicLookup, confidential: TINFOIL },
    );
    controller.abort(new Error("caller gave up"));
    await expect(request).rejects.toThrow("caller gave up");
    finish();
  });

  it("returns a failed report instead of throwing", async () => {
    fakeChannels({ failVerification: "bad certificate" });
    const report = await verifyConfidentialChannel(TINFOIL, fetch, { fresh: true });
    expect(report).toMatchObject({ state: "failed", error: "bad certificate" });
  });
});

describe("sealedRequestFetch", () => {
  it("forwards a Request's method, headers and body under the policy", async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      return new Response(
        JSON.stringify({
          url: request.url,
          method: request.method,
          type: request.headers.get("content-type"),
          body: await request.text(),
        }),
      );
    });
    const send = sealedRequestFetch({ allowRemoteInference: true, lookup: publicLookup, fetchFn });
    const response = await send(
      new Request("https://enclave.example.com/v1/x", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: "sealed-bytes",
      }),
    );
    expect(await response.json()).toEqual({
      url: "https://enclave.example.com/v1/x",
      method: "POST",
      type: "application/octet-stream",
      body: "sealed-bytes",
    });
  });

  it("applies the remote-inference opt-in to the sealed request", async () => {
    const send = sealedRequestFetch({ allowRemoteInference: false, lookup: publicLookup });
    await expect(send("https://enclave.example.com/v1/x")).rejects.toBeInstanceOf(
      InferenceUrlPolicyError,
    );
  });
});

describe("backendConfidential", () => {
  it("makes every backend reaching Tinfoil confidential, whatever its scheme, port or path", () => {
    for (const url of [
      "https://inference.tinfoil.sh",
      "https://inference.tinfoil.sh/v1/",
      "http://inference.tinfoil.sh",
      "https://inference.tinfoil.sh.",
      "https://INFERENCE.TINFOIL.SH:443/v1",
      "https://router-7.tinfoil.sh",
      "https://tinfoil.sh",
    ]) {
      expect(backendConfidential({ url }), url).toEqual(TINFOIL);
    }
  });

  it("makes a backend made from the Tinfoil preset confidential wherever its URL points", () => {
    expect(backendConfidential({ preset: "tinfoil", url: "http://127.0.0.1:9000" })).toEqual(
      TINFOIL,
    );
  });

  it("does not mistake look-alike domains for Tinfoil", () => {
    for (const url of [
      "https://eviltinfoil.sh",
      "https://inference.tinfoil.sh.example.com",
      "https://tinfoil.sh.example.com",
    ]) {
      expect(backendConfidential({ url }), url).toBeUndefined();
    }
  });

  it("leaves other providers alone and keeps an explicit setting", () => {
    expect(backendConfidential({ url: "https://api.openai.com" })).toBeUndefined();
    expect(backendConfidential({ url: "not a url" })).toBeUndefined();
    expect(backendConfidential({})).toBeUndefined();
    const dedicated: ConfidentialInferenceConfig = {
      provider: "tinfoil",
      enclaveUrl: "https://dedicated.example.com",
      configRepo: "example/enclave",
    };
    expect(backendConfidential({ url: "http://127.0.0.1:8080", confidential: dedicated })).toEqual(
      dedicated,
    );
  });
});

describe("confidential config identity", () => {
  it("compares and fingerprints by provider, enclave and repository", () => {
    const dedicated: ConfidentialInferenceConfig = {
      provider: "tinfoil",
      enclaveUrl: "https://dedicated.example.com",
      configRepo: "example/enclave",
    };
    expect(sameConfidentialConfig(TINFOIL, { provider: "tinfoil" })).toBe(true);
    expect(sameConfidentialConfig(TINFOIL, dedicated)).toBe(false);
    expect(sameConfidentialConfig(undefined, undefined)).toBe(true);
    expect(sameConfidentialConfig(TINFOIL, undefined)).toBe(false);
    expect(confidentialSignature(undefined)).toBe("");
    expect(confidentialSignature(TINFOIL)).not.toBe(confidentialSignature(dedicated));
  });
});
