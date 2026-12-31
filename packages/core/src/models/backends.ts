// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Backend and assignment types for the inference layer.
 *
 * A "backend" is where inference runs: local GGUF, an HTTP server,
 * or a cloud API. An "assignment" maps a capability slot (embedder,
 * agent, transcriber, …) to a specific backend + model.
 *
 * Backend types:
 *   - `local`     — in-process GGUF via node-llama-cpp. Always
 *                   implicitly available; uses the catalog + manifest.
 *   - `http`      — OpenAI-compatible HTTP server (vLLM, Ollama,
 *                   llama-server, text-embeddings-inference).
 *                   User-declared in `inference.backends`.
 *   - `anthropic` — Anthropic Messages API. Well-known; implicit
 *                   like local (just needs an API key).
 *   - `replay`    — Scripted fixture playback (agent only; dev/demo).
 *   - `codex`     — Codex app-server subprocess for text and image inference.
 *   - `claude-code` — the operator's own Claude Code CLI, for text and image inference.
 */

import type { GgufCatalogEntry, AnthropicCatalogEntry } from "./types.js";
import type { CapabilityRole } from "./capabilities.js";
import type { ModelSettingsByRole, ModelControls, ModelBehaviorValues } from "./model-behavior.js";
import type {
  DecisionAuth,
  DecisionInputFormat,
  DecisionProtocol,
  DecisionScoreField,
} from "./decision-api.js";
import type {
  ConfidentialAttestation,
  ConfidentialInferenceConfig,
} from "./confidential-inference.js";

// ── Backend types ─────────────────────────────────────────────────────

export type BackendType = "local" | "http" | "anthropic";

/**
 * Wire protocol an HTTP agent backend speaks:
 *   - `chat-completions` — the OpenAI `POST /v1/chat/completions` protocol
 *     (`{messages, tools}` → `choices[].delta`). The default; every
 *     OpenAI-compatible server (vLLM, Ollama, Mistral, Gemini's shim, …)
 *     speaks it.
 *   - `responses` — the OpenAI `POST /v1/responses` protocol
 *     (`{input, instructions, tools}` → typed output items). Some OpenAI
 *     chat-capable models (e.g. `o1-pro`, `gpt-5-pro`, the deep-research
 *     models) are served *only* here and 404 on chat-completions.
 * Used only by the agent role; every other capability speaks its own
 * fixed endpoint.
 */
export type AgentProtocol = "chat-completions" | "responses";

/**
 * Token ceilings for one concrete model. The three limits remain distinct:
 * providers may advertise an input-only ceiling, a combined context window,
 * an output ceiling, or any subset of them.
 */
export interface ModelTokenLimits {
  maxInputTokens?: number;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
}

/**
 * A provider account: an OpenAI-compatible API (`url`), a decision API
 * (`decision`), or both, reached with one API key.
 */
export interface HttpBackendConfig {
  type: "http";
  /**
   * The preset the backend was made from (its brand and suggestions). It
   * changes how requests are sent only for a confidential provider, whose
   * backends are always verified and sealed (see `backendConfidential`).
   */
  preset?: string;
  /** OpenAI-compatible base URL. Absent on a backend that serves only decision models. */
  url?: string;
  apiKey?: string;
  /** Reference to a gateway-local config secret containing the API key. */
  apiKeySecret?: string;
  /** Request non-thinking completions (`reasoning_effort: "none"`) on servers that accept it. */
  disableThinking?: boolean;
  /** The provider's decision API, which serves the Decision model. */
  decision?: HttpBackendDecisionConfig;
  /**
   * Path segment between the base URL and the OpenAI-compatible endpoints
   * (`/chat/completions`, `/embeddings`, `/models`). Defaults to `"/v1"`.
   * Most providers serve at `host + /v1`, but some bake a different version
   * path into their base (e.g. Gemini's OpenAI shim lives at
   * `…/v1beta/openai`, which takes `apiPathPrefix: "/v1beta/openai"` with the
   * host as `url`). Always starts with `/`.
   */
  apiPathPrefix?: string;
  /**
   * Wire protocol for the agent role. When unset the agent backend defaults
   * to `chat-completions` and transparently retries a single turn against the
   * Responses API if the model 404s as "not a chat model" — so a
   * Responses-only model works without configuration. Set it explicitly to
   * pin a protocol and skip that detection. See {@link AgentProtocol}.
   */
  protocol?: AgentProtocol;
  /**
   * Operator-declared limits keyed by the exact served model id. OpenAI's
   * machine-readable Models API does not advertise these values, and arbitrary
   * compatible endpoints must never inherit facts guessed from a model name.
   */
  modelLimits?: Record<string, ModelTokenLimits>;
  /** Per-request agent generation timeout. */
  agentTimeoutMs?: number;
  /** How the transcriber role talks to this backend, when the probe's own finding is not wanted. */
  transcription?: TranscriptionBackendOptions;
  /**
   * The backend runs its models in attested enclaves: every request is sent
   * only after the enclave is verified, with its body encrypted to it. A
   * backend on a confidential provider's API (its preset or URL) is
   * confidential without this; set it to name a specific enclave.
   */
  confidential?: ConfidentialInferenceConfig;
}

/**
 * A backend's decision API (`inference.backends.<key>.decision`), reached with
 * the backend's own API key.
 */
export interface HttpBackendDecisionConfig {
  /** The full endpoint, e.g. `http://127.0.0.1:11435/v1/systemone`. */
  url: string;
  /** Defaults to `systemone`. */
  protocol?: DecisionProtocol;
  /** The header that carries the key. Defaults to `bearer`. */
  auth?: DecisionAuth;
  /** Defaults to `score`. */
  scoreField?: DecisionScoreField;
  /** How a structured item is sent; defaults to the preset's, then `json`. */
  inputFormat?: DecisionInputFormat;
  /** Whether the provider refuses requests without a key, so a missing key shows as unavailable. */
  keyRequired?: boolean;
  maxConcurrency?: number;
  timeoutMs?: number;
}

/**
 * How audio reaches a backend's speech model.
 *
 * - `audio`: `POST /audio/transcriptions`, the OpenAI transcription API that
 *   whisper-server, speaches, vLLM, llama-server, Ollama 0.40 and the hosted
 *   providers implement.
 * - `chat-audio`: `POST /chat/completions` with an `input_audio` content
 *   part, for an audio language model served through a chat API only (an
 *   audio LLM on vLLM, Ollama's chat API, OpenAI's audio chat models).
 * - `assemblyai`: `POST /transcribe`, AssemblyAI's Sync API. A backend made
 *   from the AssemblyAI preset or on its domain uses it without being told
 *   (`backendTranscriptionProtocol`); the probe never tries it elsewhere.
 */
export type TranscriptionProtocol = "audio" | "chat-audio" | "assemblyai";

export interface TranscriptionBackendOptions {
  /**
   * Pin the protocol. Unset, the transcription probe tries `audio` first
   * and falls back to `chat-audio` when the backend has no transcription
   * endpoint, and the resolved assignment carries what it found.
   */
  protocol?: TranscriptionProtocol;
  /**
   * Longest stretch of audio sent in one request, in seconds. Unset, the
   * transcription API gets ten-minute chunks (the upload limit), AssemblyAI
   * two-minute chunks, and a chat
   * audio model gets one-minute chunks: an audio language model such as
   * Qwen3-ASR takes about a minute at a time, and a speech model answering
   * through the transcription API in Qwen3-ASR's own format gets the same
   * minute, since that is the model behind it.
   */
  maxChunkSeconds?: number;
}

/**
 * Normalize a backend API path prefix into the form the request builders
 * expect: a leading slash, no trailing slash. Falls back to `"/v1"` when
 * unset/blank. Shared by the registry probe and the HTTP capability clients so
 * every inference endpoint URL is assembled the same way.
 */
export function normalizeApiPathPrefix(prefix: string | undefined): string {
  const trimmed = (prefix ?? "/v1").trim();
  if (!trimmed) return "/v1";
  const withLead = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLead.replace(/\/+$/, "") || "/v1";
}

/**
 * Extract served-model ids from an OpenAI-compatible `GET /models` response.
 *
 * The OpenAI spec returns `{ object: "list", data: [{ id }, …] }`, and most
 * providers (OpenAI, Fireworks, vLLM, Gemini, …) follow it. Some — notably
 * Together AI — instead return a bare top-level array `[{ id }, …]`. Accept
 * both shapes so a single backend probe works across providers without
 * branching on provider identity (a bare array would otherwise parse to zero
 * models, hiding the live catalogue and silently falling back to stale
 * preset hints). List items may be `{ id: string }` objects or bare id
 * strings; anything without a usable id is skipped.
 */
export function extractModelIds(json: unknown): string[] {
  const list = Array.isArray(json)
    ? json
    : Array.isArray((json as { data?: unknown } | null)?.data)
      ? (json as { data: unknown[] }).data
      : [];
  const ids: string[] = [];
  for (const item of list) {
    if (typeof item === "string") {
      if (item) ids.push(item);
    } else if (item && typeof (item as { id?: unknown }).id === "string") {
      ids.push((item as { id: string }).id);
    }
  }
  return ids;
}

// ── Assignment value (config shape) ───────────────────────────────────

/**
 * What goes in `inference.assignments.<role>`:
 *   - `"local/<catalogId>"`        → local GGUF model
 *   - `"anthropic/<apiModelId>"`   → Anthropic API model
 *   - `"<httpBackendKey>/<model>"` → model on a named HTTP backend
 *   - `"replay"`                   → replay backend (agent only)
 *   - `null`                       → explicitly disabled
 *   - omitted                      → use the catalog default for the role
 */
export type AssignmentValue = string | null;

// ── Resolved assignment (runtime state) ──────────────────────────────

interface ResolvedBase {
  role: CapabilityRole;
}

/**
 * A built-in OCR runtime that needs no downloadable model file:
 *   - `apple-vision` — Apple's Vision framework (macOS only).
 *   - `tesseract`    — the Tesseract OCR engine (optional dependency).
 *   - `gguf`         — a llama.cpp vision GGUF run via the `llama-mtmd-cli`
 *                      subprocess; model/projector paths come from the
 *                      `inference.ocr.gguf` config block, not the catalog.
 * Selected by a bare assignment string (e.g. `inference.assignments.ocr =
 * "apple-vision"`), so these never appear in the model catalog/manifest.
 */
export type OcrNativeRuntime = "apple-vision" | "tesseract" | "gguf";

/**
 * A built-in speech-to-text runtime that needs no model file from Omnesis:
 *   - `apple-speech` — Apple's on-device speech models (macOS 26 or later).
 *     macOS downloads and owns the language models.
 * Selected by a bare assignment string, like {@link OcrNativeRuntime}.
 */
export type TranscriberNativeRuntime = "apple-speech";

export type NativeRuntime = OcrNativeRuntime | TranscriberNativeRuntime;

/** Why a runtime that ships with macOS cannot run on this Mac yet. */
export type NativeRuntimeIssue = "macos-too-old" | "tools-missing" | "tools-too-old";

/**
 * A runtime that ships with the gateway's operating system, as the model
 * picker offers it. `issue` is a code clients translate; `reason` is the same
 * thing in English for logs and terminals.
 */
export interface NativeRuntimeStatus {
  /** The assignment value that selects it. */
  id: NativeRuntime;
  role: CapabilityRole;
  name: string;
  available: boolean;
  issue?: NativeRuntimeIssue;
  reason?: string;
}

export interface ResolvedLocal extends ResolvedBase {
  kind: "local";
  catalogId: string;
  catalogEntry?: GgufCatalogEntry;
  modelPath: string;
  embedDim?: number;
  available: boolean;
  reason?: string;
  reasonCode?: ModelReasonCode;
  /**
   * Set when this resolves to a built-in runtime rather than a catalog model
   * (`modelPath` is then empty). The role's loader dispatches on it.
   */
  nativeRuntime?: NativeRuntime;
}

export interface ResolvedHttp extends ResolvedBase {
  kind: "http";
  backendKey: string;
  url: string;
  /** API path prefix for this backend (see {@link HttpBackendConfig}); `"/v1"` when unset. */
  apiPathPrefix?: string;
  model: string;
  /** Exact serving-provider/model catalog controls, when the gateway has a verified match. */
  modelControls?: ModelControls;
  /** Per-role explicit values, applied only if saved for this exact assignment. */
  modelBehavior?: ModelBehaviorValues;
  /** Limits explicitly configured for this exact model, when present. */
  modelLimits?: ModelTokenLimits;
  /** Configured per-request agent generation timeout, when present. */
  agentTimeoutMs?: number;
  /** Configured agent wire protocol; `undefined` means auto-detect. See {@link AgentProtocol}. */
  protocol?: AgentProtocol;
  /**
   * How the transcriber reaches this backend's speech model: the operator's
   * setting, else what the transcription probe found, else the transcription
   * API with its default chunking. Set only for the transcriber role.
   */
  transcription?: { protocol: TranscriptionProtocol; maxChunkSeconds?: number };
  /**
   * Set when the backend is confidential: every request this assignment makes
   * goes through the verified, encrypted channel to its enclave.
   */
  confidential?: ConfidentialInferenceConfig;
  /**
   * Request non-thinking completions (`reasoning_effort: "none"`) on
   * OpenAI-compatible servers (used for RL rollouts and low-latency runs).
   */
  disableThinking?: boolean;
  /**
   * Whether this config explicitly permits non-loopback HTTP inference. When
   * false, HTTP clients may only call loopback backends.
   */
  allowRemoteInference: boolean;
  available: boolean;
  reason?: string;
  reasonCode?: ModelReasonCode;
}

/**
 * Why a model cannot be used, for clients to say in their own words and language. A reason without a
 * code, or with one a client does not know, is shown as the `reason` beside it.
 *
 * - `service_removed` — the backend the assignment names is no longer configured.
 * - `api_key_missing` — the backend needs an API key and has none that can be read.
 * - `model_not_downloaded` — a local model's file is not on the gateway host.
 * - `remote_inference_disabled` — the backend is off this host and `inference.allowRemoteInference`
 *   is off.
 */
export type ModelReasonCode =
  "service_removed" | "api_key_missing" | "model_not_downloaded" | "remote_inference_disabled";

/**
 * Reason surfaced when a cloud chat backend (Anthropic, Codex, Claude Code) is
 * selected but `inference.allowRemoteInference` is off. These backends send the
 * corpus off-host unconditionally — there is no loopback variant to fall back
 * to — so they stay disabled until remote inference is explicitly enabled.
 */
export const CLOUD_EGRESS_DISABLED_REASON =
  "This is a cloud backend that would send data off your machine. Set inference.allowRemoteInference: true in omnesis.json to use it.";

export interface ResolvedAnthropic extends ResolvedBase {
  kind: "anthropic";
  catalogId: string;
  catalogEntry?: AnthropicCatalogEntry;
  apiModelId: string;
  /**
   * Whether config permits sending data to this cloud backend. When false the
   * backend is never constructed. Anthropic is unconditionally off-host, so
   * `inference.allowRemoteInference` is the only gate.
   */
  allowRemoteInference: boolean;
  available: boolean;
  reason?: string;
  reasonCode?: ModelReasonCode;
}

export interface ResolvedDisabled extends ResolvedBase {
  kind: "disabled";
}

export interface ResolvedUnresolved extends ResolvedBase {
  kind: "unresolved";
  reason: string;
  reasonCode?: ModelReasonCode;
}

export interface ResolvedReplay extends ResolvedBase {
  kind: "replay";
  fixture?: string;
}

export interface ResolvedCodex extends ResolvedBase {
  kind: "codex";
  /** Codex model id, from a `"codex/<model>"` capability assignment. */
  model: string;
  /**
   * Whether config permits sending data to this cloud backend. When false the
   * backend is never constructed. The Codex runtime reaches OpenAI's cloud with
   * no in-process URL gate, so `inference.allowRemoteInference` is the only gate.
   */
  allowRemoteInference: boolean;
  /** Provider-native settings saved for this exact Codex assignment. */
  modelBehavior?: ModelBehaviorValues;
  available: boolean;
  reason?: string;
  reasonCode?: ModelReasonCode;
}

export interface ResolvedClaudeCode extends ResolvedBase {
  kind: "claude-code";
  /** Model accepted by `claude --model`, from a `"claude-code/<model>"` assignment. */
  model: string;
  /**
   * Whether config permits sending data to this cloud backend. When false the
   * backend is never constructed. Claude Code reaches Anthropic's cloud with no
   * in-process URL gate, so `inference.allowRemoteInference` is the only gate.
   */
  allowRemoteInference: boolean;
  /** Provider-native settings saved for this exact Claude Code assignment. */
  modelBehavior?: ModelBehaviorValues;
  available: boolean;
  reason?: string;
  reasonCode?: ModelReasonCode;
}

export interface ResolvedTypeSafe extends ResolvedBase {
  kind: "typesafe";
  /** TypeSafe model id, from a `"typesafe/<model>"` assignment (e.g. `jev-1.13.0`). */
  model: string;
  /** System One endpoint (the public API unless `inference.typesafe.url` overrides it). */
  url: string;
  /**
   * Whether `inference.typesafe.url` points somewhere other than TypeSafe's
   * public API: a deployment of the operator's own, which may run without a
   * key.
   */
  selfHosted: boolean;
  /**
   * Whether the endpoint is on this host (a loopback address or `localhost`),
   * the one case that needs no `inference.allowRemoteInference`.
   */
  onHost: boolean;
  /** Whether config permits sending data off this host. */
  allowRemoteInference: boolean;
  /** Whether an API key is configured (the value is never exposed). */
  hasApiKey: boolean;
  available: boolean;
  reason?: string;
  reasonCode?: ModelReasonCode;
}

/**
 * A backend's decision API (`inference.backends.<key>.decision`) serving the
 * Decision model: a local decision-model server or a hosted decision API.
 */
export interface ResolvedDecisionBackend extends ResolvedBase {
  kind: "decision";
  /** The backend's key, the part of the assignment before the slash. */
  backendKey: string;
  /** The preset the backend was made from, when it names one. */
  preset?: string;
  model: string;
  url: string;
  protocol: DecisionProtocol;
  /** Whether the endpoint is on this host, the one case that needs no `inference.allowRemoteInference`. */
  onHost: boolean;
  allowRemoteInference: boolean;
  /** Whether an API key is configured (the value is never exposed). */
  hasApiKey: boolean;
  /** Set when the backend is confidential: decisions go only to its verified enclave, sealed. */
  confidential?: ConfidentialInferenceConfig;
  available: boolean;
  reason?: string;
  reasonCode?: ModelReasonCode;
}

export type ResolvedAssignment =
  | ResolvedLocal
  | ResolvedHttp
  | ResolvedAnthropic
  | ResolvedDisabled
  | ResolvedUnresolved
  | ResolvedReplay
  | ResolvedCodex
  | ResolvedClaudeCode
  | ResolvedTypeSafe
  | ResolvedDecisionBackend;

// ── Backend status (for portal/CLI) ──────────────────────────────────

export interface BackendStatus {
  type: BackendType;
  /** OpenAI-compatible base URL; absent on a backend that serves only decision models. */
  url?: string;
  /** Wire protocol used by an HTTP backend. */
  protocol?: "chat-completions" | "responses";
  /**
   * - `ok` — the backend answered `/v1/models` with a model list.
   * - `reachable` — the host responded, but listing models failed (e.g. a 500
   *   or 404 from `/v1/models`). The backend may still serve inference; the
   *   user assigns a model id manually. Distinct from `unreachable` so a
   *   working backend whose model-list endpoint is broken (Fireworks returns
   *   HTTP 500 there) isn't mislabelled as down. An auth failure (401/403) is
   *   still `unreachable` — the credentials must be fixed before it's usable.
   * - `unreachable` — the host couldn't be reached, or rejected the credentials.
   * - `probing` — a probe is in flight.
   *
   * A backend that serves only decision models has no OpenAI-compatible API to
   * probe: it is `ok`, or `unreachable` when its API key cannot be read.
   */
  status: "ok" | "reachable" | "unreachable" | "probing";
  /** Raw served-model ids reported by the backend's `/v1/models` probe. */
  models?: string[];
  /**
   * For a confidential backend, what the gateway verified about its enclave.
   * A backend whose enclave fails verification is `unreachable`: nothing is
   * sent to it.
   */
  confidential?: ConfidentialAttestation;
  /** Why the last probe wasn't fully `ok` (e.g. `"HTTP 500"`); set for `reachable`/`unreachable`. */
  reason?: string;
  reasonCode?: ModelReasonCode;
  /**
   * Capability roles each candidate model can serve, keyed by model id —
   * covering both probed models and any provider-preset known-models for
   * this backend. Lets the portal/CLI suggest only role-appropriate models
   * per capability tab. Derived from the model id (see `classifyModelRoles`),
   * since `/v1/models` never advertises purpose.
   */
  modelRoles?: Record<string, CapabilityRole[]>;
  /**
   * Behavioral verdicts the gateway has reached for this backend's models
   * (see {@link CapabilityVerdict}): every `(model, role)` pair it has
   * verified since boot or since the backend's config last changed. A picker
   * reads them to mark a model the backend has already proved it cannot serve
   * for a role, instead of letting the user find out after assigning it.
   */
  verdicts?: CapabilityVerdict[];
  /** The backend speaks a transcription-only API, so it serves the transcriber role and no other. */
  transcriptionOnly?: true;
  /** Whether an API key is configured for this backend (value never exposed). */
  hasApiKey?: boolean;
  /** Where the effective API key came from, when the backend can report it. */
  credentialSource?: "environment" | "file";
  /** The provider preset the backend was made from, or whose URL it uses. */
  preset?: string;
  /** The backend's decision API, when it has one. */
  decision?: BackendDecisionStatus;
  /**
   * Configured API path prefix (see {@link HttpBackendConfig}). Surfaced so the
   * portal's edit form can round-trip it — a backend config is replaced
   * wholesale per key, so the prefix would otherwise be dropped on edit.
   */
  apiPathPrefix?: string;
}

export interface CodexModelStatus {
  /** Supported input kinds; older catalogs omit this and support text and images. */
  inputModalities?: Array<"text" | "image">;
  /** Model id accepted by `codex app-server` (used as `codex/<id>` in assignments). */
  id: string;
  /** Human-readable label from the Codex catalog, when available. */
  name?: string;
  /** Short catalog description, when available. */
  description?: string;
  /** True when Codex marks this model as preferred in the catalog. */
  recommended?: boolean;
  /** Provider-native default, reported by Codex app-server. */
  defaultReasoningEffort?: string;
  /** Exact effort values accepted by this Codex model. */
  supportedReasoningEfforts?: string[];
}

export interface CodexRuntimeStatus {
  /** `managed` means Omnesis' pinned @openai/codex package; `override` means OMNESIS_CODEX_COMMAND. */
  source: "managed" | "override";
  /** Executable path/command used for Codex CLI and app-server calls. */
  command: string;
  /** Managed package name, when source is `managed`. */
  packageName?: string;
  /** Managed package version, when source is `managed`. */
  packageVersion?: string;
  /** Runtime version reported by `codex --version`, when the probe succeeded. */
  version?: string;
  /** Whether the version probe succeeded and passed Omnesis' supported range. */
  supported: boolean;
  /** Probe failure reason when `supported` is false. */
  reason?: string;
}

/** The gateway's read-only assessment of its managed Codex runtime. */
export interface CodexRuntimeUpdatePlan {
  state: "up-to-date" | "update-available" | "repair-needed" | "externally-managed";
  action: "none" | "update" | "repair" | "external";
  currentVersion?: string;
  targetVersion?: string;
  canUpdate: boolean;
  /** Runtime replacement never touches the dedicated Codex login home. */
  preservesLogin: true;
  /** Model-role assignments remain unchanged across a runtime replacement. */
  preservesAssignments: true;
  /** Codex subprocesses are replaced without restarting the gateway. */
  requiresGatewayRestart: false;
  reason?: string;
}

export type CodexRuntimeUpdateOperationState =
  | "checking"
  | "downloading"
  | "verifying"
  | "waiting-for-turns"
  | "activating"
  | "refreshing-models"
  | "complete"
  | "failed"
  | "rolled-back"
  | "canceled";

/** One asynchronous, gateway-hosted Codex runtime update. */
export interface CodexRuntimeUpdateOperation {
  id: string;
  state: CodexRuntimeUpdateOperationState;
  fromVersion?: string;
  toVersion: string;
  /** Turns still draining before activation. */
  activeTurns: number;
  startedAt: string;
  finishedAt?: string;
  reason?: string;
  /** Model ids that appeared after the new runtime became active. */
  newModels?: string[];
}

/** Wire response shared by runtime update plan, start, poll, and cancel routes. */
export interface CodexRuntimeUpdateSnapshot {
  plan: CodexRuntimeUpdatePlan;
  operation: CodexRuntimeUpdateOperation | null;
}

export interface CodexBackendStatus {
  type: "codex";
  /**
   * Whether the dedicated Omnesis Codex home currently has stored auth. A
   * configured Codex backend can still be unreachable when the token is
   * revoked; an unconfigured one is offered from "Add backend" but not shown as
   * an existing backend row.
   */
  configured: boolean;
  /**
   * - `ok` — Codex CLI is installed, logged in, and returned a model catalog.
   * - `unreachable` — Codex CLI is missing, unsupported, not logged in, or the
   *   model catalog could not be read.
   * - `probing` — a refresh is in flight.
   */
  status: "ok" | "unreachable" | "probing";
  /** Whether `codex login status` reports a ChatGPT/account login. */
  loggedIn: boolean;
  /** Managed-runtime maintenance state, populated after the gateway probe. */
  runtimeUpdate?: CodexRuntimeUpdatePlan;
  /** Runtime source/path/version details for operator diagnostics. */
  runtime?: CodexRuntimeStatus;
  /** Model ids returned by Codex discovery, already filtered for selection. */
  models: string[];
  /** Richer details for the same models, preserving the served order. */
  modelDetails?: CodexModelStatus[];
  /** Which Codex discovery path produced `models`. */
  discovery?: "app-server" | "debug-models";
  /** Codex chat models can serve interactive, privacy-review, and background roles. */
  modelRoles?: Record<string, CapabilityRole[]>;
  /** Why the last refresh was not fully usable. */
  reason?: string;
  /** ISO timestamp for the latest completed refresh attempt. */
  refreshedAt?: string;
}

export interface CodexLoginFlow {
  id: string;
  status: "pending" | "complete" | "failed" | "canceled";
  verificationUri?: string;
  userCode?: string;
  expiresAt?: string;
  reason?: string;
}

export interface ClaudeCodeModelStatus {
  /** Value accepted by `claude --model` (used as `claude-code/<id>` in assignments). */
  id: string;
  /** Human-readable label from the Claude Code catalog, when available. */
  name?: string;
  /** Short catalog description, when available. */
  description?: string;
  /** The concrete model an alias such as `opus` currently selects. */
  resolvedModel?: string;
  /** Claude models read text and images. */
  inputModalities?: Array<"text" | "image">;
  /** Effort values `claude --effort` accepts for this model. */
  supportedReasoningEfforts?: string[];
}

/**
 * The operator's own Claude Code CLI as an agent backend. Omnesis runs the
 * installed `claude` binary under whatever login its owner made; it never
 * signs in, stores or reads Claude credentials itself.
 */
export interface ClaudeCodeBackendStatus {
  type: "claude-code";
  /**
   * Whether a `claude` executable that reports its version was found on the
   * gateway host; `runtime.supported` says whether that version is new enough.
   * An installed CLI is offered from "Add backend"; it is shown as an existing
   * backend once it is also signed in.
   */
  installed: boolean;
  /**
   * - `ok` — the CLI is supported, signed in, and returned a model catalog.
   * - `unreachable` — the CLI is missing, too old, signed out, or its catalog
   *   could not be read.
   * - `probing` — a refresh is in flight.
   */
  status: "ok" | "unreachable" | "probing";
  /** Whether `claude auth status` reports a login. */
  loggedIn: boolean;
  /** How the CLI is signed in, as `claude auth status` reports it. */
  account?: {
    /** e.g. `claude.ai` (a Claude plan login) or `oauth_token` (`claude setup-token`). */
    authMethod?: string;
    /** Claude plan tier, e.g. `pro` or `max`. */
    subscriptionType?: string;
  };
  /** Executable and version details for operator diagnostics. */
  runtime?: {
    command: string;
    version?: string;
    /** Whether the version probe succeeded and meets Omnesis' minimum. */
    supported: boolean;
    reason?: string;
  };
  /** Model ids from the CLI's catalog, in served order. */
  models: string[];
  /** Richer details for the same models. */
  modelDetails?: ClaudeCodeModelStatus[];
  /** The roles each model can serve. */
  modelRoles?: Record<string, CapabilityRole[]>;
  /** Why the last refresh was not fully usable. */
  reason?: string;
  /** ISO timestamp for the latest completed refresh attempt. */
  refreshedAt?: string;
}

// ── Behavioral capability verdict ────────────────────────────────────

/**
 * Outcome of a behavioral probe that confirms whether a specific HTTP-backend
 * model can actually serve a given role. The `/v1/models` protocol advertises
 * no purpose, so model→role classification is otherwise a name heuristic; this
 * is the authoritative confirm, issued on demand (never auto-probed per model
 * on page load) and cached per `(backend, model, role)`.
 */
export interface CapabilityVerdict {
  role: CapabilityRole;
  model: string;
  /** True when the backend served the role's minimal capability call. */
  supported: boolean;
  /** One-line human-readable explanation (endpoint hit, dim, or error). */
  detail: string;
  /**
   * The probe never got an answer (a timeout, a refused connection, a URL the
   * policy blocks), so `supported: false` says nothing about what the backend
   * can do. A conclusive refusal is one the backend itself gave, such as a 404
   * for the endpoint or a 400 for the model; only those are grounds to refuse
   * an assignment.
   */
  inconclusive?: boolean;
  /**
   * For a supported transcriber: the protocol the backend answered on and,
   * when the answer showed the model takes short audio (Qwen3-ASR's format),
   * the chunk length to send it. The resolved assignment carries this so the
   * loader builds the right client without configuration.
   */
  transcription?: { protocol: TranscriptionProtocol; maxChunkSeconds?: number };
}

// ── Inference overview (API response snapshot) ────────────────────────

/** Repeated runtime failures for a capability's current model assignment. */
export interface ModelHealthWarning {
  role: CapabilityRole;
  assignment: string;
  /** Lower bound, capped at the repeated-failure threshold to keep concurrent evidence bounded. */
  consecutiveFailures: number;
  firstFailedAt: number;
  lastFailedAt: number;
  category: "quota" | "authentication" | "unavailable" | "configuration" | "timeout" | "unknown";
  /** Fixed, content-free explanation; never a provider response or prompt. */
  message: string;
}

export interface ModelHealth {
  warnings: ModelHealthWarning[];
}

/** A backend's decision API as `/admin/models` reports it. */
export interface BackendDecisionStatus {
  url: string;
  protocol: DecisionProtocol;
  auth: DecisionAuth;
  onHost: boolean;
  hasApiKey: boolean;
  /** Why the stored API key could not be read, when it could not. */
  apiKeySecretError?: string;
}

export interface InferenceOverview {
  /**
   * Global network policy for user-declared HTTP inference backends. When
   * false/omitted, non-loopback HTTP inference URLs are blocked before fetch.
   */
  allowRemoteInference?: boolean;
  /** Absent on gateways that predate runtime model health. */
  health?: ModelHealth;
  backends: Record<string, BackendStatus>;
  /** Built-in Codex backend status. Separate from HTTP backends because it is
   * backed by the local Codex CLI/ChatGPT login, not an OpenAI-compatible URL. */
  codex?: CodexBackendStatus;
  /** Built-in Claude Code backend status: the operator's own `claude` CLI and login. */
  claudeCode?: ClaudeCodeBackendStatus;
  /**
   * The TypeSafe endpoint the Decision model would use, so a client can tell
   * a deployment of the operator's own from the TypeSafe cloud before it is
   * assigned. Absent on gateways that predate self-hosted endpoints.
   */
  typesafe?: { url: string; selfHosted: boolean; onHost: boolean };
  /**
   * True when a local or HTTP chat model may serve the Decision model: only in
   * experimental mode, because the decisions' thresholds were tuned on
   * TypeSafe Jev. Absent on gateways that predate chat-model decisions.
   */
  decisionChatModels?: boolean;
  /**
   * Runtimes the gateway's operating system provides (Apple Vision and Apple
   * Speech on a Mac), runnable or not. Absent off macOS and on gateways that
   * predate them.
   */
  nativeRuntimes?: NativeRuntimeStatus[];
  assignments: Record<CapabilityRole, ResolvedAssignment>;
}

// ── Config health (fail-loud degraded-assignment signal) ──────────────

/**
 * A capability role whose assignment is *degraded* — it names a model or
 * backend that doesn't resolve (a typo, a removed backend, a stale id). This
 * is distinct from an intentionally-unset/null role, which is a normal
 * (non-degraded) state: an unset role simply leaves that capability off.
 *
 * Surfaced on `/status` so an operator (and an autonomous agent) can see
 * exactly *which* role did nothing and *why*, instead of a capability
 * silently disabling itself behind a buried log line.
 */
export interface DegradedRole {
  role: CapabilityRole;
  /** Why the assignment failed to resolve (e.g. an unknown backend name). */
  reason: string;
}

/**
 * Health of the resolved inference configuration. Empty `degradedRoles` (and
 * a null `lastConfigError`) means every assigned role resolved cleanly;
 * intentionally-unset roles never appear here.
 */
export interface ConfigHealth {
  /** Roles whose assignment points at a non-existent model/backend. */
  degradedRoles: DegradedRole[];
  /**
   * A single one-line summary of the degraded assignments (naming the roles
   * and the first reason), or null when nothing is degraded. Lets a client
   * surface the problem without iterating `degradedRoles`.
   */
  lastConfigError: string | null;
}

// ── Config shape ─────────────────────────────────────────────────────

export interface InferenceConfig {
  backends?: Record<string, HttpBackendConfig>;
  assignments?: Partial<Record<CapabilityRole, AssignmentValue>>;
  modelSettings?: ModelSettingsByRole;
  allowRemoteInference?: boolean;
}
