// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Load $OMNESIS_CONFIG_DIR/.env into process.env before any env reads.
import { X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostname as osHostname, totalmem } from "node:os";
import {
  startGatewayCloudTunnel,
  createGatewayAcmeController,
  GatewayPublicSni,
  publicGatewayOrigin,
  GatewayCloudRelayManagement,
} from "@omnesis/cloud-relay";
import {
  CONFIG_DEFAULTS,
  DEFAULT_PUSH_WAKE_RETRY_SETTINGS,
  resolveSourceSettings,
  scaffoldDotEnv,
} from "@omnesis/config";
import { getRequestListener, upgradeWebSocket } from "@hono/node-server";
import {
  GATEWAY_SHUTDOWN_BUDGET_MS,
  SCOPE_ADMIN,
  assertNever,
  makeEvent,
  createLogger,
  exitStoppedProcess,
  experimentalEnabled,
  GATEWAY_PREVIEW_STORE_FILE,
  isImageRole,
  loadManifest,
  primeSecretFileKeyCache,
  readInstallRootKey,
  resolveWorkerEntry,
  runningSourceCommit,
  runsInManagedRuntime,
} from "@omnesis/core";
import { type OmnesisConfig } from "@omnesis/config";
import { Ontology } from "@omnesis/watch";
import { setActivityMarker } from "@omnesis/agent";
import { SourceFrontierService } from "./source-frontiers/service.js";
import { SourceStoppedNotifier } from "./push/producers/source-stopped.js";
import { listSyncStatesForSource, getSourceMeta } from "./data/repositories/SyncStateRepository.js";
import { listMobilePermissionHealthForSource } from "./data/repositories/MobilePermissionHealthRepository.js";
import { isAuthFailureMessage, SyncStatusRegistry } from "./sync-status.js";
import { DesktopLan } from "./desktop-lan.js";
import { resolveGatewayLocale } from "./i18n/index.js";
import { captureAbsenceImportPolicy } from "./absence/import-window.js";
import { captureGatewayStorageProtection } from "./storage-protection.js";
import { DocumentPreviewStore } from "./previews/store.js";
import { cascadeDeletedDocuments } from "./document-deletion-cascade.js";
import { scheduleOrphanPreviewSweep } from "./previews/orphan-sweep.js";
import { cloudPairingIdentitySource } from "./http/services/CloudPairingConfiguration.js";
import { dotEnvKeysAtBoot } from "./load-env.js";
import {
  resolveAnthropicApiKey,
  resolveAnthropicCredential,
  resolveTypeSafeApiKey,
} from "./model-credentials.js";
import { DecisionService } from "./inference/decision/decision-service.js";
import { DecisionClients } from "./inference/decision/decision-clients.js";
import { ModelsDevDecisionCatalog } from "./models/models-dev-decisions.js";
import { getDocumentTitlesAndSources, openReadOnlyDatabase } from "./db.js";
import { createServer } from "./server.js";
import { GATEWAY_INTERNAL_SOURCE_IDS, listInternalSources } from "./internal-sources.js";
import { labFeatureEnabled } from "./lab/store.js";
import { sourceFilterIndexingActive } from "./access/filter-indexing.js";
import { GATEWAY_VERSION } from "./version.js";
import { ReleaseCheckService } from "./release-check/service.js";
import { createReleaseCheckTask } from "./release-check/task.js";
import { seedWebSourceMeta } from "./sources/web/source-meta.js";
import { dictationFeatureStatus } from "./dictation/index.js";
import {
  bindVoiceSeparatorPolicy,
  createVoiceSeparatorSource,
} from "./recordings/voices/loader.js";
import { documentsAwaitingTranscription } from "./voice-notes/index.js";
import {
  bootBriefs,
  briefsFeatureStatus,
  cognitionSpendDay,
  resolveBrainSettings,
  SweepService,
} from "./brain/index.js";
import {
  ENTAILMENT_GATE_SPEND_MECHANISM,
  NOTE_AGENT_SPEND_MECHANISM,
} from "./agent/spend-recorder.js";
import { bootDateEnrichment } from "./enrichment/dates/task.js";
import { renderDailyBriefContext } from "./brain/observations/brief-thread-context.js";
import { readDailyBriefDetail } from "./brain/observations/brief-detail.js";
import { createBriefItemReactor } from "./brain/observations/brief-reactions.js";
import { InterestEngine } from "./brain/interest/engine.js";
import { buildTaskTools } from "./brain/tasks/tools.js";
import { renderTaskConversationContext } from "./brain/tasks/conversation-context.js";
import { TaskService, type TaskEffects } from "./brain/tasks/service.js";
import { createOpenLoopMirror } from "./brain/runtime/mirror.js";
import { NoteAgent } from "./brain/note-agent/runner.js";
import { redactTaintedMorningBriefs } from "./brain/observations/redaction.js";
import { toCognitionRunUsage } from "./brain/run-driver.js";
import { notesDayDocumentId } from "./sources/omnesis-notes/storage.js";
import { hasPendingNotes } from "./brain/note-agent/storage.js";
import { recordDecisionSpend } from "./brain/decision-call.js";
import { bootMentionWorthGate } from "./enrichment/dates/worth-gate-task.js";
import { countPendingMentionJudgements } from "./enrichment/dates/mention-judgements.js";
import {
  MENTION_WORTH_GATE_SPEND_MECHANISM,
  resolveDateEnrichmentSettings,
} from "./enrichment/dates/config.js";
import { countPendingDateExtraction } from "./enrichment/dates/storage.js";
import { resolveBriefsVirtualClock } from "./brain/virtual-clock.js";
import {
  backgroundAgentBackendResolver,
  loadBrainCompletionProvider,
} from "./brain/backend-resolver.js";
import { CognitionRunActivity } from "./brain/run-activity.js";
import { FsCognitionTranscriptStore, cognitionTranscriptsDir } from "./brain/transcripts.js";
import { drainTranscriptEvictions } from "./brain/transcript-eviction.js";
import { createActivityRetentionTask } from "./activity-retention/task.js";
import { createAbsenceSweepTask } from "./absence/task.js";
import { createOwnershipRepairTask } from "./analytics/ownership-repair-task.js";
import { createTemporalProjectionRelinker } from "./analytics/projection-relink.js";
import { workerCoordinatedIndexWriteGate } from "./indexer/index-write-gate.js";
import { resolveRelaySettings } from "./push/relay-settings.js";
import { generateSelfSigned, tlsExtraHostNames } from "./tls.js";
import { readHostNetwork } from "./host-network.js";
import { currentTlsMaterialPaths, partitionAddressedHosts } from "./tls-lifecycle/addressing.js";
import { isLoopbackIp, reverseProxyTrusted } from "./http/client-ip.js";
import { LocalMcpListener, localMcpPort } from "./local-mcp-listener.js";
import { createHostMinter } from "./tls-lifecycle/minters.js";
import { TlsLifecycleService } from "./tls-lifecycle/service.js";
import { ownedProcessCleanupReceipt } from "./owned-process-cleanup.js";
import { closeOptionalServices, OptionalServiceCleanup } from "./optional-service-cleanup.js";
import { createAcmeRenewalTask } from "./tls-lifecycle/acme-task.js";
import { createTlsLifecycleTask } from "./tls-lifecycle/task.js";
import {
  DEFAULT_MDNS_HOSTNAME,
  MdnsAdvertiser,
  mdnsAdvertisingEnabled,
} from "./mdns-advertiser.js";
import { DeviceWsServer } from "./ws.js";
import { mountDeviceWsRoute } from "./device-ws-route.js";
import { RealtimeService } from "./realtime/service.js";
import { mountRealtimeRoutes } from "./realtime/route.js";
import { createUpgradeDispatcher } from "./http/websocket-upgrades.js";
import { lookupToken, listDeviceIdsWithActiveScope } from "./data/repositories/TokenRepository.js";
import { PairingNotifier } from "./push/pairing-notifier.js";
import { TailscaleJoinNotifier } from "./tailscale-embed/notifier.js";
import { PortalSignals } from "./portal-signals/hub.js";
import { helperInstalled } from "./tailscale-embed/helper-binary.js";
import { TailscaleEmbedService } from "./tailscale-embed/service.js";
import { CertificateIncidentNotifier } from "./push/certificate-incident-notifier.js";
import { WsEventHandler } from "./http/services/WsEventHandler.js";
import { FleetUpdateService } from "./http/services/FleetUpdateService.js";
import { HostFleetUpdateService } from "./http/services/HostFleetUpdateService.js";
import { ServiceManagerPortalFleetUpdateLauncher } from "./portal-fleet-update-launcher.js";
import { portalFleetUpdateE2EFixture } from "./portal-fleet-update-e2e.js";
import { DeviceDoctorService } from "./http/services/DeviceDoctorService.js";
import { CollectorDescriptorCache } from "./http/services/CollectorDescriptorCache.js";
import { applySelfConfigLive } from "./domain/self-config-live.js";
import { updateCollectorDeclarationPresence } from "./domain/LinkDeclarationService.js";
import { BackupService, DEFAULT_PRE_UPDATE_BACKUP_COUNT } from "./http/services/BackupService.js";
import { ExportService } from "./http/services/ExportService.js";
import { FsConversationStore } from "./agent/conversation-store.js";
import { AgentLifecycle, resolveRoleBackend } from "./agent/agent-lifecycle.js";
import { deviceToolCaller } from "./agent/device-caller.js";
import { TemporalQueryService } from "./enrichment/temporal/temporal-query-service.js";
import { sendAgentAnswerPush } from "./agent/answer-push.js";
import { ConfigChangeOrchestrator } from "./http/services/ConfigChangeOrchestrator.js";
import { InferenceRegistry, VISION_PROBE_TIMEOUT_MS } from "./inference/registry.js";
import { ModelsDevCatalog } from "./models/models-dev-catalog.js";
import { EntailmentVerifierService } from "./inference/entailment-service.js";
import { withSpendRecording } from "./inference/spend-recording-completer.js";
import { loadCompletionFromResolved } from "./inference/completion-loader.js";
import {
  TranscribeService,
  verifyTranscriberAssignment,
  whisperDepsAvailable,
  withTranscriberReadiness,
} from "./transcribe/index.js";
import { TranscriptionVocabularyService } from "./transcribe/vocabulary/service.js";
import { resolveVocabularySettings } from "./transcribe/vocabulary/config.js";
import {
  createTranscriptionVocabularyTask,
  scheduleTranscriptionVocabulary,
} from "./scheduler/tasks/transcription-vocabulary.js";
import { appleRuntimes } from "./apple/native-runtimes.js";
import { availableNativeOcr, OcrService } from "./ocr/index.js";
import { IMAGE_CAPTIONS_SPEND_MECHANISM, CAPTION_TIMEOUT_MS } from "./image-captions/prompt.js";
import { createCaptionStateClient } from "./image-captions/client.js";
import { ImageCaptionService } from "./image-captions/service.js";
import { allowsRemoteModels, vetCloudCaptioner } from "./image-captions/vet-cloud.js";
import { ImageSearchService } from "./image-search/service.js";
import { createImageIndexClient } from "./image-search/image-index-client.js";
import { createSamePictureClient } from "./same-picture/client.js";
import { SamePictureService } from "./same-picture/service.js";
import { ConfigBootError, ConfigStore, defaultConfigPath } from "./config-store.js";
import { ManagedInstallationService } from "./http/services/ManagedInstallationService.js";
import { OperatorInstructionsStore } from "./instructions/store.js";
import { ContentProtection } from "./content-protection.js";
import { reconcileConfig } from "./config-reconcile.js";
import {
  openIndexDb,
  purgeUsearchSidecars,
  getUsearchEncoding,
  getUsearchSavedSeq,
  getUsearchSavedChangeSeq,
  getUsearchBackfillCursor,
  getIndexEmbedModel,
} from "./indexer/db.js";
import { describeMemoryBudget, graphAdmissionReserve, spareMemory } from "./memory-budget.js";
import { encryptSidecar, tryUnlink as tryUnlinkSidecar } from "./indexer/usearch-sidecar-crypto.js";
import { IndexerStatusReporter } from "./indexer/indexer-status.js";
import { IndexerLifecycle } from "./indexer/indexer-lifecycle.js";
import { activeLexicalRules } from "./indexer/lexical-index-store.js";
import {
  Scheduler,
  WriterTaskRunner,
  IoTaskRunner,
  CpuTaskRunner,
  MainTaskRunner,
  writeGateFromScheduler,
  ioGateFromScheduler,
  cpuGateFromScheduler,
  createBackfillTasks,
  createTokenUsageBuffer,
  tokenUsageFlushTask,
  createPrincipalCredentialUsageBuffer,
  principalCredentialUsageFlushTask,
  createNearDupInboxBuffer,
  nearDupInboxFlushTask,
  indexerWakeTask,
  createCleanupTasks,
  createFilterListSweepTask,
  createFilterValuesTask,
  createBackendReprobeTask,
  createSubscriptionDeliveriesTask,
  type PeriodicTask,
} from "./scheduler/index.js";
import {
  announceRuntimeSettings,
  backfillOptsFromRuntime,
  resolveRuntimeSettings,
} from "./runtime-settings.js";
import { resolveSqlTimeoutMs, SqlQueryRunner } from "./sql-query-runner.js";
import { PublicAddress } from "./public-address.js";
import { SearchPipeline } from "./search/pipeline.js";
import { RowReaderPool } from "./workers/row-reader-pool.js";
import { SearchWorkerPool } from "./workers/search-pool.js";
import { startSearchCacheWarm, type SearchCacheWarm } from "./workers/search-warm.js";
import { startLexicalIndexBuild } from "./workers/lexical-index-build.js";
import { LexicalIndex } from "./search/lexical-index.js";
import { LexicalIndexService } from "./search/lexical-index-service.js";
import { openSearchSnapshotHandle, type SearchSnapshotHandle } from "./search/snapshot-handle.js";
import {
  type SearchConfig,
  DEFAULT_SEARCH_READ_MMAP_BYTES,
  DEFAULT_SEARCH_READ_CACHE_BYTES,
  resolveTemporalConfig,
} from "./search/search-config.js";
import { AnalyticsDb } from "./analytics-db.js";
import { defaultMemoryLimitMiB as defaultAnalyticsMemoryLimitMiB } from "./analytics/connection-pool.js";
import { startWatchV2 } from "./watch/host.js";
import { createDecisionScorer, decisionReadiness } from "./watch/decision-scorer.js";
import { watchReplay, watchReplayClock } from "./watch/replay.js";
import { resolveWatchJournal, watchJournalPath } from "./watch/journal-path.js";
import { StorageRuntime } from "./storage/runtime.js";
import { HistoryCleanupService } from "./storage/history-cleanup-service.js";
import { transcriptCleanupAdapter } from "./storage/history-cleanup-transcripts.js";
import { conversationCleanupAdapter } from "./storage/history-cleanup-conversations.js";
import { measureIndexStorageAccounting } from "./storage/index-accounting.js";
import { StorageAllocationReader } from "./storage/allocation-reader.js";
import { assertStorageVolumeGrowth, pinStorageRoot } from "./storage/volumes.js";
import { InsufficientStorageError } from "./http/errors.js";
import {
  analyticsPortFor,
  openWatchStores,
  startWatchV2Engine,
  watchCompleterKeyResolver,
} from "./watch/engine-task.js";
import { holdUnarmed } from "./watch/health.js";
import { PushTransport } from "./watch/push-transport.js";
import { omnesisNotifyDelivery } from "./watch/delivery.js";
import { agentWakeDelivery } from "./watch/wake.js";
import {
  canRunWatchModel,
  createWakeAnchors,
  watchAnchorBreaches,
  wakesAnAgent,
} from "./watch/anchors.js";
import { readWatchOwnerSample } from "./watch/owner-sample.js";
import { watchPauses } from "./watch/pause.js";
import {
  ConnectionWatchService,
  DEFAULT_AUTO_APPROVED_FIRINGS_PER_DAY,
} from "./subscriptions/connection-watches.js";
import { watchDisclosure, watchDisclosureSummaries } from "./watch/disclosure.js";
import { LiveRecall } from "./watch/recall.js";
import { createCompilePort, DEFAULT_COMPILE_TIMEOUT_MS } from "./watch/compile-port.js";
import { InFlightRequests } from "./watch/in-flight-requests.js";
import { ItemRecompiler, itemRecompileTask } from "./watch/item-recompile.js";
import { itemCoverageReader } from "./watch/item-coverage.js";
import { liveBacktestPort } from "./watch/live-backtest.js";
import { WatchCompileRecorder } from "./watch/compile-run.js";
import { preflight, type PreflightOutcome } from "./watch/preflight.js";
import { createCompilerSession } from "./watch/compiler-session.js";
import {
  authorWatch,
  previewWatch,
  retireAuthoredWatch,
  type AuthorWatchDeps,
} from "./watch/authoring.js";
import {
  getSubscriptionCompiledPlan,
  listWorkflowOutcomesForFiringKeys,
} from "./subscriptions/store-queries.js";
import { isWatchV2Plan } from "./subscriptions/watch-v2-plan.js";
import { buildOntologySnapshot, promptPeopleDirectory } from "./watch/ontology.js";
import { gatewaySyncPhaseSignals } from "./watch/signals.js";
import { AuthFlowRegistry } from "./auth-flows.js";
import { ImportFlowRegistry } from "./import-flows.js";
import { MetricsRegistry } from "./metrics.js";
import { setBusyRetryRecorder } from "./data/retry.js";
import { BackgroundJobsRegistry } from "./background-jobs/index.js";
import { periodicJob } from "./background-jobs/scheduler-job.js";
import { StatelessTracker } from "./background-jobs/trackers.js";
import { derivationSlaTasks } from "./scheduler/tasks/derivation-sla.js";
import { sweepCollapsedCandidates } from "./scheduler/tasks/backfill-helpers.js";
import { DERIVATION_STAGES, type DerivationStage } from "./domain/DocumentDerivation.js";
import { subscribeDerivationNudge } from "./scheduler/tasks/derivation-nudge.js";
import { SubscriptionDeliveryService } from "./subscriptions/delivery.js";
import { claudeTaskTriggerOrigin } from "./mcp/events/claude-task.js";
import { McpEventDeliveryService, sendWebhookTest } from "./mcp/events/delivery-service.js";
import {
  FiringFollowUpService,
  notifyWatchHookSuspended,
  notifyWatchWithoutRoute,
  notifyWatchInstructionsChange,
} from "./subscriptions/firing-follow-up.js";
import {
  webhookDeliveryTimingFromEnv,
  webhookTestTargets,
  webhookDeliveryMaySend,
} from "./mcp/events/store.js";
import {
  createWebhookTransport,
  trustedCallbackOriginsFromEnv,
} from "./mcp/events/webhook-transport.js";
import { createMcpEventDeliveriesTask } from "./scheduler/tasks/mcp-event-deliveries.js";
import { AnswerCompletionDeliveryService } from "./privacy/completion-delivery.js";
import { assertAnswerTaskReleaseCurrent } from "./privacy/answer-scope.js";
import { createWatchFiringThreadOpener } from "./watch/firing-thread.js";
import { ApnsClient } from "./push/transports/direct-apns.js";
import { FcmClient } from "./push/transports/direct-fcm.js";
import { RelayPushClient } from "./push/transports/relay.js";
import { DEFAULT_NOTIFICATION_TTL_MS, PushBroadcaster } from "./push/broadcast.js";
import { allWatchNotificationWakeOutcomes, watchNotificationWakeOutcomes } from "./push/queue.js";
import { overlayWatchPushRetries } from "./watch/push-retry-ledger.js";
import { createPushWakeRetryTask } from "./scheduler/tasks/push-wake-retry.js";
import { NeedsAuthNotifier } from "./push/producers/needs-auth.js";
import {
  SourcePermissionNotifier,
  resolveSourcePermissionReminderConfig,
} from "./push/producers/source-permission.js";
import { resolveReauthBackoffConfig } from "./push/reauth-reminder-policy.js";
import { getDevice, listDevices } from "./data/repositories/DeviceRepository.js";
import { WatchApprovalNotifier } from "./push/watch-approval-notifier.js";
import { PrivacyApprovalNotifier } from "./privacy/approval-notifier.js";
import { ConversationNotifier } from "./agent/conversation-notifier.js";
import { AccessAuthorizationNotifier } from "./access/authorization-notifier.js";
import { PrivacyPolicyStore } from "./privacy/policy-store.js";
import { runBootDataMigrations } from "./bootstrap/run-boot-data-migrations.js";
import { eventBus } from "./events.js";
import { runWithPriority } from "./priority.js";
import { resolveNearDupConfig, subscribeNearDupInbox } from "./near-dupes/index.js";
import { ModelManager } from "./models/manager.js";
import { LocalModelSetup } from "./models/local-model-setup.js";
import { ClaudeCodeService } from "./models/claude-code-service.js";
import { CodexRuntimeService } from "./models/codex-runtime-service.js";
import { AnthropicCatalogService } from "./models/anthropic-catalog-service.js";
import { ModelHistoryStore } from "./models/model-history.js";
import { computeRecentModels } from "./models/recent-models.js";
import { ensureModelsDir, getSystemInfo } from "./system-info.js";
import { getPersonNames, resolvePersonIdsFromQuery } from "./data/repositories/PersonRepository.js";
import { getSelfPersonId } from "./data/repositories/DocumentPeopleRepository.js";
import { getInboundRefCounts } from "./data/repositories/DocumentLinksRepository.js";
import { ProcessVitalsCollector } from "./process-vitals.js";
import { StallMonitor } from "./observability/stall-monitor.js";
import { withActivity } from "./observability/main-activity.js";
import { resolveStallSettings } from "./observability/stall-settings.js";
import {
  UsearchReadRegistry,
  resolveActiveUsearchTarget,
} from "./indexer/usearch-read-registry.js";
import {
  resolveGatewayStorageEncryptionKeys,
  storageEncryptionPosture,
} from "./storage-encryption.js";
import {
  COGNITION_BOOTSTRAP_STARTED_AT_KEY,
  getCognitionEngineState,
} from "./brain/storage/engine-state.js";
import { chatRoleReadiness, type ChatRoleReadinessDeps } from "./models/chat-role-readiness.js";
import { resolveStoragePolicy, type StoragePressureManager } from "./storage/pressure.js";
import { DeferredStartupTasks } from "./startup/deferred-tasks.js";
import { createStartupShutdown } from "./startup/shutdown.js";
import { initializeGatewayDatabase, initializeGatewayIndex } from "./startup/storage.js";
import { telemetryInstallMethod } from "./telemetry/install-method.js";
import { runtimeInstallationTelemetry } from "./telemetry/service.js";
import type { StorageResumeSync } from "./storage/resume-sync.js";
import type { ResolvedAssignment } from "@omnesis/core";
import type { WatchDefinition } from "@omnesis/watch";
import type { InferenceHealth } from "./inference/model-health.js";
import type { SourceDocCount } from "./search/source-isf-prior.js";
import type { WriteGate } from "./write-gate.js";
import type { AddressInfo } from "node:net";

import type { GatewayBootContext } from "./startup/context.js";

/** Assemble the gateway behind the already-listening startup dispatcher. */
export async function startGateway(boot: GatewayBootContext): Promise<void> {
  const log = createLogger("gateway");
  const GATEWAY_STARTED_AT = boot.startedAt;
  const { startup } = boot;
  const ownedProcessShutdown = boot.ownedProcesses;
  const phase = (id: Parameters<typeof startup.start>[0]): void => {
    boot.signal.throwIfAborted();
    if (!startup.start(id)) throw new Error("Gateway startup interrupted");
  };

  const complete = (id: Parameters<typeof startup.succeed>[0]): void => {
    boot.signal.throwIfAborted();
    if (!startup.succeed(id)) throw new Error("Gateway startup interrupted");
  };

  const processLauncherHost = boot.launcher;
  const gatewayLock = boot.lock;

  function parseJsonStringArrayEnv(name: string): string[] | null {
    const raw = process.env[name];
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed) || parsed.some((v) => typeof v !== "string")) {
        throw new Error("expected a JSON string array");
      }
      return parsed;
    } catch (err) {
      throw new Error(
        `${name} must be a JSON string array: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }

  /** Parse a non-negative integer env var; undefined when unset, throws on junk. */
  function parseNonNegativeIntEnv(name: string): number | undefined {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === "") return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`${name} must be a non-negative integer`);
    }
    return value;
  }

  // mDNS / Bonjour advertiser. Started after the listen port is known
  // (below), held at module scope so the shutdown coordinator can reach it.
  let desktopLan: DesktopLan | undefined;
  let advertiser: MdnsAdvertiser | undefined;

  const configDir = boot.configDir;
  const storageRoot = pinStorageRoot(configDir);
  const DB_PATH = process.env.OMNESIS_DB_PATH ?? join(configDir, "omnesis.db");
  const indexDbPath = process.env.OMNESIS_INDEX_DB_PATH ?? join(configDir, "index.db");
  const PORT = boot.port;
  let storagePressureHandle: StoragePressureManager | undefined = undefined;
  function storageCanGrow(): boolean {
    const state = storagePressureHandle?.snapshot().state;
    return state === "normal" || state === "warning";
  }
  if (reverseProxyTrusted() && !isLoopbackIp(process.env.OMNESIS_BIND ?? "0.0.0.0")) {
    log.warn(
      "OMNESIS_TRUST_PROXY is set; bind loopback behind the proxy to preserve client-address trust",
    );
  }
  phase("configuration");

  // Single source of truth for all user-editable settings. The file is watched
  // for external edits (vim, CLI, portal); API mutations go through the same
  // store and broadcast `config.changed` to connected devices.
  await primeSecretFileKeyCache({ configDir }).catch((err) => {
    log.warn(
      `Could not prime secret-file root key cache: ${err instanceof Error ? err.message : String(err)}`,
    );
  });
  // Drop a commented `.env` template into the config dir on first boot so
  // operators have a discoverable place to set bootstrap vars. Never
  // overwrites an existing file.
  if (scaffoldDotEnv(configDir)) {
    log.info(
      `Wrote a commented .env template to ${configDir}/.env — edit it to set bootstrap vars`,
    );
  }
  // The operator's standing instructions to the agent — optional, absent until
  // they write it. Read per prompt build (mtime-cached), so a saved edit reaches
  // the next run with no restart. Where secret files must be encrypted, the file
  // is an encrypted envelope and is edited through the portal; elsewhere it is
  // plain Markdown any editor can change.
  const operatorInstructions = new OperatorInstructionsStore(configDir);

  // A program that launches this gateway and depends on parts of its setup declares them; the
  // config store refuses writes to the values it fixed.
  const managedInstallation = ManagedInstallationService.forConfigDir(configDir);
  const configStore = new ConfigStore({
    filePath: defaultConfigPath(configDir),
    release: GATEWAY_VERSION,
    guard: managedInstallation.configGuard,
  });
  try {
    await configStore.load();
  } catch (err) {
    if (err instanceof ConfigBootError) {
      // Refuse to start on a broken config rather than silently degrade to
      // defaults and persist the loss. Render a clean operator message instead
      // of a raw stack trace, then exit so a supervisor surfaces it.
      log.error(`Cannot start: ${err.message}`);
      throw err;
    }
    throw err;
  }
  const config = configStore.get();
  // The production network transport does not exist in test/development runtimes.
  const installationTelemetry = runtimeInstallationTelemetry({
    configDir,
    configStore,
    version: GATEWAY_VERSION,
    installMethod: telemetryInstallMethod({ configDir }),
  });
  boot.ownCleanup({ receipt: () => undefined, settle: async () => installationTelemetry?.stop() });

  // Resolve tunable runtime knobs (env > omnesis.json > hardcoded default).
  // Everything that used to live behind OMNESIS_192_MITIGATIONS is now an
  // individual key in `gateway.*` / `indexer.*`. See src/mitigations.ts.
  const runtime = resolveRuntimeSettings(config);
  announceRuntimeSettings(runtime);
  // The public address applies as soon as it is saved: everything that uses it
  // reads it from here on each use.
  const publicAddress = PublicAddress.following(configStore);
  log.info(
    `Public address: ${publicAddress.baseUrl() ?? "(unset — loopback OAuth/callback fallback only)"}`,
  );
  // How much memory the gateway may use: the knob, else the cgroup limit, else
  // the host's memory. The worker pools are sized from it, and the indexer keeps
  // the HNSW graph within it.
  const memoryBudget = runtime.memoryBudget;
  log.info(`memory budget: ${describeMemoryBudget(memoryBudget)}`);

  complete("configuration");
  phase("storage");
  const storageEncryption = await resolveGatewayStorageEncryptionKeys(configDir).catch((err) => {
    log.error(`Cannot start: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  });
  const storageProtection = await captureGatewayStorageProtection(
    configDir,
    storageEncryption.enabled,
  );
  const storagePosture = storageEncryptionPosture(storageEncryption.enabled);
  log[storagePosture.level](storagePosture.message);

  // The document preview store. A store that will not open (a newer build's
  // schema, a damaged file) leaves the gateway running without previews rather
  // than refusing to start: nothing else depends on it.
  const previewDbPath = join(configDir, GATEWAY_PREVIEW_STORE_FILE);
  let previewStore: DocumentPreviewStore | undefined;
  try {
    previewStore = DocumentPreviewStore.open(previewDbPath, storageEncryption.previewDbKey);
  } catch (err) {
    log.error(
      `The preview store could not be opened; previews are off: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Indexer cycle / reconcile / reindex-missing cadences are resolved
  // further down against the loaded config (env > config > default) —
  // see the `runtime` object.

  // Model config
  const MODELS_DIR = join(configDir, "models");
  // One-shot mkdir at boot so getSystemInfo's per-call statfs no longer
  // has to defend against a missing directory. The previous
  // mkdir-on-first-call inside `probeFreeBytes` made `getSystemInfo`
  // have a side effect on every poll.
  ensureModelsDir(MODELS_DIR);

  // ── Inference registry ──────────────────────────────────────────────
  // Single source of truth for how capability slots (embedder, agent,
  // transcriber, …) map to concrete backends. Reads from the `inference`
  // config block, probes HTTP backends, and resolves assignments.
  const manifestPath = join(MODELS_DIR, "manifest.json");
  const modelsDevCatalog = new ModelsDevCatalog({ configDir });
  const decisionCatalog = new ModelsDevDecisionCatalog({ configDir });
  const anthropicCatalogService = new AnthropicCatalogService({
    readApiKey: () => resolveAnthropicApiKey(configDir),
    credentialSource: () => resolveAnthropicCredential(configDir)?.source,
  });
  anthropicCatalogService.start();
  // Answered from the database once it is open; nothing uses the roles before.
  let imageUnderstanding = () => false;
  const inferenceRegistry = new InferenceRegistry({
    imageRolesEnabled: () => imageUnderstanding(),
    modelHealthPath: join(configDir, "model-health.json"),
    lifetimeSignal: boot.signal,
    getExternalCredential: (backend) =>
      backend === "typesafe" ? resolveTypeSafeApiKey(configDir) : resolveAnthropicApiKey(configDir),
    modelsDir: MODELS_DIR,
    configDir,
    manifest: () => loadManifest(manifestPath).manifest,
    hasAnthropicApiKey: () => resolveAnthropicApiKey(configDir) !== null,
    hasTypeSafeApiKey: () => resolveTypeSafeApiKey(configDir) !== null,
    getCatalogEntry: (id) => anthropicCatalogService.getCatalogEntry(id),
    getAnthropicStatus: () => anthropicCatalogService.status(),
    getModelControls: (backendKey, model, backendUrl, protocol) =>
      modelsDevCatalog.controlsForBackend(backendKey, model, backendUrl, protocol),
  });
  inferenceRegistry.loadConfig(config);

  // Probe HTTP backends asynchronously. The probe promise is stored so
  // startIndexer() can await it before resolving assignments — this
  // ensures the registry has up-to-date backend status (including
  // discovered models) when the indexer boots.
  const initialProbe = inferenceRegistry
    .probeBackends()
    .then(() => verifyTranscriberAssignment(inferenceRegistry))
    .catch((err) => {
      log.warn(`Backend probe failed: ${err instanceof Error ? err.message : String(err)}`);
    });

  const indexerStatus = new IndexerStatusReporter();

  // The boot worker owns the only write handle until migrations and WAL drain finish.
  const drained = await boot.track(
    initializeGatewayDatabase(
      { path: DB_PATH, encryptionKeyHex: storageEncryption.mainDbKeyHex },
      { onMigration: (event) => startup.migration(event), signal: boot.signal },
    ),
  );
  if (drained.frames > 0) log.info(`drained ${drained.frames}-frame WAL in ${drained.ms}ms`);
  complete("storage");
  phase("workers");

  // Scheduler is the single brain for "an IO task that needs to be done"
  // in the gateway: priority queues, anti-starvation, continuations,
  // coalesce, periodic ticks, wake debounce, metrics, SLA.
  //
  // Three runners cover every consumer:
  //   - writer  → single writable better-sqlite3 handle on omnesis.db
  //               (the single-writer invariant lives in this
  //               worker; Scheduler just owns its priority queue).
  //   - compute → read-only handle, hosts the SELECT-side halves of
  //               compute/upsert splits (mergeCandidates, peopleCounts,
  //               sourceStatsRow, …) that used to run on the legacy
  //               backfill-worker thread.
  //   - main    → in-process, hosts orchestration tasks (the periodic
  //               backfill tasks, the auth flush, the indexer wake).
  // Worker entries resolve to .ts source under tsx (with the register-tsx
  // preload) or to the emitted dist/*.js siblings when running compiled.
  const REGISTER_TSX = "./workers/register-tsx.mjs";
  const writerWorker = resolveWorkerEntry(
    "./workers/writer-worker.ts",
    import.meta.url,
    REGISTER_TSX,
  );
  const ioWorker = resolveWorkerEntry("./workers/io-worker.ts", import.meta.url, REGISTER_TSX);
  const cpuWorker = resolveWorkerEntry("./workers/cpu-worker.ts", import.meta.url, REGISTER_TSX);
  const searchWorker = resolveWorkerEntry(
    "./workers/search-worker.ts",
    import.meta.url,
    REGISTER_TSX,
  );
  const lexicalIndexBuildWorker = resolveWorkerEntry(
    "./workers/lexical-index-build-worker.ts",
    import.meta.url,
    REGISTER_TSX,
  );
  const searchWarmWorker = resolveWorkerEntry(
    "./workers/search-warm-worker.ts",
    import.meta.url,
    REGISTER_TSX,
  );
  const scheduler = new Scheduler({
    admission: runtime.admission,
    reservedUserSlotsByRunner: { io: runtime.ioReservedUserSlots },
  });
  scheduler.registerRunner(
    new WriterTaskRunner({
      gatewayDbPath: DB_PATH,
      gatewayDbKeyHex: storageEncryption.mainDbKeyHex,
      journalMode: runtime.journalMode,
      workerUrl: writerWorker.url,
      workerExecArgv: writerWorker.execArgv,
    }),
  );
  scheduler.registerRunner(
    new IoTaskRunner({
      gatewayDbPath: DB_PATH,
      gatewayDbKeyHex: storageEncryption.mainDbKeyHex,
      concurrency: runtime.ioConcurrency,
      indexStore: {
        path: indexDbPath,
        ...(storageEncryption.indexDbKeyHex ? { keyHex: storageEncryption.indexDbKeyHex } : {}),
      },
      backgroundWorkerNice: runtime.backgroundWorkerNice,
      interactiveWorkers: runtime.ioReservedUserSlots,
      cacheSizeBytes: runtime.ioReadCacheSizeBytes,
      // The canonical path: the workers start before boot settles the journal,
      // and open it only when the Watch engine first asks.
      watchJournal: {
        path: watchJournalPath(configDir),
        ...(storageEncryption.watchDbKeyHex ? { keyHex: storageEncryption.watchDbKeyHex } : {}),
      },
      workerUrl: ioWorker.url,
      workerExecArgv: ioWorker.execArgv,
    }),
  );
  scheduler.registerRunner(new MainTaskRunner({ concurrency: 16 }));
  scheduler.registerRunner(
    new CpuTaskRunner({
      concurrency: runtime.cpuConcurrency,
      backgroundWorkerNice: runtime.backgroundWorkerNice,
      workerUrl: cpuWorker.url,
      workerExecArgv: cpuWorker.execArgv,
    }),
  );
  await scheduler.start();
  complete("workers");
  // The operator's own SQL (`POST /sql`) runs on threads of its own rather
  // than the io pool: a query past its time limit is stopped by terminating its
  // thread, which on a shared io worker would end other reads too.
  const sqlQueryRunner = new SqlQueryRunner({
    dbPath: DB_PATH,
    ...(storageEncryption.mainDbKeyHex ? { keyHex: storageEncryption.mainDbKeyHex } : {}),
    cacheSizeBytes: runtime.ioReadCacheSizeBytes,
    backgroundWorkerNice: runtime.backgroundWorkerNice,
    timeoutMs: () => resolveSqlTimeoutMs(configStore.get().gateway?.sql?.timeout),
  });

  // One install-aware release lookup per gateway, kept out of spawned E2E
  // gateways so the test lane is hermetic even when the host has network access.
  // This task only records a successful answer; it never downloads or installs.
  const releaseChecksAllowed = process.env.OMNESIS_E2E_DISABLE_RELEASE_CHECK !== "1";
  const releaseCheckService = new ReleaseCheckService({
    configDir,
    argv1Path: process.argv[1] ?? "",
    currentVersion: GATEWAY_VERSION,
    enabled: releaseChecksAllowed && config.releaseCheck !== false,
  });
  const portalFleetUpdateFixture = portalFleetUpdateE2EFixture({
    env: process.env,
    configDir,
    gatewayVersion: GATEWAY_VERSION,
  });
  const releaseCheckTask = createReleaseCheckTask(releaseCheckService);
  const releaseCheckHandle = scheduler.schedule(releaseCheckTask);
  void releaseCheckHandle;
  configStore.onChange((_before, after, changedPaths) => {
    if (!changedPaths.includes("/releaseCheck")) return;
    const enabled = releaseChecksAllowed && after.releaseCheck !== false;
    releaseCheckService.setEnabled(enabled);
    if (enabled) scheduler.kickPeriodic(releaseCheckTask.name);
  });

  // Typed gate for writer ops — drop-in replacement for the legacy
  // WriterWorkerProxy. server.ts and ws.ts consume this as a WriteGate;
  // they never see the Scheduler directly.
  const writeGate: WriteGate = writeGateFromScheduler(scheduler);
  const ioGate = ioGateFromScheduler(scheduler);
  const cpuGate = cpuGateFromScheduler(scheduler);

  // Main-thread READ-ONLY handle — used by every SELECT on the HTTP
  // path, by WS device lookups, and by the search pipeline. Post
  // the main thread can't open writable; any accidental write here now
  // fails fast with SQLITE_READONLY instead of silently reintroducing
  // the `-shm` mmap race.
  const db = openReadOnlyDatabase(DB_PATH, {
    encryptionKey: storageEncryption.mainDbKey,
    cacheSizeBytes: runtime.readCacheSizeBytes,
  });
  imageUnderstanding = () => labFeatureEnabled(db, "imageUnderstanding");

  // Bootstrap device + admin token on first startup. Token is written to
  // <configDir>/token (mode 0600) so CLIs can pick it up, and is used to pair
  // real devices via POST /admin/devices/pair. Revoke after first pairing.
  await writeGate.initializeLabFlags({
    brain: config.inference?.assignments?.["background-agent"] != null,
  });
  const bootstrapToken = await writeGate.ensureBootstrapToken(configDir);
  if (bootstrapToken) {
    log.info(
      `Bootstrap admin token generated and saved to ${configDir}/token — use 'cli devices pair' to provision a real device, then revoke.`,
    );
  }

  const syncStatus = new SyncStatusRegistry();
  const authFlows = new AuthFlowRegistry({
    ttlMs: runtime.authFlowTtlMs,
    onExpire: async (flow) => {
      await wsServerRef.current?.sendCommand(
        flow.deviceId,
        "auth.cancel",
        { flowId: flow.id },
        5_000,
      );
    },
  });
  const importFlows = new ImportFlowRegistry();

  // APNs client for iOS push — a watch notifying the operator's phones, and the
  // built-in needs-auth re-auth reminder. Wired only when the
  // operator has set `gateway.apns` in omnesis.json — otherwise null, and
  // both push paths become logged no-ops.
  //
  // Held in a mutable `liveApnsClient` so the single configStore.onChange
  // listener below can hot-swap it (so `omnesis push setup` activates push
  // without a gateway restart). The push transport takes the new client via
  // setApnsClient; the needs-auth notifier reads it through a thunk, so both
  // always see the current instance.
  const buildApnsClient = (cfg: OmnesisConfig): ApnsClient | null => {
    const apnsCfg = cfg.gateway?.apns;
    if (!apnsCfg) return null;
    // OMNESIS_APNS_BASE_URL overrides the config field, which in turn
    // overrides Apple's hosts. Used by end-to-end tests (fake APNs
    // server) and an on-host APNs proxy/relay; unset in normal operation.
    const baseUrl = process.env.OMNESIS_APNS_BASE_URL ?? apnsCfg.baseUrl;
    log.info(
      `APNs client wired: keyId=${apnsCfg.keyId} bundle=${apnsCfg.bundleId} env=${apnsCfg.environment}${baseUrl ? ` baseUrl=${baseUrl}` : ""}`,
    );
    return new ApnsClient({ config: apnsCfg, baseUrl });
  };
  let liveApnsClient = buildApnsClient(config);

  const buildFcmClient = (cfg: OmnesisConfig): FcmClient | null => {
    const fcmCfg = cfg.gateway?.fcm;
    if (!fcmCfg) return null;
    log.info(`FCM client wired for Android push delivery`);
    return new FcmClient({ config: fcmCfg });
  };
  let liveFcmClient = buildFcmClient(config);

  const getRelaySettings = (): { enabled: boolean; url: string; visible: boolean } => {
    return resolveRelaySettings(configStore.get());
  };

  const wsServerRef: { current?: DeviceWsServer } = {};
  const ownedTranscriptStores = new Set<{ close(): Promise<void> }>();
  function ownTranscriptStore(store: FsCognitionTranscriptStore): FsCognitionTranscriptStore {
    ownedTranscriptStores.add(store);
    return store;
  }
  let watchV2EngineHandle: import("./watch/engine-task.js").WatchV2Engine | undefined;
  const pushBroadcaster = new PushBroadcaster({
    queue: writeGate,
    listDevices: () => listDevices(db),
    apnsClient: {
      send: (wake) => {
        if (!liveApnsClient) throw new Error("APNs is not configured");
        return liveApnsClient.send(wake);
      },
    },
    fcmClient: {
      send: (wake) => {
        if (!liveFcmClient) throw new Error("FCM is not configured");
        return liveFcmClient.send(wake);
      },
    },
    relayClient: new RelayPushClient({
      deliveryUrl: process.env.OMNESIS_PUSH_RELAY_DELIVERY_URL,
    }),
    socket: {
      isConnected: (deviceId) => wsServerRef.current?.isConnected(deviceId) ?? false,
      sendEventToDevice: (deviceId, event) =>
        wsServerRef.current?.sendEventToDevice(deviceId, event) ?? false,
    },
    relayUrl: () => getRelaySettings().url,
    clearApnsRegistration: (deviceId, expected) =>
      writeGate.clearDeviceApnsToken(deviceId, expected),
    clearFcmRegistration: (deviceId, expected) => writeGate.clearDeviceFcmToken(deviceId, expected),
    wakeRetry: () => ({
      ...DEFAULT_PUSH_WAKE_RETRY_SETTINGS,
      ...configStore.get().gateway?.pushWakeRetry,
    }),
    beforeWakeRetrySweep: async (now) => {
      const engine = watchV2EngineHandle;
      if (!engine) return;
      const outcomes = [...allWatchNotificationWakeOutcomes(db, now).values()].flatMap(
        (byFiring) => [...byFiring.values()],
      );
      await engine.reconcilePushRetryOutcomes(outcomes);
    },
  });
  const pushWakeRetrySettings = {
    ...DEFAULT_PUSH_WAKE_RETRY_SETTINGS,
    ...config.gateway?.pushWakeRetry,
  };
  const pushWakeRetryBundle = createPushWakeRetryTask(
    pushBroadcaster,
    scheduler,
    log.child("push:wake-retry"),
    {
      intervalMs: pushWakeRetrySettings.intervalMs,
      idleIntervalMs: pushWakeRetrySettings.idleIntervalMs,
    },
  );

  // Built-in re-auth reminder: pushed when a member device's grant for a
  // provider connection needs re-auth. Reads the live APNs client + device
  // list + clear-token through the same callbacks a watch's notification
  // uses; the backoff gate reservation and recovery operations provide
  // persisted per-(connection, device) de-dup + exponential backoff so one
  // revoke nudges once, not once per source per tick. The backoff
  // schedule is a boot-time config snapshot.
  const gatewayLocale = () => resolveGatewayLocale(configStore.get().locale);
  const reauthBackoffConfig = resolveReauthBackoffConfig(config.gateway?.reauthReminders);
  const needsAuthNotifier = new NeedsAuthNotifier({
    publisher: pushBroadcaster,
    reserve: (principal, deviceId, sourceId) =>
      writeGate.reserveReauthReminder(
        principal,
        deviceId,
        Date.now(),
        reauthBackoffConfig,
        sourceId,
      ),
    retain: async (reservation, message, deviceIds) => {
      const now = Date.now();
      const retained = await writeGate.commitReauthReminderNotification(reservation, now, {
        message,
        deviceIds,
        createdAt: now,
        expiresAt: now + DEFAULT_NOTIFICATION_TTL_MS,
      });
      return retained?.deviceIds ?? null;
    },
    release: async (reservation) => {
      await writeGate.releaseReauthReminder(reservation);
    },
    recover: async (principal, deviceId, collapsePrefix) => {
      await writeGate.recoverReauthReminder(principal, deviceId, collapsePrefix, Date.now());
    },
    deviceName: (deviceId) => getDevice(db, deviceId)?.name ?? deviceId,
    locale: gatewayLocale,
  });
  const sourcePermissionReminderConfig = resolveSourcePermissionReminderConfig(
    config.gateway?.mobilePermissionReminders,
  );
  const mobilePermissionNotifier = new SourcePermissionNotifier({
    db,
    writeGate,
    publisher: pushBroadcaster,
    listDevices: () => listDevices(db),
    deviceName: (deviceId) => getDevice(db, deviceId)?.name.trim() || "the affected device",
    sourceName: (sourceId, sourceType) => {
      const meta = getSourceMeta(db);
      return meta[sourceId]?.label?.trim() || meta[sourceType]?.label?.trim() || "Mobile source";
    },
    config: sourcePermissionReminderConfig,
    locale: gatewayLocale,
  });

  const pairingNotifier = new PairingNotifier(
    pushBroadcaster,
    () => listDevices(db),
    () => listDeviceIdsWithActiveScope(db, SCOPE_ADMIN),
    gatewayLocale,
  );
  // The gateway's own tailnet device, on an installation that has its helper program.
  // It stays idle until the owner turns it on, then starts once the HTTP server is
  // listening (`attach` below).
  // Tells the owner's open portals at once when something waits for them.
  const portalSignals = new PortalSignals();
  const tailscaleJoinNotifier = new TailscaleJoinNotifier(
    pushBroadcaster,
    () => listDevices(db),
    () => listDeviceIdsWithActiveScope(db, SCOPE_ADMIN),
    gatewayLocale,
  );
  const tailscaleEmbed = helperInstalled()
    ? new TailscaleEmbedService({
        configDir,
        servedMaterial: () => tlsLifecycle.servedMaterial(),
        tlsMaterial: () => {
          // The same files the gateway serves, including after a rotation.
          const paths = currentTlsMaterialPaths(configDir, process.env, dotEnvKeysAtBoot);
          return {
            cert: paths.certPath ?? join(configDir, "tls", "cert.pem"),
            key: paths.keyPath ?? join(configDir, "tls", "key.pem"),
          };
        },
        joins: {
          notifyWaiting: (request) => void tailscaleJoinNotifier.waiting(request),
          notifyJoined: (device) => void tailscaleJoinNotifier.joined(device),
          onWaitingChanged: () => portalSignals.publish("devices"),
        },
      })
    : undefined;
  const tailnetCleanup = boot.ownCleanup(
    new OptionalServiceCleanup("Embedded Tailscale", () => tailscaleEmbed),
  );
  const certificateIncidentNotifier = new CertificateIncidentNotifier(
    pushBroadcaster,
    () => listDevices(db),
    () => listDeviceIdsWithActiveScope(db, SCOPE_ADMIN),
    gatewayLocale,
  );
  const privacyApprovalNotifier = new PrivacyApprovalNotifier(pushBroadcaster, gatewayLocale);
  const watchApprovalNotifier = new WatchApprovalNotifier({
    tasks: () => connectionWatches?.ownerTaskConfirmations() ?? new Map(),
    db,
    publisher: pushBroadcaster,
    devices: () => listDevices(db),
    administrators: () => listDeviceIdsWithActiveScope(db, SCOPE_ADMIN),
  });
  const accessAuthorizationNotifier = new AccessAuthorizationNotifier(pushBroadcaster);

  // Tells the operator's phones that a conversation they were not looking at has
  // something new in it. At most one banner per unread episode; the decision is
  // the read-state store's, this only delivers it.
  const conversationNotifier = new ConversationNotifier(pushBroadcaster);

  // The socket server does not exist yet, so the fleet service resolves it
  // through the same ref the rest of the boot uses. A pending update simply
  // stays pending until there is a socket to send it on.
  const fleetUpdate = new FleetUpdateService({
    db,
    writeGate,
    wsServer: () => wsServerRef.current,
    sourceCommit: runningSourceCommit(configDir, import.meta.url, GATEWAY_STARTED_AT),
    managedInstallation,
  });
  const hostFleetUpdate = new HostFleetUpdateService({
    configDir,
    getReleaseCheck: () => portalFleetUpdateFixture?.release ?? releaseCheckService.snapshot(),
    fleetUpdate,
    managedInstallation,
    launcher: portalFleetUpdateFixture?.launcher ?? new ServiceManagerPortalFleetUpdateLauncher(),
  });
  const deviceDoctor = new DeviceDoctorService({
    db,
    writeGate,
    wsServer: () => wsServerRef.current,
  });
  const collectorDescriptors = new CollectorDescriptorCache({
    wsServer: () => wsServerRef.current,
  });
  let storageResumeSync: StorageResumeSync | undefined;
  const wsEventHandler = new WsEventHandler({
    db,
    writeGate,
    syncStatus,
    authFlows,
    importFlows,
    needsAuthNotifier,
    fleetUpdate,
    deviceDoctor,
    collectorDescriptors,
  });
  const wsServer = new DeviceWsServer({
    db,
    isStorageProtected: () => storageProtection.atRest === "encrypted",
    writeGate,
    authTimeoutMs: runtime.wsAuthTimeoutMs,
    heartbeatIntervalMs: runtime.wsHeartbeatIntervalMs,
    commandTimeoutMs: runtime.wsCommandTimeoutMs,
    onDeviceEvent: (conn, event) => wsEventHandler.handleEvent(conn, event),
    onDeviceCommand: (conn, command) => wsEventHandler.handleCommand(conn, command),
    onDeviceConnected: (conn) => {
      wsEventHandler.handleConnected(conn);
      storageResumeSync?.kick();
    },
    onDeviceDisconnected: (conn) => wsEventHandler.handleDisconnected(conn),
    onCollectorConnected: (deviceId) =>
      updateCollectorDeclarationPresence(writeGate, deviceId, true),
    onCollectorDisconnected: (deviceId) =>
      updateCollectorDeclarationPresence(writeGate, deviceId, false),
  });
  wsServerRef.current = wsServer;
  wsEventHandler.attachServer(wsServer);

  phase("search");
  // Prepare the index on a worker before any search handle or indexer opens it.
  const preparedIndex = await boot.track(
    initializeGatewayIndex(
      {
        gatewayDbPath: DB_PATH,
        gatewayDbKeyHex: storageEncryption.mainDbKeyHex,
        indexDbPath,
        configDir,
        indexDbKeyHex: storageEncryption.indexDbKeyHex,
        storageEncryptionEnabled: storageEncryption.enabled,
      },
      { signal: boot.signal },
    ),
  );
  if (preparedIndex.reconciled.ran)
    log.info(`Index reconciled for gateway schema ${preparedIndex.reconciled.gatewaySchema}`);
  if (preparedIndex.scrubbed.sourceIds.length > 0)
    log.info(
      `Re-applied ${preparedIndex.scrubbed.sourceIds.length} pending source-index purges before search startup`,
    );
  const indexDb = openIndexDb(indexDbPath, { encryptionKey: storageEncryption.indexDbKey });

  // Search pipeline (available immediately with BM25; embedder added later)
  const searchConfig = config.search as unknown as SearchConfig | undefined;
  // How many changed postings each in-memory lexical ranker holds before it
  // hands its queries to FTS5 until the next build. Read once: every ranker,
  // on this thread and on each search worker, takes it from here.
  const lexicalDeltaMaxPostings =
    config.search?.lexicalIndex?.deltaMaxPostings ??
    CONFIG_DEFAULTS.search.lexicalIndex.deltaMaxPostings;

  // Snapshot isolation for the search handle. When enabled, search SQL
  // runs against a dedicated read-only connection in a long-lived
  // `BEGIN`. Phase-0 E8a measurement showed snapshot isolation is NOT
  // subsumed by mmap — even with mmap=1 GiB on the read handle, snapshot
  // OFF produces 10× the p99 tail of snapshot ON. The mechanism is
  // stable WAL-frame visibility (no per-statement WAL-index walk), plus
  // indirect pacing of the writer via WAL pinning.
  //
  // Default is `true` because the Phase-0 winning configuration (E6)
  // has it on. Operator can opt out via `search.snapshot.enabled =
  // false` in `omnesis.json`. See `search/snapshot-handle.ts` for the
  // mechanism and the refresh-task failure mode (a stalled refresh
  // pins the WAL indefinitely; mitigated by the periodic timer not
  // being held across event-loop turns).
  //
  // The snapshot applies only when this handle is the sole search path. With
  // the search-worker pool on, the workers read the current index on every
  // query and this handle serves the main-thread fallback the pipeline takes
  // when the pool is saturated, not ready or faulted; a snapshot here would pin
  // that fallback up to one refresh interval behind the workers, so the same
  // query would answer from two different corpora depending on load.
  const snapshotEnabled =
    (searchConfig?.snapshot?.enabled ?? true) && runtime.searchWorkerConcurrency === 0;
  const snapshotRefreshMs = searchConfig?.snapshot?.refreshIntervalMs ?? 600_000;
  // Read-only handle tunables. The mmap default (1 GiB) is the Phase-0
  // winning configuration: OS-unified-cache sharing across all
  // connections drops p99 by 82% under live ingest vs the historical
  // mmap=0. Operator can disable via search.readHandle.mmapBytes = 0 if
  // any SIGBUS shows up after deploy.
  const readMmapBytes = searchConfig?.readHandle?.mmapBytes ?? DEFAULT_SEARCH_READ_MMAP_BYTES;
  const readCacheBytes =
    searchConfig?.readHandle?.cacheSizeBytes ?? DEFAULT_SEARCH_READ_CACHE_BYTES;
  // We always open a dedicated read-only handle for search, regardless
  // of whether snapshot isolation is enabled. This lets the operator
  // apply the readHandle pragmas (mmap, cache_size) independently of
  // the snapshot.enabled flag — the two knobs are now orthogonal.
  // `holdSnapshot=snapshotEnabled` controls whether the handle holds a
  // long-lived BEGIN with periodic refresh.
  const searchSnapshot: SearchSnapshotHandle = openSearchSnapshotHandle(indexDbPath, {
    holdSnapshot: snapshotEnabled,
    refreshIntervalMs: snapshotRefreshMs,
    mmapBytes: readMmapBytes,
    cacheSizeBytes: readCacheBytes,
    encryptionKey: storageEncryption.indexDbKey,
  });
  const searchIndexDb = searchSnapshot.db;
  log.info(
    `search read handle opened: snapshot=${snapshotEnabled ? "on" : "off"} ` +
      `mmap=${readMmapBytes}B cache=${readCacheBytes}B` +
      (snapshotEnabled ? ` refresh=${snapshotRefreshMs}ms` : ""),
  );

  // Pre-warm the caches under index.db so the first search after a restart
  // doesn't pay the cold-disk penalty. `prewarmFtsCaches`'s full-table scans
  // run on a throwaway worker thread with its own read-only handle — opened with
  // the snapshot handle's mmap setting and closed when the scans finish — so
  // the main event loop stays responsive for the tens of seconds they take on
  // a large corpus. What the scans leave behind is the kernel page cache, which
  // the search workers' handles read through. The readiness probe flips to
  // "ready" before warming completes: a query that arrives mid-warm may run
  // cold; every subsequent one benefits.
  const prewarmEnabled = config.search?.readHandle?.prewarm ?? true;
  // Small on purpose: the handle's own page cache dies with the thread, so it is
  // transient native memory that buys nothing beyond the kernel cache the scans fill.
  const SEARCH_WARM_PAGE_CACHE_BYTES = 64 * 1024 * 1024;
  let searchCacheWarm: SearchCacheWarm | undefined;
  function scheduleSearchCachePrewarm(): void {
    if (!prewarmEnabled) {
      log.info("search cache pre-warm disabled by config");
      lexicalIndexService?.start();
      return;
    }

    const warm = startSearchCacheWarm({
      indexDbPath,
      indexDbKeyHex: storageEncryption.indexDbKeyHex,
      mmapBytes: readMmapBytes,
      cacheSizeBytes: SEARCH_WARM_PAGE_CACHE_BYTES,
      backgroundWorkerNice: runtime.backgroundWorkerNice,
      workerUrl: searchWarmWorker.url,
      workerExecArgv: searchWarmWorker.execArgv,
    });
    searchCacheWarm = warm;
    warm.done
      .then(
        ({ rows, ms, stoppedBy }) =>
          log.info(
            `search cache pre-warm complete in ${ms}ms (${rows} rows` +
              (stoppedBy ? `; scans stopped early: ${stoppedBy})` : ")"),
          ),
        (err: unknown) =>
          log.warn(
            `search cache pre-warm failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
      )
      .finally(() => {
        searchCacheWarm = undefined;
        // Build after the warm, not alongside it: both read the whole FTS index.
        lexicalIndexService?.start();
      });
  }
  // Surface the embedder model name in SearchResponse.models.embedding so
  // the pipeline debug card can show "Vector (nomic-embed-text-v1.5.Q8_0 ...)".
  const embedderResolved = inferenceRegistry.resolve("embedder");
  const embeddingModelIdForPipeline =
    embedderResolved.kind === "local"
      ? embedderResolved.catalogId
      : embedderResolved.kind === "http"
        ? embedderResolved.model
        : "(none)";
  // Concrete impls for the QueryEnricher / LinkRefSource ports declared
  // in search/types.ts. The pipeline takes these as
  // dependencies instead of importing people.ts/links.ts directly, so
  // `search/` now has no compile-time edge into the people or links
  // subsystems.
  const searchQueryEnricher = {
    resolvePersonIds: (text: string) => resolvePersonIdsFromQuery(db, text),
    getSelfPersonId: () => getSelfPersonId(db),
  };
  const searchLinkRefSource = {
    getInboundRefCounts: (docIds: readonly string[]) => getInboundRefCounts(db, [...docIds]),
  };
  // Versioned read router. Follows the `active_version` pointer and
  // opens the read handle on the active generation's usearch file at that
  // generation's OWN embedding dimension. Always a live handle (empty until
  // the writer produces a file); it re-views on demand (`maybeRefresh()`), so
  // vectors written after boot — new docs, and re-embeds after an embedder
  // swap — become searchable without a gateway restart. With a single active
  // generation this is behaviour-identical to opening `index.usearch`
  // directly; the registry is what lets a later chunk hot-swap the serving
  // generation.
  // Crash safety: probe the active-generation sidecar in a throwaway subprocess
  // and quarantine it if it's corrupt, BEFORE anything opens it in-process. A
  // corrupt HNSW file aborts the process inside the native load()/view() (no
  // catchable error), which would crash-loop the gateway; quarantining lets it
  // rebuild from index.db instead. The index preparation worker completes this
  // probe before either this registry or the indexer opens the graph.
  const usearchReadHandle = new UsearchReadRegistry(indexDb, configDir);
  log.info(`HNSW read handle opened: ${usearchReadHandle.size()} vectors`);

  // Cached per-source document counts for automatic inverse-source-frequency
  // priors. Reads the maintained `source_stats` table (a handful of rows); the
  // TTL keeps it off the per-search hot path. The prior is a soft ranking nudge,
  // not a correctness input, so up-to-TTL staleness is fine — a newly-added
  // source just gets its rarity boost a few minutes late. Empty/missing stats →
  // no counts → the auto prior stays inert.
  const SOURCE_DOC_COUNT_CACHE_TTL_MS = 5 * 60 * 1000;
  let sourceDocCountCache: { at: number; counts: SourceDocCount[] } | null = null;
  const getSourceDocCounts = (): readonly SourceDocCount[] => {
    const now = Date.now();
    if (sourceDocCountCache && now - sourceDocCountCache.at < SOURCE_DOC_COUNT_CACHE_TTL_MS) {
      return sourceDocCountCache.counts;
    }
    let counts: SourceDocCount[];
    try {
      counts = db
        .prepare<[], { sourceId: string; docCount: number }>(
          "SELECT source_id AS sourceId, doc_count AS docCount FROM source_stats WHERE doc_count > 0",
        )
        .all();
    } catch {
      counts = [];
    }
    sourceDocCountCache = { at: now, counts };
    return counts;
  };

  const searchPipeline = new SearchPipeline({
    indexDb: searchIndexDb,
    refreshIndexSnapshot: () => searchSnapshot.refresh(),
    searchConfig,
    embeddingModelId: embeddingModelIdForPipeline,
    queryEnricher: searchQueryEnricher,
    linkRefSource: searchLinkRefSource,
    usearchRead: usearchReadHandle,
    getSourceDocCounts,
    imageUnderstanding,
    // Phase-0 instrumentation. Slow-search log lines emit the
    // scheduler's inflight task set so we can correlate stalls with
    // concurrent writer / background work. Cheap — one Map walk per
    // runner, only invoked when totalMs > the slow threshold.
    inflightSummary: () => scheduler.inflightSummary(),
  });
  searchPipeline.setGatewayDb(db);
  // New background tasks give way for as long as somebody waits for a search.
  searchPipeline.setBackgroundHold(() => scheduler.beginUserAdmission());
  // Search fences its candidate pool for knowledge readability, walks agent
  // search provenance and reads its results' links on the io worker.
  searchPipeline.setKnowledgeReadability(ioGate);
  searchPipeline.setProvenanceReads(ioGate);
  searchPipeline.setResultLinkReads(ioGate);
  // A filtered search checks its results against the corpus, and every search
  // resolves its `source:` and person filters, on the io worker.
  searchPipeline.setFilterRecheckReads(ioGate);
  searchPipeline.setPictureDocumentReads(ioGate);
  searchPipeline.setFilterReads(ioGate);

  // Dedicated search-worker pool (Slice 3B): relocate the heavy
  // candidate-generation block (BM25 + usearch + fusion/boost/diversity + hydrate)
  // off the main event loop onto a worker thread with its OWN read-only index.db
  // handle + usearch read registry. Gated on concurrency > 0 — 0 keeps the pure
  // main-thread candidate-gen (pre-slice behaviour). A failed start degrades
  // cleanly: the pipeline's gate falls back to running the identical
  // `runCandidateGen` inline on main, so search is never failed by a worker fault.
  let searchWorkerPool: SearchWorkerPool | undefined;
  if (runtime.searchWorkerConcurrency > 0) {
    const rowReaders =
      runtime.rowReaderMaxThreads > 0
        ? new RowReaderPool({
            entry: resolveWorkerEntry(
              "./workers/row-reader-worker.ts",
              import.meta.url,
              "./workers/register-strip-types.mjs",
            ),
            indexDbPath,
            indexDbKeyHex: storageEncryption.indexDbKeyHex,
            maxThreads: runtime.rowReaderMaxThreads,
            headroom: () => spareMemory(memoryBudget),
            reserveBytes: graphAdmissionReserve(memoryBudget),
          })
        : undefined;
    const pool = new SearchWorkerPool({
      indexDbPath,
      indexDbKeyHex: storageEncryption.indexDbKeyHex,
      configDir,
      cacheSizeBytes: runtime.searchWorkerCacheSizeBytes,
      concurrency: runtime.searchWorkerConcurrency,
      maxInflightBeforeFallback: runtime.searchWorkerMaxInflight,
      filteredTimeoutMs: runtime.searchWorkerFilteredTimeoutMs,
      workerUrl: searchWorker.url,
      workerExecArgv: searchWorker.execArgv,
      // The workers read each query's temporal intent, so they, not the main
      // thread, build the date recognizer's models: one worker at a time, once
      // the gateway is serving (see `warmDateRecognizers` after `listen`).
      warmTemporalIntent: resolveTemporalConfig(searchConfig).enabled,
      // Alerts start once the service below has published an index.
      onLexicalIndexAlert: (alert, worker) =>
        lexicalIndexService?.report(alert, `search worker ${worker}`),
      lexicalDeltaMaxPostings,
      rowReaders,
    });
    searchWorkerPool = pool;
    searchPipeline.setSearchPool(pool);
    // Fire-and-forget: don't block gateway boot on the worker's read-handle open.
    // Until it reports ready the gate falls back to main; a hard start failure
    // disposes the pool so the gate stays on main permanently. A worker that
    // dies after the pool has started is the pool's own business — it respawns
    // it, backing off and giving up on a slot that keeps crashing.
    pool.start().catch(async (err) => {
      log.error(
        `search worker pool failed to start — candidate generation stays on the main thread: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      await pool.dispose().catch(() => {});
    });
  }

  // In-memory BM25 postings, built off-thread on shared memory and handed to the
  // main-thread fallback and every search worker. Until the first build lands,
  // and whenever one fails, BM25 ranks with FTS5.
  const lexicalIndexService =
    (config.search?.bm25?.memoryIndex ?? CONFIG_DEFAULTS.search.bm25.memoryIndex)
      ? new LexicalIndexService({
          build: (source) =>
            startLexicalIndexBuild({
              source,
              indexDbPath,
              indexDbKeyHex: storageEncryption.indexDbKeyHex,
              cacheSizeBytes: SEARCH_WARM_PAGE_CACHE_BYTES,
              backgroundWorkerNice: runtime.backgroundWorkerNice,
              workerUrl: lexicalIndexBuildWorker.url,
              workerExecArgv: lexicalIndexBuildWorker.execArgv,
            }),
          // seq is contiguous (AUTOINCREMENT under the single writer), so the
          // newest seq counts the changes since a build without scanning them.
          countChanges: (changeSeq) =>
            Math.max(
              0,
              (searchIndexDb
                .prepare<[], { seq: number | null }>(
                  "SELECT max(seq) AS seq FROM chunks_fts_changes",
                )
                .get()?.seq ?? 0) - changeSeq,
            ),
          publish: (data) => {
            searchPipeline.setLexicalRanker(
              new LexicalIndex(data, {
                maxDeltaPostings: lexicalDeltaMaxPostings,
                onAlert: (alert) => lexicalIndexService?.report(alert, "main thread"),
              }),
            );
            searchWorkerPool?.setLexicalIndex(data);
          },
          switchVersion: (version) => indexerLifecycle.switchLexicalIndex(version),
          activeVersion: () => activeLexicalRules(searchIndexDb)?.version ?? null,
        })
      : undefined;
  if (!lexicalIndexService) log.info("in-memory BM25 index disabled by config");

  // Per-process metrics + analytics DB are initialised here (earlier than
  // most other subsystems) so the agent harness — which constructs its
  // run_sql port over `analyticsDb` — has them available by the time the
  // agent block runs further down. Moving these here is purely an
  // ordering concern; the analytics writer queue still sees every
  // downstream sync write because nothing downstream of this point
  // writes before the agent block runs.
  const metrics = new MetricsRegistry();
  setBusyRetryRecorder((op) => metrics.recordBusyRetry(op));

  const processVitals = new ProcessVitalsCollector();
  processVitals.start();
  // Names every main-thread stall from a watchdog thread, and profiles the
  // main thread when stalls recur (see observability/stall-monitor.ts).
  const stallMonitor = new StallMonitor({
    settings: resolveStallSettings(config),
    workerEntry: resolveWorkerEntry(
      "./workers/stall-watchdog-worker.ts",
      import.meta.url,
      REGISTER_TSX,
    ),
    profileDir: join(configDir, "diagnostics", "stalls"),
    // The checkout root, which stored profile paths are relative to (in an npm
    // install, the node_modules directory the gateway is installed in).
    codeRoot: fileURLToPath(new URL("../../../", import.meta.url)),
    gcBetween: (startMs, endMs) => processVitals.gcBetween(startMs, endMs),
  });
  stallMonitor.start();
  // Agent sessions mark their own entry points — child-process output, tool
  // calls, event fan-out — through this, so their stalls are named too.
  setActivityMarker(withActivity);
  complete("search");
  phase("analytics");
  const analyticsDbPath = process.env.OMNESIS_ANALYTICS_DB_PATH ?? join(configDir, "analytics.db");
  const backupsDir = join(configDir, "backups");
  const exportsDir = join(configDir, "exports");
  // Full shutdown is assembled once every subsystem exists. Earlier failures
  // return to bootstrap's ownership fence and tracked-operation cleanup.
  let coordinatedShutdown: ((exitCode: number) => Promise<void>) | null = null;
  function requestShutdown(exitCode: number): void {
    if (coordinatedShutdown) {
      void coordinatedShutdown(exitCode);
      return;
    }
    boot.fail(new Error(`Fatal error before the gateway finished booting (exit code ${exitCode})`));
  }
  const analyticsDb = new AnalyticsDb(analyticsDbPath, {
    metrics,
    encryptionKeyHex: storageEncryption.analyticsDbKeyHex,
    maxInlineStreamRekeyRows: runtime.analyticsStreamRekeyMaxRows,
    memoryLimitMiB:
      runtime.analyticsMemoryLimitMb ?? defaultAnalyticsMemoryLimitMiB(memoryBudget.bytes),
    threads: runtime.analyticsThreads,
    // DuckDB keeps failing every statement once it has invalidated the store;
    // only reopening the file recovers, so exit non-zero and let the service
    // manager bring the gateway back.
    onFatal: () => requestShutdown(1),
  });
  await withActivity("startup.analytics", () => analyticsDb.open());
  complete("analytics");
  // A rekey changes temporal projection ids in DuckDB; the annotations linking
  // them live in SQLite and follow through the move ledger. Draining it at boot
  // finishes any rekey whose links a crash left behind.
  const temporalProjectionRelinker = createTemporalProjectionRelinker({
    ledger: analyticsDb,
    relink: (moves) => writeGate.relinkTemporalAnnotationProjections(moves),
    log: log.child("analytics"),
  });
  const relinkMovedTemporalProjections = (): void => {
    temporalProjectionRelinker.drain().catch((err: unknown) => {
      log.warn(
        `Temporal annotation relink failed; it retries at the next projection move or boot: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  };
  analyticsDb.onTemporalProjectionsMoved(relinkMovedTemporalProjections);
  relinkMovedTemporalProjections();
  // Cross-store search hydration: a hit whose source declares a
  // `boundDocument` carries its co-described analytics row when the request sets
  // `includeBoundRow`. Wired here (not at pipeline construction) because the
  // analytics DB initialises after the pipeline.
  searchPipeline.setBoundRowResolver(analyticsDb);

  // Online backup: SQLite stores are vacuumed on a worker thread;
  // the DuckDB analytics store is copied through the live pool (a second
  // DuckDB instance can't open the locked file). Serves /admin/backup*.
  const backupService = new BackupService({
    configDir,
    backupsDir,
    gatewayDbPath: DB_PATH,
    gatewayDbKeyHex: storageEncryption.mainDbKeyHex,
    indexDbPath,
    indexDbKeyHex: storageEncryption.indexDbKeyHex,
    // The canonical path rather than the one this boot settled on: a backup runs
    // long after startup has adopted any legacy journal, and taking the pure
    // function here keeps the backup service independent of boot ordering.
    watchDbPath: watchJournalPath(configDir),
    watchDbKeyHex: storageEncryption.watchDbKeyHex,
    ...(previewStore ? { previewDbPath, previewDbKeyHex: storageEncryption.previewDbKeyHex } : {}),
    analyticsDbPath,
    analyticsBackup: (dest) => analyticsDb.backupTo(dest),
    minFreeDiskBytes: () => resolveRuntimeSettings(configStore.get()).minFreeDiskMb * 1024 * 1024,
    preUpdateRetentionCount: () =>
      configStore.get().backupRetention?.preUpdateCount ?? DEFAULT_PRE_UPDATE_BACKUP_COUNT,
  });

  // Portable data export: documents stream to JSONL/CSV on a worker
  // thread; analytics tables are copied to CSV through the live DuckDB pool
  // (a second instance can't open the locked file). Serves /admin/export*.
  const exportService = new ExportService({
    configDir,
    exportsDir,
    gatewayDbPath: DB_PATH,
    gatewayDbKeyHex: storageEncryption.mainDbKeyHex,
    ...(previewStore ? { previewDbPath, previewDbKeyHex: storageEncryption.previewDbKeyHex } : {}),
    analyticsExport: (destDir, encryption) => analyticsDb.exportTablesToCsv(destDir, encryption),
  });

  /**
   * The filesystem half of chat-role readiness: whether a replay assignment's
   * fixture actually resolves. `resolveRoleBackend` builds the replay backend
   * eagerly and returns null when the path cannot be loaded, so a non-empty
   * string is not enough — a typo'd path has to read as not runnable here too.
   * Applies the resolver's own precedence: the env override wins over the
   * assignment, and both are read fresh so an edit takes effect without a
   * restart.
   */
  const chatRoleReadinessDeps: ChatRoleReadinessDeps = {
    hasReplayFixture: (fixture) => {
      const path = process.env.OMNESIS_AGENT_FIXTURE ?? fixture ?? "";
      if (path.length === 0) return false;
      try {
        return existsSync(path);
      } catch {
        return false;
      }
    },
  };

  const codexRuntimeService = new CodexRuntimeService({
    configDir,
    command: process.env.OMNESIS_CODEX_COMMAND,
    args: parseJsonStringArrayEnv("OMNESIS_CODEX_ARGS_JSON") ?? undefined,
    versionArgs: parseJsonStringArrayEnv("OMNESIS_CODEX_VERSION_ARGS_JSON") ?? undefined,
    interactivePoolSize:
      parseNonNegativeIntEnv("OMNESIS_CODEX_INTERACTIVE_POOL_SIZE") ??
      config.inference?.codex?.interactivePoolSize,
    backgroundPoolSize:
      parseNonNegativeIntEnv("OMNESIS_CODEX_BACKGROUND_POOL_SIZE") ??
      config.inference?.codex?.backgroundPoolSize,
    inferencePoolSize:
      parseNonNegativeIntEnv("OMNESIS_CODEX_INFERENCE_POOL_SIZE") ??
      config.inference?.codex?.inferencePoolSize,
    turnIdleTimeoutMs:
      parseNonNegativeIntEnv("OMNESIS_CODEX_TURN_IDLE_TIMEOUT_MS") ??
      config.inference?.codex?.turnIdleTimeoutMs,
    getSubagentDepthCap: () =>
      configStore.get().agent?.subagentDepthCap ?? CONFIG_DEFAULTS.agent.subagentDepthCap,
  });
  const codexCleanup = boot.ownCleanup({
    receipt: () => codexRuntimeService.cleanupFailure(),
    settle: () => codexRuntimeService.dispose(),
  });
  // The operator's own Claude Code CLI, run under its existing login.
  const claudeCodeService = new ClaudeCodeService({
    configDir,
    command: process.env.OMNESIS_CLAUDE_CODE_COMMAND,
    getSubagentDepthCap: () =>
      configStore.get().agent?.subagentDepthCap ?? CONFIG_DEFAULTS.agent.subagentDepthCap,
  });
  {
    void codexRuntimeService.refresh().catch((err) => {
      log.warn(
        `Codex model status refresh failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    void claudeCodeService.refresh().then((status) => {
      if (status.installed && status.status !== "ok" && status.reason) {
        log.info(`Claude Code is installed but not ready: ${status.reason}`);
      }
    });
  }

  // ─── Agent harness ─────────────────────────────────────────────────────────
  // The demo agent that runs inside the gateway. Configuration is resolved
  // in this order (most-specific wins): env vars → `agent` section in
  // `omnesis.json` → compiled defaults. The Anthropic key is read from
  // the same `<configDir>/anthropic-credentials.json` every other Anthropic-
  // backed role uses (managed on the portal's Models tab) — no separate secret.
  //
  // When the agent is *configured* but missing a prerequisite (e.g. backend
  // = "anthropic" without a key), we keep `agentService` undefined and pass
  // a human-readable `agentDisabledReason` to the route layer; the portal's
  // /agent view renders it as an actionable error pointing the user at the
  // Models tab.
  //
  // The replay fixture references documents via stable `$DOC_<externalId>`
  // and `$PERSON_<Name>` placeholders. At session-create time the backend
  // factory reads the gateway DB and resolves them to the actual UUIDs the
  // standard sync pipeline (collector + synth or real providers) assigned.
  // The gateway does NOT seed any data itself — every document and source
  // lands the normal way.

  const conversationsDir = join(configDir, "conversations");
  const conversationStore = new FsConversationStore(
    conversationsDir,
    (files, cutoffMs) => ioGate.conversationRetentionCandidates([...files], cutoffMs),
    (files, cutoffMs) => ioGate.conversationCleanupCandidates([...files], cutoffMs),
  );
  // Instructions, sweeps, chats and Brain transcripts an older build left in
  // plaintext are encrypted in the background on an installation that requires
  // it; serving never waits for it, and what it cannot protect it reports.
  const contentProtection = new ContentProtection(configDir, {
    minFreeDiskBytes: () => resolveRuntimeSettings(configStore.get()).minFreeDiskMb * 1024 * 1024,
    conversationsExclusive: (fn) => conversationStore.runExclusive(fn),
  });
  void contentProtection.start();
  boot.ownCleanup({ receipt: () => undefined, settle: () => contentProtection.stop() });
  const subscriptionsPolicyStore = new PrivacyPolicyStore(configDir, { db, writeGate });
  // Access grants may bind Answer to the Default policy as soon as the HTTP
  // server starts. Establish its first immutable revision before mounting any
  // route so overview, consent, token issuance, and invocation all observe the
  // same initialized authorization state on a fresh gateway.
  await withActivity("startup.privacyPolicy", () => subscriptionsPolicyStore.get());

  // Decision model — typed judgements (TypeSafe, a local or HTTP chat model read
  // through its token probabilities, or recorded replay). The Brain's worth gate
  // asks it whether an email is worth a background-agent run, and the mention
  // worth gate whether an email's date mentions belong in time queries; unset,
  // both gates are absent. Re-resolved per use, so assigning a model or pasting
  // a key from the portal takes effect without a restart.
  // Every client of a backend's decision API — the live model, verify, the
  // assignment check — comes from here, sharing each backend's
  // concurrency limit.
  const decisionClients = new DecisionClients({
    getDecisionEndpoint: (key) => inferenceRegistry.getDecisionEndpoint(key),
    readTypeSafeApiKey: () => resolveTypeSafeApiKey(configDir),
  });
  const decisionService = new DecisionService({
    health: inferenceRegistry.health,
    resolveAssignment: () => inferenceRegistry.resolve("decision"),
    readTypeSafeApiKey: () => resolveTypeSafeApiKey(configDir),
    getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
    getDecisionEndpoint: (key) => inferenceRegistry.getDecisionEndpoint(key),
    clients: decisionClients,
    defaultReplayFixture: () => process.env.OMNESIS_DECISION_FIXTURE || undefined,
  });

  // The mention worth gate hides date mentions from email judged not worth
  // recording — only while its setting is on and the decision model is ready.
  // Every time query asks, and resolving the model reads its key file, so the
  // answer is held for a few seconds.
  const MENTION_WORTH_GATE_ACTIVE_TTL_MS = 5_000;
  let mentionWorthGateActiveCache: { value: boolean; at: number } | null = null;
  const mentionWorthGateActive = (): boolean => {
    const now = Date.now();
    if (
      mentionWorthGateActiveCache &&
      now - mentionWorthGateActiveCache.at < MENTION_WORTH_GATE_ACTIVE_TTL_MS
    ) {
      return mentionWorthGateActiveCache.value;
    }
    const value =
      resolveDateEnrichmentSettings(configStore.get().enrichment).worthGate &&
      decisionService.get() !== null;
    mentionWorthGateActiveCache = { value, at: now };
    return value;
  };

  // The search pipeline's temporal lane reads event time through the same
  // temporal query the agents' `temporal_query` tool uses.
  searchPipeline.setTemporalIndex(
    new TemporalQueryService(db, analyticsDb, {
      hideUnworthyMentions: mentionWorthGateActive,
      // The store half of each window is read on the io worker.
      storeReads: ioGate,
    }),
    resolveDateEnrichmentSettings(config.enrichment).numericDateOrder,
  );

  // A synthetic replay moves the Brain and the owner's view of its calendar
  // together. Quotas, timeouts and installation bookkeeping use wall time.
  const briefsVirtualClock = resolveBriefsVirtualClock(process.env);
  if (briefsVirtualClock) {
    log.warn(
      "briefs VIRTUAL CLOCK enabled (OMNESIS_BRIEFS_VIRTUAL_CLOCK=1) — this gateway's briefs engine tells replay time, not wall time; never run a live instance this way",
    );
  }
  const agentLifecycle = new AgentLifecycle({
    brainClock: briefsVirtualClock ?? Date.now,
    inferenceRegistry,
    config,
    configStore,
    configDir,
    operatorInstructions,
    indexDb,
    wsEventHandler,
    log,
    db,
    searchPipeline,
    syncStatus,
    analyticsDb,
    writeGate,
    wsServer,
    conversationStore,
    privacyPolicyStore: subscriptionsPolicyStore,
    isApnsConfigured: () => pushTransport.isConfigured(),
    // Lazy for the same reason: the watch runtime is assembled further down, and
    // an install that runs without one answers null rather than throwing — the
    // agent's watch tools then say so instead of failing mid-turn.
    getWatchAuthoring: () => watchAuthoring ?? null,
    watchFirings: (watchId, limit) => watchV2EngineHandle?.firings(watchId, limit) ?? [],
    watchFiringCount: (watchId) => watchV2EngineHandle?.firingCount(watchId) ?? 0,
    // The agent's own pre-flight — the same closure the admin route uses, so the
    // two surfaces cannot answer a question about this install differently.
    // Assembled with the runtime, so this reads it rather than capturing it.
    watchPreflight: (watch, opts) =>
      watchPreflightHandle
        ? watchPreflightHandle(watch, opts)
        : Promise.resolve({
            outcome: "refused" as const,
            refusal: { reason: "no-runtime" as const },
          }),
    codexRuntimeService,
    claudeCodeService,
    // Read-worker gate — `lookup_people` runs its heavy assembly off the main
    // event loop (fires on nearly every agent turn).
    personLookupGate: ioGate,
    // `count_messages` walks every message document in its window off the main loop.
    messageCountGate: ioGate,
    mentionWorthGateActive,
    // `temporal_query` reads its window's store half off the main loop.
    temporalStoreReads: ioGate,
    sourceBrowseReads: ioGate,
    // The maintained pages a conversation opens with, judged off the main loop.
    knowledgeContextReads: ioGate,
    // The Privacy page's exchange pages read off the main loop.
    privacyExchangeReads: ioGate,
    scopeHistoryReads: ioGate,
    deleteDocumentIndexBatch: async (documentId, limit, sourceDeleted) => {
      return indexerLifecycle.deleteDocumentIndexBatch(documentId, limit, sourceDeleted);
    },
    notifyPrivacyApproval: (approvalId) => privacyApprovalNotifier.notify(approvalId),
    onPrivacyApprovalHeld: () => portalSignals.publish("answers"),
    onPrivacyEgressRecorded: () => portalSignals.publish("answers"),
    // Slow-answer push: an agent turn requested with `notifyAfterMs` that
    // outlives its budget delivers the finished answer over APNs.
    notifyAgentAnswer: (notification) =>
      sendAgentAnswerPush(
        {
          publisher: pushBroadcaster,
        },
        notification,
      ),
    // One banner per unread episode when the agent writes into a conversation
    // nobody was looking at. The decision is the read-state store's; this only
    // delivers it.
    notifyConversation: (notification) => conversationNotifier.notify(notification),
  });
  const retentionTranscripts = ownTranscriptStore(
    new FsCognitionTranscriptStore(cognitionTranscriptsDir(configDir)),
  );
  const historyCleanup = new HistoryCleanupService({
    db,
    writes: writeGate,
    adapters: {
      "brain-transcripts": transcriptCleanupAdapter(retentionTranscripts),
      conversations: conversationCleanupAdapter(conversationStore, agentLifecycle),
      backups: backupService.createCleanupAdapter(),
    },
  });
  const historyCleanupOwner = {
    close: () => historyCleanup.dispose(),
    cleanupFailure: () => undefined,
  };
  boot.ownCleanup(new OptionalServiceCleanup("Storage history cleanup", () => historyCleanupOwner));
  // Restore only the small set of unfinished ownership fences before any
  // AgentService can admit a resume; deletion remains background work.
  await withActivity("startup.historyCleanup", () => historyCleanup.initialize());
  phase("agent");
  const conversationCleanupOwner = {
    cleanupFailure: (): unknown => {
      // The shared store also retains failures from an earlier service instance.
      const failures = [
        conversationStore.cleanupFailure(),
        agentLifecycle.routeDeps.agentService?.cleanupFailure(),
      ];
      return (
        failures.find((failure) => {
          const receipt = ownedProcessCleanupReceipt(failure);
          return receipt !== undefined && !receipt.pending;
        }) ?? failures.find((failure) => ownedProcessCleanupReceipt(failure) !== undefined)
      );
    },
    close: async (): Promise<void> => {
      // Aborted turns can still publish their last transcript. Drain their
      // service before closing admission to the one store shared across swaps.
      await agentLifecycle.shutdown();
      await conversationStore.close();
    },
  };
  const conversationCleanup = new OptionalServiceCleanup(
    "Agent conversations",
    () => conversationCleanupOwner,
  );
  try {
    boot.signal.throwIfAborted();
    await withActivity("startup.agent", () => agentLifecycle.bootAgent());
  } finally {
    // The lifecycle may install its service asynchronously. Enroll only after
    // that operation settles, so partial cleanup cannot memoize an empty owner.
    boot.ownCleanup(conversationCleanup);
  }
  boot.signal.throwIfAborted();
  complete("agent");

  // metrics + analyticsDb were initialised earlier (see the block before
  // the agent harness setup) so the agent's run_sql port could be wired.
  // Routes/services downstream consume the same `metrics` and
  // `analyticsDb` references from that earlier site.

  // Resolve the embedding model from the inference registry. For HTTP
  // backends the model name is auto-discovered by startIndexer()'s probe;
  // the boot-time resolve may return an empty model (probe hasn't run).
  // We mark HTTP backends as present so /index/stats doesn't flash
  // "model-missing" during the startup window before startIndexer runs.
  const bootEmbedResolved = inferenceRegistry.resolve("embedder");
  const embeddingModelName =
    bootEmbedResolved.kind === "local"
      ? (bootEmbedResolved.catalogEntry?.filename ?? bootEmbedResolved.catalogId)
      : bootEmbedResolved.kind === "http"
        ? bootEmbedResolved.model || "(discovering...)"
        : "(none)";
  const embeddingModelPath =
    bootEmbedResolved.kind === "local"
      ? bootEmbedResolved.modelPath
      : bootEmbedResolved.kind === "http"
        ? `(http: ${bootEmbedResolved.url})`
        : join(MODELS_DIR, "(none)");
  const embeddingModelPresent =
    bootEmbedResolved.kind === "http" ||
    (bootEmbedResolved.kind === "local" && bootEmbedResolved.available);

  setInterval(() => {
    metrics.recordWriterQueueDepth(
      scheduler.pendingCount(),
      scheduler.queueDepthByPriority(),
      scheduler.queueDepthByOp(),
    );
  }, 1_000).unref();

  // Token-usage flush buffer. Server.ts middleware calls
  // `tokenUsageBuffer.note(tokenId, deviceId)` on every authenticated
  // request; the periodic `auth.flushTokenUsage` task drains the buffer
  // every 5s into one writer call per pending token. Replaces the
  // bespoke `lastTokenBeacon` Map + fire-and-forget that lived inline.
  const tokenUsageBuffer = createTokenUsageBuffer();
  const principalCredentialUsageBuffer = createPrincipalCredentialUsageBuffer();

  // Only the search pipeline's attached query embedder is a semantic capability;
  // a lexical-only indexer worker has none. Returning null is the contract every
  // caller expects: a watch's recall arm scores nothing and is retried on the
  // next pass rather than nominating the whole corpus.
  const getSemanticEmbedder = (): { embedQuery(text: string): Promise<number[]> } | null => {
    const embedder = searchPipeline.queryEmbedder();
    return embedder
      ? {
          embedQuery: async (text: string): Promise<number[]> => {
            const vec = await embedder.embedQuery(text);
            return Array.from(vec as Float32Array | number[]);
          },
        }
      : null;
  };

  // Advanced by the credential route, the same supported mutation path that
  // refreshes the Anthropic catalog and agent. This keeps secret-file I/O out of
  // every Watch judgement while still retiring a provider after key rotation.
  let watchJudgeAnthropicCredentialRevision = 0;
  const watchJudgeCompleterKey = watchCompleterKeyResolver({
    revision: () => `${inferenceRegistry.revision()}:${watchJudgeAnthropicCredentialRevision}`,
    resolve: () => inferenceRegistry.resolve("watch-judge"),
    credentialIdentity: (resolved) =>
      resolved.kind === "http"
        ? inferenceRegistry.getBackendApiKey(resolved.backendKey)
        : resolved.kind === "anthropic"
          ? String(watchJudgeAnthropicCredentialRevision)
          : undefined,
  });

  const watchJudgeReadiness = (): { loadable: boolean; reason: string | null } => {
    const resolved = inferenceRegistry.resolve("watch-judge");
    switch (resolved.kind) {
      case "local":
      case "http":
        return {
          loadable: resolved.available,
          reason: resolved.available
            ? null
            : (resolved.reason ?? "The assigned model is unavailable"),
        };
      case "anthropic":
        return {
          loadable: resolved.available && resolved.allowRemoteInference,
          reason:
            resolved.available && resolved.allowRemoteInference
              ? null
              : (resolved.reason ?? "The assigned Anthropic model is unavailable"),
        };
      case "disabled":
        return { loadable: false, reason: "No model is assigned to watch-judge" };
      case "unresolved":
        return { loadable: false, reason: resolved.reason };
      case "replay":
        return { loadable: false, reason: "Replay cannot serve single-shot Watch completions" };
      case "codex":
        return {
          loadable: resolved.available && resolved.allowRemoteInference,
          reason:
            resolved.available && resolved.allowRemoteInference
              ? null
              : (resolved.reason ?? "The assigned Codex model is unavailable"),
        };
      case "claude-code":
        return {
          loadable: resolved.available && resolved.allowRemoteInference,
          reason:
            resolved.available && resolved.allowRemoteInference
              ? null
              : (resolved.reason ?? "The assigned Claude Code model is unavailable"),
        };
      case "typesafe":
        return { loadable: false, reason: "TypeSafe cannot serve single-shot Watch completions" };
      case "decision":
        return {
          loadable: false,
          reason: "A decision model cannot serve single-shot Watch completions",
        };
      default:
        return assertNever(resolved);
    }
  };

  // A Brain override never affects owner-triggered turns.
  // Owner-triggered Tell Omnesis turns use the interactive Agent assignment.
  const resolveBackgroundAgentBackend = backgroundAgentBackendResolver({
    inferenceRegistry,
    configDir,
    db,
    getMaxToolIterations: () => configStore.get().agent?.maxToolIterations,
    log,
    codexRuntimeService,
    claudeCodeService,
  });
  // Resolve fresh for each bounded Tell Omnesis runtime. Preserve existing model
  // assignments without using a Brain override for an owner request.
  const resolveOwnerAgentBackend = () =>
    resolveRoleBackend("agent", {
      inferenceRegistry,
      configDir,
      db,
      maxToolIterations: configStore.get().agent?.maxToolIterations,
      log,
      codexRuntimeService,
      claudeCodeService,
    });
  const resolveWatchCompilerBackend = () => {
    if (!labFeatureEnabled(db, "watches")) return null;
    return resolveRoleBackend("watch-compiler", {
      inferenceRegistry,
      configDir,
      db,
      maxToolIterations: configStore.get().agent?.maxToolIterations,
      log,
      codexRuntimeService,
      claudeCodeService,
    });
  };
  /**
   * The one way a watch reaches a phone. Holds the live APNs client so a
   * `gateway.apns` change takes without a restart, and hands out the current
   * fan-out runner rather than letting anything keep one.
   */
  const pushTransport = new PushTransport(pushBroadcaster);

  // ── Background-jobs registry ─────────────────────────────────────────
  // Created up front so the HTTP /admin/background-jobs endpoint has a
  // reference at server construction time. Individual jobs are
  // registered into this same instance later as the Scheduler tasks
  // (and indexer worker proxy) come online; the endpoint observes
  // whatever is registered when it is asked.
  const backgroundJobs = new BackgroundJobsRegistry({
    log: log.child("background-jobs"),
  });

  // The mention worth gate judges the documents date extraction queues; each
  // extraction tick that stores documents kicks it.
  const mentionWorthGate = bootMentionWorthGate({
    scheduler,
    backgroundJobs,
    ioGate,
    writeGate,
    getSettings: () => {
      const settings = resolveDateEnrichmentSettings(configStore.get().enrichment);
      return { ...settings, enabled: settings.enabled && storageCanGrow() };
    },
    getDecision: () => decisionService.get(),
    recordSpend: (modelId, inputTokens) =>
      recordDecisionSpend(
        writeGate,
        cognitionSpendDay(Date.now()),
        MENTION_WORTH_GATE_SPEND_MECHANISM,
        modelId,
        inputTokens,
      ),
    countPending: () => countPendingMentionJudgements(db),
    active: () => storageCanGrow() && mentionWorthGateActive(),
    log: log.child("enrichment:mention-worth-gate"),
  });
  // Turning the gate on, assigning a decision model or moving the threshold
  // kicks the gate, so an idle gate does not wait out its idle period before
  // judging or re-sorting.
  configStore.onChange((before, after) => {
    const inputs = (c: OmnesisConfig) =>
      JSON.stringify([
        c.enrichment?.dates?.worthGate,
        c.enrichment?.dates?.worthThreshold,
        c.inference?.assignments?.decision,
      ]);
    if (inputs(before) !== inputs(after)) mentionWorthGate.kick();
  });

  // Date-enrichment pass: extract dates from every document, resolved against
  // the document's own date. Registered always but self-gates each tick on the
  // enrichment.dates.enabled knob; the io→cpu→writer split keeps it off every
  // user-serving lane. `kick` nudges it when new docs land (wired into
  // onDocumentsUpserted below).
  const dateEnrichment = bootDateEnrichment({
    scheduler,
    backgroundJobs,
    ioGate,
    cpuGate,
    writeGate,
    getSettings: () => {
      const settings = resolveDateEnrichmentSettings(configStore.get().enrichment);
      return { ...settings, enabled: settings.enabled && storageCanGrow() };
    },
    countPending: () => countPendingDateExtraction(db),
    onApplied: mentionWorthGate.kick,
    // A notes day holding a voice note still being transcribed is read once the
    // gateway's transcript lands, within the configured wait.
    contentPending: (docIds, maxWaitMs) =>
      documentsAwaitingTranscription(db, docIds, {
        queuedAfter: new Date(Date.now() - maxWaitMs).toISOString(),
      }),
    log: log.child("enrichment:dates"),
  });

  // Indexer lifecycle (boot / embed-swap / shutdown) — see
  // ./indexer/indexer-lifecycle.ts. Constructed after its collaborators (the
  // background-jobs registry above, plus inferenceRegistry / configStore /
  // indexerStatus / searchPipeline / runtime / initialProbe) and above every
  // consumer that reaches the live proxy / model-info snapshot through a lazy
  // thunk.
  // Cognition-spend recorder for the single-shot completion lanes (currently
  // token-identity classification). Only HTTP-backed completers report usage —
  // local GGUF completers stay unwrapped (withSpendRecording is then identity).
  const recordCompleterSpend =
    (mechanism: string) =>
    (sample: { modelId: string; promptTokens: number; completionTokens: number }): void => {
      writeGate
        .recordCognitionSpend(cognitionSpendDay(Date.now()), mechanism, sample.modelId, {
          promptTokens: sample.promptTokens,
          completionTokens: sample.completionTokens,
        })
        .catch((err) => {
          log.warn(
            `Failed to record ${mechanism} spend: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    };

  const indexerLifecycle: IndexerLifecycle = new IndexerLifecycle({
    completeFilterIndexQueue: (entries) => writeGate.completeFilterIndexQueue(entries),
    inferenceRegistry,
    configStore,
    indexerStatus,
    searchPipeline,
    backgroundJobs,
    runtime,
    initialProbe,
    getStoragePressure: () =>
      storagePressureHandle?.snapshot() ?? {
        state: "unknown",
        reasons: ["measurement"],
        measuredAt: null,
        usageBytes: null,
        volumes: [],
        policy: resolveStoragePolicy(configStore.get().gateway?.storage, runtime.minFreeDiskMb),
        validUntil: 0,
      },
    log,
    gatewayDbPath: DB_PATH,
    gatewayDbKeyHex: storageEncryption.mainDbKeyHex,
    indexDbPath,
    indexDbKeyHex: storageEncryption.indexDbKeyHex,
    indexDb,
    configDir,
    memoryBudget,
    isUserActive: () => scheduler.isAdmissionPaused(),
    initialModelInfo: {
      name: embeddingModelName,
      path: embeddingModelPath,
      present: embeddingModelPresent,
      modelsDir: MODELS_DIR,
    },
  });
  // A keyword-index rebuild that holds every chunk is switched in once its
  // in-memory index is ready (see LexicalIndexService.prepareSwitch); with the
  // in-memory index disabled, it is switched in at once.
  indexerLifecycle.onLexicalBackfilled = (version) => {
    if (lexicalIndexService) {
      void lexicalIndexService.prepareSwitch(version);
      return;
    }
    indexerLifecycle.switchLexicalIndex(version).then(
      (switched) => {
        if (switched) log.info(`keyword index switched to version ${version}`);
      },
      (err: unknown) =>
        log.warn(
          `keyword index switch to version ${version} failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
    );
  };

  // ── Model manager ────────────────────────────────────────────────────
  // Owns the catalog/manifest/download surface for installable models.
  // Activation is a config write — the configStore.onChange listener below
  // picks up the change and orchestrates the runtime swap (a
  // wipe-and-reindex for the embedder; a hot swap for the rest).
  const lastModelProgressBroadcastAt = new Map<string, number>();
  const modelManager = new ModelManager({
    realtimeCallingEnabled: () => labFeatureEnabled(db, "realtimeCalling"),
    watchesEnabled: () => labFeatureEnabled(db, "watches"),
    imageUnderstandingEnabled: imageUnderstanding,
    assertStorageCanGrow: (additionalBytes) => {
      if (!storagePressureHandle)
        throw new InsufficientStorageError(
          "Storage measurement is still starting. Open Settings → Storage.",
        );
      const policy = storagePressureHandle.snapshot().policy;
      assertStorageVolumeGrowth(MODELS_DIR, policy, additionalBytes, storageRoot.probeModelVolume);
      storagePressureHandle.assertCanGrow(additionalBytes);
    },
    modelsDir: MODELS_DIR,
    configDir,
    catalog: () => anthropicCatalogService.catalog(),
    onBroadcast: (event) => {
      // Progress events fire on every chunk; throttle to ~4Hz over the
      // bus so the portal/CLI render smoothly without flooding.
      if (event.kind === "progress") {
        const last = lastModelProgressBroadcastAt.get(event.downloadId) ?? 0;
        const now = Date.now();
        if (now - last < 250) return;
        lastModelProgressBroadcastAt.set(event.downloadId, now);
      } else if (
        event.kind === "completed" ||
        event.kind === "failed" ||
        event.kind === "cancelled"
      ) {
        lastModelProgressBroadcastAt.delete(event.downloadId);
      }
      wsServer.broadcast(makeEvent(`model.download.${event.kind}`, event));
      localModelSetup?.onDownloadEvent(event);

      // If the model that just finished installing is the currently
      // configured embed model, refresh the cached presence flag and
      // bootstrap the indexer worker if startIndexer() bailed at startup
      // because the file was missing. Without this the user has to
      // restart the gateway after every first-time install.
      if (event.kind === "completed") {
        // Re-resolve the embedder assignment from the live registry to
        // see if the just-installed model is the currently configured one.
        inferenceRegistry.loadConfig(configStore.get());
        const liveEmbed = inferenceRegistry.resolve("embedder");
        const activeEmbedId = liveEmbed.kind === "local" ? liveEmbed.catalogId : undefined;
        if (activeEmbedId && event.modelId === activeEmbedId) {
          indexerLifecycle.modelInfo.present = existsSync(indexerLifecycle.modelInfo.path);
          // Serialize promotion even when the lexical worker is still booting.
          // Calling startIndexer directly could create a second index.db writer.
          indexerLifecycle.resumeAfterModelInstall().catch((err) => {
            log.error(
              `Indexer auto-bootstrap after install failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
        }
      }
    },
  });
  // The desktop app's library sets up a private model, sized to this
  // computer, for each kind of work that can run on it and that the owner
  // never assigned. A failed or interrupted download is retried by the next
  // pass and resumes from its partial file.
  const localModelSetup = runsInManagedRuntime()
    ? new LocalModelSetup({
        assignment: (role) => configStore.get().inference?.assignments?.[role],
        assignIfUnassigned: async (role, value) => {
          let saved = false;
          const res = await configStore.update((current) => {
            if (current.inference?.assignments?.[role] !== undefined) return current;
            saved = true;
            return {
              ...current,
              inference: {
                ...current.inference,
                assignments: { ...current.inference?.assignments, [role]: value },
              },
            };
          });
          return res.ok && saved;
        },
        resources: () => {
          const disk = storageRoot.probeModelVolume(MODELS_DIR);
          return {
            totalMemoryBytes: totalmem(),
            freeDiskBytes: Number(disk.bavail) * Number(disk.bsize),
            appleSilicon: process.platform === "darwin" && process.arch === "arm64",
          };
        },
        catalog: () => anthropicCatalogService.catalog(),
        isInstalled: (id) => modelManager.isInstalled(id),
        isDownloading: (id) => modelManager.isDownloading(id),
        install: (id) => void modelManager.install(id),
        nativeOcr: availableNativeOcr,
        runtimeAvailable: async (role) => role !== "transcriber" || whisperDepsAvailable(),
      })
    : undefined;
  phase("models");
  const resumingModels = localModelSetup?.plannedModelIds() ?? new Set<string>();
  await modelManager.reconcileOnStartup({ keepPartial: (id) => resumingModels.has(id) });
  complete("models");
  phase("services");

  // Per-capability model history for the picker's "Recently used" section.
  // A sidecar file next to the config (not in it), fed by the configStore
  // change hook below — recording never writes the config, so it can't loop.
  const modelHistory = new ModelHistoryStore({
    filePath: join(configDir, "model-history.json"),
  });
  modelHistory.load();

  // TLS bundle. Always serve HTTPS — auto-generated self-signed cert by default,
  // or user-provided via OMNESIS_TLS_CERT / OMNESIS_TLS_KEY. iOS pins the
  // SHA-256 fingerprint baked into the V3 QR pairing payload (TOFU); CLIs and
  // the desktop collector get the cert via standard OS trust (operator can
  // trust the cached cert manually) or the env-override path.
  const tlsBundle = boot.tls;
  log.info(
    `TLS enabled (${tlsBundle.source}); cert SHA-256 fingerprint=${tlsBundle.fingerprintSha256}`,
  );
  if (tlsBundle.source === "auto-generated") {
    // Self-signed: at the gateway's own port the portal shows a one-time
    // browser warning and the browser-capture extension can't connect. An
    // address published some other way has its own certificate, so this names
    // the retrofit without claiming it is needed.
    log.info(
      "Serving a self-signed certificate on the gateway's own port, where browsers show a warning. Nothing to do if you open Omnesis at another address, such as its Omnesis address or one Tailscale publishes; otherwise `omnesis tls provision` gets a certificate browsers trust (Tailscale or mkcert).",
    );
  }

  // The served certificate over its lifetime: expiry diagnostics, renewal of
  // the material Omnesis minted, and activation in this process through the
  // bootstrap listener's secure context. Refuse activation after ingress closes.
  const activeServer = boot.listener.server;
  // A container has no `tailscale` or `mkcert`, and behind a Docker bridge sees
  // only its own network: the host's names reach it in OMNESIS_TLS_EXTRA_NAMES.
  const inContainer = existsSync("/.dockerenv");
  const tlsExtraHosts = tlsExtraHostNames(process.env.OMNESIS_TLS_EXTRA_NAMES);
  const addressedHosts = () =>
    partitionAddressedHosts({
      gatewayUrl: process.env.OMNESIS_GATEWAY_URL,
      publicBaseUrl: publicAddress.baseUrl(),
      trustOrigins: [
        ...runtime.pairingSystemTrustOrigins,
        ...(configStore.get().gateway?.pairingSystemTrustOrigins ?? []),
      ],
      proxyTrusted: reverseProxyTrusted(),
      gatewayPort: PORT,
    });
  let acmeController: Awaited<ReturnType<typeof createGatewayAcmeController>>;
  const acmeCleanup = new OptionalServiceCleanup("Public ACME", () => acmeController);
  const publicSni = new GatewayPublicSni();
  // Serves the public name only once a certificate for it is activated; every other name keeps
  // the default context, as without a callback.
  boot.listener.setSniCallback(publicSni.callback);
  let cloudTunnel: ReturnType<typeof startGatewayCloudTunnel>;
  const tunnelCleanup = boot.ownCleanup(
    new OptionalServiceCleanup("Cloud relay tunnel", () => cloudTunnel),
  );
  let cloudListenPort = 0;
  const tlsLifecycle = new TlsLifecycleService({
    configDir,
    initial: { cert: tlsBundle.cert, key: tlsBundle.key },
    activate: (material) => {
      if (!activeServer.listening) throw new Error("the HTTPS server is not listening");
      activeServer.setSecureContext(material);
    },
    materialPaths: () => currentTlsMaterialPaths(configDir, process.env, dotEnvKeysAtBoot),
    requiredHosts: () => addressedHosts().required,
    proxiedHosts: () => addressedHosts().proxied,
    minter: createHostMinter({
      selfSigned: (signal) =>
        generateSelfSigned({ extraNames: process.env.OMNESIS_TLS_EXTRA_NAMES, signal }),
    }),
    settings: () => ({
      autoRenew: configStore.get().gateway?.tls?.autoRenew ?? CONFIG_DEFAULTS.gateway.tls.autoRenew,
      renewBeforeDays:
        configStore.get().gateway?.tls?.renewBeforeDays ??
        CONFIG_DEFAULTS.gateway.tls.renewBeforeDays,
    }),
    // Those tiers renew on the host.
    inContainer,
    onRotation: (fingerprintSha256) => {
      advertiser?.setFingerprint(fingerprintSha256);
      desktopLan?.setFingerprint(fingerprintSha256);
      void tailscaleEmbed?.refreshGatewayCertificate().catch((error: unknown) => {
        log.warn(
          `Embedded Tailscale certificate refresh failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    },
  });

  const tlsCleanup = boot.ownCleanup({
    receipt: () => tlsLifecycle.cleanupFailure(),
    settle: () => tlsLifecycle.close(),
  });

  let cloudRelayManagement: GatewayCloudRelayManagement | undefined;
  const relayCleanup = new OptionalServiceCleanup("Cloud relay", () => cloudRelayManagement);
  /** The Omnesis relay origin agents reach this gateway by, once it has one. */
  const relayPublicOrigin = (): string | undefined =>
    cloudRelayManagement?.publicOrigin() ??
    (process.env.OMNESIS_CLOUD_RELAY_GATEWAY_ORIGIN ? publicGatewayOrigin(process.env) : undefined);
  /** The key a device sees when it reaches this gateway through the relay. */
  const cloudPublicSpkiFingerprint = (): string | undefined =>
    cloudRelayManagement?.managesPublicCertificate()
      ? cloudRelayManagement.spkiFingerprintSha256()
      : process.env.OMNESIS_ACME_DIRECTORY_URL
        ? acmeController?.spkiFingerprintSha256()
        : tlsLifecycle.spkiFingerprintSha256();
  let cloudRelayInitializationFailed = false;
  try {
    boot.signal.throwIfAborted();
    // Reads what this gateway saved, if anything; it reaches the relay only once a saved
    // configuration starts below or the owner connects from the portal.
    cloudRelayManagement = await GatewayCloudRelayManagement.open({
      configDir,
      env: process.env,
      gatewayUrl: () => `https://localhost:${cloudListenPort}`,
      googleCallbackOrigins: () => {
        const hostNetwork = inContainer ? readHostNetwork(configDir) : null;
        return {
          origins: [
            publicAddress.baseUrl(),
            cloudRelayManagement?.publicOrigin(),
            ...publicAddress.mcpResourceUrls().map((value) => new URL(value).origin),
          ],
          localNames: ["localhost", osHostname(), `${osHostname()}.local`, ...tlsExtraHosts],
          port: hostNetwork?.port ?? cloudListenPort,
          ...(hostNetwork
            ? {
                localAddresses: hostNetwork.identities
                  .filter((value) => value.kind === "lan")
                  .map((value) => value.address),
              }
            : {}),
          certificates: [new X509Certificate(tlsBundle.cert)],
        };
      },
      directCertificateCoversHostname: (hostname) => tlsLifecycle.coversHostname(hostname),
      publicSpkiFingerprint: cloudPublicSpkiFingerprint,
      onIncidentHold: () => void certificateIncidentNotifier.notify(),
      activate: async (material, signal) => {
        signal.throwIfAborted();
        publicSni.activate(material);
      },
      stopLegacy: async () => {
        await closeOptionalServices([tunnelCleanup, acmeCleanup]);
        cloudTunnel = undefined;
        acmeController = undefined;
      },
      directIdentity: () => {
        const value = tlsLifecycle.snapshot();
        return {
          id: "direct",
          names: value.served.names,
          label: value.ownership,
          kind:
            value.ownership === "self-signed"
              ? "self-signed"
              : value.ownership === "mkcert"
                ? "local-ca"
                : value.ownership === "tailscale"
                  ? "public-ca"
                  : "external",
          state:
            value.served.state === "valid"
              ? "valid"
              : value.served.state === "expiring"
                ? "expiring"
                : value.served.state === "expired"
                  ? "expired"
                  : "failed",
          expiresAt: value.served.notAfter ?? undefined,
          pinPolicy: "existing-device-policy",
        };
      },
    });
  } catch (error) {
    cloudRelayInitializationFailed = true;
    if (boot.signal.aborted) {
      relayCleanup.captureFailure(error);
      throw error;
    }
    if (relayCleanup.captureFailure(error))
      log.error("Cloud relay startup cleanup is unconfirmed; public relay startup is disabled");
    else
      log.warn(
        "Optional cloud relay management configuration is invalid; direct gateway access remains available",
      );
  } finally {
    boot.ownCleanup(relayCleanup);
  }
  boot.signal.throwIfAborted();

  // Speech-to-text service. Lazily loads the assigned transcriber (a local
  // Whisper model or an HTTP transcription backend) on first use and self-heals
  // when the assignment changes. Resolves through the same InferenceRegistry as
  // every other capability; HTTP backends get their bearer token from it.
  const transcriptionVocabularyService = new TranscriptionVocabularyService({
    ioGate,
    getSettings: () => resolveVocabularySettings(configStore.get()),
  });
  const transcribeService = new TranscribeService({
    resolveAssignment: () => inferenceRegistry.resolve("transcriber"),
    deps: {
      health: inferenceRegistry.health,
      getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
    },
    vocabulary: {
      enabled: () => transcriptionVocabularyService.enabled(),
      getDictionary: (context) => transcriptionVocabularyService.getDictionary(context),
      maxPromptTokens: () => transcriptionVocabularyService.maxPromptTokens(),
    },
  });
  const transcriberCleanup = boot.ownCleanup(
    new OptionalServiceCleanup("Transcriber", () => transcribeService),
  );
  // Start the local Whisper runtime probe now, off the boot path, so the first
  // `/status` poll already knows whether dictation can run.
  transcribeService.readiness();
  const inferenceOverviewWithRuntimes = () => {
    const overview = inferenceRegistry.getOverview();
    return {
      ...overview,
      assignments: {
        ...overview.assignments,
        transcriber: withTranscriberReadiness(
          overview.assignments.transcriber,
          transcribeService.readiness(),
        ),
      },
      codex: codexRuntimeService.snapshot(),
      claudeCode: claudeCodeService.snapshot(),
    };
  };

  // OCR service. Like the transcriber it resolves through the InferenceRegistry
  // and self-heals on assignment change. HTTP vision backends get their bearer
  // token from the registry (which owns the keys); the `gguf` runtime reads its
  // model/projector paths from the live config's `inference.ocr.gguf` block.
  const ocrService = new OcrService({
    resolveAssignment: () => inferenceRegistry.resolve("ocr"),
    deps: {
      health: inferenceRegistry.health,
      codexRuntimeService,
      claudeCodeService,
      getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
      getGgufConfig: () => configStore.get().inference?.ocr?.gguf,
      getPageConcurrency: () => configStore.get().inference?.ocr?.pageConcurrency,
      getRequestTimeoutSeconds: () => configStore.get().inference?.ocr?.requestTimeoutSeconds,
    },
  });

  const previewWorkerData = {
    path: previewDbPath,
    backgroundWorkerNice: runtime.backgroundWorkerNice,
    ...(storageEncryption.previewDbKeyHex ? { keyHex: storageEncryption.previewDbKeyHex } : {}),
  };
  // Image search: embeds the kept previews and finds those a query describes.
  const imageSearch = previewStore
    ? new ImageSearchService({
        store: previewStore,
        client: createImageIndexClient(previewWorkerData),
        resolveAssigned: () => inferenceRegistry.resolve("image-embedder"),
        resolveValue: (value) => inferenceRegistry.resolveValue("image-embedder", value),
        getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
        health: inferenceRegistry.health,
        assertDiskSpace: () => storagePressure.assertCanGrow(),
      })
    : undefined;
  if (imageSearch) searchPipeline.setImageSearch(imageSearch);

  // Links documents that keep the same picture.
  const samePictures = previewStore
    ? new SamePictureService({
        store: previewStore,
        client: createSamePictureClient(previewWorkerData),
        writeGate,
        picturesAmong: (ids) => ioGate.listPictureDocumentsAmong(ids),
        enabled: imageUnderstanding,
        assertDiskSpace: () => storagePressure.assertCanGrow(),
      })
    : undefined;

  // Image descriptions: has the assigned model describe the kept pictures.
  const loadImageCaptioner = (
    resolved: ResolvedAssignment,
    opts: { timeoutMs: number; health?: InferenceHealth },
  ) => {
    const provider = loadCompletionFromResolved(resolved, {
      ...opts,
      configDir,
      codexRuntimeService,
      claudeCodeService,
      getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
    });
    return provider
      ? withSpendRecording(provider, recordCompleterSpend(IMAGE_CAPTIONS_SPEND_MECHANISM))
      : null;
  };
  const imageCaptions = previewStore
    ? new ImageCaptionService({
        db,
        store: previewStore,
        client: createCaptionStateClient(previewWorkerData),
        writeGate,
        resolveAssigned: () => inferenceRegistry.resolve("image-captioner"),
        shown: imageUnderstanding,
        assignmentValue: () => inferenceRegistry.assignmentValue("image-captioner") ?? null,
        // A local vision model on a small machine can take minutes over one picture.
        load: (resolved) =>
          loadImageCaptioner(resolved, {
            timeoutMs: CAPTION_TIMEOUT_MS,
            health: inferenceRegistry.health,
          }),
        getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
        describeExisting: () =>
          configStore.get().inference?.imageCaptions?.describeExisting ?? true,
        describes: (sourceId) =>
          resolveSourceSettings(configStore.get(), sourceId).describePictures !== false,
        assertDiskSpace: () => storagePressure.assertCanGrow(),
      })
    : undefined;

  // Entailment verifier — the annotation write gate's entailment firewall.
  // Resolves through the InferenceRegistry and self-heals on assignment change
  // like the transcriber/OCR services. Without a usable override or Agent the
  // gate stays absent. Every verifier call's token usage is folded into
  // `cognition_spend` under the `entailment-gate` mechanism via the write gate.
  const entailmentService = new EntailmentVerifierService({
    resolveAssignment: () => inferenceRegistry.resolve("entailment-verifier"),
    deps: {
      health: inferenceRegistry.health,
      configDir,
      codexRuntimeService,
      claudeCodeService,
      getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
      getPromptStyle: () => configStore.get().inference?.entailment?.promptStyle ?? "judge",
      recordUsage: (u) => {
        writeGate
          .recordCognitionSpend(
            cognitionSpendDay(Date.now()),
            ENTAILMENT_GATE_SPEND_MECHANISM,
            u.modelId,
            {
              promptTokens: u.promptTokens,
              completionTokens: u.completionTokens,
              ...(u.cacheReadTokens !== undefined ? { cacheReadTokens: u.cacheReadTokens } : {}),
              ...(u.cacheCreationTokens !== undefined
                ? { cacheCreationTokens: u.cacheCreationTokens }
                : {}),
            },
          )
          .catch((err) => {
            log.warn(
              `Failed to record entailment-gate spend: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
      },
    },
  });

  // Live-run registry shared between the Brain drainer (marks runs
  // around execution) and the /admin/brain runs surface (reads it) —
  // constructed here because the server mounts before bootBriefs runs.
  const cognitionActivity = new CognitionRunActivity();

  // The sweep set — system definitions layered with the operator's files under
  // `<configDir>/sweeps`. Constructed here because the HTTP surface mounts
  // before bootBriefs runs and both read the same list.
  const sweepService = new SweepService({
    configDir,
    getScheduleContext: () => {
      const brain = resolveBrainSettings(configStore.get().brain);
      return {
        dailyRunHour: brain.dailyRunHour,
        digestEnabled: brain.digest.enabled,
        digestHour: brain.digest.hour,
        digestGraceMinutes: brain.digest.graceMinutes,
      };
    },
    log: log.child("sweeps"),
  });

  // Omnesis Notes runtime. Booted inside createServer (it
  // needs DocumentService.ingest); held here for the shutdown sequence —
  // flushAll() then dispose(), beside the omnesis-chat runtime's teardown.
  let omnesisNotesRuntime:
    import("./sources/omnesis-notes/index.js").OmnesisNotesRuntime | undefined;
  let shareService: import("./shares/service.js").ShareService | undefined;
  let voiceNoteService: import("./voice-notes/index.js").VoiceNoteService | undefined;
  let recordingService: import("./recordings/index.js").RecordingTranscriptionService | undefined;
  // Preparation follows current reviewed choices; paused restoration never loads voice models.
  const voiceSeparatorSource = createVoiceSeparatorSource({
    policy: () => ({
      mode: configStore.get().inference?.recordings?.speakers ?? "off",
      enabled: experimentalEnabled(),
      reviewRequired: configStore.get().inference?.recordings?.restoreReviewRequired === true,
    }),
    modelsDir: MODELS_DIR,
  });
  const stopVoicePolicy = bindVoiceSeparatorPolicy(configStore, voiceSeparatorSource);
  let agentConversationsRuntime:
    import("./sources/agent-conversations/index.js").AgentConversationsRuntime | undefined;
  // Held for the delivery loop below (policy review and operator-watch
  // re-approval passes) and for the agent's watch port, which authors operator
  // watches through it.
  let subscriptionService: import("./subscriptions/service.js").SubscriptionService | undefined;
  let statusCacheRuntime: import("./http/services/StatusCache.js").StatusCache | undefined;
  let mcpHttpRuntime: import("./http/routes/mcp-streamable.js").McpHttpRuntime | undefined;

  // The watch journal and the runtime over it.
  //
  // Settle the journal's path before anything opens it: an install from before
  // the engine was renamed still has the file under the old name, and adopting
  // it means folding its write-ahead log, which cannot be done underneath a live
  // connection. A refusal here disables the watch subsystem and lets the rest of
  // the gateway boot — under a restarting supervisor, exiting would be an
  // outage, and the operator needs a running gateway to read the reason from.
  // `watch` is the current spelling; `watchV2` is honoured so a rename does not
  // quietly drop tuning somebody wrote. Resolved once — four read sites each
  // picking their own fallback is three chances to forget one.
  const watchTunables = config.gateway?.watch ?? config.gateway?.watchV2;
  const journal = resolveWatchJournal(configDir, storageEncryption.watchDbKey);
  if (!journal.ok) {
    log.error(`the watch journal could not be opened: ${journal.reason}`);
  }
  /** Whether a journal existed before this boot. See the reconcile call below. */
  const journalExisted = journal.ok && journal.existed;
  let watchV2RouteDeps: import("./http/routes/watch.js").WatchV2RoutesDeps | undefined;
  /**
   * The watches connected apps own, for the MCP surface. Absent on a gateway
   * with no Watch V2 runtime, where a connection has nowhere to keep one.
   */
  let connectionWatches: ConnectionWatchService | undefined;
  // One transport for the webhook drain and the endpoint verification that
  // events/subscribe performs, so both cross the same address checks.
  const mcpEventsTransport = createWebhookTransport({
    trustedOrigins: trustedCallbackOriginsFromEnv(),
  });
  /** Shared by the operator's compile route and an integration's own request. */
  /**
   * The compiles this gateway is running, and whether it will start more.
   *
   * One per process, so two arrivals of one request find each other's run and so
   * the shutdown coordinator has one thing to close and one thing to wait on.
   * Held here for the same reason the other shutdown-reachable handles are.
   */
  const compilesInFlight = new InFlightRequests();

  let watchAuthoring: AuthorWatchDeps | undefined;
  // Held so shutdown can close the runtime's own connection to the journal — the
  // materializer's `stop()` closes the journal store's, not this one.
  /**
   * The boot reconciliation of wake anchors against the live watch set.
   *
   * Built inside the watch block, which is where the census comes from, and run
   * once the subscription service every repair goes through has been wired.
   */
  let reconcileWakeAnchors: (() => Promise<unknown>) | undefined;
  /** The pre-flight the admin route and the agent both go through. */
  let watchPreflightHandle:
    | ((
        watch: WatchDefinition,
        opts: { events?: number; days?: number },
      ) => Promise<PreflightOutcome>)
    | undefined;
  /**
   * Build something the gateway can do without, or say why it could not.
   *
   * A subsystem that throws while being constructed takes the process with it,
   * and at boot that is a supervisor restart loop rather than a fault anybody
   * reads. What is optional is built through here instead.
   */
  function tryStart<T>(what: string, build: () => T): T | null {
    try {
      return build();
    } catch (err) {
      log.error(
        `${what} could not be started: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  // Bringing the watch subsystem up, in the one place it is allowed to refuse.
  //
  // Every store on this file brings a copy written by an older build up to the
  // shape its queries expect, and those upgrades take the write lock — so another
  // process holding the journal past the busy timeout makes one of them throw. On
  // the way out of boot that is an uncaught exception, and under a restarting
  // supervisor a crash loop: the gateway dies, restarts, takes the lock again.
  // Refusing instead disables the watch subsystem and lets the rest of the
  // gateway boot, which is what an unopenable journal has always done and is the
  // only outcome an operator can read the reason from.
  //
  // The materializer is built first because it opens the file first, and it is
  // stopped again if the engine's stores then refuse: it subscribes to the ingest
  // bus in its constructor, so leaving it standing would have every indexed
  // document pushed into a queue that nothing drains, behind a log line claiming
  // the journal is recording for a runtime that does not exist.
  const replayClock = watchReplayClock();
  const sourceFrontiers = new SourceFrontierService(db);
  const watchV2 = journal.ok
    ? tryStart("the watch journal", () =>
        startWatchV2({
          ...(replayClock ? { replayNow: replayClock.now } : {}),
          active: () => storageCanGrow() && labFeatureEnabled(db, "watches"),
          journalPath: journal.path,
          db,
          indexDb,
          analyticsDb,
          bus: eventBus,
          storageKey: storageEncryption.watchDbKey,
          signals: gatewaySyncPhaseSignals({ syncStatus, importFlows }),
          onDrained: (pass) => sourceFrontiers.drained(pass),
          tunables: watchTunables,
          ...(replayClock
            ? {}
            : {
                wakeDrain: () => scheduler.kickPeriodic("watchV2.materialize.tick"),
                wakeEvaluation: () => scheduler.kickPeriodic("watchV2.evaluate.tick"),
              }),
        }),
      )
    : null;
  const watchStores =
    watchV2 === null
      ? null
      : openWatchStores({
          journalPath: journal.path,
          storageKey: storageEncryption.watchDbKey,
          tunables: watchTunables,
        });
  if (watchV2 !== null && watchStores?.ok !== true) {
    if (watchStores !== null)
      log.error(`the watch stores could not be opened: ${watchStores.reason}`);
    watchV2.stop();
  }
  if (watchV2 && watchStores?.ok) {
    if (!replayClock) scheduler.schedule(watchV2.task);

    // The runtime, over the journal that host produces. Its own connection to
    // the journal — never the materializer's — because the two are separate
    // scheduler tasks and a shared connection would let one open a transaction
    // inside the other's.
    const wakeAnchors = createWakeAnchors({
      db,
      // A thunk: the subscription service is constructed after this point, and a
      // captured `undefined` would leave every wake silently unanchored.
      subscriptions: () => subscriptionService ?? null,
      // Read at the moment the anchor is decided, and a thunk for the same reason
      // — the engine that owns the definitions is built just below. This is what
      // makes an anchor a reading of the delivery block rather than of whichever
      // request happened to be carrying a copy of it.
      definition: (watchId) => watchV2Engine.definitions.get(watchId) ?? null,
      // Through the same turn every other writer of this file takes, and against
      // the store the engine reads its watches from — a hold written anywhere
      // else would be a hold the next evaluation does not see. What it is allowed
      // to overwrite is `holdUnarmed`'s to decide, not this call site's.
      hold: (watchId, note) =>
        watchV2.writes.run(() =>
          Promise.resolve(holdUnarmed(watchV2Engine.definitions, watchId, note)).then(
            () => undefined,
          ),
        ),
      // A thunk for the same reason as `definition`: the authoring path that
      // owns removal is built below.
      removeWatch: (watchId) => retireAuthoredWatch(authoring, watchId),
    });
    // One expression, two readers: the opener asks it per firing, and the report
    // asks it to decide whether a firing that shipped as a plain banner was a
    // degrade or simply this install. A second spelling of "is there an agent"
    // is how those two come to disagree.
    const watchFiringAgent = () => agentLifecycle.routeDeps.agentService ?? null;
    const firingThreadOpener = createWatchFiringThreadOpener({ getAgent: watchFiringAgent });
    await writeGate.initializeLabFlags({ watches: watchStores.stores.definitions.hasAny() });
    const watchV2Engine = startWatchV2Engine({
      ...(replayClock ? { replay: replayClock } : {}),
      enabled: () => labFeatureEnabled(db, "watches"),
      stores: watchStores.stores,
      journal: watchV2.store,
      // A replay is the whole of what happened: its own clock settles deadlines.
      ...(replayClock
        ? {}
        : { silence: (ontology: Ontology) => sourceFrontiers.silence(ontology) }),
      journalHistories: (requests) => ioGate.watchDocumentHistories(requests),
      documentText: (document, terms, match) => ioGate.watchDocumentText(document, terms, match),
      itemText: (request) => ioGate.watchItemText(request),
      itemWords: (request) => ioGate.watchItemWords(request),
      canRunWatchModel: (id): boolean => {
        if (!labFeatureEnabled(db, "watches")) return false;
        const definition = watchV2Engine.definitions.get(id);
        return definition?.status === "active" && canRunWatchModel(db, definition.dsl, id);
      },
      investigationReads: ioGate,
      investigationExclusions: () => {
        const visible = listInternalSources((feature) => labFeatureEnabled(db, feature));
        return [
          ...(configStore.get().brain?.excludedSources ?? []),
          ...GATEWAY_INTERNAL_SOURCE_IDS.filter(
            (id) => !visible.some((source) => source.id === id),
          ),
        ];
      },
      // Shared with the materializer: both write the journal from the main
      // runner, and a synchronous driver makes the loser block the event loop
      // rather than wait.
      writes: watchV2.writes,
      analyticsDb,
      indexDb,
      ontologyDb: db,
      peopleDirectory: (knownHash) => ioGate.watchPeopleDirectory(knownHash),
      tunables: watchTunables,
      getEmbedder: () => getSemanticEmbedder(),
      getCompleter: () => {
        if (!labFeatureEnabled(db, "watches")) return null;
        const provider = loadCompletionFromResolved(inferenceRegistry.resolve("watch-judge"), {
          health: inferenceRegistry.health,
          configDir,
          codexRuntimeService,
          claudeCodeService,
          getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
        });
        return provider
          ? withSpendRecording(provider, recordCompleterSpend("watch-v2-judge"))
          : null;
      },
      scoreDecision: createDecisionScorer(
        () => (labFeatureEnabled(db, "watches") ? decisionService.get() : null),
        (modelId, inputTokens) =>
          recordDecisionSpend(
            writeGate,
            cognitionSpendDay(Date.now()),
            "watch-v2-decision",
            modelId,
            inputTokens,
          ),
      ),
      completerReadiness: watchJudgeReadiness,
      getCompleterKey: watchJudgeCompleterKey,
      // The push transport already knows which devices are registered and how to
      // reach them; a watch only has to say what to send. The opener turns a
      // firing into a conversation the agent writes the first message of, which
      // the banner then quotes — degrading to the plain notification whenever a
      // thread cannot be written.
      // Built once rather than per delivery: the opener remembers whether waiting
      // for an absent agent is still worth it, and one rebuilt for every firing
      // would forget — so an install with no agent would pay the wait on each of
      // them. `getAgent` is a thunk, so a single opener still sees every swap.
      delivery: () =>
        omnesisNotifyDelivery(
          () => pushTransport.current(),
          firingThreadOpener,
          (items, options) => ioGate.watchFiringItems(items, options),
        ),
      agentIntegration: () => watchFiringAgent() !== null,
      // Waking an agent goes through the subscription apparatus rather than a
      // transport: the wake, the answer authority, the privacy reviewer and the
      // egress ledger all live there, and a firing that skipped them would be a
      // firing nobody reviewed.
      wake: () => agentWakeDelivery(() => wakeAnchors),
    });
    sourceFrontiers.heldWatches = () => watchV2Engine.heldWatches();
    if (!replayClock) scheduler.schedule(watchV2Engine.task);
    // A watch and its anchor live in two stores that cannot share a transaction,
    // so a crash between the two writes can leave an anchor whose watch no longer
    // wakes anything. Nothing else would ever notice — a watch that does not
    // exist never fires — so the set is reconciled against the live watches once
    // at start.
    //
    // Held rather than started: every repair it makes goes through the
    // subscription service, which `createServer` hands back further down this
    // file. Starting here would run the walk's synchronous prefix against a
    // service that does not exist yet.
    reconcileWakeAnchors = () =>
      wakeAnchors
        .reconcile(
          // A journal created on this boot has never held a watch, so the empty
          // list it returns is not the operator having removed them — and retiring
          // on that reading would revoke every wake subscription in the main
          // database, which putting the file back does not undo.
          journalExisted
            ? {
                kind: "known",
                wakingWatchIds: new Set(
                  watchV2Engine.definitions
                    .list()
                    .filter((watch) => wakesAnAgent(watch.dsl))
                    .map((watch) => watch.id),
                ),
              }
            : { kind: "unknown", why: "the watch journal was created on this boot" },
        )
        .catch((error: unknown) => {
          log.warn(
            `could not reconcile watch wake anchors: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
    /**
     * Bring a watch's anchor into line with what its definition now says.
     *
     * A pass-through, because the reading it used to do lives beside the anchors
     * themselves: what a watch wakes, what its firings may carry and the sentence
     * they answer are all properties of the definition, and a copy of that
     * reading here could classify the same watch differently depending on which
     * surface installed it.
     */
    const setWakeAnchor: AuthorWatchDeps["setWakeAnchor"] = (watchId, asker) =>
      wakeAnchors.set(watchId, asker);
    // Natural language in, a running watch or a refusal out — against this
    // install's own ontology rather than a universe's. One set of steps for both
    // the operator's surface and an agent's, so a watch cannot mean two things
    // depending on who asked for it.
    const compileTimeoutMs = watchTunables?.compileTimeoutMs ?? DEFAULT_COMPILE_TIMEOUT_MS;
    // The compile turn's reasoning ceiling, when the operator set one. Left
    // unset by default: bounding a turn trades the model's own judgement about
    // how long to think for a fixed budget, which is worth measuring before it
    // is anyone's default. See `CompilerSessionDeps.reasoningTokens`.
    const compileReasoningTokens = watchTunables?.compileReasoningTokens;
    const watchCompileRecorder = new WatchCompileRecorder({
      writeGate,
      transcripts: ownTranscriptStore(
        new FsCognitionTranscriptStore(cognitionTranscriptsDir(configDir)),
      ),
      log: log.child("watch-v2:compile-runs"),
    });
    const authoring: AuthorWatchDeps = {
      enabled: () => labFeatureEnabled(db, "watches"),
      definitions: watchV2Engine.definitions,
      inFlight: compilesInFlight,
      journal: watchV2.store,
      ontology: async () =>
        Ontology.parse(
          await buildOntologySnapshot({ db, analyticsDb, semanticallyIndexed: () => true }),
        ),
      compile: createCompilePort({
        decisionAvailable: () =>
          decisionReadiness(
            inferenceRegistry.resolve("decision"),
            process.env.OMNESIS_DECISION_FIXTURE,
          ).loadable,
        // Every compile is written into the cognition ledger — one settled run
        // plus the agent transcript, which is the only record of what the
        // compiler looked at before deciding what a watch means. Built once and
        // handed back per compile: the recorder is stateless, and the recording
        // it mints is the per-compile object.
        record: () => watchCompileRecorder,
        // What the compile's live view and transcript name: the assignment as
        // configured, which falls back to the agent's as the resolution does.
        modelLabel: () =>
          inferenceRegistry.assignmentValue("watch-compiler") ??
          inferenceRegistry.assignmentValue("agent") ??
          null,
        // A compile is not a short call: the prompt is tens of thousands of
        // tokens and the answer is a document. The completion default aborts it
        // mid-answer, which surfaces as a failure of the request rather than of
        // the deadline. Read once and handed to both paths, so which one an
        // install runs does not change how long its caller waits.
        timeoutMs: () => compileTimeoutMs,
        // The same replay the probe route runs, so what the loop was shown and
        // what an operator can ask for themselves cannot disagree. Wired through
        // the handle rather than captured, because it is assigned when the route
        // deps are built — after this object.
        backtest: liveBacktestPort(
          // Null on a gateway with no watch runtime: there is no history to replay
          // a candidate over, and the compile proceeds on the validator alone.
          (watch, days) => watchPreflightHandle?.(watch, { days }) ?? null,
          (timing) =>
            log.info(
              `compile-time replay ${timing.outcome} in ${Math.round(timing.wallMs / 1000)}s`,
            ),
        ),
        backend: () => {
          if (!labFeatureEnabled(db, "watches")) return null;
          return loadCompletionFromResolved(inferenceRegistry.resolve("watch-compiler"), {
            health: inferenceRegistry.health,
            configDir,
            codexRuntimeService,
            claudeCodeService,
            getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
            timeoutMs: compileTimeoutMs,
          });
        },
        people: () => promptPeopleDirectory(db, watchTunables?.promptPeople),
        // The compiler runs as an ordinary agent turn holding the gateway's read
        // surface, so it can resolve the people a request names and find out what
        // a request means on this install rather than inferring it from a digest.
        // Read through the lifecycle rather than captured: the service is rebuilt
        // when the operator swaps the agent model, and a captured one would go on
        // compiling against a runtime that had been replaced.
        session: (sessionId, { timeoutMs, onEvent, signal }) =>
          createCompilerSession(
            {
              backend: resolveWatchCompilerBackend,
              // Exactly what the interactive agent holds; the read-only filter is
              // the compiler session's own policy, applied to this set.
              tools: () => agentLifecycle.routeDeps.agentService?.listTools() ?? [],
              timeoutMs,
              ...(compileReasoningTokens === undefined
                ? {}
                : { reasoningTokens: compileReasoningTokens }),
              onEvent,
              ...(signal ? { signal } : {}),
            },
            sessionId,
          ),
      }),
      forget: (watchId) => watchV2Engine.forget(watchId),
      writes: watchV2.writes,
      setWakeAnchor,
    };
    watchAuthoring = authoring;
    // A watch that reads whole documents on a source that has since declared
    // its items is recompiled from its own request, once, in the background.
    // A tick only starts the compile, which is tracked with every other one.
    // A replay scores the exact compiled definition. Background recompiles
    // would make the outcome depend on how long inference took on this host.
    if (!replayClock)
      scheduler.schedule(
        itemRecompileTask(
          new ItemRecompiler({
            enabled: () => labFeatureEnabled(db, "watches"),
            definitions: watchV2Engine.definitions,
            db: watchStores.stores.adminDb,
            ontology: () => watchV2Engine.ontology(),
            ...(authoring.compile ? { compile: authoring.compile } : {}),
            inFlight: compilesInFlight,
            writes: watchV2.writes,
            betweenPasses: (work) => watchV2Engine.betweenPasses(work),
            coverage: itemCoverageReader({ db, journal: watchV2.store }),
          }),
        ),
      );
    // The owner's and the agents' pauses, both held on the definition the
    // runtime reads, through the runtime's own write turn.
    const pauses = watchPauses({
      definitions: watchV2Engine.definitions,
      writes: watchV2.writes,
      reactivate: (id) => watchV2Engine.reactivate(id),
      skipToHead: (id) => watchV2Engine.skipToHead(id),
    });
    // Compiled, installed and removed through the same authoring path every
    // other asker uses; only the delivery block and the owner differ.
    connectionWatches = new ConnectionWatchService({
      notifyPendingApprovals: () => watchApprovalNotifier.drain(),
      firingFocus: {
        refs: (id, key) => watchV2Engine.firingItems(id, key),
        read: (items, options) => ioGate.watchFiringItems(items, options),
      },
      ownerWatchSample: (seq) => readWatchOwnerSample(watchV2.store, seq),
      maxAutoApprovedFiringsPerDay: () => {
        const gateway = configStore.get().gateway;
        return (
          (gateway?.watch ?? gateway?.watchV2)?.maxAutoApprovedFiringsPerDay ??
          DEFAULT_AUTO_APPROVED_FIRINGS_PER_DAY
        );
      },
      db,
      writeGate,
      subscriptions: () => subscriptionService,
      definitions: watchV2Engine.definitions,
      authorWatch: (input) => authorWatch(authoring, input),
      retireWatch: (watchId) => retireAuthoredWatch(authoring, watchId),
      // The same hold the anchors write, through the same turn, so a hold one
      // of them wrote first keeps its own reason.
      hold: (watchId, note) =>
        watchV2.writes.run(() =>
          Promise.resolve(holdUnarmed(watchV2Engine.definitions, watchId, note)).then(
            () => undefined,
          ),
        ),
      sendRouteTest: async (input) => {
        const now = Date.now();
        const targets = webhookTestTargets(db, { ...input, now });
        const agent = input.agent
          ? { person: input.agent.person, agent: input.agent.agent, thread: input.thread }
          : null;
        return Promise.all(
          targets.map((target) =>
            sendWebhookTest(mcpEventsTransport, target, { ...input, agent, now }),
          ),
        );
      },
      onCreatedWithoutRoute: (watchId) => notifyWatchWithoutRoute(pushBroadcaster, watchId),
      onInstructionsChangeRequested: (change) =>
        notifyWatchInstructionsChange(pushBroadcaster, change),
      onOwnerDecisionsChanged: () => portalSignals.publish("watches"),
      onCompilingChanged: () => portalSignals.publish("watches"),
      pauses,
      enabled: () => labFeatureEnabled(db, "watches"),
      compiles: compilesInFlight,
      claudeTaskOrigin: claudeTaskTriggerOrigin(),
    });
    watchV2RouteDeps = {
      ...(replayClock
        ? { replay: watchReplay(replayClock, watchV2, watchV2Engine, db, indexDb) }
        : {}),
      enabled: () => labFeatureEnabled(db, "watches"),
      definitions: watchV2Engine.definitions,
      compiles: compilesInFlight,
      traces: watchV2Engine.traces,
      journal: watchV2.store,
      ontology: { db, analyticsDb, semanticallyIndexed: () => true },
      firings: (id, limit) => watchV2Engine.firings(id, limit),
      firingItems: (items, options) => ioGate.watchFiringItems(items, options),
      evidenceDocuments: (ids) =>
        [...getDocumentTitlesAndSources(db, [...ids])].map(([id, found]) => ({
          id,
          title: found.title,
          sourceId: found.sourceId,
        })),
      deliveries: (id) =>
        overlayWatchPushRetries(
          id,
          watchV2Engine.deliveries(id),
          watchNotificationWakeOutcomes(db, id),
        ),
      firingCount: (id) => watchV2Engine.firingCount(id),
      connectionReceipts: (id, limit) =>
        connectionWatches?.ownerFiringReceipts(id, limit) ?? new Map(),
      compilingWatch: (id) => connectionWatches?.ownerCompiling(id) ?? null,
      // Straight off the trace store, which owns them: they are written beside
      // the judgement rows and rolled off on the same terms.
      judgeExchanges: (id, limit) => watchV2Engine.traces.judgeExchanges(id, limit),
      judgeSpend: () => watchV2Engine.judgeSpend(),
      judgeReadiness: () => watchV2Engine.judgeReadiness(),
      decisionReadiness: () =>
        decisionReadiness(
          inferenceRegistry.resolve("decision"),
          process.env.OMNESIS_DECISION_FIXTURE,
        ),
      judgeBudget: (id) => watchV2Engine.judgeBudget(id),
      state: (id, parkedLimit) => watchV2Engine.stateSnapshot(id, parkedLimit),
      liveState: () => watchV2Engine.liveState(),
      firingSummary: () => watchV2Engine.firingSummary(),
      // Reads the subscriptions store rather than the journal: a wake record is
      // a subscription, and whether a watch still holds exactly one is the one
      // thing about its delivery that nothing else on a listing can see.
      anchorBreaches: (watchIds) => watchAnchorBreaches(db, watchIds),
      // What became of the wakes those firings caused. Also the subscriptions
      // store rather than the journal: the watch layer's knowledge ends at
      // "handed to the anchor", and everything after that — whether an agent
      // took it, and what its run reported doing — is recorded over there.
      workflowOutcomes: (firingKeys) => listWorkflowOutcomesForFiringKeys(db, firingKeys),
      // Whichever of a key's components turn out to be people. The directory is
      // asked about all of them because an instance key carries no type: what
      // resolves is a person, what does not reads as the id it is.
      people: (ids) => getPersonNames(db, ids),
      sourceLabels: () =>
        new Map(
          Object.entries(getSourceMeta(db)).flatMap(([id, { label }]) =>
            label ? [[id, label] as const] : [],
          ),
        ),
      latency: () => watchV2Engine.latency(),
      ontologyCoverage: () => watchV2Engine.ontologyCoverage(),
      health: () => watchV2Engine.health(),
      analyticsOutbox: () => watchV2.outboxStats(),
      // Natural language in, a validated watch or a refusal out — against this
      // install's own ontology rather than a universe's.
      author: (input) => authorWatch(authoring, input),
      // The same compile through a dependency that has no store to write to.
      preview: (input) => previewWatch(authoring, input),
      retireAuthoredWatch: async (subscriptionId, revision) => {
        const plan = getSubscriptionCompiledPlan(db, subscriptionId, revision);
        // Only a watch an integration asked for. An operator's watch owns its
        // anchor the other way round — the watch is the thing they wrote — so
        // removing it here would delete work nobody asked to lose.
        if (!plan || !isWatchV2Plan(plan) || plan.predicate.authoredBy !== "integration") return;
        await retireAuthoredWatch(authoring, plan.predicate.watchId);
      },
      // The probe scores against the same embeddings the runtime nominates on —
      // a probe with its own scorer would answer a question about itself.
      probe: {
        db,
        indexDb,
        recall: new LiveRecall({ indexDb, embedder: () => getSemanticEmbedder() }),
        canScore: () => indexDb !== null && getSemanticEmbedder() !== null,
      },
      // The same engine, over a slice of the same journal, with a judge that
      // never says yes. Everything a watch decides lives in that engine, so a
      // probe that reimplemented any of it would drift from what the install
      // actually runs.
      preflight: (watchPreflightHandle = (watch, opts) =>
        preflight(
          {
            journal: watchV2.store,
            replay: {
              start: (observedAtIso, floorSeq) => ioGate.watchReplayStart(observedAtIso, floorSeq),
              page: async (afterSeq, limit) => {
                const page = await ioGate.watchJournalEvents(afterSeq, limit);
                watchV2.store.reportUnreadable(page.unreadable);
                return page;
              },
            },
            journalHistories: (requests) => ioGate.watchDocumentHistories(requests),
            documentText: (document, terms, match) =>
              ioGate.watchDocumentText(document, terms, match),
            itemText: (request) => ioGate.watchItemText(request),
            now: replayClock?.now ?? Date.now,
            ontology: async () =>
              Ontology.parse(
                await buildOntologySnapshot({ db, analyticsDb, semanticallyIndexed: () => true }),
              ),
            analytics: () => analyticsPortFor(analyticsDb),
            recall: new LiveRecall({
              indexDb,
              embedder: () => getSemanticEmbedder(),
              itemWords: (request) => ioGate.watchItemWords(request),
            }),
            canScore: () => indexDb !== null && getSemanticEmbedder() !== null,
          },
          watch,
          opts,
        )),
      pending: (id) => watchV2Engine.pending(id),
      forget: (id) => watchV2Engine.forget(id),
      disclosureSummaries: () => watchDisclosureSummaries(db),
      disclosure: (id) => watchDisclosure(db, id),
      delivery: (id) => connectionWatches?.ownerDelivery(id) ?? null,
      testRoute: async (id) => (connectionWatches ? connectionWatches.ownerTestRoute(id) : null),
      reactivate: (id) => watchV2Engine.reactivate(id),
      pauses,
      ownerChanged: async (id, change) => {
        portalSignals.publish("watches");
        await connectionWatches?.ownerChanged(id, change);
      },
      taskConfirmations: () => connectionWatches?.ownerTaskConfirmations() ?? new Map(),
      instructionChanges: () => connectionWatches?.ownerInstructionChanges() ?? new Map(),
      pendingDecisions: () =>
        connectionWatches?.ownerPendingDecisions() ?? {
          total: 0,
          newWatches: 0,
          instructionChanges: 0,
          watchIds: [],
        },
      failure: (id) => watchV2Engine.failure(id),
      setWakeAnchor: setWakeAnchor,
      deliveryToday: () => watchV2Engine.deliveryToday(),
      attemptedToday: (id) => watchV2Engine.attemptedToday(id),
      skipPlan: (id) => watchV2Engine.skipPlan(id),
      applySkip: (id, plan) => watchV2Engine.applySkip(id, plan),
      fireByHand: (id, input) => watchV2Engine.fireByHand(id, input),
      // The same turn-taking the two scheduler tasks use. A handler writing this
      // file without it would contend with whichever of them is mid-write, on the
      // request thread.
      writes: watchV2.writes,
    };
    watchV2EngineHandle = watchV2Engine;
  }

  const storageAllocationReader = new StorageAllocationReader({
    gatewayStore: {
      path: DB_PATH,
      ...(storageEncryption.mainDbKeyHex ? { keyHex: storageEncryption.mainDbKeyHex } : {}),
    },
    indexStore: {
      path: indexDbPath,
      ...(storageEncryption.indexDbKeyHex ? { keyHex: storageEncryption.indexDbKeyHex } : {}),
    },
    backgroundWorkerNice: runtime.backgroundWorkerNice,
    onProgress: (store, snapshot) => storageRuntime.observeAllocation(store, snapshot),
  });
  const storageRuntime: StorageRuntime = new StorageRuntime({
    verifyStorageRoot: storageRoot.verify,
    layout: {
      configDir,
      dbPath: DB_PATH,
      indexDbPath,
      analyticsDbPath,
      watchDbPath: journal.path,
      ...(previewStore ? { previewDbPath } : {}),
      transcriptsDir: cognitionTranscriptsDir(configDir),
      conversationsDir,
      modelsDir: MODELS_DIR,
      backupsDir,
    },
    configStore,
    scheduler,
    reads: ioGate,
    getMinFreeDiskMb: () => resolveRuntimeSettings(configStore.get()).minFreeDiskMb,
    measureIndex: () => measureIndexStorageAccounting(ioGate),
    allocations: storageAllocationReader,
    canMeasureAllocations: () => {
      const { status } = indexerStatus.getReadiness();
      return status !== "spawning" && status !== "loading-model";
    },
    setStoragePressure: (blocked, validUntil) =>
      indexerLifecycle.setStoragePressure(blocked, validUntil),
  });
  const storageCleanup = boot.ownCleanup({
    receipt: () => undefined,
    settle: () => storageRuntime.dispose(),
  });
  const storagePressure: StoragePressureManager = storageRuntime.pressure;
  storagePressureHandle = storagePressure;
  imageSearch?.start();
  imageCaptions?.start();
  samePictures?.start();
  // The first capacity measurement runs alongside the rest of startup; the
  // listener waits for it, within a bound, before opening (see below).
  void storageRuntime.start();

  const httpShutdown = boot.listener.shutdown;
  // What follows a task change, wherever it is made: the searchable loop mirror
  // (only while the Brain runs, which seeds its source), retracting scheduled
  // checks and dropping observations about a resolved task.
  // The interest engine: the owner's reactions (tasks accepted, created or
  // ignored; thumbs on brief items; what they say in the Morning brief
  // conversation) as examples the decision gates compare new items against.
  // Constructed before the server because the brief-item reaction route, the
  // Debug → Cognition tab and the Brain's gates all read it.
  const interestEngine = new InterestEngine({
    db,
    writeGate,
    // Search's query embedder: a gate waits on these lookups, and the indexer
    // worker's embedder can queue behind indexing for tens of seconds.
    getEmbedder: () => {
      const embedder = searchPipeline.queryEmbedder();
      if (!embedder) return null;
      // The model the live index was built with is the one answering queries,
      // also while a replacement is still being built.
      const modelId = getIndexEmbedModel(indexDb)?.name;
      return modelId ? { modelId, embedQuery: (text) => embedder.embedQuery(text) } : null;
    },
    // Only the Brain's gates read the ledger, and they exist in experimental
    // mode; a stable gateway records nothing.
    enabled: () =>
      labFeatureEnabled(db, "brain") &&
      resolveBrainSettings(configStore.get().brain).interest.enabled,
    lookupOptions: () => resolveBrainSettings(configStore.get().brain).interest.lookup,
    clock: briefsVirtualClock ?? Date.now,
    idGen: () => globalThis.crypto.randomUUID(),
    log: log.child("interest"),
  });

  const taskEffects: TaskEffects = {
    writeGate,
    ...(experimentalEnabled()
      ? { mirror: createOpenLoopMirror({ db, writeGate, log: log.child("task-mirror") }) }
      : {}),
    interestEnabled: () => interestEngine.enabled(),
  };
  const taskService = new TaskService(db, writeGate, briefsVirtualClock ?? Date.now, taskEffects);
  let doctorCleanupOwner: { cleanupFailure(): unknown; close(): Promise<void> } | undefined;
  const doctorCleanup = boot.ownCleanup(
    new OptionalServiceCleanup("Host security audit", () => doctorCleanupOwner),
  );
  // The MCP address for agents on this computer, opened once the portal serves (below).
  let localMcp = new LocalMcpListener(null, { state: "starting" });
  const app = createServer(db, DB_PATH, {
    managedInstallation,
    storageProtection,
    sqlQueryRunner,
    previewStore,
    ...(imageSearch ? { imageSearch } : {}),
    ...(imageCaptions ? { imageCaptions } : {}),
    ...(samePictures ? { samePictures } : {}),
    localMcp: () => localMcp.state(),
    portalSignals,
    onDoctorCleanupOwner: (owner) => {
      doctorCleanupOwner = owner;
    },
    interest: interestEngine,
    taskEffects,
    getDiskUsage: () => storageRuntime.physical,
    storagePressure,
    whenGrowthAllowed: storageRuntime.whenGrowthAllowed,
    storageReads: ioGate,
    assertStorageCanGrow: () => storagePressure.assertCanGrow(),
    getStorageLogical: () => storageRuntime.logical,
    getStorageIndex: () => storageRuntime.index,
    onStorageService: (service) => {
      storageRuntime.service = service;
    },
    onStorageResumeSync: (resumeSync) => {
      storageResumeSync = resumeSync;
      // Writes can be refused before the first measurement settles.
      void storageRuntime.whenGrowthAllowed.then(() => resumeSync.kick());
    },
    refreshStorage: () => storageRuntime.refresh(),
    refreshStorageIfStale: () => storageRuntime.refreshIfStale(),
    getStorageAccountingStatus: () => storageRuntime.accountingStatus(),
    requestAdmission: (_c, next) => Promise.resolve(httpShutdown.guard(next)),
    // The same store the agent prompts read from, so a portal save and the next
    // prompt build cannot disagree about what the file says.
    operatorInstructions,
    watchV2Routes: watchV2RouteDeps,
    connectionWatches: () => connectionWatches,
    mcpEventsTransport,
    port: PORT,
    writeGate,
    ioGate,
    // The status cache's refresh and an analytics page's replica ledger reads,
    // off the main event loop.
    readPorts: ioGate,
    metrics,
    processVitals,
    stalls: stallMonitor,
    scheduler,
    tokenUsageBuffer,
    principalCredentialUsageBuffer,
    backgroundJobs,
    sourceFrontiers,
    onDocumentsUpserted: (sourceId, count) => {
      wsServer.broadcast(makeEvent("documents.upserted", { sourceId, count }));
      // Nudge the date-enrichment pass to pick up freshly ingested docs promptly.
      dateEnrichment.kick();
    },
    onShareService: (service) => {
      shareService = service;
    },
    onVoiceNoteService: (service) => {
      voiceNoteService = service;
    },
    voiceSeparator: () => voiceSeparatorSource.current(),
    voiceSeparatorReady: () => voiceSeparatorSource.settled(),
    voiceSeparatorRevision: () => voiceSeparatorSource.revision(),
    onRecordingService: (service) => {
      recordingService = service;
    },
    onOmnesisNotesRuntime: (runtime) => {
      omnesisNotesRuntime = runtime;
    },
    onAgentConversationsRuntime: (runtime) => {
      agentConversationsRuntime = runtime;
    },
    onSubscriptionService: (service) => {
      subscriptionService = service;
    },
    onStatusCache: (cache) => {
      statusCacheRuntime = cache;
    },
    onMcpHttpRuntime: (runtime) => {
      mcpHttpRuntime = runtime;
    },
    // Low-disk write guard. DocumentService rejects ingestion with 507
    // when free disk on the DB volume drops below this many MB.
    minFreeDiskMb: runtime.minFreeDiskMb,
    ingestYieldBatch: runtime.ingestYieldBatch,
    config,
    configStore,
    pushPlan: {
      getRelaySettings,
      getFcmProjectId: async () => (liveFcmClient ? liveFcmClient.projectId() : undefined),
    },
    indexDb,
    searchPipeline,
    personLookupGate: ioGate,
    mentionWorthGateActive,
    temporalStoreReads: ioGate,
    searchSnapshot,
    agentRouteDeps: agentLifecycle.routeDeps,
    getDecision: () => decisionService.get(),
    recordCaptureDecisionSpend: (modelId, inputTokens) =>
      recordDecisionSpend(
        writeGate,
        cognitionSpendDay(Date.now()),
        "capture-decision",
        modelId,
        inputTokens,
      ),
    recordWatchDecisionSpend: (modelId, inputTokens) =>
      recordDecisionSpend(
        writeGate,
        cognitionSpendDay(Date.now()),
        "watch-capture-decision",
        modelId,
        inputTokens,
      ),
    recordFindDecisionSpend: (modelId, inputTokens) =>
      recordDecisionSpend(
        writeGate,
        cognitionSpendDay(Date.now()),
        "browser-find-decision",
        modelId,
        inputTokens,
      ),
    privacyPolicyStore: subscriptionsPolicyStore,
    analyticsDb,
    backupService,
    historyCleanup,
    exportService,
    readExportRootKey: () => readInstallRootKey({ configDir }),
    wsServer,
    fleetUpdateService: fleetUpdate,
    hostFleetUpdateService: hostFleetUpdate,
    deviceDoctorService: deviceDoctor,
    collectorDescriptors,
    syncStatus,
    authFlows,
    importFlows,
    // Pull `gateway.timings.*` (slowRequest, pairingTtl, sessionTtl)
    // through to the routes that consume them — see runtime-settings.ts.
    timings: {
      slowRequestMs: runtime.slowRequestMs,
      pairingTtlMs: runtime.pairingTtlMs,
      sessionTtlMs: runtime.sessionTtlMs,
      sessionRefreshThrottleMs: runtime.sessionRefreshThrottleMs,
    },
    // Externally-reachable HTTPS base URL (gateway.publicBaseUrl) and the MCP
    // resources it implies, as they stand at each request.
    publicAddress,
    additionalOAuthIssuerUrls: () => {
      // Agents reach the gateway by its tailnet name, on the tailnet or
      // through its public address; both are the same origin.
      const tailnetOrigin = tailscaleEmbed?.tailnetOrigin() ?? undefined;
      return [relayPublicOrigin(), tailnetOrigin].filter((origin): origin is string => !!origin);
    },
    relayPublicOrigin,
    tailscaleEmbed,
    cloudRelayManagement,
    cloudRelayExposure: () => cloudRelayManagement?.isExposing() ?? false,
    cloudIdentitySource: cloudPairingIdentitySource(
      process.env,
      () => cloudRelayManagement?.verifiedGoogleOwnerAccountId(),
      () => cloudRelayManagement?.managedGoogleBrowser()?.deviceIdentity(),
    ),
    cloudPairingPublicOrigin: () =>
      cloudRelayManagement?.publicOrigin() ??
      (process.env.OMNESIS_CLOUD_RELAY_GATEWAY_ORIGIN
        ? publicGatewayOrigin(process.env)
        : publicAddress.baseUrl()),
    indexerModel: indexerLifecycle.modelInfo,
    indexerReadiness: () => indexerStatus.getReadiness(),
    getSemanticSearch: () => indexerLifecycle.vectorIndex,
    indexerControl: {
      reindexMissing: async () => indexerLifecycle.indexerProxy?.reindexMissing() ?? null,
      rebuild: (mode) => indexerLifecycle.applyEmbedSwap(mode),
      // Route through the worker that owns index.db, including during startup
      // before it is ready for search/admin calls. Returns undefined only when no
      // worker owns the handle, when the direct fallback is safe.
      deleteSourceIndex: (sourceId) => indexerLifecycle.deleteSourceIndex(sourceId),
      deleteDocumentIndexBatch: (id, limit, sourceDeleted) =>
        indexerLifecycle.deleteDocumentIndexBatch(id, limit, sourceDeleted),
      deleteDocumentsIndexBatch: (ids, limit, sourceDeleted) =>
        indexerLifecycle.deleteDocumentsIndexBatch(ids, limit, sourceDeleted),
      wake: () => {
        // Routed through the Scheduler's debounced wake primitive — see
        // `indexerWakeTask` registration below. Drops if the worker
        // isn't ready yet (the wakeable's run() pings the proxy, which
        // is null until startIndexer() finishes).
        scheduler.wake("indexer.wake");
      },
      // Latest docs/sec throughput cached on the proxy from worker cycle
      // updates. null until the worker is up with enough signal — lets
      // /index/stats serve a server-side ETA on first portal load.
      getIndexRate: () => indexerLifecycle.indexerProxy?.indexRatePerSec ?? null,
    },
    peopleControl: {
      // Late-bound: the backfill periodics register below, after
      // createServer. The kicked eval tick is the reconciliation net —
      // the fast lane below usually applies the merge first, and the
      // tick then finds a caught-up watermark and idles.
      wakeMergeEval: () => scheduler.kickPeriodic("backfill.mergeRulesEval"),
      // The user-action fast lane: the same io → cpu → writer trio
      // the periodic eval runs, but enqueued at "user" priority so a
      // human-issued merge/undo queue-jumps congested background lanes and
      // materializes before the HTTP response. Concurrency with the
      // periodic eval is safe: the apply is OCC-guarded (a stale snapshot
      // is skipped) and the watermark is monotonic. After an effective
      // apply this mirrors the eval tick's follow-through — sweep the
      // candidates the merge collapsed (so the portal's poll sees them
      // gone) and kick the score/counts refreshes that would otherwise
      // wait out their idle backoff (the caught-up eval tick never
      // reaches its own kick chain).
      fastApplyMergeRules: async () =>
        runWithPriority("user", async () => {
          const data = await ioGate.mergeEquivalencesData();
          const snapshot = await cpuGate.computeMergeEquivalences(data);
          const result = await writeGate.upsertMergeEquivalences(snapshot);
          if (result.added + result.changed + result.removed > 0) {
            scheduler.kickPeriodic("backfill.interactionScoresRefresh");
            scheduler.kickPeriodic("backfill.peopleCountsRefresh");
            await sweepCollapsedCandidates(ioGate, writeGate);
          }
        }),
    },
    modelManager,
    modelsDevCatalog,
    decisionCatalog,
    decisionRoutes: {
      allowRemoteInference: () => configStore.get().inference?.allowRemoteInference === true,
      getDecisionEndpoint: (key) => inferenceRegistry.getDecisionEndpoint(key),
      hasBackend: (key) => inferenceRegistry.hasBackend(key),
      getBackendApiKeyForUrl: (key, url) => inferenceRegistry.getBackendApiKeyForUrl(key, url),
      resolveDecision: (assignment) => inferenceRegistry.resolveValue("decision", assignment),
      clients: decisionClients,
    },
    getSystemInfo: () => getSystemInfo(MODELS_DIR),
    getInferenceOverview: inferenceOverviewWithRuntimes,
    resolveModel: (role) => {
      const model = inferenceRegistry.resolve(role);
      return role === "transcriber"
        ? withTranscriberReadiness(model, transcribeService.readiness())
        : model;
    },
    getNativeRuntimes: () => appleRuntimes(),
    getLocalModelSetup: () => localModelSetup?.status() ?? {},
    getRecentModels: (capability) =>
      computeRecentModels({
        reference: capability,
        current: configStore.get().inference?.assignments ?? {},
        history: modelHistory.snapshot(),
        resolveValue: (role, value) => inferenceRegistry.resolveValue(role, value),
      }),
    getCodexStatus: codexRuntimeService ? () => codexRuntimeService.snapshot() : undefined,
    refreshCodexStatus: codexRuntimeService ? () => codexRuntimeService.refresh() : undefined,
    setupCodexAgent: codexRuntimeService
      ? (model) => codexRuntimeService.setupAgent(configStore, model)
      : undefined,
    getCodexRuntimeUpdate: codexRuntimeService
      ? () => codexRuntimeService.getRuntimeUpdate()
      : undefined,
    startCodexRuntimeUpdate: codexRuntimeService
      ? (opts) => codexRuntimeService.startRuntimeUpdate(opts)
      : undefined,
    cancelCodexRuntimeUpdate: codexRuntimeService
      ? () => codexRuntimeService.cancelRuntimeUpdate()
      : undefined,
    refreshAnthropicStatus: () => anthropicCatalogService.refresh(),
    startCodexLogin: codexRuntimeService ? () => codexRuntimeService.startDeviceLogin() : undefined,
    getCodexLogin: codexRuntimeService ? () => codexRuntimeService.getLoginFlow() : undefined,
    cancelCodexLogin: codexRuntimeService
      ? async () => codexRuntimeService.cancelLogin()
      : undefined,
    logoutCodex: codexRuntimeService ? () => codexRuntimeService.logout() : undefined,
    refreshClaudeCodeStatus: () => claudeCodeService.refresh(),
    setupClaudeCodeAgent: (model) => claudeCodeService.setupAgent(configStore, model),
    getConfigHealth: () => inferenceRegistry.configHealth(),
    getModelHealth: () => inferenceRegistry.modelHealth(),
    getReleaseCheck: () => releaseCheckService.snapshot(),
    getContentProtection: () => contentProtection.status(),
    getBriefsStatus: () =>
      briefsFeatureStatus(inferenceRegistry, chatRoleReadinessDeps, () =>
        labFeatureEnabled(db, "brain"),
      ),
    getWatchCompilerStatus: () => {
      const resolved = inferenceRegistry.resolve("watch-compiler");
      return {
        modelAssigned:
          resolved.kind === "local"
            ? resolved.available
            : chatRoleReadiness(resolved, chatRoleReadinessDeps).runnable,
      };
    },
    getNoteAgentStatus: () => noteAgent.status(),
    isNoteAgentEnabled: () => noteAgent.enabled(),
    getDictationStatus: () =>
      dictationFeatureStatus({
        transcriberReadiness: () => transcribeService.readiness(),
        getConfig: () => configStore.get(),
      }),
    briefsClock: briefsVirtualClock ?? undefined,
    cognitionActivity,
    sweeps: sweepService,
    getSweepsEnabled: () => resolveBrainSettings(configStore.get().brain).sweepsEnabled,
    // The lane's status route reports the knobs it is actually running under.
    // Resolved, not raw: the config routes serve an operator's overrides, so an
    // untouched cap would otherwise read as absent everywhere on the wire.
    io: ioGate,
    getBootstrapSettings: () => {
      const b = resolveBrainSettings(configStore.get().brain);
      return {
        ...b.bootstrap,
        recencyWindowMs: b.recencyWindowMs,
        knowledgeRecentWindowMs: b.knowledge.recentWindowMs,
        excludedSources: b.excludedSources,
        knowledge: true,
      };
    },
    getBudgetSettings: () => resolveBrainSettings(configStore.get().brain).budget,
    // Idempotent: an already-started lane keeps its original instant, so a
    // double-click cannot restate when the operator actually decided. Kick the
    // periodic after the durable write so newly granted consent takes effect
    // without waiting out an idle backoff.
    startBootstrap: async (nowMs: number): Promise<number> => {
      const existing = getCognitionEngineState(db, COGNITION_BOOTSTRAP_STARTED_AT_KEY);
      if (existing !== null) return Number(existing) || nowMs;
      await writeGate.setCognitionEngineState(COGNITION_BOOTSTRAP_STARTED_AT_KEY, String(nowMs));
      scheduler.kickPeriodic("cognition.bootstrap");
      scheduler.kickPeriodic("knowledge.maintenance");
      return nowMs;
    },
    probeBackend: (key: string) => inferenceRegistry.probeBackend(key),
    backendAttestation: (key, aopts) => inferenceRegistry.backendAttestation(key, aopts),
    verifyModel: (key, model, role, vopts) =>
      inferenceRegistry.verifyModel(key, model, role, vopts),
    vetAssignment: async (role, value, body) => {
      const verdict = await inferenceRegistry.vetAssignment(
        role,
        value,
        isImageRole(role) && allowsRemoteModels(body) ? { allowRemoteInference: true } : {},
      );
      if (verdict.ok && role === "image-captioner") {
        const signal = AbortSignal.timeout(VISION_PROBE_TIMEOUT_MS);
        return vetCloudCaptioner(inferenceRegistry.resolveValue(role, value), {
          load: (resolved) => loadImageCaptioner(resolved, { timeoutMs: VISION_PROBE_TIMEOUT_MS }),
          body,
          signal,
        });
      }
      if (!verdict.ok || role !== "decision") return verdict;
      return decisionClients.vetAssignment(value, {
        current: inferenceRegistry.assignmentValue("decision"),
        resolve: (v) => inferenceRegistry.resolveValue("decision", v),
        body,
      });
    },
    transcribeService,
    transcriptionVocabularyService,
    ocrService,
    pushTransport,
    mobilePermissionNotifier,
    accessAuthorizationNotifier,
    onCloudPairingRequest: (request) => {
      void pairingNotifier.notify(request);
    },
    onDeviceJoined: (device) => {
      void pairingNotifier.notifyJoined(device);
    },
    accessCleanupWake: () => scheduler.kickPeriodic("access.cleanupExpired.tick"),
    eventBus,
    configDir,
    onModelCredentialsChanged: async (fileKey) => {
      // The credentials file just changed on disk; rebuild the active agent
      // so availability flips without a restart. Only the `anthropic` fileKey
      // is wired today; other model-provider fileKeys (when added) will need
      // their own swap hook here.
      if (fileKey === "anthropic") {
        watchJudgeAnthropicCredentialRevision += 1;
        await anthropicCatalogService.refresh();
        await agentLifecycle.applyAgentSwap();
        imageCaptions?.configChanged();
      }
    },
    tlsFingerprintSha256: () => tlsLifecycle.fingerprintSha256(),
    cloudTlsFingerprintSha256: () =>
      cloudRelayManagement?.managesPublicCertificate()
        ? cloudRelayManagement.fingerprintSha256()
        : (acmeController?.fingerprintSha256() ?? tlsLifecycle.fingerprintSha256()),
    tlsSpkiFingerprintSha256: () => tlsLifecycle.spkiFingerprintSha256(),
    cloudTlsSpkiFingerprintSha256: () => cloudPublicSpkiFingerprint(),
    tlsLifecycle,
    agentCertificateTrust: () => tlsLifecycle.agentCertificateTrust(),
    // A Tailscale certificate is publicly chained, so its names need no
    // allowlist entry: phones verify them through platform trust at any port.
    publiclyTrustedPairingHosts: () => tlsLifecycle.publiclyTrustedNames(),
    advertisedPairingHost: () => advertiser?.advertisedHost() ?? null,
    ...(runsInManagedRuntime() ? { boundDirectAddress: () => desktopLan?.boundAddress() } : {}),
    certificateRenewsAt: () => tlsLifecycle.nextRenewalAt(),
    // Offered to phones only while the served certificate still covers them: a
    // certificate kept from before a name was added does not.
    pairingHostNames: () => tlsLifecycle.coveredHosts(tlsExtraHosts),
    inContainer,
    // Behind a Docker bridge the container sees only its own network; the
    // host's launcher records the host's, which is where phones reach it.
    hostNetwork: inContainer ? () => readHostNetwork(configDir) : undefined,
    systemTrustPairingOrigins: () => [
      ...[publicAddress.baseUrl()].filter((origin): origin is string => !!origin),
      ...runtime.pairingSystemTrustOrigins,
      ...(configStore.get().gateway?.pairingSystemTrustOrigins ?? []),
    ],
  });

  // Now that the subscription service exists — `createServer` hands it back, and
  // every anchor repair goes through it. Started here rather than where it was
  // built so the walk cannot begin against a service that is still undefined:
  // its first retire would silently do nothing while reporting a repair, and the
  // same record would be skipped on every boot from then on.
  void reconcileWakeAnchors?.();

  // Seed the gateway-hosted Web Pages source's display identity (icon/label/
  // colors) into sync_state. No collector syncs `web`, so the usual
  // sync.status-driven seed never fires for it; without this, native clients
  // render a placeholder glyph. Idempotent — setSourceMeta COALESCEs.
  await seedWebSourceMeta(writeGate);

  // The derivation stages whose producer is actually running. Date extraction is
  // independently gated, and a stage that never stamps would hold every agent run
  // for the full readiness barrier while its drip is nudged for work it will
  // never do — so the barrier and the ingest nudge both ask this one question.
  const activeDerivationStages = (): readonly DerivationStage[] =>
    DERIVATION_STAGES.filter(
      (stage) =>
        stage.id !== "dates" || resolveDateEnrichmentSettings(configStore.get().enrichment).enabled,
    );

  // Durable conversational memory and its evidence lifecycle are available in every mode.
  const { createInteractiveMemoryProfile, subscribeMemoryInvalidators } =
    await import("./brain/interactive-memory.js");
  const { validateConversationAnnotationEvidence } =
    await import("./sources/omnesis-chat/index.js");
  const validateAnnotationEvidence = (documentId: string, quote: string) =>
    validateConversationAnnotationEvidence(
      { readDb: db, loadConversation: (id) => conversationStore.load(id) },
      documentId,
      quote,
    );
  const interactiveMemoryProfile = createInteractiveMemoryProfile({
    db,
    writeGate,
    getSettings: () => resolveBrainSettings(configStore.get().brain),
    // Explicit verification of owner-directed memory predates Lab. Do not
    // introduce extra Agent calls for it on installations with Brain off.
    getEntailmentVerifier: (signal) =>
      inferenceRegistry.assignmentValue("entailment-verifier") != null ||
      labFeatureEnabled(db, "brain")
        ? entailmentService.get(signal)
        : Promise.resolve(null),
    validateAnnotationEvidence,
    log: log.child("memory"),
  });
  agentLifecycle.setInteractiveMemoryProfile(interactiveMemoryProfile);
  agentLifecycle.setDailyBriefContextProvider((latest) => renderDailyBriefContext(db, latest));
  agentLifecycle.setDailyBriefDetailReader((brief) => readDailyBriefDetail(db, brief));
  // The note agent: one bounded Agent turn per Tell Omnesis note.
  // On whenever the Agent model is runnable, unless the owner switched
  // it off (`agent.noteAgent`); no experimental gate.
  const noteAgent = new NoteAgent({
    db,
    tasks: taskService,
    resolvedTaskReads: ioGate,
    writeGate,
    resolveBackend: resolveOwnerAgentBackend,
    isBackendRunnable: () =>
      chatRoleReadiness(inferenceRegistry.resolve("agent"), chatRoleReadinessDeps).runnable,
    getSetting: () => configStore.get().agent?.noteAgent,
    knowledgeReads: () => configStore.get().agent?.useBrainKnowledgeMode !== "off",
    buildTools: (runId, taskTools, evidenceTools) =>
      agentLifecycle.buildNoteTools(
        () => {
          const backend = resolveOwnerAgentBackend();
          if (!backend) throw new Error("No Agent model is runnable.");
          return backend;
        },
        runId,
        taskTools,
        evidenceTools,
      ),
    openClarification: async (input) => {
      const service = agentLifecycle.routeDeps.agentService;
      if (!service) throw new Error("No Agent conversation service is available.");
      await service.openNoteClarification(input);
    },
    dayDocumentId: (day) => notesDayDocumentId(db, day),
    recordUsage: (usage, modelId) =>
      writeGate.recordCognitionSpend(
        cognitionSpendDay(Date.now()),
        NOTE_AGENT_SPEND_MECHANISM,
        modelId,
        toCognitionRunUsage(usage),
      ),
    ...(briefsVirtualClock ? { clock: briefsVirtualClock } : {}),
    log: log.child("note-agent"),
  });
  try {
    await noteAgent.start();
  } catch (err) {
    log
      .child("note-agent")
      .warn(`note agent start failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const noteAgentDrainTask: PeriodicTask<undefined, undefined> = {
    name: "noteAgent.drain",
    runner: "main",
    priority: "background",
    periodMs: 5_000,
    idlePeriodMs: 15_000,
    startDelayMs: 10_000,
    latencyBudgetMs: 60_000,
    initialArgs: undefined,
    // Every tick queues new notes (or, while switched off, settles them as
    // skipped); the faster cadence only matters while some wait to be read.
    isIdle: () => !noteAgent.active() || !hasPendingNotes(db),
    async run() {
      // A note turn takes seconds to minutes: run it off the scheduler's runner.
      void withActivity("noteAgent.drain", () => noteAgent.drain()).catch((err: unknown) => {
        log
          .child("note-agent")
          .warn(`note agent drain failed: ${err instanceof Error ? err.message : String(err)}`);
      });
      return { kind: "done", value: undefined };
    },
  };
  scheduler.schedule(noteAgentDrainTask);
  const noteAgentDrainJob = periodicJob(noteAgentDrainTask, {
    scheduler,
    displayName: "Note agent",
    description: "Read each Tell Omnesis note once it settles and act on the tasks it asks for.",
    isDisabled: () => !noteAgent.active(),
    category: "briefs",
    tracker: new StatelessTracker(),
  });
  // A brief that may quote an erased observation loses its text, even
  // if publication stopped before the observation ledger caught up.
  scheduler.schedule({
    name: "morningBrief.redact",
    runner: "main",
    priority: "background",
    periodMs: 60_000,
    idlePeriodMs: 300_000,
    startDelayMs: 30_000,
    latencyBudgetMs: 60_000,
    initialArgs: undefined,
    isIdle: (count) => count === 0,
    async run() {
      try {
        const count = await redactTaintedMorningBriefs({
          db,
          writeGate,
          getConversations: () => agentLifecycle.routeDeps.agentService ?? null,
          log: log.child("morning-brief"),
        });
        return { kind: "done", value: count };
      } catch (err) {
        log
          .child("morning-brief")
          .warn(`brief redaction failed: ${err instanceof Error ? err.message : String(err)}`);
        return { kind: "done", value: 0 };
      }
    },
  });
  // A conversation about a task reads the task as it stands on every turn.
  agentLifecycle.setTaskContextProvider((origin) =>
    labFeatureEnabled(db, "tasks") ? renderTaskConversationContext(db, origin) : "",
  );
  agentLifecycle.setTaskToolsProvider((conversationId, context) =>
    !labFeatureEnabled(db, "tasks")
      ? []
      : buildTaskTools({
          db,
          tasks: taskService,
          resolvedTaskReads: ioGate,
          writeGate,
          origin: {
            surface: "conversation",
            runId: `user:conversation:${conversationId}`,
            conversationId,
          },
          observations: labFeatureEnabled(db, "brain"),
          ...(context.creationReference ? { creationReference: context.creationReference } : {}),
          // Only the Morning brief conversation records what the owner says they
          // care about; elsewhere their words are not feedback on a brief.
          ...(context.originKind === "daily_brief" ? { interest: interestEngine } : {}),
          ...(briefsVirtualClock ? { clock: briefsVirtualClock } : {}),
        }),
  );
  // Thumbs on a shipped brief item: the reaction, its interest signal and, for
  // a factual correction, the Tell Omnesis note it becomes.
  agentLifecycle.setBriefItemReactor(
    createBriefItemReactor({
      db,
      writeGate,
      interest: interestEngine,
      notes: () => omnesisNotesRuntime,
      clock: briefsVirtualClock ?? Date.now,
      log: log.child("interest"),
    }),
  );
  // Vectors for new interest signals, off the request that recorded them.
  const interestEmbedTask: PeriodicTask<undefined, undefined> = {
    name: "interest.embedBacklog",
    runner: "main",
    priority: "background",
    periodMs: 15_000,
    idlePeriodMs: 120_000,
    startDelayMs: 20_000,
    latencyBudgetMs: 60_000,
    initialArgs: undefined,
    isIdle: () => !interestEngine.hasBacklog(),
    async run() {
      // An embedding pass waits on the embedder: run it off the scheduler's runner.
      if (interestEngine.hasBacklog()) interestEngine.kick();
      return { kind: "done", value: undefined };
    },
  };
  scheduler.schedule(interestEmbedTask);
  backgroundJobs.registerAll([
    periodicJob(interestEmbedTask, {
      scheduler,
      displayName: "Interest ledger",
      description: "Embed the owner's recent reactions so the Brain's gates can find similar ones.",
      isDisabled: () => !interestEngine.enabled(),
      category: "briefs",
      tracker: new StatelessTracker(),
    }),
  ]);
  subscribeMemoryInvalidators({
    db,
    writeGate,
    eventBus,
    ...(briefsVirtualClock ? { clock: briefsVirtualClock } : {}),
    log: log.child("memory"),
  });

  // Knowledge maintenance consumes the durable document change journal.
  // The Lab setting and model readiness gate autonomous work at run time.
  await bootBriefs({
    canGrow: storageCanGrow,
    isEnabled: () => labFeatureEnabled(db, "brain"),
    registry: inferenceRegistry,
    readiness: chatRoleReadinessDeps,
    writeGate,
    log,
    runQueue: {
      onTranscriptStore: (store) => {
        ownedTranscriptStores.add(store);
      },
      db,
      scheduler,
      backgroundJobs,
      eventBus,
      ...(briefsVirtualClock ? { clock: briefsVirtualClock } : {}),
      activity: cognitionActivity,
      sweeps: sweepService,
      getSettings: () => resolveBrainSettings(configStore.get().brain),
      // A notes day holding a voice note still being transcribed waits for the
      // gateway's transcript before the Brain reads it.
      contentPending: (docIds) => documentsAwaitingTranscription(db, docIds),
      activeDerivationStages,
      resolveBackend: () =>
        labFeatureEnabled(db, "brain") ? resolveBackgroundAgentBackend() : null,
      getDecision: () => (labFeatureEnabled(db, "brain") ? decisionService.get() : null),
      interest: interestEngine,
      getOperatorInstructions: () => operatorInstructions.promptText(),
      getLocale: gatewayLocale,
      transcriptsDir: cognitionTranscriptsDir(configDir),
      // Collaborators the Brain's toolset + prompts are assembled from
      // (lazy-loaded inside bootBriefs; nothing here is touched when inert).
      cognition: {
        searchPipeline,
        syncStatus,
        analyticsDb,
        indexDb,
        // Read-worker gate for `lookup_people`; the Brain wraps its calls at
        // background priority so background runs never jump ahead of interactive.
        personLookupGate: ioGate,
        // The knowledge engine's per-tick ledger scans, off the main event loop.
        knowledgeSelectionReads: ioGate,
        // The orientation page each run opens with, off the main event loop.
        knowledgeContextReads: ioGate,
        // The collision sweep's ledger-wide candidate selection, off the main event loop.
        collisionSweepReads: ioGate,
        // The background agent's temporal window reads, off the main event loop.
        temporalStoreReads: ioGate,
        getEntailmentVerifier: (signal) =>
          labFeatureEnabled(db, "brain") ? entailmentService.get(signal) : Promise.resolve(null),
        validateAnnotationEvidence,
        policyStore: subscriptionsPolicyStore,
      },
    },
    morningBrief: {
      getConversationPort: () => agentLifecycle.routeDeps.agentService ?? null,
    },
    interactiveWrite: {
      setProfile: (profile) => agentLifecycle.setInteractiveWriteProfile(profile),
    },
    getLegacySweepOverrides: () => configStore.get().brain?.sweeps ?? {},
  });

  const configOrchestrator = new ConfigChangeOrchestrator({
    db,
    writeGate,
    getIndexerProxy: () => indexerLifecycle.indexerProxy,
    inferenceRegistry,
    applyEmbedSwap: () => indexerLifecycle.applyEmbedSwap(),
    applyAgentSwap: () => agentLifecycle.applyAgentSwap(),
  });
  configOrchestrator.attachServer(wsServer);
  configOrchestrator.register(configStore);

  // Keep the inference registry in sync with config changes so resolve()
  // always reflects the latest assignments and backends.
  configStore.onChange((_before, after) => {
    inferenceRegistry.loadConfig(after);
    imageSearch?.configChanged();
    imageCaptions?.configChanged();
  });

  // An installed model or native OCR can be assigned immediately. Start
  // after subscribing so the first assignment works without a restart.
  if (localModelSetup) {
    void localModelSetup.run();
    setInterval(() => void localModelSetup.run(), 10 * 60_000).unref();
  }

  // Re-verify the transcriber when its assignment or any backend changes, so
  // the role's "configured, but unavailable" reason is current and the log says
  // at once that a new backend cannot transcribe. The registry's reload above
  // has already dropped the verdicts of every backend whose address changed.
  configStore.onChange((before, after) => {
    const changed = (read: (c: OmnesisConfig) => unknown) =>
      JSON.stringify(read(before)) !== JSON.stringify(read(after));
    if (
      changed((c) => c.inference?.assignments?.transcriber) ||
      changed((c) => c.inference?.backends) ||
      changed((c) => c.inference?.allowRemoteInference)
    ) {
      void verifyTranscriberAssignment(inferenceRegistry).catch((err) => {
        log.warn(
          `Transcriber verification failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  });

  applySelfConfigLive(configStore, writeGate);

  // Remember replaced model assignments for the picker's "Recently used"
  // section. Sidecar-file only — never writes the config, so no loop.
  configStore.onChange((before, after) => {
    modelHistory.recordChanges(before, after);
  });

  // Hot-swap the APNs client when `gateway.apns` is added/changed/removed.
  // Lets `omnesis push setup` activate (and `push test` validate) direct push
  // without a gateway restart, mirroring the model/cutoff hot-reload paths.
  configStore.onChange((before, after) => {
    if (JSON.stringify(before.gateway?.apns) === JSON.stringify(after.gateway?.apns)) return;
    // Single source of truth: rebuild once, point both consumers at it. The
    // push transport takes the new client directly; the needs-auth notifier
    // reads `liveApnsClient` through a thunk.
    liveApnsClient = buildApnsClient(after);
    pushTransport.setApnsClient(liveApnsClient);
    log.info(
      `APNs config changed — iOS push delivery is now ${after.gateway?.apns ? "enabled" : "disabled"}`,
    );
  });

  configStore.onChange((before, after) => {
    if (JSON.stringify(before.gateway?.fcm) === JSON.stringify(after.gateway?.fcm)) return;
    liveFcmClient = buildFcmClient(after);
    log.info(
      `FCM config changed — Android push delivery is now ${after.gateway?.fcm ? "enabled" : "disabled"}`,
    );
  });

  // Initial reconcile at boot so a newly-loaded config is projected onto the
  // DB before the first WS connection lands.
  const bootReport = await reconcileConfig(db, writeGate, config);
  if (bootReport.sourcesUpdated > 0) {
    log.info(
      `Config reconcile at boot: ${bootReport.sourcesUpdated} source row${bootReport.sourcesUpdated === 1 ? "" : "s"} updated from file`,
    );
  }

  // The bootstrap resolved TLS before createServer, so pairing advertises the
  // same certificate fingerprint that the listener already serves.

  // WebSocket routes are ordinary app routes, so they are registered before the
  // startup dispatcher activates this app. Each listener hands its upgrades to
  // one dispatcher, which runs them through those routes.
  const dispatchUpgrade = createUpgradeDispatcher((request, env) => app.fetch(request, env));

  mountDeviceWsRoute(app, wsServer, upgradeWebSocket);
  const realtimeService = new RealtimeService({
    isEnabled: () => labFeatureEnabled(db, "realtimeCalling"),
    beginModelCall: () => inferenceRegistry.health.beginCall("speech-to-speech"),
    getConfig: () => configStore.get(),
    getApiKey: (backend) => inferenceRegistry.getBackendApiKey(backend),
    getAgent: () => agentLifecycle.routeDeps.agentService,
    isAuthorized: (token, callerId) => {
      const auth = lookupToken(db, token);
      return (
        !!auth &&
        auth.scopes.includes(SCOPE_ADMIN) &&
        callerId === `token:${auth.id}` &&
        deviceToolCaller(getDevice(db, auth.deviceId)).kind === "operator"
      );
    },
    recordUsage: (usage, model) => {
      void writeGate
        .recordCognitionSpend(cognitionSpendDay(Date.now()), "realtime-voice", model, usage)
        .catch(() => {
          log.warn("Could not record realtime voice usage");
        });
    },
    recordLiveUsage: (sample) => writeGate.recordLiveVoiceUsage(sample),
  });
  mountRealtimeRoutes(app, realtimeService, upgradeWebSocket);

  const server = boot.listener.server;
  scheduler.schedule(createTlsLifecycleTask(tlsLifecycle));
  if (tailscaleEmbed) {
    // The helper forwards to a private socket served by the same app, with the
    // same WebSocket routes and drain tracking as the main listener.
    await tailscaleEmbed.attach({
      listener: getRequestListener((request, env) => boot.listener.handle(request, env)),
      upgrade: (req, socket, head) =>
        boot.listener.admitUpgrade(req, socket, () => dispatchUpgrade(req, socket, head)),
      onServer: (tailnetServer) => httpShutdown.attach(tailnetServer),
    });
  }
  boot.signal.throwIfAborted();

  wsServer.start();

  const listenPort =
    typeof server.address() === "object" && server.address() !== null
      ? (server.address() as AddressInfo).port
      : PORT;
  cloudListenPort = listenPort;
  if (!cloudRelayInitializationFailed && !cloudRelayManagement?.hasSavedConfiguration()) {
    try {
      boot.signal.throwIfAborted();
      acmeController = await createGatewayAcmeController(process.env, {
        configDir,
        activate: async (material) => {
          if (!activeServer.listening) throw new Error("The gateway TLS listener is not available");
          publicSni.activate(material);
        },
      });
    } catch (error) {
      if (boot.signal.aborted) {
        acmeCleanup.captureFailure(error);
        throw error;
      }
      if (acmeCleanup.captureFailure(error))
        log.error("Public ACME startup cleanup is unconfirmed; relay startup is disabled");
      else log.warn("Public ACME configuration is invalid; direct gateway TLS remains available");
    } finally {
      boot.ownCleanup(acmeCleanup);
    }
    boot.signal.throwIfAborted();
    if (!acmeCleanup.hasTerminalFailure()) {
      try {
        boot.signal.throwIfAborted();
        cloudTunnel = startGatewayCloudTunnel(`https://localhost:${listenPort}`, {
          ...process.env,
          OMNESIS_CONFIG_DIR: configDir,
        });
      } catch (error) {
        if (boot.signal.aborted) {
          tunnelCleanup.captureFailure(error);
          throw error;
        }
        if (tunnelCleanup.captureFailure(error))
          log.error("Cloud relay startup cleanup is unconfirmed; public relay startup is disabled");
        else
          log.warn(
            "Cloud relay environment configuration is incomplete; direct gateway access remains available",
          );
      }
      if (acmeController && !tunnelCleanup.hasTerminalFailure())
        scheduler.schedule(createAcmeRenewalTask(acmeController));
    }
  } else if (!relayCleanup.hasTerminalFailure()) {
    boot.signal.throwIfAborted();
    cloudRelayManagement?.start();
  }

  // Advertise the gateway on the LAN via mDNS so same-LAN collectors with
  // no OMNESIS_GATEWAY_URL auto-discover it, and the portal is reachable at
  // https://<hostname>:<port>. See `mdnsAdvertisingEnabled` for the opt-outs.
  const mdnsCfg = config.gateway?.mdns;
  if (mdnsAdvertisingEnabled(mdnsCfg)) {
    const mdnsHostname = mdnsCfg?.hostname ?? DEFAULT_MDNS_HOSTNAME;
    advertiser = new MdnsAdvertiser();
    // The advertiser owns the mDNS log line: it logs the advertised service on
    // success and a warning when it skips (e.g. a host that can't enumerate
    // interfaces). Don't log "advertising" here — start() may have skipped.
    advertiser.start({
      port: listenPort,
      hostname: mdnsHostname,
      serviceName: mdnsCfg?.serviceName ?? osHostname(),
      fingerprintSha256: tlsLifecycle.fingerprintSha256(),
    });
  }

  // Construct handles for shutdown now, but retain the repair-before-backfill barrier.
  const deferredStartupTasks = new DeferredStartupTasks();
  const scheduleAfterRepairs = <TArgs, TResult>(task: PeriodicTask<TArgs, TResult>) =>
    deferredStartupTasks.defer(() => scheduler.schedule(task));
  // Backfill drip loops as Scheduler-registered PeriodicTasks. Each task
  // orchestrates compute → writer via the Scheduler's runners; the heavy
  // SQL never lands on the main thread (one task per loop, idle/active
  // duty cycle expressed via PeriodicTask.idlePeriodMs).
  //
  // Interval / batchSize / idleDelay for every task is operator-tunable
  // via `gateway.backfill.*` in `omnesis.json`. Defaults — and the
  // per-knob rationale that explains them — live in `runtime-settings.ts`.
  // Near-dup is the one exception: its config is resolved lazily on every
  // tick so a config reload picks up new tunables without re-spawning the
  // task graph (the `getNearDupConfig` getter); the backfill scheduler
  // cadences themselves still require a gateway restart since
  // PeriodicTask reads `periodMs` once at construction.
  const transcriptionVocabularyTask = createTranscriptionVocabularyTask({
    ioGate,
    cpuGate,
    writeGate,
    getSettings: () => resolveVocabularySettings(configStore.get()),
    log: log.child("transcription-vocabulary"),
  });
  deferredStartupTasks.defer(() =>
    scheduleTranscriptionVocabulary({
      scheduler,
      eventBus,
      task: transcriptionVocabularyTask,
      enabled: () => transcriptionVocabularyService.enabled(),
    }),
  );
  const transcriptionVocabularyJob = periodicJob(transcriptionVocabularyTask, {
    scheduler,
    displayName: "Transcription vocabulary",
    description: "Build personal vocabulary hints in bounded background batches.",
    isDisabled: () => !transcriptionVocabularyService.enabled(),
    category: "search",
    tracker: new StatelessTracker(),
  });

  const backfillBundle = createBackfillTasks(
    {
      canGrow: storageCanGrow,
      writeGate,
      ioGate,
      cpuGate,
      log: log.child("backfill"),
      ...backfillOptsFromRuntime(runtime),
      getNearDupConfig: () => resolveNearDupConfig(configStore.get().nearDuplicates),
      // Optional model-based people judgements belong to the Brain. Deterministic
      // people matching remains available without it. Recheck the actual live
      // gate before constructing a provider, so a hidden Brain assignment cannot
      // buy automatic completions while the Brain is off.
      getCompletionProvider: () => {
        const provider = loadBrainCompletionProvider(
          inferenceRegistry,
          chatRoleReadinessDeps,
          {
            health: inferenceRegistry.health,
            configDir,
            codexRuntimeService,
            claudeCodeService,
            getBackendApiKey: (key) => inferenceRegistry.getBackendApiKey(key),
          },
          () => labFeatureEnabled(db, "brain"),
        );
        return provider
          ? withSpendRecording(provider, recordCompleterSpend("token-identity"))
          : null;
      },
      // The merge judge asks the decision model, which is not a Brain feature:
      // it runs whenever an operator turns it on and a decision model is assigned.
      getDecision: () => decisionService.get(),
      getMergeJudgeMode: () => configStore.get().gateway?.backfill?.mergeCandidates?.judge ?? "off",
      getMergeJudgeThresholds: () =>
        configStore.get().gateway?.backfill?.mergeCandidates?.judgeThresholds,
      readDb: db,
      backgroundWorkerNice: runtime.backgroundWorkerNice,
      ...(storageEncryption.mainDbKey ? { derivedStoreKey: storageEncryption.mainDbKey } : {}),
    },
    scheduler,
  );
  const backfillHandles = backfillBundle.tasks.map((t) => scheduleAfterRepairs(t));

  // ── Near-dup integration: event-bus buffer + boot algo-bump ───────────
  //
  // Each doc-upsert event records the doc id in an in-memory buffer; the
  // `nearDupInboxFlushTask` below drains it into `near_dup_inbox` in
  // coalesced, background-priority batches. Doing the enqueue off the hot
  // path is what keeps bulk ingest from parking the writer.
  // Eligibility filtering + reason picking live in
  // `near-dupes/event-handler.ts`; the FK cascade on the near-dup tables
  // handles document deletes automatically (no inbox row needed).
  const nearDupInboxBuffer = createNearDupInboxBuffer({ log: log.child("near-dup") });
  const offNearDupInbox = subscribeNearDupInbox({
    eventBus,
    buffer: nearDupInboxBuffer,
    getConfig: () => resolveNearDupConfig(configStore.get().nearDuplicates),
  });

  // Boot-time near-dup algo-bump. If the persisted algorithm version
  // disagrees with the code-declared version, bulk-enqueue every
  // eligible doc for re-processing. Idempotent: a no-op when versions
  // already match.
  //
  // The DF rebuild is NOT run at boot — `backfill.nearDupDfRefresh`
  // fires it asynchronously 30 s after start-up. Until DF lands, the
  // compute drip parks at idle (see `nearDupComputeTask`), so the
  // inbox queue accumulates safely without producing degenerate
  // zero-weight signatures.
  const bumpNearDupAlgo = async (): Promise<void> => {
    const config = resolveNearDupConfig(configStore.get().nearDuplicates);
    if (config.enabled) {
      try {
        const result = await writeGate.bumpNearDupAlgo(config);
        if (result.enqueued > 0) {
          // Prime the BackgroundJob tracker immediately so the portal
          // UI reflects the real inbox depth from t=0 rather than
          // briefly showing "0 remaining" until the first periodic
          // compute tick (~5-7 s later) syncs ground truth.
          backfillBundle.primeTrackers.nearDupCompute.setRemaining(result.enqueued);
          log.info(
            `near-dup boot: algo ${result.bumpedFrom ?? "<fresh>"} -> ${config.algorithm.algoVersion}, ${result.enqueued} docs enqueued`,
          );
        }
      } catch (err) {
        log.error(
          `near-dup boot algo-bump failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  // Token-usage flush — periodic drain of the buffer the auth middleware
  // fills. One task replaces the inline Map+coalesce in server.ts.
  const tokenUsageBundle = tokenUsageFlushTask(
    {
      buffer: tokenUsageBuffer,
      writeGate,
      log: log.child("auth-flush"),
    },
    scheduler,
  );
  const tokenUsageHandle = scheduleAfterRepairs(tokenUsageBundle.task);

  const principalCredentialUsageBundle = principalCredentialUsageFlushTask(
    {
      buffer: principalCredentialUsageBuffer,
      writeGate,
      log: log.child("principal-credential-usage-flush"),
    },
    scheduler,
  );
  const principalCredentialUsageHandle = scheduleAfterRepairs(principalCredentialUsageBundle.task);

  // Near-dup inbox flush — drains the buffer the event-bus subscriber fills
  // into coalesced, background-priority `near_dup_inbox` inserts.
  const nearDupInboxFlushBundle = nearDupInboxFlushTask(
    {
      buffer: nearDupInboxBuffer,
      writeGate,
      log: log.child("near-dup-flush"),
    },
    scheduler,
  );
  const nearDupInboxFlushHandle = scheduleAfterRepairs(nearDupInboxFlushBundle.task);

  // Derivation backlog + SLA. Reports, per derivation stage, how much is
  // outstanding and how long the oldest document has waited — the quantity the
  // cognition readiness barrier is written against, so a run claimed on partial
  // graph context has a visible cause on the background-jobs page.
  const derivationSlaBundle = derivationSlaTasks(
    {
      db,
      log: log.child("derivation-sla"),
      getBarrierMs: () => resolveBrainSettings(configStore.get().brain).derivationBarrierMs,
      isBarrierActive: () =>
        briefsFeatureStatus(inferenceRegistry, chatRoleReadinessDeps, () =>
          labFeatureEnabled(db, "brain"),
        ).active,
    },
    scheduler,
  );
  const derivationSlaHandles = derivationSlaBundle.tasks.map((t) => scheduleAfterRepairs(t));

  // Ingest wakes the derivation drips, so a document arriving into an empty queue
  // is derived promptly rather than after the drips' idle backoff — the wait the
  // cognition readiness barrier would otherwise sit through.
  deferredStartupTasks.defer(() => {
    subscribeDerivationNudge({ eventBus, scheduler, activeStages: activeDerivationStages });
    return { stop() {} };
  });

  // Indexer wake — Scheduler debounces the wake signal and pings the
  // worker (which still owns the cycle). Replaces the worker-side
  // debounce timer in workers/indexer-worker.ts.
  const indexerWakeBundle = indexerWakeTask(
    {
      pingWorker: () => indexerLifecycle.indexerProxy?.wake(),
      log: log.child("indexer-wake"),
    },
    scheduler,
  );
  const indexerWakeHandle = scheduler.registerWakeable(indexerWakeBundle.task);
  // Track for shutdown cleanup. (Periodic + wakeable handles get disposed
  // when the Scheduler disposes; explicit refs let TypeScript see them
  // as live until then.)
  void backfillHandles;
  void tokenUsageHandle;
  void principalCredentialUsageHandle;
  void indexerWakeHandle;

  // TTL cleanup sweeps. DB periodics cover pairings, sessions, tokens, and
  // private notification content (hourly active / 6h idle); the notification
  // sweep also runs immediately at startup. In-memory auth/import flow registries
  // run every 5min active / 30min idle.
  const cleanupBundle = createCleanupTasks(
    {
      writeGate,
      authFlows,
      importFlows,
      log: log.child("cleanup"),
    },
    scheduler,
  );
  // Published filter lists are replaced by writing a new version beside the old
  // one; this collects the versions nothing reads any more.
  const filterListSweepTask = createFilterListSweepTask({
    writeGate,
    log: log.child("filter-lists"),
  });
  scheduleAfterRepairs(filterListSweepTask);
  const filterListSweepJob = periodicJob(filterListSweepTask, {
    scheduler,
    displayName: "Filter list cleanup",
    description:
      "Deletes replaced versions of the lists sources publish for their filterable fields.",
    category: "infra",
    tracker: new StatelessTracker(),
  });
  // The filter rows of records no sync page wrote: an upgrade's records, an
  // account whose declaration changed, records another write changed.
  const filterValuesTask = createFilterValuesTask({
    ioGate,
    writeGate,
    active: () => sourceFilterIndexingActive(db),
    log: log.child("filter-values"),
  });
  scheduleAfterRepairs(filterValuesTask);
  const filterValuesJob = periodicJob(filterValuesTask, {
    scheduler,
    displayName: "Filter rows",
    description:
      "Writes the indexed filter details of records that were stored without them, so filter counts and previews stay fast.",
    category: "infra",
    tracker: new StatelessTracker(),
  });
  const pushWakeRetryHandle = scheduleAfterRepairs(pushWakeRetryBundle.task);
  const cleanupHandles = cleanupBundle.tasks.map((t) => scheduleAfterRepairs(t));
  void cleanupHandles;
  void pushWakeRetryHandle;

  // Disposable operational history is pruned by one bounded background unit per
  // tick. The task exists even when disabled (the default), so a live config edit
  // can enable or shorten retention without restarting the gateway.
  // A migration that retires a class of runs can delete their rows but not their
  // transcript files — it has no filesystem. It leaves the ids behind; this is
  // where they are collected, now that the directory is in scope. Not awaited:
  // the files are debug artifacts, and a gateway must not wait on their deletion
  // to start serving.
  void drainTranscriptEvictions(db, retentionTranscripts, writeGate);

  const activityRetentionBundle = createActivityRetentionTask(
    {
      writeGate,
      transcripts: retentionTranscripts,
      pruneConversations: (cutoffMs, limit) => agentLifecycle.pruneConversations(cutoffMs, limit),
      getConfig: () => configStore.get(),
      log: log.child("activity-retention"),
    },
    scheduler,
  );
  scheduleAfterRepairs({
    name: "storage.history-cleanup.tick",
    runner: "main",
    priority: "background",
    periodMs: 1_000,
    initialArgs: undefined,
    run: async () => {
      const result = await historyCleanup.sweep();
      if (result.hasMore && result.progressed)
        scheduler.kickPeriodic("storage.history-cleanup.tick");
      return { kind: "done", value: undefined };
    },
  });
  const activityRetentionHandle = scheduleAfterRepairs(activityRetentionBundle.task);
  void activityRetentionHandle;
  configStore.onChange((_before, _after, changedPaths) => {
    if (
      changedPaths.some(
        (path) =>
          path === "/activityRetention" ||
          path.startsWith("/activityRetention/") ||
          path === "/brain/transcriptRetention",
      )
    ) {
      scheduler.kickPeriodic(activityRetentionBundle.task.name);
    }
  });

  // A source snapshot's omissions are recorded with a deadline, never applied.
  // This is what spends the deadline: one bounded batch per tick at background
  // priority, so a wholesale absence drains over ticks and stays behind admission
  // control instead of parking the writer on a catch-up burst.
  const absenceSweepBundle = createAbsenceSweepTask(
    {
      getImportPolicy: () =>
        captureAbsenceImportPolicy(configStore.get(), configStore.captureRevisionFence()),
      writeGate,
      ioGate,
      indexWriteGate: workerCoordinatedIndexWriteGate(
        indexDb,
        (sourceId) => indexerLifecycle.deleteSourceIndex(sourceId),
        (id, limit, sourceDeleted) =>
          indexerLifecycle.deleteDocumentIndexBatch(id, limit, sourceDeleted),
        (ids, limit, sourceDeleted) =>
          indexerLifecycle.deleteDocumentsIndexBatch(ids, limit, sourceDeleted),
      ),
      analyticsDb,
      cascadeCognitionFor: (documentIds) =>
        cascadeDeletedDocuments(db, writeGate, previewStore, documentIds),
      getMinObservations: () =>
        resolveRuntimeSettings(configStore.get()).snapshotAbsenceMinObservations,
      getMinAgeMs: () => resolveRuntimeSettings(configStore.get()).snapshotAbsenceMinAgeMs,
      deletionGraceMs: resolveRuntimeSettings(configStore.get()).snapshotAbsenceDeletionGraceMs,
      log: log.child("absence"),
    },
    scheduler,
  );
  const absenceSweepHandle = scheduleAfterRepairs(absenceSweepBundle.task);

  // The backstop behind every delete path's preview cascade: previews whose
  // document is gone, left by a crash between the two deletes.
  const stopOrphanPreviewSweep = previewStore
    ? scheduleOrphanPreviewSweep(db, previewStore, {
        firstDelayMs: 5 * 60 * 1000,
        intervalMs: 6 * 60 * 60 * 1000,
      })
    : undefined;
  void absenceSweepHandle;
  configStore.onChange((_before, _after, changedPaths) => {
    if (changedPaths.some((path) => path.startsWith("/gateway/snapshotAbsence"))) {
      scheduler.kickPeriodic(absenceSweepBundle.task.name);
    }
  });

  // Legacy analytics rows whose account is provable are labelled here, one
  // bounded batch per table per tick, so a history no sync page revisits is
  // still attributed in full rather than only as far as traffic carries it.
  const ownershipRepairBundle = createOwnershipRepairTask(
    { analyticsDb, log: log.child("analytics") },
    scheduler,
  );
  scheduleAfterRepairs(ownershipRepairBundle.task);

  // Recover inference backends that were unreachable at boot (or during a
  // transient network blip) without a restart or a manual /probe. The
  // per-backend exponential backoff lives in InferenceRegistry.reprobeUnavailable.
  const backendReprobeBundle = createBackendReprobeTask(
    {
      registry: inferenceRegistry,
      log: log.child("inference:reprobe"),
      reconcileAgent: async () => {
        await agentLifecycle.reactivateAgentIfAvailable();
      },
      verifyTranscriber: () => verifyTranscriberAssignment(inferenceRegistry),
    },
    scheduler,
  );
  const backendReprobeHandles = backendReprobeBundle.tasks.map((t) => scheduleAfterRepairs(t));
  void backendReprobeHandles;

  const subscriptionDeliveryConfig = config.gateway?.subscriptions;
  const optionalEnvInt = (name: string): number | undefined => {
    const value = process.env[name];
    if (!value) return undefined;
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  };
  const subscriptionDeliveryService = new SubscriptionDeliveryService({
    writeGate,
    transport: wsServer,
    getDevice: (deviceId) => getDevice(db, deviceId),
    policyStore: subscriptionsPolicyStore,
    log: log.child("subscriptions:delivery"),
    isEnabled: () => storageCanGrow() && labFeatureEnabled(db, "watches"),
    reevaluatePendingWatchPolicies: () =>
      subscriptionService?.reevaluatePendingWatchPolicies() ?? Promise.resolve(0),
    reapplyOperatorApprovals: () =>
      subscriptionService?.reapplyOperatorApprovals() ?? Promise.resolve(0),
    onExpired: () => portalSignals.publish("watches"),
    config: {
      maxAttempts: subscriptionDeliveryConfig?.maxDeliveryAttempts,
      baseBackoffMs: subscriptionDeliveryConfig?.deliveryBaseBackoffMs,
      maxBackoffMs: subscriptionDeliveryConfig?.deliveryMaxBackoffMs,
    },
  });
  const subscriptionDeliveriesBundle = createSubscriptionDeliveriesTask(
    {
      service: subscriptionDeliveryService,
      intervalMs: optionalEnvInt("OMNESIS_SUBSCRIPTION_DELIVERY_INTERVAL_MS"),
      idleMs: optionalEnvInt("OMNESIS_SUBSCRIPTION_DELIVERY_IDLE_MS"),
      startDelayMs: optionalEnvInt("OMNESIS_SUBSCRIPTION_DELIVERY_START_DELAY_MS"),
      onError: (error) => {
        log
          .child("subscriptions:delivery")
          .warn(`delivery drain failed: ${error instanceof Error ? error.message : String(error)}`);
      },
    },
    scheduler,
  );
  const subscriptionDeliveryHandles = subscriptionDeliveriesBundle.tasks.map((task) =>
    scheduleAfterRepairs(task),
  );
  void subscriptionDeliveryHandles;
  const mcpEventDeliveryService = new McpEventDeliveryService({
    writer: writeGate,
    transport: mcpEventsTransport,
    isEnabled: () => storageCanGrow() && labFeatureEnabled(db, "watches"),
    maySend: (delivery) => webhookDeliveryMaySend(db, delivery, Date.now()),
    sweepRevokedConnections: () =>
      connectionWatches?.sweepRevokedConnections() ?? Promise.resolve(0),
    sweepIntervalMs: optionalEnvInt("OMNESIS_MCP_EVENTS_SWEEP_INTERVAL_MS"),
    timing: webhookDeliveryTimingFromEnv(process.env) ?? undefined,
    onWatchHookSuspended: (suspension) => notifyWatchHookSuspended(pushBroadcaster, suspension),
    log: log.child("mcp-events"),
  });
  const mcpEventDeliveriesBundle = createMcpEventDeliveriesTask(
    {
      service: mcpEventDeliveryService,
      intervalMs: optionalEnvInt("OMNESIS_MCP_EVENTS_DELIVERY_INTERVAL_MS"),
      idleMs: optionalEnvInt("OMNESIS_MCP_EVENTS_DELIVERY_IDLE_MS"),
      startDelayMs: optionalEnvInt("OMNESIS_MCP_EVENTS_DELIVERY_START_DELAY_MS"),
      onError: (error) => {
        log
          .child("mcp-events")
          .warn(`delivery drain failed: ${error instanceof Error ? error.message : String(error)}`);
      },
    },
    scheduler,
  );
  for (const task of mcpEventDeliveriesBundle.tasks) scheduleAfterRepairs(task);
  // No push stream outlives the gateway that served it, and no delivery
  // ticket outlives Watches being off, however the last run ended.
  await writeGate.closeAllMcpEventStreams(Date.now());
  if (!labFeatureEnabled(db, "watches")) {
    await writeGate.revokeMcpEventTickets({
      scope: { kind: "all" },
      reason: "watches_off",
      now: Date.now(),
    });
  }
  const streamClosedMs = optionalEnvInt("OMNESIS_TEST_MCP_EVENTS_STREAM_CLOSED_MS");
  const firingFollowUps = new FiringFollowUpService({
    db,
    writer: writeGate,
    publisher: pushBroadcaster,
    isEnabled: () => labFeatureEnabled(db, "watches"),
    ...(streamClosedMs === undefined ? {} : { streamClosedMs }),
    log: log.child("watch-follow-up"),
  });
  const firingFollowUpTask = {
    name: "watches.firingFollowUp",
    runner: "main" as const,
    priority: "background" as const,
    periodMs: optionalEnvInt("OMNESIS_WATCH_FOLLOW_UP_INTERVAL_MS") ?? 60_000,
    startDelayMs: 30_000,
    latencyBudgetMs: 60_000,
    initialArgs: undefined,
    isIdle: (result: { claimed: number }) => result.claimed === 0,
    async run() {
      return { kind: "done" as const, value: await firingFollowUps.runOnce() };
    },
  };
  scheduleAfterRepairs(firingFollowUpTask);
  const firingFollowUpJob = periodicJob(firingFollowUpTask, {
    scheduler,
    displayName: "Watch firing follow-up",
    description:
      "Tells you about a watch firing no agent handled: one with no route, one that could not be delivered, one that waited 10 minutes for its app to open its push stream, or one sent to an app that did not ask about it within 30 minutes. A firing waiting for an app that checks for them itself is not one; an app that stopped checking is told about once.",
    category: "watches",
    tracker: new StatelessTracker(),
  });
  const sourceStoppedNotifier = new SourceStoppedNotifier({
    frontiers: sourceFrontiers,
    writeGate,
    publisher: pushBroadcaster,
    sourceName: (sourceId, sourceType) => {
      const meta = getSourceMeta(db);
      return meta[sourceId]?.label?.trim() || meta[sourceType]?.label?.trim() || sourceType;
    },
    // A lapsed sign-in and an overdue phone check have reminders of their own.
    // Neither says that a watch is waiting, so that is always said here.
    toldElsewhere: ({ source, contributor, watches }) =>
      watches.length === 0 &&
      (listMobilePermissionHealthForSource(db, source.id).some(
        (row) => row.deviceId === contributor.deviceId,
      ) ||
        listSyncStatesForSource(db, source.id).some(
          (row) => row.last_error !== null && isAuthFailureMessage(row.last_error),
        )),
    locale: gatewayLocale,
  });
  const sourceStoppedTask = {
    name: "sources.stopped",
    runner: "main" as const,
    priority: "background" as const,
    periodMs: 5 * 60_000,
    startDelayMs: 5 * 60_000,
    latencyBudgetMs: 60_000,
    initialArgs: undefined,
    isIdle: (result: { notified: number }) => result.notified === 0,
    async run() {
      return { kind: "done" as const, value: await sourceStoppedNotifier.scan() };
    },
  };
  scheduleAfterRepairs(sourceStoppedTask);
  const sourceStoppedJob = periodicJob(sourceStoppedTask, {
    scheduler,
    displayName: "Stopped sources",
    description:
      "Tells you once when a source has been silent for much longer than usual or holds up a watch, and asks about a phone or browser that has sent nothing for two weeks.",
    category: "auth",
    tracker: new StatelessTracker(),
  });
  const sourcePermissionReminderTask = {
    name: "auth.mobilePermissionReminders",
    runner: "main" as const,
    priority: "background" as const,
    periodMs: sourcePermissionReminderConfig.scanIntervalMs,
    startDelayMs: sourcePermissionReminderConfig.scanIntervalMs,
    latencyBudgetMs: 60_000,
    initialArgs: undefined,
    isIdle: (result: { notified: number }) => result.notified === 0,
    async run() {
      return { kind: "done" as const, value: await mobilePermissionNotifier.scan() };
    },
  };
  const sourcePermissionReminderHandle = scheduleAfterRepairs(sourcePermissionReminderTask);
  void sourcePermissionReminderHandle;
  const sourcePermissionReminderJob = periodicJob(sourcePermissionReminderTask, {
    scheduler,
    displayName: "Mobile permission reminders",
    description: "Retries durable mobile source permission-health reminders with backoff.",
    category: "auth",
    tracker: new StatelessTracker(),
  });
  const answerCompletionDeliveryService = new AnswerCompletionDeliveryService({
    writeGate,
    transport: wsServer,
    getDevice: (id) => getDevice(db, id),
    assertTaskScopeCurrent: (taskId) => assertAnswerTaskReleaseCurrent(db, taskId),
    log: log.child("privacy:completion-delivery"),
  });
  const answerCompletionDeliveryHandle = scheduleAfterRepairs({
    name: "privacy.completionDeliveryDrain",
    runner: "main",
    priority: "background",
    periodMs: 3_000,
    idlePeriodMs: 30_000,
    startDelayMs: 8_000,
    latencyBudgetMs: 60_000,
    initialArgs: undefined,
    isIdle: (count) => count === 0,
    async run() {
      try {
        const count = await answerCompletionDeliveryService.drainOnce();
        return { kind: "done", value: count };
      } catch (error) {
        log
          .child("privacy:completion-delivery")
          .warn(`delivery drain failed: ${error instanceof Error ? error.message : String(error)}`);
        return { kind: "done", value: 0 };
      }
    },
  });
  void answerCompletionDeliveryHandle;

  // ── Background-jobs registry: register Scheduler-backed jobs ────────
  // Worker-hosted jobs (indexer cycle / reconcile / reindex-missing)
  // register themselves separately once the indexer proxy is constructed
  // inside startIndexer() — the registry is the same instance.
  backgroundJobs.registerAll([
    transcriptionVocabularyJob,
    ...backfillBundle.jobs,
    tokenUsageBundle.job,
    principalCredentialUsageBundle.job,
    nearDupInboxFlushBundle.job,
    indexerWakeBundle.job,
    ...cleanupBundle.jobs,
    filterListSweepJob,
    filterValuesJob,
    pushWakeRetryBundle.job,
    activityRetentionBundle.job,
    absenceSweepBundle.job,
    ownershipRepairBundle.job,
    ...backendReprobeBundle.jobs,
    ...subscriptionDeliveriesBundle.jobs,
    ...mcpEventDeliveriesBundle.jobs,
    firingFollowUpJob,
    sourcePermissionReminderJob,
    sourceStoppedJob,
    ...derivationSlaBundle.jobs,
    noteAgentDrainJob,
  ]);

  // Single top-level shutdown coordinating indexer + background loops + dbs.
  // Order: drain backfill + indexer first (they may emit writes through the
  // writer worker in Phase 2+), then dispose the writer worker, then close
  // the main-thread DB handles.
  //
  // Wallclock cap: 60 seconds. A timeout records a failed stop; accepted owned
  // process proofs still settle before exit, and terminal cleanup uncertainty
  // retains the PID and lease for review. Per-stage runners apply their own
  // 5s fallback. The ordinary shutdown budget comfortably clears the
  // indexer flush-save (its own 20s budget — a large HNSW graph rewrites the
  // whole ~GB file) plus the backup/export/agent drains ahead of it and the
  // dispose + sidecar encrypt after it, so the clean-exit path wins over the
  // timeout even on a big install, within the service manager's stop timeout.
  const SHUTDOWN_TIMEOUT_MS = GATEWAY_SHUTDOWN_BUDGET_MS;

  /**
   * How long a stop waits for the compiles already running.
   *
   * A small fraction of the umbrella above, because a compile is minutes long and
   * the stop is not: waiting for one would spend the whole budget and reach the
   * hard timeout with the databases still open, which trades a clean stop for a
   * compile that gets killed regardless. Ten seconds catches the one that was
   * nearly finished and gives up on the rest, which is the trade worth making.
   */
  const COMPILE_DRAIN_TIMEOUT_MS = 10_000;

  const doShutdown = async (): Promise<void> => {
    const optionalCleanup = [
      {
        owner: relayCleanup,
        warning: "Optional relay cleanup deferred; direct gateway shutdown continues",
      },
      {
        owner: acmeCleanup,
        warning: "ACME DNS cleanup deferred to the persisted challenge journal",
      },
      { owner: tunnelCleanup, warning: "Cloud relay tunnel cleanup failed" },
      { owner: doctorCleanup, warning: "Host security audit cleanup is unconfirmed" },
      { owner: tailnetCleanup, warning: "Embedded Tailscale cleanup is unconfirmed" },
      { owner: transcriberCleanup, warning: "Transcriber process cleanup is unconfirmed" },
    ];
    const optionalDrain = Promise.allSettled(
      optionalCleanup.map(({ owner }) => ownedProcessShutdown.join(owner)),
    );
    // Stop admitting HTTP requests and WebSocket frames while their services
    // still exist. This drain is bounded so a streaming client cannot consume
    // the entire shutdown budget before the indexer has persisted its graph.
    wsServer.stop();
    collectorDescriptors.close();
    const httpDrain = httpShutdown.close(server, 5_000);
    const localMcpDrain = localMcp.close(5_000);
    // The optional Tailscale owner drains its listener and joins its helper
    // alongside HTTP; its closure proof also participates in the shutdown fence.
    const [httpDrained] = await Promise.all([httpDrain, realtimeService.dispose(), localMcpDrain]);
    if (!httpDrained) log.warn("HTTP shutdown drain timed out; remaining connections closed");
    try {
      await historyCleanup.dispose();
    } catch (error) {
      log.error(
        `Storage cleanup shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      await app.close();
    } catch (error) {
      log.error(
        `Route resource cleanup failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      );
    }
    await sqlQueryRunner.close();
    await ownedProcessShutdown.join(tlsCleanup);
    // A warm still scanning competes with the sidecar persist below for I/O and
    // the shutdown budget; its thread is throwaway, so stop it first — after the
    // lexical index service, because a settled warm starts the service's build.
    await lexicalIndexService?.stop();
    await searchCacheWarm?.terminate();
    // Stop accepting compiles first, so nothing new starts while the rest of this
    // runs. A compile accepted now cannot finish, and reaches its caller as a
    // dropped connection — which an agent reads as a broken feature and answers by
    // asking again in different words, a different idempotency key by design, so
    // the guard that would have caught the duplicate never fires.
    compilesInFlight.close();
    // Then give what is already running a bounded chance to land. Deliberately a
    // small fraction of the umbrella: a compile runs for minutes, so waiting for
    // one to finish would spend the whole shutdown budget and reach the timeout
    // with the databases still open — trading a clean stop for a compile that
    // gets killed anyway. What this buys is the compile that was nearly done.
    if (compilesInFlight.size > 0) {
      const running = compilesInFlight.size;
      log.info(`draining ${running} in-flight compile(s), up to ${COMPILE_DRAIN_TIMEOUT_MS}ms`);
      const drained = await Promise.race([
        compilesInFlight.whenIdle().then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), COMPILE_DRAIN_TIMEOUT_MS)),
      ]).catch(() => false);
      if (!drained) {
        log.warn(
          `${compilesInFlight.size} compile(s) did not finish within ${COMPILE_DRAIN_TIMEOUT_MS}ms; stopping anyway`,
        );
      }
    }
    try {
      await mcpHttpRuntime?.close();
    } catch (err) {
      log.error(`MCP HTTP shutdown failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    anthropicCatalogService.stop();
    statusCacheRuntime?.stop();
    // Stop advertising on the LAN first — it's I/O-cheap and releases the
    // multicast socket so a quick restart doesn't collide on it.
    try {
      await desktopLan?.stop();
      await advertiser?.stop();
    } catch (err) {
      log.error(
        `mDNS advertiser stop threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
      );
    }

    // Let an in-flight backup finish before DB handles close — killing the
    // vacuum worker mid-run would strand a manifest-less partial backup dir.
    // Bounded by the overall shutdown timeout below.
    try {
      await backupService.whenIdle();
    } catch (err) {
      log.error(
        `backupService.whenIdle threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
      );
    }

    // Likewise let an in-flight export finish — killing the export worker
    // mid-run would strand a manifest-less partial export dir.
    try {
      await exportService.whenIdle();
    } catch (err) {
      log.error(
        `exportService.whenIdle threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
      );
    }

    await ownedProcessShutdown.join(conversationCleanup);
    // Voice notes: stop picking up queued notes. One being transcribed right now
    // is not awaited — it stays queued and is transcribed again after restart.
    await shareService?.dispose();
    voiceNoteService?.dispose();
    storageResumeSync?.dispose();
    recordingService?.dispose();
    stopVoicePolicy();
    await voiceSeparatorSource.dispose();
    // omnesis-notes: flush pending day-doc upserts (a capture that landed
    // within the debounce window must still project), then drop timers.
    if (omnesisNotesRuntime) {
      try {
        await omnesisNotesRuntime.flushAll();
      } catch (err) {
        log.error(
          `omnesisNotesRuntime.flushAll threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
        );
      }
      try {
        omnesisNotesRuntime.dispose();
      } catch (err) {
        log.error(
          `omnesisNotesRuntime.dispose threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
        );
      }
    }
    // agent-conversations: same shutdown contract — flush pending pushed-turn
    // projections that landed within the debounce window, then drop timers.
    if (agentConversationsRuntime) {
      try {
        await agentConversationsRuntime.flushAll();
      } catch (err) {
        log.error(
          `agentConversationsRuntime.flushAll threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
        );
      }
      try {
        agentConversationsRuntime.dispose();
      } catch (err) {
        log.error(
          `agentConversationsRuntime.dispose threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
        );
      }
    }
    if (codexRuntimeService) {
      try {
        await ownedProcessShutdown.join(codexCleanup);
      } catch (err) {
        log.error(
          `codexRuntimeService.dispose threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
        );
      }
    }

    // Optional-service callbacks can still need the writer. Join them after
    // client and agent admission closes, before tearing down shared stores.
    const optionalResults = await optionalDrain;
    for (const [index, result] of optionalResults.entries())
      if (result.status === "rejected") log.warn(optionalCleanup[index]!.warning);

    // Near-dup inbox: detach the subscriber so no further docs buffer and stop
    // the periodic flush so it can't drain concurrently, then drain what's
    // pending into the writer while it's still alive. A graceful restart loses
    // nothing; the periodic flush handles steady state.
    try {
      offNearDupInbox();
      for (const h of derivationSlaHandles) h.stop();
      nearDupInboxFlushHandle.stop();
      await nearDupInboxFlushBundle.flushNow();
    } catch (err) {
      log.error(
        `near-dup inbox flush on shutdown threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
      );
    }

    // Force a final HNSW save FIRST, on its own generous timeout: a large-graph
    // save (usearch has no incremental save — it rewrites the whole ~GB file) can
    // exceed the worker's 5s dispose ack, and if it's cut short the on-disk graph
    // and `usearch_saved_seq` lag the live seq, so the next boot rebuilds (~18 min)
    // instead of restoring. Fail-safe: on error/timeout we log and proceed, and
    // the next boot rebuilds as before.
    try {
      const saved = await indexerLifecycle.flushIndexerSave();
      log.info(`Indexer flush-save on shutdown: ${saved ? "graph persisted" : "not persisted"}`);
    } catch (err) {
      log.warn(
        `Indexer flush-save on shutdown failed (may rebuild next boot): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // Release optional allocation snapshots before draining index/database owners.
    await ownedProcessShutdown.join(storageCleanup);

    // Indexer next so any in-flight cycle finishes before we close
    // index.db. Scheduler.dispose() then drains in-flight writer/compute
    // ops and tears down both worker threads.
    try {
      await indexerLifecycle.shutdownIndexer();
    } catch (err) {
      log.error(
        `indexer shutdown threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
      );
    }
    try {
      usearchReadHandle.close();
    } catch (err) {
      log.error(
        `usearchReadHandle.close threw: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (storageEncryption.enabled) {
      // Persist the active generation's plaintext HNSW graph into its durable
      // encrypted sidecar BEFORE purging the plaintext, so the next boot restores
      // it instead of rebuilding (~18 min for ~800k vectors). Running it in the
      // main process (not the indexer worker's close()) keeps it off the worker's
      // short shutdown-ack budget — it is bounded only by the service manager's
      // stop timeout. Fail-safe: if it throws, no `.enc` is promoted, so the next
      // boot rebuilds from vectors.
      //
      // The fingerprint seq is `usearch_saved_seq` — the seq the on-disk plaintext
      // graph was last SAVED at (stamped by the worker after each save), NOT the
      // live `vector_write_seq`. So the sidecar's seq describes exactly what the
      // file contains, no "clean shutdown" signal required: if the worker's final
      // save was skipped/killed, `usearch_saved_seq` lags the live seq, the boot
      // fingerprint check fails, and the graph rebuilds instead of restoring stale.
      const key = storageEncryption.indexDbKey;
      const { path: activePath } = resolveActiveUsearchTarget(indexDb, configDir);
      const model = getIndexEmbedModel(indexDb);
      const savedSeq = getUsearchSavedSeq(indexDb);
      const savedChangeSeq = getUsearchSavedChangeSeq(indexDb);
      if (key && model && savedSeq > 0 && existsSync(activePath)) {
        try {
          encryptSidecar(activePath, `${activePath}.enc`, key, {
            vectorWriteSeq: savedSeq,
            embedModel: model.name,
            embedDim: model.dim,
            encoding: getUsearchEncoding(indexDb),
            ...(savedChangeSeq !== null ? { changeSeq: savedChangeSeq } : {}),
            backfillCursor: getUsearchBackfillCursor(indexDb),
          });
          log.info(`Encrypted HNSW sidecar persisted for restart-restore (saved-seq ${savedSeq})`);
        } catch (err) {
          log.warn(
            `Encrypted HNSW sidecar persist failed (will rebuild next boot): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else {
        log.info(
          `HNSW sidecar not persisted (savedSeq=${savedSeq}, plaintext=${existsSync(activePath)}, model=${model ? "yes" : "no"}); next boot rebuilds`,
        );
      }
      const removed = purgeUsearchSidecars(configDir);
      if (removed > 0) log.info(`Secure storage purged ${removed} HNSW sidecar(s) on shutdown`);
    }
    // The search workers stop taking calls now, but a worker is stopped only
    // once the call it is running returns (see SearchWorkerPool), so the rest
    // of shutdown goes on meanwhile and the wait is joined before the lock is
    // released. A call that never returns is bounded by the shutdown budget.
    const searchWorkersStopped = searchWorkerPool?.dispose().catch((err: unknown) => {
      log.error(
        `searchWorkerPool.dispose threw: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    try {
      // Before the writer it hands its links to.
      await samePictures?.close();
    } catch (err) {
      log.error(`samePictures.close threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      // Before the writer it hands its descriptions to.
      await imageCaptions?.close();
    } catch (err) {
      log.error(`imageCaptions.close threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await scheduler.dispose();
    } catch (err) {
      log.error(
        `scheduler.dispose threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
      );
    }
    const transcriptClosures = await Promise.allSettled(
      [...ownedTranscriptStores].map((store) => store.close()),
    );
    ownedTranscriptStores.clear();
    for (const result of transcriptClosures)
      if (result.status === "rejected")
        log.error(
          `Transcript cleanup failed: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
        );
    processVitals.dispose();
    await stallMonitor.dispose();
    // DB handles last — by this point no scheduled writer task is in
    // flight, so close() is safe. analyticsDb.close() is async — it
    // drains the writeQueue + readers before tearing down its DuckDB
    // pool, so a Ctrl-C during analytics ingest can't `closeSync` a
    // conn mid-transaction.
    try {
      await analyticsDb.close();
    } catch (err) {
      log.error(`analyticsDb.close threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      searchSnapshot.close();
    } catch (err) {
      log.error(`searchSnapshot.close threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      // The runtime's own connection to the journal, which is not the
      // store's — two writers, two handles, two closes.
      await watchV2EngineHandle?.stop();
    } catch (err) {
      log.error(`watchV2 engine stop threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      // Unsubscribes from the bus and closes the journal. After the scheduler has
      // disposed, so no drain is in flight against the handle being closed.
      watchV2?.stop();
    } catch (err) {
      log.error(`watchV2.stop threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      stopOrphanPreviewSweep?.();
      await imageSearch?.close();
      previewStore?.close();
    } catch (err) {
      log.error(`previewStore.close threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      indexDb.close();
    } catch (err) {
      log.error(`indexDb.close threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      db.close();
    } catch (err) {
      log.error(`db.close threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    await inferenceRegistry.health.flush();
    processLauncherHost.dispose();
    await searchWorkersStopped;
    // Unconfirmed owned processes retain their gateway's lease for explicit review.
    ownedProcessShutdown.releaseLock(gatewayLock);
  };

  let storesClosed = false;
  const shutdown = createStartupShutdown({
    timeoutMs: SHUTDOWN_TIMEOUT_MS,
    async drain() {
      startup.stop();
      boot.abortStartup();
      log.info("Shutting down...");
      // Stop ingress before an async relay or service cleanup can yield.
      void httpShutdown.close(server, 5_000);
      void localMcp.close(5_000);
      wsServer.stop();
      deferredStartupTasks.stop();
      await doShutdown();
      storesClosed = true;
    },
    // A drain that failed or ran out of time may leave a store open; the ordinary exit joins it.
    finish: (exitCode) =>
      ownedProcessShutdown.finish(() =>
        storesClosed ? exitStoppedProcess(exitCode) : process.exit(exitCode),
      ),
    onFailure: (error) =>
      log.error(
        `Gateway shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    onTimeout: () =>
      log.error(`shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms wallclock cap; exiting with code 1`),
  });
  coordinatedShutdown = shutdown;
  boot.setShutdown(shutdown);
  // Until capacity has been measured once, every write is refused as
  // unverified. Opening before that would turn each collector's first sync
  // after a restart into a storage error; until the listener opens, requests
  // get the startup server's retryable 503 instead. The wait is bounded so a
  // hung filesystem cannot keep reads unreachable.
  await storageRuntime.waitForFirstMeasurement();
  boot.signal.throwIfAborted();
  complete("services");
  phase("portal");
  boot.listener.activate(
    (request, env) => app.fetch(request, env),
    (mainServer) => mainServer.on("upgrade", dispatchUpgrade),
  );
  // Plain HTTP on loopback alone, so an agent on this computer needs no certificate step.
  // Never in a container, whose loopback is not the host's; a busy port is reported, not fatal.
  localMcp = inContainer
    ? LocalMcpListener.notStarted("container")
    : !(configStore.get().gateway?.localMcp?.enabled ?? CONFIG_DEFAULTS.gateway.localMcp.enabled)
      ? LocalMcpListener.notStarted("off")
      : new LocalMcpListener({
          port: localMcpPort(configStore.get(), listenPort),
          handle: (request, env) => boot.listener.handle(request, env),
          portalOrigin: () => `https://localhost:${listenPort}`,
          onServer: (localServer) => httpShutdown.attach(localServer),
        });
  await localMcp.start();
  complete("portal");
  if (!startup.ready()) throw new Error("Gateway portal prerequisites did not complete");
  log.info(`Listening on https://localhost:${listenPort}, db=${DB_PATH}`);
  // Optional work starts only after successful production readiness and never delays it.
  if (
    process.env.OMNESIS_DESKTOP_LAN === "1" &&
    process.env.OMNESIS_BIND === "127.0.0.1" &&
    runsInManagedRuntime() &&
    !reverseProxyTrusted() &&
    mdnsCfg?.enabled !== false
  ) {
    desktopLan = new DesktopLan({
      https: activeServer,
      port: listenPort,
      linked: () => cloudRelayManagement?.hasLinkedAccount() === true,
      fingerprint: () => tlsLifecycle.fingerprintSha256(),
    });
    desktopLan.start();
  }
  void installationTelemetry?.start();
  scheduleSearchCachePrewarm();
  searchWorkerPool?.warmDateRecognizers();

  // Maintenance is sequential, but HTTP already has its complete shutdown path.
  try {
    phase("repairs");
    await runBootDataMigrations({
      writeGate,
      ioGate,
      log,
      selfConfig: config.self,
      sharedAddressDemotion: config.gateway?.sharedAddressDemotion,
    });
    await bumpNearDupAlgo();
    boot.signal.throwIfAborted();
    complete("repairs");
    deferredStartupTasks.start();
  } catch (error) {
    if (boot.signal.aborted) return;
    throw error;
  }
  // Start indexer asynchronously — don't block the HTTP server.
  phase("indexer");
  indexerLifecycle
    .startIndexer()
    .then(() => {
      startup.succeed("indexer");
    })
    .catch((err) => {
      startup.fail("indexer");
      log.error(`Indexer failed to start: ${err instanceof Error ? err.message : String(err)}`);
    });
}
