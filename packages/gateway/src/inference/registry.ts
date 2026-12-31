// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_CODE_SUPPORTED_ROLES, CODEX_SUPPORTED_ROLES } from "@omnesis/core";
import {
  createLogger,
  speechToSpeechAssignment,
  SPEECH_TO_SPEECH_MODEL,
  experimentalEnabled,
  experimentalVisible,
  CAPABILITY_METADATA,
  isImageRole,
  type ModelHealth,
  getCatalogEntry as getBundledCatalogEntry,
  getCatalogEntryByFilename,
  defaultForRole,
  findManifestEntry,
  classifyModels,
  normalizeApiPathPrefix,
  backendTranscriptionProtocol,
  extractModelIds,
  CLOUD_EGRESS_DISABLED_REASON,
  parseConfigSecretRef,
  readConfigSecretRefSync,
  fetchWithInferenceUrlPolicy,
  sealedRequestFetch,
  InferenceUrlPolicyError,
  isLoopbackInferenceUrl,
  CAPABILITY_ROLES,
  backendConfidential,
  sameConfidentialConfig,
  confidentialAttestation,
  verifyConfidentialChannel,
  type ConfidentialAttestation,
  type ConfidentialAttestationReport,
  type ConfidentialInferenceConfig,
  type InferenceFetchPolicy,
  type Manifest,
  type CapabilityRole,
  type DegradedRole,
  type ConfigHealth,
  type GgufCatalogEntry,
  type AssignmentValue,
  type ResolvedAssignment,
  type ResolvedLocal,
  type ResolvedHttp,
  type NativeRuntime,
  NATIVE_RUNTIME_NAMES,
  type ResolvedAnthropic,
  type ResolvedReplay,
  type ResolvedClaudeCode,
  type ResolvedCodex,
  type ResolvedTypeSafe,
  type ResolvedDecisionBackend,
  type BackendDecisionStatus,
  type HttpBackendDecisionConfig,
  findPreset,
  getPreset,
  isWorkersAiModelId,
  type InferenceOverview,
  type BackendStatus,
  type CapabilityVerdict,
  type TranscriptionProtocol,
  type HttpBackendConfig,
  type CatalogEntry,
  runsInManagedRuntime,
} from "@omnesis/core";
import { DESKTOP_CLAUDE_CODE_UNAVAILABLE } from "../models/managed-desktop-policy.js";
import { PCM_SAMPLE_RATE } from "../transcribe/audio-decode.js";
import { encodeMultipart, encodeWav, parseTranscriptText } from "../transcribe/http-transcriber.js";
import {
  DEFAULT_CHAT_AUDIO_CHUNK_SECONDS,
  TRANSCRIBE_INSTRUCTION,
  chatAudioRequestBody,
  transcriptFromChatCompletion,
} from "../transcribe/chat-audio-transcriber.js";
import {
  ASSEMBLYAI_MODELS,
  ASSEMBLYAI_TRANSCRIBE_PATH,
  ASSEMBLYAI_WARM_PATH,
  assemblyAiHeaders,
  assemblyAiRequestBody,
} from "../transcribe/assemblyai-transcriber.js";
import { detectDialect, isBackendFault } from "../image-search/dialects.js";
import { probeVision } from "../image-captions/vision-probe.js";
import { HttpCompleter } from "./http-completer.js";
import { InferenceHealth } from "./model-health.js";
import type { OmnesisConfig } from "@omnesis/config";

const log = createLogger("inference:registry");

/** Timeout for HTTP backend probe requests. */
const PROBE_TIMEOUT_MS = 10_000;

/**
 * Timeout for the transcription probe. A transcription server may load its
 * model on the first request (speaches does), which takes longer than a
 * model-list call; a verdict reached early against a server that was only
 * slow would refuse a backend that works.
 */
const TRANSCRIBE_PROBE_TIMEOUT_MS = 60_000;

/** A vision model may load its picture encoder on the first request. */
export const VISION_PROBE_TIMEOUT_MS = 60_000;

/** One second of a quiet 440 Hz tone at 16 kHz, the audio the transcription probe sends. */
function probePcm(): Float32Array {
  const pcm = new Float32Array(PCM_SAMPLE_RATE);
  for (let i = 0; i < pcm.length; i += 1) {
    pcm[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / PCM_SAMPLE_RATE);
  }
  return pcm;
}

function probeWav(): Uint8Array {
  return encodeWav(probePcm());
}

/** How often the starvation sampler checks in while a probe is in flight. */
const LOOP_LAG_SAMPLE_MS = 250;

/**
 * How far behind schedule the event loop must fall during a probe before a
 * failed probe stops being evidence about the backend.
 *
 * Everything a probe depends on — the DNS lookup, the socket, the
 * `AbortSignal.timeout` that bounds it — is delivered on the event loop. A
 * starved loop delays all of them, so the probe reports a failure it never
 * gave the backend a chance to avoid. Elapsed wall time cannot stand in for
 * this: a hung DNS lookup and a starved loop both take thirty seconds, and
 * only one of them is the backend's fault.
 */
const LOOP_LAG_STARVATION_MS = 2_000;

/** Prefixes the held reason so an operator can see the probe judged nothing. */
const STARVED_PROBE_REASON = "Probe inconclusive — gateway too busy to measure";

/**
 * Consecutive inconclusive probes a backend's last real verdict survives.
 *
 * Holding is a courtesy extended to a backend we could not measure, not a
 * licence to stop measuring. A gateway that stays busy indefinitely would
 * otherwise pin a stale verdict forever — reporting a dead backend healthy is
 * the same failure as reporting a healthy one dead, just aimed the other way.
 */
const MAX_CONSECUTIVE_HOLDS = 5;

/** Base delay before the first re-probe of an unreachable backend. */
const DEFAULT_REPROBE_BASE_MS = 60_000;
/** Cap on the exponential re-probe backoff for a persistently-down backend. */
const DEFAULT_REPROBE_MAX_MS = 15 * 60_000;
/**
 * Earliest a backend may be re-probed after an inconclusive result — a floor,
 * not a period: the driving task's own cadence decides the rest. Deliberately
 * short and flat, because the backend is not suspected of anything and the
 * exponential ladder exists to stop hammering something known to be down.
 */
const INCONCLUSIVE_REPROBE_MS = 15_000;

/**
 * Watches how far behind schedule the event loop runs, for as long as it is
 * kept. Reports the worst delay it saw, which is what says whether anything
 * measured during that window can be believed.
 */
function sampleLoopLag(): { worstMs: () => number; stop: () => void } {
  let worst = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last - LOOP_LAG_SAMPLE_MS);
    last = now;
  }, LOOP_LAG_SAMPLE_MS);
  timer.unref?.();
  return {
    // Counts the delay still outstanding as well as the ones already recorded:
    // a block that has only just ended has not let the sampler tick yet, and
    // that stretch is precisely the one a failing probe ran through.
    worstMs: () => Math.max(worst, performance.now() - last - LOOP_LAG_SAMPLE_MS),
    stop: () => clearInterval(timer),
  };
}

/** The verdict of one probe, plus whether it was able to reach one at all. */
export interface ProbeOutcome {
  status: "ok" | "reachable" | "unreachable";
  models: string[];
  reason?: string;
  /**
   * The probe could not be run fairly and returned the backend's previous
   * status untouched. Not evidence for or against the backend.
   */
  inconclusive?: boolean;
}

/**
 * A backend's decision API (`inference.backends.<key>.decision`) with what
 * its clients need of the backend: the preset it was made from, and the
 * backend's API key read from the secret store, or why it could not be.
 */
export type DecisionEndpointConfig = HttpBackendDecisionConfig & {
  /** The backend's preset: its recorded id, or the one whose URL it uses. */
  preset?: string;
  /** Set when the backend is confidential: decisions go only to its verified enclave, sealed. */
  confidential?: ConfidentialInferenceConfig;
  apiKey?: string;
  apiKeySecretError?: string;
};

type ResolvedHttpBackendConfig = HttpBackendConfig & {
  apiKeySecretError?: string;
};

/** A backend with an OpenAI-compatible API, the only kind that is probed. */
type ChatBackendConfig = ResolvedHttpBackendConfig & { url: string };

/**
 * Map capability roles to catalog roles for default resolution. Only the
 * embedder auto-defaults to its recommended catalog model (search can't run
 * without it). Other roles require an explicit or inherited assignment.
 * Installing a Whisper model alone never starts transcription.
 */
const ROLE_TO_CATALOG_ROLE = {
  embedder: "embed",
  "image-embedder": undefined,
  "image-captioner": undefined,
  agent: undefined,
  "privacy-reviewer": undefined,
  transcriber: undefined,
  ocr: undefined,
  "background-agent": undefined,
  "watch-compiler": undefined,
  "watch-judge": undefined,
  "entailment-verifier": undefined,
  decision: undefined,
  "speech-to-speech": undefined,
} as const;

/** TypeSafe's public System One endpoint, used unless `inference.typesafe.url` overrides it. */
export const TYPESAFE_DEFAULT_URL = "https://api.typesafe.ai/v1/systemone";

/**
 * True when a TypeSafe URL points at the operator's own deployment rather than
 * TypeSafe's cloud: any host outside `typesafe.ai`. Compared by host, not by
 * string, so the default URL with a trailing slash or another path, or a
 * regional TypeSafe host, still counts as TypeSafe's and still needs its key.
 * An unparseable URL is treated as TypeSafe's, the stricter reading.
 */
export function isSelfHostedTypeSafeUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  return host !== "typesafe.ai" && !host.endsWith(".typesafe.ai");
}

/** A URL's origin, or undefined when it does not parse (a preset URL with a `{param}` host). */
function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

const DECISION_MODEL_HINT =
  'Assign a decision model: "typesafe/<model>", or "<backend>/<model>" for a backend with decision models, set up in Settings → Models.';

const DECISION_CHAT_MODEL_EXPERIMENTAL_REASON = `A local or HTTP chat model serves the Decision model only in experimental mode (OMNESIS_EXPERIMENTAL=1): its scores do not match the thresholds the decisions were tuned on. ${DECISION_MODEL_HINT}`;

/** Why a cloud chat runtime cannot serve the Decision model; names only what this mode accepts. */
function decisionRoleRefusedReason(): string {
  return experimentalEnabled()
    ? `The Decision model needs token probabilities, which this backend does not return. ${DECISION_MODEL_HINT} In experimental mode a local GGUF chat model or an OpenAI-compatible HTTP backend ("<backend>/<model>") also works.`
    : `This backend cannot serve the Decision model. ${DECISION_MODEL_HINT}`;
}

/** Cloud chat runtimes that return no token probabilities, so cannot serve the decision role. */
const DECISION_REFUSED_PREFIXES: ReadonlySet<string> = new Set([
  "anthropic",
  "codex",
  "claude-code",
]);

/**
 * Heal backend URLs that carry the OpenAI-compatible version path inline. Many
 * providers and SDK snippets document a "base URL" ending in `/v1`, while
 * Omnesis stores that path in `apiPathPrefix`. Split those pasted URLs on load
 * so the request builders don't append a second `/v1`. Idempotent and
 * self-healing — runs on every config load, no persisted migration needed.
 */
const trimTrailingSlashes = (url: string) => url.replace(/\/+$/, "");

/** Whether two URLs share an origin; false when either is missing or invalid. */
function sameOrigin(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** Whether a backend speaks AssemblyAI's API, which serves transcription and nothing else. */
function isAssemblyAi(cfg: ChatBackendConfig): boolean {
  return backendTranscriptionProtocol(cfg) === "assemblyai";
}

function normalizeBackendConfig(cfg: ChatBackendConfig): ChatBackendConfig {
  if (cfg.apiPathPrefix) return cfg;
  let parsed: URL;
  try {
    parsed = new URL(cfg.url);
  } catch {
    return cfg;
  }

  const path = parsed.pathname.replace(/\/+$/, "");
  const match = path.match(/^(.*?)(\/v\d+(?:beta)?\/openai|\/v\d+(?:beta)?)$/i);
  if (!match) return cfg;

  const basePath = match[1] ?? "";
  const apiPathPrefix = match[2] ?? "";
  parsed.pathname = basePath || "";
  parsed.search = "";
  parsed.hash = "";
  return { ...cfg, url: parsed.toString().replace(/\/+$/, ""), apiPathPrefix };
}

/**
 * Built-in runtimes selectable by a bare assignment value, per role. They have
 * no catalog/manifest entry (gguf reads its paths from `inference.ocr.gguf`;
 * the others need no model file), so the registry resolves them to a
 * `ResolvedLocal` carrying `nativeRuntime` rather than routing through the
 * catalog path. See `NativeRuntime`.
 */
const NATIVE_RUNTIMES: Partial<Record<CapabilityRole, readonly NativeRuntime[]>> = {
  ocr: ["apple-vision", "tesseract", "gguf"],
  transcriber: ["apple-speech"],
};

/**
 * Roles that can actually run a cloud (Anthropic/Codex/Claude Code) backend. The
 * transcriber, ocr, and embedder loaders are local/HTTP-only and reject a cloud
 * assignment regardless of `allowRemoteInference`, so an egress-off block is not
 * an actionable degradation for them.
 */
/** Why a value that is not a declared HTTP backend cannot serve image search. */
export const IMAGE_EMBEDDER_BACKEND_REASON =
  "Image search needs a model served by a connected model server that embeds both pictures and text.";

/** Why a value of another kind cannot describe pictures. */
export const IMAGE_CAPTIONER_BACKEND_REASON =
  "Image descriptions need a chat model that reads pictures, from a connected model server or AI account.";

/** What a cloud account backend lacks for a role it cannot serve. */
const MISSING_CAPABILITY: Partial<Record<CapabilityRole, string>> = {
  embedder: "embedding vectors",
  "image-embedder": "picture embedding",
};

/** Roles whose assignment is refused when the model answers that it cannot do the work. */
const VETTED_ROLES: ReadonlySet<CapabilityRole> = new Set([
  "transcriber",
  "image-embedder",
  "image-captioner",
]);

const CLOUD_CAPABLE_ROLES = new Set<CapabilityRole>([
  "agent",
  "privacy-reviewer",
  "background-agent",
  "watch-compiler",
  "watch-judge",
  "entailment-verifier",
  "image-captioner",
]);

function asNativeRuntime(role: CapabilityRole, value: string): NativeRuntime | undefined {
  return NATIVE_RUNTIMES[role]?.find((runtime) => runtime === value);
}

export class InferenceRegistry {
  private readonly desktopManaged = runsInManagedRuntime();
  readonly health: InferenceHealth;
  private readonly imageRolesEnabled: () => boolean;
  private healthSelections = new Map<
    CapabilityRole,
    { signature: string; epoch: number; assignment: string; credentialFingerprint?: string }
  >();
  private healthEpoch = 0;
  private getExternalCredential?: (backend: "typesafe" | "anthropic") => string | null;

  private healthSelection(role: CapabilityRole): {
    identity: string;
    fingerprint: string;
    assignment: string;
  } {
    const state = this.healthSelections.get(role);
    const backend = state?.assignment.split("/")[0];
    const credential =
      backend === "typesafe" || backend === "anthropic"
        ? this.getExternalCredential?.(backend)
        : undefined;
    const fingerprint = createHash("sha256")
      .update(state?.signature ?? "")
      .update(credential ?? "")
      .digest("hex");
    if (state && state.credentialFingerprint !== fingerprint) {
      state.credentialFingerprint = fingerprint;
      state.epoch = ++this.healthEpoch;
    }
    return {
      identity: String(state?.epoch ?? 0),
      fingerprint,
      assignment: state?.assignment ?? role,
    };
  }

  private modelsDir: string;
  private configDir: string;
  private getManifest: () => Manifest;
  private checkAnthropicKey: () => boolean;
  private checkTypeSafeKey: () => boolean;
  private typesafeUrl = TYPESAFE_DEFAULT_URL;
  private lookupCatalogEntry: (id: string) => CatalogEntry | undefined;
  private getAnthropicStatus: () => BackendStatus | undefined;

  /** Every configured backend, in config order, its API key read from the secret store. */
  private backendConfigs = new Map<string, ResolvedHttpBackendConfig>();
  /** The backends with an OpenAI-compatible API, each with its probe status. */
  private httpBackends = new Map<string, { config: ChatBackendConfig; status: BackendStatus }>();
  /** The backends with a decision API. */
  private decisionEndpoints = new Map<string, DecisionEndpointConfig>();
  private assignmentValues: Partial<Record<CapabilityRole, AssignmentValue>> = {};
  private modelSettings: import("@omnesis/core").ModelSettingsByRole = {};
  private getModelControls?: (
    backendKey: string,
    model: string,
    backendUrl: string,
    protocol: "chat-completions" | "responses",
  ) => import("@omnesis/core").ModelControls;
  private allowRemoteInference = false;
  /** Monotone identity for config/probe state; lets hot paths avoid re-resolving unchanged roles. */
  private stateRevision = 0;
  /** Behavioral capability verdicts, keyed `${backendKey}::${model}::${role}`. */
  private verifyCache = new Map<string, CapabilityVerdict>();
  /** Per-backend exponential-backoff schedule for {@link reprobeUnavailable}. */
  private reprobeBackoff = new Map<string, { attempts: number; nextAt: number }>();
  /**
   * Per-backend count of probes in a row that measured only this process. Bounds
   * how long a stale verdict may be held; cleared by any probe that reached a
   * real answer. See {@link MAX_CONSECUTIVE_HOLDS}.
   */
  private consecutiveHolds = new Map<string, number>();

  constructor(opts: {
    /**
     * Whether the two image roles serve; while they do not, whatever is
     * assigned to them rests. Absent, they always do.
     */
    imageRolesEnabled?: () => boolean;
    modelsDir: string;
    configDir: string;
    modelHealthPath?: string;
    /** Aborted before provider teardown; shutdown outcomes are not health evidence. */
    lifetimeSignal?: AbortSignal;
    /** Read only for a private health fingerprint; credentials never enter state or API payloads. */
    getExternalCredential?: (backend: "typesafe" | "anthropic") => string | null;
    manifest: () => Manifest;
    hasAnthropicApiKey: () => boolean;
    /** Whether a TypeSafe API key is configured. Unset = never (no key). */
    hasTypeSafeApiKey?: () => boolean;
    getCatalogEntry?: (id: string) => CatalogEntry | undefined;
    getAnthropicStatus?: () => BackendStatus | undefined;
    getModelControls?: (
      backendKey: string,
      model: string,
      backendUrl: string,
      protocol: "chat-completions" | "responses",
    ) => import("@omnesis/core").ModelControls;
  }) {
    this.health = new InferenceHealth(
      (role) => this.healthSelection(role),
      opts.modelHealthPath,
      opts.lifetimeSignal,
    );
    this.getExternalCredential = opts.getExternalCredential;
    this.imageRolesEnabled = opts.imageRolesEnabled ?? (() => true);
    this.modelsDir = opts.modelsDir;
    this.configDir = opts.configDir;
    this.getManifest = opts.manifest;
    this.checkAnthropicKey = opts.hasAnthropicApiKey;
    this.checkTypeSafeKey = opts.hasTypeSafeApiKey ?? (() => false);
    this.lookupCatalogEntry = opts.getCatalogEntry ?? getBundledCatalogEntry;
    this.getAnthropicStatus = opts.getAnthropicStatus ?? (() => undefined);
    this.getModelControls = opts.getModelControls;
  }

  /**
   * Re-read the inference block from the live config. Preserves probe
   * status for backends whose connection parameters haven't changed.
   * When backends are added, or their URL or credentials change, fires
   * an async re-probe — reachability depends on the API key the probe
   * sends, so a corrected key must re-probe rather than carry over the
   * stale status.
   */
  loadConfig(config: OmnesisConfig): void {
    this.stateRevision += 1;
    let needsProbe = false;
    const previousAllowRemoteInference = this.allowRemoteInference;
    this.allowRemoteInference = config.inference?.allowRemoteInference === true;
    this.typesafeUrl = config.inference?.typesafe?.url ?? TYPESAFE_DEFAULT_URL;
    const previous = new Map(this.httpBackends);
    this.httpBackends.clear();
    this.backendConfigs.clear();
    this.decisionEndpoints.clear();

    if (config.inference?.backends) {
      for (const [key, cfg] of Object.entries(config.inference.backends)) {
        const withSecrets = this.resolveBackendSecrets(key, cfg as HttpBackendConfig);
        const confidential = backendConfidential(withSecrets);
        // A confidential backend's decision API is used only when it is
        // served by the same enclave, so decisions travel sealed like every
        // other request; one anywhere else would not be.
        const sealedDecision =
          !confidential ||
          !withSecrets.decision ||
          sameConfidentialConfig(
            backendConfidential({ url: withSecrets.decision.url }) ??
              (sameOrigin(withSecrets.decision.url, withSecrets.url) ? confidential : undefined),
            confidential,
          );
        if (!sealedDecision) {
          log.warn(
            `Backend "${key}" is confidential and its decision API is elsewhere; the decision API is ignored`,
          );
        }
        const backend = confidential
          ? {
              ...withSecrets,
              ...(sealedDecision ? {} : { decision: undefined }),
              confidential,
            }
          : withSecrets;
        this.backendConfigs.set(key, backend);
        if (backend.decision) {
          const preset = findPreset(backend.preset, {
            url: backend.url,
            decisionUrl: backend.decision.url,
          });
          const presetInputFormat =
            preset?.decision?.inputFormat &&
            trimTrailingSlashes(preset.decision.url) === trimTrailingSlashes(backend.decision.url)
              ? preset.decision.inputFormat
              : undefined;
          const inputFormat = backend.decision.inputFormat ?? presetInputFormat;
          this.decisionEndpoints.set(key, {
            ...backend.decision,
            ...(inputFormat ? { inputFormat } : {}),
            ...(preset ? { preset: preset.id } : {}),
            ...(backend.confidential ? { confidential: backend.confidential } : {}),
            ...(backend.apiKey ? { apiKey: backend.apiKey } : {}),
            ...(backend.apiKeySecretError ? { apiKeySecretError: backend.apiKeySecretError } : {}),
          });
        }
        // A backend that serves only decision models has nothing to probe.
        if (backend.url === undefined) continue;
        const typedCfg = normalizeBackendConfig({ ...backend, url: backend.url });
        const prev = previous.get(key);
        const hasApiKey = !!typedCfg.apiKey;
        const secretError = typedCfg.apiKeySecretError;
        const unchanged =
          prev &&
          prev.config.url === typedCfg.url &&
          prev.config.apiKey === typedCfg.apiKey &&
          prev.config.apiKeySecret === typedCfg.apiKeySecret &&
          prev.config.apiKeySecretError === typedCfg.apiKeySecretError &&
          prev.config.apiPathPrefix === typedCfg.apiPathPrefix &&
          backendTranscriptionProtocol(prev.config) === backendTranscriptionProtocol(typedCfg) &&
          sameConfidentialConfig(prev.config.confidential, typedCfg.confidential) &&
          previousAllowRemoteInference === this.allowRemoteInference;
        if (secretError) {
          this.httpBackends.set(key, {
            config: typedCfg,
            status: {
              type: "http",
              url: typedCfg.url,
              status: "unreachable",
              hasApiKey,
              reason: secretError,
              reasonCode: "api_key_missing",
            },
          });
          if (!unchanged) this.clearVerifyCache(key);
        } else if (unchanged) {
          // Keep the entry itself, not a copy: a probe still in flight writes
          // its verdict onto the entry it started with, and a copy would hold
          // that probe's starting status (`probing`) for the process's life.
          prev.config = typedCfg;
          prev.status = { ...prev.status, hasApiKey };
          this.httpBackends.set(key, prev);
        } else {
          this.httpBackends.set(key, {
            config: typedCfg,
            status: { type: "http", url: typedCfg.url, status: "probing", hasApiKey },
          });
          // A changed URL/key/prefix can change what the backend serves, so a
          // cached capability verdict is no longer trustworthy.
          this.clearVerifyCache(key);
          needsProbe = true;
        }
      }
    }

    // Drop verdicts for backends that no longer exist.
    for (const key of previous.keys()) {
      if (!this.httpBackends.has(key)) this.clearVerifyCache(key);
    }

    this.assignmentValues = { ...(config.inference?.assignments ?? {}) };
    this.modelSettings = { ...(config.inference?.modelSettings ?? {}) };

    for (const role of CAPABILITY_ROLES) {
      const settingsRole = this.assignmentRole(role);
      // Inherit settings with the model, but resolve it under the destination
      // role so its protocol restrictions and usage attribution still apply.
      if (settingsRole !== role) this.modelSettings[role] = this.modelSettings[settingsRole];
      const value = this.assignmentValues[settingsRole];
      const assignment =
        typeof value === "string"
          ? value
          : value === null
            ? "disabled"
            : role === "embedder"
              ? "local/default"
              : "disabled";
      const backendKey = assignment.split("/")[0] ?? assignment;
      const backendConfig = this.backendConfigs.get(backendKey);
      const signature = createHash("sha256")
        .update(
          JSON.stringify({
            assignment,
            // Only the Decision model reads a backend's decision API.
            backend:
              role === "decision" || !backendConfig
                ? backendConfig
                : { ...backendConfig, decision: undefined },
            typesafe: backendKey === "typesafe" ? config.inference?.typesafe : undefined,
            local:
              backendKey === "local" || !assignment.includes("/")
                ? config.inference?.ocr
                : undefined,
            settings: this.modelSettings[settingsRole],
            allowRemoteInference: this.allowRemoteInference,
          }),
        )
        .digest("hex");
      if (this.healthSelections.get(role)?.signature !== signature) {
        this.healthSelections.set(role, { signature, epoch: ++this.healthEpoch, assignment });
      }
    }
    this.health.snapshot();

    if (needsProbe) {
      this.probeBackends().catch((err) => {
        log.warn(`Backend re-probe failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  }

  /** Cheap change token for caches whose resolved provider depends on registry state. */
  revision(): number {
    return this.stateRevision;
  }

  /**
   * Resolve a capability role to a concrete assignment. Returns a
   * discriminated union so callers can switch on `kind`.
   *
   * Assignment strings use `"backend/model"` format:
   *   - `"local/<catalogId>"`        → local GGUF
   *   - `"anthropic/<apiModelId>"`   → Anthropic API
   *   - `"<httpKey>/<model>"`        → HTTP backend
   *   - `"replay"` / `"replay/..."` → replay (agent only)
   *   - bare string without `/`     → local GGUF (backward compat)
   */
  resolve(role: CapabilityRole): ResolvedAssignment {
    if (isImageRole(role) && !this.imageRolesEnabled()) return { role, kind: "disabled" };
    return this.resolveValue(role, this.assignmentValues[this.assignmentRole(role)]);
  }

  private assignmentRole(role: CapabilityRole): CapabilityRole {
    // A broken explicit choice must never redirect private data to another model.
    return this.assignmentValues[role] == null
      ? (CAPABILITY_METADATA[role].fallbackRole ?? role)
      : role;
  }

  /**
   * Resolve an explicit assignment value for a role, rather than the
   * value currently configured for it. The recent-models route uses this
   * to project previously-used (now replaced) assignments into displays
   * without touching the live configuration.
   */
  resolveValue(role: CapabilityRole, value: AssignmentValue | undefined): ResolvedAssignment {
    if (value === null) return { role, kind: "disabled" };

    if (value === undefined) {
      const catalogRole = ROLE_TO_CATALOG_ROLE[role];
      if (!catalogRole) return { role, kind: "disabled" };
      const def = defaultForRole(catalogRole);
      if (!def) return { role, kind: "disabled" };
      return this.resolveLocalModel(role, def.id);
    }

    if (role === "speech-to-speech") {
      const backends = Object.fromEntries(
        [...this.httpBackends].map(([key, entry]) => [key, entry.config]),
      );
      const selected = speechToSpeechAssignment(value, backends);
      if (!selected)
        return {
          role,
          kind: "unresolved",
          reason: "Speech to speech requires an explicitly assigned OpenAI backend and gpt-live-1.",
        };
      const entry = this.httpBackends.get(selected.backendKey)!;
      if (!experimentalEnabled())
        return { role, kind: "unresolved", reason: "Speech to speech requires experimental mode." };
      if (!this.allowRemoteInference)
        return {
          role,
          kind: "unresolved",
          reason: CLOUD_EGRESS_DISABLED_REASON,
          reasonCode: "remote_inference_disabled",
        };
      if (!entry.config.apiKey)
        return {
          role,
          kind: "unresolved",
          reason: "Speech to speech requires an OpenAI API key.",
          reasonCode: "api_key_missing",
        };
      return {
        role,
        kind: "http",
        backendKey: selected.backendKey,
        url: entry.config.url,
        model: selected.model,
        allowRemoteInference: true,
        available: true,
      };
    }

    const slashIndex = value.indexOf("/");
    const prefixOf = slashIndex === -1 ? value : value.slice(0, slashIndex);

    // A backend's decision API serves the Decision model, on the stable path.
    if (role === "decision" && this.decisionEndpoints.has(prefixOf)) {
      return this.resolveDecisionBackend(
        role,
        prefixOf,
        slashIndex === -1 ? "" : value.slice(slashIndex + 1),
      );
    }
    if (this.backendConfigs.has(prefixOf) && !this.httpBackends.has(prefixOf)) {
      return {
        role,
        kind: "unresolved",
        reason: `Backend "${prefixOf}" serves only decision models`,
      };
    }
    // The decision role reads answers from token probabilities, which the
    // cloud chat runtimes do not return; TypeSafe serves no other role. An
    // HTTP backend that happens to share one of these names keeps its role.
    if (
      role === "decision" &&
      DECISION_REFUSED_PREFIXES.has(prefixOf) &&
      !this.httpBackends.has(prefixOf)
    ) {
      return { role, kind: "unresolved", reason: decisionRoleRefusedReason() };
    }
    // Every decision threshold was chosen on TypeSafe Jev's scores, and a chat
    // model read through its token probabilities scores on another scale
    // (small local models keep 69–85% of the mail Jev keeps at the worth
    // gate's threshold), so they stay experimental.
    if (
      role === "decision" &&
      (prefixOf === "local" ||
        slashIndex === -1 ||
        (this.httpBackends.has(prefixOf) && prefixOf !== "typesafe")) &&
      value !== "replay" &&
      !experimentalEnabled()
    ) {
      return { role, kind: "unresolved", reason: DECISION_CHAT_MODEL_EXPERIMENTAL_REASON };
    }
    if (role !== "decision" && prefixOf === "typesafe" && !this.httpBackends.has("typesafe")) {
      return {
        role,
        kind: "unresolved",
        reason: "TypeSafe serves only the Decision model capability.",
      };
    }

    if (slashIndex === -1) {
      if (value === "replay") {
        if (role === "watch-judge") {
          return {
            role,
            kind: "unresolved",
            reason:
              "Watch judge requires a single-shot completion provider; Replay cannot serve it",
          };
        }
        return this.resolveReplay(role, undefined);
      }
      const runtime = asNativeRuntime(role, value);
      if (runtime) return this.resolveNative(role, runtime);
      return this.resolveLocalModel(role, value);
    }

    const prefix = value.slice(0, slashIndex);
    const suffix = value.slice(slashIndex + 1);

    if (prefix === "local") return this.resolveLocalModel(role, suffix);
    if (prefix === "anthropic") return this.resolveAnthropicModel(role, value, suffix);
    if (prefix === "codex") return this.resolveCodex(role, suffix);
    // An HTTP backend named `claude-code` predates the built-in runtime (0.6.0
    // allowed the name) and keeps serving its assignments.
    if (prefix === "claude-code" && !this.httpBackends.has(prefix)) {
      return this.resolveClaudeCode(role, suffix);
    }
    if (prefix === "typesafe" && role === "decision") return this.resolveTypeSafe(role, suffix);
    if (prefix === "replay") {
      if (role === "watch-judge") {
        return {
          role,
          kind: "unresolved",
          reason: "Watch judge requires a single-shot completion provider; Replay cannot serve it",
        };
      }
      return this.resolveReplay(role, suffix || undefined);
    }

    if (this.httpBackends.has(prefix)) {
      return this.resolveHttpAssignment(role, prefix, suffix);
    }

    return {
      role,
      kind: "unresolved",
      reason: `Unknown backend "${prefix}" in assignment "${value}"`,
      reasonCode: "service_removed",
    };
  }

  /** Probe every HTTP backend for availability. */
  async probeBackends(): Promise<void> {
    await Promise.all([...this.httpBackends.keys()].map((key) => this.probeBackend(key)));
  }

  /**
   * Re-probe HTTP backends stuck at `unreachable`, on a per-backend exponential
   * backoff, so a backend that was merely unreachable when the gateway booted
   * (or during a transient network blip) recovers WITHOUT a restart or a manual
   * `POST /admin/inference/backends/:key/probe`. Config-change re-probing stays
   * in {@link loadConfig}; this is the time-based recovery path a periodic task
   * drives.
   *
   * `unreachable` is the only latch worth healing here: a `reachable` backend is
   * already usable, and `ok` is healthy. A still-failing backend has its next
   * eligible probe pushed out `base·2^(n-1)` (capped), so a persistently-down
   * backend (e.g. a rejected API key) is not hammered.
   *
   * @param nowMs current epoch ms (injected for testability)
   * @returns down = unreachable backends; probed = of those, how many were due
   *   and re-probed this call; recovered = how many became usable.
   */
  async reprobeUnavailable(
    nowMs: number,
    backoff: { baseMs: number; maxMs: number } = {
      baseMs: DEFAULT_REPROBE_BASE_MS,
      maxMs: DEFAULT_REPROBE_MAX_MS,
    },
  ): Promise<{ down: number; probed: number; recovered: number }> {
    // Drop backoff state for backends no longer unreachable (recovered via a
    // config-change probe, or removed) so a future outage starts fresh.
    for (const key of [...this.reprobeBackoff.keys()]) {
      if (this.httpBackends.get(key)?.status.status !== "unreachable") {
        this.reprobeBackoff.delete(key);
      }
    }
    const down = [...this.httpBackends.entries()].filter(
      ([, e]) => e.status.status === "unreachable",
    );
    let probed = 0;
    let recovered = 0;
    await Promise.all(
      down.map(async ([key]) => {
        const state = this.reprobeBackoff.get(key);
        if (state && state.nextAt > nowMs) return; // still backing off
        probed++;
        const result = await this.probeBackend(key);
        if (result.inconclusive) {
          // The probe measured this process, not the backend. Retry soon and
          // leave the attempt count alone — otherwise a stretch of local
          // congestion walks the backoff up to its cap and keeps a healthy
          // provider switched off long after the congestion clears.
          this.reprobeBackoff.set(key, {
            attempts: state?.attempts ?? 0,
            nextAt: nowMs + INCONCLUSIVE_REPROBE_MS,
          });
        } else if (result.status === "unreachable") {
          const attempts = (state?.attempts ?? 0) + 1;
          const delay = Math.min(backoff.maxMs, backoff.baseMs * 2 ** (attempts - 1));
          this.reprobeBackoff.set(key, { attempts, nextAt: nowMs + delay });
        } else {
          this.reprobeBackoff.delete(key);
          recovered++;
        }
      }),
    );
    return { down: down.length, probed, recovered };
  }

  /**
   * Probe a single HTTP backend through its configured credentials, update
   * its stored status, and return the outcome (including a failure reason).
   * The request carries the backend's API key — the registry owns the key;
   * the overview never exposes it — so this is the one authoritative
   * reachability check. The `/admin/.../probe` route and the periodic
   * re-probe both go through here, which keeps the "Test" result and the
   * row status in lockstep.
   *
   * A probe that could not be run fairly returns `inconclusive` rather than a
   * verdict — see {@link sampleLoopLag}. Callers must not treat that as
   * evidence against the backend.
   */
  async probeBackend(key: string): Promise<ProbeOutcome> {
    const entry = this.httpBackends.get(key);
    if (!entry) {
      return { status: "unreachable", models: [], reason: this.notChatBackendReason(key) };
    }
    if (entry.config.apiKeySecretError) {
      const reason = entry.config.apiKeySecretError;
      entry.status = {
        type: "http",
        url: entry.config.url,
        status: "unreachable",
        hasApiKey: false,
        reason,
        reasonCode: "api_key_missing",
      };
      return { status: "unreachable", models: [], reason };
    }
    const url = entry.config.url.replace(/\/+$/, "");
    const prefix = normalizeApiPathPrefix(entry.config.apiPathPrefix);
    const hasApiKey = !!entry.config.apiKey;
    const lag = sampleLoopLag();
    try {
      // AssemblyAI lists no models: its keyless warm-up call shows the service
      // answers, and the key is checked when a model is assigned.
      const assemblyAi = isAssemblyAi(entry.config);
      const headers: Record<string, string> = assemblyAi
        ? assemblyAiHeaders(ASSEMBLYAI_MODELS[0]!, undefined)
        : {};
      if (entry.config.apiKey && !assemblyAi) {
        headers["Authorization"] = `Bearer ${entry.config.apiKey}`;
      }
      // On a confidential backend the first request verifies the enclave;
      // a failed verification throws here and the backend is unreachable.
      const res = await fetchWithInferenceUrlPolicy(
        `${url}${prefix}${assemblyAi ? ASSEMBLYAI_WARM_PATH : "/models"}`,
        {
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
          headers,
        },
        this.backendFetchPolicy(entry.config),
      );
      if (res.ok) {
        const models = assemblyAi ? [...ASSEMBLYAI_MODELS] : extractModelIds(await res.json());
        if (assemblyAi) await res.body?.cancel().catch(() => undefined);
        entry.status = {
          type: "http",
          url: entry.config.url,
          status: "ok",
          models,
          hasApiKey,
          ...this.attestationStatus(entry.config),
        };
        this.consecutiveHolds.delete(key);
        log.info(`HTTP backend "${key}" probed OK: ${models.length} model(s)`);
        return { status: "ok", models };
      }
      const reason = `HTTP ${res.status}`;
      // The host answered, so it's reachable — only `/v1/models` failed. Some
      // backends (e.g. Fireworks, whose `/v1/models` lists dedicated
      // deployments and 500s when there are none) serve inference fine despite
      // a broken model-list endpoint. Report `reachable` so the backend stays
      // usable with a manually-assigned model. An auth failure is the
      // exception: a rejected key means inference would fail too, so keep it
      // `unreachable` to surface the misconfiguration loudly.
      const authFailure = res.status === 401 || res.status === 403;
      const status = authFailure ? "unreachable" : "reachable";
      entry.status = {
        type: "http",
        url: entry.config.url,
        status,
        hasApiKey,
        reason,
        ...this.attestationStatus(entry.config),
      };
      this.consecutiveHolds.delete(key);
      log.warn(`HTTP backend "${key}" probe ${status}: ${reason}`);
      return { status, models: [], reason };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const reasonCode =
        err instanceof InferenceUrlPolicyError && err.code === "remote_inference_disabled"
          ? err.code
          : undefined;
      const lagMs = lag.worstMs();
      const holds = this.consecutiveHolds.get(key) ?? 0;
      if (!reasonCode && lagMs > LOOP_LAG_STARVATION_MS && holds < MAX_CONSECUTIVE_HOLDS) {
        // The loop fell far enough behind during this probe that the failure
        // describes this process. Keep whatever the backend last actually
        // demonstrated — condemning it here is how a busy gateway takes a
        // healthy provider down with it. A backend still mid-first-probe has
        // demonstrated nothing, so it reports unreachable; `inconclusive`
        // still keeps the backoff flat, so it is re-asked shortly rather than
        // written off.
        this.consecutiveHolds.set(key, holds + 1);
        const prior = entry.status.status;
        const held = prior === "probing" ? "unreachable" : prior;
        entry.status = {
          ...entry.status,
          status: held,
          reason: `${STARVED_PROBE_REASON} (${reason})`,
          ...this.attestationStatus(entry.config),
        };
        log.warn(
          `HTTP backend "${key}" probe inconclusive: event loop fell ${Math.round(lagMs)}ms ` +
            `behind during it — holding "${held}" (${holds + 1}/${MAX_CONSECUTIVE_HOLDS})`,
        );
        return { status: held, models: entry.status.models ?? [], reason, inconclusive: true };
      }
      this.consecutiveHolds.delete(key);
      entry.status = {
        type: "http",
        url: entry.config.url,
        status: "unreachable",
        hasApiKey,
        reason,
        reasonCode,
        ...this.attestationStatus(entry.config),
      };
      log.warn(`HTTP backend "${key}" unreachable: ${reason}`);
      return { status: "unreachable", models: [], reason };
    } finally {
      lag.stop();
      this.stateRevision += 1;
    }
  }

  /** The fetch policy for a request to a backend's OpenAI-compatible API. */
  private backendFetchPolicy(
    config: ChatBackendConfig,
    allowRemoteInference = this.allowRemoteInference,
  ): InferenceFetchPolicy {
    return {
      allowRemoteInference,
      ...(config.confidential ? { confidential: config.confidential } : {}),
    };
  }

  /** A confidential backend's verification so far, for its status row. */
  private attestationStatus(config: ChatBackendConfig): { confidential?: ConfidentialAttestation } {
    if (!config.confidential) return {};
    const { report: _report, ...summary } = confidentialAttestation(config.confidential);
    return { confidential: summary };
  }

  /**
   * The full evidence of a confidential backend's enclave: the summary and
   * the provider's verification document. With `fresh`, the enclave is
   * verified again first and the backend's status follows the new result.
   * Undefined for a backend that is not confidential or does not exist.
   */
  async backendAttestation(
    key: string,
    opts: { fresh?: boolean } = {},
  ): Promise<ConfidentialAttestationReport | undefined> {
    const entry = this.httpBackends.get(key);
    const confidential = entry?.config.confidential;
    if (!entry || !confidential) return undefined;
    if (opts.fresh) {
      if (!this.allowRemoteInference) {
        return {
          ...confidentialAttestation(confidential),
          state: "failed",
          error: CLOUD_EGRESS_DISABLED_REASON,
        };
      }
      const report = await verifyConfidentialChannel(
        confidential,
        sealedRequestFetch({ allowRemoteInference: this.allowRemoteInference }),
        { fresh: true },
      );
      await this.probeBackend(key);
      return report;
    }
    return confidentialAttestation(confidential);
  }

  /** Why a backend cannot be probed or verified on an OpenAI-compatible API. */
  private notChatBackendReason(key: string): string {
    return this.backendConfigs.has(key)
      ? `Backend "${key}" serves only decision models; it has no OpenAI-compatible API`
      : `unknown backend "${key}"`;
  }

  /** Forget every cached capability verdict for a backend. */
  private clearVerifyCache(key: string): void {
    const prefix = `${key}::`;
    for (const k of this.verifyCache.keys()) {
      if (k.startsWith(prefix)) this.verifyCache.delete(k);
    }
  }

  private resolveBackendSecrets<T extends HttpBackendConfig>(
    key: string,
    cfg: T,
  ): T & { apiKeySecretError?: string } {
    if (!cfg.apiKeySecret) return cfg;
    if (!parseConfigSecretRef(cfg.apiKeySecret)) {
      const reason = `HTTP backend "${key}" API key secret reference is invalid`;
      log.warn(reason);
      const next: T & { apiKeySecretError?: string } = { ...cfg, apiKeySecretError: reason };
      delete next.apiKey;
      return next;
    }
    const value = readConfigSecretRefSync(cfg.apiKeySecret, { configDir: this.configDir });
    if (!value) {
      const reason = `HTTP backend "${key}" API key secret is missing or unreadable`;
      log.warn(reason);
      const next: T & { apiKeySecretError?: string } = { ...cfg, apiKeySecretError: reason };
      delete next.apiKey;
      return next;
    }
    return { ...cfg, apiKey: value };
  }

  /**
   * Behavioral confirm: issue one minimal capability call for `(backend,
   * model, role)` and report whether the backend can actually serve it. The
   * `/v1/models` protocol advertises no purpose, so a name heuristic otherwise
   * decides model→role fit; this is the authoritative check. On-demand only
   * (never auto-probed per model on page load) and cached per
   * `(backend, model, role)`
   *
   * Probe per role: embeddings (`/embeddings`) and chat (`/chat/completions`,
   * with a Responses-API retry for agent-class models).
   * `transcriber`/`ocr` aren't behaviorally probed (binary audio/image
   * payloads) and report unsupported with a clear reason.
   */
  async verifyModel(
    key: string,
    model: string,
    role: CapabilityRole,
    opts: { force?: boolean; allowRemoteInference?: true } = {},
  ): Promise<CapabilityVerdict> {
    const cacheKey = `${key}::${model}::${role}`;
    if (!opts.force) {
      const cached = this.verifyCache.get(cacheKey);
      if (cached) return cached;
    }

    const entry = this.httpBackends.get(key);
    if (!entry) {
      return { role, model, supported: false, detail: this.notChatBackendReason(key) };
    }
    if (entry.config.apiKeySecretError) {
      return { role, model, supported: false, detail: entry.config.apiKeySecretError };
    }
    if (!model) {
      return { role, model, supported: false, detail: "no model specified" };
    }

    const url = entry.config.url.replace(/\/+$/, "");
    const prefix = normalizeApiPathPrefix(entry.config.apiPathPrefix);
    const auth: Record<string, string> = isAssemblyAi(entry.config)
      ? assemblyAiHeaders(model, entry.config.apiKey)
      : entry.config.apiKey
        ? { Authorization: `Bearer ${entry.config.apiKey}` }
        : {};

    const send = (
      path: string,
      init: { headers: Record<string, string>; body: BodyInit; timeoutMs: number },
    ): Promise<Response> =>
      fetchWithInferenceUrlPolicy(
        `${url}${prefix}${path}`,
        {
          method: "POST",
          headers: { ...auth, ...init.headers },
          body: init.body,
          signal: AbortSignal.timeout(init.timeoutMs),
        },
        this.backendFetchPolicy(entry.config, opts.allowRemoteInference),
      );

    const verdict =
      role === "image-captioner"
        ? await this.probeCaptioner(key, model, opts.allowRemoteInference)
        : await this.runCapabilityProbe(
            role,
            model,
            send,
            backendTranscriptionProtocol(entry.config),
          );
    // A verdict reached without an answer from the backend is not knowledge
    // about it; it is reported but not kept, so the next verification asks
    // again instead of repeating a timeout from boot for the gateway's life.
    if (!verdict.inconclusive) this.verifyCache.set(cacheKey, verdict);
    else this.verifyCache.delete(cacheKey);
    this.stateRevision += 1;
    log.info(
      `verify ${key}/${model} as ${role}: ${verdict.supported ? "supported" : verdict.inconclusive ? "inconclusive" : "unsupported"} — ${verdict.detail}`,
    );
    return verdict;
  }

  /**
   * Whether an assignment may be written. The image model is asked to embed a
   * picture, and one that cannot is refused, as is anything but an HTTP
   * backend. A model for image descriptions is asked what two pictures show;
   * a cloud account's model is asked by the caller, which owns those runtimes.
   * For the transcriber, an HTTP backend is asked to transcribe one
   * second of audio, and a
   * backend that answers it cannot (no transcription endpoint, an unknown
   * model, a rejected key) is refused with that answer, so the operator learns
   * it at assignment time rather than from a log line after voice notes have
   * gone untranscribed. A backend that gives no answer (down, still loading)
   * is let through and stays usable; the re-probe task verifies it again
   * until it answers. A backend the registry has not loaded yet (declared in
   * the same config write) is let through too; the reload verifies it.
   */
  async vetAssignment(
    role: CapabilityRole,
    value: AssignmentValue,
    opts: {
      /** The write that assigns it is also what allows remote models. */
      allowRemoteInference?: true;
    } = {},
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!VETTED_ROLES.has(role) || value === null) return { ok: true };
    const resolved = this.resolveValue(role, value);
    if (role === "image-embedder" && resolved.kind !== "http" && resolved.kind !== "unresolved") {
      return { ok: false, reason: IMAGE_EMBEDDER_BACKEND_REASON };
    }
    if (
      role === "image-captioner" &&
      !["http", "anthropic", "codex", "claude-code", "unresolved"].includes(resolved.kind)
    ) {
      return { ok: false, reason: IMAGE_CAPTIONER_BACKEND_REASON };
    }
    if (resolved.kind !== "http" || !resolved.model) return { ok: true };
    const verdict = await this.verifyModel(resolved.backendKey, resolved.model, role, {
      ...opts,
      force: true,
    });
    if (verdict.supported || verdict.inconclusive) return { ok: true };
    return {
      ok: false,
      reason:
        role === "transcriber"
          ? `Backend "${resolved.backendKey}" cannot transcribe with ${resolved.model}: ${verdict.detail}`
          : role === "image-captioner"
            ? `Backend "${resolved.backendKey}" cannot describe pictures with ${resolved.model}: ${verdict.detail}`
            : `Backend "${resolved.backendKey}" cannot search images with ${resolved.model}: ${verdict.detail}`,
    };
  }

  /** Show the model two pictures, through the same client that will describe the rest. */
  private async probeCaptioner(
    key: string,
    model: string,
    allowRemoteInference?: true,
  ): Promise<CapabilityVerdict> {
    const role = "image-captioner";
    const resolved = this.resolveValue(role, `${key}/${model}`);
    if (resolved.kind !== "http") {
      return { role, model, supported: false, detail: IMAGE_CAPTIONER_BACKEND_REASON };
    }
    try {
      const verdict = await probeVision(
        new HttpCompleter({
          baseUrl: resolved.url,
          apiPathPrefix: resolved.apiPathPrefix,
          model,
          apiKey: this.getBackendApiKey(key),
          allowRemoteInference: allowRemoteInference ?? resolved.allowRemoteInference,
          confidential: resolved.confidential,
          protocol: resolved.protocol,
          modelControls: resolved.modelControls,
          modelBehavior: resolved.modelBehavior,
          timeoutMs: VISION_PROBE_TIMEOUT_MS,
        }),
      );
      return verdict.sees
        ? { role, model, supported: true, detail: "the model named the colours of test pictures" }
        : { role, model, supported: false, detail: verdict.detail };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { role, model, supported: false, detail, inconclusive: true };
    }
  }

  /**
   * Verify the transcriber the config assigns, when it is an HTTP backend
   * with a model, so its resolution carries the verdict. Run after the boot
   * probe, whenever the assignment or a backend changes, and by the re-probe
   * task while {@link transcriberAwaitsVerification}; a verdict already
   * cached is reused.
   */
  async verifyAssignedTranscriber(): Promise<CapabilityVerdict | null> {
    const resolved = this.resolve("transcriber");
    if (resolved.kind !== "http" || !resolved.model || !resolved.available) return null;
    return this.verifyModel(resolved.backendKey, resolved.model, "transcriber");
  }

  /**
   * Whether the assigned transcriber is an HTTP backend that answers its
   * model list but has not answered a transcription probe yet: a backend that
   * was still loading its model at boot, or unreachable for the probe only.
   * The re-probe task verifies it again until it answers.
   */
  transcriberAwaitsVerification(): boolean {
    const resolved = this.resolve("transcriber");
    if (resolved.kind !== "http" || !resolved.model || !resolved.available) return false;
    return !this.verifyCache.has(`${resolved.backendKey}::${resolved.model}::transcriber`);
  }

  private async runCapabilityProbe(
    role: CapabilityRole,
    model: string,
    send: (
      path: string,
      init: { headers: Record<string, string>; body: BodyInit; timeoutMs: number },
    ) => Promise<Response>,
    pinnedTranscription?: TranscriptionProtocol,
  ): Promise<CapabilityVerdict> {
    const post = (path: string, body: unknown): Promise<Response> =>
      send(path, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        timeoutMs: PROBE_TIMEOUT_MS,
      });
    const fail = (detail: string): CapabilityVerdict => ({ role, model, supported: false, detail });
    const ok = (detail: string): CapabilityVerdict => ({ role, model, supported: true, detail });
    const inconclusive = (detail: string): CapabilityVerdict => ({
      role,
      model,
      supported: false,
      detail,
      inconclusive: true,
    });
    const errorDetail = async (res: Response): Promise<string> => {
      const body = await res.text().catch(() => "");
      let msg = body.trim().slice(0, 160);
      try {
        const j = JSON.parse(body) as { error?: { message?: string }; detail?: string };
        msg = (j.error?.message ?? j.detail ?? msg).slice(0, 160);
      } catch {
        /* keep raw */
      }
      return `HTTP ${res.status}${msg ? `: ${msg}` : ""}`;
    };

    try {
      if (role === "embedder") {
        const res = await post("/embeddings", { model, input: "capability check" });
        if (!res.ok) return fail(await errorDetail(res));
        const json = (await res.json()) as { data?: Array<{ embedding?: unknown }> };
        const dim = Array.isArray(json.data?.[0]?.embedding) ? json.data![0]!.embedding!.length : 0;
        return dim > 0
          ? ok(`embeddings endpoint returned a ${dim}-dim vector`)
          : fail("embeddings endpoint returned no vector");
      }

      if (role === "image-embedder") {
        const verdict = await detectDialect(model, post);
        if (verdict.dialect) return ok("the model matched test pictures to their descriptions");
        const { status, mismatched } = verdict;
        if (mismatched) {
          return fail(
            "it embeds pictures and words here, but does not relate the two: test pictures did not match their descriptions. Check how the server runs it, or choose another model, such as Qwen3-VL-Embedding.",
          );
        }
        // A key, a quota or a server still starting says nothing about the model.
        return isBackendFault(status) && status !== 401 && status !== 403
          ? inconclusive(`HTTP ${status}`)
          : fail(
              status === 401 || status === 403
                ? `HTTP ${status}: the backend refused the key`
                : "it does not embed pictures here. Choose a model that embeds both pictures and text, such as Qwen3-VL-Embedding.",
            );
      }

      if (
        role === "agent" ||
        role === "privacy-reviewer" ||
        role === "background-agent" ||
        role === "watch-compiler" ||
        role === "watch-judge" ||
        role === "entailment-verifier"
      ) {
        const res = await post("/chat/completions", {
          model,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 1,
          stream: false,
        });
        if (res.ok) return ok("chat-completions endpoint served the request");
        // Agent roles only: a Responses-only model 404s on chat-completions.
        //The entailment-verifier loader speaks only chat-completions,
        // so a Responses-only model is genuinely unsupported for it and the
        // retry would report a false positive.
        if (role !== "entailment-verifier" && role !== "watch-judge" && res.status === 404) {
          const detail = await errorDetail(res);
          if (/v1\/responses/i.test(detail) || /not a chat model/i.test(detail)) {
            const r2 = await post("/responses", { model, input: "ping", stream: false });
            return r2.ok
              ? ok("served via the Responses API (/responses)")
              : fail(`chat-completions 404 and /responses failed: ${await errorDetail(r2)}`);
          }
          return fail(detail);
        }
        return fail(await errorDetail(res));
      }

      if (role === "transcriber") {
        return await this.probeTranscriber(model, send, ok, fail, errorDetail, pinnedTranscription);
      }

      return fail(`behavioral probe not supported for the "${role}" role`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      // No answer is not a refusal: the backend may be down, still loading
      // its model, or blocked by the URL policy until the operator allows it.
      return role === "transcriber" || role === "image-embedder"
        ? inconclusive(detail)
        : fail(detail);
    }
  }

  /**
   * One second of a quiet tone, as WAV, to the protocol the backend config
   * pins or, unset, to the transcription API first and then to a chat
   * completion carrying the audio. The verdict is about the endpoint and the
   * model, not the words, so the transcript is not inspected beyond being
   * present, except that an answer in Qwen3-ASR's own format shows a model
   * that takes about a minute at a time, which the verdict records. A backend
   * on AssemblyAI is asked through its own API only.
   */
  private async probeTranscriber(
    model: string,
    send: (
      path: string,
      init: { headers: Record<string, string>; body: BodyInit; timeoutMs: number },
    ) => Promise<Response>,
    ok: (detail: string) => CapabilityVerdict,
    fail: (detail: string) => CapabilityVerdict,
    errorDetail: (res: Response) => Promise<string>,
    pinned?: TranscriptionProtocol,
  ): Promise<CapabilityVerdict> {
    if (pinned === "assemblyai") {
      const { body, contentType } = assemblyAiRequestBody(probePcm());
      const res = await send(ASSEMBLYAI_TRANSCRIBE_PATH, {
        headers: { "Content-Type": contentType },
        body,
        timeoutMs: TRANSCRIBE_PROBE_TIMEOUT_MS,
      });
      // Busy, starting its model or failing on its own side says nothing
      // about the key or the model, so it is no ground to refuse them.
      if (res.status === 429 || res.status >= 500) throw new Error(await errorDetail(res));
      if (!res.ok) return fail(await errorDetail(res));
      const json = (await res.json().catch(() => null)) as { text?: unknown } | null;
      return typeof json?.text === "string"
        ? {
            // AssemblyAI answers an id it does not know with its current model
            // and never names the model it used, so only a listed id is known.
            ...ok(
              ASSEMBLYAI_MODELS.includes(model)
                ? "AssemblyAI returned a transcript"
                : `AssemblyAI returned a transcript, but it does not check model names: "${model}" is not a model Omnesis knows, and AssemblyAI may be using another`,
            ),
            transcription: { protocol: pinned },
          }
        : fail("AssemblyAI answered without a transcript");
    }

    const wav = probeWav();
    const found = (
      protocol: TranscriptionProtocol,
      detail: string,
      text: string,
    ): CapabilityVerdict => {
      const shortWindow =
        protocol === "chat-audio" || parseTranscriptText(text).language !== undefined;
      return {
        ...ok(detail),
        transcription: {
          protocol,
          ...(shortWindow ? { maxChunkSeconds: DEFAULT_CHAT_AUDIO_CHUNK_SECONDS } : {}),
        },
      };
    };

    if (pinned !== "chat-audio") {
      const { body, contentType } = encodeMultipart(
        [
          ["model", model],
          ["response_format", "json"],
        ],
        { name: "file", filename: "probe.wav", contentType: "audio/wav", data: wav },
      );
      const res = await send("/audio/transcriptions", {
        headers: { "Content-Type": contentType },
        body,
        timeoutMs: TRANSCRIBE_PROBE_TIMEOUT_MS,
      });
      if (res.ok) {
        const json = (await res.json().catch(() => null)) as { text?: unknown } | null;
        return typeof json?.text === "string"
          ? found("audio", "transcription endpoint returned a transcript", json.text)
          : fail("transcription endpoint answered without a transcript");
      }
      const detail = await errorDetail(res);
      // A 404 is the route missing (a chat-only server) unless the body
      // names the model: speaches answers 404 for a model it has not
      // downloaded yet, and that message is the one to show.
      const routeMissing =
        (res.status === 404 || res.status === 405 || res.status === 501) && !/model/i.test(detail);
      if (!routeMissing || pinned === "audio") {
        return fail(
          routeMissing
            ? `no transcription endpoint (HTTP ${res.status} from /audio/transcriptions). This backend serves chat or embeddings only; a transcriber needs a server that implements the OpenAI audio transcription API, such as whisper-server, speaches or vLLM.`
            : detail,
        );
      }
      // No transcription endpoint: the model may still be a speech model
      // behind the chat API.
    }

    const res = await send("/chat/completions", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(chatAudioRequestBody(model, probePcm(), TRANSCRIBE_INSTRUCTION)),
      timeoutMs: TRANSCRIBE_PROBE_TIMEOUT_MS,
    });
    if (res.ok) {
      const text = transcriptFromChatCompletion(await res.json().catch(() => null));
      return text !== null
        ? found("chat-audio", "chat completion transcribed the audio", text)
        : fail("chat completion answered without a transcript");
    }
    const detail = await errorDetail(res);
    return fail(
      pinned === "chat-audio"
        ? detail
        : `no transcription endpoint, and the chat API refused the audio (${detail}). This backend serves chat or embeddings only; a transcriber needs a speech model, served through the OpenAI audio transcription API (whisper-server, speaches, vLLM) or a chat API that accepts audio.`,
    );
  }

  /**
   * Roles whose assignment is *degraded* — it points at a model or backend
   * that doesn't resolve (a typo, a removed backend, a stale id). These are
   * the `unresolved` resolutions. Disabled and inherited roles have no
   * assignment of their own to report.
   *
   * Fail-loud signal: surfaced onto `/status` (and `omnesis status`) as
   * `configHealth.degradedRoles` so a capability silently disabling itself
   * because of a typo'd assignment becomes a named, queryable error instead
   * of only a log line.
   */
  degradedAssignments(): DegradedRole[] {
    const degraded: DegradedRole[] = [];
    for (const role of CAPABILITY_ROLES) {
      // Report an inherited configuration error only on the role that owns it.
      if (this.assignmentRole(role) !== role) continue;
      const resolved = this.resolve(role);
      if (resolved.kind === "unresolved") {
        degraded.push({ role, reason: resolved.reason });
      } else if (
        (resolved.kind === "anthropic" ||
          resolved.kind === "codex" ||
          resolved.kind === "claude-code") &&
        !resolved.allowRemoteInference &&
        CLOUD_CAPABLE_ROLES.has(role)
      ) {
        // A cloud backend selected while remote inference is off can't run —
        // flag it so /status shows the contradiction rather than a healthy role.
        // Scoped to roles that can actually use a cloud backend so a nonsensical
        // cloud assignment on a local-only role isn't given "enable remote
        // inference" advice it can't act on.
        degraded.push({ role, reason: resolved.reason ?? CLOUD_EGRESS_DISABLED_REASON });
      }
    }
    return degraded;
  }

  /**
   * Project the degraded assignments into the `/status` config-health shape:
   * the degraded roles plus a single one-line summary (`lastConfigError`,
   * null when nothing is degraded) naming the affected roles.
   */
  configHealth(): ConfigHealth {
    const degradedRoles = this.degradedAssignments();
    const lastConfigError =
      degradedRoles.length === 0
        ? null
        : `Inference config degraded: ${degradedRoles
            .map((d) => `${d.role} (${d.reason})`)
            .join("; ")}`;
    return { degradedRoles, lastConfigError };
  }

  /** Only discover health for capability cards offered in the current mode. */
  modelHealth(): ModelHealth {
    return {
      warnings: this.health.snapshot().warnings.filter((warning) => {
        const metadata = CAPABILITY_METADATA[warning.role];
        if (isImageRole(warning.role) && !this.imageRolesEnabled()) return false;
        return !metadata.hidden && (!metadata.experimental || experimentalVisible());
      }),
    };
  }

  /** Snapshot for the API response (GET /admin/models). */
  getOverview(): InferenceOverview {
    const backends: Record<string, BackendStatus> = {};
    backends["local"] = { type: "local", status: "ok" };
    for (const [key, config] of this.backendConfigs) {
      const preset = findPreset(config.preset, {
        url: config.url,
        decisionUrl: config.decision?.url,
      });
      const decision = this.decisionEndpoints.get(key);
      const shared = {
        ...(preset ? { preset: preset.id } : {}),
        ...(decision ? { decision: this.decisionStatus(decision) } : {}),
      };
      const entry = this.httpBackends.get(key);
      if (!entry) {
        // Nothing to probe: the row reports only whether the key can be read.
        backends[key] = {
          type: "http",
          status: config.apiKeySecretError ? "unreachable" : "ok",
          hasApiKey: !!config.apiKey,
          ...(config.apiKeySecretError ? { reason: config.apiKeySecretError } : {}),
          ...shared,
        };
        continue;
      }
      const verdicts = [...this.verifyCache.entries()]
        .filter(([cacheKey]) => cacheKey.startsWith(`${key}::`))
        .map(([, verdict]) => verdict);
      backends[key] = {
        ...entry.status,
        modelRoles: this.classifyBackendModels(key, entry),
        ...(isAssemblyAi(entry.config) ? { transcriptionOnly: true as const } : {}),
        ...(verdicts.length > 0 ? { verdicts } : {}),
        apiPathPrefix: entry.config.apiPathPrefix,
        protocol: entry.config.protocol,
        ...shared,
      };
    }
    if (this.checkAnthropicKey()) {
      backends["anthropic"] = this.getAnthropicStatus() ?? {
        type: "anthropic",
        status: "ok",
        hasApiKey: true,
      };
    }
    // Resolve every known role so the overview never drifts when a new
    // CapabilityRole is added (e.g. the subagent roles).
    const assignments = Object.fromEntries(
      CAPABILITY_ROLES.map((role) => [role, this.resolve(role)]),
    ) as Record<CapabilityRole, ResolvedAssignment>;
    return {
      allowRemoteInference: this.allowRemoteInference,
      backends,
      assignments,
      typesafe: {
        url: this.typesafeUrl,
        selfHosted: isSelfHostedTypeSafeUrl(this.typesafeUrl),
        onHost: isLoopbackInferenceUrl(this.typesafeUrl),
      },
      decisionChatModels: experimentalEnabled(),
      health: this.modelHealth(),
    };
  }

  /**
   * Classify every candidate model for an HTTP backend into the capability
   * roles it can serve. Candidates are the probed served-models only — an
   * unprobed backend surfaces no suggestions rather than a potentially stale
   * hardcoded list. `/v1/models` never advertises purpose, so this is derived
   * from the model id (see `classifyModelRoles`).
   */
  private classifyBackendModels(
    backendKey: string,
    entry: { config: ChatBackendConfig; status: BackendStatus },
  ): Record<string, CapabilityRole[]> {
    if (isAssemblyAi(entry.config)) {
      return Object.fromEntries(
        (entry.status.models ?? []).map((model) => [model, ["transcriber" as const]]),
      );
    }
    const roles = classifyModels([...(entry.status.models ?? [])]);
    if (
      speechToSpeechAssignment(`${backendKey}/${SPEECH_TO_SPEECH_MODEL}`, {
        [backendKey]: entry.config,
      })
    )
      roles[SPEECH_TO_SPEECH_MODEL] = ["speech-to-speech"];
    if (!this.getModelControls) return roles;
    for (const [model, suggestions] of Object.entries(roles)) {
      const facts = this.getModelControls(
        backendKey,
        model,
        entry.config.url,
        entry.config.protocol ?? "chat-completions",
      );
      if (facts.source !== "models.dev" || !facts.modalities) continue;
      const input = new Set(facts.modalities.input);
      const output = new Set(facts.modalities.output);
      roles[model] = suggestions.filter((role) => {
        if (role === "speech-to-speech") return true;
        if (role === "transcriber") return input.has("audio") && output.has("text");
        if (role === "ocr") return (input.has("image") || input.has("pdf")) && output.has("text");
        if (role === "embedder") return input.has("text") && output.has("text");
        if (role === "image-captioner") return input.has("image") && output.has("text");
        if (role === "image-embedder") return input.has("image") && input.has("text");
        if (!input.has("text") || !output.has("text")) return false;
        if (
          (role === "agent" || role === "background-agent" || role === "watch-compiler") &&
          facts.toolCall === false
        )
          return false;
        return true;
      });
    }
    return roles;
  }

  private decisionStatus(cfg: DecisionEndpointConfig): BackendDecisionStatus {
    return {
      url: cfg.url,
      protocol: cfg.protocol ?? "systemone",
      auth: cfg.auth ?? "bearer",
      onHost: isLoopbackInferenceUrl(cfg.url),
      hasApiKey: !!cfg.apiKey,
      ...(cfg.apiKeySecretError ? { apiKeySecretError: cfg.apiKeySecretError } : {}),
    };
  }

  /** Return the API key for a named HTTP backend, if configured. */
  getBackendApiKey(key: string): string | undefined {
    return this.backendConfigs.get(key)?.apiKey;
  }

  /**
   * A backend's API key for a request to `url`, or undefined when the backend
   * has no key or `url` is on a host the key does not already go to: the
   * backend's own APIs and its provider's decision API.
   */
  getBackendApiKeyForUrl(key: string, url: string): string | undefined {
    const cfg = this.backendConfigs.get(key);
    if (!cfg?.apiKey) return undefined;
    const target = originOf(url);
    if (!target) return undefined;
    const preset = findPreset(cfg.preset, cfg.url ? { url: cfg.url } : {});
    const own = [cfg.url, cfg.decision?.url, preset?.decision?.url].map((u) => u && originOf(u));
    return own.includes(target) ? cfg.apiKey : undefined;
  }

  /** Whether `inference.backends` declares a backend of that name. */
  hasBackend(key: string): boolean {
    return this.backendConfigs.has(key);
  }

  async dispose(): Promise<void> {}

  // ── Private resolution helpers ──────────────────────────────────────

  private resolveLocalModel(role: CapabilityRole, idOrFilename: string): ResolvedLocal {
    // Normalise: if it ends with .gguf, try filename lookup first
    let catalogId = idOrFilename;
    let catalogEntry = this.lookupCatalogEntry(idOrFilename);

    if (!catalogEntry && idOrFilename.endsWith(".gguf")) {
      const byFilename = getCatalogEntryByFilename(idOrFilename);
      if (byFilename) {
        catalogEntry = byFilename;
        catalogId = byFilename.id;
      } else {
        // Strip .gguf suffix and try as id
        catalogId = idOrFilename.replace(/\.gguf$/i, "");
        catalogEntry = this.lookupCatalogEntry(catalogId);
      }
    }

    const ggufEntry =
      catalogEntry?.kind === "gguf" ? (catalogEntry as GgufCatalogEntry) : undefined;
    const filename = ggufEntry?.filename ?? idOrFilename;
    const modelPath = join(this.modelsDir, filename);

    // Check availability: manifest first, then stat
    const manifest = this.getManifest();
    const manifestEntry = findManifestEntry(manifest, catalogId);
    const fileExists = manifestEntry
      ? existsSync(join(this.modelsDir, manifestEntry.filename))
      : existsSync(modelPath);

    const embedDim =
      ggufEntry && typeof ggufEntry.embedDim === "number" ? ggufEntry.embedDim : undefined;
    // A decision is read from a chat model's next token; an embedding or
    // speech model in the catalog has none to give.
    const notAChatModel =
      role === "decision" && ggufEntry !== undefined && !ggufEntry.roles.includes("agent");

    return {
      role,
      kind: "local",
      catalogId,
      catalogEntry: ggufEntry,
      modelPath: manifestEntry ? join(this.modelsDir, manifestEntry.filename) : modelPath,
      embedDim,
      available: fileExists && !notAChatModel,
      reason: notAChatModel
        ? `${catalogId} is not a chat model; the Decision model needs one`
        : fileExists
          ? undefined
          : `Model file not found at ${modelPath}`,
      ...(!notAChatModel && !fileExists ? { reasonCode: "model_not_downloaded" as const } : {}),
    };
  }

  private resolveAnthropicModel(
    role: CapabilityRole,
    fullId: string,
    apiModelId: string,
  ): ResolvedAnthropic {
    const catalogEntry = this.lookupCatalogEntry(fullId);
    const anthropicEntry = catalogEntry?.kind === "anthropic-api" ? catalogEntry : undefined;
    const allowRemoteInference = this.allowRemoteInference;
    const available = this.checkAnthropicKey();

    return {
      role,
      kind: "anthropic",
      catalogId: fullId,
      catalogEntry: anthropicEntry,
      apiModelId,
      allowRemoteInference,
      available,
      // Remote-inference-off is a more fundamental block than a missing key —
      // the backend cannot run off-host regardless — so surface it first.
      reason: !allowRemoteInference
        ? CLOUD_EGRESS_DISABLED_REASON
        : available
          ? undefined
          : "Anthropic API key not configured. Set it from the portal's Settings → Models tab.",
      ...(!allowRemoteInference
        ? { reasonCode: "remote_inference_disabled" as const }
        : available
          ? {}
          : { reasonCode: "api_key_missing" as const }),
    };
  }

  private resolveHttpAssignment(
    role: CapabilityRole,
    backendKey: string,
    model: string,
  ): ResolvedAssignment {
    const entry = this.httpBackends.get(backendKey);
    if (!entry) {
      return {
        role,
        kind: "unresolved",
        reason: `HTTP backend "${backendKey}" not declared in inference.backends`,
      };
    }

    if (role === "decision" && entry.config.protocol === "responses") {
      return {
        role,
        kind: "unresolved",
        reason:
          "The Decision model requires an HTTP backend using Chat Completions; Responses-only backends cannot serve it",
      };
    }

    if (role === "watch-judge" && entry.config.protocol === "responses") {
      return {
        role,
        kind: "unresolved",
        reason:
          "Watch judge requires an HTTP backend using Chat Completions; Responses-only backends cannot serve it",
      };
    }

    const resolvedModel =
      model || (entry.status.models?.length === 1 ? entry.status.models[0] : "");

    // A `reachable` backend answered its host but couldn't list models, so we
    // can't auto-pick a single model — but an explicitly-assigned model still
    // works for inference. Treat it as usable when a model is named.
    const usable = entry.status.status === "ok" || entry.status.status === "reachable";
    let available = usable && resolvedModel !== "";
    let reason: string | undefined;
    let transcription: ResolvedHttp["transcription"];
    if (!usable) {
      reason = entry.status.reason
        ? `Backend "${backendKey}" is ${entry.status.status}: ${entry.status.reason}`
        : `Backend "${backendKey}" is ${entry.status.status}`;
    } else if (!resolvedModel) {
      reason =
        entry.status.status === "reachable"
          ? `Backend "${backendKey}" didn't return a model list — set the model id explicitly`
          : `No model specified and backend "${backendKey}" serves multiple models — set model explicitly`;
    } else if (role === "transcriber") {
      // A reachable backend is not a transcriber until it has transcribed
      // something: the verdict of the transcription probe, when there is one,
      // decides. A chat-only server (Ollama, LM Studio) lists models fine and
      // would otherwise read as a working transcriber.
      // Only a refusal the backend itself gave counts; a probe that got no
      // answer is not cached (see `verifyModel`) and the re-probe task asks
      // again, while the assignment stays usable in the meantime: the backend
      // answered its model list, and a transcription that fails is retried.
      const verdict = this.verifyCache.get(`${backendKey}::${resolvedModel}::transcriber`);
      transcription = {
        protocol:
          backendTranscriptionProtocol(entry.config) ?? verdict?.transcription?.protocol ?? "audio",
        ...((entry.config.transcription?.maxChunkSeconds ??
          verdict?.transcription?.maxChunkSeconds) !== undefined
          ? {
              maxChunkSeconds:
                entry.config.transcription?.maxChunkSeconds ??
                verdict?.transcription?.maxChunkSeconds,
            }
          : {}),
      };
      if (verdict && !verdict.supported) {
        available = false;
        reason = `Backend "${backendKey}" cannot transcribe with ${resolvedModel}: ${verdict.detail}`;
      }
    }

    return {
      role,
      kind: "http",
      backendKey,
      url: entry.config.url,
      apiPathPrefix: entry.config.apiPathPrefix,
      protocol: entry.config.protocol,
      ...(entry.config.disableThinking ? { disableThinking: true } : {}),
      ...(transcription ? { transcription } : {}),
      model: resolvedModel,
      ...(this.getModelControls
        ? {
            modelControls: this.getModelControls(
              backendKey,
              resolvedModel,
              entry.config.url,
              entry.config.protocol ?? "chat-completions",
            ),
          }
        : {}),
      ...(this.modelSettings[role]?.assignment === `${backendKey}/${resolvedModel}`
        ? { modelBehavior: this.modelSettings[role]!.values }
        : {}),
      modelLimits: entry.config.modelLimits?.[resolvedModel],
      agentTimeoutMs: entry.config.agentTimeoutMs,
      ...(entry.config.confidential ? { confidential: entry.config.confidential } : {}),
      allowRemoteInference: this.allowRemoteInference,
      available,
      reason,
      reasonCode: entry.status.reasonCode,
    };
  }

  private resolveReplay(role: CapabilityRole, fixture?: string): ResolvedReplay {
    return { role, kind: "replay", fixture };
  }

  private resolveTypeSafe(role: CapabilityRole, model: string): ResolvedTypeSafe {
    const allowRemoteInference = this.allowRemoteInference;
    const hasApiKey = this.checkTypeSafeKey();
    const selfHosted = isSelfHostedTypeSafeUrl(this.typesafeUrl);
    const onHost = isLoopbackInferenceUrl(this.typesafeUrl);
    const base = {
      role,
      kind: "typesafe" as const,
      model,
      url: this.typesafeUrl,
      selfHosted,
      onHost,
      allowRemoteInference,
      hasApiKey,
    };
    if (!model.trim()) {
      return {
        ...base,
        available: false,
        reason: 'TypeSafe assignment must include a model id, e.g. "typesafe/jev-1.13.0"',
      };
    }
    // Remote-inference-off is the more fundamental block, so it is reported
    // before a missing key. An endpoint on this host needs neither: nothing
    // leaves the machine, and a deployment of the operator's own may run
    // without a key (one off this host still needs remote inference, as any
    // HTTP backend does).
    if (!allowRemoteInference && !onHost) {
      return {
        ...base,
        available: false,
        reason: CLOUD_EGRESS_DISABLED_REASON,
        reasonCode: "remote_inference_disabled",
      };
    }
    if (!hasApiKey && !selfHosted) {
      return {
        ...base,
        available: false,
        reason: "TypeSafe API key not configured. Set it from the portal's Settings → Models tab.",
        reasonCode: "api_key_missing",
      };
    }
    return { ...base, available: true };
  }

  private resolveDecisionBackend(
    role: CapabilityRole,
    backendKey: string,
    model: string,
  ): ResolvedDecisionBackend {
    const cfg = this.decisionEndpoints.get(backendKey)!;
    const onHost = isLoopbackInferenceUrl(cfg.url);
    const preset = cfg.preset ? getPreset(cfg.preset) : undefined;
    const base = {
      role,
      kind: "decision" as const,
      backendKey,
      ...(cfg.preset ? { preset: cfg.preset } : {}),
      model,
      url: cfg.url,
      protocol: cfg.protocol ?? "systemone",
      onHost,
      allowRemoteInference: this.allowRemoteInference,
      hasApiKey: !!cfg.apiKey,
      ...(cfg.confidential ? { confidential: cfg.confidential } : {}),
    };
    if (!model.trim()) {
      return {
        ...base,
        available: false,
        reason: `Decision assignment must include a model id, e.g. "${backendKey}/${preset?.decision?.suggestedModels[0] ?? "<model>"}"`,
      };
    }
    if (cfg.apiKeySecretError) {
      return {
        ...base,
        available: false,
        reason: cfg.apiKeySecretError,
        reasonCode: "api_key_missing",
      };
    }
    if (base.protocol === "workers-ai" && !isWorkersAiModelId(model)) {
      return {
        ...base,
        available: false,
        reason: `"${model}" is not a Workers AI model id, such as "@cf/cloudflare/clef-flash"`,
      };
    }
    if (!this.allowRemoteInference && !onHost) {
      return {
        ...base,
        available: false,
        reason: CLOUD_EGRESS_DISABLED_REASON,
        reasonCode: "remote_inference_disabled",
      };
    }
    if ((cfg.keyRequired ?? preset?.decision?.keyRequired ?? false) && !cfg.apiKey) {
      return {
        ...base,
        available: false,
        reason: `${preset?.name ?? backendKey} needs an API key. Add it to the "${backendKey}" backend in Settings → Models.`,
        reasonCode: "api_key_missing",
      };
    }
    return { ...base, available: true };
  }

  /** The assignment value the config holds for a role, as written. */
  assignmentValue(role: CapabilityRole): AssignmentValue | undefined {
    return this.assignmentValues[role];
  }

  /** A backend's decision API with the backend's API key, when it has one. */
  getDecisionEndpoint(key: string): DecisionEndpointConfig | undefined {
    return this.decisionEndpoints.get(key);
  }

  private resolveCodex(role: CapabilityRole, model: string): ResolvedCodex {
    const allowRemoteInference = this.allowRemoteInference;
    if (!CODEX_SUPPORTED_ROLES.includes(role)) {
      return {
        role,
        kind: "codex",
        model,
        allowRemoteInference,
        available: false,
        reason: `Codex does not provide ${MISSING_CAPABILITY[role] ?? "audio transcription"}; assign a backend that supports "${role}"`,
      };
    }
    if (!model.trim()) {
      return {
        role,
        kind: "codex",
        model,
        allowRemoteInference,
        available: false,
        reason: 'Codex assignment must include a model id, e.g. "codex/gpt-5.4"',
      };
    }
    return {
      role,
      kind: "codex",
      model,
      allowRemoteInference,
      ...(this.modelSettings[role]?.assignment === `codex/${model}`
        ? { modelBehavior: this.modelSettings[role]!.values }
        : {}),
      available: true,
      ...(allowRemoteInference
        ? {}
        : {
            reason: CLOUD_EGRESS_DISABLED_REASON,
            reasonCode: "remote_inference_disabled" as const,
          }),
    };
  }

  private resolveClaudeCode(role: CapabilityRole, model: string): ResolvedClaudeCode {
    const allowRemoteInference = this.allowRemoteInference;
    const base = { role, kind: "claude-code" as const, model, allowRemoteInference };
    if (this.desktopManaged)
      return { ...base, available: false, reason: DESKTOP_CLAUDE_CODE_UNAVAILABLE };
    if (!CLAUDE_CODE_SUPPORTED_ROLES.includes(role)) {
      return {
        ...base,
        available: false,
        reason: `Claude Code does not provide ${MISSING_CAPABILITY[role] ?? "audio transcription"}; assign a backend that supports "${role}"`,
      };
    }
    if (!model.trim()) {
      return {
        ...base,
        available: false,
        reason: 'Claude Code assignment must include a model, e.g. "claude-code/sonnet"',
      };
    }
    return {
      ...base,
      ...(this.modelSettings[role]?.assignment === `claude-code/${model}`
        ? { modelBehavior: this.modelSettings[role]!.values }
        : {}),
      available: true,
      ...(allowRemoteInference
        ? {}
        : {
            reason: CLOUD_EGRESS_DISABLED_REASON,
            reasonCode: "remote_inference_disabled" as const,
          }),
    };
  }

  /**
   * Resolve a built-in runtime (no catalog model). Whether an Apple runtime
   * is on the right platform is known here; everything else is reported
   * available and the role's loader is authoritative — it returns no
   * capability (and logs why) when, say, the Tesseract binary is absent or the
   * `inference.ocr.gguf` paths aren't set. `modelPath` is empty; the loader
   * keys on `nativeRuntime`.
   */
  private resolveNative(role: CapabilityRole, runtime: NativeRuntime): ResolvedLocal {
    const appleOnMac = !runtime.startsWith("apple-") || process.platform === "darwin";
    return {
      role,
      kind: "local",
      catalogId: runtime,
      modelPath: "",
      available: appleOnMac,
      reason: appleOnMac
        ? undefined
        : `${NATIVE_RUNTIME_NAMES[runtime]} is only available when the gateway runs on macOS`,
      nativeRuntime: runtime,
    };
  }
}
