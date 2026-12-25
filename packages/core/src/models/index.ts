// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Model management — public exports.
 *
 * Architecture:
 *   - `capabilities.ts` — consumer-facing capability interfaces
 *                         (EmbedCapability, CompleteCapability, …).
 *   - `backends.ts`     — backend types, assignment types, resolved state.
 *   - `types.ts`        — discriminated unions for catalog/manifest entries.
 *   - `catalog.ts`      — bundled list of vetted models.
 *   - `manifest.ts`     — `<modelsDir>/manifest.json` reader/writer.
 *
 * The gateway-side InferenceRegistry (`packages/gateway/src/inference/`)
 * resolves config into concrete capability instances. The ModelManager
 * (`packages/gateway/src/models/manager.ts`) handles GGUF lifecycle
 * (download, install, uninstall, doctor).
 */

export type {
  ModelRole,
  CatalogEntry,
  GgufCatalogEntry,
  AnthropicCatalogEntry,
  AnthropicEffortLevel,
  AnthropicThinkingTypes,
  Manifest,
  ManifestEntry,
  ModelsOverview,
  DecisionModelOption,
  ProviderPresetView,
} from "./types.js";

export { MODEL_ROLES, CATALOG_ROLE_CAPABILITY } from "./types.js";

export type {
  ModelControlKey,
  ModelControlDescriptor,
  ModelBehaviorValues,
  ModelControls,
  ModelSettings,
  ModelSettingsByRole,
} from "./model-behavior.js";

export type {
  AskAttachmentModality,
  ModelInputModality,
  ModelModalityOverride,
  AskAttachmentCapabilities,
  AskAttachmentBackendKind,
} from "./ask-attachments.js";

export {
  ASK_ATTACHMENT_MODALITIES,
  ASK_ATTACHMENT_MAX_FILES,
  ASK_ATTACHMENT_MAX_BYTES_PER_FILE,
  ASK_ATTACHMENT_MAX_TOTAL_BYTES,
  ASK_ATTACHMENT_MIME_BY_MODALITY,
  DISABLED_ASK_ATTACHMENT_CAPABILITIES,
  normalizeAttachmentMimeType,
  modalityForMimeType,
  mimeTypesForModalities,
  backendSupportedAttachmentModalities,
  resolveAskAttachmentCapabilities,
  verifyAttachmentMagicBytes,
  openAiAudioFormatForMimeType,
} from "./ask-attachments.js";

export type {
  EmbedCapability,
  CompleteCapability,
  TranscribeCapability,
  TranscriptionResult,
  TranscriptSegment,
  OcrCapability,
  OcrResult,
  EntailCapability,
  EntailVerdict,
  CapabilityRole,
  CapabilityMetadata,
} from "./capabilities.js";

export {
  CAPABILITY_ROLES,
  CODEX_SUPPORTED_ROLES,
  CLAUDE_CODE_SUPPORTED_ROLES,
  CAPABILITY_METADATA,
} from "./capabilities.js";

export type {
  DecisionAnswer,
  DecisionCapability,
  DecisionChoiceAnswer,
  DecisionChoiceQuestion,
  DecisionNoulAnswer,
  DecisionNoulQuestion,
  DecisionQuestion,
  DecisionRequest,
  DecisionResult,
  DecisionScoreAnswer,
  DecisionScoreQuestion,
  DecisionText,
} from "./decision.js";

export type {
  BackendType,
  ModelTokenLimits,
  HttpBackendConfig,
  AgentProtocol,
  TranscriptionProtocol,
  TranscriptionBackendOptions,
  AssignmentValue,
  ResolvedAssignment,
  ResolvedLocal,
  OcrNativeRuntime,
  TranscriberNativeRuntime,
  NativeRuntime,
  NativeRuntimeIssue,
  NativeRuntimeStatus,
  ResolvedHttp,
  CapabilityVerdict,
  ResolvedAnthropic,
  ResolvedDisabled,
  ResolvedUnresolved,
  ResolvedReplay,
  ResolvedCodex,
  ResolvedClaudeCode,
  ResolvedTypeSafe,
  ResolvedDecisionBackend,
  BackendDecisionStatus,
  HttpBackendDecisionConfig,
  BackendStatus,
  CodexBackendStatus,
  ClaudeCodeBackendStatus,
  ClaudeCodeModelStatus,
  CodexLoginFlow,
  CodexModelStatus,
  CodexRuntimeStatus,
  CodexRuntimeUpdateOperation,
  CodexRuntimeUpdateOperationState,
  CodexRuntimeUpdatePlan,
  CodexRuntimeUpdateSnapshot,
  InferenceOverview,
  ModelHealth,
  ModelHealthWarning,
  InferenceConfig,
  DegradedRole,
  ConfigHealth,
} from "./backends.js";

export {
  normalizeApiPathPrefix,
  extractModelIds,
  CLOUD_EGRESS_DISABLED_REASON,
} from "./backends.js";

export {
  InferenceUrlPolicyError,
  assertInferenceUrlAllowed,
  classifyInferenceIp,
  isLoopbackInferenceUrl,
  fetchWithInferenceUrlPolicy,
  sealedRequestFetch,
} from "./inference-url-policy.js";

export { fetchAllowingSlowResponse } from "./slow-response-fetch.js";

export {
  ConfidentialInferenceError,
  confidentialAttestation,
  verifyConfidentialChannel,
  sameConfidentialConfig,
  confidentialSignature,
  setConfidentialChannelFactoryForTests,
  summarizeTinfoilVerification,
  TINFOIL_ROUTER_REPO,
} from "./confidential-inference.js";

export type {
  ConfidentialInferenceConfig,
  ConfidentialProvider,
  ConfidentialAttestation,
  ConfidentialAttestationReport,
  ConfidentialChannel,
  ConfidentialChannelFactory,
  ConfidentialVerificationStep,
} from "./confidential-inference.js";

export type {
  InferenceAddressClass,
  InferenceFetchPolicy,
  InferenceUrlPolicy,
} from "./inference-url-policy.js";

export {
  AUTO_LOCAL_ROLES,
  LOCAL_MODEL_DISK_RESERVE_BYTES,
  localModelMemoryBudgetGb,
  planLocalModel,
} from "./local-model-plan.js";
export type { AutoLocalRole, HostResources, LocalModelPlan } from "./local-model-plan.js";

export {
  CATALOG,
  catalogForRole,
  defaultForRole,
  getCatalogEntry,
  getCatalogEntryByFilename,
} from "./catalog.js";

export {
  loadManifest,
  saveManifest,
  upsertManifestEntry,
  removeManifestEntry,
  findManifestEntry,
  findManifestEntryByFilename,
} from "./manifest.js";

export type { LoadResult } from "./manifest.js";

export { ANTHROPIC_CREDENTIALS_SPEC } from "./anthropic-credentials.js";
export { TYPESAFE_CREDENTIALS_SPEC } from "./typesafe-credentials.js";
export type { DecisionCassetteEntry } from "./decision-cassette.js";
export {
  canonicalJson,
  decisionFingerprint,
  formatDecisionCassetteEntry,
  parseDecisionCassette,
} from "./decision-cassette.js";

export type {
  DecisionAuth,
  DecisionPresetUrlParam,
  DecisionProtocol,
  DecisionScoreField,
  DecisionInputFormat,
} from "./decision-api.js";
export { decisionUrlPlaceholders, isWorkersAiModelId } from "./decision-api.js";
export type { ProviderDecisionPreset, ProviderPreset } from "./provider-presets.js";
export {
  PROVIDER_PRESETS,
  fillDecisionPresetUrl,
  findPreset,
  backendConfidential,
  getPreset,
  getPresetByUrl,
  providerPresetView,
  splitPresetViews,
  backendTranscriptionProtocol,
} from "./provider-presets.js";

export {
  BACKGROUND_RATE_LIMIT_PATIENCE,
  rateLimitRetryDelayMs,
  RateLimitRetryBudget,
  abortableRateLimitSleep,
  retryRateLimitedRequest,
  type RateLimitPatience,
} from "./http-rate-limit-retry.js";
export type { HttpRateLimitRetryOptions } from "./http-rate-limit-retry.js";

export type { ProviderBrand, ModelDisplay } from "./provider-brands.js";
export {
  NATIVE_RUNTIME_NAMES,
  PROVIDER_BRANDS,
  getProviderBrand,
  resolveModelDisplay,
} from "./provider-brands.js";

export { classifyModelRoles, classifyModels } from "./model-roles.js";

export { fuzzyMatchModelId } from "./fuzzy-match.js";

export {
  MAX_RECENT_MODELS_PER_ROLE,
  siblingRolesForRecentModels,
  mergeRecentCandidates,
  recordRecentHistory,
} from "./recent-models.js";
export type {
  RecentModelHistory,
  RecentModelCurrent,
  RecentModelCandidate,
} from "./recent-models.js";

export { SPEECH_TO_SPEECH_MODEL, speechToSpeechAssignment } from "./speech-to-speech.js";
