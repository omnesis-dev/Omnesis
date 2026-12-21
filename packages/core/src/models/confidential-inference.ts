// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Confidential inference: requests to a backend that runs its models inside
 * attested hardware enclaves, sent only after the gateway has verified the
 * enclave and sealed so that only that enclave can read them.
 *
 * Tinfoil is the provider. Before the first request, its SDK asks the router
 * enclave for an attestation document bound to a fresh nonce, checks the
 * hardware's quote in it against the chip maker's certificate chain, checks
 * the measured code against the signed release of the router's public source
 * repository, and checks that the enclave's TLS and HPKE keys are the ones
 * the hardware attested. Every request body is then encrypted to the attested
 * HPKE key (EHBP), so neither Tinfoil's network nor anything outside the
 * enclave sees prompts, document text, images or audio, and every response
 * body is decrypted here. A request is never sent unsealed: when verification
 * fails, the request fails.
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

/** A hardware measurement in the JSON form of Tinfoil's verification report. */
interface TinfoilMeasurement {
  platform: string;
  launch?: string;
  mrtd?: string;
  rtmr0?: string;
  rtmr1?: string;
  rtmr2?: string;
  rtmr3?: string;
}

/**
 * The parts of Tinfoil's verification report, in the JSON form every Tinfoil
 * SDK exports, that the summary reads. A report holds `verified_facts` when
 * every step passed and `partial_facts` when one failed.
 */
export interface TinfoilVerificationReport {
  steps: readonly { layer: string; status: string; message?: string }[];
  verified_facts?: {
    config_repo: string;
    code_digest: string;
    code_tag?: string;
    code_measurement?: TinfoilMeasurement;
    enclave_measurement: TinfoilMeasurement;
    crypto_material: readonly { id: string; format: string; data: string }[];
  };
  partial_facts?: { expected?: { config_repo: string } };
  metadata: {
    verified_at: string;
    verifier?: { name: string; version: string };
    host?: string;
  };
}

const STEP_STATUS: Record<string, ConfidentialVerificationStep["status"] | undefined> = {
  passed: "success",
  failed: "failed",
  skipped: "skipped",
};

/** A measurement's registers as one string: the launch digest, or the TDX registers in order. */
function measurementText(measurement: TinfoilMeasurement | undefined): string | undefined {
  if (!measurement) return undefined;
  const registers = [
    measurement.launch,
    measurement.mrtd,
    measurement.rtmr0,
    measurement.rtmr1,
    measurement.rtmr2,
    measurement.rtmr3,
  ].filter((register) => register);
  return registers.length > 0 ? registers.join(":") : undefined;
}

/**
 * Project Tinfoil's verification report into the shared summary. `report` is
 * the latest verification's, when there is one; `error` is why the latest
 * attempt failed, when it did.
 */
export function summarizeTinfoilVerification(
  report: TinfoilVerificationReport | undefined,
  configRepo: string,
  error?: string,
): ConfidentialAttestationReport {
  const steps: Record<string, ConfidentialVerificationStep> = {};
  for (const step of report?.steps ?? []) {
    // A step that did not run because an earlier one failed says nothing.
    const status = STEP_STATUS[step.status];
    if (!status) continue;
    steps[step.layer] = {
      status,
      ...(status === "failed" && step.message ? { error: step.message } : {}),
    };
  }
  const failedStep = Object.values(steps).find((step) => step.status === "failed");
  const facts = error || failedStep ? undefined : report?.verified_facts;
  const state: ConfidentialAttestation["state"] = facts
    ? "verified"
    : error || failedStep
      ? "failed"
      : "pending";
  const failure = error ?? failedStep?.error;
  const material = (id: string) => facts?.crypto_material.find((item) => item.id === id)?.data;
  const optional = <K extends string>(key: K, value: string | undefined) =>
    (value ? { [key]: value } : {}) as { [P in K]?: string };
  return {
    provider: "tinfoil",
    state,
    configRepo: facts?.config_repo || report?.partial_facts?.expected?.config_repo || configRepo,
    ...optional("enclaveHost", report?.metadata.host),
    ...optional("releaseTag", facts?.code_tag),
    ...optional("releaseDigest", facts?.code_digest),
    ...optional("codeFingerprint", measurementText(facts?.code_measurement)),
    ...optional("enclaveFingerprint", measurementText(facts?.enclave_measurement)),
    ...optional("tlsPublicKey", material("tls")),
    ...optional("hpkePublicKey", material("hpke")),
    ...optional("verifiedAt", facts && report?.metadata.verified_at),
    ...(report?.metadata.verifier ? { verifier: report.metadata.verifier } : {}),
    ...(state !== "verified" && failure ? { error: failure } : {}),
    steps,
    report: report ?? { steps: [] },
  };
}

/** A verification report as the SDK's clients hand it out. */
interface TinfoilReportHandle {
  toJSON(): TinfoilVerificationReport;
}

/** The outcome of the SDK's latest attempt to verify an enclave. */
type TinfoilVerificationAttempt =
  | { readonly report: TinfoilReportHandle; readonly error?: undefined }
  | { readonly report?: undefined; readonly error: Error };

/**
 * The SDK's attested HTTP client, bound to the one enclave it verified when
 * it was created. It verifies again by itself when a verification expires or
 * the enclave's keys rotate, and sends nothing it has not verified for.
 */
interface TinfoilHttpClient {
  readonly fetch: typeof fetch;
  /** The origin requests go to, always ending with `/`. */
  readonly baseURL: string;
  ensureVerified(): Promise<unknown>;
  reverify(): Promise<unknown>;
  /** The verification requests are bound to now, if one is fresh. */
  currentVerification(): TinfoilReportHandle | undefined;
  lastVerificationAttempt(): TinfoilVerificationAttempt | undefined;
}

interface TinfoilClientOptions {
  transport: { kind: "ehbp"; fetch: typeof fetch };
}

interface TinfoilModule {
  RouterHTTPClient: {
    create(options: TinfoilClientOptions & { userCacheSecret: string }): Promise<TinfoilHttpClient>;
  };
  EnclaveHTTPClient: {
    create(
      host: string,
      trust: { kind: "repoPin"; repo: string },
      options: TinfoilClientOptions,
    ): Promise<TinfoilHttpClient>;
  };
}

let tinfoilModule: Promise<TinfoilModule> | undefined;

function loadTinfoil(): Promise<TinfoilModule> {
  // Loaded on first use: a gateway with no confidential backend never pays
  // for the SDK and its verifier. A failed load is tried again next time.
  tinfoilModule ??= import("tinfoil").then(
    (sdk): TinfoilModule => sdk,
    (err: unknown) => {
      tinfoilModule = undefined;
      throw err;
    },
  );
  return tinfoilModule;
}

/**
 * The report of the verification the SDK's verifier rejected, found on the
 * verifier's error in `err`'s cause chain: the step that failed and the ones
 * before it. Undefined when the failure was not a rejected document, such as
 * a network error.
 */
function rejectedReport(err: unknown): TinfoilVerificationReport | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 32 && current instanceof Error; depth += 1) {
    const { report } = current as { report?: Partial<TinfoilReportHandle> };
    if (typeof report?.toJSON === "function") return report.toJSON();
    current = current.cause;
  }
  return undefined;
}

/** The channel to Tinfoil, built on its SDK's attested, body-encrypting fetch. */
export const tinfoilChannelFactory: ConfidentialChannelFactory = (config, networkFetch) => {
  const configRepo = config.configRepo ?? TINFOIL_ROUTER_REPO;
  let client: TinfoilHttpClient | undefined;
  /** Why the latest verification this channel asked for failed. */
  let lastFailure: unknown;

  // EHBP seals each body to the attested key, so the sealed request can
  // travel through the caller's own network fetch and its policy checks.
  const options: TinfoilClientOptions = { transport: { kind: "ehbp", fetch: networkFetch } };

  /** Build the client, which verifies its enclave before it exists. */
  const createClient = async (): Promise<TinfoilHttpClient> => {
    const { RouterHTTPClient, EnclaveHTTPClient } = await loadTinfoil();
    return config.enclaveUrl
      ? EnclaveHTTPClient.create(
          new URL(config.enclaveUrl).host,
          { kind: "repoPin", repo: configRepo },
          options,
        )
      : RouterHTTPClient.create({ ...options, userCacheSecret: processCacheSecret });
  };

  // The verification under way, shared by every caller and awaited before
  // verifying again, so two verifications never interleave on one client.
  let verifying: Promise<void> | undefined;
  const verify = (fresh: boolean): Promise<void> => {
    verifying ??= (async () => {
      try {
        if (!client) client = await createClient();
        else if (fresh) await client.reverify();
        else await client.ensureVerified();
        lastFailure = undefined;
      } catch (err) {
        lastFailure = err;
        const reason = err instanceof Error ? err.message : String(err);
        throw new ConfidentialInferenceError(
          "tinfoil",
          `Tinfoil enclave verification failed, so nothing was sent: ${reason}`,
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
      return untilAborted(verify(false), signal);
    },
    async reverify() {
      await verifying?.catch(() => {});
      await verify(true);
    },
    async fetch(url, init) {
      await this.ready(init?.signal);
      // Only the path and query are kept: the request goes to the enclave the
      // client verified, wherever the backend's own base URL points.
      const source = new URL(url);
      const target = new URL(`${source.pathname.slice(1)}${source.search}`, client!.baseURL);
      return client!.fetch(target, init);
    },
    attestation() {
      // A verification that requests are bound to now outranks a later
      // attempt that failed without discarding it, such as a network error.
      const current = client?.currentVerification();
      if (current) return summarizeTinfoilVerification(current.toJSON(), configRepo);
      const attempt = client?.lastVerificationAttempt();
      const failure = lastFailure ?? attempt?.error;
      if (failure !== undefined) {
        return summarizeTinfoilVerification(
          rejectedReport(failure),
          configRepo,
          failure instanceof Error ? failure.message : String(failure),
        );
      }
      // An expired verification still stands as the latest evidence: the
      // client verifies again before it sends the next request.
      return summarizeTinfoilVerification(attempt?.report?.toJSON(), configRepo);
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
  return summarizeTinfoilVerification(undefined, configRepo);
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
