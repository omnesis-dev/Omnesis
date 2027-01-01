// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  type SyncIssue,
  type SyncIssueAssessment,
  DeviceId,
  SourceId,
  TokenId,
  type DocumentInput,
  type PersonMention,
  type Scope,
  type DeviceCapability,
  type DeviceKind,
  type AccountId,
  type ApnsRegistration,
  type FcmRegistration,
  type DeviceUpdateState,
  type NotificationDeliveryHealth,
  type SourceType,
  type MultiDeviceMode,
  type ResyncContent,
  type SyncRemediation,
} from "@omnesis/types";
import {
  commitSourceFrontier,
  markSourceFrontier,
  type SourceFrontierMark,
  type SourceFrontierPage,
} from "../data/repositories/SourceFrontierRepository.js";
import { writeShare, type ShareWrite } from "../shares/storage.js";
import { markWatchApprovalNotificationReady } from "../push/watch-approval-delivery.js";
import {
  membershipInventoryContext,
  pruneMembershipInventories,
  type InventoryScope,
} from "../data/repositories/MembershipInventoryRepository.js";
import {
  reconcileStorageRetentionBindings,
  bindStorageRetentionPolicy,
  type ReconcileStorageRetentionBindingsInput,
  type BindStorageRetentionPolicyInput,
} from "../storage/retention-bindings.js";
import {
  startStorageTrimJob,
  applyStorageTrimPage,
  failStorageTrimJob,
  type StartStorageTrimJob,
  type ApplyStorageTrimPage,
  type FailStorageTrimJob,
} from "../storage/trim-job-store.js";
import { initializeLabFlags, setLabFlag, type LabFeatureId, type LabFlags } from "../lab/store.js";
import { reconcileSourceFilterIndexing } from "../access/filter-indexing.js";

import {
  reserveNoteHandoff,
  claimNoteHandoff,
  completeNoteHandoff,
  cancelNoteHandoff,
  type NoteHandoff,
} from "../brain/note-agent/handoffs.js";
import { upsertConversationDocument } from "../sources/omnesis-chat/document-writer.js";
import { clearMorningBriefMessageItems } from "../brain/storage/morning-brief-items.js";

/**
 * Single source of truth for every writer op the worker can dispatch.
 *
 * One map (`writerHandlers`) holds the (opName → handler-with-db) pairs.
 * Yieldable variants live in `writerYieldableHandlers` (handler takes a
 * `PreemptToken` after `db`).
 *
 * Consumed by:
 *  - `workers/writer-worker.ts` — spreads this map as its dispatch table
 *  - `write-ops.ts`              — types `WRITE_OP_DEFS[].name` as
 *                                  `WriterOpName`, catching typos and
 *                                  enforcing every op has a Task def
 *  - `write-gate.ts`             — types the `call<K>(op, args)`
 *                                  factory so caller-args match the
 *                                  handler's expected shape
 *
 * Adding a new writer op is a one-edit change: declare the handler here.
 * The other three places fail to compile until they're updated.
 */

import { beginLinkDeclarationUpdate, finishLinkDeclarationUpdate } from "../data/list-revisions.js";
type Db = Database.Database;

// DF applies can span millions of rows. Return to the scheduler frequently
// even when no higher-priority task has requested preemption, so queued writes
// at the same priority are not trapped behind the entire rebuild.
const NEAR_DUP_DF_APPLY_SLICE_MS = 100;

// Background batches that loop over many small units give the writer back once
// this much time is spent, so a write queued at their own priority is served
// between slices rather than after the whole batch.
const BACKGROUND_BATCH_SLICE_MS = 100;

// The people backfill's unit is a whole document, and one document can name
// dozens of people, so it checks against a shorter slice to keep a call's hold
// (the slice plus the document it is on) inside the same bound.
const PEOPLE_BACKFILL_SLICE_MS = 50;

// One ANALYZE unit costs a walk of its whole index: this SQLite build enables
// STAT4, so ANALYZE counts an index's entries exactly whatever the analysis
// limit. The slice leaves room for one more unit inside the same bound.
const PLANNER_STATISTICS_SLICE_MS = 50;

// A page of a published filter list is written by the collector's own sync
// request, at ingestion priority. A short slice keeps one large list from
// holding back the pages of every other source.
const FILTER_LIST_STAGE_SLICE_MS = 50;

function sliceDeadline(token: PreemptToken, sliceMs: number): () => boolean {
  const deadline = performance.now() + sliceMs;
  return () => token.requested() || performance.now() >= deadline;
}

// A compute batch carries up to a hundred docs. Same rule as the DF apply: give
// the writer back between chunks once the slice is spent, so a background
// write queued at the same priority does not wait for the whole batch.
const NEAR_DUP_APPLY_SLICE_MS = 100;

import { type SourceSyncMeta, type SyncCursor } from "@omnesis/source-sdk";
import {
  startHistoryCleanupJob,
  updateHistoryCleanupJob,
  cancelHistoryCleanupJob,
  type StartHistoryCleanupJob,
  type UpdateHistoryCleanupJob,
} from "../storage/history-cleanup-store.js";
import { finalizeSubscriptionCompletionEgress } from "../subscriptions/store-completion-egress.js";
import { recordLiveVoiceUsage, type LiveVoiceUsageSample } from "../realtime/live-voice-usage.js";
import {
  applyBriefReaction,
  recordInterestSignal,
  resetInterestEmbeddingsNotFrom,
  setInterestSignalEmbedding,
  supersedeInterestSignals,
  type ApplyBriefReactionInput,
  type BriefItemReaction,
  type InterestSignal,
  type InterestSupersedeScope,
  type NewInterestSignal,
} from "../brain/storage/interest.js";
import {
  admitNoteMutation,
  settleNoteMutation,
  claimDueNote,
  enqueueNewNotes,
  finishNoteRun,
  skipNewNotes,
} from "../brain/note-agent/storage.js";
import { advanceOccWatermark } from "../data/occ-materialized.js";
import {
  hideReplacedCaptions,
  setDocumentCaption,
  touchDocumentCaptions,
  type DocumentCaptionWrite,
} from "../data/document-captions.js";
import { setSamePictureLinks } from "../data/same-picture-links.js";
import { deleteSourceItemsStep } from "../data/document-items.js";
import {
  preparePendingSourcePage,
  acknowledgePendingSourcePage,
  abandonPendingSourcePage,
  type PreparePendingSourcePage,
} from "../data/repositories/PendingSourcePageRepository.js";
import {
  captureCanonicalEnrollment,
  enrollCanonicalMutation,
} from "../brain/knowledge/canonical-enrollment.js";
import {
  assertPersonProfileReceipt,
  getPersonAnnotation as getWithdrawalPersonAnnotation,
  type PersonProfileBudget,
} from "../brain/storage/person-annotations.js";
import {
  applyTaskCommand,
  autoApplyTaskChange,
  withdrawTaskProposal,
  proposeTaskChange,
  type ApplyTaskCommandOptions,
  type AutoAppliedTaskChange,
  type TaskCommand,
} from "../brain/storage/tasks.js";
import { KnowledgeStorageError } from "../brain/knowledge/types.js";
import { assertStoredTemporalMutationScope } from "../brain/knowledge/temporal-scope-fence.js";
import {
  assertKnowledgeCanonicalFence,
  refreshKnowledgeCanonicalOwners,
  knowledgeCanonicalOwnerVersion,
  type KnowledgeCanonicalFence,
} from "../brain/knowledge/canonical-fence.js";
import {
  refreshKnowledgeReconciliationReceipt,
  type KnowledgeReconciliationReceipt,
} from "../brain/knowledge/reconciliation.js";
import { replaceSourceSyncIssues } from "../data/repositories/SourceSyncIssueRepository.js";
import { promoteSourceWireContract } from "../data/repositories/SourceWireContractRepository.js";
import { knowledgeWriterHandlers } from "../brain/knowledge/writer.js";
import { advanceKnowledgeCascade } from "../brain/knowledge/storage.js";
import { withdrawKnowledgeOwner } from "../brain/knowledge/owner-withdrawal.js";

// Handlers import from canonical homes, not the
// (`./people.js`, `./links.js`) wrapper shells. The shells stay for
// route/service-layer callers; here we make the writer's surface
// area auditable in one place. The 3 own-logic functions still in
// `people.ts` (`runMergePass`, `collapseTransitiveChains`,
// `upsertTransitiveCollapse`) keep their `../people.js` import below
// — they move out under merge-service-decomposition.
import {
  applySourceUrlRecanonicalizationPage,
  finishSourceUrlRecanonicalization,
  type SourceUrlRecanonicalizationCursor,
  type SourceUrlRecanonicalizationMutation,
} from "../domain/SourceUrlRecanonicalization.js";
import {
  issueSubscriptionFiringOutcomeAuthority,
  recordSubscriptionFiringOutcome,
} from "../subscriptions/store-outcome-mutations.js";
import {
  authorizeSubscriptionDeliveryCommit,
  claimSubscriptionDeliveries,
  createSubscription,
  fireSubscription,
  issueSubscriptionFiringAnswerAuthority,
  purgeSubscription,
  recordSubscriptionPrivacyReview,
  resolveSubscriptionApproval,
  revokeSubscription,
  setSubscriptionStatus,
  settleSubscriptionDelivery,
  useSubscriptionFiringAnswerAuthority,
  finalizeSubscriptionFiringAnswerEgress,
  expireSubscriptions,
  reconcileSubscriptionsPolicy,
  retireConnectionSubscriptions,
  finalizeConnectionFiringAnswerEgress,
} from "../subscriptions/store-mutations.js";
import {
  claimFiringFollowUps,
  recordFiringOwnerTold,
  type FiringFollowUpReason,
} from "../subscriptions/store-firing-delivery.js";
import { removeConnectionHook, setConnectionHook } from "../mcp/events/connection-hook.js";
import {
  confirmWatchHook,
  proposeWatchHook,
  removeWatchHook,
  setWatchHook,
} from "../mcp/events/watch-hook.js";
import {
  decideWatchInstructionsChange,
  removeWatchInstructions,
  requestWatchInstructionsChange,
  saveWatchInstructions,
} from "../subscriptions/watch-instructions.js";
import { removeWatchCompileEstimate, recordWatchLifecycle } from "../mcp/events/lifecycle.js";
import {
  claimWebhookDeliveries,
  pruneMcpEvents,
  settleWebhookDelivery,
  subscribeWebhook,
  unsubscribeWebhook,
  type ClaimedWebhookDelivery,
  type WebhookSubscribeInput,
  type WebhookSubscribeResult,
} from "../mcp/events/store.js";
import {
  closeAllEventStreams,
  closeEventStream,
  issueEventTicket,
  openEventStream,
  recordEventPoll,
  recordStreamDeliveries,
  revokeEventTickets,
} from "../mcp/events/stream-store.js";
import {
  pruneActivityRetentionBatch,
  reclaimActivityRetentionPages,
  type ActivityRetentionPhase,
} from "../activity-retention/store.js";
import { upsertSqliteTableStats, type SqliteTableStatsRow } from "../sqlite-catalog.js";
import { refreshPlannerStatistics } from "../data/planner-statistics.js";
import {
  cleanupExpiredAccessStateBatch,
  createAuthorizationRequest,
  createExecutionBinding,
  decideAuthorizationRequest,
  exchangeOAuthToken,
  issueAuthorizationCode,
  issueAuthorizationCodeById,
  enqueueAccessAuthorizationNotification,
  recordMcpToolInvocationAudit,
  registerOAuthClient,
  reissueExecutionDeviceTokens,
  renameAccessPrincipal,
  createHostAgentGrant,
  removeHostIdentityBinding,
  revokeHostAgentGrant,
  setHostAgentDefault,
  setHostAgentGrant,
  setHostIdentityBinding,
  upsertOAuthMetadataClient,
  revokeAccessEntity,
  touchPrincipalCredentialUsageBatch,
  updateAccessGrant,
  updateAccessLevel,
  createAccessLevel,
  deleteAccessLevel,
  setConnectionLevel,
  setDeviceLevel,
  type AccessCleanupPhase,
  type OAuthClientCleanupCursor,
} from "../access/store.js";
import { currentDeviceAnswerOwner } from "../access/device-answer-scope.js";
import {
  upsertMergeCandidates,
  acceptMergeCandidate,
  applyMergeAdjudication,
  autoApproveHighConfidenceCandidates,
  denyMergeCandidate,
  acceptCollapsedMergeCandidates,
  pruneSuppressedMergeCandidates,
  reconcilePendingMergeCandidates,
  upsertTokenLabels,
  mergeCluster,
  type ApplyMergeAdjudicationInput,
  type MergeCandidateProposal,
  type TokenLabelRow,
  type AcceptMergeCandidateInput,
} from "../merge-candidates.js";
import {
  upsertLinkStats,
  reconcileLinkStatsCounters,
} from "../data/repositories/LinkStatsRepository.js";
import {
  reconcileUnresolvedLinks,
  upsertLinkResolutionsYieldable,
  type LinkReconcileApplyState,
  type LinkReconcileBatch,
} from "../domain/LinkGraphService.js";
import { applyExtractedDates } from "../enrichment/dates/storage.js";
import {
  applyMentionJudgements,
  requeueStaleMentionJudgements,
  resettleMentionJudgements,
  type MentionJudgementDeferral,
  type MentionJudgementRecord,
} from "../enrichment/dates/mention-judgements.js";
import {
  insertTemporalAnnotation,
  updateTemporalAnnotation,
  invalidateTemporalAnnotation,
  invalidateTemporalAnnotationsForDoc,
  markTemporalAnnotationsRefilePresented,
  relinkTemporalAnnotationProjections,
  type CreateTemporalAnnotationInput,
  type TemporalProjectionMove,
  type UpdateTemporalAnnotationPatch,
  type TemporalAnnotationInvalidationResult,
} from "../enrichment/temporal-annotations/storage.js";
import { addToCognitionEngineCounter } from "../brain/storage/engine-state.js";
import {
  markDocsBootstrapProcessed,
  readmitFailedBootstrapDoc,
} from "../brain/storage/bootstrap.js";
import {
  recordCognitionCoverage,
  retractOrphanCognitionCoverage,
  type CognitionCoverageDelta,
} from "../brain/storage/coverage.js";
import { recordSweepTally, type SweepTallyDelta } from "../brain/storage/sweep-tally.js";
import { drainPendingEdges } from "../domain/EdgeDeclarationWriter.js";
import { upsertExtractedLinksBatch } from "../domain/LinkExtraction.js";
import { physicalDedupSharedAliases, type PhysicalDedupResumeState } from "../physical-merge.js";
import { pruneNoreplyAliases } from "../bootstrap/prune-noreply-aliases.js";
import { upgradePlaceholderCanonicalNames } from "../bootstrap/upgrade-placeholder-canonical-names.js";
import { demoteSharedAddresses } from "../domain/SharedAddressDemotion.js";
import { electSelf, reconcileSelfFromConfig } from "../domain/SelfIdentity.js";
import {
  runMergePass,
  collapseTransitiveChains,
  upsertTransitiveCollapse,
  type TransitiveCollapseRow,
} from "../people.js";
import {
  markPeopleGraphDirty,
  markLinkStatsDirty,
  markNearDupDfDirty,
} from "../data/DirtyMarks.js";
import { upsertInteractionScores } from "../domain/InteractionScoreService.js";
import {
  refreshPeopleCounts,
  upsertPeopleCounts,
  zeroPeopleCountsForLosers,
  recomputeNamePrimaries,
} from "../data/repositories/PersonRepository.js";
import {
  mergePeople,
  unmergePerson,
  rebuildPeopleFromDocuments,
  createMergeRule,
  deleteMergeRule,
  deleteMergeRuleGroup,
  upsertAutoDetectedRules,
  upsertMergeEquivalences,
  type RebuildPhase,
  type AutoDetectedRule,
  type AutoDetectUpsertResumeState,
  type CreateMergeRuleInput,
  type MergeEquivalenceSnapshot,
} from "../domain/MergeService.js";
import {
  seedFromContacts,
  upsertSeedFromContacts,
  detectSelfFromSourceIds,
} from "../domain/ContactCardBootstrap.js";
import {
  findOrCreatePerson,
  resolveDocumentPeople,
  backfillManyPeople,
} from "../domain/PeopleResolutionService.js";
import { reviewBrainArtifactsForDeletedDocs } from "../brain/source-deletion-review.js";
import {
  upsertDocuments,
  upsertWithCursorYieldable,
  deleteDocuments,
  deleteDocumentForUser,
  deleteDocumentForRetention,
  completeDocumentRetention,
  applySnapshotAbsencePlan,
  applyReplicaOmissions,
  type ReplicaOmissionArgs,
  judgeAnalyticsTombstones,
  recordAnalyticsPresence,
  recordAnalyticsRestorerOmissions,
  recordAnalyticsSweepVerdict,
  type AnalyticsTombstoneArgs,
  type AnalyticsPresenceArgs,
  type AnalyticsRestorerSnapshotArgs,
  type AnalyticsSweepVerdict,
  reclaimStaleAbsences,
  acknowledgeAbsenceCascade,
  type AbsenceCascade,
  deleteWholeDocumentsByIds,
  sweepDueAbsences,
  type SnapshotAbsencePlan,
  type StaleAbsenceCandidate,
  deleteAllBySource,
  deleteAllByStream,
  deleteAllByProvider,
  markSourceStatsDirty,
  refreshSourceStatsRow,
  upsertSourceStatsRow,
  setSyncState,
  setSourceMeta,
  setSyncError,
  clearSyncError,
  clearReauthReminder,
  beginSyncAttempt,
  revokeSyncAttempt,
  resetMemberCursor,
  resetSourceCursors,
  requestContentPass,
  offerContentPass,
  commitContentPass,
  cancelContentPass,
  type ContentPassCancel,
  type ContentPassCommit,
  reserveActiveReauthReminder,
  releaseReauthReminder,
  type SourceStatsAggregation,
  type UpsertWithCursorArgs,
} from "../db.js";
import { isReminderDue, type ReauthBackoffConfig } from "../push/reauth-reminder-policy.js";
import {
  releaseMobilePermissionReminder,
  reserveMobilePermissionReminder,
  type MobilePermissionBackoffConfig,
} from "../data/repositories/MobilePermissionHealthRepository.js";
import {
  createSourceWithPermissionInvalidation,
  deleteSourceWithPermissionInvalidation,
  forgetDeviceWithPermissionInvalidation,
  moveSourceWithPermissionInvalidation,
  removeSourceMemberWithPermissionInvalidation,
  removeSourceWithPermissionInvalidation,
  replaceOwnedMobilePermissionHealth,
  revokeDeviceWithPermissionInvalidation,
  updateSourceWithPermissionInvalidation,
} from "../push/mobile-permission-operations.js";
import {
  cleanupExpiredNotifications,
  claimNotification,
  confirmNotification,
  enqueueNotification,
  leaseNotificationWakes,
  settleNotificationWake,
  supersedeNotificationsByCollapseIdPrefix,
  type ClaimNotificationInput,
  type ConfirmNotificationInput,
  type EnqueueNotificationInput,
  type LeaseNotificationWakesInput,
  type SettleNotificationWakeInput,
} from "../push/queue.js";
import {
  commitMobilePermissionReminderNotification,
  commitReauthReminderNotification,
} from "../push/reminder-notification-operations.js";
import {
  bootstrapSelfFromDevices,
  clearApnsToken,
  clearFcmToken,
  createDevice,
  createOrAdoptDevice,
  replaceDeviceForRepair,
  setApnsToken,
  setFcmToken,
  setDeviceUpdateRequest,
  setNotificationDeliveryHealth,
  setRelayPushConsent,
  setRelayPushRegistration,
  withdrawRelayPushConsent,
  updateDeviceCapabilities,
  recordReportedDeviceVersion,
  updateDeviceSelfInfo,
  touchDevice,
  createPairing,
  consumePairing,
  redeemDevicePairing,
  rotateDeviceToken,
  bindDeviceKey,
  revokePairing,
  redeemAgentIntegrationPairing,
  cleanupExpiredPairings,
  renameDevice,
  type RelayPushConsentOutcome,
  type DeviceRevocationInitiator,
  type CreatePairingOptions,
} from "../data/repositories/DeviceRepository.js";
import {
  beginDeviceDoctorRun,
  completeDeviceDoctorRun,
  failDeviceDoctorRun,
  requeueDeviceDoctorRun,
  startDeviceDoctorRun,
  type BeginDeviceDoctorRunInput,
  type CompleteDeviceDoctorRunInput,
  type FailDeviceDoctorRunInput,
  type RequeueDeviceDoctorRunInput,
  type StartDeviceDoctorRunInput,
} from "../data/repositories/DeviceDoctorRunRepository.js";
import {
  applyNearDupBatch,
  applyNearDupDfFromStaging,
  algoSweepStep,
  generationSweepStep,
  bumpNearDupAlgo,
  stripRemaining,
} from "../near-dupes/NearDupWriterOps.js";
import { enqueueNearDupInbox, type NearDupInboxReason } from "../near-dupes/inbox.js";
import {
  createToken,
  validateToken,
  reconcileDeviceTokenScopes,
  touchTokenUsage,
  touchTokenUsageBatch,
  revokeToken,
  ensureBootstrapToken,
  createSession,
  refreshSessionActivity,
  validateSession,
  purgeExpiredSession,
  deleteSession,
  cleanupExpiredSessions,
  cleanupExpiredTokens,
} from "../data/repositories/TokenRepository.js";
import {
  addSourceMember,
  updateSourceForMember,
  updateExistingSourceMemberConfigOverride,
  createSourceWithId,
  markSourceRemoved,
  markSourceCleanupDone,
  clearSourceRemoved,
  clearRemovedSourcesHostedBy,
} from "../data/repositories/SourceRepository.js";
import {
  completeSourceStreamCleanup,
  recordSourceStreamCleanupFailure,
  type SourceStreamCleanupJob,
} from "../data/repositories/SourceStreamCleanupRepository.js";
import {
  completeSourceModeTransitionPublication,
  finalizeSourceModeTransition,
  adoptSourceModeTransitionBatch,
  prepareSourceModeTransition,
  recordSourceModeTransitionFailure,
  recordSourceModeTransitionPublicationFailure,
} from "../data/repositories/SourceModeTransitionRepository.js";
import { completeFilterIndexQueue, type FilterCopyQueueEntry } from "../indexer/filter-copy.js";
import {
  upsertSourceDocumentProfiles,
  type SourceDocumentProfileEntry,
} from "../data/repositories/SourceDocumentProfileRepository.js";
import {
  deleteFilterLists,
  stageFilterListPart,
  sweepFilterListRows,
  type FilterListKey,
  type StageFilterListPartArgs,
} from "../data/repositories/SourceFilterListRepository.js";
import {
  upsertConversationCitations,
  type ConversationCitationInput,
} from "../sources/omnesis-chat/citation-writer.js";
import {
  insertNoteEntry,
  updateNoteEntryText,
  updateBrowserNoteEntry,
  type BrowserNoteEditInput,
  deleteNoteEntry,
  applyNoteEntryTranscript,
  type NoteEntry,
  type BrowserNoteAuthority,
} from "../sources/omnesis-notes/storage.js";
import {
  insertPendingVoiceNote,
  reschedulePendingVoiceNote,
  deletePendingVoiceNote,
  type NewPendingVoiceNote,
} from "../voice-notes/storage.js";
import {
  insertRecordingSession,
  insertRecordingChunk,
  finishRecordingSession,
  abandonRecordingSession,
  rescheduleRecordingChunk,
  settleRecordingChunk,
  purgeRecordingAudio,
  setRecordingTitle,
  dismissRecordingSuggestion,
  type RecordingChunkSettling,
  markRecordingSessionProjected,
  assignRecordingVoices,
  closeRecordingConversations,
  setRecordingConversationTitle,
  markRecordingConversationProjected,
  type ClosedRecordingConversation,
  setRecordingSpeaker,
  setRecordingVoiceProfile,
  deleteRecordingVoiceProfile,
  setRecordingKnownVoice,
  deleteRecordingKnownVoices,
  type RecordingKnownVoice,
  type RecordingSpeakerMapping,
  type RecordingVoiceMatch,
  type RecordingVoiceProfile,
  type RecordingVoiceProfileScope,
  addRecordingParticipant,
  removeRecordingParticipant,
  type NewRecordingParticipant,
  deleteRecordingSession,
  insertRecordingMark,
  type NewRecordingSession,
  type NewRecordingChunk,
  type RecordingMark,
  type InsertRecordingChunkOutcome,
  type RecordingChunkSettlement,
  type FinishRecordingOutcome,
} from "../recordings/storage.js";
import {
  insertAgentMessage,
  type AgentMessageRow,
} from "../sources/agent-conversations/storage.js";
import {
  enqueueCognitionRun,
  claimDueCognitionRuns,
  finalizeCognitionRun,
  recordSettledCognitionRun,
  cancelPendingCognitionRunsByDedupeKeys,
  retractUnclaimedCognitionRunsByDedupeKeys,
  pullForwardReadyCognitionRun,
  cancelScheduledRunsForLoop,
  setCognitionEngineState,
  markAnnotationsRecheckQueued,
  createOpenLoop,
  updateOpenLoop,
  rewriteOpenLoopPeople,
  appendOpenLoopLedger,
  deleteOpenLoop,
  createObservation,
  transitionObservation,
  recordObservationScores,
  recordObservationClaims,
  expireObservations,
  dropObservationsForResolvedLoop,
  setObservationUserAction,
  pruneClosedObservations,
  replaceMorningBriefItems,
  prepareMorningDelivery,
  markMorningBriefSent,
  writeCognitionNotes,
  appendCognitionNotes,
  editCognitionNotes,
  wipeCognitionNotes,
  createDocAnnotation,
  createDocAnnotationSuperseding,
  supersedeDocAnnotationBy,
  updateDocAnnotation,
  invalidateAnnotationsForDoc,
  createPersonAnnotation,
  createPersonAnnotationSuperseding,
  supersedePersonAnnotationBy,
  revisePersonAnnotation,
  invalidatePersonAnnotationsForDoc,
  mutateWithConsumptionDependencies,
  retractAnnotationWithDependentRechecks,
  recordCognitionSpend,
  insertCognitionDecision,
  type CognitionDecisionRecord,
  type ConsumptionDependencyContext,
  type CognitionRunUsage,
  type EnqueueCognitionRunInput,
  type FinalizeCognitionRunInput,
  type RecordSettledCognitionRunInput,
  type CreateOpenLoopInput,
  type UpdateOpenLoopInput,
  type CreateObservationInput,
  type ObservationTransition,
  type CreateDocAnnotationInput,
  type UpdateDocAnnotationPatch,
  type CreatePersonAnnotationInput,
  type UpdatePersonAnnotationPatch,
} from "../brain/index.js";
import { resolveDerivationStages, type DerivationStageId } from "../domain/DocumentDerivation.js";
import {
  forgetConversationReadState,
  markConversationOpened,
  recordAgentMessage,
} from "../agent/conversation-read-state.js";
import {
  createDevAnnotation,
  resolveDevAnnotation,
  deleteDevAnnotation,
  type CreateDevAnnotationInput,
} from "../dev-annotations/store.js";
import {
  appendAnswerAuditEvents,
  appendDirectAuditEvent,
  deleteDirectAuditSession,
  beginAnswerTask,
  completeAnswerTask,
  deletePrivacyConversation,
  expirePrivacyApprovals,
  failAnswerTask,
  recordAnswerEgress,
  recoverInterruptedAnswerTasks,
  resolvePrivacyApproval,
  type AppendAnswerAuditEventInput,
  type AppendDirectAuditEventInput,
  type BeginAnswerTaskInput,
  type CompleteAnswerTaskInput,
  type DeletePrivacyConversationInput,
  type RecordAnswerEgressInput,
  type ResolveApprovalInput,
  authorizeAnswerCompletionDelivery,
  claimAnswerCompletionDeliveries,
  settleAnswerCompletionDelivery,
  type AuthorizeAnswerCompletionDeliveryInput,
  type ClaimAnswerCompletionDeliveriesInput,
  type SettleAnswerCompletionDeliveryInput,
  type AnswerFailureSummary,
} from "../privacy/store.js";
import {
  commitPrivacyPolicy,
  deletePrivacyPolicyFamily,
  renamePrivacyPolicyFamily,
  markPrivacyPolicyMirrorSynced,
  type CommitPrivacyPolicyInput,
} from "../privacy/policy-history.js";

import {
  withPairingGenerationFence,
  type PairingGenerationFence,
} from "../data/pairing-generation-fence.js";
import { applyTranscriptionVocabularyBatch } from "../transcribe/vocabulary/storage.js";
import { applyFilterNameWork, type FilterNameWork } from "../access/filter-names.js";
import {
  advanceFilterValuePasses,
  applyFilterValueWork,
  mergeFilterPostings,
  type FilterValueWork,
} from "../access/filter-values.js";
import { advanceTranscriptionVocabularyRebuild } from "../transcribe/vocabulary/rebuild.js";
import type { SamePictureLinks } from "../same-picture/same-picture-index.js";
import type { ElectedSelf, SelfChoice } from "../domain/SelfIdentity.js";
import type { DeviceForgetOptions } from "../data/repositories/DeviceRetirementRepository.js";
import type { VoiceWindow } from "../recordings/voices/voices.js";
import type { WorthAnswer } from "../worth/answers.js";
import type { SelfIdentitySource } from "../self-identity-sources.js";
import type {
  HostAgentDefaultInput,
  HostAgentGrantCreateInput,
  HostAgentGrantRevokeInput,
  HostIdentityBindingInput,
  HostIdentityUnbindInput,
  AccessPrincipalRenameInput,
  AccessRevocationInput,
  AccessConnectionLevelInput,
  AccessDeviceLevelInput,
  AccessLevelCreateInput,
  AccessLevelDeleteInput,
  AccessLevelUpdateInput,
  AccessGrantUpdateInput,
  AuthorizationRequestCreateInput,
  AuthorizationRequestDecisionInput,
  ExecutionBindingCreateInput,
  OAuthClientRegistrationInput,
  OAuthClientMetadataDocument,
  OAuthTokenExchangeInput,
  McpToolInvocationAuditInput,
} from "../access/types.js";
import type { PreemptToken } from "./preempt.js";
import type { SeedFromContactsPlan } from "../domain/ContactCardBootstrap.js";
import type { PeopleCountRow } from "../data/repositories/PersonRepository.js";
import type { InteractionScoresSnapshot } from "../domain/InteractionScoreService.js";
import type { ResolvedNearDupConfig } from "../near-dupes/config.js";
import type { NearDupApplyBatch } from "../near-dupes/types.js";
import type { LinkStatsAggregation } from "../data/repositories/LinkStatsRepository.js";
import type { ExtractedLinkBatchEntry } from "../domain/LinkExtraction.js";
import type { DateExtractionResult } from "../enrichment/dates/extractor.js";
import type {
  AuthorizeSubscriptionDeliveryCommitMutation,
  ClaimSubscriptionDeliveriesMutation,
  CreateSubscriptionMutation,
  EnqueueSubscriptionEvaluationMutation,
  FireSubscriptionMutation,
  IssueSubscriptionFiringAnswerAuthorityMutation,
  IssueSubscriptionFiringOutcomeAuthorityMutation,
  RecordSubscriptionFiringOutcomeMutation,
  PurgeSubscriptionMutation,
  RecordSubscriptionPrivacyReviewMutation,
  ResolveSubscriptionApprovalMutation,
  RevokeSubscriptionMutation,
  ReviseSubscriptionMutation,
  RetireConnectionSubscriptionsMutation,
  FinalizeConnectionFiringAnswerEgressMutation,
  SetSubscriptionStatusMutation,
  SettleSubscriptionEvaluationMutation,
  SettleSubscriptionDeliveryMutation,
  UseSubscriptionFiringAnswerAuthorityMutation,
  FinalizeSubscriptionFiringAnswerEgressMutation,
  FinalizeSubscriptionCompletionEgressMutation,
} from "../subscriptions/store-types.js";
import type { MobilePermissionHealthReport } from "@omnesis/types/mobile-permission-health";

/**
 * Sync writer ops. `db` is bound at dispatch time — the handler signature
 * here is what the gate factory's `call(op, args)` must match.
 *
 * Handler return types are passed through to the gate (wrapped in a
 * Promise). Void-returning handlers omit an explicit `return` so TS
 * infers `void` and the gate can declare `Promise<void>`. The
 * worker-side message loop already coerces `undefined` to `null` on
 * the wire, so the wire shape doesn't depend on return-statement style.
 */
function guardedCanonicalMutation(
  db: Db,
  fence: KnowledgeCanonicalFence,
  operation: string,
  args: unknown[],
):
  | {
      ok: true;
      value: unknown;
      owners: KnowledgeCanonicalFence["owners"];
      collections?: KnowledgeReconciliationReceipt[];
    }
  | { ok: false; code: "revision_conflict"; message: string } {
  if (!(operation.startsWith("cognition.") || operation.startsWith("temporalAnnotations.")))
    throw new Error("Unsupported canonical maintenance mutation");
  const handler = (
    writerHandlers as unknown as Record<string, (db: Db, ...args: unknown[]) => unknown>
  )[operation];
  if (!handler) throw new Error("Unknown canonical maintenance mutation");
  try {
    const value = db.transaction(() => {
      assertKnowledgeCanonicalFence(db, fence);
      const enrollment = captureCanonicalEnrollment(db, operation, args);
      const result = handler(db, ...args);
      assertStoredTemporalMutationScope(db, fence.temporalScope, operation, args);
      if (result instanceof Promise)
        throw new Error("Canonical maintenance mutation must be synchronous");
      // Person profile writers append trusted budget options after the clock.
      const mutationTime =
        operation === "cognition.personAnnotationCreate"
          ? args[1]
          : operation === "cognition.personAnnotationCreateSuperseding" ||
              operation === "cognition.personAnnotationRevise"
            ? args[2]
            : args.at(-1);
      if (enrollment) {
        if (typeof mutationTime !== "number" || !Number.isFinite(mutationTime))
          throw new Error("Canonical owner mutation requires a timestamp");
        enrollCanonicalMutation(db, fence, enrollment, mutationTime);
      }
      const owners = refreshKnowledgeCanonicalOwners(db, fence);
      if (
        enrollment &&
        !owners.some((owner) => owner.kind === enrollment.kind && owner.id === enrollment.id)
      )
        owners.push({
          kind: enrollment.kind,
          id: enrollment.id,
          version: knowledgeCanonicalOwnerVersion(db, enrollment.kind, enrollment.id),
        });
      const collections = fence.collections?.map((receipt) =>
        refreshKnowledgeReconciliationReceipt(db, receipt),
      );
      return { result, owners, collections };
    })();
    return { ok: true, value: value.result, owners: value.owners, collections: value.collections };
  } catch (error) {
    if (error instanceof KnowledgeStorageError && error.code === "revision_conflict")
      return { ok: false, code: error.code, message: error.message };
    throw error;
  }
}

export const writerHandlers = {
  "knowledge.canonicalMutation": guardedCanonicalMutation,
  ...knowledgeWriterHandlers,
  // ── db.ts ─────────────────────────────────────────────────────────
  // Note: `db.upsertDocuments` lives in `writerYieldableHandlers` below
  // — handleCall dispatches there first since cooperative yield is
  // always desirable for the heaviest writer op.
  "db.deleteDocuments": (
    db: Db,
    providerId: string,
    sourceId: string,
    externalIds: string[],
    expectedWipeEpoch?: number,
    cursorRow?: string,
    streamId?: string,
  ) =>
    deleteDocuments(
      db,
      providerId,
      sourceId,
      externalIds,
      expectedWipeEpoch,
      cursorRow ?? "",
      streamId ?? "",
    ),
  "db.deleteDocumentForUser": (
    db: Db,
    providerId: string,
    sourceId: string,
    externalId: string,
    streamId?: string,
    tombstone?: boolean,
  ) =>
    deleteDocumentForUser(db, providerId, sourceId, externalId, streamId ?? "", tombstone ?? true),
  "storage.reconcileRetentionBindings": (db: Db, input: ReconcileStorageRetentionBindingsInput) =>
    reconcileStorageRetentionBindings(db, input),
  "storage.bindRetentionPolicy": (db: Db, input: BindStorageRetentionPolicyInput) =>
    bindStorageRetentionPolicy(db, input),
  "storage.startHistoryCleanup": (db: Db, input: StartHistoryCleanupJob) =>
    startHistoryCleanupJob(db, input),
  "storage.updateHistoryCleanup": (db: Db, input: UpdateHistoryCleanupJob) =>
    updateHistoryCleanupJob(db, input),
  "storage.cancelHistoryCleanup": (db: Db, input: { id: string; now: number }) =>
    cancelHistoryCleanupJob(db, input),
  "storage.startTrimJob": (db: Db, input: StartStorageTrimJob) => startStorageTrimJob(db, input),
  "storage.applyTrimPage": (db: Db, input: ApplyStorageTrimPage) => applyStorageTrimPage(db, input),
  "storage.failTrimJob": (db: Db, input: FailStorageTrimJob) => failStorageTrimJob(db, input),
  "db.deleteDocumentForRetention": (
    db: Db,
    providerId: string,
    sourceId: string,
    externalId: string,
  ) => deleteDocumentForRetention(db, providerId, sourceId, externalId),
  "db.completeDocumentRetention": (
    db: Db,
    providerId: string,
    sourceId: string,
    externalId: string,
  ) => completeDocumentRetention(db, providerId, sourceId, externalId),
  "db.membershipInventoryContext": (db: Db, args: InventoryScope) =>
    db.transaction(() => membershipInventoryContext(db, args))(),
  "db.pruneMembershipInventories": (db: Db) => pruneMembershipInventories(db),
  "db.applySnapshotAbsencePlan": (
    db: Db,
    plan: SnapshotAbsencePlan,
    expectedWipeEpoch?: number,
    cursorRow?: string,
  ) => applySnapshotAbsencePlan(db, plan, expectedWipeEpoch, cursorRow ?? ""),
  "db.applyReplicaOmissions": (db: Db, args: ReplicaOmissionArgs) =>
    applyReplicaOmissions(db, args),
  "db.judgeAnalyticsTombstones": (db: Db, args: AnalyticsTombstoneArgs) =>
    judgeAnalyticsTombstones(db, args),
  "db.recordAnalyticsPresence": (db: Db, args: AnalyticsPresenceArgs): void => {
    recordAnalyticsPresence(db, args);
  },
  "db.recordAnalyticsRestorerOmissions": (db: Db, args: AnalyticsRestorerSnapshotArgs) =>
    recordAnalyticsRestorerOmissions(db, args),
  "db.recordAnalyticsSweepVerdict": (db: Db, verdict: AnalyticsSweepVerdict, now: number): void => {
    recordAnalyticsSweepVerdict(db, verdict, now);
  },
  "db.reclaimStaleAbsences": (db: Db, candidates: StaleAbsenceCandidate[]) =>
    reclaimStaleAbsences(db, candidates),
  "db.sweepDueAbsences": (
    db: Db,
    documentIds: string[],
    opts: { minObservations: number; dueBefore: number; now: number },
  ) =>
    sweepDueAbsences(db, documentIds, {
      ...opts,
      deleteDocumentsByIds: deleteWholeDocumentsByIds,
    }),
  "db.acknowledgeAbsenceCascade": (db: Db, id: number, part: "index" | "cognition") =>
    acknowledgeAbsenceCascade(db, id, part),
  "db.deleteSourceItemsStep": (
    db: Db,
    scope: { sourceId: string; streamId?: string },
    after: number,
  ) => deleteSourceItemsStep(db, scope, after),
  "db.deleteAllBySource": (db: Db, sourceId: string) => deleteAllBySource(db, sourceId),
  "db.deleteAllByStream": (db: Db, sourceId: string, streamId: string) =>
    deleteAllByStream(db, sourceId, streamId),
  "db.deleteAllByProvider": (db: Db, providerId: string) => deleteAllByProvider(db, providerId),
  "db.markSourceStatsDirty": (db: Db, sourceId: string | undefined): void => {
    markSourceStatsDirty(db, sourceId);
  },
  "db.refreshSourceStatsRow": (db: Db, sourceId: string): void => {
    refreshSourceStatsRow(db, sourceId);
  },
  "db.upsertSourceStatsRow": (db: Db, sourceId: string, agg: SourceStatsAggregation): void => {
    upsertSourceStatsRow(db, sourceId, agg);
  },
  "db.beginSyncAttempt": (db: Db, sourceId: string, cursorRow?: string) =>
    beginSyncAttempt(db, sourceId, cursorRow ?? ""),
  "db.promoteSourceWireContract": (db: Db, sourceId: string, version: number): void => {
    promoteSourceWireContract(db, sourceId, version);
  },
  "db.replaceSourceSyncIssues": (
    db: Db,
    sourceId: string,
    deviceId: string,
    issues: readonly SyncIssue[],
    assessments?: readonly SyncIssueAssessment[],
  ) => replaceSourceSyncIssues(db, sourceId, deviceId, issues, undefined, assessments),
  "db.preparePendingSourcePage": (db: Db, args: PreparePendingSourcePage) =>
    preparePendingSourcePage(db, args),
  "db.acknowledgePendingSourcePage": (db: Db, args: Omit<PreparePendingSourcePage, "payload">) =>
    acknowledgePendingSourcePage(db, args),
  "db.abandonPendingSourcePage": (db: Db, args: Omit<PreparePendingSourcePage, "payload">) =>
    abandonPendingSourcePage(db, args),
  "db.revokeSyncAttempt": (db: Db, sourceId: string, expectedEpoch: number, cursorRow?: string) =>
    revokeSyncAttempt(db, sourceId, expectedEpoch, cursorRow ?? ""),
  "db.resetMemberCursor": (
    db: Db,
    sourceId: string,
    deviceId: string,
    retainCursor = true,
    askedContent?: ResyncContent,
  ): void => {
    resetMemberCursor(db, sourceId, deviceId, retainCursor, askedContent);
  },
  "db.resetSourceCursors": (
    db: Db,
    sourceId: string,
    memberRows: boolean,
    asked?: { content: ResyncContent; streamIds: readonly string[] },
  ): void => {
    resetSourceCursors(db, sourceId, memberRows, asked);
  },
  "db.requestContentPass": (
    db: Db,
    sourceId: string,
    streamIds: readonly string[],
    content: ResyncContent,
  ): void => requestContentPass(db, sourceId, streamIds, content),
  "db.offerContentPass": (
    db: Db,
    streams: readonly { sourceId: string; streamId: string }[],
    content: ResyncContent,
  ): void => offerContentPass(db, streams, content),
  "db.commitContentPass": (db: Db, commit: ContentPassCommit): boolean =>
    commitContentPass(db, commit),
  "db.cancelContentPass": (db: Db, sourceId: string, content: ResyncContent): ContentPassCancel =>
    cancelContentPass(db, sourceId, content),

  "db.setSyncState": (
    db: Db,
    sourceId: string,
    cursor: SyncCursor,
    meta?: SourceSyncMeta,
    writeEpoch?: number,
    deviceId?: string,
  ): boolean =>
    setSyncState(db, sourceId, cursor, meta, undefined, false, writeEpoch, deviceId ?? ""),
  "db.commitSourceFrontier": (db: Db, page: SourceFrontierPage): void =>
    commitSourceFrontier(db, page),
  "db.markSourceFrontier": (
    db: Db,
    sourceId: string,
    deviceId: string,
    mark: SourceFrontierMark,
    at: number | null,
  ): void => markSourceFrontier(db, sourceId, deviceId, mark, at),
  "db.setSourceMeta": (db: Db, sourceId: string, meta: SourceSyncMeta): void => {
    setSourceMeta(db, sourceId, meta);
  },
  "db.applySourceUrlRecanonicalizationPage": (
    db: Db,
    cursor: SourceUrlRecanonicalizationCursor,
    mutations: readonly SourceUrlRecanonicalizationMutation[],
  ) => applySourceUrlRecanonicalizationPage(db, cursor, mutations),
  "db.finishSourceUrlRecanonicalization": (db: Db, cursor: SourceUrlRecanonicalizationCursor) =>
    finishSourceUrlRecanonicalization(db, cursor),
  // Note: `db.upsertWithCursor` lives in `writerYieldableHandlers` —
  // it's the collector's hot ingest path (realtime priority), so we
  // want it to yield between doc chunks rather than park the writer
  // for the entire page.
  "db.setSyncError": (
    db: Db,
    sourceId: string,
    errorMessage: string,
    deviceId?: string,
    remediation?: SyncRemediation,
    reporterDeviceId?: string,
  ): void => {
    setSyncError(db, sourceId, errorMessage, deviceId ?? "", remediation, reporterDeviceId);
  },

  "db.recoverReauthReminder": (
    db: Db,
    principal: string,
    deviceId: string,
    collapsePrefix: string,
    now: number,
  ): number =>
    db
      .transaction(() => {
        clearReauthReminder(db, principal, deviceId);
        return supersedeNotificationsByCollapseIdPrefix(db, collapsePrefix, now);
      })
      .immediate(),
  "db.reserveReauthReminder": (
    db: Db,
    principal: string,
    deviceId: string,
    now: number,
    cfg: ReauthBackoffConfig,
    sourceId?: string,
  ) =>
    reserveActiveReauthReminder(
      db,
      principal,
      deviceId,
      now,
      cfg.reservationTtlMs,
      (existing) => isReminderDue(existing, now, cfg),
      sourceId,
    ),
  "db.releaseReauthReminder": (db: Db, token: string) => releaseReauthReminder(db, token),
  "notifications.commitReauthReminder": (
    db: Db,
    token: string,
    now: number,
    input: EnqueueNotificationInput,
  ) => commitReauthReminderNotification(db, token, now, input),
  "mobilePermission.replace": (
    db: Db,
    input: {
      sourceId: SourceId;
      deviceId: DeviceId;
      report: MobilePermissionHealthReport;
      receivedAt: number;
    },
  ) => replaceOwnedMobilePermissionHealth(db, input),
  "mobilePermission.reserveReminder": (
    db: Db,
    sourceId: SourceId,
    now: number,
    cfg: MobilePermissionBackoffConfig,
  ) => reserveMobilePermissionReminder(db, sourceId, now, cfg),
  "mobilePermission.releaseReminder": (db: Db, token: string, episodeId: string) =>
    releaseMobilePermissionReminder(db, token, episodeId),
  "notifications.commitMobilePermissionReminder": (
    db: Db,
    token: string,
    episodeId: string,
    now: number,
    input: EnqueueNotificationInput,
  ) => commitMobilePermissionReminderNotification(db, token, episodeId, now, input),

  "db.clearSyncError": (db: Db, sourceId: string, deviceId?: string): void => {
    clearSyncError(db, sourceId, deviceId);
  },

  // ── people.ts ─────────────────────────────────────────────────────
  "people.findOrCreatePerson": (
    db: Db,
    mention: PersonMention,
    sourceId: string,
    docDate: string,
  ) => findOrCreatePerson(db, mention, sourceId, docDate),
  "people.resolveDocumentPeople": (
    db: Db,
    docId: string,
    people: PersonMention[],
    sourceId: string,
    docDate: string,
  ) => resolveDocumentPeople(db, docId, people, sourceId, docDate),
  // Note: `people.backfillManyPeople` lives in `writerYieldableHandlers`.
  "people.seedFromContacts": (db: Db) => seedFromContacts(db),
  "people.upsertSeedFromContacts": (db: Db, plan: SeedFromContactsPlan) =>
    upsertSeedFromContacts(db, plan),
  "people.detectSelfFromSourceIds": (db: Db, hooks: readonly SelfIdentitySource[]): number =>
    detectSelfFromSourceIds(db, hooks),
  "people.bootstrapSelfFromConfig": (
    db: Db,
    configSelf:
      { name?: string; emails?: readonly string[]; phones?: readonly string[] } | undefined,
  ): string | null => reconcileSelfFromConfig(db, configSelf),
  "people.electSelf": (db: Db, choice: SelfChoice): ElectedSelf => electSelf(db, choice),
  "people.mergePeople": (db: Db, winnerId: string, loserId: string): void => {
    mergePeople(db, winnerId, loserId);
  },
  "people.runMergePass": (db: Db) => runMergePass(db),
  "people.collapseTransitiveChains": (db: Db) => collapseTransitiveChains(db),
  "people.upsertTransitiveCollapse": (db: Db, rows: TransitiveCollapseRow[]) =>
    upsertTransitiveCollapse(db, rows),
  // Note: `people.rebuildPeopleFromDocuments` lives in
  // `writerYieldableHandlers` below — the O(corpus) flag-clear is batched and
  // polls the preempt token so a rebuild can't park realtime ingest.
  "people.refreshPeopleCounts": (db: Db): void => {
    refreshPeopleCounts(db);
  },
  "people.upsertPeopleCounts": (db: Db, rows: PeopleCountRow[]) => upsertPeopleCounts(db, rows),
  "people.advanceCountsWatermark": (db: Db, capturedVersion: number) => {
    advanceOccWatermark(db, { job: "people_counts", capturedVersion });
  },
  "people.zeroPeopleCountsForLosers": (db: Db) => zeroPeopleCountsForLosers(db),
  "people.recomputeNamePrimaries": (db: Db) => recomputeNamePrimaries(db),
  "people.upsertInteractionScores": (db: Db, snapshot: InteractionScoresSnapshot) =>
    upsertInteractionScores(db, snapshot),
  "people.markPeopleGraphDirty": (db: Db): void => {
    markPeopleGraphDirty(db);
  },
  "people.createMergeRule": (db: Db, input: CreateMergeRuleInput) => createMergeRule(db, input),
  "people.deleteMergeRule": (db: Db, ruleId: string) => deleteMergeRule(db, ruleId),
  "people.deleteMergeRuleGroup": (db: Db, groupId: string) => deleteMergeRuleGroup(db, groupId),
  // Note: `people.upsertAutoDetectedRules` lives in
  // `writerYieldableHandlers` below — it yields between candidates so a
  // large auto-detect pass can't park realtime ingest.
  "people.upsertMergeEquivalences": (db: Db, snapshot: MergeEquivalenceSnapshot) =>
    upsertMergeEquivalences(db, snapshot),
  "people.unmergePerson": (db: Db, personId: string): void => {
    unmergePerson(db, personId);
  },
  // Note: `people.physicalDedupSharedAliases` lives in
  // `writerYieldableHandlers` below — it yields between clusters so a large
  // dedup pass can't park realtime ingest.
  "people.pruneNoreplyAliases": (db: Db) => pruneNoreplyAliases(db),
  "people.upgradePlaceholderCanonicalNames": (db: Db) => upgradePlaceholderCanonicalNames(db),
  "people.demoteSharedAddresses": (db: Db, nameThreshold?: number, maxEmails?: number) =>
    demoteSharedAddresses(db, nameThreshold, maxEmails),
  "people.upsertMergeCandidates": (db: Db, proposals: readonly MergeCandidateProposal[]) =>
    upsertMergeCandidates(db, proposals),
  "people.acceptMergeCandidate": (db: Db, input: AcceptMergeCandidateInput) =>
    acceptMergeCandidate(db, input),
  "people.denyMergeCandidate": (db: Db, candidateId: string) => denyMergeCandidate(db, candidateId),
  "people.mergeCluster": (
    db: Db,
    personIds: readonly string[],
    opts?: { reason?: string | null; createdBy?: string | null },
  ) => mergeCluster(db, personIds, opts ?? {}),
  "people.pruneSuppressedMergeCandidates": (db: Db) => pruneSuppressedMergeCandidates(db),
  "people.autoApproveHighConfidenceCandidates": (db: Db) => autoApproveHighConfidenceCandidates(db),
  "people.reconcilePendingMergeCandidates": (
    db: Db,
    proposals: readonly MergeCandidateProposal[],
  ) => reconcilePendingMergeCandidates(db, proposals),
  "people.applyMergeAdjudication": (db: Db, input: ApplyMergeAdjudicationInput) =>
    applyMergeAdjudication(db, input),
  "people.upsertTokenLabels": (db: Db, rows: readonly TokenLabelRow[]) =>
    upsertTokenLabels(db, rows),

  // ── links.ts ──────────────────────────────────────────────────────
  "links.reconcileUnresolvedLinks": (db: Db, limit?: number) => reconcileUnresolvedLinks(db, limit),
  "links.beginDeclarationUpdate": (db: Db) => beginLinkDeclarationUpdate(db),
  "links.finishDeclarationUpdate": (db: Db) => finishLinkDeclarationUpdate(db),
  // `links.upsertLinkResolutions` lives in `writerYieldableHandlers` below.
  // URL-reconciliation batches are split into bounded transactions so the
  // background repair pass cannot park realtime ingest on the single writer.
  "db.applyExtractedDates": (db: Db, entries: DateExtractionResult[]) =>
    applyExtractedDates(db, entries),
  "db.applyMentionJudgements": (
    db: Db,
    records: MentionJudgementRecord[],
    deferrals: MentionJudgementDeferral[],
    answers: WorthAnswer[],
    decisions: CognitionDecisionRecord[] = [],
  ) => applyMentionJudgements(db, records, deferrals, answers, decisions),
  "db.requeueStaleMentionJudgements": (db: Db, rubricVersion: string, limit: number) =>
    requeueStaleMentionJudgements(db, rubricVersion, limit),
  "db.resettleMentionJudgements": (db: Db, threshold: number, modelId: string, limit: number) =>
    resettleMentionJudgements(db, threshold, modelId, limit),
  // Drain of source-declared forward-reference edges: resolve parked
  // edges whose target has since been ingested, promote them into
  // document_links, and TTL-drop ones whose target never arrived.
  "edges.drainPending": (db: Db, limit?: number) => drainPendingEdges(db, { limit }),
  // Note: `links.upsertExtractedLinksBatch` lives in
  // `writerYieldableHandlers` below — link batches commonly produce
  // hundreds of inserts per doc and the original single-transaction
  // shape parked the writer for 2-3 s per call.
  "links.markLinkStatsDirty": (db: Db): void => {
    markLinkStatsDirty(db);
  },
  "links.upsertLinkStats": (db: Db, agg: LinkStatsAggregation) => upsertLinkStats(db, agg),
  "links.reconcileLinkStatsCounters": (db: Db) => reconcileLinkStatsCounters(db),

  // ── sqlite-catalog.ts ─────────────────────────────────────────────
  // Finished rows from the read worker: one primary-key upsert per catalog table.
  "catalog.upsertSqliteTableStats": (db: Db, rows: SqliteTableStatsRow[]): void => {
    upsertSqliteTableStats(db, rows);
  },

  // ── access / MCP OAuth ────────────────────────────────────────────
  "access.oauthClientRegister": (db: Db, input: OAuthClientRegistrationInput) =>
    registerOAuthClient(db, input),
  "access.oauthMetadataClientUpsert": (db: Db, input: OAuthClientMetadataDocument) =>
    upsertOAuthMetadataClient(db, input),
  "access.executionBindingCreate": (db: Db, input: ExecutionBindingCreateInput) =>
    createExecutionBinding(db, input),
  "access.authorizationCreate": (db: Db, input: AuthorizationRequestCreateInput) =>
    createAuthorizationRequest(db, input),
  "access.authorizationNotificationEnqueue": (
    db: Db,
    requestId: string,
    deviceIds: readonly DeviceId[],
  ) => enqueueAccessAuthorizationNotification(db, requestId, deviceIds, Date.now()),
  "access.authorizationDecide": (db: Db, input: AuthorizationRequestDecisionInput) =>
    decideAuthorizationRequest(db, input),
  "access.authorizationIssueCode": (db: Db, browserHandle: string) =>
    issueAuthorizationCode(db, browserHandle),
  "access.authorizationIssueCodeById": (db: Db, requestId: string) =>
    issueAuthorizationCodeById(db, requestId),
  "access.tokenExchange": (db: Db, input: OAuthTokenExchangeInput) => exchangeOAuthToken(db, input),
  "access.executionTokensReissue": (db: Db, input: { deviceId: string; oauthClientId: string }) =>
    reissueExecutionDeviceTokens(db, input),
  "access.grantUpdate": (db: Db, input: AccessGrantUpdateInput) => updateAccessGrant(db, input),
  "access.levelCreate": (db: Db, input: AccessLevelCreateInput) => createAccessLevel(db, input),
  "access.levelUpdate": (db: Db, input: AccessLevelUpdateInput) => updateAccessLevel(db, input),
  "access.levelDelete": (db: Db, input: AccessLevelDeleteInput) => deleteAccessLevel(db, input),
  "access.connectionLevelSet": (db: Db, input: AccessConnectionLevelInput) =>
    setConnectionLevel(db, input),
  "access.deviceLevelSet": (db: Db, input: AccessDeviceLevelInput) => setDeviceLevel(db, input),
  "access.principalRename": (db: Db, input: AccessPrincipalRenameInput) =>
    renameAccessPrincipal(db, input),
  "access.hostIdentityBind": (db: Db, input: HostIdentityBindingInput) =>
    setHostIdentityBinding(db, input),
  "access.hostIdentityUnbind": (db: Db, input: HostIdentityUnbindInput) =>
    removeHostIdentityBinding(db, input),
  "access.hostAgentGrantCreate": (db: Db, input: HostAgentGrantCreateInput) =>
    createHostAgentGrant(db, input),
  "access.hostAgentGrantRevoke": (db: Db, input: HostAgentGrantRevokeInput) =>
    revokeHostAgentGrant(db, input),
  "access.hostAgentDefaultSet": (db: Db, input: HostAgentDefaultInput) =>
    setHostAgentDefault(db, input),
  "access.hostAgentGrantSet": (db: Db, input: HostAgentGrantCreateInput) =>
    setHostAgentGrant(db, input),
  "access.revoke": (db: Db, input: AccessRevocationInput) => revokeAccessEntity(db, input),
  "access.mcpInvocationAudit": (db: Db, input: McpToolInvocationAuditInput): boolean =>
    recordMcpToolInvocationAudit(db, input),
  "access.credentialUsageTouchBatch": (
    db: Db,
    rows: ReadonlyArray<{ credentialId: string; observedAt: number }>,
  ): void => {
    touchPrincipalCredentialUsageBatch(db, rows);
  },
  "access.cleanupBatch": (
    db: Db,
    phase: AccessCleanupPhase,
    now: number,
    limit: number,
    cursor?: OAuthClientCleanupCursor,
  ) => cleanupExpiredAccessStateBatch(db, phase, now, limit, cursor),

  // ── devices.ts ────────────────────────────────────────────────────
  "devices.createDevice": (
    db: Db,
    opts: { name: string; kind: DeviceKind; capabilities?: DeviceCapability },
  ) => createDevice(db, opts),
  "devices.createOrAdoptDevice": (
    db: Db,
    input: {
      name: string;
      kind: DeviceKind;
      capabilities: DeviceCapability;
      scopes: readonly Scope[];
      onlineDeviceIds?: readonly DeviceId[];
    },
  ) => createOrAdoptDevice(db, input),
  "devices.deleteDevice": (db: Db, id: string, options?: DeviceForgetOptions) =>
    forgetDeviceWithPermissionInvalidation(db, DeviceId(id), options),
  "devices.revokeDevice": (
    db: Db,
    id: string,
    pairingFence?: PairingGenerationFence,
    expectedImpactFingerprint?: string,
    revokedBy?: DeviceRevocationInitiator,
  ) =>
    withPairingGenerationFence(db, pairingFence, () =>
      revokeDeviceWithPermissionInvalidation(
        db,
        DeviceId(id),
        Date.now(),
        expectedImpactFingerprint,
        revokedBy,
      ),
    ),
  "devices.renameDevice": (db: Db, id: string, name: string) =>
    renameDevice(db, DeviceId(id), name),
  "devices.replaceDeviceForRepair": (
    db: Db,
    oldId: string,
    opts: { name: string; kind: DeviceKind; capabilities?: DeviceCapability },
  ) => replaceDeviceForRepair(db, DeviceId(oldId), opts),
  "devices.updateDeviceCapabilities": (
    db: Db,
    id: string,
    capabilities: DeviceCapability,
    protocolVersion?: number,
  ) => {
    return updateDeviceCapabilities(db, DeviceId(id), capabilities, protocolVersion);
  },
  "devices.recordReportedVersion": (db: Db, id: string, version: string): boolean =>
    recordReportedDeviceVersion(db, DeviceId(id), version),
  "devices.setUpdateRequest": (
    db: Db,
    id: string,
    request: {
      desiredVersion: string | null;
      state: DeviceUpdateState;
      detail?: string | null;
      onlyIfState?: DeviceUpdateState;
      onlyIfDesiredVersion?: string | null;
      onlyIfReportedVersion?: string | null;
      onlyIfSourceCommit?: string | null;
      notIfState?: DeviceUpdateState;
    },
  ): boolean => setDeviceUpdateRequest(db, DeviceId(id), request),
  "devices.doctorRunBegin": (db: Db, input: BeginDeviceDoctorRunInput): boolean =>
    beginDeviceDoctorRun(db, input),
  "devices.doctorRunStart": (db: Db, input: StartDeviceDoctorRunInput): boolean =>
    startDeviceDoctorRun(db, input),
  "devices.doctorRunRequeue": (db: Db, input: RequeueDeviceDoctorRunInput): boolean =>
    requeueDeviceDoctorRun(db, input),
  "devices.doctorRunFail": (db: Db, input: FailDeviceDoctorRunInput): boolean =>
    failDeviceDoctorRun(db, input),
  "devices.doctorRunComplete": (db: Db, input: CompleteDeviceDoctorRunInput): boolean =>
    completeDeviceDoctorRun(db, input),
  "devices.updateDeviceSelfInfo": (
    db: Db,
    id: string,
    patch: { selfEmails?: string[]; selfPhones?: string[] },
  ): void => {
    updateDeviceSelfInfo(db, DeviceId(id), patch);
  },
  "devices.setNotificationDeliveryHealth": (
    db: Db,
    id: string,
    status: NotificationDeliveryHealth,
    updatedAt: number,
  ): void => {
    setNotificationDeliveryHealth(db, DeviceId(id), status, updatedAt);
  },
  "devices.setApnsToken": (db: Db, id: string, registration: ApnsRegistration): void => {
    setApnsToken(db, DeviceId(id), registration);
  },
  "devices.clearApnsToken": (db: Db, id: string, expected?: ApnsRegistration): boolean => {
    return clearApnsToken(db, DeviceId(id), expected);
  },
  "devices.setFcmToken": (db: Db, id: string, registration: FcmRegistration): void => {
    setFcmToken(db, DeviceId(id), registration);
  },
  "devices.clearFcmToken": (db: Db, id: string, expected?: FcmRegistration): boolean => {
    return clearFcmToken(db, DeviceId(id), expected);
  },
  "devices.setRelayPushConsent": (
    db: Db,
    id: string,
    consent: { appId: string; grantedAt: number },
  ): RelayPushConsentOutcome => setRelayPushConsent(db, DeviceId(id), consent),
  "devices.withdrawRelayPushConsent": (db: Db, id: string): boolean =>
    withdrawRelayPushConsent(db, DeviceId(id)),
  "devices.setRelayPushRegistration": (
    db: Db,
    id: string,
    registration: { relayUrl: string; credential: string; appId: string },
  ): boolean => setRelayPushRegistration(db, DeviceId(id), registration),
  "notifications.enqueue": (db: Db, input: EnqueueNotificationInput) =>
    enqueueNotification(db, input),
  "notifications.leaseWakes": (db: Db, input: LeaseNotificationWakesInput) =>
    leaseNotificationWakes(db, input),
  "notifications.settleWake": (db: Db, input: SettleNotificationWakeInput) =>
    settleNotificationWake(db, input),
  "notifications.claim": (db: Db, input: ClaimNotificationInput) => claimNotification(db, input),
  "notifications.confirm": (db: Db, input: ConfirmNotificationInput) =>
    confirmNotification(db, input),
  "notifications.cleanupExpired": (db: Db, now: number) => cleanupExpiredNotifications(db, now),
  "devices.bootstrapSelfFromDevices": (db: Db) => bootstrapSelfFromDevices(db),
  "devices.touchDevice": (db: Db, id: string): void => {
    touchDevice(db, DeviceId(id));
  },
  // Forwarded whole and typed from createPairing itself, so every option the
  // caller sets (access level, TLS fingerprint, self annotation) reaches it.
  "devices.createPairing": (db: Db, opts: CreatePairingOptions) => createPairing(db, opts),
  "devices.consumePairing": (db: Db, pairingCode: string, expectedKind?: DeviceKind) =>
    consumePairing(db, pairingCode, expectedKind),
  "devices.redeemDevicePairing": (
    db: Db,
    input: {
      pairingCode: string;
      expectedKind?: DeviceKind;
      capabilities: DeviceCapability;
      onlineDeviceIds?: readonly DeviceId[];
      idempotencyKey?: string;
    },
  ) => redeemDevicePairing(db, input),
  "devices.revokePairing": (db: Db, pairingCode: string) => revokePairing(db, pairingCode),
  "devices.rotateDeviceToken": (db: Db, input: Parameters<typeof rotateDeviceToken>[1]) =>
    rotateDeviceToken(db, input),
  "devices.bindDeviceKey": (db: Db, id: string, devicePublicKey: string) =>
    bindDeviceKey(db, DeviceId(id), devicePublicKey),
  "devices.redeemAgentIntegrationPairing": (
    db: Db,
    input: Parameters<typeof redeemAgentIntegrationPairing>[1],
  ) => redeemAgentIntegrationPairing(db, input),
  "devices.cleanupExpiredPairings": (db: Db) => cleanupExpiredPairings(db),

  // ── tokens.ts ─────────────────────────────────────────────────────
  "tokens.createToken": (
    db: Db,
    deviceId: string,
    scopes: readonly Scope[],
    name: string | null | undefined,
    opts?: { ttlMs?: number },
  ) => createToken(db, DeviceId(deviceId), scopes, name, opts),
  "tokens.validateToken": (db: Db, rawToken: string) => validateToken(db, rawToken),
  "tokens.touchTokenUsage": (db: Db, tokenId: string, deviceId: string): void => {
    // Swallow SQLITE_BUSY so a transient contention can't surface as a
    // failed beacon back to the caller (caller is fire-and-forget anyway).
    try {
      touchTokenUsage(db, TokenId(tokenId), DeviceId(deviceId));
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "SQLITE_BUSY") throw err;
    }
  },
  // `tokens.touchTokenUsageBatch` is yieldable — see
  // `writerYieldableHandlers` below. Per-row sub-transactions let
  // realtime writer ops preempt mid-batch.
  "tokens.reconcileDeviceTokenScopes": (db: Db, tokenId: string, kind: DeviceKind) =>
    reconcileDeviceTokenScopes(db, TokenId(tokenId), kind),
  "tokens.revokeToken": (db: Db, id: string) => revokeToken(db, TokenId(id)),
  "tokens.ensureBootstrapToken": (db: Db, configDir: string) => ensureBootstrapToken(db, configDir),
  "tokens.createSession": (
    db: Db,
    tokenId: string,
    scopes: readonly Scope[],
    expiresInMs?: number,
  ) => createSession(db, TokenId(tokenId), scopes, expiresInMs),
  "tokens.refreshSessionActivity": (
    db: Db,
    sessionId: string,
    sessionTtlMs: number,
    throttleMs: number,
  ) => refreshSessionActivity(db, sessionId, sessionTtlMs, throttleMs),
  "tokens.validateSession": (db: Db, sessionId: string) => validateSession(db, sessionId),
  "tokens.purgeExpiredSession": (db: Db, sessionId: string): void => {
    purgeExpiredSession(db, sessionId);
  },
  "tokens.deleteSession": (db: Db, sessionId: string): void => {
    deleteSession(db, sessionId);
  },
  "tokens.cleanupExpiredSessions": (db: Db) => cleanupExpiredSessions(db),
  "tokens.cleanupExpiredTokens": (db: Db) => cleanupExpiredTokens(db),
  "activityRetention.pruneBatch": (
    db: Db,
    phase: ActivityRetentionPhase,
    cutoff: number,
    limit: number,
  ) => pruneActivityRetentionBatch(db, phase, cutoff, limit),
  "activityRetention.reclaimPages": (db: Db, maxPages: number) =>
    reclaimActivityRetentionPages(db, maxPages),

  // ── sources.ts ────────────────────────────────────────────────────
  "sources.createSource": (
    db: Db,
    opts: {
      type: SourceType;
      accountId: AccountId;
      deviceId: DeviceId;
      config?: Record<string, unknown>;
      memberConfigOverride?: Record<string, unknown>;
      memberScopedParams?: readonly string[];
      enabled?: boolean;
      pairingFence?: PairingGenerationFence;
    },
  ) =>
    withPairingGenerationFence(db, opts.pairingFence, () =>
      createSourceWithPermissionInvalidation(db, opts),
    ),
  "sources.createSourceWithId": (
    db: Db,
    id: string,
    opts: {
      type: SourceType;
      accountId: AccountId;
      deviceId: DeviceId;
      config?: Record<string, unknown>;
      memberConfigOverride?: Record<string, unknown>;
      memberScopedParams?: readonly string[];
      enabled?: boolean;
      pairingFence?: PairingGenerationFence;
    },
  ) =>
    withPairingGenerationFence(db, opts.pairingFence, () =>
      createSourceWithId(db, SourceId(id), opts),
    ),
  "sources.updateSource": (
    db: Db,
    id: string,
    patch: { config?: Record<string, unknown>; enabled?: boolean; deviceId?: DeviceId },
  ) => updateSourceWithPermissionInvalidation(db, SourceId(id), patch),
  "sources.moveSource": (
    db: Db,
    id: string,
    patch: {
      config?: Record<string, unknown>;
      memberConfigOverride?: Record<string, unknown>;
      expectedRevision?: string;
      enabled?: boolean;
      deviceId?: DeviceId;
      expectDeviceId?: DeviceId;
      memberScopedParams?: readonly string[];
      pairingFence?: PairingGenerationFence;
    },
  ) =>
    withPairingGenerationFence(db, patch.pairingFence, () =>
      moveSourceWithPermissionInvalidation(db, SourceId(id), patch),
    ),
  "sources.deleteSource": (db: Db, id: string) =>
    deleteSourceWithPermissionInvalidation(db, SourceId(id)),
  "sources.addMember": (
    db: Db,
    id: string,
    deviceId: string,
    configOverride?: Record<string, unknown>,
    memberScopedParams?: readonly string[],
    pairingFence?: PairingGenerationFence,
    allowDetachedRejoin?: boolean,
  ) =>
    withPairingGenerationFence(db, pairingFence, () =>
      addSourceMember(
        db,
        SourceId(id),
        DeviceId(deviceId),
        undefined,
        configOverride,
        memberScopedParams,
        allowDetachedRejoin,
      ),
    ),
  "sources.updateForMember": (
    db: Db,
    id: string,
    deviceId: string,
    patch: { config?: Record<string, unknown>; enabled?: boolean },
    configOverride: Record<string, unknown>,
    memberScopedParams: readonly string[],
    pairingFence?: PairingGenerationFence,
  ) =>
    withPairingGenerationFence(db, pairingFence, () =>
      updateSourceForMember(
        db,
        SourceId(id),
        DeviceId(deviceId),
        patch,
        configOverride,
        memberScopedParams,
      ),
    ),
  "sources.updateMemberConfig": (
    db: Db,
    id: string,
    deviceId: string,
    configOverride: Record<string, unknown>,
    memberScopedParams: readonly string[],
    pairingFence?: PairingGenerationFence,
    expectedRevision?: string,
  ) =>
    withPairingGenerationFence(db, pairingFence, () =>
      updateExistingSourceMemberConfigOverride(
        db,
        SourceId(id),
        DeviceId(deviceId),
        configOverride,
        memberScopedParams,
        expectedRevision,
      ),
    ),
  "sources.removeMember": (
    db: Db,
    id: string,
    deviceId: string,
    pairingFence?: PairingGenerationFence,
  ) =>
    withPairingGenerationFence(db, pairingFence, () =>
      removeSourceMemberWithPermissionInvalidation(db, SourceId(id), DeviceId(deviceId)),
    ),
  "sources.prepareModeTransition": (
    db: Db,
    id: string,
    toMode: MultiDeviceMode,
    expectedOwnerDeviceId: string,
    memberScopedParams: readonly string[],
    replicaVersionPolicy?: "source-updated-at",
    pairingFence?: PairingGenerationFence,
    contractAuthorityDeviceId?: string,
  ) =>
    withPairingGenerationFence(db, pairingFence, () =>
      prepareSourceModeTransition(
        db,
        SourceId(id),
        toMode,
        DeviceId(expectedOwnerDeviceId),
        undefined,
        memberScopedParams,
        replicaVersionPolicy,
        contractAuthorityDeviceId === undefined ? undefined : DeviceId(contractAuthorityDeviceId),
      ),
    ),
  "sources.adoptModeTransitionBatch": (db: Db, id: string) =>
    adoptSourceModeTransitionBatch(db, SourceId(id)),
  "sources.finalizeModeTransition": (db: Db, id: string) =>
    finalizeSourceModeTransition(db, SourceId(id)),
  "sources.failModeTransition": (db: Db, id: string, message: string) =>
    recordSourceModeTransitionFailure(db, SourceId(id), message),
  "sources.failModeTransitionPublication": (db: Db, id: string, message: string) =>
    recordSourceModeTransitionPublicationFailure(db, SourceId(id), message),
  "sources.completeModeTransitionPublication": (db: Db, id: string) =>
    completeSourceModeTransitionPublication(db, SourceId(id)),
  "sources.failStreamCleanup": (db: Db, job: SourceStreamCleanupJob, message: string) =>
    recordSourceStreamCleanupFailure(db, job, message),
  "sources.completeStreamCleanup": (db: Db, job: SourceStreamCleanupJob) =>
    completeSourceStreamCleanup(db, job),
  "sources.removeSource": (
    db: Db,
    id: string,
    pairingFence?: PairingGenerationFence,
    expectedRevision?: string,
  ) =>
    withPairingGenerationFence(db, pairingFence, () =>
      removeSourceWithPermissionInvalidation(db, SourceId(id), Date.now(), expectedRevision),
    ),
  "sources.markSourceRemoved": (db: Db, id: string, opts?: { cleanupPending?: boolean }) =>
    markSourceRemoved(db, SourceId(id), opts),
  "sources.markSourceCleanupDone": (db: Db, id: string) => markSourceCleanupDone(db, SourceId(id)),
  "sources.clearSourceRemoved": (db: Db, id: string) => clearSourceRemoved(db, SourceId(id)),
  "sources.clearRemovedSourcesHostedBy": (db: Db, deviceId: string, sourceTypes: string[]) =>
    clearRemovedSourcesHostedBy(db, DeviceId(deviceId), sourceTypes),
  "documents.completeFilterIndexQueue": (db: Db, entries: FilterCopyQueueEntry[]) =>
    completeFilterIndexQueue(db, entries),
  "sources.upsertDocumentProfiles": (
    db: Db,
    entries: readonly SourceDocumentProfileEntry[],
    publishedAt: number,
  ) => upsertSourceDocumentProfiles(db, entries, publishedAt),
  "filterLists.delete": (db: Db, sourceId: string, deviceId?: string) =>
    deleteFilterLists(db, sourceId, deviceId),
  "filterLists.sweep": (db: Db, cursor: FilterListKey | null, limit: number) =>
    sweepFilterListRows(db, cursor, limit),
  "filterValues.advancePasses": (db: Db, limit: number) => advanceFilterValuePasses(db, limit),

  // ── briefs (the Brain run queue) ─────────────────────────────
  "cognition.enqueue": (db: Db, input: EnqueueCognitionRunInput, now: number) =>
    enqueueCognitionRun(db, input, now),
  "cognition.claimDue": (db: Db, opts: Parameters<typeof claimDueCognitionRuns>[1]) =>
    claimDueCognitionRuns(db, opts),
  "cognition.finalize": (db: Db, input: FinalizeCognitionRunInput): void =>
    finalizeCognitionRun(db, input),
  // A run that executed outside the queue (watch compilation): insert its row
  // already settled, with attribution + spend in the same transaction.
  "cognition.recordSettledRun": (db: Db, input: RecordSettledCognitionRunInput): void =>
    recordSettledCognitionRun(db, input),
  // One decision-model answer (the worth gate's audit + reuse ledger).
  "cognition.recordDecision": (db: Db, record: CognitionDecisionRecord): void =>
    insertCognitionDecision(db, record),
  // Readiness barrier: atomically revalidate and release deferred data runs
  // whose datum finished deriving or disappeared. One writer trip per pass.
  "cognition.pullForward": (
    db: Db,
    entries: Array<{
      id: string;
      docId: string;
      observedDebounceUntil: number;
      nextAttemptAt: number;
      expectedNextAttemptAt: number;
    }>,
    activeDerivationStageIds: readonly DerivationStageId[],
  ): number => {
    const activeStages = resolveDerivationStages(activeDerivationStageIds);
    return entries.reduce(
      (n, e) =>
        n +
        (pullForwardReadyCognitionRun(
          db,
          e.id,
          e.docId,
          e.observedDebounceUntil,
          e.nextAttemptAt,
          e.expectedNextAttemptAt,
          activeStages,
        )
          ? 1
          : 0),
      0,
    );
  },
  "cognition.cancelPending": (db: Db, dedupeKeys: string[]) =>
    cancelPendingCognitionRunsByDedupeKeys(db, dedupeKeys),
  "cognition.retractUnclaimed": (db: Db, dedupeKeys: string[]) =>
    retractUnclaimedCognitionRunsByDedupeKeys(db, dedupeKeys),
  "cognition.cancelScheduledForLoop": (db: Db, loopId: string) =>
    cancelScheduledRunsForLoop(db, loopId),
  "cognition.engineStateSet": (db: Db, key: string, value: string): void =>
    setCognitionEngineState(db, key, value),
  "cognition.markAnnotationsRecheckQueued": (
    db: Db,
    store: "doc" | "person",
    ids: string[],
    now: number,
  ): void => markAnnotationsRecheckQueued(db, store, ids, now),
  "live.recordVoiceUsage": (db: Db, input: LiveVoiceUsageSample): void =>
    recordLiveVoiceUsage(db, input),
  // Non-run spend accounting: fold one mechanism call's token usage into its
  // (day, mechanism, model) bucket. Run-settling spend goes through
  // `cognition.finalize`; this op serves mechanisms with no run row (the
  // entailment gate, interactive turns, sub-agents). `countRun: false` folds
  // tokens without bumping the completed-run counter (failed/aborted turns).
  "cognition.recordCognitionSpend": (
    db: Db,
    day: string,
    mechanism: string,
    modelId: string,
    usage: CognitionRunUsage,
    opts?: { countRun?: boolean },
  ): void => recordCognitionSpend(db, day, mechanism, modelId, usage, opts),
  "captions.set": (db: Db, caption: DocumentCaptionWrite): boolean =>
    setDocumentCaption(db, caption),
  "captions.touch": (db: Db, after: string, limit: number): string | null =>
    touchDocumentCaptions(db, after, limit),
  "links.setSamePicture": (db: Db, entries: SamePictureLinks[]): void =>
    setSamePictureLinks(db, entries),
  "captions.hideReplaced": (db: Db, pictures: Array<{ documentId: string; etag: string }>): void =>
    hideReplacedCaptions(db, pictures),
  // Open-loop / brief / notes mutations (the Brain's tool layer).
  "cognition.openLoopCreate": (
    db: Db,
    input: CreateOpenLoopInput,
    dependencies: ConsumptionDependencyContext,
    now: number,
  ) =>
    mutateWithConsumptionDependencies(db, dependencies, "loop", input.id, now, () =>
      createOpenLoop(db, input, now),
    ),
  "cognition.openLoopUpdate": (
    db: Db,
    id: string,
    input: UpdateOpenLoopInput,
    dependencies: ConsumptionDependencyContext,
    now: number,
  ) =>
    mutateWithConsumptionDependencies(db, dependencies, "loop", id, now, () =>
      updateOpenLoop(db, id, input, now),
    ),
  "cognition.openLoopRewritePeople": (
    db: Db,
    id: string,
    actors: readonly string[],
    involved: readonly string[],
  ): boolean => rewriteOpenLoopPeople(db, id, actors, involved),
  "cognition.openLoopLedgerAppend": (
    db: Db,
    loopId: string,
    entry: { runId: string; note: string },
    now: number,
  ): void => {
    appendOpenLoopLedger(db, loopId, entry, now);
  },
  // The write-gated delete records a consolidation trace (the agent-issued
  // `open_loop_delete` path); the storage default is trace-free.
  "cognition.openLoopDelete": (db: Db, id: string, now: number) =>
    deleteOpenLoop(db, id, { retire: true, now }),
  "cognition.sourceDeletionReview": (db: Db, deletedDocIds: readonly string[]) =>
    reviewBrainArtifactsForDeletedDocs(db, deletedDocIds, Date.now()),
  "cognition.annotationCreate": (db: Db, input: CreateDocAnnotationInput, now: number) =>
    createDocAnnotation(db, input, now, true),
  // Atomic create-and-supersede (belief revision): the successor row and the
  // superseded row's invalidated_at + superseded_by stamps land in ONE
  // transaction, so a crash can never leave both claims standing.
  "cognition.annotationCreateSuperseding": (
    db: Db,
    input: CreateDocAnnotationInput,
    supersedesId: string,
    now: number,
  ) => createDocAnnotationSuperseding(db, input, supersedesId, now, true),
  // Pure belief retirement (no create): both rows' liveness is re-checked
  // inside the write, so a target retired by a concurrent write comes back
  // superseded:false instead of being silently re-pointed.
  "cognition.annotationSupersede": (
    db: Db,
    id: string,
    supersededById: string,
    now: number,
  ): { superseded: boolean } => supersedeDocAnnotationBy(db, id, supersededById, now),
  "cognition.annotationUpdate": (
    db: Db,
    id: string,
    patch: UpdateDocAnnotationPatch,
    now: number,
  ) => updateDocAnnotation(db, id, patch, now),
  "cognition.annotationDelete": (db: Db, id: string, now: number): boolean =>
    retractAnnotationWithDependentRechecks(db, "doc", id, now, () =>
      withdrawKnowledgeOwner(db, "doc_annotation", id, now),
    ),
  "cognition.annotationInvalidate": (db: Db, docId: string, now: number) =>
    invalidateAnnotationsForDoc(db, docId, now),
  "cognition.personAnnotationCreate": (
    db: Db,
    input: CreatePersonAnnotationInput,
    now: number,
    budget?: PersonProfileBudget,
  ) => createPersonAnnotation(db, input, now, budget),
  "cognition.personAnnotationCreateSuperseding": (
    db: Db,
    input: CreatePersonAnnotationInput,
    supersedesId: string | readonly string[],
    now: number,
    budget?: PersonProfileBudget,
  ) => createPersonAnnotationSuperseding(db, input, supersedesId, now, budget),
  "cognition.personAnnotationSupersede": (
    db: Db,
    id: string,
    supersededById: string,
    now: number,
    budget?: PersonProfileBudget,
  ): { superseded: boolean } => supersedePersonAnnotationBy(db, id, supersededById, now, budget),
  "cognition.personAnnotationRevise": (
    db: Db,
    id: string,
    patch: UpdatePersonAnnotationPatch,
    now: number,
    budget?: PersonProfileBudget,
  ): boolean => revisePersonAnnotation(db, id, patch, now, budget),
  "cognition.personAnnotationRetract": (
    db: Db,
    id: string,
    now: number,
    budget?: PersonProfileBudget,
  ): boolean =>
    retractAnnotationWithDependentRechecks(db, "person", id, now, () => {
      const owner = getWithdrawalPersonAnnotation(db, id);
      if (budget) {
        if (!owner)
          throw new Error("Person profile changed; reread the complete profile before reconciling");
        assertPersonProfileReceipt(db, owner.personId, budget);
      }
      return withdrawKnowledgeOwner(db, "person_annotation", id, now);
    }),
  "cognition.personAnnotationInvalidate": (db: Db, docId: string, now: number) =>
    invalidatePersonAnnotationsForDoc(db, docId, now),
  "conversationReadState.markSeen": (db: Db, conversationId: string): void =>
    markConversationOpened(db, conversationId),
  "conversationReadState.agentContentArrived": (
    db: Db,
    conversationId: string,
    now: number,
  ): { openedEpisode: boolean } => recordAgentMessage(db, conversationId, now),
  "conversationReadState.forget": (db: Db, conversationIds: readonly string[]): void =>
    forgetConversationReadState(db, conversationIds),
  // The startup writer also activates the local filter index on upgraded stores.
  "lab.initialize": (db: Db, flags: Partial<LabFlags>) => {
    initializeLabFlags(db, flags);
    reconcileSourceFilterIndexing(db);
  },
  "lab.set": (db: Db, id: LabFeatureId, enabled: boolean) => {
    setLabFlag(db, id, enabled);
  },
  "devAnnotations.create": (db: Db, input: CreateDevAnnotationInput, now: number) =>
    createDevAnnotation(db, input, now),
  "devAnnotations.resolve": (db: Db, id: string, now: number, resolvedNote?: string | null) =>
    resolveDevAnnotation(db, id, now, resolvedNote),
  "devAnnotations.delete": (db: Db, id: string): boolean => deleteDevAnnotation(db, id),
  "privacy.answerBegin": (db: Db, input: BeginAnswerTaskInput) => beginAnswerTask(db, input),
  "privacy.answerComplete": (db: Db, input: CompleteAnswerTaskInput) =>
    completeAnswerTask(db, input),
  "privacy.answerFail": (
    db: Db,
    taskId: string,
    ownerId: string,
    now: number,
    failure?: AnswerFailureSummary,
  ): boolean => failAnswerTask(db, taskId, ownerId, now, failure),
  "privacy.approvalResolve": (db: Db, input: ResolveApprovalInput) =>
    // A decision may wait in the writer queue past the presented deadline.
    resolvePrivacyApproval(db, { ...input, now: Date.now() }),
  "privacy.approvalsExpire": (db: Db, now: number): number => expirePrivacyApprovals(db, now),
  "privacy.answersRecover": (db: Db, now: number): number => recoverInterruptedAnswerTasks(db, now),
  "privacy.auditAppend": (db: Db, inputs: ReadonlyArray<AppendAnswerAuditEventInput>): void =>
    appendAnswerAuditEvents(db, inputs),
  "privacy.directAuditAppend": (
    db: Db,
    input: AppendDirectAuditEventInput,
  ): { sessionId: string; eventId: string } => {
    const { session, eventId } = appendDirectAuditEvent(db, input);
    return { sessionId: session.id, eventId };
  },
  "privacy.directSessionDelete": (db: Db, sessionId: string): boolean =>
    deleteDirectAuditSession(db, null, sessionId),
  "privacy.egressRecord": (db: Db, input: RecordAnswerEgressInput) =>
    recordAnswerEgress(db, input, recordMcpToolInvocationAudit, currentDeviceAnswerOwner),
  "privacy.conversationDelete": (db: Db, input: DeletePrivacyConversationInput): boolean =>
    deletePrivacyConversation(db, input),
  "privacy.policyCommit": (db: Db, input: CommitPrivacyPolicyInput) =>
    commitPrivacyPolicy(db, input),
  "privacy.policyDelete": (db: Db, familyId: string, now: number) =>
    deletePrivacyPolicyFamily(db, familyId, now),
  "privacy.policyRename": (db: Db, familyId: string, name: string, now: number) =>
    renamePrivacyPolicyFamily(db, familyId, name, now),
  "privacy.policyMirrorSynced": (db: Db, generation: number, digest: string) =>
    markPrivacyPolicyMirrorSynced(db, generation, digest),
  "privacy.completionsClaim": (db: Db, input: ClaimAnswerCompletionDeliveriesInput) =>
    claimAnswerCompletionDeliveries(db, input),
  "privacy.completionAuthorize": (db: Db, input: AuthorizeAnswerCompletionDeliveryInput) =>
    authorizeAnswerCompletionDelivery(db, input),
  "privacy.completionSettle": (db: Db, input: SettleAnswerCompletionDeliveryInput) =>
    settleAnswerCompletionDelivery(db, input),
  "subscriptions.create": (db: Db, input: CreateSubscriptionMutation) =>
    createSubscription(db, input),
  "subscriptions.setStatus": (db: Db, input: SetSubscriptionStatusMutation) =>
    setSubscriptionStatus(db, input),
  "subscriptions.resolveApproval": (db: Db, input: ResolveSubscriptionApprovalMutation) =>
    resolveSubscriptionApproval(db, { ...input, resolvedAt: Date.now() }),
  "subscriptions.privacyReviewRecord": (db: Db, input: RecordSubscriptionPrivacyReviewMutation) =>
    recordSubscriptionPrivacyReview(db, input),
  "subscriptions.revoke": (db: Db, input: RevokeSubscriptionMutation) =>
    revokeSubscription(db, input),
  "subscriptions.purge": (db: Db, input: PurgeSubscriptionMutation) => purgeSubscription(db, input),
  "subscriptions.fire": (db: Db, input: FireSubscriptionMutation) => fireSubscription(db, input),
  "subscriptions.deliveriesClaim": (db: Db, input: ClaimSubscriptionDeliveriesMutation) =>
    claimSubscriptionDeliveries(db, input),
  "subscriptions.deliveryCommitAuthorize": (
    db: Db,
    input: AuthorizeSubscriptionDeliveryCommitMutation,
  ) => authorizeSubscriptionDeliveryCommit(db, input),
  "subscriptions.deliverySettle": (db: Db, input: SettleSubscriptionDeliveryMutation) =>
    settleSubscriptionDelivery(db, input),
  "subscriptions.answerAuthorityIssue": (
    db: Db,
    input: IssueSubscriptionFiringAnswerAuthorityMutation,
  ) => issueSubscriptionFiringAnswerAuthority(db, input),
  "subscriptions.outcomeAuthorityIssue": (
    db: Db,
    input: IssueSubscriptionFiringOutcomeAuthorityMutation,
  ) => issueSubscriptionFiringOutcomeAuthority(db, input),
  "subscriptions.outcomeRecord": (db: Db, input: RecordSubscriptionFiringOutcomeMutation) =>
    recordSubscriptionFiringOutcome(db, input),
  "subscriptions.answerAuthorityUse": (
    db: Db,
    input: UseSubscriptionFiringAnswerAuthorityMutation,
  ) => useSubscriptionFiringAnswerAuthority(db, input),
  "subscriptions.completionEgressFinalize": (
    db: Db,
    input: FinalizeSubscriptionCompletionEgressMutation,
  ) => finalizeSubscriptionCompletionEgress(db, input),
  "subscriptions.answerEgressFinalize": (
    db: Db,
    input: FinalizeSubscriptionFiringAnswerEgressMutation,
  ) => finalizeSubscriptionFiringAnswerEgress(db, input),
  "subscriptions.expire": (db: Db, now: number): number => expireSubscriptions(db, now),
  "subscriptions.retireConnections": (db: Db, input: RetireConnectionSubscriptionsMutation) =>
    retireConnectionSubscriptions(db, input),
  "subscriptions.connectionAnswerEgressFinalize": (
    db: Db,
    input: FinalizeConnectionFiringAnswerEgressMutation,
  ) => finalizeConnectionFiringAnswerEgress(db, input),
  "mcpEvents.subscribe": (db: Db, input: WebhookSubscribeInput): WebhookSubscribeResult =>
    subscribeWebhook(db, input),
  "mcpEvents.unsubscribe": (db: Db, input: { id: string; grantId: string; now: number }) =>
    unsubscribeWebhook(db, input),
  "mcpEvents.setConnectionHook": (db: Db, input: Parameters<typeof setConnectionHook>[1]) =>
    setConnectionHook(db, input),
  "mcpEvents.removeConnectionHook": (db: Db, input: Parameters<typeof removeConnectionHook>[1]) =>
    removeConnectionHook(db, input),
  "mcpEvents.setWatchHook": (db: Db, input: Parameters<typeof setWatchHook>[1]) =>
    setWatchHook(db, input),
  "mcpEvents.proposeWatchHook": (db: Db, input: Parameters<typeof proposeWatchHook>[1]) =>
    proposeWatchHook(db, input),
  "mcpEvents.confirmWatchHook": (db: Db, input: Parameters<typeof confirmWatchHook>[1]) =>
    confirmWatchHook(db, input),
  "mcpEvents.removeWatchHook": (db: Db, input: Parameters<typeof removeWatchHook>[1]) =>
    removeWatchHook(db, input),
  "watchInstructions.save": (db: Db, input: Parameters<typeof saveWatchInstructions>[1]) =>
    saveWatchInstructions(db, input),
  "watchInstructions.requestChange": (
    db: Db,
    input: Parameters<typeof requestWatchInstructionsChange>[1],
  ) => requestWatchInstructionsChange(db, input),
  "watchInstructions.decide": (
    db: Db,
    input: Parameters<typeof decideWatchInstructionsChange>[1],
  ) => decideWatchInstructionsChange(db, { ...input, now: Date.now() }),
  "watchInstructions.remove": (db: Db, input: Parameters<typeof removeWatchInstructions>[1]) =>
    removeWatchInstructions(db, input),
  "mcpEvents.claim": (db: Db, input: { now: number; limit: number }): ClaimedWebhookDelivery[] =>
    claimWebhookDeliveries(db, input),
  "mcpEvents.settle": (db: Db, input: Parameters<typeof settleWebhookDelivery>[1]) =>
    settleWebhookDelivery(db, input),
  "mcpEvents.prune": (db: Db, input: { now: number; limit: number }) => pruneMcpEvents(db, input),
  "subscriptions.markApprovalNotificationReady": (
    db: Db,
    input: Parameters<typeof markWatchApprovalNotificationReady>[1],
  ) => markWatchApprovalNotificationReady(db, input),
  "mcpEvents.removeCompileEstimate": (db: Db, input: { watchId: string }) =>
    removeWatchCompileEstimate(db, input),
  "mcpEvents.watchLifecycle": (db: Db, input: Parameters<typeof recordWatchLifecycle>[1]) =>
    recordWatchLifecycle(db, input),
  "mcpEvents.issueTicket": (db: Db, input: Parameters<typeof issueEventTicket>[1]) =>
    issueEventTicket(db, input),
  "mcpEvents.revokeTickets": (db: Db, input: Parameters<typeof revokeEventTickets>[1]) =>
    revokeEventTickets(db, input),
  "mcpEvents.openStream": (db: Db, input: Parameters<typeof openEventStream>[1]) =>
    openEventStream(db, input),
  "mcpEvents.closeStream": (db: Db, input: Parameters<typeof closeEventStream>[1]) =>
    closeEventStream(db, input),
  "mcpEvents.closeAllStreams": (db: Db, now: number) => closeAllEventStreams(db, now),
  "mcpEvents.recordStreamDeliveries": (
    db: Db,
    input: Parameters<typeof recordStreamDeliveries>[1],
  ) => recordStreamDeliveries(db, input),
  "mcpEvents.recordPoll": (db: Db, input: Parameters<typeof recordEventPoll>[1]) =>
    recordEventPoll(db, input),
  "subscriptions.claimFiringFollowUps": (
    db: Db,
    input: { now: number; limit: number; streamClosedMs?: number },
  ) => claimFiringFollowUps(db, input),
  "subscriptions.recordFiringOwnerTold": (
    db: Db,
    input: { firingId: string; reason: FiringFollowUpReason; now: number },
  ) => recordFiringOwnerTold(db, input),
  "subscriptions.reconcilePolicy": (db: Db, policyRevision: string, reconciledAt: number): number =>
    reconcileSubscriptionsPolicy(db, policyRevision, reconciledAt),
  "cognition.bootstrapMarkProcessed": (db: Db, docIds: readonly string[], nowIso: string): number =>
    markDocsBootstrapProcessed(db, docIds, nowIso),
  "cognition.bootstrapReadmitFailed": (db: Db, docId: string): boolean =>
    readmitFailedBootstrapDoc(db, docId),
  "cognition.engineCounterAdd": (db: Db, key: string, delta: number): void =>
    addToCognitionEngineCounter(db, key, delta),
  "cognition.coverageRecord": (
    db: Db,
    deltas: readonly CognitionCoverageDelta[],
    now: number,
  ): number => recordCognitionCoverage(db, deltas, now),
  "cognition.coverageRetractOrphans": (db: Db): number => retractOrphanCognitionCoverage(db),
  "cognition.sweepTallyRecord": (db: Db, delta: SweepTallyDelta, now: number): void =>
    recordSweepTally(db, delta, now),
  "temporalAnnotations.create": (db: Db, input: CreateTemporalAnnotationInput, now: number) =>
    insertTemporalAnnotation(db, input, now),
  "temporalAnnotations.update": (
    db: Db,
    id: string,
    patch: UpdateTemporalAnnotationPatch,
    now: number,
  ) => updateTemporalAnnotation(db, id, patch, now),
  "temporalAnnotations.invalidate": (db: Db, id: string, now: number): boolean =>
    invalidateTemporalAnnotation(db, id, now),
  "temporalAnnotations.invalidateForDoc": (
    db: Db,
    docId: string,
    now: number,
  ): TemporalAnnotationInvalidationResult => invalidateTemporalAnnotationsForDoc(db, docId, now),
  "temporalAnnotations.refilePresented": (db: Db, ids: readonly string[], runId: string): null => {
    markTemporalAnnotationsRefilePresented(db, ids, runId);
    return null;
  },
  "temporalAnnotations.relinkProjections": (
    db: Db,
    moves: readonly TemporalProjectionMove[],
  ): number => relinkTemporalAnnotationProjections(db, moves),
  "cognition.observationCreate": (
    db: Db,
    input: CreateObservationInput,
    dependencies: ConsumptionDependencyContext,
    now: number,
  ) =>
    mutateWithConsumptionDependencies(db, dependencies, "observation", input.id, now, () =>
      createObservation(db, input, now, dependencies.temporalPair),
    ),
  "cognition.observationTransition": (
    db: Db,
    id: string,
    transition: ObservationTransition,
    now: number,
  ): boolean => transitionObservation(db, id, transition, now),
  "cognition.observationScores": (db: Db, id: string, scores: ObservationScores, now: number) =>
    recordObservationScores(db, id, scores, now),
  "cognition.observationClaims": (
    db: Db,
    id: string,
    claims: readonly ObservationClaim[],
    now: number,
  ) => recordObservationClaims(db, id, claims, now),
  "cognition.observationExpire": (db: Db, now: number): string[] => expireObservations(db, now),
  "cognition.observationDropForLoop": (db: Db, loopId: string, now: number): string[] =>
    dropObservationsForResolvedLoop(db, loopId, now),
  "cognition.observationUserAction": (db: Db, id: string, userAction: string | null, now: number) =>
    setObservationUserAction(db, id, userAction, now),
  "noteAgent.enqueue": (db: Db, now: number) => enqueueNewNotes(db, now),
  "noteAgent.skip": (db: Db, now: number) => skipNewNotes(db, now),
  "cognition.morningBriefItemsClear": (db: Db, messageId: string) =>
    clearMorningBriefMessageItems(db, messageId),
  "noteAgent.handoffReserve": (db: Db, input: NoteHandoff) => reserveNoteHandoff(db, input),
  "noteAgent.handoffClaim": (db: Db, now: number) => claimNoteHandoff(db, now),
  "noteAgent.handoffComplete": (db: Db, input: NoteHandoff, now: number) =>
    completeNoteHandoff(db, input, now),
  "noteAgent.handoffCancel": (db: Db, id: string) => cancelNoteHandoff(db, id),
  "noteAgent.claim": (db: Db, now: number) => claimDueNote(db, now),
  "noteAgent.admitMutation": (db: Db, entryId: string, attempt: number, now: number) =>
    admitNoteMutation(db, entryId, attempt, now),
  "noteAgent.settleMutation": (
    db: Db,
    entryId: string,
    attempt: number,
    outcome: Parameters<typeof settleNoteMutation>[3],
    now: number,
  ) => settleNoteMutation(db, entryId, attempt, outcome, now),
  "noteAgent.finish": (
    db: Db,
    entryId: string,
    attempt: number,
    outcome: Parameters<typeof finishNoteRun>[3],
    now: number,
  ) => finishNoteRun(db, entryId, attempt, outcome, now),
  "cognition.taskCommand": (
    db: Db,
    command: TaskCommand,
    now: number,
    opts?: ApplyTaskCommandOptions,
  ) => applyTaskCommand(db, command, now, opts),
  // The interest ledger.
  "interest.record": (
    db: Db,
    signal: NewInterestSignal,
    supersede: InterestSupersedeScope | null,
  ): InterestSignal => recordInterestSignal(db, signal, supersede),
  "interest.supersede": (db: Db, by: InterestSupersedeScope, now: number): number =>
    supersedeInterestSignals(db, by, now),
  "interest.embedding": (
    db: Db,
    id: string,
    embedding: { vector: ArrayLike<number>; model: string } | null,
    now: number,
  ): boolean => setInterestSignalEmbedding(db, id, embedding, now),
  "interest.resetEmbeddings": (db: Db, model: string): number =>
    resetInterestEmbeddingsNotFrom(db, model),
  "interest.reaction": (
    db: Db,
    input: ApplyBriefReactionInput,
    now: number,
  ): BriefItemReaction | null => applyBriefReaction(db, input, now),
  "cognition.taskPropose": (db: Db, loopId: string, proposal: ProposedTaskChange, now: number) =>
    proposeTaskChange(db, loopId, proposal, now),
  "cognition.taskAutoApply": (db: Db, loopId: string, change: AutoAppliedTaskChange, now: number) =>
    autoApplyTaskChange(db, loopId, change, now),
  "cognition.taskProposalWithdraw": (db: Db, loopId: string, proposedAt: number) =>
    withdrawTaskProposal(db, loopId, proposedAt),
  "cognition.observationPrune": (db: Db, olderThan: number, now: number) =>
    pruneClosedObservations(db, olderThan, now),
  "cognition.morningBriefItems": (
    db: Db,
    day: string,
    runId: string,
    observationIds: readonly string[],
  ): boolean => replaceMorningBriefItems(db, day, runId, observationIds),
  "cognition.morningDelivery": (
    db: Db,
    input: Parameters<typeof prepareMorningDelivery>[1],
    now: number,
  ) => prepareMorningDelivery(db, input, now),
  "cognition.morningBriefSent": (
    db: Db,
    input: Parameters<typeof markMorningBriefSent>[1],
    now: number,
  ) => markMorningBriefSent(db, input, now),
  "cognition.notesWrite": (db: Db, content: string, opts: { maxBytes: number; now: number }) =>
    writeCognitionNotes(db, content, opts),
  "cognition.notesAppend": (db: Db, text: string, opts: { maxBytes: number; now: number }) =>
    appendCognitionNotes(db, text, opts),
  "cognition.notesEdit": (
    db: Db,
    oldText: string,
    newText: string,
    opts: { maxBytes: number; now: number },
  ) => editCognitionNotes(db, oldText, newText, opts),
  "cognition.notesWipe": (db: Db, now: number): void => wipeCognitionNotes(db, now),

  // ── omnesis-chat ──────────────────────────────────────────────────
  // Conversations as first-class documents. Replaces
  // the full `link_type='cited'` edge set for a conversation document
  // with the supplied citation list. Pure write, no resolution; targets
  // arrive already resolved as document IDs (the agent's `annotate`
  // tool passed them).
  "omnesisChat.upsertConversationDocument": (
    db: Db,
    doc: DocumentInput,
    projection: ConversationEvidenceProjection,
    citations: ReadonlyArray<ConversationCitationInput>,
  ) => upsertConversationDocument(db, doc, projection, citations),
  "omnesisChat.upsertConversationCitations": (
    db: Db,
    sourceDocId: string,
    citations: ReadonlyArray<ConversationCitationInput>,
    projection?: ConversationEvidenceProjection,
  ) => upsertConversationCitations(db, sourceDocId, citations, projection),

  // ── omnesis-notes ─────────────────────────────────────────────────
  // The quick-capture ledger (`note_entries`). Append is the hot path
  // (one row per captured note); update/delete are the user's edit and
  // hard-delete of a single entry. The per-day document projection is
  // driven separately by the NotesDayUpserter, not by these ops.
  "notes.appendEntry": (
    db: Db,
    entry: NoteEntry,
    audit?: McpToolInvocationAuditInput,
    browserAuthority?: BrowserNoteAuthority,
  ): boolean => insertNoteEntry(db, entry, audit, browserAuthority),
  "notes.updateEntry": (
    db: Db,
    id: string,
    text: string,
    nowIso: string,
    authority?: Parameters<typeof updateNoteEntryText>[4],
  ): boolean => updateNoteEntryText(db, id, text, nowIso, authority),
  "notes.updateBrowserEntry": (db: Db, input: BrowserNoteEditInput) =>
    updateBrowserNoteEntry(db, input),
  "notes.share": (db: Db, change: ShareWrite) => writeShare(db, change),
  "notes.deleteEntry": (db: Db, id: string) => deleteNoteEntry(db, id),
  // Voice notes waiting on the transcriber: queue one (the audio arrives
  // with the capture), record an attempt, and drop one when it is done with.
  "voiceNotes.enqueue": (db: Db, row: NewPendingVoiceNote): boolean =>
    insertPendingVoiceNote(db, row),
  "voiceNotes.reschedule": (db: Db, noteId: string, attempts: number, nextAttemptAt: string) =>
    reschedulePendingVoiceNote(db, noteId, attempts, nextAttemptAt),
  "voiceNotes.delete": (db: Db, noteId: string) => deletePendingVoiceNote(db, noteId),
  // Recorded conversations: a phone's session and its uploaded chunks, and
  // the transcription queue's bookkeeping over them.
  "recordings.createSession": (db: Db, session: NewRecordingSession): boolean =>
    insertRecordingSession(db, session),
  "recordings.insertChunk": (db: Db, chunk: NewRecordingChunk): InsertRecordingChunkOutcome =>
    insertRecordingChunk(db, chunk),
  "recordings.finishSession": (
    db: Db,
    id: string,
    chunkCount: number,
    endedAt: string,
    now: string,
  ): FinishRecordingOutcome => finishRecordingSession(db, id, chunkCount, endedAt, now),
  "recordings.abandonSession": (db: Db, id: string, now: string): boolean =>
    abandonRecordingSession(db, id, now),
  "recordings.rescheduleChunk": (
    db: Db,
    sessionId: string,
    seq: number,
    attempts: number,
    nextAttemptAt: string,
  ) => rescheduleRecordingChunk(db, sessionId, seq, attempts, nextAttemptAt),
  "recordings.settleChunk": (
    db: Db,
    sessionId: string,
    seq: number,
    outcome: RecordingChunkSettlement,
    settling: RecordingChunkSettling,
  ): boolean => settleRecordingChunk(db, sessionId, seq, outcome, settling),
  "recordings.purgeAudio": (db: Db, settledBefore: string): number =>
    purgeRecordingAudio(db, settledBefore),
  "recordings.setTitle": (db: Db, id: string, title: string | null): boolean =>
    setRecordingTitle(db, id, title),
  "recordings.dismissSuggestion": (
    db: Db,
    sessionId: string,
    key: string,
    dismissedAt: string,
  ): boolean => dismissRecordingSuggestion(db, sessionId, key, dismissedAt),
  "recordings.markProjected": (db: Db, id: string, revision: number) =>
    markRecordingSessionProjected(db, id, revision),
  "recordings.assignVoices": (
    db: Db,
    sessionId: string,
    chunks: Array<{ seq: number; windows: VoiceWindow[] }>,
    matches: RecordingVoiceMatch[] = [],
  ) => assignRecordingVoices(db, sessionId, chunks, matches),
  "recordings.setVoiceProfile": (db: Db, profile: RecordingVoiceProfile) =>
    setRecordingVoiceProfile(db, profile),
  "recordings.deleteVoiceProfile": (db: Db, scope: RecordingVoiceProfileScope): boolean =>
    deleteRecordingVoiceProfile(db, scope),
  "recordings.setKnownVoice": (db: Db, voice: RecordingKnownVoice) =>
    setRecordingKnownVoice(db, voice),
  "recordings.deleteKnownVoices": (db: Db, id?: string): number =>
    deleteRecordingKnownVoices(db, id),
  "recordings.closeConversations": (
    db: Db,
    sessionId: string,
    spans: ClosedRecordingConversation[],
    closedAt: string,
  ): number => closeRecordingConversations(db, sessionId, spans, closedAt),
  "recordings.setConversationTitle": (
    db: Db,
    sessionId: string,
    n: number,
    title: string | null,
  ): boolean => setRecordingConversationTitle(db, sessionId, n, title),
  "recordings.markConversationProjected": (
    db: Db,
    sessionId: string,
    n: number,
    contentHash: string | null,
  ) => markRecordingConversationProjected(db, sessionId, n, contentHash),
  "recordings.setSpeaker": (
    db: Db,
    sessionId: string,
    speaker: number,
    mapping: RecordingSpeakerMapping,
  ): boolean => setRecordingSpeaker(db, sessionId, speaker, mapping),
  "recordings.addParticipant": (
    db: Db,
    sessionId: string,
    participant: NewRecordingParticipant,
    addedAt: string,
  ): boolean => addRecordingParticipant(db, sessionId, participant, addedAt),
  "recordings.removeParticipant": (db: Db, sessionId: string, key: string): boolean =>
    removeRecordingParticipant(db, sessionId, key),
  "recordings.deleteSession": (db: Db, id: string): boolean => deleteRecordingSession(db, id),
  "recordings.addMark": (db: Db, mark: RecordingMark): boolean => insertRecordingMark(db, mark),
  "notes.applyTranscript": (db: Db, id: string, expected: string, text: string, nowIso: string) =>
    applyNoteEntryTranscript(db, id, expected, text, nowIso),

  // Append one pushed agent-conversation turn to the ledger. The per-bucket
  // day-document projection is driven separately by the
  // AgentConversationsUpserter, not by this op.
  "agentMessages.appendMessage": (db: Db, m: AgentMessageRow): boolean => insertAgentMessage(db, m),

  // ── near-dupes ────────────────────────────────────────────────────
  // Writer-side enqueue of inbox rows from event-bus subscribers.
  // The dedup index keeps one row per (doc, reason); a re-enqueue replaces
  // it rather than being ignored, so the row carries the newest id.
  "nearDup.enqueueInbox": (db: Db, docIds: ReadonlyArray<string>, reason: NearDupInboxReason) =>
    enqueueNearDupInbox(db, docIds, reason),
  // Boot-time algo-version bump. Idempotent — re-running with the
  // already-active version is a no-op. Single transaction inside the
  // helper, so this op doesn't need to yield.
  "nearDup.bumpAlgo": (db: Db, config: ResolvedNearDupConfig) => bumpNearDupAlgo(db, config),
  "nearDup.generationSweepStep": (db: Db, config: ResolvedNearDupConfig) =>
    generationSweepStep(db, config),
  // OCC dirty-mark for the DF refresh job. Direct callers (admin
  // tools, tests) bump this; production code bumps inline from the
  // ingest path via the DB cascade hooks.
  "nearDup.markDfDirty": (db: Db): void => {
    markNearDupDfDirty(db);
  },
} as const;

/**
 * Yieldable variants. Handler signature is `(db, token, ...args)` instead
 * of `(db, ...args)`. May return a `{kind:"yield", resume}` outcome to
 * cooperatively yield mid-flight (`asOutcome()` in the runner detects it
 * and re-enqueues at the same priority).
 *
 * Names listed here are dispatched first in the writer worker. The
 * non-yieldable fallback only applies when a name appears in
 * `writerHandlers` and not here.
 */
import type Database from "better-sqlite3";
import type { ConversationEvidenceProjection } from "../sources/omnesis-chat/evidence-projection.js";
import type {
  ProposedTaskChange,
  ObservationClaim,
  ObservationScores,
} from "../brain/storage/types.js";
import type {
  VocabularySettings,
  ExtractedVocabularyDocument,
} from "../transcribe/vocabulary/types.js";

export const writerYieldableHandlers = {
  /**
   * One page of a published filter list, written in sub-batches. Gives the
   * writer back once the slice is spent or a higher-priority write waits; the
   * resumed call carries on from the row it stopped at.
   */
  "filterLists.stagePart": (
    db: Db,
    token: PreemptToken,
    args: Omit<StageFilterListPartArgs, "resume">,
    resume?: StageFilterListPartArgs["resume"],
  ) => {
    const result = stageFilterListPart(
      db,
      { ...args, resume },
      { shouldYield: sliceDeadline(token, FILTER_LIST_STAGE_SLICE_MS) },
    );
    if (result.kind === "yield") return { kind: "yield" as const, resume: [args, result.resume] };
    return result.outcome;
  },
  /**
   * Bounded by its step limit, by the preempt token and by a time slice
   * between steps; the frontier is durable per step, so stopping early only
   * leaves it pending for the caller's next call.
   */
  "knowledge.advanceCascade": (db: Db, token: PreemptToken, limit: number, now: number) =>
    advanceKnowledgeCascade(db, limit, now, undefined, {
      requested: sliceDeadline(token, BACKGROUND_BATCH_SLICE_MS),
    }),
  "vocabulary.advanceRebuild": (db: Db, token: PreemptToken, settings: VocabularySettings) =>
    advanceTranscriptionVocabularyRebuild(db, settings, token),
  "filterValues.apply": (db: Db, token: PreemptToken, work: FilterValueWork[]) => {
    const result = applyFilterValueWork(db, work, sliceDeadline(token, BACKGROUND_BATCH_SLICE_MS));
    if (result.remaining.length) return { kind: "yield" as const, resume: [result.remaining] };
    return { applied: result.applied };
  },
  "filterValues.applyNames": (db: Db, token: PreemptToken, work: FilterNameWork[]) => {
    const result = applyFilterNameWork(db, work, sliceDeadline(token, BACKGROUND_BATCH_SLICE_MS));
    if (result.remaining.length) return { kind: "yield" as const, resume: [result.remaining] };
    return { applied: result.applied };
  },
  "filterValues.mergePostings": (db: Db, token: PreemptToken, level: number) => {
    const result = mergeFilterPostings(db, level, sliceDeadline(token, BACKGROUND_BATCH_SLICE_MS));
    if (!result.done) return { kind: "yield" as const, resume: [level] };
    return { moved: result.moved };
  },
  "vocabulary.applyBatch": (db: Db, token: PreemptToken, docs: ExtractedVocabularyDocument[]) => {
    const result = applyTranscriptionVocabularyBatch(db, docs, token);
    if (result.remaining.length) return { kind: "yield" as const, resume: [result.remaining] };
    return { applied: result.applied, skipped: result.skipped };
  },
  /**
   * Cooperative-yield variant of `db.upsertDocuments`. Processes the
   * docs in chunks (one transaction per chunk); between chunks, polls
   * the preempt token. If a higher-priority op is waiting, returns a
   * yield outcome with the remaining docs as the continuation arg —
   * Scheduler re-enqueues at the same priority and the higher-priority
   * op runs in between.
   */
  "db.upsertDocuments": (
    db: Db,
    token: PreemptToken,
    docs: DocumentInput[],
    writeEpochs?: Readonly<Record<string, number>>,
    cursorRows?: Readonly<Record<string, string>>,
    streams?: Readonly<Record<string, string>>,
    replicaVersionPolicies?: Readonly<Record<string, "source-updated-at">>,
    priorIgnoredReplicaDocuments: Array<{ sourceId: string; externalId: string }> = [],
    priorSuppressedDocuments: Array<{ sourceId: string; externalId: string }> = [],
    priorStalePartCascades: AbsenceCascade[] = [],
    priorItemDeclarationChanges: string[] = [],
  ) => {
    const result = upsertDocuments(db, docs, {
      token,
      writeEpochs,
      cursorRows,
      streams,
      replicaVersionPolicies,
    });
    const stalePartCascades = [...priorStalePartCascades, ...(result.stalePartCascades ?? [])];
    const itemDeclarationChanges = [
      ...priorItemDeclarationChanges,
      ...(result.itemDeclarationChanges ?? []),
    ];
    if (result.remaining.length > 0) {
      // Carry the specs into the continuation so yielded chunks
      // still canonicalize.
      return {
        kind: "yield" as const,
        resume: [
          result.remaining,
          writeEpochs,
          cursorRows,
          streams,
          replicaVersionPolicies,
          [...priorIgnoredReplicaDocuments, ...result.ignoredReplicaDocuments],
          [...priorSuppressedDocuments, ...result.suppressedDocuments],
          stalePartCascades,
          itemDeclarationChanges,
        ],
      };
    }
    return {
      rejectedSourceIds: result.rejectedSourceIds,
      ignoredReplicaDocuments: [...priorIgnoredReplicaDocuments, ...result.ignoredReplicaDocuments],
      suppressedDocuments: [...priorSuppressedDocuments, ...result.suppressedDocuments],
      ...(stalePartCascades.length > 0 ? { stalePartCascades } : {}),
      ...(itemDeclarationChanges.length > 0 ? { itemDeclarationChanges } : {}),
    };
  },

  /**
   * Cooperative-yield variant of `db.upsertWithCursor`. The collector's
   * per-page sync goes through here at realtime priority — when the
   * page carries more than `UPSERT_WITH_CURSOR_CHUNK_SIZE` documents,
   * the handler chunks the upserts and yields between chunks so the
   * writer queue can drain other realtime work (e.g. token usage
   * flushes, sessions, sync-state writes from other sources) instead
   * of parking 12-25s on one big page.
   *
   * Correctness invariants — see the `upsertWithCursorYieldable`
   * doc-comment in DocumentRepository.ts. Briefly:
   *   - Cursor advance happens ONLY in the final chunk (atomic with
   *     deletes + reconcile). A crash or yield before the final chunk
   *     leaves the cursor stale; collector retry re-sends the page;
   *     idempotent upserts make the retry safe.
   *   - Deletes + reconcile + setSyncState run together in the final
   *     transaction, preserving the original all-or-nothing
   *     guarantee on those operations.
   */
  "db.upsertWithCursor": (db: Db, token: PreemptToken, args: UpsertWithCursorArgs) => {
    const outcome = upsertWithCursorYieldable(db, args, { token });
    if (outcome.kind === "yield") {
      return { kind: "yield" as const, resume: [outcome.resume] };
    }
    return outcome.value;
  },

  /**
   * Yieldable people backfill — per-doc transactions. Stops for a
   * higher-priority enqueue or once the slice is spent, and resumes the rest
   * of the batch from the back of its lane, carrying the running counts.
   */
  "people.backfillManyPeople": (
    db: Db,
    token: PreemptToken,
    batchSize = 50,
    sofar: { processed: number; resolved: number; skipped: number } = {
      processed: 0,
      resolved: 0,
      skipped: 0,
    },
  ) => {
    const r = backfillManyPeople(db, batchSize, {
      shouldStop: sliceDeadline(token, PEOPLE_BACKFILL_SLICE_MS),
    });
    const total = {
      processed: sofar.processed + r.processed,
      resolved: sofar.resolved + r.resolved,
      skipped: sofar.skipped + r.skipped,
    };
    if (r.stopped) {
      return { kind: "yield" as const, resume: [batchSize - r.processed, total] };
    }
    return total;
  },

  /**
   * Keep `sqlite_stat1` current: the first call asks `PRAGMA optimize` which
   * tables need analysis, then each call analyzes tables one at a time under
   * the analysis limit, giving the writer back once the slice is spent.
   */
  "db.refreshPlannerStatistics": (
    db: Db,
    token: PreemptToken,
    units?: string[],
    analyzedSoFar = 0,
    tablesSoFar: string[] = [],
  ) => {
    const result = refreshPlannerStatistics(db, units, {
      shouldStop: sliceDeadline(token, PLANNER_STATISTICS_SLICE_MS),
    });
    const analyzed = analyzedSoFar + result.analyzed.length;
    const tables = [...new Set([...tablesSoFar, ...result.tables])];
    if (result.remaining.length > 0) {
      return { kind: "yield" as const, resume: [result.remaining, analyzed, tables] };
    }
    return { analyzed, tables: tables.length };
  },

  /**
   * Write half of the collapsed-candidate sweep: re-checks and accepts the
   * candidates an io reader found collapsed, in chunks, giving the writer back
   * between them once the slice is spent.
   */
  "people.acceptCollapsedMergeCandidates": (
    db: Db,
    token: PreemptToken,
    ids: string[],
    sweptSoFar = 0,
  ) => {
    const result = acceptCollapsedMergeCandidates(db, ids, {
      shouldStop: sliceDeadline(token, BACKGROUND_BATCH_SLICE_MS),
    });
    const swept = sweptSoFar + result.swept;
    if (result.remaining.length > 0) {
      return { kind: "yield" as const, resume: [result.remaining, swept] };
    }
    return { swept };
  },

  /**
   * Yieldable people rebuild. The `reset` phase clears the people graph +
   * re-seeds (one bounded unit); the `flags` phase clears the O(corpus)
   * `people_resolved_at` markers in batches, polling the token between them.
   * The resume carries the hooks and the phase string (`"flags"`) — plain
   * data, wire-safe. See `rebuildPeopleFromDocuments` for the ordering
   * rationale.
   */
  "people.rebuildPeopleFromDocuments": (
    db: Db,
    token: PreemptToken,
    hooks: readonly SelfIdentitySource[],
    phase: RebuildPhase = "reset",
  ) => {
    const r = rebuildPeopleFromDocuments(db, hooks, token, phase);
    if (r) return { kind: "yield" as const, resume: [hooks, r.resume] };
    return undefined;
  },

  /**
   * Yieldable auto-detect applicator. Same shape as the dedup below: each
   * candidate is one bounded unit (a cluster's physical merge, or one rule
   * insert), and the orchestrator polls the token between them and carries
   * the remaining candidates + running counts on a yield. The resume payload
   * is plain rule sides + numbers, so it is wire-safe. On a continuation the
   * leading `candidates` argument is empty — the resume state carries what is
   * left, so the full set is not re-cloned across worker IPC each time.
   *
   * Yieldable because the candidate set does not drain: a cluster the
   * applicator permanently refuses is re-detected on every 5-minute pass, so
   * without a seam that occupancy recurs for the life of the install.
   */
  "people.upsertAutoDetectedRules": (
    db: Db,
    token: PreemptToken,
    candidates: AutoDetectedRule[],
    resume?: AutoDetectUpsertResumeState,
  ) => {
    const r = upsertAutoDetectedRules(db, candidates, token, resume);
    if (r.resume) {
      return { kind: "yield" as const, resume: [[], r.resume] };
    }
    return { inserted: r.inserted, skipped: r.skipped };
  },

  /**
   * Yieldable strong-identifier dedup. Each cluster's merge is its own
   * bounded transaction; the orchestrator polls the token between clusters
   * and carries the remaining cluster keys + running counts on a yield. The
   * resume payload is plain `{alias_type, alias}` structs + numbers, so it is
   * wire-safe. See the store function for the stale-key rationale.
   */
  "people.physicalDedupSharedAliases": (
    db: Db,
    token: PreemptToken,
    resume?: PhysicalDedupResumeState,
  ) => {
    const r = physicalDedupSharedAliases(db, token, resume);
    if (!r.done) {
      return {
        kind: "yield" as const,
        resume: [
          {
            clusters: r.resumeClusters,
            clustersProcessed: r.clustersProcessed,
            peopleMerged: r.peopleMerged,
          },
        ],
      };
    }
    return { clustersProcessed: r.clustersProcessed, peopleMerged: r.peopleMerged };
  },

  /**
   * Yieldable variant of `tokens.touchTokenUsageBatch`. Per-row
   * commit; token poll between rows. Without this the batch flush
   * parked the writer for several seconds at a time when many
   * tokens had accumulated in the buffer, leaving realtime ops
   * like `db.setSyncError` waiting (observed: 2.2s realtime queue
   * time behind a 3.5s touchTokenUsageBatch).
   *
   * Worker IPC strips brand types, so we re-brand at the boundary.
   * SQLITE_BUSY is swallowed — token usage is informational and a
   * missed beacon comes back on the next flush tick.
   */
  "tokens.touchTokenUsageBatch": (
    db: Db,
    token: PreemptToken,
    rows: ReadonlyArray<{ tokenId: string; deviceId: string }>,
  ) => {
    if (!rows || rows.length === 0) return undefined;
    const branded = rows.map((r) => ({
      tokenId: TokenId(r.tokenId),
      deviceId: DeviceId(r.deviceId),
    }));
    try {
      const result = touchTokenUsageBatch(db, branded, { token });
      if (result.remaining.length > 0) {
        // Resume args are passed back through the wire so they need
        // to be plain (non-branded) — strip the brands. The handler
        // re-brands them on the next invocation.
        const plain = result.remaining.map((r) => ({
          tokenId: r.tokenId as unknown as string,
          deviceId: r.deviceId as unknown as string,
        }));
        return { kind: "yield" as const, resume: [plain] };
      }
      return undefined;
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "SQLITE_BUSY") throw err;
      return undefined;
    }
  },

  /**
   * Yieldable apply of an extraction batch. The token is polled between
   * documents and between chunks within a document, so higher-priority
   * writer work can preempt either way. Returns the applied/skipped/
   * extracted counters AND `remaining` — the rows not yet done. When
   * `remaining` is non-empty the runner re-enqueues at the same priority
   * with those rows as the next call's args.
   *
   * Correctness: a document is not atomic, by design — it spans one
   * transaction per chunk of links. What makes that safe is that
   * `links_extracted_at` is stamped only after the last chunk, so a
   * document stopped part-way still reads as un-extracted and is never
   * mistaken for a finished one. A preempted document comes back carrying
   * how far it got and resumes there; a crashed one comes back carrying
   * nothing and is redone from the delete, which is idempotent.
   * Each chunk that changes links marks the graph dirty in the same
   * transaction so readers see partial progress before a yield.
   */
  "links.upsertExtractedLinksBatch": (
    db: Db,
    token: PreemptToken,
    rows: ExtractedLinkBatchEntry[],
  ) => {
    const result = upsertExtractedLinksBatch(db, rows, { token });
    if (result.remaining.length > 0) {
      return { kind: "yield" as const, resume: [result.remaining] };
    }
    return {
      applied: result.applied,
      skipped: result.skipped,
      extracted: result.extracted,
    };
  },

  /**
   * Bounded URL-reconciliation apply. Each continuation performs at most
   * fifty mutations in one transaction, then polls the preemption token.
   * The running counters and phase offset travel in the continuation; the
   * durable scan cursors advance only after every mutation phase completes.
   */
  "links.upsertLinkResolutions": (
    db: Db,
    token: PreemptToken,
    input: LinkReconcileBatch | LinkReconcileApplyState,
  ) => {
    const result = upsertLinkResolutionsYieldable(db, input, { token });
    if (result.remaining !== null) {
      return { kind: "yield" as const, resume: [result.remaining] };
    }
    return {
      updated: result.updated,
      deleted: result.deleted,
      retargeted: result.retargeted,
    };
  },

  /**
   * One pass through the four near-dup tables, deleting up to
   * `algoSweepChunkSize` rows per table tagged with non-active algos. The
   * token is checked after each delete; a preempted pass returns what it
   * cleared with `done: false`, and the periodic task's next tick runs a
   * fresh pass, so there is no resume state to carry.
   */
  "nearDup.algoSweepStep": (db: Db, token: PreemptToken, config: ResolvedNearDupConfig) =>
    algoSweepStep(db, config, { token }),

  /**
   * Yieldable apply of a NearDupApplyBatch. Bounded chunk transactions
   * with a token poll between them. When the token requests yield or the
   * time slice is spent we pack the un-applied tail into `remaining` and
   * re-enqueue at the same priority — the waiting op slots in between,
   * and the next call resumes where we left off.
   */
  "nearDup.applyBatch": (db: Db, token: PreemptToken, batch: NearDupApplyBatch) => {
    const result = applyNearDupBatch(db, batch, { token, maxSliceMs: NEAR_DUP_APPLY_SLICE_MS });
    if (result.remaining !== null) {
      return { kind: "yield" as const, resume: [result.remaining] };
    }
    return stripRemaining(result);
  },

  /**
   * Chunked apply of a staged DF build. Inserts in batches of
   * DF_APPLY_CHUNK_SIZE, yielding between chunks when the time slice expires
   * or the token fires so same- and higher-priority writes can interleave.
   * Progress is a keyset position in the staging table, carried on the resume.
   */
  "nearDup.applyDfFromStaging": (
    db: Db,
    token: PreemptToken,
    input: {
      stagingPath: string;
      stagingKeyHex?: string;
      algoVersion: string;
      totalDocs: number;
      minDf: number;
      capturedVersion: number;
      expectedRows: number;
    },
    resume: { afterShingle: string | null; applied: number; generation?: number } = {
      afterShingle: null,
      applied: 0,
    },
  ) => {
    const result = applyNearDupDfFromStaging(db, input, resume, {
      token,
      maxSliceMs: NEAR_DUP_DF_APPLY_SLICE_MS,
    });
    if (!result.done) {
      return {
        kind: "yield" as const,
        // The generation travels with the resume. Without it the
        // continuation picks a fresh one and the build ends up split
        // across two, with only the last of them published.
        resume: [
          input,
          {
            afterShingle: result.nextAfterShingle,
            applied: result.rebuilt,
            generation: result.generation,
          },
        ],
      };
    }
    return { rebuilt: result.rebuilt };
  },
} as const;

export type WriterHandlers = typeof writerHandlers;
export type WriterYieldableHandlers = typeof writerYieldableHandlers;

/** Union of every dispatchable writer op name. */
export type WriterOpName = keyof WriterHandlers | keyof WriterYieldableHandlers;

/** Args (post-`db`) accepted by the handler for a given op name. */
export type WriterArgs<K extends WriterOpName> = K extends keyof WriterYieldableHandlers
  ? WriterYieldableHandlers[K] extends (db: Db, token: PreemptToken, ...rest: infer A) => unknown
    ? A
    : never
  : K extends keyof WriterHandlers
    ? WriterHandlers[K] extends (db: Db, ...rest: infer A) => unknown
      ? A
      : never
    : never;

/**
 * Sync return type of the handler. The gate wraps it in a Promise. For
 * yieldable ops we strip the yield-outcome variant since it isn't a
 * value the caller observes — the runner unwraps it via `asOutcome()`.
 */
export type WriterReturn<K extends WriterOpName> = K extends keyof WriterYieldableHandlers
  ? WriterYieldableHandlers[K] extends (...args: never) => infer R
    ? Exclude<R, { kind: "yield"; resume: unknown }>
    : never
  : K extends keyof WriterHandlers
    ? WriterHandlers[K] extends (...args: never) => infer R
      ? R
      : never
    : never;
