// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `@omnesis/agent` — demo agent that runs inside the gateway, calls into the
 * corpus via tools, and streams typed events to the portal.
 *
 * Public surface:
 *   - `ChatBackend` + `AgentSession` — the orchestration layer.
 *   - `ReplayBackend` — deterministic playback from a `.jsonl` fixture, used
 *     for tests and the cost-free demo path.
 *   - Tool-handle + chat-message types reused by every backend.
 *
 * Higher-level backends (Anthropic, OpenAI-compatible) and the tool
 * implementations land in subsequent phases.
 */

export {
  AgentSession,
  type CancelCause,
  type SessionOptions,
  type SendOptions,
  type Subscriber,
} from "./session.js";

export {
  classifyAgentTurn,
  CONTEXT_WINDOW_EXCEEDED_MESSAGE,
  OUTPUT_TRUNCATED_MESSAGE,
  type AgentTurnOutcome,
} from "./turn-outcome.js";

export { fitToolResultForModel } from "./tool-result-budget.js";
export {
  serializeToolResultForModel,
  visibleUnopenedHits,
  type ToolResultSerializationOptions,
} from "./tool-result-text.js";
export {
  annotateLocalTimes,
  instantSafeEnd,
  isAnnotatableInstant,
  withoutCutInstantAtEnd,
} from "./local-times.js";

export {
  DEFAULT_MAX_TOOL_ITERATIONS,
  dispatchContext,
  type DispatchGuard,
  type ChatBackend,
  type ChatMessage,
  type AssistantPart,
  type ReportArtifactPart,
  type UserPart,
  type ReasoningBound,
  type LlmProbe,
  type LlmRequestTiming,
  type LlmRequestTracker,
  probeTurnEvents,
  startLlmRequest,
  type TurnInput,
  type ToolHandle,
  type ToolCaller,
  type ToolContext,
  UNATTRIBUTED_CALLER,
  summarizeToolArgs,
  parseToolArgs,
  toolArgsUnparseableResult,
  childEventHooks,
  ToolProgressQueue,
  summaryExcerpt,
  wrapEvent,
} from "./backend.js";

export {
  ReplayBackend,
  RoutingReplayBackend,
  parseFixture,
  serializeFixture,
  type ReplayBackendOptions,
  type ReplayEntry,
  type ReplayFixture,
  type ReplayScenario,
  type RoutingReplayBackendOptions,
} from "./replay-backend.js";

export {
  AnthropicBackend,
  type AnthropicBackendOptions,
  type AnthropicClientLike,
} from "./anthropic-backend.js";

export { HttpChatBackend, type HttpChatBackendOptions } from "./http-backend.js";
export {
  detectPromptTruncation,
  promptText,
  promptTokenFloor,
  promptTruncationMessage,
  PROMPT_TRUNCATION_MIN_REPORTED_TOKENS,
  type PromptMessageText,
  type PromptTruncation,
} from "./prompt-truncation.js";
export {
  modelReasoningRequestFields,
  preferredReasoningWireProtocol,
  supportsModelReasoningControl,
  type ReasoningWireProtocol,
} from "./model-reasoning-wire.js";
export { outputBudgetForSelectedReasoning } from "./http-output-budget.js";

export {
  agentFailureScope,
  isContextWindowHttpError,
  type AgentFailureScope,
} from "./http-error.js";

export {
  OpenAIResponsesBackend,
  type OpenAIResponsesBackendOptions,
  convertHistoryToResponsesInput,
  convertToolsToResponses,
  parseResponsesSSE,
} from "./openai-responses-backend.js";

export { HttpAgentBackend, type HttpAgentBackendOptions } from "./http-agent-backend.js";
export {
  CODEX_CREDENTIAL_STORE,
  managedCodexAuth,
  managedCodexArgs,
  assertNoManagedCodexAuthFile,
  managedCodexPoolAuthFiles,
  removeManagedCodexPoolAuth,
} from "./codex-managed-auth.js";

export {
  CodexAppServerBackend,
  CodexAppServerRuntime,
  MANAGED_CODEX_PACKAGE,
  MANAGED_CODEX_PACKAGE_VERSION,
  assertSupportedCodexRuntime,
  buildCodexEnv,
  convertToolsToCodexDynamicTools,
  ensureCodexHome,
  parseCodexCliVersion,
  resolveCodexRuntimeCommand,
  type CodexAppServerBackendOptions,
  type CodexAppServerRuntimeOptions,
  type CodexDynamicToolSpec,
  type CodexRuntimeCommandInfo,
  type CodexRuntimeProbe,
  type CodexRuntimeSource,
  type CodexRuntimeTurnOptions,
  type CodexTurnRunner,
} from "./codex-app-server-backend.js";

export {
  CODEX_RUNTIME_COMPAT,
  isSupportedCodexCliVersion,
  isTestedCodexCliVersion,
} from "./codex-compat.js";

export {
  CodexRuntimePool,
  reconcileMemberAuth,
  type CodexRuntimePoolOptions,
} from "./codex-runtime-pool.js";

export {
  ClaudeCodeBackend,
  ClaudeCodeRuntime,
  type ClaudeCodeModelInfo,
  type ClaudeCodeTurnOptions,
  type ClaudeCodeTurnRunner,
} from "./claude-code-backend.js";

export { toolInputJsonSchema, zodToJsonSchema } from "./zod-to-json-schema.js";

export {
  CORPUS_CONTENT_IS_DATA,
  SUBJECT_ATTRIBUTION_REQUIRES_EVIDENCE,
  renderAnalyticsCatalog,
  renderRetrievalContext,
  renderAnalyticsRetrievalGuidance,
  renderCognitionRetrievalGuidance,
  renderReadOnlyRetrievalPlaybook,
  renderTemporalRetrievalGuidance,
  safeRetrievalCatalogTable,
  type ReadOnlyRetrievalPlaybookInput,
  type RetrievalCatalogColumn,
  type RetrievalCatalogTable,
} from "./instructions/read-only-retrieval.js";

// Tools — registry helpers + the built-in catalog.
export {
  buildBuiltinTools,
  findTool,
  selectNonCitationTools,
  selectDocumentCitationTools,
  selectSharedTools,
  selectGenericSubagentTools,
  selectSubagentTools,
  CITATION_TOOL_NAMES,
  GENERIC_SUBAGENT_TOOL_NAMES,
  type BuiltinToolsOptions,
} from "./tools/registry.js";
export {
  createSearchDocumentsTool,
  buildSearchDocumentsArgsSchema,
  searchDocumentsArgsSchema,
  type SearchDocumentsArgs,
  type SearchToolDeps,
} from "./tools/search.js";
export {
  createFetchDocumentTool,
  fetchDocumentArgsSchema,
  type FetchDocumentArgs,
  type FetchDocumentToolDeps,
} from "./tools/fetch-document.js";
export {
  createTraceConnectionsTool,
  traceConnectionsArgsSchema,
  type TraceConnectionsArgs,
  type TraceConnectionsToolDeps,
} from "./tools/trace-connections.js";
export {
  createRunSqlTool,
  runSqlArgsSchema,
  type RunSqlArgs,
  type RunSqlToolDeps,
} from "./tools/run-sql.js";
export {
  createLookupPeopleTool,
  lookupPeopleArgsSchema,
  LOOKUP_PEOPLE_MAX_LIMIT,
  type LookupPeopleArgs,
  type LookupPeopleToolDeps,
} from "./tools/lookup-people.js";
export {
  createCountMessagesTool,
  countMessagesArgsSchema,
  COUNT_MESSAGES_MAX_LIMIT,
  type CountMessagesArgs,
  type CountMessagesToolDeps,
} from "./tools/count-messages.js";
export {
  createLookupDocumentByUrlTool,
  lookupDocumentByUrlArgsSchema,
  type LookupDocumentByUrlArgs,
  type LookupDocumentByUrlToolDeps,
} from "./tools/lookup-document-by-url.js";
export {
  createAnnotateTool,
  annotateArgsSchema,
  type AnnotateArgs,
  type AnnotateToolDeps,
} from "./tools/annotate.js";
export {
  createCiteRecordTool,
  citeRecordArgsSchema,
  type CiteRecordArgs,
  type CiteRecordToolDeps,
} from "./tools/cite-record.js";
export {
  createPlanTool,
  planArgsSchema,
  PlanStore,
  type PlanArgs,
  type PlanToolDeps,
} from "./tools/plan.js";
export {
  createWatchCreateTool,
  createWatchUpdateTool,
  watchCreateArgsSchema,
  watchUpdateArgsSchema,
  type WatchCreateArgs,
  type WatchUpdateArgs,
  type WatchToolDeps,
} from "./tools/watch.js";
export {
  createSpawnSubagentTool,
  spawnSubagentArgsSchema,
  type SpawnSubagentArgs,
  type SpawnSubagentToolDeps,
} from "./tools/spawn-subagent.js";
export {
  createJoinSubagentsTool,
  joinSubagentsArgsSchema,
  type JoinSubagentsArgs,
  type JoinSubagentsToolDeps,
} from "./tools/join-subagents.js";

// Specialists — the named personas spawn_subagent drives.
export {
  defineSpecialist,
  SpecialistRegistry,
  UnknownSpecialistError,
  BUILTIN_SPECIALISTS,
  researchPlannerSpecialist,
  historySweepSpecialist,
  sourceDigestSpecialist,
  citationVerifierSpecialist,
  createBuiltinSpecialistRegistry,
  verifyQuotes,
  type SpecialistDescriptor,
  type QuoteVerification,
  type QuoteVerificationReport,
} from "./specialists/index.js";
export {
  WatchPortError,
  SqlPortOverCapError,
  SqlPortNotPermittedError,
  RecordPortError,
  SubagentPortError,
  UnsupportedSearchFilterError,
} from "./tools/types.js";
export type {
  CitationSourceRead,
  SearchPort,
  SearchPortInput,
  SearchPortFilters,
  SearchPortResult,
  DocumentPort,
  DocumentPortResult,
  DocumentByUrlPort,
  DocumentByUrlPortResult,
  PersonPort,
  PersonPortInput,
  PersonPortResult,
  TrailPort,
  TrailPortOptions,
  SqlPort,
  SqlPortResult,
  SqlPortSource,
  RecordPort,
  RecordCitationResolved,
  RecordCitationRejection,
  ToolPorts,
  SourceBrowseInput,
  SourceBrowsePort,
  WatchPort,
  WatchPortNotify,
  WatchPortResult,
  WatchPortEntry,
  WatchPortDetail,
  WatchPortProbe,
  WatchPortRejection,
  SubagentPort,
  SubagentPortInput,
  SubagentPortResult,
  SubagentSpawnHandle,
  SubagentJoinInput,
  SubagentJoinResult,
  LoopReadPort,
  LoopListPortResult,
  LoopListObservation,
  LoopListReadIdentity,
  LoopListValidationFailure,
  LoopListReadOptions,
  LoopSearchPortInput,
  LoopSearchPortResult,
  TemporalReadPort,
  MessageCountPort,
  MessageCountPortInput,
  MessageCountPortResult,
  MessageCountPerson,
  MessageCountSource,
  MessageCountsBody,
  EntityContextPort,
  EntityContextResult,
  EntityContextSeed,
  EntityContextSeedKind,
} from "./tools/types.js";
export { ownerRecallCitations } from "./tools/annotate-many.js";
export { CitationReads } from "./tools/citation-reads.js";
export { captionText, isFromCaption, withoutCaptionLabel } from "./tools/caption.js";

export { invokeToolHandle } from "./invoke-tool.js";
export { markActivity, setActivityMarker, type ActivityMarker } from "./activity.js";

export { resolveManagedCodexNativeCommand } from "./codex-managed-native-command.js";

export { MANAGED_CODEX_CONVERSATION_REFUSAL } from "./codex-managed-process.js";
