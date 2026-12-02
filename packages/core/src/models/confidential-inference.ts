// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Confidential inference: requests to a backend that runs its models inside
 * attested hardware enclaves, sent only after the gateway has verified the
 * enclave and sealed so that only that enclave can read them.
 *
 * Tinfoil is the provider. Before the first request, its SDK fetches the
 * router enclave's attestation, checks the AMD SEV-SNP report against AMD's
 * certificate chain, checks the code measurement against the signed release
 * of the router's public source repository (Sigstore), and checks that the
 * enclave's TLS and HPKE keys are the ones the hardware attested. Every
 * request body is then encrypted to the attested HPKE key (EHBP), so neither
 * Tinfoil's network nor anything outside the enclave sees prompts, document
 * text, images or audio, and every response body is decrypted here. A request
 * is never sent unsealed: when verification fails, the request fails.
 *
 * The encrypted request still travels through {@link fetchWithInferenceUrlPolicy}
 * underneath the encryption, so the remote-inference opt-in, the address
 * checks and the redirect rules apply to it exactly as to any other backend.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

/** Providers whose enclaves Omnesis can verify. */
export type ConfidentialProvider = "tinfoil";

/**
 * How a backend's requests are verified and sealed. Set on a backend in
 * `inference.backends.<key>.confidential`, or implied by a confidential
 * provider preset (every backend that reaches Tinfoil's API is confidential).
 */
export interface ConfidentialInferenceConfig {
  provider: ConfidentialProvider;
  /**
   * A specific enclave (`https://` origin) instead of the provider's router,
   * for example a self-hosted or dedicated deployment. Requires `configRepo`.
   */
  enclaveUrl?: string;
  /**
   * The GitHub repository (`owner/name`) whose signed releases the enclave's
   * code measurement must match. Required with `enclaveUrl`; the provider's
   * router repository otherwise.
   */
  configRepo?: string;
}

/** One step of an enclave verification and how it ended. */
export interface ConfidentialVerificationStep {
  status: "pending" | "success" | "failed" | "skipped";
  error?: string;
}

/**
 * What the gateway verified about a confidential backend's enclave, in the
 * form the portal, the apps and the CLI show. `report` is the provider's own
 * verification document, unchanged, for an operator who wants to keep or
 * re-check the evidence.
 */
export interface ConfidentialAttestation {
  provider: ConfidentialProvider;
  /** `verified` when every check passed; `failed` when one did; `pending` before the first check. */
  state: "pending" | "verified" | "failed";
  /** The enclave every request goes to. */
  enclaveHost?: string;
  /** The repository whose signed release the enclave's code was matched against. */
  configRepo: string;
  /** That release's tag, when the provider names it. */
  releaseTag?: string;
  /** The signed release's digest. */
  releaseDigest?: string;
  /** Fingerprint of the code measurement the release promises. */
  codeFingerprint?: string;
  /** Fingerprint of the measurement the enclave's hardware reported. */
  enclaveFingerprint?: string;
  /** Fingerprint of the enclave's attested TLS key. */
  tlsPublicKey?: string;
  /** The enclave's attested key that every request body is encrypted to. */
  hpkePublicKey?: string;
  /** When this gateway completed the check (this machine's clock). */
  verifiedAt?: string;
  /** Each check and its outcome, in the order they run. */
  steps: Record<string, ConfidentialVerificationStep>;
  /** Why the check failed, when it did. */
  error?: string;
  /** The verifier that ran the checks. */
  verifier?: { name: string; version: string };
}

/** The full evidence: the summary plus the provider's verification document. */
export interface ConfidentialAttestationReport extends ConfidentialAttestation {
  report: unknown;
}

/** A request to a confidential backend was refused because its enclave could not be verified. */
export class ConfidentialInferenceError extends Error {
  constructor(
    public readonly provider: ConfidentialProvider,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "ConfidentialInferenceError";
  }
}

/**
 * A verified, sealed channel to one enclave. `fetch` takes the URL a request
 * would have had on the backend's own base URL; only its path and query are
 * kept, sent to the verified enclave. The channel's provider sends each
 * sealed request through the network fetch it was built with.
 */
export interface ConfidentialChannel {
  /**
   * Verify the enclave, once; concurrent callers share one verification.
   * Throws when verification fails. `signal` abandons the wait, not the
   * verification other callers share.
   */
  ready(signal?: AbortSignal | null): Promise<void>;
  /** Verify the enclave again, after any verification already under way. */
  reverify(): Promise<void>;
  fetch(url: string, init?: RequestInit): Promise<Response>;
  attestation(): ConfidentialAttestationReport;
}

/** `promise`, or a rejection as soon as `signal` aborts. */
export function untilAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal | null | undefined,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Builds a channel. `networkFetch` carries the sealed requests; the provider's
 * attestation lookups use their own requests.
 */
export type ConfidentialChannelFactory = (
  config: ConfidentialInferenceConfig,
  networkFetch: typeof fetch,
) => ConfidentialChannel;

/** The repository Tinfoil's router is built from, verified when no other is configured. */
export const TINFOIL_ROUTER_REPO = "tinfoilsh/confidential-model-router";

/**
 * Tinfoil's prompt cache is scoped by a secret sent inside the sealed body.
 * One secret per gateway process keeps this owner's cached prefixes their
 * own without the SDK writing a secret file under the service account's home.
 */
const processCacheSecret = randomBytes(32).toString("hex");

interface TinfoilVerificationDocument {
  configRepo?: string;
  enclaveHost?: string;
  releaseTag?: string;
  releaseDigest?: string;
  codeFingerprint?: string;
  enclaveFingerprint?: string;
  tlsPublicKey?: string;
  hpkePublicKey?: string;
  securityVerified?: boolean;
  verifiedAt?: string;
  verifier?: { name: string; version: string };
  steps?: Record<string, ConfidentialVerificationStep | undefined>;
}

/** Project Tinfoil's verification document into the shared summary. */
export function summarizeTinfoilVerification(
  doc: TinfoilVerificationDocument,
  configRepo: string,
  error?: string,
): ConfidentialAttestationReport {
  const steps: Record<string, ConfidentialVerificationStep> = {};
  for (const [name, step] of Object.entries(doc.steps ?? {})) {
    if (step) steps[name] = { status: step.status, ...(step.error ? { error: step.error } : {}) };
  }
  const failedStep = Object.values(steps).find((step) => step.status === "failed");
  const state: ConfidentialAttestation["state"] =
    doc.securityVerified === true ? "verified" : error || failedStep ? "failed" : "pending";
  // After a failure the SDK starts its document over, so steps still pending
  // there say nothing about the failed run; the error carries what failed.
  if (state === "failed") {
    for (const [name, step] of Object.entries(steps)) {
      if (step.status === "pending") delete steps[name];
    }
  }
  const failure = error ?? failedStep?.error;
  const text = (value: string | undefined) => (value ? value : undefined);
  return {
    provider: "tinfoil",
    state,
    configRepo: doc.configRepo || configRepo,
    ...(text(doc.enclaveHost) ? { enclaveHost: doc.enclaveHost } : {}),
    ...(text(doc.releaseTag) ? { releaseTag: doc.releaseTag } : {}),
    ...(text(doc.releaseDigest) ? { releaseDigest: doc.releaseDigest } : {}),
    ...(text(doc.codeFingerprint) ? { codeFingerprint: doc.codeFingerprint } : {}),
    ...(text(doc.enclaveFingerprint) ? { enclaveFingerprint: doc.enclaveFingerprint } : {}),
    ...(text(doc.tlsPublicKey) ? { tlsPublicKey: doc.tlsPublicKey } : {}),
    ...(text(doc.hpkePublicKey) ? { hpkePublicKey: doc.hpkePublicKey } : {}),
    ...(state === "verified" && doc.verifiedAt ? { verifiedAt: doc.verifiedAt } : {}),
    ...(doc.verifier ? { verifier: doc.verifier } : {}),
    ...(state !== "verified" && failure ? { error: failure } : {}),
    steps,
    report: doc,
  };
}

interface TinfoilSecureClient {
  ready(): Promise<void>;
  reset(): void;
  getVerificationDocument(): TinfoilVerificationDocument;
  readonly fetch: typeof fetch;
}

type TinfoilModule = {
  SecureClient: new (options: {
    enclaveURL?: string;
    configRepo?: string;
    transport?: "ehbp" | "tls";
    fetch?: typeof fetch;
    userCacheSecret?: string;
  }) => TinfoilSecureClient;
};

let tinfoilModule: Promise<TinfoilModule> | undefined;

function loadTinfoil(): Promise<TinfoilModule> {
  // Loaded on first use: a gateway with no confidential backend never pays
  // for the SDK and its verifier. A failed load is tried again next time.
  tinfoilModule ??= (import("tinfoil") as unknown as Promise<TinfoilModule>).catch((err) => {
    tinfoilModule = undefined;
    throw err;
  });
  return tinfoilModule;
}

/** The channel to Tinfoil, built on its SDK's attested, body-encrypting fetch. */
export const tinfoilChannelFactory: ConfidentialChannelFactory = (config, networkFetch) => {
  const configRepo = config.configRepo ?? TINFOIL_ROUTER_REPO;
  let client: TinfoilSecureClient | undefined;
  let lastError: string | undefined;

  const getClient = async (): Promise<TinfoilSecureClient> => {
    if (client) return client;
    const { SecureClient } = await loadTinfoil();
    client = new SecureClient({
      ...(config.enclaveUrl ? { enclaveURL: config.enclaveUrl, configRepo } : {}),
      transport: "ehbp",
      fetch: networkFetch,
      userCacheSecret: processCacheSecret,
    });
    return client;
  };

  // The verification under way, shared by every caller and awaited before
  // verifying again, so two verifications never interleave on one client.
  let verifying: Promise<void> | undefined;
  const verify = (): Promise<void> => {
    verifying ??= (async () => {
      try {
        const c = await getClient();
        await c.ready();
        lastError = undefined;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        throw new ConfidentialInferenceError(
          "tinfoil",
          `Tinfoil enclave verification failed, so nothing was sent: ${lastError}`,
          { cause: err },
        );
      } finally {
        verifying = undefined;
      }
    })();
    return verifying;
  };

  return {
    ready(signal) {
      return untilAborted(verify(), signal);
    },
    async reverify() {
      await verifying?.catch(() => {});
      client?.reset();
      await verify();
    },
    async fetch(url, init) {
      await this.ready(init?.signal);
      // A path, not an absolute URL: the SDK resolves it against the enclave
      // it verified, including one it moves to after re-verifying when the
      // enclave's keys rotate mid-request.
      const source = new URL(url);
      return client!.fetch(`${source.pathname}${source.search}`, init);
    },
    attestation() {
      const doc: TinfoilVerificationDocument = client?.getVerificationDocument() ?? {
        configRepo,
        steps: {},
      };
      return summarizeTinfoilVerification(doc, configRepo, lastError);
    },
  };
};

const CHANNEL_FACTORIES: Record<ConfidentialProvider, ConfidentialChannelFactory> = {
  tinfoil: tinfoilChannelFactory,
};

let factoryOverride: ConfidentialChannelFactory | undefined;

/**
 * Replace the provider channels for tests, which must never reach a real
 * provider. Pass `undefined` to restore them.
 */
export function setConfidentialChannelFactoryForTests(
  factory: ConfidentialChannelFactory | undefined,
): void {
  factoryOverride = factory;
  channels.clear();
}

const channels = new Map<string, ConfidentialChannel>();

/**
 * The network fetch of the request being sealed. A channel is shared by every
 * caller reaching its enclave, but each caller keeps its own network fetch
 * (its remote-inference setting, its deadline behaviour), so the channel's
 * provider reads the current one from here.
 */
const currentNetworkFetch = new AsyncLocalStorage<typeof fetch>();

const sharedNetworkFetch: typeof fetch = (input, init) => {
  const send = currentNetworkFetch.getStore();
  if (!send) {
    // Only requests started by fetchConfidentially reach here with a body;
    // anything else must not go out on a confidential channel.
    return Promise.reject(
      new ConfidentialInferenceError("tinfoil", "Confidential request sent outside a channel call"),
    );
  }
  return send(input, init);
};

function channelKey(config: ConfidentialInferenceConfig): string {
  return JSON.stringify([config.provider, config.enclaveUrl ?? "", config.configRepo ?? ""]);
}

/**
 * The process-wide channel for a confidential config: one verification serves
 * every role and request that reaches the same enclave.
 */
export function confidentialChannel(config: ConfidentialInferenceConfig): ConfidentialChannel {
  const key = channelKey(config);
  let channel = channels.get(key);
  if (!channel) {
    const factory = factoryOverride ?? CHANNEL_FACTORIES[config.provider];
    channel = factory(config, sharedNetworkFetch);
    channels.set(key, channel);
  }
  return channel;
}

/**
 * Send one request on a confidential channel: verify the enclave if it has
 * not been verified yet, seal the body to it, and send the sealed request
 * through `networkFetch`.
 */
export function fetchConfidentially(
  config: ConfidentialInferenceConfig,
  url: string,
  init: RequestInit,
  networkFetch: typeof fetch,
): Promise<Response> {
  const channel = confidentialChannel(config);
  return currentNetworkFetch.run(networkFetch, () => channel.fetch(url, init));
}

/**
 * Verify a confidential config's enclave now (or again, with `fresh`) and
 * return what was verified. Never throws: a failure is the report's `failed`
 * state with its reason.
 */
export async function verifyConfidentialChannel(
  config: ConfidentialInferenceConfig,
  networkFetch: typeof fetch,
  options: { fresh?: boolean } = {},
): Promise<ConfidentialAttestationReport> {
  const channel = confidentialChannel(config);
  try {
    await currentNetworkFetch.run(networkFetch, () =>
      options.fresh ? channel.reverify() : channel.ready(),
    );
  } catch {
    // The report carries the failure.
  }
  return channel.attestation();
}

/**
 * What has been verified on a config's channel so far, without verifying,
 * and without building a channel that has not been used yet.
 */
export function confidentialAttestation(
  config: ConfidentialInferenceConfig,
): ConfidentialAttestationReport {
  const channel = channels.get(channelKey(config));
  if (channel) return channel.attestation();
  const configRepo = config.configRepo ?? TINFOIL_ROUTER_REPO;
  return summarizeTinfoilVerification({ configRepo, steps: {} }, configRepo);
}

/**
 * A stable fingerprint of a confidential config (empty when there is none),
 * for caches that must rebuild their client when it changes.
 */
export function confidentialSignature(config: ConfidentialInferenceConfig | undefined): string {
  return config ? channelKey(config) : "";
}

/** Whether two confidential configs name the same enclave and verification. */
export function sameConfidentialConfig(
  a: ConfidentialInferenceConfig | undefined,
  b: ConfidentialInferenceConfig | undefined,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.provider === b.provider && a.enclaveUrl === b.enclaveUrl && a.configRepo === b.configRepo
  );
}
