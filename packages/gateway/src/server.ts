// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Hono, type Context, type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  DEFAULT_PUSH_RELAY_URL,
  DEFAULT_SYNC_LEASE_TTL,
  ownSourceSettings,
  pickSourceSettings,
  type OmnesisConfig,
} from "@omnesis/config";
import {
  createLogger,
  experimentalEnabled,
  parseDuration,
  ownedProcessCleanupReceipt,
  type HostNetwork,
  type WsRequestPayload,
  resolveSourceSettings,
} from "@omnesis/core";
import {
  missingHostedWriteScopes,
  SCOPE_ADMIN,
  SourceId,
  sourceTypeOf,
  type DeviceId,
  type DeviceRecord,
} from "@omnesis/types";
import { pictureCopiesAreOptIn, settingsKeepPictureCopies } from "@omnesis/source-sdk";
import { SourceFrontierService } from "./source-frontiers/service.js";
import { discoverGatewayNetworkIdentities } from "./remote-access/network-discovery.js";
import { getUrlCanonicalizerSpecs } from "./url-canonicalizers.js";
import { captureAbsenceImportPolicy } from "./absence/import-window.js";
import { incompleteRequestBodyResponse, isIncompleteRequestBody } from "./http/incomplete-body.js";
import { resolveRequestOAuthUrls } from "./http/oauth-request.js";
import { mountTailscaleRoutes } from "./http/routes/tailscale.js";
import { mountRemoteAccessRoutes } from "./http/routes/remote-access.js";
import { AddressChecks } from "./remote-access/address-check.js";
import { BrowserAddresses } from "./remote-access/browser-addresses.js";
import { SignInAddresses } from "./remote-access/sign-in-addresses.js";
import { HostAccess } from "./remote-access/host-access.js";
import { HostTailscaleService } from "./remote-access/host-tailscale.js";
import { RemoteAccessSettingsStore } from "./remote-access/settings.js";
import { agentSignInOrigins, type AgentSignInOptions } from "./access/agent-addresses.js";
import { createServedByGatewayCheck } from "./access/served-by-gateway.js";
import { GatewayAddresses } from "./remote-access/gateway-addresses.js";
import { GatewayNetwork } from "./remote-access/gateway-network.js";
import { McpAddresses } from "./remote-access/mcp-addresses.js";
import { homeSignInMiddleware, mcpAddressGate } from "./http/mcp-address-gate.js";
import { mountPortalSignalRoutes } from "./http/routes/portal-signals.js";
import { PortalSignals } from "./portal-signals/hub.js";
import { markRelayRequestExposure } from "./http/client-ip.js";

import { labFeatureEnabled } from "./lab/store.js";
import { createVerificationAdmission } from "./mcp/events/server.js";
import { eventStreamTimingFromEnv } from "./mcp/events/stream.js";
import { LabService } from "./lab/service.js";
import { mountLabRoutes } from "./http/routes/lab.js";

import { strictRoute } from "./http/scope.js";
import { httpActivityName, withActivity } from "./observability/main-activity.js";
type Db = Database.Database;
import { hostname } from "node:os";
import { join } from "node:path";
import {
  gatewayProofs,
  isTokenActive,
  lookupToken,
  lookupSession,
} from "./data/repositories/TokenRepository.js";
import { finishDocumentCascade } from "./absence/document-cascade.js";
import { StorageRetentionService } from "./storage/retention.js";
import { StorageService } from "./storage/service.js";
import { StorageResumeSync } from "./storage/resume-sync.js";
import { mountStorageRoutes } from "./http/routes/storage.js";
import { getDevice, isRevokedDeviceKey } from "./data/repositories/DeviceRepository.js";
import {
  CLIENT_VERSION_PARAM,
  createReportedVersionRecorder,
} from "./http/reported-client-version.js";
import { getSource } from "./data/repositories/SourceRepository.js";
import { getWipeEpoch, listCursorRows } from "./data/repositories/SyncStateRepository.js";
import {
  ANALYTICS_REPLICA_READS,
  type AnalyticsReplicaReads,
} from "./http/services/analytics-replica-reads.js";
import { directReadPort } from "./scheduler/read-port.js";
import { SyncLeaseRegistry } from "./sync-lease.js";
import { SourceWriteEpochFence } from "./source-write-epoch-fence.js";
import { type WriteGate, directWriteGate } from "./write-gate.js";
import {
  directIndexWriteGate,
  workerCoordinatedIndexWriteGate,
  type IndexWriteGate,
} from "./indexer/index-write-gate.js";
import { runWithTiming, newRequestTiming } from "./request-timing.js";
import { type MetricsRegistry, callerKindFromDeviceKind, type CallerKind } from "./metrics.js";
import { runWithPriority, callerKindToPriority, type Priority } from "./priority.js";
import { SchedulerQueueFullError, type SchedulerMetricsSnapshot } from "./scheduler/index.js";
import { resolveRuntimeSettings } from "./runtime-settings.js";
import { type SyncStatusRegistry } from "./sync-status.js";
import { createCollectorDeviceResolver } from "./collector-device-resolver.js";
import { mountLoopRoutes } from "./brain/http.js";
import { mountTaskRoutes } from "./brain/tasks/http.js";
import { getNoteRuns } from "./brain/note-agent/storage.js";
import { resolveBrainSettings } from "./brain/config.js";
import { prepareDecisionPayloadErasureReader } from "./brain/decision-payload.js";
import { mountBrainAdminRoutes } from "./brain/admin-http.js";
import { mountCognitionRoutes } from "./http/routes/cognition.js";
import { mountTemporalRoutes } from "./http/routes/temporal.js";
import { CognitionQueryService } from "./http/services/CognitionQueryService.js";
import { cognitionTranscriptsDir } from "./brain/transcripts.js";
import { mountPushRoutes } from "./http/routes/push.js";
import { type EventBus } from "./events.js";
import { mountModelPendingRoute } from "./models/pending.js";
import { registerModelRoutes } from "./models/routes.js";
import { registerDecisionRoutes } from "./models/decision-routes.js";
import { CaptureRoutingService } from "./dictation/capture-routing.js";
import { WatchRoutingService } from "./dictation/watch-routing.js";
import { mountCaptureRoutes, mountWatchCaptureRoutes } from "./http/routes/watch-capture.js";
import { mountTranscribeRoutes } from "./http/routes/transcribe.js";
import { mountTranscriptionVocabularyRoutes } from "./http/routes/transcription-vocabulary.js";
import { mountShareRoutes } from "./http/routes/shares.js";
import { ShareService } from "./shares/service.js";
import { mountVoiceNoteRoutes } from "./http/routes/voice-notes.js";
import { VoiceNoteService, pendingVoiceNoteIds } from "./voice-notes/index.js";
import { mountRecordingRoutes } from "./http/routes/recordings.js";
import {
  DEFAULT_CONVERSATION_GAP_SECONDS,
  RecordingTranscriptionService,
} from "./recordings/index.js";
import { calendarEventsFrom } from "./recordings/calendar.js";
import { TemporalQueryService } from "./enrichment/temporal/temporal-query-service.js";
import {
  OMNESIS_RECORDINGS_PROVIDER_ID,
  OMNESIS_RECORDINGS_SOURCE_ID,
  buildRecordingDocument,
  seedOmnesisRecordingsSourceMeta,
} from "./sources/omnesis-recordings/index.js";
import { mountOcrRoutes } from "./http/routes/ocr.js";
import { ForbiddenError, HttpError, configChangeRefused, errorResponse } from "./http/errors.js";
import { credentialedCorsOrigins, portalSessionMayAct } from "./http/session-origin.js";
import { requestIdMiddleware } from "./http/middleware/request-id.js";
import { requestContextMiddleware } from "./http/middleware/request-context.js";
import { corsMiddleware } from "./http/middleware/cors.js";
import { auditMiddleware } from "./http/middleware/audit.js";
import { methodRoutePattern, routeTemplate } from "./http/route-template.js";
import { EventService } from "./http/services/EventService.js";
import { DocumentService } from "./http/services/DocumentService.js";
import { SourceDataRemovalService } from "./http/services/SourceDataRemovalService.js";
import { AnalyticsSourceModeTransitionAdoption } from "./http/services/AnalyticsSourceModeTransitionAdoption.js";
import { PersonService } from "./http/services/PersonService.js";
import { AnalyticsService } from "./http/services/AnalyticsService.js";
import { StatusCache } from "./http/services/StatusCache.js";
import { SourceService } from "./http/services/SourceService.js";
import { AuthService, scheduleSessionRefresh } from "./http/services/AuthService.js";
import { DoctorService } from "./http/services/DoctorService.js";
import { DeviceDoctorService } from "./http/services/DeviceDoctorService.js";
import { CollectorDescriptorCache } from "./http/services/CollectorDescriptorCache.js";
import { SourceSettingsService } from "./http/services/SourceSettingsService.js";
import { PushAdminService } from "./http/services/PushAdminService.js";
import { WatermarkService } from "./http/services/WatermarkService.js";
import {
  SourceUrlRecanonicalizationService,
  planSourceUrlRecanonicalization,
} from "./domain/SourceUrlRecanonicalization.js";
import { PairingService } from "./http/services/PairingService.js";
import { DeviceService } from "./http/services/DeviceService.js";
import { PushRegistrationService } from "./http/services/PushRegistrationService.js";
import { storageProtectionMiddleware } from "./http/middleware/storage-protection.js";
import { hasPendingRecordingChunks } from "./recordings/restore-review.js";
import { mountRecordingReviewRoutes } from "./http/routes/admin/recording-review.js";
import { mountStatusRoutes, mountDbSizeRoute } from "./http/routes/status.js";
import { mountPortalRoutes } from "./http/routes/portal.js";
import { mountPortalHandoffRoutes } from "./http/routes/portal-handoff.js";
import { devicePathObservation } from "./http/device-path-observation.js";
import { mountAdminRoutes } from "./http/routes/admin.js";
import { SelfIdentityService } from "./http/services/SelfIdentityService.js";
import { ManagedInstallationService } from "./http/services/ManagedInstallationService.js";
import { mountDirectCandidateRoutes } from "./http/routes/direct-candidates.js";
import { mountDeviceEnrollmentRoutes } from "./http/routes/device-enrollment.js";
import { mountCloudPairingRoutes } from "./http/routes/cloud-pairing.js";
import { mountStepUp } from "./http/step-up.js";
import { mountBackupRoutes } from "./http/routes/backup.js";
import { mountExportRoutes } from "./http/routes/export.js";
import { mountArtifactRoutes } from "./http/routes/artifacts.js";
import { ArtifactDownloadService } from "./http/services/ArtifactDownloadService.js";
import { mountModelCredentialsRoutes } from "./http/routes/model-credentials.js";
import {
  mountDocumentCoreRoutes,
  mountDocumentRefsRoute,
  mountDocumentByIdRoute,
  mountSyncStateRoutes,
} from "./http/routes/documents.js";
import { mountDevAnnotationsRoutes } from "./http/routes/dev-annotations.js";
import { mountGatewayProofRoute } from "./http/routes/gateway-proof.js";
import { mountWebCapturePolicyRoutes } from "./http/routes/web-capture-policy.js";
import { WebCapturePolicyService } from "./sources/web/capture-policy.js";
import { registerWebPreviewAdmission } from "./sources/web/preview-admission.js";
import { DocumentPreviewService } from "./previews/service.js";
import { cascadeDeletedDocuments } from "./document-deletion-cascade.js";
import { createDeclaredPreviewAdmission } from "./previews/declared-admission.js";
import { mountImageCaptionRoutes } from "./http/routes/admin/image-captions.js";
import { mountImageSearchRoutes } from "./http/routes/admin/image-search.js";
import { mountDocumentPreviewRoutes } from "./http/routes/document-previews.js";
import { getOwnedWebDomains } from "./owned-web-domains.js";
import { mountWatchV2Routes } from "./http/routes/watch.js";
import { mountDocumentGraphRoute } from "./http/routes/document-graph.js";
import { mountGraphWalkRoute } from "./http/routes/graph.js";
import { mountDocumentTrailRoute } from "./http/routes/document-trail.js";
import { mountBrowserNotesRoutes } from "./http/routes/browser-notes.js";
import { mountBrowserFindRoutes } from "./http/routes/browser-find.js";
import { FindSearchService } from "./search/find/service.js";
import { BrowserFindStreamService } from "./http/services/BrowserFindStreamService.js";
import { BrowserFindService } from "./http/services/BrowserFindService.js";
import { BrowserNotesEditService } from "./http/services/BrowserNotesEditService.js";
import { mountBrowserNotesEditRoutes } from "./http/routes/browser-notes-edit.js";
import { BrowserNotesService } from "./http/services/BrowserNotesService.js";
import { mountNotesRoutes } from "./http/routes/notes.js";
import { NotesProvenanceService } from "./sources/omnesis-notes/provenance.js";
import {
  bootOmnesisNotes,
  OMNESIS_NOTES_PROVIDER_ID,
  OMNESIS_NOTES_SOURCE_ID,
  type OmnesisNotesRuntime,
} from "./sources/omnesis-notes/index.js";
import { mountAgentMessagesRoutes } from "./http/routes/agent-messages.js";
import {
  bootAgentConversations,
  isHarnessSource,
  type AgentConversationsRuntime,
} from "./sources/agent-conversations/index.js";
import { mountSearchRoutes } from "./http/routes/search.js";
import { createGatewaySearchPort } from "./agent/ports.js";
import { deviceToolCaller } from "./agent/device-caller.js";
import {
  mountAgentRoutes,
  withCallerResolver,
  type AgentConfigSnapshot,
} from "./http/routes/agent.js";
import { createGatewayDirectMcpService } from "./agent/direct-mcp.js";
import { mountPrivacyRoutes } from "./http/routes/privacy.js";
import { mountPrivacyAnswerLiveRoutes } from "./http/routes/privacy-answer-live.js";
import { mountApprovalHookRoutes } from "./http/routes/approval-hook.js";
import { ApprovalHookService } from "./privacy/approval-hook.js";
import { createApprovalHookAdapters } from "./privacy/approval-hook-adapters.js";
import { ChatApprovalService } from "./privacy/chat-approvals.js";
import { approvalLinkUrl, mountApprovalLinkRoutes } from "./http/approval-link.js";
import { createWatchInstructionsApprovalHookAdapter } from "./privacy/approval-hook-instructions.js";
import { createWatchTaskApprovalHookAdapter } from "./privacy/approval-hook-watch-task.js";
import { mountInstructionsRoutes } from "./http/routes/instructions.js";
import { OperatorInstructionsStore } from "./instructions/store.js";
import { DirectMcpExecutionBoundary } from "./mcp/direct-execution-boundary.js";
import { mountMcpWatchActivityRoutes } from "./http/routes/mcp-watch-activity.js";
import { mountWatchCompileLiveRoutes } from "./http/routes/watch-compile-live.js";
import { mountConnectionHookRoutes } from "./http/routes/connection-hooks.js";
import { mountWatchHookRoutes } from "./http/routes/watch-hooks.js";
import { mountWatchInstructionsRoutes } from "./http/routes/watch-instructions.js";
import { watchHookApprovalDestination, isAskConnection } from "./mcp/events/watch-hook.js";
import { mountMcpStreamableRoutes, type McpHttpRuntime } from "./http/routes/mcp-streamable.js";
import { SourceFilterService } from "./http/services/SourceFilterService.js";
import { mountSourceFilterRoutes } from "./http/routes/source-filters.js";
import { mountOAuthAccessRoutes } from "./http/routes/oauth-access.js";
import { mountLegacyMcpCutoverRoute } from "./http/routes/legacy-mcp-cutover.js";
import { AccessService } from "./access/service.js";
import { HostCallAuthorizer } from "./access/host-call-authority.js";
import { HostIdentityVerifier } from "./access/host-identity.js";
import { resolveDeviceAnswerScope } from "./access/device-answer-scope.js";
import { resolveMcpRequestResource } from "./access/oauth-urls.js";
import { mountSubscriptionRoutes } from "./http/routes/subscriptions.js";
import { mountNotificationRoutes } from "./http/routes/notifications.js";
import { mountMobilePermissionHealthRoute } from "./http/routes/mobile-permission-health.js";
import { MobilePermissionHealthService } from "./http/services/MobilePermissionHealthService.js";
import { SubscriptionService } from "./subscriptions/index.js";
import { PrivacyPolicyStore } from "./privacy/policy-store.js";
import { PrivacyReviewer } from "./privacy/reviewer.js";
import { createWatchExistenceReviewer } from "./privacy/watch-existence-review.js";
import { mountPeopleRoutes } from "./http/routes/people.js";
import { mountAnalyticsRoutes } from "./http/routes/analytics.js";
import { mountIndexerRoutes } from "./http/routes/indexer.js";
import {
  buildSessionCookieHeader,
  getSessionCookie,
  portalCsrfToken,
  sessionCookieName,
} from "./http/cookies.js";
import { createConversationSearch } from "./sources/omnesis-chat/search.js";
import type { AccessSummaryReads } from "./access/summary-reads.js";
import type { SourceFilterReads } from "./http/services/SourceFilterService.js";
import type { StorageAccounting } from "./storage/accounting.js";
import type { StoragePressureManager } from "./storage/pressure.js";
import type { SemanticSearchStatus } from "@omnesis/source-sdk";
import type { DiskUsageSnapshot } from "@omnesis/core/doctor";
import type { SqlQueryRunner } from "./sql-query-runner.js";
import type { TlsLifecyclePort } from "./http/routes/admin/internals.js";
import type { AgentCertificateTrust } from "./tls-lifecycle/agent-trust.js";
import type { PreviewLookup } from "./previews/attach.js";
import type { DocumentPreviewStore } from "./previews/store.js";
import type { ImageCaptionService } from "./image-captions/service.js";
import type { SamePictureService } from "./same-picture/service.js";
import type { ImageSearchService } from "./image-search/service.js";
import type { PushPlan } from "@omnesis/core/push";
import type Database from "better-sqlite3";
import type { BootstrapSettingsView } from "./brain/bootstrap-status.js";
import type { SourcePermissionNotifier } from "./push/producers/source-permission.js";
import type { PushTransport } from "./watch/push-transport.js";
import type { SystemInfo } from "./system-info.js";
import type { ModelManager } from "./models/manager.js";
import type { AnalyticsDb } from "./analytics-db.js";
import type { SearchPipeline } from "./search/pipeline.js";
import type { PersonLookupGate } from "./domain/person-lookup.js";
import type { AuthFlowRegistry } from "./auth-flows.js";
import type { ImportFlowRegistry } from "./import-flows.js";
import type { DeviceWsServer } from "./ws.js";
import type { IComputeScheduler } from "./http/services/ports.js";
import type { StatusCacheReads } from "./http/services/status-cache-reads.js";
import type { ConfigStore } from "./config-store.js";
import type { AppEnv, AuthContext } from "./http/routes/types.js";
import type { CognitionBudgetSettings } from "./brain/cognition/budget.js";
import type { TemporalStoreReads } from "./enrichment/temporal/temporal-store-window.js";

const log = createLogger("gateway:http");

// ── Auth model ──────────────────────────────────────────────────────────────
//
// The outer auth middleware (below) only parses the bearer token / portal
// session cookie and stores the result on the request context — it does NOT
// reject. Every individual route declares its policy at the mount site via
// `scope.public()`/`.read()`/`.admin()`/`.writeAny()`/`.readBulk()`
// (see `http/scope.ts`). The `strictRoute()` wrapper
// applied to the app at construction time throws at registration if any
// mount is missing a guard — that's the fail-closed gate.

export function createServer(
  db: Db,
  dbPath?: string,
  opts?: {
    /** Actual boot-time encrypted-store admission evidence, never a requested config flag. */
    storageProtection?: import("./storage-protection.js").GatewayStorageProtection;
    /** Transport lifecycle admission, shared by HTTP and WebSocket upgrades. */
    requestAdmission?: MiddlewareHandler<AppEnv>;
    /**
     * The single-writer gate (`WriterWorkerProxy` in production,
     * `directWriteGate(db)` in tests). Every write against omnesis.db
     * MUST go through this object.
     */
    writeGate?: WriteGate;
    /**
     * Optional compute gate — when provided, snapshot-reconcile pre-checks
     * if any deletions are needed on the io worker before paying the
     * writer-queue cost.
     */
    ioGate?: IComputeScheduler;
    /**
     * The worker threads the operator's `POST /sql` runs on, under its time
     * limit. Absent (tests), the query runs on the calling thread.
     */
    sqlQueryRunner?: Pick<SqlQueryRunner, "run">;
    /**
     * Read worker for the status cache's periodic refresh and for the replica
     * ledger reads of an analytics page. Absent, they read on the main handle.
     */
    readPorts?: StatusCacheReads &
      AnalyticsReplicaReads &
      Partial<SourceFilterReads> &
      Partial<AccessSummaryReads>;
    /**
     * Optional metrics sink. When provided, every authenticated
     * request is recorded into the registry keyed by
     * (route template, caller kind). Exposed at GET /admin/metrics.
     */
    metrics?: MetricsRegistry;
    processVitals?: {
      snapshot(windowSeconds: number): import("./process-vitals.js").ProcessVitalsSnapshot;
    };
    /** Recorded main-thread stalls, for GET /admin/stalls and the doctor. */
    stalls?: import("./observability/stall-monitor.js").StallReportPort;
    /**
     * Optional Scheduler — only the `snapshot(windowSec)` surface is used,
     * so tests can pass a minimal stub.
     */
    scheduler?: {
      snapshot(windowSeconds: number): SchedulerMetricsSnapshot;
      pauseBackground(): void;
      resumeBackground(): void;
      isBackgroundPaused(): boolean;
      kickPeriodicAndWait(taskName: string, timeoutMs?: number): Promise<unknown>;
      quiescePeriodics(): void;
      beginUserAdmission?(): import("./scheduler/admission.js").AdmissionHold;
    };
    /**
     * The document preview store (`previews.db`). Without it previews are
     * neither accepted nor served, and documents carry no `preview`.
     */
    previewStore?: DocumentPreviewStore;
    /** Image search over the preview store; absent with it. */
    imageSearch?: ImageSearchService;
    /** Image descriptions over the same store; absent with it. */
    imageCaptions?: ImageCaptionService;
    /** Links between documents that keep the same picture; absent with it. */
    samePictures?: SamePictureService;
    /**
     * Optional background-jobs registry.
     */
    backgroundJobs?: import("./background-jobs/index.js").BackgroundJobsRegistry;
    /**
     * Optional token-usage accumulator. The auth middleware calls
     * `note(tokenId, deviceId)` on every authenticated request; the
     * Scheduler-driven `auth.flushTokenUsage` PeriodicTask drains it
     * every 5s into one writer call per pending token.
     */
    tokenUsageBuffer?: import("./scheduler/tasks/auth.js").TokenUsageBuffer;
    /** Successful principal OAuth auth beacons, flushed asynchronously by the Scheduler. */
    principalCredentialUsageBuffer?: import("./scheduler/tasks/auth.js").PrincipalCredentialUsageBuffer;
    onDocumentsUpserted?: (sourceId: string, count: number) => void;
    /** How current each source is; made here when nothing else shares it. */
    sourceFrontiers?: SourceFrontierService;
    /**
     * Receives the omnesis-notes quick-capture runtime when it boots. Supplying
     * this lifecycle owner also boots the runtime eagerly; without one, boot is
     * deferred until the first notes request. The composition root keeps it for
     * the shutdown sequence — `flushAll()` then `dispose()` — so a capture that
     * landed within the debounce window before SIGTERM still lands as a corpus
     * document. Any non-test caller that may serve `/notes` must supply this
     * callback and perform the same shutdown sequence.
     */
    onOmnesisNotesRuntime?: (runtime: OmnesisNotesRuntime) => void;
    onAgentConversationsRuntime?: (runtime: AgentConversationsRuntime) => void;
    /**
     * Receives the subscription service once it is built. The composition root
     * keeps it so the delivery loop — constructed later, and the only thing
     * that runs on a timer after a privacy-policy edit — can re-evaluate
     * pending watches.
     */
    onSubscriptionService?: (service: SubscriptionService) => void;
    /** Receives the started status cache so the composition root can stop it before closing DBs. */
    onStatusCache?: (cache: StatusCache) => void;
    /**
     * Low-disk write guard. Free MB on the gateway DB volume below
     * which `DocumentService` rejects ingestion with 507. Resolved by
     * `index.ts` from `runtime-settings.ts` (env > config > default 500).
     * Omitted in tests → guard inert.
     */
    minFreeDiskMb?: number;
    /**
     * Sub-batch size for the document-ingest event-loop yield. Resolved by
     * `index.ts` from `runtime-settings.ts` (config `gateway.ingestYieldBatch`,
     * default 250). Omitted in tests → services use the default.
     */
    ingestYieldBatch?: number;
    config?: OmnesisConfig;
    configStore?: ConfigStore;
    /**
     * The operator's `OMNESIS.md`. Defaults to one over `configDir` when that
     * is wired; without either, `/admin/instructions` reports the feature
     * unavailable and every agent prompt carries no operator section.
     */
    operatorInstructions?: OperatorInstructionsStore;
    pushPlan?: {
      getRelaySettings(): { enabled: boolean; url: string; visible?: boolean };
      getFcmProjectId(): Promise<string | undefined>;
    };
    indexDb?: Db;
    /**
     * The Watch V2 shadow runtime's admin surface, when the subsystem is on.
     * Undefined outside experimental mode — the routes are not mounted at all.
     */
    watchV2Routes?: import("./http/routes/watch.js").WatchV2RoutesDeps;
    /** The watches connected apps own, read when an MCP request needs them. */
    connectionWatches?: () =>
      import("./subscriptions/connection-watches.js").ConnectionWatchService | undefined;
    /** Where MCP Events webhooks are sent; present when the delivery drain runs. */
    mcpEventsTransport?: import("./mcp/events/webhook-transport.js").WebhookTransport;
    searchPipeline?: SearchPipeline;
    getDecision?: () => import("@omnesis/core").DecisionCapability | null;
    recordCaptureDecisionSpend?: (modelId: string, inputTokens: number) => Promise<void>;
    recordWatchDecisionSpend?: (modelId: string, inputTokens: number) => Promise<void>;
    recordFindDecisionSpend?: (modelId: string, inputTokens: number) => Promise<void>;
    /** Read-worker gate for the Direct MCP `lookup_people` port. */
    personLookupGate?: PersonLookupGate;
    /** Whether the mention worth gate is active, so Direct `temporal_query` hides unworthy mentions. */
    mentionWorthGateActive?: () => boolean;
    /** Read worker for the store half of temporal reads (Direct `temporal_query`, `/temporal/*`). */
    temporalStoreReads?: TemporalStoreReads;
    /** Test/embedding override for the fixed Direct MCP façade. */
    directMcpService?: import("./agent/direct-mcp.js").DirectMcpService;
    /** Receives the stateless MCP HTTP runtime for graceful shutdown. */
    onMcpHttpRuntime?: (runtime: McpHttpRuntime) => void;
    /** Demo agent service. Routes 503 when undefined. */
    agentService?: import("./agent/service.js").AgentService;
    /** Human-readable reason the agent is unavailable. Surfaced in the 503 message. */
    agentDisabledReason?: string;
    /** Shared mutable deps object for agent routes. The caller mutates its properties to hot-swap the agent service at runtime without a restart. */
    agentRouteDeps?: import("./http/routes/agent.js").AgentRoutesDeps;
    /** Subscription service override (tests or a model-backed compiler). */
    subscriptionService?: SubscriptionService;
    /** Shared policy authority for fallback subscription wiring. */
    privacyPolicyStore?: PrivacyPolicyStore;
    /** Agent config snapshot. Used as fallback when `agentRouteDeps` is not provided. */
    agentConfig?: AgentConfigSnapshot;
    analyticsDb?: AnalyticsDb;
    wsServer?: DeviceWsServer;
    /** Shared fleet-doctor coordinator. Production passes the WS lifecycle singleton. */
    deviceDoctorService?: DeviceDoctorService;
    /** Transfers doctor cleanup ownership to the enclosing process shutdown fence. */
    onDoctorCleanupOwner?: (owner: Pick<DoctorService, "cleanupFailure" | "close">) => void;
    /**
     * Each connected collector's source descriptors. Production passes the
     * instance the WS lifecycle prefetches into; without one, the routes fill
     * their own on first use.
     */
    collectorDescriptors?: CollectorDescriptorCache;
    /** Shared device update service, including reconnect/result lifecycle state. */
    fleetUpdateService?: import("./http/services/FleetUpdateService.js").FleetUpdateService;
    /** Portal-session-only gateway-host update orchestration. */
    hostFleetUpdateService?: import("./http/services/HostFleetUpdateService.js").HostFleetUpdateService;
    syncStatus?: SyncStatusRegistry;
    authFlows?: AuthFlowRegistry;
    importFlows?: ImportFlowRegistry;
    /**
     * Metadata about the embedding model the indexer loads.
     */
    indexerModel?: {
      name: string;
      path: string;
      present: boolean;
      modelsDir: string;
    };
    /** Semantic-search state against the memory budget, on `/index/stats` and in the doctor. */
    getSemanticSearch?: () => SemanticSearchStatus | null;
    /**
     * Indexer worker readiness. Used by the portal's search view.
     */
    indexerReadiness?: () =>
      | { status: "spawning"; message?: string }
      | { status: "loading-model"; message?: string; stage?: string; progress?: number }
      | { status: "ready" }
      | { status: "failed"; reason: string }
      | { status: "disabled"; reason: string };
    /**
     * Operator-facing trigger for the indexer's on-demand passes.
     */
    indexerControl?: {
      /** Resolves null when no indexer worker is ready to run the pass. */
      reindexMissing: () => Promise<{ indexed: number; errors: number } | null>;
      rebuild?: (mode?: import("./indexer/indexer-lifecycle.js").EmbedSwapMode) => Promise<void>;
      wake?: () => void;
      /**
       * Delete a source's index data through the worker that owns index.db,
       * including while it is still starting. Returns undefined only when no
       * worker owns the handle, so the caller can safely use the direct path.
       */
      deleteSourceIndex?: (sourceId: string) => Promise<number> | undefined;
      deleteDocumentIndexBatch?: (
        id: string,
        limit: number,
        sourceDeleted: boolean,
      ) => Promise<import("./indexer/db.js").DocumentIndexDeleteBatchResult> | undefined;
      deleteDocumentsIndexBatch?: (
        ids: readonly string[],
        limit: number,
        sourceDeleted: boolean,
      ) => Promise<import("./indexer/db.js").DocumentIndexDeleteBatchResult> | undefined;
      /** Latest docs/sec indexing throughput, or null when unknown. */
      getIndexRate?: () => number | null;
    };
    /**
     * People-graph control hooks. `wakeMergeEval` kicks the merge-rules
     * eval periodic task so user-issued merge mutations (rule create /
     * candidate accept / cluster merge / rule delete) materialize in
     * `people.merged_into` within seconds instead of waiting out the
     * task's idle backoff. `fastApplyMergeRules` goes further: it
     * recomputes + applies the equivalences at the calling request's
     * priority, so a human-issued merge lands before the response even
     * when the background lanes are congested.
     */
    peopleControl?: {
      wakeMergeEval?: () => void;
      fastApplyMergeRules?: () => Promise<void>;
    };
    /**
     * Model manager. When provided, mounts the `/admin/models/*` and
     * `/admin/system-info` routes.
     */
    modelManager?: ModelManager;
    /** Bundled and gateway-refreshed Models.dev model metadata and provider logos. */
    modelsDevCatalog?: import("./models/models-dev-catalog.js").ModelsDevCatalog;
    decisionCatalog?: import("./models/models-dev-decisions.js").ModelsDevDecisionCatalog;
    /** Decision model setup routes (probe, verify). */
    decisionRoutes?: import("./models/decision-routes.js").DecisionRouteOptions;
    /** Snapshot getter for `/admin/system-info`. Required when modelManager is provided. */
    getSystemInfo?: () => SystemInfo;
    /** Inference overview getter — used by model routes. */
    getInferenceOverview?: () => import("@omnesis/core").InferenceOverview;
    /**
     * Inference config-health getter — the degraded (typo'd / dangling) role
     * assignments + a one-line summary. Surfaced on `/status` so a capability
     * silently disabled by a bad assignment becomes a named, queryable signal.
     */
    getConfigHealth?: () => import("@omnesis/core").ConfigHealth;
    getModelHealth?: () => import("@omnesis/core").ModelHealth;
    /** Last successful install-aware release check, or null before one succeeds. */
    getReleaseCheck?: () => import("@omnesis/core/release-check").ReleaseCheckSnapshot | null;
    /** Progress and problems of encrypting legacy prose and history at rest. */
    getContentProtection?: () => import("./content-protection.js").ContentProtectionStatus;
    /**
     * Briefs feature-gate getter (experimental) — advertised as the `briefs`
     * field on `GET /status` so clients can tell feature-hidden from
     * shown-but-needs-a-model. Omitted ⇒ advertised inactive.
     */
    getBriefsStatus?: () => import("./brain/index.js").BriefsFeatureStatus;
    getWatchCompilerStatus?: () => { modelAssigned: boolean };
    /**
     * Gateway dictation gate — advertised as `dictation` on
     * `GET /status` and enforced by `POST /notes/voice`. Omitted ⇒ the route
     * is not mounted and `/status` advertises it inactive.
     */
    getDictationStatus?: () => import("./dictation/index.js").DictationFeatureStatus;
    getNoteAgentStatus?: () => import("./brain/note-agent/runner.js").NoteAgentStatus;
    /** The owner's note agent switch, read as each note is captured. */
    isNoteAgentEnabled?: () => boolean;
    /** The cascades that follow a task change (loop mirror, scheduled checks, observations). */
    taskEffects?: import("./brain/tasks/service.js").TaskEffects;
    /** Receives the voice-note queue so the composition root can stop it on shutdown. */
    onShareService?: (service: ShareService) => void;
    onVoiceNoteService?: (service: import("./voice-notes/index.js").VoiceNoteService) => void;
    onRecordingService?: (
      service: import("./recordings/index.js").RecordingTranscriptionService,
    ) => void;
    /** Tells the voices of recorded conversations apart; null while that is off or not ready. */
    voiceSeparator?: () => import("./recordings/voices/voices.js").VoiceSeparator | null;
    voiceSeparatorReady?: () => Promise<
      import("./recordings/voices/loader.js").VoiceSeparatorReadiness
    >;
    voiceSeparatorRevision?: () => number;
    /** Replay-only settable briefs decision clock (backtest mirror). */
    briefsClock?: import("./brain/virtual-clock.js").MutableClock;
    /** The interest ledger, for the Debug → Cognition tab. Omitted ⇒ the tab's routes 404. */
    interest?: import("./brain/interest/engine.js").InterestEngine;
    /**
     * The Brain drainer's live-run registry, shared by the composition
     * root so `/admin/brain/runs` can flag the run executing right now.
     */
    cognitionActivity?: import("./brain/admin-http.js").RunActivityReader;
    sweeps?: import("./brain/sweeps/service.js").SweepService;
    getSweepsEnabled?: () => boolean;
    /** Resolved `brain.bootstrap` knobs, read live, for the lane's status route. */
    getBootstrapSettings?: () => BootstrapSettingsView;
    getBudgetSettings?: () => CognitionBudgetSettings;
    startBootstrap?: (now: number) => Promise<number>;
    /** The io worker, so the bootstrap backlog scan runs off the main loop. */
    io?: import("./brain/bootstrap-status.js").BootstrapBacklogReader &
      import("./brain/bootstrap-status.js").BootstrapTimelineReader;
    /** Probe one HTTP backend (auth'd) and update its cached status — used by the probe route. */
    probeBackend?: (
      key: string,
    ) => Promise<{ status: "ok" | "reachable" | "unreachable"; models: string[]; reason?: string }>;
    /** A confidential backend's enclave verification evidence — used by the attestation routes. */
    backendAttestation?: (
      key: string,
      opts?: { fresh?: boolean },
    ) => Promise<import("@omnesis/core").ConfidentialAttestationReport | undefined>;
    /** Behaviorally verify one (backend, model, role) — used by the verify route. */
    verifyModel?: (
      key: string,
      model: string,
      role: import("@omnesis/core").CapabilityRole,
      opts?: { force?: boolean },
    ) => Promise<import("@omnesis/core").CapabilityVerdict>;
    /** Whether an assignment may be written — `PATCH /admin/config` refuses one that may not. */
    vetAssignment?: (
      role: import("@omnesis/core").CapabilityRole,
      value: import("@omnesis/core").AssignmentValue,
      /** The whole config write, so a check can tell what else it changes. */
      body: unknown,
    ) => Promise<{ ok: true } | { ok: false; reason: string }>;
    /** Built-in Codex backend status and device-login hooks, mounted with model routes. */
    getCodexStatus?: () => import("@omnesis/core").CodexBackendStatus;
    refreshCodexStatus?: () => Promise<import("@omnesis/core").CodexBackendStatus>;
    setupCodexAgent?: (
      model: string,
    ) => Promise<import("./models/agent-assignment-setup.js").AgentSetupResult>;
    getCodexRuntimeUpdate?: () => Promise<import("@omnesis/core").CodexRuntimeUpdateSnapshot>;
    startCodexRuntimeUpdate?: (opts: {
      dryRun: boolean;
    }) => Promise<import("@omnesis/core").CodexRuntimeUpdateSnapshot>;
    cancelCodexRuntimeUpdate?: () => Promise<import("@omnesis/core").CodexRuntimeUpdateSnapshot>;
    /** The operator's own Claude Code CLI: status refresh and assisted Agent setup. */
    refreshClaudeCodeStatus?: () => Promise<import("@omnesis/core").ClaudeCodeBackendStatus>;
    setupClaudeCodeAgent?: (
      model: string,
    ) => Promise<import("./models/agent-assignment-setup.js").AgentSetupResult>;
    /** Refresh the Anthropic Models API catalog on demand. */
    refreshAnthropicStatus?: () => Promise<import("@omnesis/core").BackendStatus | undefined>;
    /**
     * "Recently used" entries for a reference capability (served by
     * `GET /admin/models/recent/:capability`). Optional; the route answers
     * with no entries when unwired.
     */
    getRecentModels?: (
      capability: import("@omnesis/core").CapabilityRole,
    ) => import("./models/recent-models.js").RecentModelsResult;
    /** Runtimes the gateway's operating system provides, for the model picker. */
    getNativeRuntimes?: () => Promise<import("@omnesis/core").NativeRuntimeStatus[]>;
    /** Automatic private-model setup by role, served as `localSetup` on `GET /admin/models`. */
    getLocalModelSetup?: () => Partial<
      Record<
        import("@omnesis/core").CapabilityRole,
        import("./models/local-model-setup.js").LocalModelSetupStatus
      >
    >;
    startCodexLogin?: () => Promise<import("@omnesis/core").CodexLoginFlow>;
    getCodexLogin?: () => import("@omnesis/core").CodexLoginFlow | null;
    cancelCodexLogin?: () => Promise<{
      ok: true;
      canceled: boolean;
      flow: import("@omnesis/core").CodexLoginFlow | null;
    }>;
    logoutCodex?: () => Promise<{
      ok: true;
      status: import("@omnesis/core").CodexBackendStatus;
    }>;
    /**
     * Speech-to-text service. When provided, mounts `POST /inference/transcribe`
     * (gated behind the `stt` experimental feature). The collector calls it to
     * transcribe source audio (e.g. WhatsApp voice notes) during sync.
     */
    transcribeService?: import("./transcribe/index.js").TranscribeService;
    /** The model a capability is given, and whether it can run now. */
    resolveModel?: (
      role: import("@omnesis/core").CapabilityRole,
    ) => import("@omnesis/core").ResolvedAssignment;
    transcriptionVocabularyService?: import("./transcribe/vocabulary/service.js").TranscriptionVocabularyService;
    /**
     * OCR service. When provided, mounts `POST /inference/ocr` (gated behind
     * the `ocr` experimental feature). The collector calls it to recognize
     * text in image / scanned-PDF attachments during sync.
     */
    ocrService?: import("./ocr/index.js").OcrService;
    /**
     * Online-backup service. When provided, mounts the
     * `/admin/backup*` routes.
     */
    historyCleanup?: import("./storage/history-cleanup-service.js").HistoryCleanupService;
    backupService?: import("./http/services/BackupService.js").BackupService;
    /**
     * Portable data-export service. When provided, mounts the
     * `/admin/export*` routes.
     */
    exportService?: import("./http/services/ExportService.js").ExportService;
    /** Read only; readable exports must never create or replace an encryption key. */
    readExportRootKey?: () => Promise<string | null>;
    /**
     * The push transport. When provided, the APNs status/test routes mount
     * and document/analytics writes publish on the event bus for the watch
     * runtime to read.
     */
    pushTransport?: PushTransport;
    /** Built-in durable source-permission reminder producer. */
    mobilePermissionNotifier?: SourcePermissionNotifier;
    /** Generic, content-free wake for a validated pending MCP authorization. */
    accessAuthorizationNotifier?: import("./access/authorization-notifier.js").AccessAuthorizationNotifier;
    /** Asks the expired-access sweep to re-read when it should next wake. */
    accessCleanupWake?: () => void;
    /**
     * Tells open portals at once when something waiting for the owner changes.
     * The gateway entry point shares it with producers it wires itself; a
     * server made without one keeps its own.
     */
    portalSignals?: PortalSignals;
    /**
     * Optional in-process event bus override. Defaults to the singleton
     * exported from events.ts; tests can pass a fresh bus to avoid
     * cross-test leakage.
     */
    eventBus?: EventBus;
    /**
     * Gateway-host config dir (where model-provider credential files
     * live). When provided, mounts `/admin/model-credentials/*` routes.
     * Optional so tests that don't exercise model-provider config can
     * skip wiring it.
     */
    configDir?: string;
    /**
     * What a managing program declared it depends on. Defaults to the declaration in
     * `configDir`, so a test gateway with no config dir is never managed.
     */
    managedInstallation?: ManagedInstallationService;
    /**
     * The gateway's last measured on-disk footprint, for `/status` and the
     * doctor. Optional so test gateways need not walk a config dir.
     */
    getDiskUsage?: () => DiskUsageSnapshot | null;
    storagePressure?: StoragePressureManager;
    whenGrowthAllowed?: Promise<void>;
    storageReads?: import("./storage/reads.js").StorageReads;
    assertStorageCanGrow?: () => void;
    getStorageLogical?: () => StorageAccounting | null;
    getStorageIndex?: () => import("./storage/index-accounting.js").IndexStorageAccounting | null;
    onStorageService?: (service: StorageService) => void;
    onStorageResumeSync?: (resumeSync: StorageResumeSync) => void;
    refreshStorageIfStale?: () => void;
    getStorageAccountingStatus?: () => import("./storage/accounting-status.js").StorageAccountingStatus;
    refreshStorage?: () => Promise<void>;
    /**
     * Called after a model-provider credential file is written or
     * cleared. The gateway uses this to rebuild the affected provider in
     * place — flipping availability without a restart.
     */
    onModelCredentialsChanged?: (fileKey: string) => Promise<void> | void;
    /**
     * Resolved gateway-process timing budgets (subset surfaced to the
     * HTTP layer). Populated by `index.ts` from `runtime-settings.ts`;
     * tests that don't exercise these paths can omit it and get the
     * defaults below.
     */
    timings?: {
      /** Slow-request log/metrics threshold, ms. 0 disables. */
      slowRequestMs?: number;
      /** Default TTL applied to `/admin/devices/pair` when the body omits ttlMs. */
      pairingTtlMs?: number;
      /** Portal session-cookie TTL, ms. */
      sessionTtlMs?: number;
      /** Minimum interval between sliding portal-session refresh writes, ms. */
      sessionRefreshThrottleMs?: number;
    };
    /**
     * SHA-256 fingerprint (hex, lowercase, no colons) of the TLS leaf
     * cert the gateway is currently serving. Echoed by
     * `/admin/devices/pair` so the CLI can mint a V3 QR pairing payload
     * — iOS pins the fingerprint on first connect (TOFU). Optional only
     * so unit tests that build a server without TLS wiring can omit it.
     */
    tlsFingerprintSha256?: string | (() => string);
    /** Public SNI leaf used by cloud pairing; direct QR continues to use its default certificate. */
    cloudTlsFingerprintSha256?: string | (() => string | undefined);
    tlsSpkiFingerprintSha256?: string | (() => string);
    cloudTlsSpkiFingerprintSha256?: () => string | undefined;
    /** The served certificate's lifecycle, for `/admin/tls`. */
    tlsLifecycle?: TlsLifecyclePort;
    cloudRelayManagement?: import("@omnesis/cloud-relay").CloudRelayManagement;
    /** Who minted the served certificate and the file an agent on this machine trusts it by. */
    agentCertificateTrust?: () => AgentCertificateTrust;
    /** Where the plain-HTTP MCP address for agents on this computer stands. */
    localMcp?: () => import("./local-mcp-listener.js").LocalMcpState;
    /** HTTPS origins allowed in explicitly system-trusted V4 pairing payloads. */
    systemTrustPairingOrigins?: readonly string[] | (() => readonly string[]);
    /** Hosts the served certificate covers with a publicly trusted chain, at any port. */
    publiclyTrustedPairingHosts?: () => readonly string[];
    /** The `.local` name the gateway advertises with only real LAN addresses, or null. */
    advertisedPairingHost?: () => string | null;
    boundDirectAddress?: () => string | undefined;
    /** When the served certificate will next be replaced by the gateway, or null. */
    certificateRenewsAt?: () => Date | null;
    /**
     * Names the host is reached by that the gateway cannot discover for itself
     * (OMNESIS_TLS_EXTRA_NAMES), as far as the served certificate covers them.
     */
    pairingHostNames?: () => readonly string[];
    /** Whether the gateway runs inside a container. */
    inContainer?: boolean;
    /**
     * The network of the Docker host a bridged container runs on, as the
     * host's launcher recorded it (`<config>/host-network`), or null.
     */
    hostNetwork?: () => HostNetwork | null;
    /**
     * The gateway's public address and the MCP resources it implies, read on
     * every use: MCP OAuth derives its issuer from it, and a collector's
     * `auth.begin` gets it so a source's `authFlow` can build
     * `${publicBaseUrl}/oauth/callback`. Unset keeps loopback-only MCP OAuth
     * and the local-only `localhost:3003` callback fallback.
     */
    publicAddress?: import("./public-address.js").PublicAddressSource;
    cloudRelayExposure?: () => boolean;
    cloudIdentitySource?: () =>
      import("./http/services/CloudPairingConfiguration.js").CloudPairingIdentity | undefined;
    cloudPairingPublicOrigin?: () => string | undefined;
    /** A device waits for approval. `name` and `kind` are its own, untrusted description. */
    onCloudPairingRequest?: (request: {
      requestId: string;
      expiresAt: number;
      name: string;
      kind: string;
    }) => void;
    /** A device joined with nobody approving it; see `PairingServiceDeps`. */
    onDeviceJoined?: import("./http/services/PairingService.js").PairingServiceDeps["onDeviceJoined"];
    /** The gateway's own tailnet device; present when the installation has its helper program. */
    tailscaleEmbed?: import("./tailscale-embed/service.js").TailscaleEmbedService;
    /** The Omnesis relay origin the gateway is enrolled under, once it has one. */
    relayPublicOrigin?: () => string | undefined;
    cloudIdentity?: {
      identity: import("@omnesis/cloud-relay").IdentityProvider;
      ownerAccountId: string;
    };
    additionalOAuthIssuerUrls?: import("./access/oauth-urls.js").OAuthIssuerSource;
    /**
     * Gateway listen port. Advertises the local MCP setup address and scopes the portal session
     * cookie name per-port (see `sessionCookieName(port)` in
     * `http/cookies.ts`) so two gateways on the same host don't
     * overwrite each other's `__omnesis_session` cookie in the browser.
     * Omit in tests that don't exercise the portal cookie path.
     */
    port?: number;
    /**
     * Search snapshot handle for /admin/search-snapshot/*. Pass-through
     * to the admin routes; only present when `search.snapshot.enabled`
     * is true in config. Narrow shape so server.ts doesn't import the
     * concrete handle class.
     */
    searchSnapshot?: {
      refresh(): Promise<number>;
      stats(): {
        readonly openedAt: number;
        readonly refreshCount: number;
        readonly lastRefreshAt: number | null;
        readonly lastRefreshDurationMs: number;
        readonly refreshErrors: number;
      };
    };
  },
) {
  const app = strictRoute(new Hono<AppEnv>());
  const managedInstallation =
    opts?.managedInstallation ?? ManagedInstallationService.forConfigDir(opts?.configDir);
  const portalSignals = opts?.portalSignals ?? new PortalSignals();
  // The connectivity choices that belong to no single way in. Every gateway has them: the owner's
  // own domain and Tailscale already on the computer need neither optional feature.
  const remoteAccessSettings = opts?.configDir
    ? new RemoteAccessSettingsStore(opts.configDir)
    : undefined;
  // Tailscale already on this computer forwards to the port the gateway listens on.
  const hostTailscale = opts?.port ? new HostTailscaleService(opts.port) : undefined;
  // What it lets the Internet reach through Funnel, under the owner's choices.
  const hostAccess =
    hostTailscale && remoteAccessSettings
      ? new HostAccess(hostTailscale, remoteAccessSettings)
      : undefined;
  const network = new GatewayNetwork({
    discoverIdentities: discoverGatewayNetworkIdentities,
    listenPort: opts?.port,
    listenAddress: process.env.OMNESIS_BIND,
    advertisedLocalName: opts?.advertisedPairingHost,
    hostNames: opts?.pairingHostNames,
    inContainer: opts?.inContainer,
    hostNetwork: opts?.hostNetwork,
  });
  const servedFingerprint = () => {
    const known = opts?.tlsFingerprintSha256;
    return (
      (typeof known === "function" ? known() : known) ??
      opts?.tlsLifecycle?.snapshot().served.fingerprintSha256 ??
      undefined
    );
  };
  // Every address this gateway has. Pairing, agent setup and the browser extension read this
  // one list, and each applies its own rules to it.
  const gatewayAddresses = new GatewayAddresses({
    network,
    ...(opts?.cloudRelayManagement ? { relay: opts.cloudRelayManagement } : {}),
    ...(opts?.tailscaleEmbed ? { tailscale: opts.tailscaleEmbed } : {}),
    ...(hostTailscale ? { hostTailscale } : {}),
    ...(hostAccess ? { apiAnswersInternet: () => hostAccess.apiAnswersInternet() } : {}),
    declared: () => {
      const declared = opts?.systemTrustPairingOrigins;
      if (declared) return typeof declared === "function" ? declared() : declared;
      const address = opts?.publicAddress?.baseUrl();
      return address ? [address] : [];
    },
    certifiedHosts: () => opts?.publiclyTrustedPairingHosts?.() ?? [],
    presented: createServedByGatewayCheck({
      fingerprint: servedFingerprint,
      ...(opts?.port !== undefined ? { listenPort: opts.port } : {}),
    }),
  });
  // None while the gateway listens on this machine alone.
  const onHomeNetwork = opts?.port && !network.loopbackOnly;
  // Which addresses answer MCP, and how far; enforced wherever the owner's choices are kept.
  const mcpAddresses = remoteAccessSettings
    ? new McpAddresses({
        settings: remoteAccessSettings,
        ...(onHomeNetwork ? { home: { origins: () => network.homeNetworkOrigins() } } : {}),
        publicBaseUrl: () => opts?.publicAddress?.baseUrl(),
        ...(opts?.relayPublicOrigin ? { relayOrigin: opts.relayPublicOrigin } : {}),
        ...(opts?.cloudRelayManagement ? { relayState: () => gatewayAddresses.relay() } : {}),
        ...(opts?.tailscaleEmbed ? { tailscale: opts.tailscaleEmbed } : {}),
        ...(hostAccess ? { host: hostAccess } : {}),
      })
    : undefined;
  // Agents sign in through every way in's own address: the relay's and the Tailscale device's
  // from the caller, this computer's Tailscale address while it serves the gateway.
  const oauthIssuers: import("./access/oauth-urls.js").OAuthIssuerSource | undefined = mcpAddresses
    ? () => [
        ...(typeof opts?.additionalOAuthIssuerUrls === "function"
          ? opts.additionalOAuthIssuerUrls()
          : (opts?.additionalOAuthIssuerUrls ?? [])),
        ...mcpAddresses.hostIssuer(),
      ]
    : opts?.additionalOAuthIssuerUrls;
  app.use("*", async (c, next) => {
    let release: (() => void) | undefined;
    if (opts?.cloudRelayExposure?.()) {
      // The WebSocket adapter writes its upgrade symbol onto the bindings object it
      // passed in and reads it back from that one, so the object is marked, not copied.
      const bindings = typeof c.env === "object" && c.env !== null ? c.env : {};
      c.env = bindings;
      release = markRelayRequestExposure(bindings);
    }
    try {
      await next();
    } finally {
      release?.();
    }
  });

  if (opts?.requestAdmission) app.use("*", opts.requestAdmission);
  app.use("*", requestIdMiddleware());

  // CORS — mounted before onError so it answers preflight even for
  // unauthenticated requests AND so CORS headers are present on error
  // responses. Reads live config through a thunk (off when unset, so a
  // createServer without a configStore is simply inert).
  app.use(
    "*",
    corsMiddleware(() => opts?.configStore?.get().gateway?.cors),
  );
  // Single-writer gate. Falls back to directWriteGate(db) when the
  // caller didn't provide one.
  const w: WriteGate = opts?.writeGate ?? directWriteGate(db);
  const accessService = new AccessService(db, w, opts?.readPorts);

  // An address the owner turned MCP off on serves none of MCP's paths; an agent the owner
  // connected there is told why.
  if (mcpAddresses) {
    app.use(
      "*",
      mcpAddressGate(
        mcpAddresses,
        (rawToken, resource) => accessService.lookupAccessToken(rawToken, resource) !== null,
      ),
    );
    // Agents on the home network sign in through the address they used, once the owner allows it.
    app.use("*", homeSignInMiddleware(mcpAddresses));
  }

  // Centralized error mapping. Every route handler can either:
  //
  //   1. THROW an HttpError subclass (BadRequestError, NotFoundError,
  //      BadGatewayError, ServiceUnavailableError, …) — preferred. The
  //      onError below maps it to the canonical envelope:
  //          { error, code, detail? } at err.status.
  //   2. Throw something else — falls through to the sanitized 500
  //      branch (no err.message leak; requestId for correlation).
  //
  // Two transient writer-side failure modes get explicit 503 +
  // Retry-After=1 mappings so the collector's http client recognises
  // them as backpressure rather than escalating:
  //
  //   - SchedulerQueueFullError — the priority queue's hard cap was
  //     hit. Self-heals as the writer drains.
  //   - SQLITE_READONLY — write attempted against the read-only
  //     handle (transient during shutdown / failover).
  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return errorResponse(c, err);
    }
    // A body cut off in transit (a phone suspended mid-upload) is "send it
    // again", not a verdict on the payload — see `http/incomplete-body.ts`.
    if (isIncompleteRequestBody(c, err)) {
      const reqId = (c.get("requestId") as string | undefined) ?? "?";
      log.warn(`408 incomplete request body on ${c.req.method} ${c.req.path} [req=${reqId}]`);
      return incompleteRequestBodyResponse(c);
    }
    if (err instanceof HTTPException) {
      // Most commonly: validate(json) middleware encountered a malformed
      // JSON body — Hono throws HTTPException(400, { message: "Malformed
      // JSON in request body" }). Surface as a structured 400 envelope
      // matching the rest of the validation layer.
      //
      // Logged for the same reason `errorResponse` logs its refusals: a
      // client whose requests the gateway refuses must be diagnosable from
      // the gateway's own journal.
      const reqId = (c.get("requestId") as string | undefined) ?? "?";
      log.warn(
        `${err.status} BAD_REQUEST on ${c.req.method} ${c.req.path} [req=${reqId}]: ${err.message}`,
      );
      return c.json({ error: err.message || "request error", code: "BAD_REQUEST" }, err.status);
    }
    if (err instanceof SchedulerQueueFullError) {
      log.warn(`scheduler queue full on ${c.req.method} ${c.req.path}: ${err.message}`);
      return c.json(
        {
          error: "writer queue full — try again in a moment",
          code: "QUEUE_FULL",
          detail: { op: err.taskName, priority: err.priority },
        },
        503,
        { "Retry-After": "1" },
      );
    }
    const sqliteCode = (err as { code?: string }).code;
    const looksLikeReadonly =
      sqliteCode === "SQLITE_READONLY" ||
      err.message?.includes("SQLITE_READONLY") ||
      err.message?.includes("attempt to write a readonly database");
    const reqId = (c.get("requestId") as string | undefined) ?? "?";
    if (looksLikeReadonly) {
      log.error(`SQLITE_READONLY on ${c.req.method} ${c.req.path} [req=${reqId}]: ${err.message}`);
      return c.json(
        { error: "gateway db temporarily read-only — try again", code: "SQLITE_READONLY" },
        503,
        { "Retry-After": "1" },
      );
    }
    // Sanitized 500. Don't leak err.message or stack to
    // the client; log the full stack server-side and surface only the
    // request id (already resolved as `reqId` above for the
    // SQLITE_READONLY branch) so an operator can correlate.
    log.error(
      `unhandled error in ${c.req.method} ${c.req.path} [req=${reqId}]: ${err.stack ?? err.message}`,
    );
    return c.json(
      {
        error: "Internal server error",
        code: "INTERNAL_ERROR",
        ...(reqId !== "?" ? { requestId: reqId } : {}),
      },
      500,
    );
  });

  // Per-port session cookie name — see `sessionCookieName` in
  // `http/cookies.ts`. The auth middleware (below) and the portal routes
  // both read/write this exact name; threading it through a single const
  // here keeps them in lock-step.
  const cookieName = sessionCookieName(opts?.port);
  const sessionMaxAgeS =
    opts?.timings?.sessionTtlMs !== undefined
      ? Math.max(1, Math.floor(opts.timings.sessionTtlMs / 1000))
      : undefined;

  // Typed gate for `index.db` writes. Built once
  // here from the long-lived writable handle the gateway opened at
  // boot; `DocumentService` + `SourceService` consume the gate
  // instead of reaching into `indexer/db.ts` directly. The model-
  // swap path uses its own brief-reopen helper from
  // `indexer/index-write-gate.ts` since the indexer worker (the
  // long-lived single writer) gets disposed before that op fires.
  //
  // `deleteIndexBySource` is the one op that must not race the worker's
  // backfill, so it routes through the worker (serialized, owning the usearch
  // handle) when one is running, falling back to the direct path otherwise.
  const indexWriteGate: IndexWriteGate | undefined = opts?.indexDb
    ? workerCoordinatedIndexWriteGate(
        opts.indexDb,
        (sourceId) => opts?.indexerControl?.deleteSourceIndex?.(sourceId),
        (id, limit, sourceDeleted) =>
          opts?.indexerControl?.deleteDocumentIndexBatch?.(id, limit, sourceDeleted),
        (ids, limit, sourceDeleted) =>
          opts?.indexerControl?.deleteDocumentsIndexBatch?.(ids, limit, sourceDeleted),
      )
    : undefined;

  // ── Services ──────────────────────────────────────────────────────────
  const sourceWriteEpochFence = new SourceWriteEpochFence();
  const eventService = new EventService(
    db,
    opts?.eventBus,
    !!opts?.pushTransport,
    opts?.ingestYieldBatch,
  );
  // Every delete path below hands its deleted ids to the one deleted-documents
  // cascade (cognitive state, then previews), including storage trimming.
  const previewStore = opts?.previewStore;
  const cascadeDeleted = (documentIds: readonly string[]): Promise<void> =>
    cascadeDeletedDocuments(db, w, previewStore, documentIds);
  // One removal service for every multi-store wipe: the document routes'
  // source/provider wipes and SourceService's stream removals on detach,
  // move and per-device resync.
  const sourceDataRemoval = new SourceDataRemovalService({
    db,
    writeGate: w,
    indexWriteGate,
    analyticsDb: opts?.analyticsDb,
    sourceWriteEpochFence,
    cascadeCognitionFor: cascadeDeleted,
  });
  // Bound once the capture policy service exists below; it needs this service to purge.
  const webCapturePolicyRef: { current?: WebCapturePolicyService } = {};
  const sourceFrontiers = opts?.sourceFrontiers ?? new SourceFrontierService(db);
  const documentService = new DocumentService({
    db,
    writeGate: w,
    previewStore,
    events: eventService,
    webCapturePolicy: () => webCapturePolicyRef.current?.ingestPolicy() ?? null,
    ingestYieldBatch: opts?.ingestYieldBatch,
    configStore: opts?.configStore,
    config: opts?.config,
    indexWriteGate,
    analyticsDb: opts?.analyticsDb,
    ioGate: opts?.ioGate,
    sourceWriteEpochFence,
    sourceDataRemoval,
    indexerWake: opts?.indexerControl?.wake,
    onDocumentsUpserted: opts?.onDocumentsUpserted,
    onFrontierCommitted: (sourceId, deviceId) => sourceFrontiers.committed(sourceId, deviceId),
    settlePushedData: async (sourceId) => {
      if (isHarnessSource(sourceId)) await agentConversationsRuntime.flushAll();
    },
    // Low-disk ingestion guard. Inert unless both the DB path and a
    // threshold are wired (production always wires both; most tests omit).
    gatewayDbPath: dbPath,
    assertStorageCanGrow: opts?.assertStorageCanGrow,
    minFreeDiskBytes:
      opts?.minFreeDiskMb !== undefined ? opts.minFreeDiskMb * 1024 * 1024 : undefined,
  });
  const personService = new PersonService(
    db,
    w,
    {
      wakeMergeEval: opts?.peopleControl?.wakeMergeEval,
      fastApplyMergeRules: opts?.peopleControl?.fastApplyMergeRules,
      ...(opts?.configStore
        ? {
            getBrainExcludedSources: () =>
              resolveBrainSettings(opts.configStore!.get().brain).excludedSources,
          }
        : {}),
    },
    opts?.ioGate,
  );
  const deviceService = new DeviceService(db);
  const pushRegistrationService = new PushRegistrationService({
    devices: deviceService,
    writeGate: w,
    getConfig: opts?.configStore ? () => opts.configStore!.get() : undefined,
    isManagedInstallation: () => managedInstallation.status() !== undefined,
    getRelaySettings:
      opts?.pushPlan?.getRelaySettings ??
      (() => ({ enabled: false, url: DEFAULT_PUSH_RELAY_URL, visible: false })),
    getFcmProjectId: opts?.pushPlan?.getFcmProjectId ?? (() => Promise.resolve(undefined)),
    onDeviceChanged: () => statusCache.bump(),
  });
  const analyticsReplicaReads = opts?.readPorts ?? directReadPort(ANALYTICS_REPLICA_READS, db);
  const analyticsService = opts?.analyticsDb
    ? new AnalyticsService(
        opts.analyticsDb,
        opts?.eventBus,
        !!opts?.pushTransport,
        (sourceId, cursorRow) => getWipeEpoch(db, sourceId, cursorRow),
        sourceWriteEpochFence,
        () => {
          const settings = resolveRuntimeSettings(opts?.configStore?.get() ?? opts?.config);
          return {
            minObservations: settings.snapshotAbsenceMinObservations,
            minAgeMs: settings.snapshotAbsenceMinAgeMs,
            maxMarksPerSnapshot: settings.snapshotAbsenceMaxMarksPerSnapshot,
          };
        },
        {
          cursorRows: (sourceId) => listCursorRows(db, sourceId),
          omissionCandidates: (sourceId, tableName, deviceId) =>
            analyticsReplicaReads.analyticsOmissionCandidates(sourceId, tableName, deviceId),
          claimedKeys: (sourceId, tableName, keyValues) =>
            analyticsReplicaReads.analyticsClaimedKeys(sourceId, tableName, keyValues),
          judgeTombstones: (args) => w.judgeAnalyticsTombstones(args),
          recordPresence: (args) => w.recordAnalyticsPresence(args),
          recordRestorerOmissions: (args) => w.recordAnalyticsRestorerOmissions(args),
        },
        !opts?.assertStorageCanGrow && (opts?.minFreeDiskMb === undefined || dbPath === undefined)
          ? undefined
          : {
              dbPath: dbPath ?? ".",
              minFreeBytes: (opts?.minFreeDiskMb ?? 0) * 1024 * 1024,
              assertStorageCanGrow: opts?.assertStorageCanGrow,
            },
        db,
        () =>
          captureAbsenceImportPolicy(
            opts?.configStore?.get() ?? opts?.config ?? {},
            opts?.configStore?.captureRevisionFence(),
          ),
      )
    : null;
  const statusCache = new StatusCache(db, opts?.analyticsDb, opts?.readPorts);
  // SourceService + AuthService are instantiated below, after the closure
  // helpers (notifySourceChange, syncSourceSettingsToConfig,
  // createOrReplaceDeviceForPair) are defined.

  // Slow-request tracer + metrics recorder. Resolved upstream in
  // runtime-settings.ts (env > config > default); the default below
  // covers tests that construct `createServer` directly.
  const SLOW_REQUEST_MS = opts?.timings?.slowRequestMs ?? 500;
  // Device-kind lookup cache. Typical installs have <10 paired devices and
  // even 1000 would be ~50KB — the eviction cost (LRU bookkeeping or a
  // hand-rolled FIFO cap) is greater than the keep cost. Unbounded Map
  // suffices; new devices are added on first lookup and never reclaimed
  // (deletions are rare and don't accumulate stale entries since the
  // device id never collides).
  const deviceKindCache = new Map<string, string | null>();
  function deviceKindFor(deviceId: DeviceId): string | null {
    const cached = deviceKindCache.get(deviceId);
    if (cached !== undefined) return cached;
    const dev = getDevice(db, deviceId);
    const kind = dev?.kind ?? null;
    deviceKindCache.set(deviceId, kind);
    return kind;
  }

  const tokenUsageBuffer = opts?.tokenUsageBuffer;
  const principalCredentialUsageBuffer = opts?.principalCredentialUsageBuffer;
  // A browser reports its version on the requests it already makes; only a
  // change from its row reaches the writer, as one background write.
  const reportedVersions = createReportedVersionRecorder({
    record: (id, version) =>
      runWithPriority("background", () => w.recordReportedDeviceVersion(id, version)),
  });

  // Mark each request with its method and the pattern of the route that
  // handles it (`GET /documents/:id`, never the URL), so a stall it causes on
  // the main thread is reported under that name. Its `next()` runs every later
  // middleware and the handler, auth included.
  app.use("*", (c, next) =>
    withActivity(httpActivityName(c.req.method, methodRoutePattern(c) ?? ""), next),
  );

  app.use("*", async (c, next) => {
    const startMs = Date.now();
    const timing = newRequestTiming();
    await runWithTiming(timing, async () => {
      await next();
    });
    const tookMs = Date.now() - startMs;
    const auth = c.get("auth") as AuthContext | undefined;

    let callerKind: CallerKind = "unknown";
    let callerLabel = "no-device";
    if (auth?.deviceId) {
      const kind = deviceKindFor(auth.deviceId);
      callerKind = callerKindFromDeviceKind(kind ?? undefined);
      callerLabel = kind ? `${auth.deviceId.slice(0, 8)} (${kind})` : auth.deviceId;
    } else {
      const ua = c.req.header("User-Agent");
      if (ua) callerLabel = `ua="${ua}"`;
    }

    const wq = timing.writerQueueMs;
    const wx = timing.writerExecMs;
    const calls = timing.writerCalls;

    if (opts?.metrics) {
      opts.metrics.recordRequest(routeTemplate(c), callerKind, {
        ts: Date.now(),
        totalMs: tookMs,
        writerQueueMs: wq,
        writerExecMs: wx,
        writerCalls: calls,
        status: c.res.status,
      });
    }

    if (SLOW_REQUEST_MS > 0 && tookMs >= SLOW_REQUEST_MS) {
      const other = Math.max(0, tookMs - wq - wx);
      const breakdown =
        calls > 0
          ? ` (wq=${wq}ms wx=${wx}ms other=${other}ms calls=${calls})`
          : ` (other=${other}ms calls=0)`;
      const reqId = (c.get("requestId") as string | undefined) ?? "?";
      log.warn(
        `slow ${c.req.method} ${c.req.path} in ${tookMs}ms${breakdown} [${callerLabel}] [req=${reqId}]`,
      );
    }
  });

  // Auth middleware: parse the Bearer token / portal session cookie and stash
  // the result on the context. Scope enforcement happens per-route via the
  // mount-site `scope.*()` guards (see `http/scope.ts`); this middleware
  // never 401s or 403s on its own.
  app.use("*", async (c, next) => {
    let auth: AuthContext | null = null;
    c.set("isOwnerPhone", (deviceId) => accessService.isOwnerPhone(deviceId));

    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const rawToken = authHeader.slice(7);
      const oauthUrls = resolveRequestOAuthUrls(
        c,
        opts?.publicAddress?.baseUrl(),
        opts?.publicAddress?.mcpResourceUrls(),
        oauthIssuers,
      );
      const principal =
        c.req.path === "/mcp" && oauthUrls
          ? (() => {
              const resource = resolveMcpRequestResource(c.req.url, oauthUrls.supportedResources);
              return resource ? accessService.lookupAccessToken(rawToken, resource) : null;
            })()
          : null;
      if (principal) {
        auth = {
          authMethod: "principal-oauth",
          deviceId: null,
          tokenId: null,
          scopes: [],
          accessTokenId: principal.accessTokenId,
          principalId: principal.principalId,
          principalName: principal.principalName,
          grantId: principal.grantId,
          grantRevision: principal.grantRevision,
          credentialId: principal.credentialId,
          oauthClientId: principal.oauthClientId,
          executionDeviceId: principal.executionDeviceId,
          capabilities: principal.capabilities,
          expiresAt: principal.expiresAt,
        };
        principalCredentialUsageBuffer?.note(principal.credentialId);
      } else {
        const info = lookupToken(db, rawToken);
        if (info) {
          let scopes = info.scopes;
          const device = getDevice(db, info.deviceId);
          if (device) {
            const missing = missingHostedWriteScopes(scopes, device.kind);
            if (missing.length > 0) {
              const reconciled = await w
                .reconcileDeviceTokenScopes(info.id, device.kind)
                .catch((err: unknown) => {
                  log.warn(
                    `Failed to reconcile scopes for ${device.name} (${device.kind}): ${err instanceof Error ? err.message : String(err)}`,
                  );
                  return null;
                });
              if (reconciled) {
                scopes = reconciled;
                log.info(
                  `Granted ${device.name} (${device.kind}) missing scopes: ${missing.join(", ")}`,
                );
              }
            }
          }
          auth = { authMethod: "bearer", deviceId: info.deviceId, tokenId: info.id, scopes };
          tokenUsageBuffer?.note(info.id, info.deviceId);
          if (device) reportedVersions.note(device, c.req.query(CLIENT_VERSION_PARAM));
        }
      }
    }

    if (!auth) {
      const sessionId = getSessionCookie(c.req.header("Cookie"), cookieName);
      if (sessionId) {
        const { info: session, expired } = lookupSession(db, sessionId);
        if (session) {
          const csrfToken = portalCsrfToken(sessionId);
          // A cookie alone does not show the portal sent a state-changing
          // request: a page on a sibling site can make the browser attach it.
          // See `http/session-origin.ts`.
          if (
            !portalSessionMayAct(
              { method: c.req.method, header: (name) => c.req.header(name) },
              csrfToken,
              credentialedCorsOrigins(opts?.configStore?.get().gateway?.cors),
            )
          ) {
            throw new ForbiddenError("Forbidden: cross-site request refused");
          }
          auth = {
            authMethod: "portal-session",
            deviceId: null,
            credentialDeviceId: session.credentialDeviceId,
            tokenId: session.tokenId,
            scopes: session.scopes,
            csrfToken,
          };
          // A paired Portal has its own device and its cookie traffic is useful
          // activity evidence for that row. A raw-token login instead borrows a
          // CLI/collector credential; never attribute browser traffic to that
          // credential owner's device.
          if (session.portalDeviceId !== null) {
            tokenUsageBuffer?.note(session.tokenId, session.portalDeviceId);
          }
          if (c.req.path !== "/portal/api/login" && c.req.path !== "/portal/api/logout") {
            const refreshed = scheduleSessionRefresh(
              w,
              sessionId,
              session.lastActiveAt,
              opts?.timings?.sessionTtlMs,
              opts?.timings?.sessionRefreshThrottleMs,
            );
            if (refreshed) {
              c.header(
                "Set-Cookie",
                buildSessionCookieHeader(sessionId, sessionMaxAgeS, cookieName),
              );
            }
          }
        } else if (expired) {
          void Promise.resolve(
            runWithPriority("background", () => w.purgeExpiredSession(sessionId)),
          ).catch(() => {
            /* beacon, ignore */
          });
        }
      }
    }

    if (auth) c.set("auth", auth);
    return next();
  });

  app.use(
    "*",
    storageProtectionMiddleware(deviceService, () => opts?.storageProtection),
  );

  app.use(
    "*",
    devicePathObservation(
      opts?.wsServer ? (id, path) => opts.wsServer!.noteConnectionPath(id, path) : undefined,
    ),
  );
  app.use("*", requestContextMiddleware());

  // Per-token / per-endpoint access logging — runs after auth +
  // request-context so `c.get("auth")` is populated. Off by default;
  // bails cheaply when unset.
  app.use(
    "*",
    auditMiddleware(() => opts?.configStore?.get().gateway?.audit),
  );

  // Priority middleware — runs after auth, derives a writer-queue
  // priority class from the calling device's kind (cli/portal/
  // ios → user; collector → realtime; unknown → realtime), and
  // installs it as the AsyncLocalStorage default for any
  // writer-proxy `call()` issued downstream.
  app.use("*", async (c, next) => {
    const auth = c.get("auth") as AuthContext | undefined;
    if (!auth) {
      // Truly unauthenticated (health, pairing, login) — no priority tag,
      // and it must not engage admission control.
      return next();
    }
    // A session-cookie (portal) caller carries no deviceId but is
    // unambiguously a human at a browser → user priority. Device-token
    // callers resolve from their device kind.
    const priority: Priority = auth.deviceId
      ? callerKindToPriority(callerKindFromDeviceKind(deviceKindFor(auth.deviceId) ?? undefined))
      : "user";

    // While a user-priority request is in flight, defer NEW background work
    // (admission control). Realtime collector ingest never engages it.
    if (priority === "user" && opts?.scheduler?.beginUserAdmission) {
      const hold = opts.scheduler.beginUserAdmission();
      try {
        await runWithPriority(priority, () => next());
      } finally {
        hold.release();
      }
      return;
    }
    await runWithPriority(priority, () => next());
  });

  // A passkey on the gateway's own page before an administrative action that loosens it, for
  // requests through the relay and devices that joined on their own. Before any guarded route.
  mountStepUp(app, {
    enrollment: () => opts?.cloudRelayManagement?.accountPairingIdentity?.()?.enrollment,
    enrollmentMethod: (deviceId) =>
      getDevice(db, deviceId as DeviceId)?.enrollment?.method ?? undefined,
    deviceName: (deviceId) => getDevice(db, deviceId as DeviceId)?.name,
  });

  // ── Closure helpers shared across route modules ─────────────────────

  function notifySourceChange<K extends "source.added" | "source.removed" | "source.updated">(
    type: K,
    deviceId: DeviceId,
    payload: WsRequestPayload<K>,
  ): void {
    if (!opts?.wsServer) return;
    void opts.wsServer.sendCommand(deviceId, type, payload).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("not connected")) {
        log.debug(
          `${type} queued skipped (device ${deviceId} offline) — client will resync on reconnect`,
        );
      } else {
        log.warn(`Failed to dispatch ${type} to device ${deviceId}: ${msg}`);
      }
    });
  }

  /**
   * Mirror a source's settings to the unified config file. Pass `null` to
   * erase the block (source removed). Random non-schema keys in the DB
   * config column are filtered out so validation doesn't reject the patch.
   */
  async function syncSourceSettingsToConfig(
    id: string,
    dbConfig: Record<string, unknown> | null | undefined,
    required = false,
  ): Promise<void> {
    if (!opts?.configStore) return;
    let res;
    try {
      res = await opts.configStore.update((current) => {
        // Deferred mode-transition publication must observe the source only
        // after it acquires ConfigStore's mutex. A concurrent PATCH or DELETE
        // may have committed since SQLite finalization returned.
        const resolvedConfig =
          dbConfig === undefined ? (getSource(db, SourceId(id))?.config ?? null) : dbConfig;
        const settings =
          resolvedConfig === null
            ? null
            : ownSourceSettings(current, id, pickSourceSettings(resolvedConfig));
        const sources = { ...current.sources };
        if (settings === null) {
          delete sources[id];
        } else {
          sources[id] = settings;
        }
        const next = { ...current, sources };
        if (Object.keys(sources).length === 0) {
          const { sources: _removed, ...withoutSources } = next;
          return withoutSources;
        }
        return next;
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.warn(`Config file sync for ${id} failed: ${message}`);
      if (required) throw error;
      return;
    }
    if (!res.ok) {
      const message = res.errors.map((e) => `${e.path} ${e.message}`).join("; ");
      log.warn(`Config file sync for ${id} rejected: ${message}`);
      if (required && res.managed) throw configChangeRefused(res);
      if (required) throw new Error(`Config file sync for ${id} rejected: ${message}`);
    }
  }

  // ─── Collector device resolution for admin source actions ───────────────
  //
  // Three variants. Each returns a `DeviceId` or a Hono `Response` to be
  // returned verbatim. Error responses carry a stable `code` field
  // (UPPERCASE_SNAKE) that CLI / portal clients switch on:
  //
  //   - 400 AMBIGUOUS_DEVICE         multiple collectors match
  //   - 400 NO_CAPABLE_DEVICE        no online collector hosts the type
  //   - 400 DEVICE_CANNOT_HOST_TYPE  explicit device declared caps but not the type
  //   - 400 NO_MATCHING_SOURCE       reauth: no source matches accountId
  //   - 404 DEVICE_NOT_FOUND         explicit deviceId malformed / absent
  //   - 404 DEVICE_NOT_COLLECTOR     explicit deviceId resolves to a non-collector
  //   - 404 NO_COLLECTOR_PAIRED      no collector device exists
  //   - 503 DEVICE_NOT_CONNECTED     explicit collector / required collector offline
  //   - 503 NO_COLLECTOR_ONLINE      collectors paired but none connected

  function jsonErr(
    status: number,
    code: string,
    message: string,
    extra?: Record<string, unknown>,
  ): Response {
    return new Response(JSON.stringify({ code, error: message, ...(extra ?? {}) }), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  const {
    resolveCollectorDeviceId,
    resolveCollectorDeviceIdForType,
    resolveCollectorDeviceIdForReauth,
    createOrReplaceDeviceForPair,
    deviceForSource,
  } = createCollectorDeviceResolver({
    db,
    wsServer: opts?.wsServer,
    syncStatus: opts?.syncStatus,
    jsonErr,
    writeGate: w,
  });

  const syncLease = new SyncLeaseRegistry({
    ttlMs: () =>
      parseDuration(opts?.configStore?.get().multiDevice?.leaseTtl ?? DEFAULT_SYNC_LEASE_TTL),
    isOnline: (deviceId) => opts?.wsServer?.isConnected(deviceId) ?? false,
  });
  sourceFrontiers.leaseHolderOf = (sourceId) => syncLease.holderOf(sourceId)?.deviceId ?? null;
  // One experiment gates everything that reads pictures; asked at each use,
  // since the owner switches it while the gateway runs.
  const imageUnderstanding = () => labFeatureEnabled(db, "imageUnderstanding");
  /** A source's `attachmentPreviews` setting as it applies; undefined when nothing sets it. */
  const attachmentPreviews = (sourceId: string) =>
    resolveSourceSettings(opts?.configStore?.get() ?? opts?.config ?? {}, sourceId)
      .attachmentPreviews;
  /** Whether any source saves previews of its attachments, or did: those it saved stay. */
  const keepsAttachmentPreviews = () =>
    statusCache.listSources.some(({ id }) => attachmentPreviews(String(id)) !== undefined);
  const sourceService = new SourceService({
    db,
    writeGate: w,
    previewStore,
    statusCache,
    wsServer: opts?.wsServer,
    syncStatus: opts?.syncStatus,
    indexWriteGate,
    sourceDataRemoval,
    sourceWriteEpochFence,
    sourceModeTransitionAdoption: opts?.analyticsDb
      ? new AnalyticsSourceModeTransitionAdoption({
          db,
          analyticsDb: opts.analyticsDb,
          writeEpochFence: sourceWriteEpochFence,
        })
      : undefined,
    syncLease,
    sourceFrontiers,
    listDevices: () => deviceService.listDevices(),
    imageUnderstanding,
    lastReportedDescriptors: (deviceId) => collectorDescriptors.lastReported(deviceId),
    notifySourceChange,
    syncSourceSettingsToConfig,
  });

  // What a source synced while it kept no small copies has none, so a source
  // that keeps them again is offered its pictures again.
  opts?.configStore?.onChange((before, after) => {
    const described = [...collectorDescriptors.allLastReported().values()].flat();
    const keepsNone = (config: OmnesisConfig, id: string) => {
      const type = sourceTypeOf(id);
      return !settingsKeepPictureCopies(
        resolveSourceSettings(config, id),
        described.some((d) => d.id === type && pictureCopiesAreOptIn(d)),
      );
    };
    return sourceService.offerPicturesAgain(
      statusCache.listSources
        .map((source) => String(source.id))
        .filter((id) => keepsNone(before, id) && !keepsNone(after, id)),
    );
  });

  const mobilePermissionHealthService = new MobilePermissionHealthService({
    writeGate: w,
    notifier: opts?.mobilePermissionNotifier,
  });

  // Finish any data purge a previous run left half-done. Nothing else would:
  // the source row is already gone, so no sync, scheduler tick or user action
  // ever visits those rows again. A no-op on the overwhelmingly common boot
  // where no removal was interrupted.
  sourceService.resumePendingRemovals();

  const pairingService = new PairingService({
    isStorageProtected: () => opts?.storageProtection?.atRest === "encrypted",
    db,
    writeGate: w,
    statusCache,
    sourceService,
    wsServer: opts?.wsServer,
    onDeviceJoined: opts?.onDeviceJoined,
  });
  // A collector on the owner's tailnet joins as the Tailscale device it proved to be.
  opts?.tailscaleEmbed?.useAdmission({
    revokedAt: (identity) => pairingService.provenCollectorRevokedAt(identity),
    admit: async (input) => {
      let result: Awaited<ReturnType<typeof pairingService.admitProvenCollector>>;
      try {
        result = await pairingService.admitProvenCollector(input);
      } catch (err) {
        log.warn(
          `Tailscale join could not be admitted: ${err instanceof Error ? err.message : String(err)}`,
        );
        return {
          outcome: "failed",
          error: "The gateway could not admit this collector. Try again.",
        };
      }
      if (result.outcome === "invalid" || result.outcome === "conflict")
        return { outcome: "failed", error: result.error };
      if (result.outcome !== "paired-device" || result.device.kind !== "collector")
        return { outcome: "failed", error: "The gateway could not admit this collector." };
      return {
        outcome: "paired-device",
        credentials: {
          device: { id: result.device.id, name: result.device.name, kind: "collector" },
          tokenId: result.tokenId,
          token: result.token,
          scopes: result.scopes,
        },
      };
    },
  });

  const authService = new AuthService({
    db,
    writeGate: w,
    redeemEnrollmentPairing: (pairingCode, capabilities) =>
      pairingService.redeem({ pairingCode, capabilities }),
    statusCache,
    sessionTtlMs: opts?.timings?.sessionTtlMs,
    sessionRefreshThrottleMs: opts?.timings?.sessionRefreshThrottleMs,
    createOrReplaceDeviceForPair: async (name, _kind, caps) =>
      createOrReplaceDeviceForPair(name, "portal", caps),
  });

  // Synchronous prime + background refresh tick.
  opts?.onStatusCache?.(statusCache);
  statusCache.start();

  // ── Routes ──────────────────────────────────────────────────────────
  mountMobilePermissionHealthRoute(app, mobilePermissionHealthService);
  let imageUnderstandingApplied = imageUnderstanding();
  const labService = new LabService(db, w, async (id) => {
    if (id === "imageUnderstanding" && imageUnderstanding() !== imageUnderstandingApplied) {
      opts?.imageSearch?.configChanged();
      opts?.imageCaptions?.configChanged();
      opts?.samePictures?.configChanged();
      const applied = imageUnderstanding();
      await sourceService.imageUnderstandingSwitched();
      imageUnderstandingApplied = applied;
    }
    await agentDeps.agentService?.refreshLabFeatures();
    // A delivery ticket does not outlive Watches: turned off, every ticket is
    // revoked, and the streams they hold end at their next check.
    if (!labFeatureEnabled(db, "watches")) {
      await w.revokeMcpEventTickets({
        scope: { kind: "all" },
        reason: "watches_off",
        now: Date.now(),
      });
    }
  });
  mountLabRoutes(app, labService);
  if (opts?.storagePressure) {
    const retention = new StorageRetentionService({
      db,
      writeGate: w,
      sourceWriteEpochFence,
      reads: opts.storageReads,
      captureAuthority: opts.configStore
        ? () => opts.configStore!.captureRevisionFence()
        : undefined,
      finishCascade: async (cascade) => {
        await finishDocumentCascade(cascade, {
          deleteIndex: indexWriteGate
            ? (ids) => indexWriteGate.deleteChunksByDocuments(ids)
            : undefined,
          cascadeCognition: cascadeDeleted,
          acknowledge: (id, part) => w.acknowledgeAbsenceCascade(id, part),
        });
      },
    });
    const storage = new StorageService({
      historyCleanup: opts.historyCleanup,
      pressure: opts.storagePressure,
      physical: opts.getDiskUsage ?? (() => null),
      logical: opts.getStorageLogical ?? (() => null),
      index: opts.getStorageIndex ?? (() => null),
      refresh: opts.refreshStorage ?? (() => Promise.resolve()),
      refreshIfStale: opts.refreshStorageIfStale,
      accountingStatus: opts.getStorageAccountingStatus,
      configStore: opts.configStore,
      retention,
      sourceWriteEpochFence,
      sourceExists: (sourceId) => getSource(db, SourceId(sourceId)) !== null,
      db,
      writeGate: w,
    });
    mountStorageRoutes(app, storage);
    opts.onStorageService?.(storage);

    const pressure = opts.storagePressure;
    const resumeSync = new StorageResumeSync({
      canGrow: () => ["normal", "warning"].includes(pressure.snapshot().state),
      refusedSources: () => sourceService.storageRefusedSources(),
      syncNow: (sourceId, timeoutMs) => sourceService.syncNow({ sourceIds: [sourceId], timeoutMs }),
    });
    pressure.onGrowthChange((paused) => (paused ? resumeSync.growthPaused() : resumeSync.kick()));
    opts.onStorageResumeSync?.(resumeSync);
  }

  const watchRouting = new WatchRoutingService({
    getConfig: () => opts?.configStore?.get() ?? opts?.config,
    getDecision: opts?.getDecision ?? (() => null),
    recordSpend: opts?.recordWatchDecisionSpend,
  });
  mountWatchCaptureRoutes(app, watchRouting);
  const captureRouting = new CaptureRoutingService({
    getConfig: () => opts?.configStore?.get() ?? opts?.config,
    getDecision: opts?.getDecision ?? (() => null),
    recordSpend: opts?.recordCaptureDecisionSpend,
  });
  mountCaptureRoutes(app, captureRouting);

  if (opts?.configStore)
    mountRecordingReviewRoutes(app, opts.configStore, () => hasPendingRecordingChunks(db));

  // Status block 1: /health, /config, /admin/config*, /status
  mountStatusRoutes(app, {
    managedInstallation,
    storageProtection: opts?.storageProtection,
    tailscaleEmbed: !!opts?.tailscaleEmbed,
    getLabStatus: () => labService.flags(),
    db,
    dbPath,
    config: opts?.config,
    configStore: opts?.configStore,
    configDir: opts?.configDir,
    indexDb: opts?.indexDb,
    statusCache,
    deviceService,
    getConfigHealth: opts?.getConfigHealth,
    getModelHealth: opts?.getModelHealth,
    getReleaseCheck: opts?.getReleaseCheck,
    getContentProtection: opts?.getContentProtection,
    getBriefsStatus: opts?.getBriefsStatus,
    getWatchCompilerStatus: opts?.getWatchCompilerStatus,
    getDictationStatus: opts?.getDictationStatus,
    ...(opts?.imageSearch ? { imageSearch: opts.imageSearch } : {}),
    ...(opts?.imageCaptions ? { imageCaptions: opts.imageCaptions } : {}),
    getWatchCaptureStatus: () => watchRouting.status(),
    getCaptureStatus: () => captureRouting.status(),
    getNoteAgentStatus: opts?.getNoteAgentStatus,
    keepsAttachmentPreviews,
    getTranscriptionVocabularyEnabled: () =>
      opts?.transcriptionVocabularyService?.enabled() ?? false,
    getDiskUsage: opts?.getDiskUsage,
    getStoragePressure: () => opts?.storagePressure?.snapshot() ?? null,
    vetAssignment: opts?.vetAssignment,
  });

  // Model manager + system info routes (admin scope). Registered only
  // when the gateway was wired with a manager.
  if (
    opts?.modelManager &&
    opts?.configStore &&
    opts?.getSystemInfo &&
    opts?.getInferenceOverview &&
    opts?.probeBackend &&
    opts?.verifyModel
  ) {
    registerModelRoutes(app, {
      modelManager: opts.modelManager,
      modelsDevCatalog: opts.modelsDevCatalog,
      decisionCatalog: opts.decisionCatalog,
      configStore: opts.configStore,
      getSystemInfo: opts.getSystemInfo,
      getInferenceOverview: opts.getInferenceOverview,
      probeBackend: opts.probeBackend,
      ...(opts.backendAttestation ? { backendAttestation: opts.backendAttestation } : {}),
      verifyModel: opts.verifyModel,
      getCodexStatus: opts.getCodexStatus,
      refreshCodexStatus: opts.refreshCodexStatus,
      setupCodexAgent: opts.setupCodexAgent,
      getCodexRuntimeUpdate: opts.getCodexRuntimeUpdate,
      startCodexRuntimeUpdate: opts.startCodexRuntimeUpdate,
      cancelCodexRuntimeUpdate: opts.cancelCodexRuntimeUpdate,
      refreshAnthropicStatus: opts.refreshAnthropicStatus,
      startCodexLogin: opts.startCodexLogin,
      getCodexLogin: opts.getCodexLogin,
      cancelCodexLogin: opts.cancelCodexLogin,
      logoutCodex: opts.logoutCodex,
      refreshClaudeCodeStatus: opts.refreshClaudeCodeStatus,
      setupClaudeCodeAgent: opts.setupClaudeCodeAgent,
      getRecentModels: opts.getRecentModels,
      getNativeRuntimes: opts.getNativeRuntimes,
      getLocalModelSetup: opts.getLocalModelSetup,
    });
  }

  mountModelPendingRoute(app, {
    db,
    ...(opts?.indexDb ? { indexDb: opts.indexDb } : {}),
    getConfig: () => opts?.configStore?.get() ?? opts?.config ?? {},
    resolveModel: (role) => opts?.resolveModel?.(role) ?? { role, kind: "disabled" },
    ...(opts?.indexerReadiness ? { indexerReadiness: opts.indexerReadiness } : {}),
    imageSearch: () => (imageUnderstanding() ? opts?.imageSearch?.status() : undefined),
    imageCaptions: () => (imageUnderstanding() ? opts?.imageCaptions?.status() : undefined),
    ...(opts?.transcribeService
      ? { sourceClipsInHand: () => opts.transcribeService!.sourceClipsInHand() }
      : {}),
    ...(opts?.ocrService ? { ocrFilesInHand: () => opts.ocrService!.filesInHand() } : {}),
  });

  if (opts?.decisionRoutes) registerDecisionRoutes(app, opts.decisionRoutes);

  // Speech-to-text route for source audio from the collector. Mounted only
  // when a transcribe service was wired.
  if (opts?.transcribeService) {
    mountTranscribeRoutes(app, {
      transcribeService: opts.transcribeService,
      getDictationStatus: opts.getDictationStatus,
    });
  }
  if (opts?.transcriptionVocabularyService) {
    mountTranscriptionVocabularyRoutes(app, opts.transcriptionVocabularyService);
  }

  // OCR route. Mounted only when an OCR service was wired.
  if (opts?.ocrService) {
    mountOcrRoutes(app, { ocrService: opts.ocrService });
  }

  // What agents may read changed in one of the owner's apps: an open portal re-reads
  // it, so a level or policy being edited there says it changed. Registered ahead of
  // the routes it follows. The source filter routes and the lookup only read.
  for (const changed of [
    "/admin/access/*",
    "/admin/privacy/policies/*",
    "/admin/privacy/policy/*",
  ]) {
    app.use(changed, async (c, next) => {
      await next();
      if (c.req.method === "GET" || !c.res.ok) return;
      if (/^\/admin\/access\/(source-filters\/|authorizations\/lookup$)/.test(c.req.path)) return;
      portalSignals.publish("access");
    });
  }

  // OAuth's authenticated Portal APIs must be registered before the Portal SPA's
  // `/portal/*` catch-all. Otherwise a real client reaches the HTML shell instead
  // of the JSON approval endpoints even though the route-level tests pass.
  const agentSignIn: AgentSignInOptions = {
    publicAddress: opts?.publicAddress,
    ...(opts?.port ? { loopbackBaseUrl: `https://localhost:${opts.port}` } : {}),
    additionalOAuthIssuerUrls: oauthIssuers,
    ...(mcpAddresses ? { mcpAddresses } : {}),
  };
  mountOAuthAccessRoutes(app, accessService, {
    publicAddress: agentSignIn.publicAddress,
    loopbackBaseUrl: agentSignIn.loopbackBaseUrl,
    additionalOAuthIssuerUrls: agentSignIn.additionalOAuthIssuerUrls,
    authorizationNotifier: opts?.accessAuthorizationNotifier,
    // A request arrived or was decided: wake the expiry sweep and the portals.
    onAuthorizationPending: () => {
      opts?.accessCleanupWake?.();
      portalSignals.publish("access");
    },
    onDeviceLevelChanged: () => statusCache.bump(),
    tlsFingerprintSha256: opts?.tlsFingerprintSha256,
    gatewayAddresses,
    agentCertificateTrust: opts?.agentCertificateTrust,
    ...(mcpAddresses ? { mcpAddresses } : {}),
    ...(opts?.localMcp ? { localMcp: opts.localMcp } : {}),
  });
  mountSourceFilterRoutes(app, {
    service: new SourceFilterService(
      opts?.readPorts,
      (sourceId) => opts?.syncStatus?.get(SourceId(sourceId))?.unitName,
      (sourceId) => {
        const report = opts?.syncStatus?.get(SourceId(sourceId));
        return report?.state === "syncing" ? report.progress : undefined;
      },
    ),
  });
  mountLegacyMcpCutoverRoute(app, {
    getDevice: (deviceId) => getDevice(db, deviceId),
    revokeToken: (tokenId) => w.revokeToken(tokenId),
  });

  // Portal block (redirect, source-meta, login/logout/session, SPA static)
  // Ahead of the portal's own routes, whose `/portal/*` fallback serves the page.
  // A stream lives only as long as what opened it: a portal session that is
  // still current, or a token that is still active.
  const streamStillAuthorized = (c: Context<AppEnv>): boolean => {
    const auth = c.get("auth");
    if (auth.authMethod === "portal-session") {
      const sessionId = getSessionCookie(c.req.header("Cookie"), cookieName);
      return (
        sessionId !== null && sessionId !== undefined && lookupSession(db, sessionId).info !== null
      );
    }
    if (auth.authMethod === "bearer" && auth.tokenId && auth.deviceId)
      return isTokenActive(db, auth.tokenId, auth.deviceId);
    return false;
  };
  mountPortalSignalRoutes(app, portalSignals, { stillAuthorized: streamStillAuthorized });
  mountPortalRoutes(app, {
    db,
    portalRoot: join(import.meta.dirname, "..", "portal"),
    authService,
    sourceService,
    sessionTtlMs: opts?.timings?.sessionTtlMs,
    sessionCookieName: cookieName,
  });
  // Opening the gateway's own address already signed in (cloud relay only).
  mountPortalHandoffRoutes(app, {
    db,
    writeGate: w,
    gatewayOrigin: () =>
      opts?.cloudRelayManagement?.accountPairingIdentity?.()?.enrollment.gatewayPasskey?.()?.origin,
    sessionCookieName: cookieName,
    sessionTtlMs: opts?.timings?.sessionTtlMs,
  });

  // /db-size — registered between portal and admin in the original.
  mountDbSizeRoute(app, { dbPath });

  // Online backup. Mounted only when the gateway wired a service
  // (production); route tests inject their own.
  if (opts?.backupService) {
    mountBackupRoutes(app, { backupService: opts.backupService });
  }

  // Portable data export. Same wiring contract as backup.
  if (opts?.exportService) {
    mountExportRoutes(app, { exportService: opts.exportService });
  }

  const artifactDownloads =
    opts?.backupService || opts?.exportService
      ? new ArtifactDownloadService({
          backupRoot: opts.backupService?.getArtifactRoot(),
          exportRoot: opts.exportService?.getArtifactRoot(),
          readExportRootKey: opts.readExportRootKey,
        })
      : undefined;
  if (artifactDownloads) {
    mountArtifactRoutes(app, {
      service: artifactDownloads,
      stillAuthorized: (c) => {
        const auth = c.get("auth");
        if (auth.authMethod === "bearer" && auth.tokenId && auth.deviceId)
          return isTokenActive(db, auth.tokenId, auth.deviceId);
        if (auth.authMethod === "portal-session") {
          const sessionId = getSessionCookie(c.req.header("Cookie"), cookieName);
          const session = sessionId ? lookupSession(db, sessionId).info : null;
          return Boolean(
            session?.scopes.includes(SCOPE_ADMIN) &&
            isTokenActive(db, session.tokenId, session.credentialDeviceId),
          );
        }
        return false;
      },
    });
  }

  // Model-provider credentials (gateway-host). Mounted before the
  // generic admin block so its specific routes resolve before any
  // greedier `/admin/*` matcher could intercept them.
  if (opts?.configDir) {
    mountModelCredentialsRoutes(app, {
      configDir: opts.configDir,
      onCredentialsChanged: opts.onModelCredentialsChanged,
    });
  }

  // Backs GET /admin/doctor. It folds the same bundle `omnesis doctor`
  // gathers over HTTP straight from in-process state, so the portal's
  // report and the CLI's are the same computation.
  // The app-bound push plan a phone would get today, for the doctor and the
  // push status alike; null for a phone that never announced its app.
  const planForPhone = (device: DeviceRecord): PushPlan | null =>
    (device.kind === "ios" || device.kind === "android") && device.capabilities.pushAppId
      ? pushRegistrationService.planForDevice(device, {
          platform: device.kind,
          appId: device.capabilities.pushAppId,
        })
      : null;
  const doctorService = new DoctorService({
    configDir: opts?.configDir,
    dbPath,
    getDiskUsage: opts?.getDiskUsage,
    configStore: opts?.configStore,
    statusCache,
    sourceService,
    wsServer: opts?.wsServer,
    indexStats: {
      db,
      indexDb: opts?.indexDb,
      configStore: opts?.configStore,
      config: opts?.config,
      indexerModel: opts?.indexerModel,
      indexerReadiness: opts?.indexerReadiness,
      getIndexRate: opts?.indexerControl?.getIndexRate,
      getSemanticSearch: opts?.getSemanticSearch,
    },
    getSystemInfo: opts?.getSystemInfo,
    getInferenceOverview: opts?.getInferenceOverview,
    getReleaseCheck: opts?.getReleaseCheck,
    getContentProtection: opts?.getContentProtection,
    getTlsLifecycle: opts?.tlsLifecycle ? () => opts.tlsLifecycle!.snapshot() : undefined,
    processVitals: opts?.processVitals,
    stalls: opts?.stalls,
    agentAuthorizations: () => accessService.agentDeviceAuthorizations(),
    pushPlanForDevice: planForPhone,
    ...(opts?.sweeps
      ? {
          sweeps: () => {
            const resolved = opts.sweeps!.resolve();
            return {
              laneEnabled: opts.getSweepsEnabled?.() ?? false,
              enabledCount: resolved.sweeps.filter((sw) => sw.enabled).length,
              issues: resolved.issues,
              digestWindowConflicts: opts.sweeps!.digestWindowConflicts(resolved.sweeps),
            };
          },
        }
      : {}),
  });
  opts?.onDoctorCleanupOwner?.(doctorService);
  const deviceDoctorService =
    opts?.deviceDoctorService ??
    new DeviceDoctorService({
      db,
      writeGate: w,
      wsServer: () => opts?.wsServer,
    });
  const collectorDescriptors =
    opts?.collectorDescriptors ?? new CollectorDescriptorCache({ wsServer: () => opts?.wsServer });
  const watermarkService = new WatermarkService(db);
  const sourceUrlRecanonicalization = new SourceUrlRecanonicalizationService(
    {
      plan: opts?.ioGate?.planSourceUrlRecanonicalization
        ? (specs, cursor) => opts.ioGate!.planSourceUrlRecanonicalization(specs, cursor)
        : async (specs, cursor) => planSourceUrlRecanonicalization(db, specs, cursor),
      apply: (cursor, mutations) => w.applySourceUrlRecanonicalizationPage(cursor, mutations),
      finish: (cursor) => w.finishSourceUrlRecanonicalization(cursor),
    },
    getUrlCanonicalizerSpecs,
  );

  // Admin block (metrics, devices, tokens, sources core, sync/status,
  // sources/auth, /oauth/callback, /devices/pair).
  const configStore = opts?.configStore;
  const addressChecks = new AddressChecks();
  const signInAddresses = mcpAddresses
    ? new SignInAddresses({
        addresses: mcpAddresses,
        checks: addressChecks,
        // A container's port is not the one its host publishes.
        ownOrigins: () =>
          opts?.port && !opts.inContainer
            ? gatewayAddresses
                .certifiedHosts()
                .map((host) => new URL(`https://${host}:${opts.port}`).origin)
            : [],
      })
    : undefined;
  const browserAddresses = signInAddresses
    ? new BrowserAddresses({
        addresses: signInAddresses,
        tailnet: () => gatewayAddresses.tailnet(),
        relay: async () => {
          const relay = await gatewayAddresses.relay();
          return relay?.origin ? { origin: relay.origin, trusted: relay.certificateTrusted } : null;
        },
      })
    : undefined;
  mountAdminRoutes(app, {
    managedInstallation,
    db,
    writeGate: w,
    selfIdentity: new SelfIdentityService({
      db,
      writeGate: w,
      ...(configStore
        ? {
            config: {
              get: () => configStore.get(),
              check: (transform) => configStore.check(transform),
              update: (transform) => configStore.update(transform),
            },
          }
        : {}),
    }),
    accessService,
    sourceUrlRecanonicalization,
    pushPlan: opts?.pushPlan,
    statusCache,
    sourceService,
    deviceService,
    pushRegistrationService,
    indexDb: opts?.indexDb,
    wsServer: opts?.wsServer,
    collectorDescriptors,
    ...(opts?.configStore
      ? {
          sourceSettings: new SourceSettingsService({
            db,
            configStore: opts.configStore,
            sourceService,
            collectorDescriptors,
            imageUnderstanding,
            wsServer: opts.wsServer,
          }),
        }
      : {}),
    authFlows: opts?.authFlows,
    importFlows: opts?.importFlows,
    metrics: opts?.metrics,
    processVitals: opts?.processVitals,
    stalls: opts?.stalls,
    scheduler: opts?.scheduler,
    backgroundJobs: opts?.backgroundJobs,
    pairingTtlMs: opts?.timings?.pairingTtlMs,
    publicBaseUrl: () => opts?.publicAddress?.baseUrl(),
    ...(signInAddresses ? { signInAddresses } : {}),
    imageUnderstanding,
    isOnThisComputer: (deviceId) => getDevice(db, deviceId)?.capabilities.hostname === hostname(),
    resolveCollectorDeviceId,
    resolveCollectorDeviceIdForType,
    resolveCollectorDeviceIdForReauth,
    deviceForSource,
    pairingService,
    tlsFingerprintSha256: opts?.tlsFingerprintSha256,
    tlsSpkiFingerprintSha256: opts?.tlsSpkiFingerprintSha256,
    cloudTlsSpkiFingerprintSha256: opts?.cloudTlsSpkiFingerprintSha256,
    tlsLifecycle: opts?.tlsLifecycle,
    cloudRelayManagement: opts?.cloudRelayManagement,
    gatewayAddresses,
    agentSignInOrigins: (requestUrl) => agentSignInOrigins(agentSignIn, requestUrl),
    ...(remoteAccessSettings
      ? { pairingPrefersRelay: () => remoteAccessSettings.get().first === "relay" }
      : {}),
    certificateRenewsAt: opts?.certificateRenewsAt,
    inContainer: opts?.inContainer,
    searchSnapshot: opts?.searchSnapshot,
    doctorService,
    deviceDoctorService,
    fleetUpdateService: opts?.fleetUpdateService,
    hostFleetUpdateService: opts?.hostFleetUpdateService,
    watermarkService,
  });
  mountDirectCandidateRoutes(app, {
    configDir: opts?.configDir,
    port: opts?.port,
    boundDirectAddress: opts?.boundDirectAddress,
  });
  mountTailscaleRoutes(app, opts?.tailscaleEmbed);
  if (remoteAccessSettings && mcpAddresses) {
    mountRemoteAccessRoutes(app, {
      settings: remoteAccessSettings,
      checks: addressChecks,
      ...(hostAccess ? { hostAccess } : {}),
      publicAddress: opts?.publicAddress,
      mcpAddresses,
      tailscaleEmbed: !!opts?.tailscaleEmbed,
      ...(opts?.localMcp ? { localMcp: opts.localMcp } : {}),
      ...(opts?.cloudRelayManagement ? { relay: opts.cloudRelayManagement } : {}),
      ...(opts?.tailscaleEmbed ? { tailscale: opts.tailscaleEmbed } : {}),
    });
  }
  const localSpkiFingerprint = () =>
    typeof opts?.tlsSpkiFingerprintSha256 === "function"
      ? opts.tlsSpkiFingerprintSha256()
      : opts?.tlsSpkiFingerprintSha256;
  mountDeviceEnrollmentRoutes(app, {
    db,
    writeGate: w,
    spkiFingerprints: () =>
      [opts?.cloudTlsSpkiFingerprintSha256?.(), localSpkiFingerprint()].filter(
        (fingerprint): fingerprint is string => !!fingerprint,
      ),
  });
  // A sign-in request decided by its owner, on the Devices page or with a passkey:
  // open portals re-read what waits. Registered ahead of the routes it follows.
  for (const decided of ["/admin/cloud-pairing/decision", "/devices/:flow/approval"]) {
    app.use(decided, async (c, next) => {
      await next();
      if (c.req.method === "POST" && c.res.ok) portalSignals.publish("devices");
    });
  }
  mountCloudPairingRoutes(
    app,
    w,
    () => {
      const fingerprint = opts?.cloudTlsFingerprintSha256 ?? opts?.tlsFingerprintSha256;
      return (typeof fingerprint === "function" ? fingerprint() : fingerprint) ?? "";
    },
    opts?.cloudIdentity,
    () => opts?.publicAddress?.baseUrl(),
    opts?.cloudIdentitySource,
    opts?.cloudPairingPublicOrigin,
    opts?.cloudRelayManagement?.managedGoogleBrowser?.bind(opts.cloudRelayManagement),
    opts?.cloudRelayManagement
      ? () => ({
          activated: opts.cloudRelayManagement!.accountModeActivated?.() ?? false,
          identity: opts.cloudRelayManagement!.accountPairingIdentity?.(),
          broker: opts.cloudRelayManagement!.managedAccountBrowser?.(),
        })
      : undefined,
    (request) => {
      opts?.onCloudPairingRequest?.(request);
      portalSignals.publish("devices");
    },
    opts?.cloudTlsSpkiFingerprintSha256,
    // A device the owner revoked waits for a person when its key signs in again.
    (devicePublicKey) => isRevokedDeviceKey(db, devicePublicKey),
  );

  // Document previews: stored and served generically. A gateway-hosted source
  // that keeps them registers its own admission rule; a collector's source
  // declares them in its descriptor.
  const previewService = previewStore
    ? new DocumentPreviewService({
        db,
        store: previewStore,
        gatePush: (sourceIds, auth) => sourceService.gatePush(sourceIds, auth),
        cursorRowFor: (sourceId, auth) => sourceService.cursorRowFor(sourceId, auth),
        streamFor: (sourceId, auth) => sourceService.streamFor(sourceId, auth),
        assertHosts: (sourceId, auth) => sourceService.sourceAccountAuthority(sourceId, auth)(),
        assertDiskSpace: () => documentService.assertDiskSpace(),
        onDeleted: (sourceId, streamId) => sourceService.offerDeletedPictures(sourceId, streamId),
        declared: createDeclaredPreviewAdmission({
          db,
          descriptors: collectorDescriptors,
          imageUnderstanding,
          attachmentPreviews,
        }),
      })
    : undefined;
  const linkedPreviews: PreviewLookup | undefined = previewService && {
    refsFor: (documentIds) =>
      imageUnderstanding() || keepsAttachmentPreviews()
        ? previewService.refsFor(documentIds)
        : new Map(),
  };

  // Before the document core, whose `/documents/:id` would take `/documents/previews`.
  mountDocumentPreviewRoutes(app, previewService);
  if (opts?.imageSearch) {
    mountImageSearchRoutes(
      app,
      opts.imageSearch,
      imageUnderstanding,
      () => sourceService.olderPictures(),
      previewService,
    );
  }
  if (opts?.imageCaptions) {
    mountImageCaptionRoutes(app, opts.imageCaptions, imageUnderstanding);
  }

  // Documents core (CRUD, count/stats/recent, list/ids/exists).
  mountDocumentCoreRoutes(app, {
    db,
    writeGate: w,
    documentService,
    sourceService,
    indexDb: opts?.indexDb,
    ...(previewService ? { previews: previewService } : {}),
    ...(linkedPreviews ? { linkedPreviews } : {}),
  });

  // The capture policy every paired browser enforces (shared pause, excluded
  // domains, owned domains, privacy rules, pages deleted for good).
  const webCapturePolicy = new WebCapturePolicyService({
    db,
    writeGate: w,
    sourceService,
    documentService,
    ownedDomains: getOwnedWebDomains,
    screenshotsAvailable: () => previewService !== undefined,
    ...(browserAddresses ? { gatewayAddresses: browserAddresses } : {}),
    onChanged: () => statusCache.bump(),
  });
  webCapturePolicyRef.current = webCapturePolicy;
  mountWebCapturePolicyRoutes(app, webCapturePolicy);
  mountGatewayProofRoute(app, (deviceId, nonce) => gatewayProofs(db, deviceId, nonce));

  if (previewService) registerWebPreviewAdmission(previewService, webCapturePolicy);

  // Developer annotations (OMNESIS_DEV_MODE): the operator → engineer
  // data-quality feedback channel. Each handler 404s unless dev mode is on.
  mountDevAnnotationsRoutes(app, { db, writeGate: w });

  // Watch V2's shadow runtime. Mounted only when the subsystem exists, and
  // gated again inside so a runtime toggle does not need a restart.
  if (opts?.watchV2Routes) mountWatchV2Routes(app, opts.watchV2Routes);

  // Search routes (must come BEFORE /documents/:id since /documents/search
  // would otherwise be shadowed).
  mountSearchRoutes(app, {
    db,
    searchPipeline: opts?.searchPipeline,
    agentSearchPort: opts?.searchPipeline?.agentSearchV2Enabled
      ? createGatewaySearchPort(opts.searchPipeline, opts.syncStatus, db)
      : undefined,
    indexerReadiness: opts?.indexerReadiness,
    imageUnderstanding,
    // Read-worker gate — routes the legacy LIKE scan off the main event loop.
    ioGate: opts?.ioGate,
    ...(previewService ? { previews: previewService } : {}),
  });

  // Canonical Direct MCP tools are built independently of the configured
  // agent model and served only through the standard MCP endpoint.
  const directMcpService =
    opts?.directMcpService ??
    (opts?.searchPipeline && opts.analyticsDb
      ? createGatewayDirectMcpService({
          db,
          searchPipeline: opts.searchPipeline,
          analyticsDb: opts.analyticsDb,
          syncStatus: opts.syncStatus,
          summaryReads: opts.readPorts,
          personLookupGate: opts.personLookupGate,
          ...(opts.mentionWorthGateActive
            ? { mentionWorthGateActive: opts.mentionWorthGateActive }
            : {}),
          ...(opts.temporalStoreReads ? { temporalStoreReads: opts.temporalStoreReads } : {}),
        })
      : undefined);
  const directMcpBoundary = directMcpService
    ? new DirectMcpExecutionBoundary(directMcpService)
    : undefined;

  /**
   * Which agent integration a paired device is, read from the device's own
   * declared capability. Subscription delivery needs a named harness.
   * Agent tools also distinguish an unknown device from the operator.
   */
  const harnessOf = (deviceId: string): string | null =>
    getDevice(db, deviceId as DeviceId)?.capabilities?.agentIntegration?.harness ?? null;

  const agentDeps = withCallerResolver(
    opts?.agentRouteDeps ?? {
      agentService: opts?.agentService,
      disabledReason: opts?.agentDisabledReason,
      agentConfig: opts?.agentConfig,
    },
    (deviceId) => {
      const caller = deviceToolCaller(getDevice(db, deviceId as DeviceId));
      return caller.kind === "integration" ? caller.slug : null;
    },
  );
  // An injected `deviceAnswerScope` (a test double) takes precedence.
  agentDeps.deviceAnswerScope ??= (deviceId, tokenId) =>
    resolveDeviceAnswerScope(db, deviceId, tokenId);
  if (opts?.searchPipeline) {
    agentDeps.conversationSearch ??= createConversationSearch({
      pipeline: opts.searchPipeline,
      db,
    });
  }
  mountAgentRoutes(app, agentDeps);
  const eventStreamTiming = eventStreamTimingFromEnv(process.env);
  // Built with the approval adapters below; MCP calls read it per request.
  let chatApprovalService: ChatApprovalService | undefined;
  const gatewayOrigin = () =>
    opts?.cloudRelayManagement?.accountPairingIdentity?.()?.enrollment.gatewayPasskey?.()?.origin;
  const mcpHttpRuntime = mountMcpStreamableRoutes(app, {
    notesRuntime: () => getOmnesisNotesRuntime(),
    directBoundary: directMcpBoundary,
    answerDeps: agentDeps,
    isAgentIntegrationDevice: (deviceId) => {
      const device = getDevice(db, deviceId);
      return (
        device?.kind === "agent" &&
        device.revokedAt === null &&
        device.capabilities.agentIntegration !== undefined
      );
    },
    publicAddress: opts?.publicAddress,
    additionalOAuthIssuerUrls: oauthIssuers,
    recordMcpToolInvocation: (input) => accessService.recordMcpToolInvocation(input),
    hostCalls: new HostCallAuthorizer(db, new HostIdentityVerifier()),
    recordDirectAuditEvent: async (input) => {
      await w.appendDirectAuditEvent(input);
    },
    chatApprovals: () =>
      chatApprovalService
        ? {
            service: chatApprovalService,
            linkUrl: (linkId) => {
              const origin = gatewayOrigin() ?? opts?.publicAddress?.baseUrl();
              return origin ? approvalLinkUrl(origin, linkId) : undefined;
            },
            omnesisUrl: (view) => {
              const base = opts?.publicAddress?.baseUrl() ?? gatewayOrigin();
              return base && view.kind === "answer"
                ? new URL(`/portal/audit/approvals/${encodeURIComponent(view.approvalId)}`, base)
                    .href
                : undefined;
            },
          }
        : undefined,
    ...(opts?.connectionWatches ? { connectionWatches: opts.connectionWatches } : {}),
    ...(opts?.connectionWatches && opts.mcpEventsTransport
      ? {
          mcpEvents: {
            db,
            writer: w,
            transport: opts.mcpEventsTransport,
            isEnabled: () => labFeatureEnabled(db, "watches"),
            admitVerification: createVerificationAdmission(),
            ...(eventStreamTiming ? { streamTiming: eventStreamTiming } : {}),
          },
        }
      : {}),
  });
  if (opts?.connectionWatches) {
    mountMcpWatchActivityRoutes(app, {
      db,
      isEnabled: () => labFeatureEnabled(db, "watches"),
      connectionWatches: opts.connectionWatches,
    });
    const watchesForCompiles = opts.connectionWatches;
    mountWatchCompileLiveRoutes(app, {
      isEnabled: () => labFeatureEnabled(db, "watches"),
      transcripts: () => watchesForCompiles()?.liveCompiles ?? null,
      stillAuthorized: streamStillAuthorized,
    });
    const connectionWatches = opts.connectionWatches;
    mountWatchInstructionsRoutes(app, {
      writer: w,
      connectionWatches,
      isEnabled: () => labFeatureEnabled(db, "watches"),
      onDecided: (watchId) => {
        portalSignals.publish("watches");
        void connectionWatches()
          ?.ownerChanged(watchId, "instructions")
          .catch((error: unknown) => {
            log.warn(
              `Could not publish watch lifecycle: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
      },
    });
    if (opts.mcpEventsTransport) {
      mountConnectionHookRoutes(app, {
        db,
        writer: w,
        transport: opts.mcpEventsTransport,
        isEnabled: () => labFeatureEnabled(db, "watches"),
      });
      mountWatchHookRoutes(app, {
        onChanged: () => portalSignals.publish("watches"),
        db,
        writer: w,
        transport: opts.mcpEventsTransport,
        connectionWatches: opts.connectionWatches,
        isEnabled: () => labFeatureEnabled(db, "watches"),
      });
    }
  }
  opts?.onMcpHttpRuntime?.(mcpHttpRuntime);
  mountPrivacyRoutes(app, agentDeps, () => portalSignals.publish("answers"));
  mountPrivacyAnswerLiveRoutes(app, {
    transcripts: () => agentDeps.liveAnswerTranscripts ?? null,
    stillAuthorized: streamStillAuthorized,
  });
  // OMNESIS.md. Defaulted from `configDir` the same way the privacy policy
  // store is below, so a server built with a config directory serves it
  // without the composition root having to pass the store twice.
  const instructionsStore =
    opts?.operatorInstructions ??
    (opts?.configDir ? new OperatorInstructionsStore(opts.configDir) : undefined);
  mountInstructionsRoutes(app, instructionsStore ? { store: instructionsStore } : {});
  const subscriptionService =
    opts?.subscriptionService ??
    (opts?.configDir
      ? new SubscriptionService({
          db,
          writeGate: w,
          policyStore:
            opts.privacyPolicyStore ?? new PrivacyPolicyStore(opts.configDir, { db, writeGate: w }),
          reviewWatchExistence: createWatchExistenceReviewer(
            agentDeps.privacyReviewer ?? new PrivacyReviewer({ resolveBackend: () => null }),
          ),
          onApprovalsChanged: () => {
            portalSignals.publish("watches");
            void opts
              .connectionWatches?.()
              ?.publishLifecycleChanges()
              .catch((error: unknown) => {
                log.warn(
                  `Could not publish watch lifecycle: ${error instanceof Error ? error.message : String(error)}`,
                );
              });
          },
          // A destination an agent supplied with the watch is the owner's to
          // confirm, so such a watch is never approved by the policy alone.
          watchDestinationAwaitsOwner: (watchId) =>
            opts.connectionWatches?.()?.destinationAwaitsOwner(watchId) ?? false,
          watchFiringEstimate: (watchId) =>
            opts.connectionWatches?.()?.ownerFiringEstimate(watchId) ?? null,
          watchDestination: (watchId) => watchHookApprovalDestination(db, watchId, Date.now()),
          watchInstructions: (watchId) =>
            opts.connectionWatches?.()?.instructionsForReview(watchId) ?? null,
          isAskConnection: (grantId) => isAskConnection(db, grantId, Date.now()),
          confirmWatchDestination: async ({ watchId, askGrantId, actorTokenId }) =>
            (await w.confirmWatchHook({ watchId, askGrantId, actorTokenId, now: Date.now() })) !==
            null,
        })
      : undefined);
  if (subscriptionService) opts?.onSubscriptionService?.(subscriptionService);
  // Every approval the owner decides, adapted to its own decision path: the
  // approval hook and the agent's client decide through the same adapters.
  const approvalAdapters = agentDeps.privacyAdminService
    ? [
        ...createApprovalHookAdapters({
          privacyAdminService: agentDeps.privacyAdminService,
          subscriptionService,
          isWatchesEnabled: () => labFeatureEnabled(db, "watches"),
        }),
        createWatchInstructionsApprovalHookAdapter({
          db,
          writeGate: w,
          isWatchesEnabled: () => labFeatureEnabled(db, "watches"),
        }),
        createWatchTaskApprovalHookAdapter({
          db,
          writeGate: w,
          isWatchesEnabled: () => labFeatureEnabled(db, "watches"),
        }),
      ]
    : undefined;
  /** After a decision outside the owner's apps: tell the portal and every agent that keeps a watch. */
  const approvalsDecidedElsewhere = () => {
    portalSignals.publish("answers");
    portalSignals.publish("watches");
    // A decision on a watch or on its instructions reaches the agent that
    // keeps it; the decision does not say which watch, so every one is checked.
    void opts
      ?.connectionWatches?.()
      ?.publishLifecycleChanges()
      .catch((error: unknown) => {
        log.warn(
          `Could not publish watch lifecycle: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  };
  const approvalHook =
    opts?.configDir && approvalAdapters
      ? new ApprovalHookService({ configDir: opts.configDir, adapters: approvalAdapters })
      : undefined;
  if (approvalAdapters) {
    chatApprovalService = new ChatApprovalService({
      adapters: approvalAdapters,
      watchApprovalNeedsPasskey: () =>
        opts?.cloudRelayManagement?.accountPairingIdentity?.()?.enrollment.stepUpRequired?.() ??
        false,
      sourceMeta: () => sourceService.getMeta(),
      onDecided: approvalsDecidedElsewhere,
    });
    mountApprovalLinkRoutes(app, {
      service: chatApprovalService,
      enrollment: () => opts?.cloudRelayManagement?.accountPairingIdentity?.()?.enrollment,
    });
  }
  let approvalHookClosed = false;
  const approvalHookReady = approvalHook
    ?.load()
    .catch(() => {
      // Fail closed without preventing the owner from replacing corrupt settings.
      log.warn("Approval hook configuration unavailable; app approvals remain available");
    })
    .then(() => {
      if (!approvalHookClosed) approvalHook.start();
    });
  mountApprovalHookRoutes(app, {
    service: approvalHook,
    ready: approvalHookReady,
    onDecided: approvalsDecidedElsewhere,
  });
  mountSubscriptionRoutes(app, {
    isEnabled: () => labFeatureEnabled(db, "watches"),
    service: subscriptionService,
    getAnswerService: () => agentDeps.answerService,
    deviceAnswerScope: agentDeps.deviceAnswerScope,
    // The same authoring path the operator's own compile route takes, so a
    // watch means one thing regardless of who asked for it.
    ...(opts?.watchV2Routes
      ? {
          authorWatch: (input) => opts.watchV2Routes!.author(input),
          // The same object the operator's compile route reads, so both entry
          // points stop accepting at the same moment.
          compiles: opts.watchV2Routes.compiles,
          harnessOf,
          retireAuthoredWatch: (subscriptionId, revision) =>
            opts.watchV2Routes!.retireAuthoredWatch(subscriptionId, revision),
        }
      : {}),
  });
  mountNotificationRoutes(app, {
    claim: (deviceId, support = {}) =>
      w.claimNotification({
        deviceId,
        now: Date.now(),
        supportsPairingNotifications: support.pairingNotifications === true,
        ...(support.watchApprovalNotifications === true
          ? { supportsWatchApprovalNotifications: true }
          : {}),
        ...(support.tailscaleJoinNotifications === true
          ? { supportsTailscaleJoinNotifications: true }
          : {}),
      }),
    confirm: (deviceId, deliveryId) =>
      w.confirmNotification({ deviceId, deliveryId, now: Date.now() }),
  });

  // /documents/:id/refs + /links/stats — registered after search but
  // before people in the original.
  mountDocumentRefsRoute(app, {
    db,
    documentService,
    ...(previewService ? { previews: previewService } : {}),
    ...(linkedPreviews ? { linkedPreviews } : {}),
  });

  // /documents/:id/graph — multi-edge-type subgraph for the portal's
  // graph-debug page. Registered before the /documents/:id catch-all so
  // the greedy matcher doesn't intercept it.
  mountDocumentGraphRoute(app, { db, analyticsDb: opts?.analyticsDb });
  mountDocumentTrailRoute(app, { db });
  // POST /graph/walk — the unified graph-traversal primitive.
  mountGraphWalkRoute(app, { db, analyticsDb: opts?.analyticsDb });

  // People + interleaved /documents/:id/people + /documents/people-bulk +
  // people/merge-rules + people/merge-candidates.
  mountPeopleRoutes(app, { personService });

  // /documents/:id catch-all — registered AFTER people routes in the
  // original (line 3007), so the greedy :id matcher doesn't intercept
  // /documents/:id/refs etc.
  mountDocumentByIdRoute(app, { db, ...(previewService ? { previews: previewService } : {}) });

  // /sync-state/:sourceId GET + POST.
  mountSyncStateRoutes(app, { db, documentService, sourceService });

  // omnesis-notes — the "tell the brain" quick-capture source. Booted here
  // because it writes day documents through DocumentService.ingest (which
  // emits document.upserted for the briefs
  // waker and wakes the indexer) — the direct WriteGate path would skip
  // both. NOT agent-gated: capture works with no chat agent configured.
  let omnesisNotesRuntime: OmnesisNotesRuntime | undefined;
  let shares: ShareService | undefined;
  const getOmnesisNotesRuntime = (): OmnesisNotesRuntime => {
    if (omnesisNotesRuntime) return omnesisNotesRuntime;
    omnesisNotesRuntime = bootOmnesisNotes({
      onRemove: (id) => shares?.deleted(id),
      writeGate: w,
      readDb: db,
      isTranscriptionVocabularyEnabled: () =>
        opts?.transcriptionVocabularyService?.enabled() ?? false,
      isNoteAgentEnabled: opts?.isNoteAgentEnabled,
      ingest: (docs) => documentService.ingest(docs),
      deleteByIds: (providerId, sourceId, externalIds) =>
        documentService.deleteByIds(providerId, sourceId, externalIds),
    });
    return omnesisNotesRuntime;
  };
  if (opts?.onOmnesisNotesRuntime) {
    const runtime = getOmnesisNotesRuntime();
    opts.onOmnesisNotesRuntime(runtime);
  }
  const browserFind = new BrowserFindService({
    searchPipeline: opts?.searchPipeline,
    devices: deviceService,
    writeGate: w,
    scope: "read",
    label: "Search your Omnesis data",
    feature: "browser-find",
    sourceLabels: () =>
      Object.fromEntries(
        Object.entries(sourceService.getMeta()).flatMap(([id, metadata]) =>
          metadata.label ? [[id, metadata.label]] : [],
        ),
      ),
    sourceIcons: () =>
      Object.fromEntries(
        Object.entries(sourceService.getMeta()).flatMap(([id, metadata]) =>
          metadata.icon ? [[id, metadata.icon]] : [],
        ),
      ),
  });
  mountBrowserFindRoutes(
    app,
    browserFind,
    new BrowserFindStreamService({
      authority: browserFind,
      ...(linkedPreviews ? { previews: linkedPreviews } : {}),
      runner: new FindSearchService({
        searchPipeline: opts?.searchPipeline,
        getDecision: opts?.getDecision ?? (() => null),
        recordDecisionSpend: opts?.recordFindDecisionSpend,
        recordDecision: (record) => w.recordCognitionDecision(record),
        getAgentService: () => opts?.agentRouteDeps?.agentService ?? opts?.agentService ?? null,
      }),
    }),
  );
  mountBrowserNotesEditRoutes(
    app,
    new BrowserNotesEditService({
      devices: deviceService,
      writeGate: w,
      runtime: getOmnesisNotesRuntime,
      scope: "notes:update",
      label: "Browser notes editing",
      feature: "browser-notes-edit",
    }),
  );
  mountBrowserNotesRoutes(
    app,
    new BrowserNotesService({
      devices: deviceService,
      writeGate: w,
      runtime: getOmnesisNotesRuntime,
    }),
  );
  if (opts?.configDir) {
    shares = new ShareService({
      db,
      writer: w,
      cacheDir: join(opts.configDir, "share-cache"),
      noteAgentEnabled: opts.isNoteAgentEnabled,
      previews: previewService,
      imageUnderstanding,
      project: (day) => getOmnesisNotesRuntime().project(day),
      ingest: (docs) => documentService.ingest(docs),
      remove: (ids) =>
        documentService.deleteByIds(OMNESIS_NOTES_PROVIDER_ID, OMNESIS_NOTES_SOURCE_ID, ids),
      ocr: opts.ocrService
        ? (data, mime, options) => opts.ocrService!.recognize(data, mime, options)
        : undefined,
      transcribe: async (data, mime, signal) => {
        if (!opts.transcribeService || !opts.getDictationStatus?.().enabled) return null;
        await opts.transcribeService.settledReadiness();
        signal.throwIfAborted();
        return opts.transcribeService.transcribe(data, mime);
      },
    });
    opts.onShareService?.(shares);
    mountShareRoutes(app, shares, opts.assertStorageCanGrow);
  }
  mountNotesRoutes(app, {
    provenance: new NotesProvenanceService(db),
    runtime: getOmnesisNotesRuntime,
    pendingTranscriptions: (noteIds) => pendingVoiceNoteIds(db, noteIds),
    noteAgentRuns: (noteIds) => getNoteRuns(db, noteIds),
  });

  // Voice notes: Tell Omnesis captures that arrive with their
  // audio, saved at once and transcribed afterwards. The queue runs whenever a
  // transcriber is wired, so notes accepted before a restart, or before the
  // feature was switched off, are still transcribed.
  if (opts?.transcribeService && opts.getDictationStatus) {
    const transcribeService = opts.transcribeService;
    const voiceNotes = new VoiceNoteService({
      notes: getOmnesisNotesRuntime,
      writeGate: w,
      readDb: db,
      transcribe: (audio, mimeType, transcribeOpts) =>
        transcribeService.transcribe(audio, mimeType, transcribeOpts),
      readiness: () => transcribeService.settledReadiness(),
    });
    voiceNotes.start();
    opts.onVoiceNoteService?.(voiceNotes);
    // Recorded conversations (Omnesis Lab): a phone uploads a long recording
    // in chunks and the gateway transcribes them as they arrive. The queue
    // runs whatever the Lab choice, so sessions accepted before Recordings was
    // switched off still converge; the routes 404 without it.
    const recordingsEnabled = () => labFeatureEnabled(db, "recordings");
    const recordings = new RecordingTranscriptionService({
      writeGate: w,
      readDb: db,
      transcribe: (audio, mimeType, transcribeOpts) =>
        transcribeService.transcribeOutcome(audio, mimeType, transcribeOpts),
      readiness: () => transcribeService.settledReadiness(),
      ingest: (docs) => documentService.ingest(docs),
      deleteDocument: (externalId) =>
        documentService.deleteByIds(OMNESIS_RECORDINGS_PROVIDER_ID, OMNESIS_RECORDINGS_SOURCE_ID, [
          externalId,
        ]),
      buildDocument: buildRecordingDocument,
      ...(opts.voiceSeparator ? { voices: opts.voiceSeparator } : {}),
      ...(opts.voiceSeparatorReady ? { voicesReady: opts.voiceSeparatorReady } : {}),
      ...(opts.voiceSeparatorRevision ? { voicesRevision: opts.voiceSeparatorRevision } : {}),
      // Read on every pass, so a changed retention applies without a restart.
      keepAudioDays: () => opts.configStore?.get().inference?.recordings?.keepAudioDays ?? 0,
      ...(opts.configStore
        ? {
            reviewRequired: () =>
              opts.configStore!.get().inference?.recordings?.restoreReviewRequired === true,
          }
        : {}),
      // Read on every pass too: turning it off deletes the enrolled voice.
      selfVoice: () => opts.configStore?.get().inference?.recordings?.selfVoice ?? "off",
      // And so is this one: turning it off deletes every voice of others.
      knownVoices: () => opts.configStore?.get().inference?.recordings?.knownVoices ?? "off",
      conversationGapMs: () =>
        (opts.configStore?.get().inference?.recordings?.conversationGapSeconds ??
          DEFAULT_CONVERSATION_GAP_SECONDS) * 1000,
      // Suggestions read the owner's calendars through the same time index
      // the portal's Calendar and the agent read.
      calendarEvents: calendarEventsFrom(
        db,
        () =>
          new TemporalQueryService(db, opts.analyticsDb, {
            ...(opts.temporalStoreReads ? { storeReads: opts.temporalStoreReads } : {}),
          }),
      ),
    });
    recordings.start();
    // Switching recognition off also refuses enrolments under way, even if it
    // is switched on again before they finish; a pass alone could miss that.
    // Told as the change takes effect, not when an `onChange` listener would
    // be reached, which can be after it was switched on again.
    opts.configStore?.onCommit((before, after) => {
      const setting = after.inference?.recordings?.selfVoice ?? "off";
      if (before.inference?.recordings?.selfVoice !== after.inference?.recordings?.selfVoice) {
        recordings.selfVoiceSettingChanged(setting).catch((err: unknown) => {
          log.warn(
            `Deleting the owner's voice failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
      const known = after.inference?.recordings?.knownVoices ?? "off";
      if (before.inference?.recordings?.knownVoices !== after.inference?.recordings?.knownVoices) {
        recordings.knownVoicesSettingChanged(known).catch((err: unknown) => {
          log.warn(
            `Deleting the known voices failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    });

    const getDictationStatus = opts.getDictationStatus;
    mountVoiceNoteRoutes(app, {
      service: voiceNotes,
      // A recording that arrives while the Whisper runtime probe is still
      // running waits for its answer rather than being refused on a "not yet".
      getStatus: async () => {
        await transcribeService.settledReadiness();
        return getDictationStatus();
      },
      // A moment marked in a recorded conversation is recorded only while
      // Recordings is on, as its routes are.
      markRecording: (recordingId: string, noteId: string, markedAt: string) =>
        recordings.mark(recordingId, noteId, markedAt),
      recordingsEnabled,
    });

    // The source is listed only while Recordings is on in Omnesis Lab, which
    // can be switched on without a restart; its display identity is seeded in
    // experimental mode, so the row never shows without its label and icon.
    if (experimentalEnabled()) {
      seedOmnesisRecordingsSourceMeta(w).catch((err: unknown) => {
        log.warn(
          `Recordings source-meta seed failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
    opts.onRecordingService?.(recordings);
    mountRecordingRoutes(app, {
      service: recordings,
      enabled: recordingsEnabled,
      getStatus: async () => {
        await transcribeService.settledReadiness();
        return getDictationStatus();
      },
    });
  }

  // agent-conversations: the pushed-transcript ingest surface for the managed
  // OpenClaw / Hermes plugins. Generally available — a paired harness ingests
  // its transcripts on any gateway, whether or not the Watch runtime is on.
  const agentConversationsRuntime: AgentConversationsRuntime = bootAgentConversations({
    whenGrowthAllowed: opts?.whenGrowthAllowed,
    writeGate: w,
    readDb: db,
    ingest: (docs) => documentService.ingest(docs),
    deleteByIds: (providerId, sourceId, externalIds) =>
      documentService.deleteByIds(providerId, sourceId, externalIds),
  });
  opts?.onAgentConversationsRuntime?.(agentConversationsRuntime);
  mountAgentMessagesRoutes(app, { runtime: agentConversationsRuntime });

  // /loops* (experimental; reads survive a parked background model).
  mountLoopRoutes(app, {
    db,
    getStatus: opts?.getBriefsStatus,
    clock: opts?.briefsClock,
  });

  // /tasks* — the user's tasks. Available on every install.
  mountTaskRoutes(app, {
    db,
    writeGate: w,
    clock: opts?.briefsClock,
    effects: opts?.taskEffects,
    notes: getOmnesisNotesRuntime,
    conversations: () => agentDeps.agentService ?? null,
  });

  // /temporal/* — the time index the portal's Calendar reads. Not gated on
  // experimental mode: projections and date mentions exist on every install.
  mountTemporalRoutes(app, {
    db,
    analyticsDb: opts?.analyticsDb,
    hideUnworthyMentions: opts?.mentionWorthGateActive,
    storeReads: opts?.temporalStoreReads,
    clock: opts?.briefsClock,
  });

  // /admin/brain/* — the operator inspection surface the `omnesis
  // briefs` CLI drives (same live feature gate: 404 unless active).
  const brainAdmin = mountBrainAdminRoutes(app, {
    db,
    writeGate: w,
    getStatus: opts?.getBriefsStatus,
    inspection: {
      getAgent: () => agentDeps.agentService,
      erasureGeneration: prepareDecisionPayloadErasureReader(db),
      options: () => ({
        settings: resolveBrainSettings((opts?.configStore?.get() ?? opts?.config)?.brain),
        tasksEnabled: labFeatureEnabled(db, "tasks"),
      }),
      isOperator: (auth, cookie) => {
        const sessionId = getSessionCookie(cookie, cookieName);
        const session = sessionId ? lookupSession(db, sessionId).info : null;
        return Boolean(
          session?.scopes.includes(SCOPE_ADMIN) &&
          session.tokenId === auth.tokenId &&
          session.credentialDeviceId === auth.credentialDeviceId &&
          isTokenActive(db, session.tokenId, session.credentialDeviceId) &&
          deviceToolCaller(getDevice(db, session.credentialDeviceId)).kind === "operator",
        );
      },
    },
    transcriptsDir: opts?.configDir ? cognitionTranscriptsDir(opts.configDir) : undefined,
    clock: opts?.briefsClock,
    activity: opts?.cognitionActivity,
    interest: opts?.interest,
    sweeps: opts?.sweeps,
    getSweepsEnabled: opts?.getSweepsEnabled,
    getBootstrapSettings: opts?.getBootstrapSettings,
    getBudgetSettings: opts?.getBudgetSettings,
    startBootstrap: opts?.startBootstrap,
    io: opts?.io,
    isWatchesEnabled: () => labFeatureEnabled(db, "watches"),
  });

  // /admin/cognition/spend — per-mechanism spend telemetry. Deliberately
  // NOT behind the Briefs feature gate: spend is passive accounting that
  // exists even when the briefs surfaces are off.
  mountCognitionRoutes(app, { query: new CognitionQueryService(db) });

  // /index/stats GET + /admin/index/reindex-missing POST.
  mountIndexerRoutes(app, {
    db,
    indexDb: opts?.indexDb,
    configStore: opts?.configStore,
    config: opts?.config,
    indexerModel: opts?.indexerModel,
    indexerControl: opts?.indexerControl,
    indexerReadiness: opts?.indexerReadiness,
    getSemanticSearch: opts?.getSemanticSearch,
  });

  // /sql, /analytics/*, /sqlite/*, /analytics/activity/:table.
  const analyticsRoutes = mountAnalyticsRoutes(app, {
    db,
    analyticsService,
    sourceService,
    // `/sql` runs on worker threads of its own, under its time limit.
    ...(opts?.sqlQueryRunner ? { sqlQueryRunner: opts.sqlQueryRunner } : {}),
    webCapturePolicy: () => webCapturePolicy.ingestPolicy(),
  });

  // Push status / test, used by `omnesis push status|test`. Shares the
  // live client the watch runtime pushes through, so a hot-reloaded
  // `gateway.apns` is reflected at once.
  if (opts?.pushTransport) {
    mountPushRoutes(
      app,
      new PushAdminService({
        db,
        pushTransport: opts.pushTransport,
        getSettings: () => opts.configStore?.get().gateway,
        getRelaySettings: opts.pushPlan?.getRelaySettings,
        planForDevice: planForPhone,
        writeGate: w,
        onDeviceChanged: () => statusCache.bump(),
        configDir: opts?.configDir,
      }),
    );
  }

  let closePromise: Promise<void> | undefined;
  return Object.assign(app, {
    close: () =>
      (closePromise ??= (async () => {
        const results = await Promise.allSettled([
          Promise.resolve().then(async () => {
            approvalHookClosed = true;
            await approvalHook?.stop();
          }),
          Promise.resolve().then(() => sourceUrlRecanonicalization.close()),
          Promise.resolve().then(() => brainAdmin.close()),
          Promise.resolve().then(() => analyticsRoutes.close()),
          Promise.resolve().then(() => artifactDownloads?.close()),
          ...(opts?.onDoctorCleanupOwner
            ? []
            : [Promise.resolve().then(() => doctorService.close())]),
        ]);
        const failures = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length) {
          const marked = failures.find((error) => ownedProcessCleanupReceipt(error) !== undefined);
          const error = new AggregateError(failures, "Gateway route cleanup failed", {
            cause: marked ?? failures[0],
          });
          const receipt = ownedProcessCleanupReceipt(marked);
          if (receipt) Object.assign(error, { cleanupFailure: receipt.failure });
          throw error;
        }
      })()),
  });
}
