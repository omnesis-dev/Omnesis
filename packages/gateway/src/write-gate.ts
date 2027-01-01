// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  commitSourceFrontier,
  markSourceFrontier,
  type SourceFrontierMark,
  type SourceFrontierPage,
} from "./data/repositories/SourceFrontierRepository.js";
import { writeShare, type ShareWrite } from "./shares/storage.js";
import { markWatchApprovalNotificationReady } from "./push/watch-approval-delivery.js";
import {
  membershipInventoryContext,
  pruneMembershipInventories,
  type InventoryScope,
} from "./data/repositories/MembershipInventoryRepository.js";
import type {
  MembershipInventoryContext,
  AccountDescriptor,
  SourceSyncMeta,
  SyncCursor,
} from "@omnesis/source-sdk";
import type { AbsenceImportWindow } from "./absence/import-window.js";
import {
  reconcileStorageRetentionBindings,
  bindStorageRetentionPolicy,
  type ReconcileStorageRetentionBindingsInput,
  type BindStorageRetentionPolicyInput,
  type StorageRetentionBindingResult,
} from "./storage/retention-bindings.js";
import {
  startHistoryCleanupJob,
  updateHistoryCleanupJob,
  cancelHistoryCleanupJob,
  type StartHistoryCleanupJob,
  type UpdateHistoryCleanupJob,
} from "./storage/history-cleanup-store.js";
import {
  startStorageTrimJob,
  applyStorageTrimPage,
  failStorageTrimJob,
  type StartStorageTrimJob,
  type StoredStorageTrimJob,
  type ApplyStorageTrimPage,
  type AppliedStorageTrimPage,
  type FailStorageTrimJob,
} from "./storage/trim-job-store.js";
import { initializeLabFlags, setLabFlag, type LabFeatureId, type LabFlags } from "./lab/store.js";
import { reconcileSourceFilterIndexing } from "./access/filter-indexing.js";

import {
  reserveNoteHandoff,
  claimNoteHandoff,
  completeNoteHandoff,
  cancelNoteHandoff,
  type NoteHandoff,
} from "./brain/note-agent/handoffs.js";
import { finalizeSubscriptionCompletionEgress } from "./subscriptions/store-completion-egress.js";
import { recordLiveVoiceUsage, type LiveVoiceUsageSample } from "./realtime/live-voice-usage.js";
import { upsertConversationDocument } from "./sources/omnesis-chat/document-writer.js";
import { clearMorningBriefMessageItems } from "./brain/storage/morning-brief-items.js";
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
} from "./brain/storage/interest.js";
import {
  admitNoteMutation,
  settleNoteMutation,
  claimDueNote,
  enqueueNewNotes,
  finishNoteRun,
  skipNewNotes,
  type NoteAgentRow,
} from "./brain/note-agent/storage.js";
import {
  applyTaskCommand,
  autoApplyTaskChange,
  withdrawTaskProposal,
  proposeTaskChange,
  type ApplyTaskCommandOptions,
  type AutoAppliedTaskChange,
  type AutoApplyTaskResult,
  type TaskCommand,
  type TaskCommandResult,
} from "./brain/storage/tasks.js";
import type { ConversationEvidenceProjection } from "./sources/omnesis-chat/evidence-projection.js";
import {
  assertPersonProfileReceipt,
  getPersonAnnotation as getWithdrawalPersonAnnotation,
  type PersonProfileBudget,
} from "./brain/storage/person-annotations.js";
import { KnowledgeStorageError } from "./brain/knowledge/types.js";
import { withdrawKnowledgeOwner } from "./brain/knowledge/owner-withdrawal.js";

import {
  knowledgeGateFromCall,
  directKnowledgeGate,
  type KnowledgeWriteGate,
} from "./brain/knowledge/writer.js";

import { promoteSourceWireContract } from "./data/repositories/SourceWireContractRepository.js";
import { replaceSourceSyncIssues } from "./data/repositories/SourceSyncIssueRepository.js";
import type {
  SyncIssue,
  SyncIssueAssessment,
  SyncRemediation,
  DocumentInput,
  PersonMention,
  Scope,
  DeviceId,
  DeviceCapability,
  DeviceKind,
  DeviceUpdateState,
  DeviceRecord,
  ApnsRegistration,
  FcmRegistration,
  NotificationDeliveryHealth,
  SourceId,
  SourceType,
  AccountId,
  MultiDeviceMode,
  TokenId,
  FilterListOutcome,
  ResyncContent,
} from "@omnesis/types";
import {
  preparePendingSourcePage,
  acknowledgePendingSourcePage,
  abandonPendingSourcePage,
  type PendingSourcePage,
  type PreparePendingSourcePage,
} from "./data/repositories/PendingSourcePageRepository.js";

/**
 * WriteGate is the uniform surface for every write against `omnesis.db`.
 *
 * Production code (index.ts → createServer, WS handlers) hands in a
 * gate produced by `writeGateFromScheduler(scheduler)` — that gate
 * routes each typed method through the Scheduler's writer runner
 * (which owns the single writable handle on omnesis.db). Tests that don't need the
 * crash-protection invariant hand in `directWriteGate(db)`, which
 * just wraps the sync write functions in `Promise.resolve` and runs
 * them on the test's own db handle.
 *
 * Why this indirection: the Scheduler-backed gate round-trips every
 * call over a worker `postMessage`, which requires spawning a Worker.
 * Doing that once per test case would add seconds per test file and
 * force every test onto real file-backed DBs. Keeping a sync fallback
 * lets unit tests stay fast without giving up the single-writer
 * invariant in production.
 *
 * All methods are typed; the corresponding op names live in
 * `scheduler/write-ops.ts` (one Task per method). Add new ops by
 * extending both this interface and the WriteOps registry.
 */

import { advanceOccWatermark } from "./data/occ-materialized.js";
import {
  hideReplacedCaptions,
  setDocumentCaption,
  touchDocumentCaptions,
  type DocumentCaptionWrite,
} from "./data/document-captions.js";
import { setSamePictureLinks } from "./data/same-picture-links.js";
import type { SamePictureLinks } from "./same-picture/same-picture-index.js";
import { deleteSourceItemsStep, type SourceItemsCursor } from "./data/document-items.js";
import type { PairingGenerationFence } from "./data/pairing-generation-fence.js";
import { withPairingGenerationFence } from "./data/pairing-generation-fence.js";
type Db = Database.Database;

import {
  cleanupExpiredAccessStateBatch,
  createAccessLevel,
  createAuthorizationRequest,
  createExecutionBinding,
  decideAuthorizationRequest,
  deleteAccessLevel,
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
  setConnectionLevel,
  setDeviceLevel,
  touchPrincipalCredentialUsageBatch,
  updateAccessGrant,
  updateAccessLevel,
  type AccessCleanupPhase,
  type AccessCleanupResult,
  type OAuthClientCleanupCursor,
  type AccessMutationResult,
} from "./access/store.js";
import { currentDeviceAnswerOwner } from "./access/device-answer-scope.js";
import type {
  AccessConnectionLevelInput,
  AccessDeviceLevelInput,
  AccessDeviceLevelResult,
  AccessConnectionLevelResult,
  AccessLevelCreateInput,
  AccessLevelDeleteInput,
  AccessLevelSummary,
  AccessLevelUpdateInput,
  AccessPrincipal,
  AccessPrincipalRenameInput,
  AccessRevocationInput,
  AccessGrantUpdateInput,
  HostAgentDefault,
  HostAgentDefaultInput,
  HostAgentGrant,
  HostAgentGrantCreateInput,
  HostAgentGrantRevokeInput,
  HostAgentRevocation,
  HostIdentityBinding,
  HostIdentityBindingInput,
  HostIdentityUnbindInput,
  AccessGrantUpdateResult,
  AccessAuthorizationNotificationEnqueueResult,
  AuthorizationRequestCreateInput,
  AuthorizationRequestDecisionInput,
  AuthorizationRequestPublic,
  ExecutionBindingCreateInput,
  ExecutionBindingCreateResult,
  OAuthClientRegistration,
  OAuthClientRegistrationInput,
  OAuthClientMetadataDocument,
  OAuthTokenExchangeInput,
  OAuthTokenSet,
  McpToolInvocationAuditInput,
} from "./access/types.js";

import { completeFilterIndexQueue, type FilterCopyQueueEntry } from "./indexer/filter-copy.js";
import {
  upsertDocuments,
  upsertWithCursor,
  prepareDocumentsForWrite,
  deleteDocuments,
  deleteDocumentForUser,
  deleteDocumentForRetention,
  completeDocumentRetention,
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
  applySnapshotAbsencePlan,
  applyReplicaOmissions,
  type ReplicaOmissionArgs,
  type ReplicaVerdictOutcome,
  judgeAnalyticsTombstones,
  recordAnalyticsPresence,
  recordAnalyticsRestorerOmissions,
  recordAnalyticsSweepVerdict,
  type AnalyticsTombstoneArgs,
  type AnalyticsTombstoneVerdict,
  type AnalyticsPresenceArgs,
  type AnalyticsRestorerSnapshotArgs,
  type AnalyticsSweepVerdict,
  reclaimStaleAbsences,
  acknowledgeAbsenceCascade,
  deleteWholeDocumentsByIds,
  sweepDueAbsences,
  type SourceStatsAggregation,
  type AbsenceCascade,
  type AbsenceSweepBatch,
  type SnapshotAbsenceApplied,
  type SnapshotAbsencePlan,
  type StaleAbsenceCandidate,
  type UpsertWithCursorArgs,
  type UpsertWithCursorResult,
  type DeleteAllByStreamResult,
} from "./db.js";
import {
  findOrCreatePerson,
  resolveDocumentPeople,
  backfillManyPeople,
  seedFromContacts,
  upsertSeedFromContacts,
  detectSelfFromSourceIds,
  mergePeople,
  unmergePerson,
  runMergePass,
  collapseTransitiveChains,
  upsertTransitiveCollapse,
  rebuildPeopleFromDocuments,
  refreshPeopleCounts,
  upsertPeopleCounts,
  upsertInteractionScores,
  markPeopleGraphDirty,
  createMergeRule,
  deleteMergeRule,
  deleteMergeRuleGroup,
  upsertAutoDetectedRules,
  upsertMergeEquivalences,
  type AutoDetectedRule,
  type CreateMergeRuleInput,
  type CreateMergeRuleResult,
  type InteractionScoresSnapshot,
  type MergeEquivalenceSnapshot,
  type PeopleCountRow,
  type SeedFromContactsPlan,
  type TransitiveCollapseRow,
  type UpsertMergeEquivalencesResult,
} from "./people.js";
import { physicalDedupSharedAliases } from "./physical-merge.js";
import { pruneNoreplyAliases } from "./bootstrap/prune-noreply-aliases.js";
import { upgradePlaceholderCanonicalNames } from "./bootstrap/upgrade-placeholder-canonical-names.js";
import {
  demoteSharedAddresses,
  type DemoteSharedAddressesResult,
} from "./domain/SharedAddressDemotion.js";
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
  type TokenLabelRow,
  type MergeClusterResult,
  type AcceptMergeCandidateInput,
  type AcceptMergeCandidateResult,
  type ApplyMergeAdjudicationInput,
  type ApplyMergeAdjudicationResult,
  type MergeCandidateProposal,
  type MergeCandidateRow,
  type UpsertMergeCandidatesResult,
} from "./merge-candidates.js";
import { drainPendingEdges } from "./domain/EdgeDeclarationWriter.js";
import {
  reconcileUnresolvedLinks,
  upsertLinkResolutions,
  upsertExtractedLinksBatch,
  markLinkStatsDirty,
  upsertLinkStats,
  type LinkReconcileBatch,
  type ExtractedLinkBatchEntry,
  type LinkStatsAggregation,
} from "./links.js";
import { reconcileLinkStatsCounters } from "./data/repositories/LinkStatsRepository.js";
import { beginLinkDeclarationUpdate, finishLinkDeclarationUpdate } from "./data/list-revisions.js";
import { applyExtractedDates as applyExtractedDatesToDb } from "./enrichment/dates/storage.js";
import {
  applyMentionJudgements as applyMentionJudgementsToDb,
  requeueStaleMentionJudgements as requeueStaleMentionJudgementsInDb,
  resettleMentionJudgements as resettleMentionJudgementsInDb,
  type MentionJudgementDeferral,
  type MentionJudgementRecord,
} from "./enrichment/dates/mention-judgements.js";
import type { WorthAnswer } from "./worth/answers.js";
import type { DateExtractionResult } from "./enrichment/dates/extractor.js";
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
  type TemporalAnnotation,
  type TemporalAnnotationInvalidationResult,
} from "./enrichment/temporal-annotations/storage.js";
import {
  markDocsBootstrapProcessed,
  readmitFailedBootstrapDoc,
} from "./brain/storage/bootstrap.js";
import {
  reviewBrainArtifactsForDeletedDocs,
  type SourceDeletionReview,
} from "./brain/source-deletion-review.js";
import {
  recordCognitionCoverage,
  retractOrphanCognitionCoverage,
  type CognitionCoverageDelta,
} from "./brain/storage/coverage.js";
import { recordSweepTally, type SweepTallyDelta } from "./brain/storage/sweep-tally.js";
import {
  forgetConversationReadState,
  markConversationOpened,
  recordAgentMessage,
} from "./agent/conversation-read-state.js";
import {
  createDevAnnotation,
  resolveDevAnnotation,
  deleteDevAnnotation,
  type CreateDevAnnotationInput,
  type DevAnnotationRow,
} from "./dev-annotations/store.js";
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
  authorizeAnswerCompletionDelivery,
  claimAnswerCompletionDeliveries,
  settleAnswerCompletionDelivery,
  type AppendAnswerAuditEventInput,
  type AppendDirectAuditEventInput,
  type BeginAnswerTaskInput,
  type BegunAnswerTask,
  type CompleteAnswerTaskInput,
  type DeletePrivacyConversationInput,
  type RecordAnswerEgressInput,
  type RecordedAnswerEgress,
  type ResolveApprovalInput,
  type AuthorizeAnswerCompletionDeliveryInput,
  type ClaimedAnswerCompletionDelivery,
  type ClaimAnswerCompletionDeliveriesInput,
  type SettleAnswerCompletionDeliveryInput,
  type AnswerFailureSummary,
} from "./privacy/store.js";
import type { AnswerResponse } from "@omnesis/types/privacy";
import {
  commitPrivacyPolicy,
  deletePrivacyPolicyFamily,
  renamePrivacyPolicyFamily,
  type RenamePrivacyPolicyFamilyResult,
  type DeletePrivacyPolicyFamilyResult,
  markPrivacyPolicyMirrorSynced,
  type CommitPrivacyPolicyInput,
  type CommitPrivacyPolicyResult,
} from "./privacy/policy-history.js";
import {
  issueSubscriptionFiringOutcomeAuthority,
  recordSubscriptionFiringOutcome,
} from "./subscriptions/store-outcome-mutations.js";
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
} from "./subscriptions/store-mutations.js";
import {
  claimFiringFollowUps,
  recordFiringOwnerTold,
  type FiringFollowUp,
  type FiringFollowUpReason,
} from "./subscriptions/store-firing-delivery.js";
import {
  removeConnectionHook,
  setConnectionHook,
  type SetConnectionHookResult,
} from "./mcp/events/connection-hook.js";
import {
  confirmWatchHook,
  proposeWatchHook,
  removeWatchHook,
  setWatchHook,
  type ProposeWatchHookResult,
  type SetWatchHookResult,
  type WatchHook,
} from "./mcp/events/watch-hook.js";
import {
  decideWatchInstructionsChange,
  removeWatchInstructions,
  requestWatchInstructionsChange,
  saveWatchInstructions,
  type DecideWatchInstructionsChangeResult,
  type RequestWatchInstructionsChangeResult,
} from "./subscriptions/watch-instructions.js";
import { removeWatchCompileEstimate, recordWatchLifecycle } from "./mcp/events/lifecycle.js";
import {
  claimWebhookDeliveries,
  pruneMcpEvents,
  settleWebhookDelivery,
  subscribeWebhook,
  unsubscribeWebhook,
  type ClaimedWebhookDelivery,
  type SuspendedWebhook,
  type WebhookAttemptOutcome,
  type WebhookDeliveryTiming,
  type WebhookSubscribeInput,
  type WebhookSubscribeResult,
} from "./mcp/events/store.js";
import {
  closeAllEventStreams,
  closeEventStream,
  issueEventTicket,
  openEventStream,
  recordEventPoll,
  recordStreamDeliveries,
  revokeEventTickets,
  type IssuedEventTicket,
} from "./mcp/events/stream-store.js";
import type {
  AuthorizeSubscriptionDeliveryCommitMutation,
  AuthorizeSubscriptionDeliveryCommitMutationResult,
  ClaimedSubscriptionDelivery,
  ClaimSubscriptionDeliveriesMutation,
  CreateSubscriptionMutation,
  CreateSubscriptionMutationResult,
  EnqueueSubscriptionEvaluationMutation,
  EnqueueSubscriptionEvaluationMutationResult,
  FireSubscriptionMutation,
  FireSubscriptionMutationResult,
  IssueSubscriptionFiringAnswerAuthorityMutation,
  IssueSubscriptionFiringOutcomeAuthorityMutation,
  IssueSubscriptionFiringOutcomeAuthorityMutationResult,
  RecordSubscriptionFiringOutcomeMutation,
  RecordSubscriptionFiringOutcomeMutationResult,
  IssueSubscriptionFiringAnswerAuthorityMutationResult,
  PurgeSubscriptionMutation,
  PurgeSubscriptionMutationResult,
  RecordSubscriptionPrivacyReviewMutation,
  RecordSubscriptionPrivacyReviewMutationResult,
  ResolveSubscriptionApprovalMutation,
  ResolveSubscriptionApprovalMutationResult,
  RevokeSubscriptionMutation,
  RevokeSubscriptionMutationResult,
  ReviseSubscriptionMutation,
  ReviseSubscriptionMutationResult,
  SetSubscriptionStatusMutation,
  SetSubscriptionStatusMutationResult,
  RetireConnectionSubscriptionsMutation,
  RetireConnectionSubscriptionsMutationResult,
  FinalizeConnectionFiringAnswerEgressMutation,
  FinalizeConnectionFiringAnswerEgressMutationResult,
  SettleSubscriptionDeliveryMutation,
  SettleSubscriptionDeliveryMutationResult,
  SettleSubscriptionEvaluationMutation,
  SettleSubscriptionEvaluationMutationResult,
  SubscriptionEvaluationDetail,
  UseSubscriptionFiringAnswerAuthorityMutation,
  ValidateSubscriptionFiringAnswerAuthorityResult,
  FinalizeSubscriptionFiringAnswerEgressMutation,
  FinalizeSubscriptionCompletionEgressMutation,
  FinalizeSubscriptionFiringAnswerEgressMutationResult,
  FinalizeSubscriptionCompletionEgressResult,
} from "./subscriptions/store-types.js";
import {
  zeroPeopleCountsForLosers,
  recomputeNamePrimaries,
} from "./data/repositories/PersonRepository.js";
import { upsertSqliteTableStats, type SqliteTableStatsRow } from "./sqlite-catalog.js";
import { refreshPlannerStatistics } from "./data/planner-statistics.js";
import { electSelf, reconcileSelfFromConfig } from "./domain/SelfIdentity.js";
import type { ElectedSelf, SelfChoice } from "./domain/SelfIdentity.js";
import type { SelfIdentitySource } from "./self-identity-sources.js";
import {
  type AgentIntegrationPairingResult,
  type CreatePairingOptions,
  type PendingPairing,
  type DevicePairingRedemption,
  type DeviceTokenRotation,
  type DeviceKeyBinding,
  type DeviceRevocationInitiator,
  bootstrapSelfFromDevices,
  clearApnsToken,
  clearFcmToken,
  createDevice,
  createOrAdoptDevice,
  replaceDeviceForRepair,
  setApnsToken,
  setFcmToken,
  setNotificationDeliveryHealth,
  setDeviceUpdateRequest,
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
  type CreateOrAdoptDeviceResult,
  type RelayPushConsentOutcome,
  type RenameDeviceResult,
} from "./data/repositories/DeviceRepository.js";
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
} from "./data/repositories/DeviceDoctorRunRepository.js";
import {
  applyNearDupBatch,
  applyNearDupDfFromStaging,
  algoSweepStep,
  generationSweepStep,
  bumpNearDupAlgo,
  stripRemaining,
} from "./near-dupes/NearDupWriterOps.js";
import { enqueueNearDupInbox, type NearDupInboxReason } from "./near-dupes/inbox.js";
import {
  upsertConversationCitations,
  type ConversationCitationInput,
  type UpsertConversationCitationsResult,
} from "./sources/omnesis-chat/citation-writer.js";
import {
  insertNoteEntry,
  updateNoteEntryText,
  updateBrowserNoteEntry,
  type BrowserNoteEditInput,
  type BrowserNoteEditResult,
  deleteNoteEntry,
  applyNoteEntryTranscript,
  type NoteEntry,
  type BrowserNoteAuthority,
} from "./sources/omnesis-notes/storage.js";
import {
  insertPendingVoiceNote,
  reschedulePendingVoiceNote,
  deletePendingVoiceNote,
  type NewPendingVoiceNote,
} from "./voice-notes/storage.js";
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
  type FinishRecordingOutcome,
  type InsertRecordingChunkOutcome,
  type RecordingChunkSettlement,
  type NewRecordingSession,
  type NewRecordingChunk,
  type RecordingMark,
} from "./recordings/storage.js";
import type { VoiceWindow } from "./recordings/voices/voices.js";
import { insertAgentMessage, type AgentMessageRow } from "./sources/agent-conversations/storage.js";
import { resolveDerivationStages, type DerivationStageId } from "./domain/DocumentDerivation.js";
import {
  pruneActivityRetentionBatch,
  reclaimActivityRetentionPages,
  type ActivityRetentionBatchResult,
  type ActivityRetentionPhase,
} from "./activity-retention/store.js";
import {
  enqueueCognitionRun,
  claimDueCognitionRuns,
  finalizeCognitionRun,
  recordSettledCognitionRun,
  cancelPendingCognitionRunsByDedupeKeys,
  retractUnclaimedCognitionRunsByDedupeKeys,
  pullForwardReadyCognitionRun,
  cancelScheduledRunsForLoop,
  addToCognitionEngineCounter,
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
  type ConsumptionDependencyContext,
  type ConsumptionMutationResult,
  type CognitionRunUsage,
  type EnqueueCognitionRunInput,
  type EnqueueCognitionRunResult,
  type FinalizeCognitionRunInput,
  type RecordSettledCognitionRunInput,
  type CognitionDecisionRecord,
  insertCognitionDecision,
  type ClaimedCognitionRun,
  type CreateOpenLoopInput,
  type UpdateOpenLoopInput,
  type DeleteOpenLoopResult,
  type CreateObservationInput,
  type ObservationTransition,
  type PruneObservationsResult,
  type MarkMorningBriefSentResult,
  type AppendCognitionNotesResult,
  type EditCognitionNotesResult,
  type OpenLoopRow,
  type ObservationRow,
  type CreateDocAnnotationInput,
  type UpdateDocAnnotationPatch,
  type DocAnnotationRow,
  type AnnotationInvalidationResult,
  type CreatePersonAnnotationInput,
  type UpdatePersonAnnotationPatch,
  type PersonAnnotationRow,
} from "./brain/index.js";
import { markNearDupDfDirty } from "./data/DirtyMarks.js";
import { isReminderDue, type ReauthBackoffConfig } from "./push/reauth-reminder-policy.js";
import {
  releaseMobilePermissionReminder,
  reserveMobilePermissionReminder,
  type MobilePermissionBackoffConfig,
  type MobilePermissionReminderReservation,
} from "./data/repositories/MobilePermissionHealthRepository.js";
import type { DeviceForgetOptions } from "./data/repositories/DeviceRetirementRepository.js";
import type { MobilePermissionHealthReport } from "@omnesis/types/mobile-permission-health";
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
  type DeleteDeviceResult,
  type OwnedPermissionHealthResult,
  type RemovedSource,
} from "./push/mobile-permission-operations.js";
import type { ResolvedNearDupConfig } from "./near-dupes/config.js";
import type { NearDupApplyBatch, NearDupApplyResult } from "./near-dupes/types.js";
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
} from "./data/repositories/TokenRepository.js";
import {
  createSourceWithId,
  addSourceMember,
  updateSourceForMember,
  updateExistingSourceMemberConfigOverride,
  markSourceRemoved,
  markSourceCleanupDone,
  clearSourceRemoved,
  clearRemovedSourcesHostedBy,
} from "./data/repositories/SourceRepository.js";
import type {
  RemoveSourceMemberResult,
  SourceRecord,
} from "./data/repositories/SourceRepository.js";
import {
  completeSourceModeTransitionPublication,
  finalizeSourceModeTransition,
  adoptSourceModeTransitionBatch,
  prepareSourceModeTransition,
  recordSourceModeTransitionFailure,
  recordSourceModeTransitionPublicationFailure,
  type SourceModeTransitionAdoptionBatch,
  type SourceModeTransition,
} from "./data/repositories/SourceModeTransitionRepository.js";
import type { SourceStreamCleanupJob } from "./data/repositories/SourceStreamCleanupRepository.js";
import {
  completeSourceStreamCleanup,
  recordSourceStreamCleanupFailure,
} from "./data/repositories/SourceStreamCleanupRepository.js";
import {
  upsertSourceDocumentProfiles,
  type SourceDocumentProfileEntry,
} from "./data/repositories/SourceDocumentProfileRepository.js";
import {
  deleteFilterLists,
  stageFilterListPart,
  sweepFilterListRows,
  type FilterListKey,
  type StageFilterListPartArgs,
} from "./data/repositories/SourceFilterListRepository.js";
import { applyFilterNameWork, type FilterNameWork } from "./access/filter-names.js";
import {
  advanceFilterValuePasses,
  applyFilterValueWork,
  mergeFilterPostings,
  type FilterValueWork,
} from "./access/filter-values.js";
import { buildSafeUrlCanonicalizerRegistry } from "./known-url-pattern-safety.js";
import { getUrlCanonicalizers, getUrlCanonicalizerSpecs } from "./url-canonicalizers.js";
import type { UrlCanonicalizerSpec } from "@omnesis/core";
import type { ValidatedToken, SessionInfo } from "./data/repositories/TokenRepository.js";
import {
  cleanupExpiredNotifications,
  claimNotification,
  confirmNotification,
  enqueueNotification,
  leaseNotificationWakes,
  settleNotificationWake,
  supersedeNotificationsByCollapseIdPrefix,
  type ClaimedNotificationDelivery,
  type ClaimNotificationInput,
  type ConfirmNotificationInput,
  type EnqueueNotificationInput,
  type EnqueueNotificationResult,
  type LeaseNotificationWakesInput,
  type LeasedNotificationWake,
  type SettleNotificationWakeInput,
} from "./push/queue.js";
import {
  commitMobilePermissionReminderNotification,
  commitReauthReminderNotification,
  type CommittedReminderNotificationResult,
} from "./push/reminder-notification-operations.js";

import { advanceTranscriptionVocabularyRebuild } from "./transcribe/vocabulary/rebuild.js";
import { applyTranscriptionVocabularyBatch } from "./transcribe/vocabulary/storage.js";
import type {
  VocabularySettings,
  ExtractedVocabularyDocument,
} from "./transcribe/vocabulary/types.js";

export interface WriteGate extends KnowledgeWriteGate {
  initializeLabFlags(flags: Partial<LabFlags>): Promise<void>;
  setLabFlag(id: LabFeatureId, enabled: boolean): Promise<void>;
  advanceTranscriptionVocabularyRebuild(
    settings: VocabularySettings,
  ): Promise<{ ready: boolean; worked: boolean }>;
  applyTranscriptionVocabularyBatch(
    docs: ExtractedVocabularyDocument[],
  ): Promise<{ applied: number; skipped: number }>;
  // ── db.ts ─────────────────────────────────────────────────────────
  upsertDocuments(
    docs: DocumentInput[],
    canonicalizers?: readonly UrlCanonicalizerSpec[],
    writeEpochs?: Readonly<Record<string, number>>,
    /** The cursor row each `writeEpochs` entry was claimed on (`""` = shared). */
    cursorRows?: Readonly<Record<string, string>>,
    /** The stream each source's documents belong to (`""` = the source's one stream). */
    streams?: Readonly<Record<string, string>>,
    /** Conflict policies for independently replicated shared sources. */
    replicaVersionPolicies?: Readonly<Record<string, "source-updated-at">>,
  ): Promise<{
    rejectedSourceIds: string[];
    ignoredReplicaDocuments: Array<{ sourceId: string; externalId: string }>;
    /** Rows refused because the user deleted them for good. */
    suppressedDocuments: Array<{ sourceId: string; externalId: string }>;
    /**
     * Cleanup owed outside the main database for parts of split documents the
     * write removed because their whole now needs fewer. Each entry is queued
     * durably; finishing it here only does sooner what the absence sweep would.
     */
    stalePartCascades?: AbsenceCascade[];
    /** Ids of the documents whose stored item declaration the write changed. */
    itemDeclarationChanges?: string[];
  }>;
  /**
   * Returns the document_ids that were deleted so the caller can cascade
   * the cleanup to the index database (chunks / indexed_documents).
   * `omnesis.db` and `index.db` are separate SQLite files so the cascade
   * can't be a pure trigger. `expectedWipeEpoch` fences off-writer snapshot
   * victims against a source wipe before the delete reaches the writer.
   */
  deleteDocuments(
    providerId: string,
    sourceId: string,
    externalIds: string[],
    expectedWipeEpoch?: number,
    cursorRow?: string,
    streamId?: string,
  ): Promise<string[]>;
  /**
   * User-initiated single-document privacy delete. Cascades to the
   * document's extracted-attachment children and, with `tombstone` (the
   * default), writes a durable tombstone per deleted key so a later re-sync /
   * re-capture can't resurrect it. Returns the deleted document_ids for the
   * index-side cascade.
   */
  deleteDocumentForUser(
    providerId: string,
    sourceId: string,
    externalId: string,
    streamId?: string,
    tombstone?: boolean,
  ): Promise<string[]>;
  /** Exact revision-checked, bounded storage removal with durable cleanup. */
  reconcileStorageRetentionBindings(
    input: ReconcileStorageRetentionBindingsInput,
  ): Promise<StorageRetentionBindingResult>;
  bindStorageRetentionPolicy(
    input: BindStorageRetentionPolicyInput,
  ): Promise<StorageRetentionBindingResult>;
  startHistoryCleanupJob(input: StartHistoryCleanupJob): Promise<StoredHistoryCleanupJob>;
  updateHistoryCleanupJob(input: UpdateHistoryCleanupJob): Promise<StoredHistoryCleanupJob | null>;
  cancelHistoryCleanupJob(input: {
    id: string;
    now: number;
  }): Promise<StoredHistoryCleanupJob | null>;
  startStorageTrimJob(input: StartStorageTrimJob): Promise<StoredStorageTrimJob | null>;
  applyStorageTrimPage(input: ApplyStorageTrimPage): Promise<AppliedStorageTrimPage>;
  failStorageTrimJob(input: FailStorageTrimJob): Promise<StoredStorageTrimJob | null>;
  /** Bounded, exact document delete used by activity retention. */
  deleteDocumentForRetention(
    providerId: string,
    sourceId: string,
    externalId: string,
  ): Promise<string | null>;
  /** Remove the temporary tombstone once the index-side delete is durable. */
  completeDocumentRetention(
    providerId: string,
    sourceId: string,
    externalId: string,
  ): Promise<void>;
  /**
   * Writer half of the snapshot reconcile: record and revoke pending absences
   * from a plan the IO worker computed. Records only — an absence deletes
   * nothing until the sweep finds its deadline spent. `expectedWipeEpoch`
   * fences the plan against a wipe that landed after the diff was taken.
   */
  membershipInventoryContext(args: InventoryScope): Promise<MembershipInventoryContext>;
  pruneMembershipInventories(): Promise<number>;
  applySnapshotAbsencePlan(
    plan: SnapshotAbsencePlan,
    expectedWipeEpoch?: number,
    cursorRow?: string,
  ): Promise<SnapshotAbsenceApplied>;
  /**
   * Count a replicated member's standalone snapshot against the items it keeps
   * alive and apply the verdicts that matured. See `applyReplicaOmissions`.
   */
  applyReplicaOmissions(args: ReplicaOmissionArgs): Promise<ReplicaVerdictOutcome>;
  /**
   * The replica deletion ledger for structured rows, called from inside a
   * DuckDB transaction so the verdict is durable before the rows it concerns
   * change. See `AnalyticsReplicaClaimRepository`.
   */
  judgeAnalyticsTombstones(args: AnalyticsTombstoneArgs): Promise<AnalyticsTombstoneVerdict>;
  recordAnalyticsPresence(args: AnalyticsPresenceArgs): Promise<void>;
  recordAnalyticsRestorerOmissions(args: AnalyticsRestorerSnapshotArgs): Promise<string[]>;
  recordAnalyticsSweepVerdict(verdict: AnalyticsSweepVerdict, now: number): Promise<void>;
  /** Reclaim a bounded tail invalidated by absence-scope generation advances. */
  reclaimStaleAbsences(candidates: readonly StaleAbsenceCandidate[]): Promise<number>;
  /**
   * Spend the deadline on a batch of absences: re-decide due-ness inside the
   * writer transaction, record the ids, and delete. See `sweepDueAbsences`.
   */
  sweepDueAbsences(
    documentIds: string[],
    opts: {
      minObservations: number;
      dueBefore: number;
      now: number;
      importWindows?: readonly AbsenceImportWindow[];
    },
  ): Promise<AbsenceSweepBatch>;
  acknowledgeAbsenceCascade(id: number, part: "index" | "cognition"): Promise<void>;
  /**
   * Delete every document of a source. The source's item rows go first, in
   * bounded writer operations, so the delete that follows does not carry them.
   */
  deleteAllBySource(sourceId: string): Promise<number>;
  /**
   * Delete one device stream of a partitioned source — its documents,
   * tombstones and cursor claim — leaving the source and its other streams
   * in place. Returns the deleted document ids for the index and cognition
   * cascades.
   */
  deleteAllByStream(sourceId: string, streamId: string): Promise<DeleteAllByStreamResult>;
  deleteAllByProvider(providerId: string): Promise<number>;
  markSourceStatsDirty(sourceId?: string): Promise<void>;
  refreshSourceStatsRow(sourceId: string): Promise<void>;
  /**
   * Upsert a pre-computed `source_stats` row. Paired with the
   * read-handle `computeSourceStatsRow` so the heavy aggregation can
   * run off the writer; this method only performs the cheap one-row
   * UPSERT.
   */
  upsertSourceStatsRow(sourceId: string, agg: SourceStatsAggregation): Promise<void>;
  /** Advance a cursor row's epoch (`""` = shared) and return this sync attempt's write lease. */
  beginSyncAttempt(sourceId: string, cursorRow?: string): Promise<number>;
  promoteSourceWireContract(sourceId: string, version: number): Promise<void>;
  replaceSourceSyncIssues(
    sourceId: string,
    deviceId: string,
    issues: readonly SyncIssue[],
    assessments?: readonly SyncIssueAssessment[],
  ): Promise<void>;
  preparePendingSourcePage(args: PreparePendingSourcePage): Promise<PendingSourcePage | null>;
  acknowledgePendingSourcePage(args: Omit<PreparePendingSourcePage, "payload">): Promise<boolean>;
  abandonPendingSourcePage(args: Omit<PreparePendingSourcePage, "payload">): Promise<boolean>;
  /** Revoke `expectedEpoch` only when no newer attempt has claimed that row. */
  revokeSyncAttempt(sourceId: string, expectedEpoch: number, cursorRow?: string): Promise<boolean>;
  /** Reset one member's checkpoint; false also discards the identity seed for a from-scratch wipe. */
  resetMemberCursor(
    sourceId: string,
    deviceId: string,
    retainCursor?: boolean,
    askedContent?: ResyncContent,
  ): Promise<void>;
  /**
   * Send every cursor row of a source back to a bootstrap, deleting nothing.
   * `memberRows` says its members each sync on a row of their own.
   */
  resetSourceCursors(
    sourceId: string,
    memberRows: boolean,
    asked?: { content: ResyncContent; streamIds: readonly string[] },
  ): Promise<void>;
  /** Content passes: see `SourceContentPassRepository`. */
  requestContentPass(
    sourceId: string,
    streamIds: readonly string[],
    content: ResyncContent,
  ): Promise<void>;
  offerContentPass(
    streams: readonly { sourceId: string; streamId: string }[],
    content: ResyncContent,
  ): Promise<void>;
  commitContentPass(commit: ContentPassCommit): Promise<boolean>;
  cancelContentPass(sourceId: string, content: ResyncContent): Promise<ContentPassCancel>;

  setSyncState(
    sourceId: string,
    cursor: SyncCursor,
    meta?: SourceSyncMeta,
    writeEpoch?: number,
    /** The row to write: `""` (shared) or a member device's own row. */
    deviceId?: string,
  ): Promise<boolean>;
  /**
   * Boot-time helper for gateway-hosted sources that have no sync cursor.
   * UPSERTs only the display metadata columns
   * (icon, label, colors) into `sync_state`, leaving cursor /
   * last_synced_at / error fields untouched. See
   * `data/repositories/SyncStateRepository.ts:setSourceMeta`.
   */
  setSourceMeta(sourceId: string, meta: SourceSyncMeta): Promise<void>;
  /** Store a report that travels without a page. See `SourceFrontierRepository`. */
  commitSourceFrontier(page: SourceFrontierPage): Promise<void>;
  markSourceFrontier(
    sourceId: string,
    deviceId: string,
    mark: SourceFrontierMark,
    at: number | null,
  ): Promise<void>;
  /**
   * Atomic per-page sync write — upserts + deletions + snapshot
   * reconcile + cursor advance in one SQLite transaction. Closes the
   * at-least-once gap where the cursor could lag the
   * documents on a partial failure. The collector's
   * `source-sync-runner.ts` calls this in place of the prior
   * upsertDocuments → deleteDocuments → snapshot absence marks →
   * setSyncState sequence.
   */
  upsertWithCursor(
    args: UpsertWithCursorArgs,
    canonicalizers?: readonly UrlCanonicalizerSpec[],
  ): Promise<UpsertWithCursorResult>;
  applySourceUrlRecanonicalizationPage(
    cursor: import("./domain/SourceUrlRecanonicalization.js").SourceUrlRecanonicalizationCursor,
    mutations: readonly import("./domain/SourceUrlRecanonicalization.js").SourceUrlRecanonicalizationMutation[],
  ): Promise<
    import("./domain/SourceUrlRecanonicalization.js").SourceUrlRecanonicalizationApplyResult
  >;
  finishSourceUrlRecanonicalization(
    cursor: import("./domain/SourceUrlRecanonicalization.js").SourceUrlRecanonicalizationCursor,
  ): Promise<boolean>;
  /**
   * Persist a sync error message on one row (`""` = shared), with the
   * structured remedy the collector reported beside it; survives gateway restart.
   */
  setSyncError(
    sourceId: string,
    errorMessage: string,
    deviceId?: string,
    remediation?: SyncRemediation,
    reporterDeviceId?: string,
  ): Promise<void>;
  /** Clear the persisted sync error on one row, or on every row of the source when no device is given. */
  clearSyncError(sourceId: string, deviceId?: string): Promise<void>;
  /** Drop one device's reminder episode for a principal and supersede its pending reminders. */
  recoverReauthReminder(
    principal: string,
    deviceId: string,
    collapsePrefix: string,
    now: number,
  ): Promise<number>;
  reserveReauthReminder(
    principal: string,
    deviceId: string,
    now: number,
    cfg: ReauthBackoffConfig,
    sourceId?: string,
  ): Promise<string | null>;
  releaseReauthReminder(token: string): Promise<boolean>;
  commitReauthReminderNotification(
    token: string,
    now: number,
    input: EnqueueNotificationInput,
  ): Promise<CommittedReminderNotificationResult | null>;
  replaceMobilePermissionHealth(input: {
    sourceId: SourceId;
    deviceId: DeviceId;
    report: MobilePermissionHealthReport;
    receivedAt: number;
  }): Promise<OwnedPermissionHealthResult>;
  reserveMobilePermissionReminder(
    sourceId: SourceId,
    now: number,
    cfg: MobilePermissionBackoffConfig,
  ): Promise<MobilePermissionReminderReservation | null>;
  releaseMobilePermissionReminder(token: string, episodeId: string): Promise<boolean>;
  commitMobilePermissionReminderNotification(
    token: string,
    episodeId: string,
    now: number,
    input: EnqueueNotificationInput,
  ): Promise<CommittedReminderNotificationResult | null>;

  // ── people.ts ─────────────────────────────────────────────────────
  findOrCreatePerson(
    mention: PersonMention,
    sourceId: string,
    docDate: string,
  ): Promise<string | null>;
  resolveDocumentPeople(
    docId: string,
    people: PersonMention[],
    sourceId: string,
    docDate: string,
  ): Promise<{ resolved: number; created: number; skipped: number }>;
  backfillManyPeople(
    batchSize?: number,
  ): Promise<{ processed: number; resolved: number; skipped: number }>;
  seedFromContacts(): Promise<{ seeded: number; selfDetected: boolean }>;
  /**
   * Apply a pre-computed seed plan from `computeSeedFromContacts`. Pairs
   * with the read-handle compute op so the boot-time contact scan +
   * JSON.parse don't run on the writer.
   */
  upsertSeedFromContacts(
    plan: SeedFromContactsPlan,
  ): Promise<{ seeded: number; selfDetected: boolean }>;
  /**
   * Pair every registered source against the collector-declared self-identity
   * hooks and attach the resulting LID aliases to self. The hooks travel with
   * the call: the registry lives on the HTTP thread and the worker never sees
   * a push. Resolves to the number of aliases added.
   */
  detectSelfFromSourceIds(hooks: readonly SelfIdentitySource[]): Promise<number>;
  /**
   * Boot-time bootstrap/enrich of the canonical self person from `config.self`
   * (the operator's own name / emails / phones). Returns the self person id, or
   * null when config carries no usable identifier and no self exists yet.
   */
  bootstrapSelfFromConfig(
    configSelf:
      { name?: string; emails?: readonly string[]; phones?: readonly string[] } | undefined,
  ): Promise<string | null>;
  /**
   * Make the owner's choice the canonical self at once: an existing person, or
   * the person known by an address or number (a new self when nobody is).
   * Resolves to the self's own identity, for `config.self`.
   */
  electSelf(choice: SelfChoice): Promise<ElectedSelf>;
  mergePeople(winnerId: string, loserId: string): Promise<void>;
  runMergePass(): Promise<{ merged: number }>;
  /**
   * Collapse transitive merge chains. Called by the backfill
   * worker as the final step of its split people-counts refresh after a batch
   * of `mergePeople` calls. Idempotent.
   */
  collapseTransitiveChains(): Promise<{ collapsed: number }>;
  /**
   * Persist a pre-computed transitive-collapse plan. Paired with the
   * read-handle `computeTransitiveCollapse` so the chain walk runs on
   * the io worker. Each row's optimistic-concurrency token
   * (`expectedMergedInto`) protects against a concurrent merge: if
   * `merged_into` shifted under us, the row is skipped and the next
   * pass re-resolves it.
   */
  upsertTransitiveCollapse(rows: TransitiveCollapseRow[]): Promise<{ collapsed: number }>;
  /** Full people rebuild; the self-identity hooks ride along for the reset phase self pass. */
  rebuildPeopleFromDocuments(hooks: readonly SelfIdentitySource[]): Promise<void>;
  refreshPeopleCounts(): Promise<void>;
  /**
   * Persist a pre-computed list of `(personId, docCount, aliasCount)`
   * triples. Paired with the read-handle `computePeopleCounts` so the
   * heavy JOINs over `document_people` + `person_aliases` don't run
   * on the writer worker. Skips rows whose counts haven't changed,
   * so a steady-state refresh over an unchanged graph is nearly free.
   */
  upsertPeopleCounts(rows: PeopleCountRow[]): Promise<{ updated: number }>;
  /**
   * Stamp the people-counts watermark after a completed sweep. Monotonic:
   * a graph change during the sweep leaves dirty ahead of it, so the next
   * tick runs again rather than trusting a pass that raced it.
   */
  advancePeopleCountsWatermark(capturedVersion: number): Promise<void>;
  zeroPeopleCountsForLosers(): Promise<{ updated: number }>;
  /** Recompute the dominant (primary) name per person from occurrence_count and
   *  sync canonical_name to it. */
  recomputeNamePrimaries(): Promise<{ updated: number }>;
  /**
   * Persist a snapshot of per-person interaction scores. Pairs with
   * `IoGate.interactionScores`. Updates the in-snapshot rows
   * (skipping any whose score is unchanged), then zeroes any
   * unmerged non-self people who weren't in the snapshot. After
   * both passes, advances `interaction_scores_meta.last_computed_version`
   * to the snapshot's captured `dirtyVersion` so the periodic refresh
   * task can compare against subsequent dirty bumps.
   */
  upsertInteractionScores(
    snapshot: InteractionScoresSnapshot,
  ): Promise<{ updated: number; zeroed: number }>;
  /**
   * Bump `interaction_scores_meta.dirty_version`. Direct callers that
   * mutate document_people / people / person_aliases via paths that
   * don't already bump (admin one-shots, tests). Production code
   * relies on the inline bumps in db.ts + people.ts mutations.
   */
  markPeopleGraphDirty(): Promise<void>;
  /**
   * Insert (or reactivate) a merge rule. Idempotent on canonical
   * (sideA, sideB, kind). Triggers a merge_rules dirty bump → next
   * eval tick re-derives equivalences.
   */
  createMergeRule(input: CreateMergeRuleInput): Promise<CreateMergeRuleResult>;
  /** Soft-delete a merge rule. Returns true iff the rule was active. */
  deleteMergeRule(ruleId: string): Promise<boolean>;
  /** Delete every rule of one cluster-merge batch (shared group_id). Returns
   *  how many rules were removed. The eval re-derives equivalences next tick. */
  deleteMergeRuleGroup(groupId: string): Promise<number>;
  /**
   * Insert any auto-detected rules not already present (active or
   * deactivated). Pairs with `IoGate.autoDetectedRules`.
   */
  upsertAutoDetectedRules(
    candidates: AutoDetectedRule[],
  ): Promise<{ inserted: number; skipped: number }>;
  /**
   * Apply a pre-computed equivalences snapshot. Pairs with
   * `IoGate.mergeEquivalences`. Chunked + yieldable; advances
   * `merge_rules_meta.last_evaluated_version` only on a complete pass.
   */
  upsertMergeEquivalences(
    snapshot: MergeEquivalenceSnapshot,
  ): Promise<UpsertMergeEquivalencesResult>;
  /** Clear merged_into on a person. Inverse of `mergePeople`. */
  unmergePerson(personId: string): Promise<void>;
  /**
   * Sweep every cluster of people sharing a strong-identifier alias
   * (email/phone/lid) and physical-merge them into one canonical.
   * Unlike `migrateTautologyRules`, this works directly off the alias
   * graph without going through `merge_rules` — a safety net that
   * catches duplicates produced by ingestion bugs after the migration.
   */
  physicalDedupSharedAliases(): Promise<{ clustersProcessed: number; peopleMerged: number }>;
  /**
   * One-shot data fix. Delete every `email` person-alias whose
   * value is a shared no-reply firehose (`comments-noreply@…`,
   * `notifications-noreply@…`, …) and mark every document linked to
   * the affected people (or their canonicals) for re-resolution.
   * Idempotent — subsequent boots are no-ops once the table is clean.
   */
  pruneNoreplyAliases(): Promise<{ aliasesRemoved: number; documentsToRebackfill: number }>;
  /**
   * One-shot data fix. Promote a trusted `name` alias onto any
   * canonical person whose `canonical_name` is still a phone/email-shaped
   * placeholder, healing the People graph regardless of sync order.
   * Idempotent — subsequent boots are no-ops once headlines are real names.
   */
  upgradePlaceholderCanonicalNames(): Promise<{ upgraded: number }>;
  /**
   * Detect "shared address" people (one email, many distinct name aliases —
   * a mailbox the static heuristic can't name, e.g. a ticket queue),
   * blocklist their email in `non_identifying_emails`, and delete the
   * bucket. Boot sweep; idempotent once the buckets are gone. Thresholds
   * fall back to the module defaults when omitted.
   */
  demoteSharedAddresses(
    nameThreshold?: number,
    maxEmails?: number,
  ): Promise<DemoteSharedAddressesResult>;
  /**
   * Persist a batch of fuzzy-detected merge candidates. Pairs with
   * `IoGate.mergeCandidatesFuzzy`. Inserts brand-new pairs as
   * pending; refreshes the score on existing pending rows; skips
   * any pair already accepted/denied (decisions are durable).
   */
  upsertMergeCandidates(
    proposals: readonly MergeCandidateProposal[],
  ): Promise<UpsertMergeCandidatesResult>;
  /**
   * Accept a candidate: creates a `kind='user'` merge_rule and flips
   * the candidate row to `accepted` with a back-reference. The next
   * eval tick picks up the rule and re-derives equivalences.
   */
  acceptMergeCandidate(input: AcceptMergeCandidateInput): Promise<AcceptMergeCandidateResult>;
  /**
   * Deny a candidate. The row stays as a permanent veto so the
   * detector never re-proposes the same pair.
   */
  denyMergeCandidate(candidateId: string): Promise<MergeCandidateRow>;
  /**
   * Accept the `pending` candidates an io reader found collapsed — both sides
   * now resolve to the same single person, so they are stale and the operator
   * shouldn't see them as decisions to make. Re-checks each on the writer and
   * marks it `accepted` with `rule_id=NULL`. See `sweepCollapsedCandidates`.
   */
  acceptCollapsedMergeCandidates(ids: string[]): Promise<{ swept: number }>;

  /**
   * Delete `pending` candidates the role-mailbox suppression rule now
   * rejects (cross-org matches on generic functional words). Idempotent;
   * converges rows proposed before this feature or before classification.
   */
  pruneSuppressedMergeCandidates(): Promise<{ pruned: number }>;

  /** Auto-approve structurally high-confidence pending candidates as reversible
   * `kind:"system"` merge rules (never touching `is_self`), so the operator only
   * reviews the uncertain ones. Idempotent. */
  autoApproveHighConfidenceCandidates(): Promise<{ approved: number }>;

  /** Apply a background-agent adjudication verdict to a pending candidate —
   * merge (guard-re-checked system rule), distinct (deny), or unsure (stamp). */
  applyMergeAdjudication(input: ApplyMergeAdjudicationInput): Promise<ApplyMergeAdjudicationResult>;

  /** Delete pending candidates no longer in the latest (complete) detection
   *  output. Heals staleness when the algorithm changes what it surfaces. */
  reconcilePendingMergeCandidates(
    proposals: readonly MergeCandidateProposal[],
  ): Promise<{ deleted: number }>;

  /** Persist token identity labels produced by the classifier task. */
  upsertTokenLabels(rows: readonly TokenLabelRow[]): Promise<{ upserted: number }>;

  /** Unify a cluster of people via N-1 user merge rules (grouped card). */
  mergeCluster(
    personIds: readonly string[],
    opts?: { reason?: string | null; createdBy?: string | null },
  ): Promise<MergeClusterResult>;

  // ── links.ts ──────────────────────────────────────────────────────
  reconcileUnresolvedLinks(limit?: number): Promise<number>;
  beginLinkDeclarationUpdate(): Promise<number>;
  finishLinkDeclarationUpdate(): Promise<number>;
  /**
   * Persist a pre-computed reconcile batch (resolutions + cursor
   * advancement signal). Paired with the read-handle
   * `computeLinkResolutions` so the heavy SELECT-side resolution doesn't
   * run on the writer worker. Skips rows whose `targetDocId` is null,
   * so a no-progress reconcile pass is effectively free, and advances
   * the persisted cursor in `link_reconcile_state` so the next tick
   * picks up from where this one stopped.
   */
  upsertLinkResolutions(
    batch: LinkReconcileBatch,
  ): Promise<{ updated: number; deleted: number; retargeted: number }>;
  /**
   * Persist a batch of per-document extracted dates (the date-enrichment
   * signal) and stamp each document's `dates_extracted_at`. Paired with
   * `IoGate.fetchDateExtractionBatch` + `CpuGate.extractDatesFromDocs` so the
   * fetch + regex compute run off the writer; this call is the cheap write
   * half. Documents deleted between fetch and apply are skipped.
   */
  applyExtractedDates(
    entries: DateExtractionResult[],
  ): Promise<{ applied: number; datesWritten: number }>;
  /**
   * Record the worth answers the mention gate asked for and the decisions it
   * made, settle its judgements and push back the ones that must wait; only
   * rows still pending at the fetched generation change.
   */
  applyMentionJudgements(
    records: MentionJudgementRecord[],
    deferrals: MentionJudgementDeferral[],
    answers: WorthAnswer[],
    decisions?: CognitionDecisionRecord[],
  ): Promise<number>;
  /** Return up to `limit` judgements made under another rubric version to the gate's queue. */
  requeueStaleMentionJudgements(rubricVersion: string, limit: number): Promise<number>;
  /** Move up to `limit` scored judgements to the side of `threshold` their score is on. */
  resettleMentionJudgements(threshold: number, modelId: string, limit: number): Promise<number>;
  /**
   * Drain the `pending_edges` backlog: promote forward-reference
   * source-declared edges whose target has since been ingested, and TTL-drop
   * ones whose target never arrived. Bounded by `limit`.
   */
  drainPendingEdges(
    limit?: number,
  ): Promise<{ promoted: number; dropped: number; retried: number }>;
  /**
   * Apply an extraction batch whose links the cpu phase found and the io
   * phase (`IoGate.resolveExtractedLinks`) gave targets to. Each entry
   * carries a
   * `contentHash` snapshot used for optimistic concurrency: rows whose
   * doc was re-upserted between compute and writer are skipped, and
   * the next periodic tick re-extracts against the fresh content.
   */
  upsertExtractedLinksBatch(
    rows: ExtractedLinkBatchEntry[],
  ): Promise<{ applied: number; skipped: number; extracted: number }>;
  /**
   * Bump the singleton `link_stats.dirty_version` so any in-flight
   * compute snapshot is invalidated. Tests / admin use this directly;
   * production code's mark-dirty calls run inline inside the SQL fn
   * that mutated `document_links`.
   */
  markLinkStatsDirty(): Promise<void>;
  /**
   * Persist a pre-computed `link_stats` aggregation. Paired with
   * `IoGate.linkStats` so the heavy COUNT(*) scans run on the
   * io worker. Skips the upsert (returns updated=0) if
   * `dirty_version` shifted between compute and writer apply — the
   * next periodic refresh tick will recompute.
   */
  upsertLinkStats(agg: LinkStatsAggregation): Promise<{ updated: number }>;
  reconcileLinkStatsCounters(): Promise<{ corrected: number }>;

  // ── sqlite-catalog.ts ─────────────────────────────────────────────
  /**
   * Persist catalog statistics read by `IoGate.sqliteTableStats`; the
   * row-count and MIN/MAX scans stay on the read worker.
   */
  upsertSqliteTableStats(rows: readonly SqliteTableStatsRow[]): Promise<void>;
  /**
   * Analyze the tables `PRAGMA optimize` says need it, one bounded ANALYZE
   * per index; see `data/planner-statistics.ts`. `analyzed` counts indexes
   * and index-less tables, `tables` the tables they belong to.
   */
  refreshPlannerStatistics(): Promise<{ analyzed: number; tables: number }>;

  // ── access / MCP OAuth ────────────────────────────────────────────
  registerOAuthClient(input: OAuthClientRegistrationInput): Promise<OAuthClientRegistration>;
  upsertOAuthMetadataClient(input: OAuthClientMetadataDocument): Promise<OAuthClientRegistration>;
  createExecutionBinding(
    input: ExecutionBindingCreateInput,
  ): Promise<AccessMutationResult<ExecutionBindingCreateResult>>;
  createAuthorizationRequest(input: AuthorizationRequestCreateInput): Promise<
    AccessMutationResult<{
      id: string;
      browserHandle: string;
      userCode: string;
      expiresAt: number;
    }>
  >;
  enqueueAccessAuthorizationNotification(
    requestId: string,
    deviceIds: readonly DeviceId[],
  ): Promise<AccessAuthorizationNotificationEnqueueResult | null>;
  decideAuthorizationRequest(
    input: AuthorizationRequestDecisionInput,
  ): Promise<AccessMutationResult<AuthorizationRequestPublic>>;
  issueAuthorizationCode(
    browserHandle: string,
  ): Promise<
    AccessMutationResult<
      | { status: "denied"; redirectUri: string; state: string; resource: string }
      | { status: "approved"; redirectUri: string; state: string; code: string; resource: string }
    >
  >;
  issueAuthorizationCodeById(
    requestId: string,
  ): Promise<
    AccessMutationResult<
      | { status: "denied"; redirectUri: string; state: string; resource: string }
      | { status: "approved"; redirectUri: string; state: string; code: string; resource: string }
    >
  >;
  exchangeOAuthToken(input: OAuthTokenExchangeInput): Promise<AccessMutationResult<OAuthTokenSet>>;
  reissueExecutionDeviceTokens(input: {
    deviceId: string;
    oauthClientId: string;
  }): Promise<AccessMutationResult<OAuthTokenSet>>;
  updateAccessGrant(
    input: AccessGrantUpdateInput,
  ): Promise<AccessMutationResult<AccessGrantUpdateResult>>;
  createAccessLevel(
    input: AccessLevelCreateInput,
  ): Promise<AccessMutationResult<AccessLevelSummary>>;
  updateAccessLevel(
    input: AccessLevelUpdateInput,
  ): Promise<AccessMutationResult<AccessLevelSummary>>;
  deleteAccessLevel(input: AccessLevelDeleteInput): Promise<AccessMutationResult<null>>;
  setAccessConnectionLevel(
    input: AccessConnectionLevelInput,
  ): Promise<AccessMutationResult<AccessConnectionLevelResult>>;
  setAccessDeviceLevel(
    input: AccessDeviceLevelInput,
  ): Promise<AccessMutationResult<AccessDeviceLevelResult>>;
  renameAccessPrincipal(
    input: AccessPrincipalRenameInput,
  ): Promise<AccessMutationResult<AccessPrincipal>>;
  setHostIdentityBinding(
    input: HostIdentityBindingInput,
  ): Promise<AccessMutationResult<HostIdentityBinding>>;
  removeHostIdentityBinding(input: HostIdentityUnbindInput): Promise<AccessMutationResult<null>>;
  createHostAgentGrant(
    input: HostAgentGrantCreateInput,
  ): Promise<AccessMutationResult<HostAgentGrant>>;
  revokeHostAgentGrant(
    input: HostAgentGrantRevokeInput,
  ): Promise<AccessMutationResult<HostAgentRevocation>>;
  setHostAgentDefault(
    input: HostAgentDefaultInput,
  ): Promise<AccessMutationResult<HostAgentDefault | null>>;
  setHostAgentGrant(
    input: HostAgentGrantCreateInput,
  ): Promise<AccessMutationResult<HostAgentGrant>>;
  revokeAccessEntity(input: AccessRevocationInput): Promise<boolean>;
  recordMcpToolInvocationAudit(input: McpToolInvocationAuditInput): Promise<boolean>;
  touchPrincipalCredentialUsageBatch(
    rows: ReadonlyArray<{ credentialId: string; observedAt: number }>,
  ): Promise<void>;
  cleanupExpiredAccessStateBatch(
    phase: AccessCleanupPhase,
    now: number,
    limit: number,
    cursor?: OAuthClientCleanupCursor,
  ): Promise<AccessCleanupResult>;

  // ── devices.ts ────────────────────────────────────────────────────
  createDevice(opts: {
    name: string;
    kind: DeviceKind;
    capabilities?: DeviceCapability;
  }): Promise<DeviceRecord>;
  /**
   * Register a device and mint its first credential in one transaction,
   * adopting a revoked row of the same name and kind. See
   * createOrAdoptDevice.
   */
  createOrAdoptDevice(input: {
    name: string;
    kind: DeviceKind;
    capabilities: DeviceCapability;
    scopes: readonly Scope[];
    onlineDeviceIds?: readonly DeviceId[];
  }): Promise<CreateOrAdoptDeviceResult>;
  /**
   * Forget a device, with an explicit reviewed retention choice when it hosts
   * sources. Credential revocation and membership retirement commit together.
   * See forgetDeviceWithPermissionInvalidation.
   */
  deleteDevice(id: DeviceId, options?: DeviceForgetOptions): Promise<DeleteDeviceResult>;
  /**
   * Revoke a device — the default unpair. Device tokens, push registrations,
   * and principal credentials bound to the device are invalidated; the row,
   * its sources and their data stay. See revokeDeviceWithPermissionInvalidation.
   */
  revokeDevice(
    id: DeviceId,
    pairingFence?: PairingGenerationFence,
    expectedImpactFingerprint?: string,
    revokedBy?: DeviceRevocationInitiator,
  ): Promise<boolean>;
  /** Display rename; refused when the name is taken. See renameDevice. */
  renameDevice(id: DeviceId, name: string): Promise<RenameDeviceResult>;
  replaceDeviceForRepair(
    oldId: DeviceId,
    opts: { name: string; kind: DeviceKind; capabilities?: DeviceCapability },
  ): Promise<DeviceRecord>;
  /**
   * Persist a completed hello: the capabilities declared, the product
   * version hoisted out of them, and the wire protocol the handshake
   * settled on (the gateway's own observation, from the envelope).
   */
  updateDeviceCapabilities(
    id: DeviceId,
    capabilities: DeviceCapability,
    protocolVersion?: number,
  ): Promise<SourceId[]>;
  /**
   * Record the product version a browser reported over HTTP, when it differs
   * from the row's. See recordReportedDeviceVersion.
   */
  recordReportedDeviceVersion(id: DeviceId, version: string): Promise<boolean>;
  /**
   * Record (or close out) the version an operator asked this device to
   * update itself to. See setDeviceUpdateRequest.
   */
  setDeviceUpdateRequest(
    id: DeviceId,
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
  ): Promise<boolean>;
  /** Create a pending run unless this device already has one in flight. */
  beginDeviceDoctorRun(input: BeginDeviceDoctorRunInput): Promise<boolean>;
  /** Claim this exact pending run for command dispatch. */
  startDeviceDoctorRun(input: StartDeviceDoctorRunInput): Promise<boolean>;
  /** Put this exact claimed run back into the pending queue. */
  requeueDeviceDoctorRun(input: RequeueDeviceDoctorRunInput): Promise<boolean>;
  /** Settle this exact queued or claimed run as failed. */
  failDeviceDoctorRun(input: FailDeviceDoctorRunInput): Promise<boolean>;
  /** Persist a report only while this exact run still owns the device slot. */
  completeDeviceDoctorRun(input: CompleteDeviceDoctorRunInput): Promise<boolean>;
  /**
   * Replace the device's self annotation. Each field is
   * optional; pass `undefined` (or omit) to leave it untouched. The
   * caller validates upstream — phones must be E.164 and emails must
   * be `normalizeEmail`-d before this is called.
   */
  updateDeviceSelfInfo(
    id: DeviceId,
    patch: { selfEmails?: string[]; selfPhones?: string[] },
  ): Promise<void>;
  /** Store the phone's normalized OS notification-delivery state. */
  setDeviceNotificationDeliveryHealth(
    id: DeviceId,
    status: NotificationDeliveryHealth,
    updatedAt: number,
  ): Promise<void>;
  /**
   * Record (or refresh) the APNs device token for an iOS device.
   * Replaces any prior registration. Throws when `id` doesn't exist —
   * the HTTP route translates that to 404. Environment is "sandbox"
   * for Debug builds and "production" for TestFlight / App Store.
   */
  setDeviceApnsToken(id: DeviceId, registration: ApnsRegistration): Promise<void>;
  /**
   * Clear the APNs registration on a device. Called when APNs
   * responds with `Unregistered` / `BadDeviceToken` so the next
   * `notify-ios` fan-out skips the device cleanly.
   */
  clearDeviceApnsToken(id: DeviceId, expected?: ApnsRegistration): Promise<boolean>;
  /** Record or refresh an Android device's Firebase Messaging token. */
  setDeviceFcmToken(id: DeviceId, registration: FcmRegistration): Promise<void>;
  /** Clear an Android Firebase registration after FCM reports it invalid. */
  clearDeviceFcmToken(id: DeviceId, expected?: FcmRegistration): Promise<boolean>;
  setDeviceRelayPushConsent(
    id: DeviceId,
    consent: { appId: string; grantedAt: number },
  ): Promise<RelayPushConsentOutcome>;
  withdrawDeviceRelayPushConsent(id: DeviceId): Promise<boolean>;
  setDeviceRelayPushRegistration(
    id: DeviceId,
    registration: { relayUrl: string; credential: string; appId: string },
  ): Promise<boolean>;
  enqueueNotification(input: EnqueueNotificationInput): Promise<EnqueueNotificationResult | null>;
  leaseNotificationWakes(input: LeaseNotificationWakesInput): Promise<LeasedNotificationWake[]>;
  settleNotificationWake(input: SettleNotificationWakeInput): Promise<boolean>;
  claimNotification(input: ClaimNotificationInput): Promise<ClaimedNotificationDelivery | null>;
  confirmNotification(input: ConfirmNotificationInput): Promise<boolean>;
  cleanupExpiredNotifications(now: number): Promise<number>;
  /**
   * Boot-time helper: if no canonical self person exists,
   * materialize one from the earliest-paired device that carries self
   * annotation. Idempotent — returns null when self already exists or
   * no device has annotation.
   */
  bootstrapSelfFromDevices(): Promise<string | null>;
  touchDevice(id: DeviceId): Promise<void>;
  createPairing(opts: CreatePairingOptions): Promise<PendingPairing>;
  consumePairing(pairingCode: string, expectedKind?: DeviceKind): Promise<PendingPairing | null>;
  redeemDevicePairing(input: {
    pairingCode: string;
    expectedKind?: DeviceKind;
    capabilities: DeviceCapability;
    onlineDeviceIds?: readonly DeviceId[];
    idempotencyKey?: string;
  }): Promise<DevicePairingRedemption>;
  revokePairing(pairingCode: string): Promise<boolean>;
  rotateDeviceToken(input: Parameters<typeof rotateDeviceToken>[1]): Promise<DeviceTokenRotation>;
  /** Put a paired device's proven key on its own row. See bindDeviceKey. */
  bindDeviceKey(id: DeviceId, devicePublicKey: string): Promise<DeviceKeyBinding>;
  redeemAgentIntegrationPairing(
    input: Parameters<typeof redeemAgentIntegrationPairing>[1],
  ): Promise<AgentIntegrationPairingResult>;
  cleanupExpiredPairings(): Promise<number>;

  // ── tokens.ts ─────────────────────────────────────────────────────
  /**
   * Mint a token. `opts.ttlMs` sets an expiry (omit for a never-expiring
   * device token); short-lived callback tokens pass a TTL.
   */
  createToken(
    deviceId: DeviceId,
    scopes: readonly Scope[],
    name?: string | null,
    opts?: { ttlMs?: number },
  ): Promise<{ id: TokenId; token: string }>;
  validateToken(rawToken: string): Promise<ValidatedToken | null>;
  /**
   * Fire-and-forget activity beacon paired with `lookupToken()` on the
   * HTTP auth hot path. See tokens.ts comments.
   */
  touchTokenUsage(tokenId: TokenId, deviceId: DeviceId): Promise<void>;
  /**
   * Batched form of `touchTokenUsage`. Used by the `auth.flushTokenUsage`
   * periodic task to drain the in-memory `TokenUsageBuffer` in a single
   * writer round-trip instead of one fan-out call per token. Empty
   * arrays are a no-op.
   */
  touchTokenUsageBatch(
    rows: ReadonlyArray<{ tokenId: TokenId; deviceId: DeviceId }>,
  ): Promise<void>;
  /**
   * Add any `write:<source-type>` scope this device kind should hold but the
   * token is missing. Returns the resulting scope set, or `null` when the
   * token row is gone. See `reconcileDeviceTokenScopes`.
   */
  reconcileDeviceTokenScopes(tokenId: TokenId, kind: DeviceKind): Promise<Scope[] | null>;
  revokeToken(id: TokenId): Promise<boolean>;
  ensureBootstrapToken(configDir: string): Promise<string | null>;
  createSession(tokenId: TokenId, scopes: readonly Scope[], expiresInMs?: number): Promise<string>;
  refreshSessionActivity(
    sessionId: string,
    sessionTtlMs: number,
    throttleMs: number,
  ): Promise<boolean>;
  validateSession(sessionId: string): Promise<SessionInfo | null>;
  /**
   * Fire-and-forget DELETE for an expired session, paired with
   * `lookupSession()` on the portal auth hot path.
   */
  purgeExpiredSession(sessionId: string): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  cleanupExpiredSessions(): Promise<number>;
  /** Delete tokens past their `expires_at` (short-lived callback tokens). */
  cleanupExpiredTokens(): Promise<number>;
  /** Delete one bounded batch of disposable operational history. */
  pruneActivityRetentionBatch(
    phase: ActivityRetentionPhase,
    cutoff: number,
    limit: number,
  ): Promise<ActivityRetentionBatchResult>;
  /** Incrementally return a bounded number of reusable pages to the OS. */
  reclaimActivityRetentionPages(maxPages: number): Promise<number>;

  // ── sources.ts ────────────────────────────────────────────────────
  createSource(opts: {
    type: SourceType;
    accountId: AccountId;
    account?: AccountDescriptor | null;
    deviceId: DeviceId;
    config?: Record<string, unknown>;
    memberConfigOverride?: Record<string, unknown>;
    memberScopedParams?: readonly string[];
    enabled?: boolean;
    multiDeviceMode?: MultiDeviceMode;
    pairingFence?: PairingGenerationFence;
  }): Promise<SourceRecord | null>;
  createSourceWithId(
    id: SourceId,
    opts: {
      type: SourceType;
      accountId: AccountId;
      account?: AccountDescriptor | null;
      deviceId: DeviceId;
      config?: Record<string, unknown>;
      memberConfigOverride?: Record<string, unknown>;
      memberScopedParams?: readonly string[];
      enabled?: boolean;
      multiDeviceMode?: MultiDeviceMode;
      pairingFence?: PairingGenerationFence;
    },
  ): Promise<SourceRecord | null>;
  updateSource(
    id: SourceId,
    patch: { config?: Record<string, unknown>; enabled?: boolean; deviceId?: DeviceId },
  ): Promise<SourceRecord | null>;
  /**
   * `updateSource` that also returns the owner and displaced membership read
   * inside the write transaction. Used by the re-home path (PATCH deviceId),
   * whose caller must notify every device that actually lost the source — a
   * pre-write read can go stale under concurrent membership changes.
   * `expectDeviceId` makes the
   * write conditional on ownership: on a mismatch nothing is written and
   * the untouched record comes back with its actual owner.
   */
  moveSource(
    id: SourceId,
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
  ): Promise<{
    record: SourceRecord;
    previousDeviceId: DeviceId;
    displacedDeviceIds: DeviceId[];
    streamCleanups: SourceStreamCleanupJob[];
  } | null>;
  deleteSource(id: SourceId): Promise<boolean>;
  /** Join a member; implicit pushes must not rejoin a stream the user detached. */
  addSourceMember(
    id: SourceId,
    deviceId: DeviceId,
    configOverride?: Record<string, unknown>,
    memberScopedParams?: readonly string[],
    pairingFence?: PairingGenerationFence,
    allowDetachedRejoin?: boolean,
  ): Promise<boolean>;
  updateSourceForMember(
    id: SourceId,
    deviceId: DeviceId,
    patch: { config?: Record<string, unknown>; enabled?: boolean },
    configOverride: Record<string, unknown>,
    memberScopedParams: readonly string[],
    pairingFence?: PairingGenerationFence,
  ): Promise<SourceRecord | null>;
  updateSourceMemberConfigOverride(
    id: SourceId,
    deviceId: DeviceId,
    configOverride: Record<string, unknown>,
    memberScopedParams: readonly string[],
    pairingFence?: PairingGenerationFence,
    expectedRevision?: string,
  ): Promise<boolean>;
  /** Detach a device from a source; ownership passes to the oldest remaining member. */
  removeSourceMember(
    id: SourceId,
    deviceId: DeviceId,
    pairingFence?: PairingGenerationFence,
  ): Promise<RemoveSourceMemberResult>;
  /**
   * `contractAuthorityDeviceId` names the device whose advertisement pins a
   * partitioned contract when the owner is dormant under it; see
   * `prepareSourceModeTransition`.
   */
  prepareSourceModeTransition(
    id: SourceId,
    toMode: MultiDeviceMode,
    expectedOwnerDeviceId: DeviceId,
    memberScopedParams: readonly string[],
    replicaVersionPolicy?: "source-updated-at",
    pairingFence?: PairingGenerationFence,
    contractAuthorityDeviceId?: DeviceId,
  ): Promise<SourceModeTransition | null>;
  adoptSourceModeTransitionBatch(id: SourceId): Promise<SourceModeTransitionAdoptionBatch>;
  finalizeSourceModeTransition(id: SourceId): Promise<SourceRecord>;
  recordSourceModeTransitionFailure(id: SourceId, message: string): Promise<boolean>;
  recordSourceModeTransitionPublicationFailure(id: SourceId, message: string): Promise<boolean>;
  completeSourceModeTransitionPublication(id: SourceId): Promise<boolean>;
  recordSourceStreamCleanupFailure(job: SourceStreamCleanupJob, message: string): Promise<boolean>;
  completeSourceStreamCleanup(job: SourceStreamCleanupJob): Promise<boolean>;
  /** Capture former members, delete the live row and establish its tombstone atomically. */
  removeSource(
    id: SourceId,
    pairingFence?: PairingGenerationFence,
    expectedRevision?: string,
  ): Promise<RemovedSource | null>;
  /** Record a durable removal tombstone for `id` (see SourceRepository). */
  markSourceRemoved(id: SourceId, opts?: { cleanupPending?: boolean }): Promise<void>;
  /** Record that the post-removal sweep for `id` has finished. */
  markSourceCleanupDone(id: SourceId): Promise<void>;
  /** Clear the removal tombstone for `id` (explicit re-enable). */
  clearSourceRemoved(id: SourceId): Promise<void>;
  /**
   * Lift the completed tombstones of sources `deviceId` hosted when they were
   * removed, limited to `sourceTypes`; returns the ids cleared.
   */
  clearRemovedSourcesHostedBy(
    deviceId: DeviceId,
    sourceTypes: readonly string[],
  ): Promise<SourceId[]>;
  /**
   * Forget queued version-only changes the indexer has copied into the
   * search index, each only while its document keeps the version copied.
   * One batch of at most a few hundred entries.
   */
  completeFilterIndexQueue(entries: readonly FilterCopyQueueEntry[]): Promise<void>;

  /**
   * Replace the stored per-source-type document-event profiles with the
   * publishing collector's full declaration. See
   * `data/repositories/SourceDocumentProfileRepository.ts`.
   */
  upsertSourceDocumentProfiles(
    entries: readonly SourceDocumentProfileEntry[],
    publishedAt: number,
  ): Promise<{ stored: number; skipped: number }>;
  /**
   * Apply one page of a published filter list, in bounded sub-batches. See
   * `data/repositories/SourceFilterListRepository.ts`.
   */
  stageFilterListPart(args: Omit<StageFilterListPartArgs, "resume">): Promise<FilterListOutcome>;
  /** Forget the filter lists of a source, or of one of its devices. Returns the lists dropped. */
  deleteFilterLists(sourceId: string, deviceId?: string): Promise<number>;
  /** Delete a bounded number of filter-list rows no read can reach, from `cursor` on. */
  sweepFilterListRows(
    cursor: FilterListKey | null,
    limit: number,
  ): Promise<{ deleted: number; cursor: FilterListKey | null }>;
  /** Apply the filter rows a reader cut for queued records; see `access/filter-values.ts`. */
  applyFilterValueWork(work: FilterValueWork[]): Promise<{ applied: number }>;
  /** Store the names of records that have none stored, read on a reader. */
  applyFilterNameWork(work: FilterNameWork[]): Promise<{ applied: number }>;
  /** Queue the next records of an account whose filter rows must be cut again. */
  advanceFilterValuePasses(limit: number): Promise<{ queued: number; changed: boolean }>;
  /** Move the filter postings of a full level into the next. */
  mergeFilterPostings(level: number): Promise<void>;

  // ── briefs (the Brain run queue) ─────────────────────────────
  /** Enqueue one Brain run (or fold into a pending row by dedupe key). */
  enqueueCognitionRun(
    input: EnqueueCognitionRunInput,
    now: number,
  ): Promise<EnqueueCognitionRunResult>;
  /** Atomically claim due `pending` runs (bumps attempts). */
  claimDueCognitionRuns(
    opts: Parameters<typeof claimDueCognitionRuns>[1],
  ): Promise<ClaimedCognitionRun[]>;
  /**
   * Settle one attempt: mark the row completed/failed and fold the
   * attempt's usage into its (day, mechanism, model) spend bucket, in
   * one writer transaction.
   */
  finalizeCognitionRun(input: FinalizeCognitionRunInput): Promise<void>;
  /**
   * Record a run that executed outside the queue (watch compilation),
   * inserting its row already settled together with attribution + spend —
   * the inline counterpart of enqueue → claim → finalize.
   */
  recordSettledCognitionRun(input: RecordSettledCognitionRunInput): Promise<void>;
  /**
   * Readiness barrier release: make deferred `data` runs due sooner, once
   * their datum's deterministic derivation has finished or the datum vanished.
   * Revalidates readiness atomically with the schedule CAS, never delays a run,
   * and returns how many actually moved.
   */
  pullForwardCognitionRuns(
    entries: Array<{
      id: string;
      docId: string;
      observedDebounceUntil: number;
      nextAttemptAt: number;
      expectedNextAttemptAt: number;
    }>,
    activeDerivationStageIds: readonly DerivationStageId[],
  ): Promise<number>;
  /** Drop pending runs by dedupe key, claimed or not (sweeps' crash-residue cleanup). */
  cancelPendingCognitionRuns(dedupeKeys: string[]): Promise<number>;
  /** Withdraw never-claimed pending runs by dedupe key (decay-sweep retractions). */
  retractUnclaimedCognitionRuns(dedupeKeys: string[]): Promise<number>;
  /**
   * Cascade-cancel a resolved/deleted loop's never-claimed
   * `schedule_agent_run` checks (linked via the payload `loopId`).
   * Returns the number dropped.
   */
  cancelScheduledRunsForLoop(loopId: string): Promise<number>;
  /** Upsert one Brain engine-state row (daily marker, sweep versions). */
  setCognitionEngineState(key: string, value: string): Promise<void>;
  /** Record that the re-verification sweep queued these annotations. */
  markAnnotationsRecheckQueued(
    store: "doc" | "person",
    ids: readonly string[],
    now: number,
  ): Promise<void>;
  /**
   * Add to a numeric engine-state counter without a read-modify-write window.
   * See `addToCognitionEngineCounter` — a lifetime counter that loses an
   * increment never recovers it.
   */
  addToCognitionEngineCounter(key: string, delta: number): Promise<void>;
  /**
   * Fold one mechanism call's token usage into its (day, mechanism, model)
   * `cognition_spend` bucket. For mechanisms with no run row (the entailment
   * gate, interactive turns, sub-agents); run-settling spend goes through
   * `finalizeCognitionRun`. `countRun: false` folds the tokens without
   * bumping the bucket's completed-run counter (failed/aborted turns).
   */
  recordCognitionSpend(
    day: string,
    mechanism: string,
    modelId: string,
    usage: CognitionRunUsage,
    opts?: { countRun?: boolean },
  ): Promise<void>;
  /** Keep the description of a document's picture. False when the document has gone. */
  setDocumentCaption(caption: DocumentCaptionWrite): Promise<boolean>;
  /** Empty the descriptions of pictures that have been replaced since; each entry names the picture the document has now. */
  hideReplacedCaptions(
    pictures: ReadonlyArray<{ documentId: string; etag: string }>,
  ): Promise<void>;
  /** Have the index read the descriptions after `after` again, a page at a time; null once none is left. */
  touchDocumentCaptions(after: string, limit: number): Promise<string | null>;
  /** Give each document exactly these links to others that keep the same picture. */
  setSamePictureLinks(entries: readonly SamePictureLinks[]): Promise<void>;
  /** Record a duration snapshot without fabricating token usage or a dollar cost. */
  recordLiveVoiceUsage(input: LiveVoiceUsageSample): Promise<void>;
  /** Append one decision-model answer to the decision ledger (idempotent on id). */
  recordCognitionDecision(record: CognitionDecisionRecord): Promise<void>;
  // Open-loop / brief / notes mutations — the Brain's tool layer is
  // the only production caller (only the agent mutates loops/briefs in
  // V1). The mirror-document upsert is a separate `upsertDocuments` call.
  /** Atomically create an open loop and record its live annotation dependencies. */
  createOpenLoop(
    input: CreateOpenLoopInput,
    dependencies: ConsumptionDependencyContext,
    now: number,
  ): Promise<ConsumptionMutationResult<OpenLoopRow>>;
  /** Atomically partial-update an open loop and record its live dependencies. */
  updateOpenLoop(
    id: string,
    input: UpdateOpenLoopInput,
    dependencies: ConsumptionDependencyContext,
    now: number,
  ): Promise<ConsumptionMutationResult<OpenLoopRow | null>>;
  /**
   * Rewrite only a loop's person refs (normalization sweep) — no
   * `last_update` bump, no decay reset. False when the loop is gone.
   */
  rewriteOpenLoopPeople(
    id: string,
    actors: readonly string[],
    involved: readonly string[],
  ): Promise<boolean>;
  /** Append a run-id-stamped ledger entry and bump the loop's last_update. */
  appendOpenLoopLedger(
    loopId: string,
    entry: { runId: string; note: string },
    now: number,
  ): Promise<void>;
  /**
   * Delete a loop, enforcing the deletion invariant on attached briefs.
   * `now` (unix ms) stamps the retirement trace — the caller's cognition clock.
   */
  deleteOpenLoop(id: string, now: number): Promise<DeleteOpenLoopResult>;
  /**
   * Durable doc-annotation ops. `createDocAnnotation` persists an
   * evidence-grounded prior; `invalidateAnnotationsForDoc` re-judges the
   * priors touching a changed document against its new content — quote broke
   * → soft-dropped, quote survived → kept live but re-stamped `unverified`.
   */
  createDocAnnotation(input: CreateDocAnnotationInput, now: number): Promise<DocAnnotationRow>;
  /**
   * Belief revision, atomically: create the successor prior AND retire the
   * annotation it supersedes (invalidated_at + superseded_by) in one writer
   * op, so a crash can never leave both claims standing. A checked write
   * conflicts if the target changed. Only unchecked calls can create with
   * `superseded` false when the old row was already dead or unknown.
   */
  createDocAnnotationSuperseding(
    input: CreateDocAnnotationInput,
    supersedesId: string,
    now: number,
  ): Promise<{ annotation: DocAnnotationRow; superseded: boolean }>;
  /**
   * Pure belief retirement — no create: retire the live prior `id` in favour
   * of the ALREADY-EXISTING live annotation `supersededById`. Liveness of
   * both rows is re-checked inside the write; `superseded` is false (nothing
   * changed) when either was dead/unknown by write time.
   */
  supersedeDocAnnotationBy(
    id: string,
    supersededById: string,
    now: number,
  ): Promise<{ superseded: boolean }>;
  /** Revise a prior in place (claim/confidence); null when it doesn't exist. */
  updateDocAnnotation(
    id: string,
    patch: UpdateDocAnnotationPatch,
    now: number,
  ): Promise<DocAnnotationRow | null>;
  /** Hard-delete one prior by id (retract). False when it doesn't exist. */
  deleteDocAnnotation(id: string, now: number): Promise<boolean>;
  invalidateAnnotationsForDoc(docId: string, now: number): Promise<AnnotationInvalidationResult>;
  /**
   * Keep every loop, observation and annotation built on deleted documents:
   * drop their pointers to the documents, mark them stale and queue them for
   * the Brain's review. Never deletes an artifact.
   */
  reviewBrainArtifactsForDeletedDocs(
    deletedDocIds: readonly string[],
  ): Promise<SourceDeletionReview>;
  /**
   * Durable person-annotation ops (person-keyed sibling of the doc ones).
   * `createPersonAnnotation` persists an evidence-grounded prior about a
   * person; `revisePersonAnnotation`/`retractPersonAnnotation` edit/hard-remove
   * one (the person-annotation revise/retract tools);
   * `invalidatePersonAnnotationsForDoc` re-judges priors whose evidence doc
   * changed (quote broke → soft-dropped, survived → kept unverified).
   */
  createPersonAnnotation(
    input: CreatePersonAnnotationInput,
    now: number,
    budget?: PersonProfileBudget,
  ): Promise<PersonAnnotationRow>;
  /** Atomic create-and-supersede — the person-store sibling of `createDocAnnotationSuperseding`. */
  createPersonAnnotationSuperseding(
    input: CreatePersonAnnotationInput,
    supersedesId: string | readonly string[],
    now: number,
    budget?: PersonProfileBudget,
  ): Promise<{ annotation: PersonAnnotationRow; superseded: boolean }>;
  /** Pure belief retirement — the person-store sibling of `supersedeDocAnnotationBy`. */
  supersedePersonAnnotationBy(
    id: string,
    supersededById: string,
    now: number,
    budget?: PersonProfileBudget,
  ): Promise<{ superseded: boolean }>;
  revisePersonAnnotation(
    id: string,
    patch: UpdatePersonAnnotationPatch,
    now: number,
    budget?: PersonProfileBudget,
  ): Promise<boolean>;
  retractPersonAnnotation(id: string, now: number, budget?: PersonProfileBudget): Promise<boolean>;
  invalidatePersonAnnotationsForDoc(
    docId: string,
    now: number,
  ): Promise<AnnotationInvalidationResult>;
  /**
   * Conversation read state — whether an agent conversation holds something
   * the operator has not seen. Reads do not come through here: "which of
   * these are unread" is answered straight off the read handle when the list
   * is rendered.
   */
  markConversationSeen(conversationId: string): Promise<void>;
  recordConversationAgentContent(
    conversationId: string,
    now: number,
  ): Promise<{ openedEpisode: boolean }>;
  forgetConversationReadState(conversationIds: readonly string[]): Promise<void>;
  /**
   * Developer-annotation ops (OMNESIS_DEV_MODE): the operator → engineer
   * feedback channel. Distinct from the doc-annotation ops above — these are
   * user-authored data-quality notes, not agent-derived priors.
   */
  createDevAnnotation(input: CreateDevAnnotationInput, now: number): Promise<DevAnnotationRow>;
  resolveDevAnnotation(
    id: string,
    now: number,
    resolvedNote?: string | null,
  ): Promise<DevAnnotationRow | null>;
  deleteDevAnnotation(id: string): Promise<boolean>;
  /** Durable state transitions for the external-answer privacy boundary. */
  beginAnswerTask(input: BeginAnswerTaskInput): Promise<BegunAnswerTask>;
  completeAnswerTask(input: CompleteAnswerTaskInput): Promise<AnswerResponse>;
  failAnswerTask(
    taskId: string,
    ownerId: string,
    now: number,
    failure?: AnswerFailureSummary,
  ): Promise<boolean>;
  resolvePrivacyApproval(input: ResolveApprovalInput): Promise<AnswerResponse | null>;
  expirePrivacyApprovals(now: number): Promise<number>;
  recoverInterruptedAnswerTasks(now: number): Promise<number>;
  appendAnswerAuditEvents(inputs: ReadonlyArray<AppendAnswerAuditEventInput>): Promise<void>;
  appendDirectAuditEvent(input: AppendDirectAuditEventInput): Promise<{
    sessionId: string;
    eventId: string;
  }>;
  deleteDirectAuditSession(sessionId: string): Promise<boolean>;
  recordAnswerEgress(input: RecordAnswerEgressInput): Promise<RecordedAnswerEgress | null>;
  deletePrivacyConversation(input: DeletePrivacyConversationInput): Promise<boolean>;
  commitPrivacyPolicy(input: CommitPrivacyPolicyInput): Promise<CommitPrivacyPolicyResult>;
  deletePrivacyPolicyFamily(
    familyId: string,
    now: number,
  ): Promise<DeletePrivacyPolicyFamilyResult>;
  renamePrivacyPolicyFamily(
    familyId: string,
    name: string,
    now: number,
  ): Promise<RenamePrivacyPolicyFamilyResult>;
  markPrivacyPolicyMirrorSynced(generation: number, digest: string): Promise<boolean>;
  claimAnswerCompletionDeliveries(
    input: ClaimAnswerCompletionDeliveriesInput,
  ): Promise<ClaimedAnswerCompletionDelivery[]>;
  authorizeAnswerCompletionDelivery(
    input: AuthorizeAnswerCompletionDeliveryInput,
  ): Promise<boolean>;
  settleAnswerCompletionDelivery(input: SettleAnswerCompletionDeliveryInput): Promise<boolean>;
  /** Subscription lifecycle and semantic-evaluation writes. */
  createSubscription(input: CreateSubscriptionMutation): Promise<CreateSubscriptionMutationResult>;
  setSubscriptionStatus(
    input: SetSubscriptionStatusMutation,
  ): Promise<SetSubscriptionStatusMutationResult>;
  resolveSubscriptionApproval(
    input: ResolveSubscriptionApprovalMutation,
  ): Promise<ResolveSubscriptionApprovalMutationResult>;
  recordSubscriptionPrivacyReview(
    input: RecordSubscriptionPrivacyReviewMutation,
  ): Promise<RecordSubscriptionPrivacyReviewMutationResult>;
  revokeSubscription(input: RevokeSubscriptionMutation): Promise<RevokeSubscriptionMutationResult>;
  purgeSubscription(input: PurgeSubscriptionMutation): Promise<PurgeSubscriptionMutationResult>;
  fireSubscription(input: FireSubscriptionMutation): Promise<FireSubscriptionMutationResult>;
  claimSubscriptionDeliveries(
    input: ClaimSubscriptionDeliveriesMutation,
  ): Promise<ClaimedSubscriptionDelivery[]>;
  authorizeSubscriptionDeliveryCommit(
    input: AuthorizeSubscriptionDeliveryCommitMutation,
  ): Promise<AuthorizeSubscriptionDeliveryCommitMutationResult>;
  settleSubscriptionDelivery(
    input: SettleSubscriptionDeliveryMutation,
  ): Promise<SettleSubscriptionDeliveryMutationResult>;
  issueSubscriptionFiringAnswerAuthority(
    input: IssueSubscriptionFiringAnswerAuthorityMutation,
  ): Promise<IssueSubscriptionFiringAnswerAuthorityMutationResult>;
  issueSubscriptionFiringOutcomeAuthority(
    input: IssueSubscriptionFiringOutcomeAuthorityMutation,
  ): Promise<IssueSubscriptionFiringOutcomeAuthorityMutationResult>;
  recordSubscriptionFiringOutcome(
    input: RecordSubscriptionFiringOutcomeMutation,
  ): Promise<RecordSubscriptionFiringOutcomeMutationResult>;
  useSubscriptionFiringAnswerAuthority(
    input: UseSubscriptionFiringAnswerAuthorityMutation,
  ): Promise<ValidateSubscriptionFiringAnswerAuthorityResult>;
  finalizeSubscriptionCompletionEgress(
    input: FinalizeSubscriptionCompletionEgressMutation,
  ): Promise<FinalizeSubscriptionCompletionEgressResult>;
  finalizeSubscriptionFiringAnswerEgress(
    input: FinalizeSubscriptionFiringAnswerEgressMutation,
  ): Promise<FinalizeSubscriptionFiringAnswerEgressMutationResult>;
  expireSubscriptions(now: number): Promise<number>;
  /** Revoke and terminate what connections that lost their access still hold; bounded. */
  retireConnectionSubscriptions(
    input: RetireConnectionSubscriptionsMutation,
  ): Promise<RetireConnectionSubscriptionsMutationResult>;
  /** Release a connection's Answer about a firing, revalidated with its egress in one commit. */
  finalizeConnectionFiringAnswerEgress(
    input: FinalizeConnectionFiringAnswerEgressMutation,
  ): Promise<FinalizeConnectionFiringAnswerEgressMutationResult>;
  /** Register or refresh an MCP Events webhook, enqueueing any replay. */
  subscribeWebhook(input: WebhookSubscribeInput): Promise<WebhookSubscribeResult>;
  unsubscribeWebhook(input: { id: string; grantId: string; now: number }): Promise<boolean>;
  /** Save, move or re-key the hook the owner set on a connection. */
  setConnectionHook(input: {
    grantId: string;
    url: string;
    secret: string;
    rotate: boolean;
    actorTokenId: string | null;
    now: number;
  }): Promise<SetConnectionHookResult>;
  /** Remove the hook the owner set on a connection; whether there was one. */
  removeConnectionHook(input: {
    grantId: string;
    actorTokenId: string | null;
    now: number;
  }): Promise<boolean>;
  /** Save a watch's own hook as the owner sets it: a signed webhook or a Claude task. */
  setWatchHook(input: Parameters<typeof setWatchHook>[1]): Promise<SetWatchHookResult>;
  /** Record the Claude task an agent supplied for its watch, waiting for the owner. */
  proposeWatchHook(input: Parameters<typeof proposeWatchHook>[1]): Promise<ProposeWatchHookResult>;
  /** The owner confirms the Claude task an agent supplied; null when none waits. */
  confirmWatchHook(input: Parameters<typeof confirmWatchHook>[1]): Promise<WatchHook | null>;
  /** Remove a watch's own hook; whether there was one. */
  removeWatchHook(input: Parameters<typeof removeWatchHook>[1]): Promise<boolean>;
  /** Keep the instructions a watch was created with; whether it saved them. */
  saveWatchInstructions(input: Parameters<typeof saveWatchInstructions>[1]): Promise<boolean>;
  /** Ask the owner to change a watch's instructions; the current version keeps serving. */
  requestWatchInstructionsChange(
    input: Parameters<typeof requestWatchInstructionsChange>[1],
  ): Promise<RequestWatchInstructionsChangeResult>;
  /** The owner approves the change that waits, or keeps the current instructions. */
  decideWatchInstructionsChange(
    input: Parameters<typeof decideWatchInstructionsChange>[1],
  ): Promise<DecideWatchInstructionsChangeResult>;
  /** Forget a watch's instructions; whether it had any. */
  removeWatchInstructions(input: Parameters<typeof removeWatchInstructions>[1]): Promise<boolean>;
  /** Claim due webhook messages; bounded by `limit`. */
  claimWebhookDeliveries(input: { now: number; limit: number }): Promise<ClaimedWebhookDelivery[]>;
  settleWebhookDelivery(input: {
    deliveryId: string;
    attempts: number;
    outcome: WebhookAttemptOutcome;
    now: number;
    timing?: WebhookDeliveryTiming;
  }): Promise<{ suspended: SuspendedWebhook | null }>;
  /** Bounded retention for the MCP event log and webhook outbox. */
  pruneMcpEvents(input: { now: number; limit: number }): Promise<number>;
  /** A delivery ticket for one watch; the bearer is returned once and never stored. */
  markWatchApprovalNotificationReady(
    input: Parameters<typeof markWatchApprovalNotificationReady>[1],
  ): Promise<void>;
  removeWatchCompileEstimate(input: { watchId: string }): Promise<void>;
  recordWatchLifecycle(input: Parameters<typeof recordWatchLifecycle>[1]): Promise<void>;
  issueMcpEventTicket(input: Parameters<typeof issueEventTicket>[1]): Promise<IssuedEventTicket>;
  revokeMcpEventTickets(input: Parameters<typeof revokeEventTickets>[1]): Promise<number>;
  /** Record a push stream a client opened, closed, or every stream closed at start. */
  openMcpEventStream(input: Parameters<typeof openEventStream>[1]): Promise<void>;
  closeMcpEventStream(input: { id: string; now: number }): Promise<void>;
  closeAllMcpEventStreams(now: number): Promise<number>;
  /** Firings a push stream wrote out, each delivered the first time. */
  recordMcpStreamDeliveries(input: { firingIds: readonly string[]; now: number }): Promise<void>;
  /** A poll for firings: when its poller polled, and the firings it returned. */
  recordMcpEventPoll(input: Parameters<typeof recordEventPoll>[1]): Promise<void>;
  claimFiringFollowUps(input: {
    now: number;
    limit: number;
    streamClosedMs?: number;
  }): Promise<FiringFollowUp[]>;
  recordFiringOwnerTold(input: {
    firingId: string;
    reason: FiringFollowUpReason;
    now: number;
  }): Promise<void>;
  reconcileSubscriptionsPolicy(policyRevision: string, reconciledAt: number): Promise<number>;
  /**
   * LLM temporal-annotation ops. This is the only mutable temporal store:
   * deterministic temporal projections deliberately have no write-gate
   * methods, so an agent cannot mutate them.
   */
  /**
   * Mark documents as bootstrap-processed (the retrospective sweep's per-doc
   * marker) — set at enqueue for a run's own doc and at settle for the docs it
   * opened. Set at enqueue and lifted only by `readmitFailedBootstrapDoc`,
   * so the ordinary path never re-selects a document twice. Returns the number
   * newly marked.
   */
  markDocsBootstrapProcessed(docIds: readonly string[], nowIso: string): Promise<number>;
  /**
   * Lift the processed marker for a document whose bootstrap run just failed
   * terminally, so the enqueuer may select it again. Bounded per document —
   * see `readmitFailedBootstrapDoc`. Resolves to whether the marker was lifted.
   */
  readmitFailedBootstrapDoc(docId: string): Promise<boolean>;
  /**
   * Per-source coverage tallies (reporting only — see brain/storage/coverage.ts).
   * `recordCognitionCoverage` applies increments from the bootstrap enqueue
   * pass and from run settlement; `retractOrphanCognitionCoverage` drops rows
   * for sources whose documents are all gone, driven by the one
   * cognitive-state cascade every document-delete path runs.
   */
  recordCognitionCoverage(deltas: readonly CognitionCoverageDelta[], now: number): Promise<number>;
  retractOrphanCognitionCoverage(): Promise<number>;
  /**
   * Per-sweep production tallies (reporting only — see
   * brain/storage/sweep-tally.ts). Applied at run settlement.
   */
  recordSweepTally(delta: SweepTallyDelta, now: number): Promise<void>;
  createTemporalAnnotation(
    input: CreateTemporalAnnotationInput,
    now: number,
  ): Promise<TemporalAnnotation>;
  /** Edit a live LLM-owned temporal annotation. */
  updateTemporalAnnotation(
    id: string,
    patch: UpdateTemporalAnnotationPatch,
    now: number,
  ): Promise<boolean>;
  /** Soft-remove a live LLM-owned temporal annotation. */
  invalidateTemporalAnnotation(id: string, now: number): Promise<boolean>;
  /**
   * Per-atom content-change invalidation for live entries citing `docId` —
   * the calendar surface relies on it (a stale entry rendered verbatim is
   * worse than a gap). Entries with a surviving grounding quote are kept;
   * only fully-ungrounded ones are soft-invalidated.
   */
  invalidateTemporalAnnotationsForDoc(
    docId: string,
    now: number,
  ): Promise<TemporalAnnotationInvalidationResult>;
  /**
   * Stamp `refile_presented_run` on churn-invalidated annotations a data
   * run's prompt just listed for re-filing — retires them from the re-file
   * lookup once that run completes.
   */
  markTemporalAnnotationsRefilePresented(ids: readonly string[], runId: string): Promise<void>;
  /**
   * Point annotation links at the ids their projections moved to; see
   * `relinkTemporalAnnotationProjections`. Returns how many links moved.
   */
  relinkTemporalAnnotationProjections(moves: readonly TemporalProjectionMove[]): Promise<number>;
  /** Atomically create an observation and record its live annotation dependencies. */
  createObservation(
    input: CreateObservationInput,
    dependencies: ConsumptionDependencyContext,
    now: number,
  ): Promise<ConsumptionMutationResult<ObservationRow>>;
  /** Move an open observation to held, shipped or dropped; false when refused. */
  transitionObservation(
    id: string,
    transition: ObservationTransition,
    now: number,
  ): Promise<boolean>;
  recordObservationScores(id: string, scores: ObservationScores, now: number): Promise<boolean>;
  recordObservationClaims(
    id: string,
    claims: readonly ObservationClaim[],
    now: number,
  ): Promise<boolean>;
  /** Drop open observations whose window ended; returns their ids. */
  expireObservations(now: number): Promise<string[]>;
  /** Drop a resolved loop's open observations unless another related loop is active. */
  dropObservationsForResolvedLoop(loopId: string, now: number): Promise<string[]>;
  setObservationUserAction(id: string, userAction: string | null, now: number): Promise<boolean>;
  /** Apply one user task command (create, complete, migrate, strike, edit, accept, undo, …). */
  applyTaskCommand(
    command: TaskCommand,
    now: number,
    opts?: ApplyTaskCommandOptions,
  ): Promise<TaskCommandResult>;
  /**
   * Record one interest signal, superseding the live signals `supersede`
   * names first, in one transaction.
   */
  recordInterestSignal(
    signal: NewInterestSignal,
    supersede: InterestSupersedeScope | null,
  ): Promise<InterestSignal>;
  /** Mark the live interest signals a scope names as superseded. */
  supersedeInterestSignals(by: InterestSupersedeScope, now: number): Promise<number>;
  /** Store a signal's vector, or record a failed attempt (null) and back off its next try. */
  setInterestSignalEmbedding(
    id: string,
    embedding: { vector: ArrayLike<number>; model: string } | null,
    now: number,
  ): Promise<boolean>;
  /** Forget vectors made by any embedder but `model`, so they are re-embedded. */
  resetInterestEmbeddingsNotFrom(model: string): Promise<number>;
  /** Apply the owner's thumbs on one shipped brief item: signal, row and user action, atomically. */
  setBriefItemReaction(
    input: ApplyBriefReactionInput,
    now: number,
  ): Promise<BriefItemReaction | null>;
  /** Record a Brain proposal on one of the user's own tasks. */
  proposeTaskChange(loopId: string, proposal: ProposedTaskChange, now: number): Promise<boolean>;
  /** Apply a verified Brain change to one of the user's own tasks, as an undoable event. */
  autoApplyTaskChange(
    loopId: string,
    change: AutoAppliedTaskChange,
    now: number,
  ): Promise<AutoApplyTaskResult>;
  /** Drop a task's waiting proposal if it is still the one made at `proposedAt`. */
  withdrawTaskProposal(loopId: string, proposedAt: number): Promise<boolean>;
  /** Forget a redacted morning brief's items. */
  clearMorningBriefMessageItems(messageId: string): Promise<number>;
  /** Queue notes captured since the note agent started; returns how many. */
  enqueueNewNotes(now: number): Promise<number>;
  /** Settle notes captured while the note agent is switched off as skipped; returns how many. */
  skipNewNotes(now: number): Promise<number>;
  /** Claim the next settled note for the note agent, or null. */
  claimDueNote(now: number): Promise<NoteAgentRow | null>;
  reserveNoteHandoff(input: NoteHandoff): Promise<boolean>;
  claimNoteHandoff(now: number): Promise<NoteHandoff | null>;
  completeNoteHandoff(input: NoteHandoff, now: number): Promise<void>;
  cancelNoteHandoff(conversationId: string): Promise<void>;
  admitNoteMutation(
    entryId: string,
    attempt: number,
    now: number,
  ): Promise<ReturnType<typeof admitNoteMutation>>;
  settleNoteMutation(
    entryId: string,
    attempt: number,
    outcome: Parameters<typeof settleNoteMutation>[3],
    now: number,
  ): Promise<void>;
  finishNoteRun(
    entryId: string,
    attempt: number,
    outcome: Parameters<typeof finishNoteRun>[3],
    now: number,
  ): Promise<void>;
  /** Reduce closed observations older than `olderThan` to outcome records. */
  pruneClosedObservations(olderThan: number, now: number): Promise<PruneObservationsResult>;
  /** Replace a day's unsent morning-brief item list; false once sent. */
  replaceMorningBriefItems(
    day: string,
    runId: string,
    observationIds: readonly string[],
  ): Promise<boolean>;
  /** Persist the original selection before appending the message. */
  prepareMorningDelivery(
    input: Parameters<typeof prepareMorningDelivery>[1],
    now: number,
  ): Promise<boolean>;
  /** Record a sent morning brief and ship its listed observations, at most once a day. */
  markMorningBriefSent(
    input: Parameters<typeof markMorningBriefSent>[1],
    now: number,
  ): Promise<MarkMorningBriefSentResult>;
  /** Replace the agent-notes blob (size-capped); returns the stored content. */
  writeCognitionNotes(content: string, opts: { maxBytes: number; now: number }): Promise<string>;
  /**
   * Atomically append a line to the agent-notes blob (read-modify-write in
   * one writer transaction, so concurrent runs can't clobber each other).
   * `applied: false` = the append would exceed the cap; notes unchanged.
   */
  appendCognitionNotes(
    text: string,
    opts: { maxBytes: number; now: number },
  ): Promise<AppendCognitionNotesResult>;
  /**
   * Atomically replace one exact substring of the agent-notes blob (same
   * single-transaction discipline as append). Refused when `oldText` is
   * absent or ambiguous, or when the edit would exceed the overflow ceiling.
   */
  editCognitionNotes(
    oldText: string,
    newText: string,
    opts: { maxBytes: number; now: number },
  ): Promise<EditCognitionNotesResult>;
  /** Wipe the agent-notes blob — the one operator (CLI) mutation in V1. */
  wipeCognitionNotes(now: number): Promise<void>;

  // ── omnesis-chat ──────────────────────────────────────────────────
  /**
   * Replace every `link_type='cited'` edge originating from
   * `sourceDocId` with the supplied citation set. Type A:
   * conversations as first-class documents.
   */
  upsertConversationDocument(
    doc: DocumentInput,
    projection: ConversationEvidenceProjection,
    citations: ReadonlyArray<ConversationCitationInput>,
  ): Promise<void>;
  upsertConversationCitations(
    sourceDocId: string,
    citations: ReadonlyArray<ConversationCitationInput>,
    evidenceProjection?: ConversationEvidenceProjection,
  ): Promise<UpsertConversationCitationsResult>;

  // ── omnesis-notes ─────────────────────────────────────────────────
  /**
   * Append one captured note to the `note_entries` ledger. Returns
   * false when a row with that id already exists — the id doubles as
   * the client idempotency key, so a retried capture is a no-op.
   */
  writeShare(change: ShareWrite): Promise<boolean>;
  appendNoteEntry(
    entry: NoteEntry,
    audit?: McpToolInvocationAuditInput,
    browserAuthority?: BrowserNoteAuthority,
  ): Promise<boolean>;
  /**
   * Replace an entry's text (bumps `updated_at`). Returns false when
   * the id is unknown.
   */
  updateNoteEntry(
    id: string,
    text: string,
    now: string,
    authority?: Parameters<typeof updateNoteEntryText>[4],
  ): Promise<boolean>;
  updateBrowserNoteEntry(input: BrowserNoteEditInput): Promise<BrowserNoteEditResult>;
  /**
   * Hard-delete one entry. Returns whether a row was deleted plus its
   * day so the caller can re-render that day's projected document.
   */
  deleteNoteEntry(id: string): Promise<{ deleted: boolean; day: string | null }>;
  /**
   * Write a voice note's transcript over an entry's text only while it still
   * reads `expected` (stamps `updated_at` and `transcribed_at`). Returns the
   * day on success so the caller can re-render it.
   */
  applyNoteEntryTranscript(
    id: string,
    expected: string,
    text: string,
    now: string,
  ): Promise<{ outcome: "replaced"; day: string } | { outcome: "changed" | "missing" }>;

  // ── voice notes waiting on the transcriber ──────────────────────
  /** Queue a note's audio. False when that note is already queued. */
  enqueueVoiceNote(row: NewPendingVoiceNote): Promise<boolean>;
  /** Record an attempt and when to try next. */
  rescheduleVoiceNote(noteId: string, attempts: number, nextAttemptAt: string): Promise<void>;
  /** Drop a queued note and its audio. */
  deleteVoiceNote(noteId: string): Promise<void>;

  // ── recorded conversations (experimental) ────────────────────────
  /** Create a recording session. False when that id already exists. */
  createRecordingSession(session: NewRecordingSession): Promise<boolean>;
  /** Store one uploaded chunk; a chunk past a gateway-declared count reopens the session. */
  insertRecordingChunk(chunk: NewRecordingChunk): Promise<InsertRecordingChunkOutcome>;
  /** The device declares a session's chunk count. */
  finishRecordingSession(
    id: string,
    chunkCount: number,
    endedAt: string,
    now: string,
  ): Promise<FinishRecordingOutcome>;
  /** Finish a quiet device's session provisionally. False when gone or already finished. */
  abandonRecordingSession(id: string, now: string): Promise<boolean>;
  /** Record a transcription attempt on a chunk and when to try next. */
  rescheduleRecordingChunk(
    sessionId: string,
    seq: number,
    attempts: number,
    nextAttemptAt: string,
  ): Promise<void>;
  /** Keep a chunk's transcript (or its failure) and drop its audio. */
  settleRecordingChunk(
    sessionId: string,
    seq: number,
    outcome: RecordingChunkSettlement,
    settling: RecordingChunkSettling,
  ): Promise<boolean>;
  /** Drop the kept audio of chunks settled at or before this instant; how many lost it. */
  purgeRecordingAudio(settledBefore: string): Promise<number>;
  /** Give a session the owner's title (null: the date-based one); false when it does not exist. */
  setRecordingTitle(id: string, title: string | null): Promise<boolean>;
  /** Remember a dismissed suggestion; false when the session does not exist. */
  dismissRecordingSuggestion(sessionId: string, key: string, dismissedAt: string): Promise<boolean>;
  /** Stamp when a session's document was last written. */
  markRecordingSessionProjected(id: string, revision: number): Promise<void>;
  /**
   * Record a session's grouped speakers and delete its voice vectors; the
   * new speakers in `matches` are mapped as the enrolled voice they were
   * recognised as: the owner's, or someone else's.
   */
  assignRecordingVoices(
    sessionId: string,
    chunks: Array<{ seq: number; windows: VoiceWindow[] }>,
    matches?: RecordingVoiceMatch[],
  ): Promise<void>;
  /** Keep the owner's voice enrolled on a device, replacing the one before there. */
  setRecordingVoiceProfile(profile: RecordingVoiceProfile): Promise<void>;
  /** Delete the owner's enrolled voices in `scope`; false when there was none. */
  deleteRecordingVoiceProfile(scope: RecordingVoiceProfileScope): Promise<boolean>;
  /** Keep someone else's enrolled voice, replacing the one with its id. */
  setRecordingKnownVoice(voice: RecordingKnownVoice): Promise<void>;
  /** Delete one enrolled voice of someone else, or all without `id`; how many went. */
  deleteRecordingKnownVoices(id?: string): Promise<number>;
  /** Record conversations closed in a session; how many were recorded or extended. */
  closeRecordingConversations(
    sessionId: string,
    spans: ClosedRecordingConversation[],
    closedAt: string,
  ): Promise<number>;
  /** Give one conversation the owner's title; false when there is no such conversation. */
  setRecordingConversationTitle(
    sessionId: string,
    n: number,
    title: string | null,
  ): Promise<boolean>;
  /** Remember the hash of the document written for a conversation. */
  markRecordingConversationProjected(
    sessionId: string,
    n: number,
    contentHash: string | null,
  ): Promise<void>;
  /** Map one speaker of a session; false when it has no such speaker. */
  setRecordingSpeaker(
    sessionId: string,
    speaker: number,
    mapping: RecordingSpeakerMapping,
  ): Promise<boolean>;
  /** Add someone present without a speaking turn; false when the session does not exist. */
  addRecordingParticipant(
    sessionId: string,
    participant: NewRecordingParticipant,
    addedAt: string,
  ): Promise<boolean>;
  /** Remove a participant; false when the session has no such participant. */
  removeRecordingParticipant(sessionId: string, key: string): Promise<boolean>;
  /** Delete a session and its chunks. */
  deleteRecordingSession(id: string): Promise<boolean>;
  /** Record a moment marked during a session; false when already recorded. */
  addRecordingMark(mark: RecordingMark): Promise<boolean>;

  // ── agent-conversations (pushed) ──────────────────────────────────
  /**
   * Append one pushed agent-conversation turn to the `agent_messages`
   * ledger. Returns false when a row with that id already exists — the id
   * doubles as the client idempotency key, so a re-pushed turn is a no-op.
   */
  appendAgentMessage(message: AgentMessageRow): Promise<boolean>;

  // ── near-dupes ────────────────────────────────────────────────────
  /**
   * Enqueue a set of docs into `near_dup_inbox` for the near-dup
   * compute drip. A doc pending under the same reason keeps a single
   * row, but a re-enqueue replaces that row and mints a strictly larger
   * id — so content queued while a compute pass holds an earlier peek is
   * not drained away with the batch it was queued behind.
   */
  enqueueNearDupInbox(
    docIds: ReadonlyArray<string>,
    reason: NearDupInboxReason,
  ): Promise<{ enqueued: number }>;
  /**
   * Apply a NearDupApplyBatch produced by the near-dup pipeline.
   * Yieldable per-doc commits — higher-priority writer work preempts
   * between docs and the next call picks up the un-applied tail.
   */
  applyNearDupBatch(batch: NearDupApplyBatch): Promise<NearDupApplyResult>;
  /**
   * Apply a DF build the compute pass left in a staging database. The
   * writer opens that file itself rather than being handed its rows, so a
   * multi-million-row table never crosses a worker boundary. Wipes the
   * existing rows for the algo, streams the staged ones in yieldable
   * chunks, and advances the OCC watermark.
   */
  applyNearDupDfFromStaging(input: {
    stagingPath: string;
    /** Hex key the staging file was written with, when stores are encrypted. */
    stagingKeyHex?: string;
    algoVersion: string;
    totalDocs: number;
    minDf: number;
    capturedVersion: number;
    expectedRows: number;
  }): Promise<{ rebuilt: number }>;
  /**
   * Boot-time helper. If the persisted `near_dup_df_meta.algo_version`
   * differs from `config.algorithm.algoVersion`, bulk-enqueue every
   * eligible doc for re-processing under the new algo. Idempotent.
   */
  bumpNearDupAlgo(
    config: ResolvedNearDupConfig,
  ): Promise<{ enqueued: number; bumpedFrom: string | null }>;
  /**
   * One pass through the four near-dup tables deleting rows tagged
   * with non-active algos. The periodic `nearDupAlgoSweep` task loops
   * over this until `done: true`.
   */
  nearDupAlgoSweepStep(config: ResolvedNearDupConfig): Promise<{ cleared: number; done: boolean }>;
  /**
   * Reclaim one chunk of a superseded DF generation. Owed after every
   * rebuild rather than only after a bump, so the periodic task repeats
   * this one.
   */
  nearDupGenerationSweepStep(
    config: ResolvedNearDupConfig,
  ): Promise<{ cleared: number; done: boolean }>;
  /**
   * Bump `refresh_meta(job='near_dup_df').dirty_version`. Direct
   * callers that mutate eligible documents via paths that don't
   * already bump (admin, tests). Production code bumps inline.
   */
  markNearDupDfDirty(): Promise<void>;
}

import {
  writerHandlers,
  type WriterArgs,
  type WriterOpName,
  type WriterReturn,
} from "./scheduler/writer-handlers.js";
import type {
  ProposedTaskChange,
  ObservationClaim,
  ObservationScores,
} from "./brain/storage/types.js";
import type { StoredHistoryCleanupJob } from "./storage/history-cleanup-types.js";
import type { KnowledgeCanonicalFence } from "./brain/knowledge/canonical-fence.js";
import type Database from "better-sqlite3";
/**
 * Dispatch function signature — takes an op name + positional args and
 * returns a promise of the op's result. Typed against the writer
 * handler registry so caller-args structurally match the handler that
 * will receive them (post-`db`). Any transport — postMessage to the
 * worker, direct in-process call, forward-via-main-hop from another
 * worker — implements this signature and plugs into `writeGateFromCall`
 * below.
 *
 * Bug class this catches: a gate factory entry that says
 * `call("op.name", [a, b])` while the handler expects `(db, a, b, c)`
 * now fails to compile, instead of producing a runtime "undefined
 * argument" deep inside the worker.
 */
export type WriterCallFn = <K extends WriterOpName>(
  op: K,
  args: WriterArgs<K>,
) => Promise<Awaited<WriterReturn<K>>>;

/**
 * Apply a pairing's staged self annotation to the freshly created
 * device, reusing the same `updateDeviceSelfInfo` write the explicit
 * `devices set-self` path uses. No-op when the operator skipped the
 * annotation (both lists empty), so the default pairing flow is unchanged.
 *
 * The identifiers were validated + normalized at the HTTP boundary before
 * the code was minted, so this is a raw write — it just lands them onto the
 * device row in the same redeem flow that created it.
 */
export async function applyPendingSelfInfo(
  w: WriteGate,
  deviceId: DeviceId,
  pending: Pick<PendingPairing, "selfEmails" | "selfPhones">,
): Promise<void> {
  const patch: { selfEmails?: string[]; selfPhones?: string[] } = {};
  if (pending.selfEmails.length > 0) patch.selfEmails = pending.selfEmails;
  if (pending.selfPhones.length > 0) patch.selfPhones = pending.selfPhones;
  if (patch.selfEmails === undefined && patch.selfPhones === undefined) return;
  await w.updateDeviceSelfInfo(deviceId, patch);
}

/**
 * Build a `WriteGate` from a generic call function. Used by
 * `writeGateFromScheduler` (call = enqueue a writer Task on the
 * Scheduler) and the `directWriteGate` test fallback (call = invoke
 * the underlying SQL fn synchronously). Keeping one copy of the
 * method-name → op-name mapping means the two transports can never
 * drift.
 */
function canonicalizerRegistryForWrite(
  specs?: readonly UrlCanonicalizerSpec[],
): ReadonlyMap<string, UrlCanonicalizerSpec> | undefined {
  if (!specs || specs.length === 0) return undefined;
  // Production HTTP services pass the process registry's data-only spec
  // snapshot. Reuse its already-compiled matchers instead of constructing a
  // fresh WebAssembly RE2 registry for every ingest request. Ad-hoc specs are
  // retained for direct callers and tests, and are still compiled off-writer.
  return specs === getUrlCanonicalizerSpecs()
    ? getUrlCanonicalizers()
    : buildSafeUrlCanonicalizerRegistry(specs);
}

const gateCalls = new WeakMap<WriteGate, WriterCallFn>();
export function maintenanceCanonicalWriteGate(
  gate: WriteGate,
  fence: () => KnowledgeCanonicalFence,
): WriteGate {
  const call = gateCalls.get(gate);
  if (!call) throw new Error("Maintenance requires a registered writer gate");
  return writeGateFromCall(
    async <K extends WriterOpName>(
      op: K,
      args: WriterArgs<K>,
    ): Promise<Awaited<WriterReturn<K>>> => {
      const scope = fence();
      const result = await call("knowledge.canonicalMutation", [scope, op, args as unknown[]]);
      if (!result.ok) throw new KnowledgeStorageError(result.code, result.message);
      scope.owners = result.owners;
      scope.collections = result.collections;
      return result.value as Awaited<WriterReturn<K>>;
    },
  );
}
/**
 * Run a source's item rows out a step at a time, each step its own writer
 * operation, until a step reports there are no more documents to look at.
 */
async function eachSourceItemsStep(
  step: (after: number) => Promise<SourceItemsCursor>,
): Promise<void> {
  for (let after: SourceItemsCursor = 0; after !== null;) after = await step(after);
}

export function writeGateFromCall(call: WriterCallFn): WriteGate {
  const gate: WriteGate = {
    ...knowledgeGateFromCall(call),
    upsertDocuments: (
      docs,
      canonicalizers,
      writeEpochs,
      cursorRows,
      streams,
      replicaVersionPolicies,
    ) => {
      const registry = canonicalizerRegistryForWrite(canonicalizers);
      const prepared = prepareDocumentsForWrite(docs, registry);
      return call("db.upsertDocuments", [
        prepared,
        writeEpochs,
        cursorRows,
        streams,
        replicaVersionPolicies,
      ]);
    },
    deleteDocuments: (providerId, sourceId, externalIds, expectedWipeEpoch, cursorRow, streamId) =>
      call("db.deleteDocuments", [
        providerId,
        sourceId,
        externalIds,
        expectedWipeEpoch,
        cursorRow,
        streamId,
      ]),
    deleteDocumentForUser: (providerId, sourceId, externalId, streamId, tombstone) =>
      call("db.deleteDocumentForUser", [providerId, sourceId, externalId, streamId, tombstone]),
    reconcileStorageRetentionBindings: (input) =>
      call("storage.reconcileRetentionBindings", [input]),
    bindStorageRetentionPolicy: (input) => call("storage.bindRetentionPolicy", [input]),
    startHistoryCleanupJob: (input) => call("storage.startHistoryCleanup", [input]),
    updateHistoryCleanupJob: (input) => call("storage.updateHistoryCleanup", [input]),
    cancelHistoryCleanupJob: (input) => call("storage.cancelHistoryCleanup", [input]),
    startStorageTrimJob: (input) => call("storage.startTrimJob", [input]),
    applyStorageTrimPage: (input) => call("storage.applyTrimPage", [input]),
    failStorageTrimJob: (input) => call("storage.failTrimJob", [input]),
    deleteDocumentForRetention: (providerId, sourceId, externalId) =>
      call("db.deleteDocumentForRetention", [providerId, sourceId, externalId]),
    completeDocumentRetention: (providerId, sourceId, externalId) =>
      call("db.completeDocumentRetention", [providerId, sourceId, externalId]),
    membershipInventoryContext: (args) => call("db.membershipInventoryContext", [args]),
    pruneMembershipInventories: () => call("db.pruneMembershipInventories", []),
    applySnapshotAbsencePlan: (plan, expectedWipeEpoch, cursorRow) =>
      call("db.applySnapshotAbsencePlan", [plan, expectedWipeEpoch, cursorRow]),
    applyReplicaOmissions: (args) => call("db.applyReplicaOmissions", [args]),
    judgeAnalyticsTombstones: (args) => call("db.judgeAnalyticsTombstones", [args]),
    recordAnalyticsPresence: (args) => call("db.recordAnalyticsPresence", [args]),
    recordAnalyticsRestorerOmissions: (args) => call("db.recordAnalyticsRestorerOmissions", [args]),
    recordAnalyticsSweepVerdict: (verdict, now) =>
      call("db.recordAnalyticsSweepVerdict", [verdict, now]),
    reclaimStaleAbsences: (candidates) => call("db.reclaimStaleAbsences", [[...candidates]]),
    sweepDueAbsences: (documentIds, opts) => call("db.sweepDueAbsences", [documentIds, opts]),
    acknowledgeAbsenceCascade: (id, part) => call("db.acknowledgeAbsenceCascade", [id, part]),
    deleteAllBySource: async (sourceId) => {
      await eachSourceItemsStep((after) => call("db.deleteSourceItemsStep", [{ sourceId }, after]));
      return call("db.deleteAllBySource", [sourceId]);
    },
    deleteAllByStream: async (sourceId, streamId) => {
      await eachSourceItemsStep((after) =>
        call("db.deleteSourceItemsStep", [{ sourceId, streamId }, after]),
      );
      return call("db.deleteAllByStream", [sourceId, streamId]);
    },
    deleteAllByProvider: (providerId) => call("db.deleteAllByProvider", [providerId]),
    markSourceStatsDirty: (sourceId) => call("db.markSourceStatsDirty", [sourceId]),
    refreshSourceStatsRow: (sourceId) => call("db.refreshSourceStatsRow", [sourceId]),
    upsertSourceStatsRow: (sourceId, agg) => call("db.upsertSourceStatsRow", [sourceId, agg]),
    beginSyncAttempt: (sourceId, cursorRow) => call("db.beginSyncAttempt", [sourceId, cursorRow]),
    promoteSourceWireContract: (sourceId, version) =>
      call("db.promoteSourceWireContract", [sourceId, version]),
    preparePendingSourcePage: (args) => call("db.preparePendingSourcePage", [args]),
    replaceSourceSyncIssues: (sourceId, deviceId, issues, assessments) =>
      call("db.replaceSourceSyncIssues", [sourceId, deviceId, issues, assessments]),
    acknowledgePendingSourcePage: (args) => call("db.acknowledgePendingSourcePage", [args]),
    abandonPendingSourcePage: (args) => call("db.abandonPendingSourcePage", [args]),
    revokeSyncAttempt: (sourceId, expectedEpoch, cursorRow) =>
      call("db.revokeSyncAttempt", [sourceId, expectedEpoch, cursorRow]),
    resetMemberCursor: (sourceId, deviceId, retainCursor, askedContent) =>
      call("db.resetMemberCursor", [sourceId, deviceId, retainCursor, askedContent]),
    resetSourceCursors: (sourceId, memberRows, asked) =>
      call("db.resetSourceCursors", [sourceId, memberRows, asked]),
    requestContentPass: (sourceId, streamIds, content) =>
      call("db.requestContentPass", [sourceId, streamIds, content]),
    offerContentPass: (streams, content) => call("db.offerContentPass", [streams, content]),
    commitContentPass: (commit) => call("db.commitContentPass", [commit]),
    cancelContentPass: (sourceId, content) => call("db.cancelContentPass", [sourceId, content]),

    setSyncState: (sourceId, cursor, meta, writeEpoch, deviceId) =>
      call("db.setSyncState", [sourceId, cursor, meta, writeEpoch, deviceId]),
    setSourceMeta: (sourceId, meta) => call("db.setSourceMeta", [sourceId, meta]),
    commitSourceFrontier: (page) => call("db.commitSourceFrontier", [page]),
    markSourceFrontier: (sourceId, deviceId, mark, at) =>
      call("db.markSourceFrontier", [sourceId, deviceId, mark, at]),
    upsertWithCursor: (args, canonicalizers) => {
      const registry = canonicalizerRegistryForWrite(canonicalizers);
      return call("db.upsertWithCursor", [
        {
          ...args,
          documents: args.documents
            ? prepareDocumentsForWrite(args.documents, registry)
            : args.documents,
        },
      ]);
    },
    applySourceUrlRecanonicalizationPage: (cursor, mutations) =>
      call("db.applySourceUrlRecanonicalizationPage", [cursor, mutations]),
    finishSourceUrlRecanonicalization: (cursor) =>
      call("db.finishSourceUrlRecanonicalization", [cursor]),
    setSyncError: (sourceId, errorMessage, deviceId, remediation, reporterDeviceId) =>
      call("db.setSyncError", [sourceId, errorMessage, deviceId, remediation, reporterDeviceId]),
    clearSyncError: (sourceId, deviceId) => call("db.clearSyncError", [sourceId, deviceId]),
    recoverReauthReminder: (principal, deviceId, collapsePrefix, now) =>
      call("db.recoverReauthReminder", [principal, deviceId, collapsePrefix, now]),
    reserveReauthReminder: (principal, deviceId, now, cfg, sourceId) =>
      call("db.reserveReauthReminder", [principal, deviceId, now, cfg, sourceId]),
    releaseReauthReminder: (token) => call("db.releaseReauthReminder", [token]),
    commitReauthReminderNotification: (token, now, input) =>
      call("notifications.commitReauthReminder", [token, now, input]),
    replaceMobilePermissionHealth: (input) => call("mobilePermission.replace", [input]),
    reserveMobilePermissionReminder: (sourceId, now, cfg) =>
      call("mobilePermission.reserveReminder", [sourceId, now, cfg]),
    releaseMobilePermissionReminder: (token, episodeId) =>
      call("mobilePermission.releaseReminder", [token, episodeId]),
    commitMobilePermissionReminderNotification: (token, episodeId, now, input) =>
      call("notifications.commitMobilePermissionReminder", [token, episodeId, now, input]),

    findOrCreatePerson: (mention, sourceId, docDate) =>
      call("people.findOrCreatePerson", [mention, sourceId, docDate]),
    resolveDocumentPeople: (docId, people, sourceId, docDate) =>
      call("people.resolveDocumentPeople", [docId, people, sourceId, docDate]),
    backfillManyPeople: (batchSize) => call("people.backfillManyPeople", [batchSize]),
    seedFromContacts: () => call("people.seedFromContacts", []),
    upsertSeedFromContacts: (plan) => call("people.upsertSeedFromContacts", [plan]),
    detectSelfFromSourceIds: (hooks) => call("people.detectSelfFromSourceIds", [hooks]),
    bootstrapSelfFromConfig: (configSelf) => call("people.bootstrapSelfFromConfig", [configSelf]),
    electSelf: (choice) => call("people.electSelf", [choice]),
    mergePeople: (winnerId, loserId) => call("people.mergePeople", [winnerId, loserId]),
    runMergePass: () => call("people.runMergePass", []),
    collapseTransitiveChains: () => call("people.collapseTransitiveChains", []),
    upsertTransitiveCollapse: (rows) => call("people.upsertTransitiveCollapse", [rows]),
    rebuildPeopleFromDocuments: (hooks) => call("people.rebuildPeopleFromDocuments", [hooks]),
    refreshPeopleCounts: () => call("people.refreshPeopleCounts", []),
    upsertPeopleCounts: (rows) => call("people.upsertPeopleCounts", [rows]),
    advancePeopleCountsWatermark: (capturedVersion) =>
      call("people.advanceCountsWatermark", [capturedVersion]),
    zeroPeopleCountsForLosers: () => call("people.zeroPeopleCountsForLosers", []),
    recomputeNamePrimaries: () => call("people.recomputeNamePrimaries", []),
    upsertInteractionScores: (snapshot) => call("people.upsertInteractionScores", [snapshot]),
    markPeopleGraphDirty: () => call("people.markPeopleGraphDirty", []),
    createMergeRule: (input) => call("people.createMergeRule", [input]),
    deleteMergeRule: (ruleId) => call("people.deleteMergeRule", [ruleId]),
    deleteMergeRuleGroup: (groupId) => call("people.deleteMergeRuleGroup", [groupId]),
    upsertAutoDetectedRules: (candidates) => call("people.upsertAutoDetectedRules", [candidates]),
    upsertMergeEquivalences: (snapshot) => call("people.upsertMergeEquivalences", [snapshot]),
    unmergePerson: (personId) => call("people.unmergePerson", [personId]),
    physicalDedupSharedAliases: () => call("people.physicalDedupSharedAliases", []),
    pruneNoreplyAliases: () => call("people.pruneNoreplyAliases", []),
    upgradePlaceholderCanonicalNames: () => call("people.upgradePlaceholderCanonicalNames", []),
    demoteSharedAddresses: (nameThreshold, maxEmails) =>
      call("people.demoteSharedAddresses", [nameThreshold, maxEmails]),
    upsertMergeCandidates: (proposals) => call("people.upsertMergeCandidates", [proposals]),
    acceptMergeCandidate: (input) => call("people.acceptMergeCandidate", [input]),
    denyMergeCandidate: (candidateId) => call("people.denyMergeCandidate", [candidateId]),
    acceptCollapsedMergeCandidates: (ids) => call("people.acceptCollapsedMergeCandidates", [ids]),
    pruneSuppressedMergeCandidates: () => call("people.pruneSuppressedMergeCandidates", []),
    autoApproveHighConfidenceCandidates: () =>
      call("people.autoApproveHighConfidenceCandidates", []),
    applyMergeAdjudication: (input) => call("people.applyMergeAdjudication", [input]),
    reconcilePendingMergeCandidates: (proposals) =>
      call("people.reconcilePendingMergeCandidates", [proposals]),
    upsertTokenLabels: (rows) => call("people.upsertTokenLabels", [rows]),
    mergeCluster: (personIds, opts) => call("people.mergeCluster", [personIds, opts]),

    reconcileUnresolvedLinks: (limit) => call("links.reconcileUnresolvedLinks", [limit]),
    beginLinkDeclarationUpdate: () => call("links.beginDeclarationUpdate", []),
    finishLinkDeclarationUpdate: () => call("links.finishDeclarationUpdate", []),
    upsertLinkResolutions: (batch) => call("links.upsertLinkResolutions", [batch]),
    applyExtractedDates: (entries) => call("db.applyExtractedDates", [entries]),
    applyMentionJudgements: (records, deferrals, answers, decisions = []) =>
      call("db.applyMentionJudgements", [records, deferrals, answers, decisions]),
    requeueStaleMentionJudgements: (rubricVersion, limit) =>
      call("db.requeueStaleMentionJudgements", [rubricVersion, limit]),
    resettleMentionJudgements: (threshold, modelId, limit) =>
      call("db.resettleMentionJudgements", [threshold, modelId, limit]),
    drainPendingEdges: (limit) => call("edges.drainPending", [limit]),
    upsertExtractedLinksBatch: (rows) => call("links.upsertExtractedLinksBatch", [rows]),
    advanceTranscriptionVocabularyRebuild: (settings) =>
      call("vocabulary.advanceRebuild", [settings]),
    applyTranscriptionVocabularyBatch: (docs) => call("vocabulary.applyBatch", [docs]),
    markLinkStatsDirty: () => call("links.markLinkStatsDirty", []),
    upsertLinkStats: (agg) => call("links.upsertLinkStats", [agg]),
    reconcileLinkStatsCounters: () => call("links.reconcileLinkStatsCounters", []),

    upsertSqliteTableStats: (rows) => call("catalog.upsertSqliteTableStats", [[...rows]]),
    refreshPlannerStatistics: () => call("db.refreshPlannerStatistics", []),

    registerOAuthClient: (input) => call("access.oauthClientRegister", [input]),
    upsertOAuthMetadataClient: (input) => call("access.oauthMetadataClientUpsert", [input]),
    createExecutionBinding: (input) => call("access.executionBindingCreate", [input]),
    createAuthorizationRequest: (input) => call("access.authorizationCreate", [input]),
    enqueueAccessAuthorizationNotification: (requestId, deviceIds) =>
      call("access.authorizationNotificationEnqueue", [requestId, deviceIds]),
    decideAuthorizationRequest: (input) => call("access.authorizationDecide", [input]),
    issueAuthorizationCode: (browserHandle) =>
      call("access.authorizationIssueCode", [browserHandle]),
    issueAuthorizationCodeById: (requestId) =>
      call("access.authorizationIssueCodeById", [requestId]),
    exchangeOAuthToken: (input) => call("access.tokenExchange", [input]),
    reissueExecutionDeviceTokens: (input) => call("access.executionTokensReissue", [input]),
    updateAccessGrant: (input) => call("access.grantUpdate", [input]),
    createAccessLevel: (input) => call("access.levelCreate", [input]),
    updateAccessLevel: (input) => call("access.levelUpdate", [input]),
    deleteAccessLevel: (input) => call("access.levelDelete", [input]),
    setAccessConnectionLevel: (input) => call("access.connectionLevelSet", [input]),
    setAccessDeviceLevel: (input) => call("access.deviceLevelSet", [input]),
    renameAccessPrincipal: (input) => call("access.principalRename", [input]),
    setHostIdentityBinding: (input) => call("access.hostIdentityBind", [input]),
    removeHostIdentityBinding: (input) => call("access.hostIdentityUnbind", [input]),
    createHostAgentGrant: (input) => call("access.hostAgentGrantCreate", [input]),
    revokeHostAgentGrant: (input) => call("access.hostAgentGrantRevoke", [input]),
    setHostAgentDefault: (input) => call("access.hostAgentDefaultSet", [input]),
    setHostAgentGrant: (input) => call("access.hostAgentGrantSet", [input]),
    revokeAccessEntity: (input) => call("access.revoke", [input]),
    recordMcpToolInvocationAudit: (input) => call("access.mcpInvocationAudit", [input]),
    touchPrincipalCredentialUsageBatch: (rows) => call("access.credentialUsageTouchBatch", [rows]),
    cleanupExpiredAccessStateBatch: (phase, now, limit, cursor) =>
      call("access.cleanupBatch", [phase, now, limit, cursor]),

    createDevice: (opts) => call("devices.createDevice", [opts]),
    createOrAdoptDevice: (input) => call("devices.createOrAdoptDevice", [input]),
    deleteDevice: (id, options) => call("devices.deleteDevice", [id, options]),
    revokeDevice: (id, pairingFence, expectedImpactFingerprint, revokedBy) =>
      call("devices.revokeDevice", [id, pairingFence, expectedImpactFingerprint, revokedBy]),
    renameDevice: (id, name) => call("devices.renameDevice", [id, name]),
    replaceDeviceForRepair: (oldId, opts) => call("devices.replaceDeviceForRepair", [oldId, opts]),
    updateDeviceCapabilities: (id, caps, protocolVersion) =>
      call("devices.updateDeviceCapabilities", [id, caps, protocolVersion]),
    recordReportedDeviceVersion: (id, version) =>
      call("devices.recordReportedVersion", [id, version]),
    setDeviceUpdateRequest: (id, request) => call("devices.setUpdateRequest", [id, request]),
    beginDeviceDoctorRun: (input) => call("devices.doctorRunBegin", [input]),
    startDeviceDoctorRun: (input) => call("devices.doctorRunStart", [input]),
    requeueDeviceDoctorRun: (input) => call("devices.doctorRunRequeue", [input]),
    failDeviceDoctorRun: (input) => call("devices.doctorRunFail", [input]),
    completeDeviceDoctorRun: (input) => call("devices.doctorRunComplete", [input]),
    updateDeviceSelfInfo: (id, patch) => call("devices.updateDeviceSelfInfo", [id, patch]),
    setDeviceNotificationDeliveryHealth: (id, status, updatedAt) =>
      call("devices.setNotificationDeliveryHealth", [id, status, updatedAt]),
    setDeviceApnsToken: (id, registration) => call("devices.setApnsToken", [id, registration]),
    clearDeviceApnsToken: (id, expected) => call("devices.clearApnsToken", [id, expected]),
    setDeviceFcmToken: (id, registration) => call("devices.setFcmToken", [id, registration]),
    clearDeviceFcmToken: (id, expected) => call("devices.clearFcmToken", [id, expected]),
    setDeviceRelayPushConsent: (id, consent) => call("devices.setRelayPushConsent", [id, consent]),
    withdrawDeviceRelayPushConsent: (id) => call("devices.withdrawRelayPushConsent", [id]),
    setDeviceRelayPushRegistration: (id, registration) =>
      call("devices.setRelayPushRegistration", [id, registration]),
    enqueueNotification: (input) => call("notifications.enqueue", [input]),
    leaseNotificationWakes: (input) => call("notifications.leaseWakes", [input]),
    settleNotificationWake: (input) => call("notifications.settleWake", [input]),
    claimNotification: (input) => call("notifications.claim", [input]),
    confirmNotification: (input) => call("notifications.confirm", [input]),
    cleanupExpiredNotifications: (now) => call("notifications.cleanupExpired", [now]),
    bootstrapSelfFromDevices: () => call("devices.bootstrapSelfFromDevices", []),
    touchDevice: (id) => call("devices.touchDevice", [id]),
    createPairing: (opts) => call("devices.createPairing", [opts]),
    consumePairing: (pairingCode, expectedKind) =>
      call("devices.consumePairing", [pairingCode, expectedKind]),
    redeemDevicePairing: (input) => call("devices.redeemDevicePairing", [input]),
    rotateDeviceToken: (input) => call("devices.rotateDeviceToken", [input]),
    bindDeviceKey: (id, devicePublicKey) => call("devices.bindDeviceKey", [id, devicePublicKey]),
    revokePairing: (pairingCode) => call("devices.revokePairing", [pairingCode]),
    redeemAgentIntegrationPairing: (input) =>
      call("devices.redeemAgentIntegrationPairing", [input]),
    cleanupExpiredPairings: () => call("devices.cleanupExpiredPairings", []),

    createToken: (deviceId, scopes, name, opts) =>
      call("tokens.createToken", [deviceId, scopes, name ?? null, opts ?? {}]),
    validateToken: (rawToken) => call("tokens.validateToken", [rawToken]),
    touchTokenUsage: (tokenId, deviceId) => call("tokens.touchTokenUsage", [tokenId, deviceId]),
    touchTokenUsageBatch: (rows) => call("tokens.touchTokenUsageBatch", [rows]),
    reconcileDeviceTokenScopes: (tokenId, kind) =>
      call("tokens.reconcileDeviceTokenScopes", [tokenId, kind]),
    revokeToken: (id) => call("tokens.revokeToken", [id]),
    ensureBootstrapToken: (configDir) => call("tokens.ensureBootstrapToken", [configDir]),
    createSession: (tokenId, scopes, expiresInMs) =>
      call("tokens.createSession", [tokenId, scopes, expiresInMs]),
    refreshSessionActivity: (sessionId, sessionTtlMs, throttleMs) =>
      call("tokens.refreshSessionActivity", [sessionId, sessionTtlMs, throttleMs]),
    validateSession: (sessionId) => call("tokens.validateSession", [sessionId]),
    purgeExpiredSession: (sessionId) => call("tokens.purgeExpiredSession", [sessionId]),
    deleteSession: (sessionId) => call("tokens.deleteSession", [sessionId]),
    cleanupExpiredSessions: () => call("tokens.cleanupExpiredSessions", []),
    cleanupExpiredTokens: () => call("tokens.cleanupExpiredTokens", []),
    pruneActivityRetentionBatch: (phase, cutoff, limit) =>
      call("activityRetention.pruneBatch", [phase, cutoff, limit]),
    reclaimActivityRetentionPages: (maxPages) => call("activityRetention.reclaimPages", [maxPages]),

    createSource: (opts) => call("sources.createSource", [opts]),
    createSourceWithId: (id, opts) => call("sources.createSourceWithId", [id, opts]),
    updateSource: (id, patch) => call("sources.updateSource", [id, patch]),
    moveSource: (id, patch) => call("sources.moveSource", [id, patch]),
    deleteSource: (id) => call("sources.deleteSource", [id]),
    addSourceMember: (
      id,
      deviceId,
      configOverride,
      memberScopedParams,
      pairingFence,
      allowDetachedRejoin,
    ) =>
      call("sources.addMember", [
        id,
        deviceId,
        configOverride,
        memberScopedParams,
        pairingFence,
        allowDetachedRejoin,
      ]),
    updateSourceForMember: (
      id,
      deviceId,
      patch,
      configOverride,
      memberScopedParams,
      pairingFence,
    ) =>
      call("sources.updateForMember", [
        id,
        deviceId,
        patch,
        configOverride,
        memberScopedParams,
        pairingFence,
      ]),
    updateSourceMemberConfigOverride: (
      id,
      deviceId,
      configOverride,
      memberScopedParams,
      pairingFence,
      expectedRevision,
    ) =>
      call("sources.updateMemberConfig", [
        id,
        deviceId,
        configOverride,
        memberScopedParams,
        pairingFence,
        expectedRevision,
      ]),
    removeSourceMember: (id, deviceId, pairingFence) =>
      call("sources.removeMember", [id, deviceId, pairingFence]),
    prepareSourceModeTransition: (
      id,
      toMode,
      expectedOwnerDeviceId,
      memberScopedParams,
      replicaVersionPolicy,
      pairingFence,
      contractAuthorityDeviceId,
    ) =>
      call("sources.prepareModeTransition", [
        id,
        toMode,
        expectedOwnerDeviceId,
        memberScopedParams,
        replicaVersionPolicy,
        pairingFence,
        contractAuthorityDeviceId,
      ]),
    adoptSourceModeTransitionBatch: (id) => call("sources.adoptModeTransitionBatch", [id]),
    finalizeSourceModeTransition: (id) => call("sources.finalizeModeTransition", [id]),
    recordSourceModeTransitionFailure: (id, message) =>
      call("sources.failModeTransition", [id, message]),
    recordSourceModeTransitionPublicationFailure: (id, message) =>
      call("sources.failModeTransitionPublication", [id, message]),
    completeSourceModeTransitionPublication: (id) =>
      call("sources.completeModeTransitionPublication", [id]),
    recordSourceStreamCleanupFailure: (job, message) =>
      call("sources.failStreamCleanup", [job, message]),
    completeSourceStreamCleanup: (job) => call("sources.completeStreamCleanup", [job]),
    removeSource: (id, pairingFence, expectedRevision) =>
      call("sources.removeSource", [id, pairingFence, expectedRevision]),
    markSourceRemoved: (id, opts) => call("sources.markSourceRemoved", [id, opts]),
    markSourceCleanupDone: (id) => call("sources.markSourceCleanupDone", [id]),
    clearSourceRemoved: (id) => call("sources.clearSourceRemoved", [id]),
    clearRemovedSourcesHostedBy: (deviceId, sourceTypes) =>
      call("sources.clearRemovedSourcesHostedBy", [deviceId, [...sourceTypes]]),
    upsertSourceDocumentProfiles: (entries, publishedAt) =>
      call("sources.upsertDocumentProfiles", [entries, publishedAt]),
    completeFilterIndexQueue: (entries) =>
      call("documents.completeFilterIndexQueue", [[...entries]]),
    stageFilterListPart: (args) => call("filterLists.stagePart", [args]),
    deleteFilterLists: (sourceId, deviceId) => call("filterLists.delete", [sourceId, deviceId]),
    sweepFilterListRows: (cursor, limit) => call("filterLists.sweep", [cursor, limit]),
    applyFilterValueWork: (work) => call("filterValues.apply", [work]),
    applyFilterNameWork: (work) => call("filterValues.applyNames", [work]),
    advanceFilterValuePasses: (limit) => call("filterValues.advancePasses", [limit]),
    mergeFilterPostings: async (level) => {
      await call("filterValues.mergePostings", [level]);
    },

    enqueueCognitionRun: (input, now) => call("cognition.enqueue", [input, now]),
    claimDueCognitionRuns: (opts) => call("cognition.claimDue", [opts]),
    finalizeCognitionRun: (input) => call("cognition.finalize", [input]),
    recordSettledCognitionRun: (input) => call("cognition.recordSettledRun", [input]),
    pullForwardCognitionRuns: (entries, activeDerivationStageIds) =>
      call("cognition.pullForward", [entries, activeDerivationStageIds]),
    cancelPendingCognitionRuns: (dedupeKeys) => call("cognition.cancelPending", [dedupeKeys]),
    retractUnclaimedCognitionRuns: (dedupeKeys) => call("cognition.retractUnclaimed", [dedupeKeys]),
    cancelScheduledRunsForLoop: (loopId) => call("cognition.cancelScheduledForLoop", [loopId]),
    setCognitionEngineState: (key, value) => call("cognition.engineStateSet", [key, value]),
    markAnnotationsRecheckQueued: (store, ids, now) =>
      call("cognition.markAnnotationsRecheckQueued", [store, [...ids], now]),
    addToCognitionEngineCounter: (key, delta) => call("cognition.engineCounterAdd", [key, delta]),
    recordLiveVoiceUsage: (input) => call("live.recordVoiceUsage", [input]),
    recordCognitionSpend: (day, mechanism, modelId, usage, opts) =>
      call("cognition.recordCognitionSpend", [day, mechanism, modelId, usage, opts]),
    setDocumentCaption: (caption) => call("captions.set", [caption]),
    hideReplacedCaptions: (pictures) => call("captions.hideReplaced", [[...pictures]]),
    touchDocumentCaptions: (after, limit) => call("captions.touch", [after, limit]),
    setSamePictureLinks: (entries) => call("links.setSamePicture", [[...entries]]),
    recordCognitionDecision: (record) => call("cognition.recordDecision", [record]),
    createOpenLoop: (input, dependencies, now) =>
      call("cognition.openLoopCreate", [input, dependencies, now]),
    updateOpenLoop: (id, input, dependencies, now) =>
      call("cognition.openLoopUpdate", [id, input, dependencies, now]),
    rewriteOpenLoopPeople: (id, actors, involved) =>
      call("cognition.openLoopRewritePeople", [id, actors, involved]),
    appendOpenLoopLedger: (loopId, entry, now) =>
      call("cognition.openLoopLedgerAppend", [loopId, entry, now]),
    deleteOpenLoop: (id, now) => call("cognition.openLoopDelete", [id, now]),
    createDocAnnotation: (input, now) => call("cognition.annotationCreate", [input, now]),
    createDocAnnotationSuperseding: (input, supersedesId, now) =>
      call("cognition.annotationCreateSuperseding", [input, supersedesId, now]),
    supersedeDocAnnotationBy: (id, supersededById, now) =>
      call("cognition.annotationSupersede", [id, supersededById, now]),
    updateDocAnnotation: (id, patch, now) => call("cognition.annotationUpdate", [id, patch, now]),
    deleteDocAnnotation: (id, now) => call("cognition.annotationDelete", [id, now]),
    invalidateAnnotationsForDoc: (docId, now) =>
      call("cognition.annotationInvalidate", [docId, now]),
    createPersonAnnotation: (input, now, budget) =>
      call("cognition.personAnnotationCreate", [input, now, budget]),
    createPersonAnnotationSuperseding: (input, supersedesId, now, budget) =>
      call("cognition.personAnnotationCreateSuperseding", [input, supersedesId, now, budget]),
    supersedePersonAnnotationBy: (id, supersededById, now, budget) =>
      call("cognition.personAnnotationSupersede", [id, supersededById, now, budget]),
    revisePersonAnnotation: (id, patch, now, budget) =>
      call("cognition.personAnnotationRevise", [id, patch, now, budget]),
    retractPersonAnnotation: (id, now, budget) =>
      call("cognition.personAnnotationRetract", [id, now, budget]),
    invalidatePersonAnnotationsForDoc: (docId, now) =>
      call("cognition.personAnnotationInvalidate", [docId, now]),
    markConversationSeen: (conversationId) =>
      call("conversationReadState.markSeen", [conversationId]),
    recordConversationAgentContent: (conversationId, now) =>
      call("conversationReadState.agentContentArrived", [conversationId, now]),
    forgetConversationReadState: (conversationIds) =>
      call("conversationReadState.forget", [conversationIds]),
    initializeLabFlags: (flags) => call("lab.initialize", [flags]),
    setLabFlag: (id, enabled) => call("lab.set", [id, enabled]),
    createDevAnnotation: (input, now) => call("devAnnotations.create", [input, now]),
    resolveDevAnnotation: (id, now, resolvedNote) =>
      call("devAnnotations.resolve", [id, now, resolvedNote]),
    deleteDevAnnotation: (id) => call("devAnnotations.delete", [id]),
    beginAnswerTask: (input) => call("privacy.answerBegin", [input]),
    completeAnswerTask: (input) => call("privacy.answerComplete", [input]),
    failAnswerTask: (taskId, ownerId, now, failure) =>
      call("privacy.answerFail", [taskId, ownerId, now, failure]),
    resolvePrivacyApproval: (input) => call("privacy.approvalResolve", [input]),
    expirePrivacyApprovals: (now) => call("privacy.approvalsExpire", [now]),
    recoverInterruptedAnswerTasks: (now) => call("privacy.answersRecover", [now]),
    appendAnswerAuditEvents: (inputs) => call("privacy.auditAppend", [inputs]),
    appendDirectAuditEvent: (input) => call("privacy.directAuditAppend", [input]),
    deleteDirectAuditSession: (sessionId) => call("privacy.directSessionDelete", [sessionId]),
    recordAnswerEgress: (input) => call("privacy.egressRecord", [input]),
    deletePrivacyConversation: (input) => call("privacy.conversationDelete", [input]),
    commitPrivacyPolicy: (input) => call("privacy.policyCommit", [input]),
    deletePrivacyPolicyFamily: (familyId, now) => call("privacy.policyDelete", [familyId, now]),
    renamePrivacyPolicyFamily: (familyId, name, now) =>
      call("privacy.policyRename", [familyId, name, now]),
    markPrivacyPolicyMirrorSynced: (generation, digest) =>
      call("privacy.policyMirrorSynced", [generation, digest]),
    claimAnswerCompletionDeliveries: (input) => call("privacy.completionsClaim", [input]),
    authorizeAnswerCompletionDelivery: (input) => call("privacy.completionAuthorize", [input]),
    settleAnswerCompletionDelivery: (input) => call("privacy.completionSettle", [input]),
    createSubscription: (input) => call("subscriptions.create", [input]),
    setSubscriptionStatus: (input) => call("subscriptions.setStatus", [input]),
    resolveSubscriptionApproval: (input) => call("subscriptions.resolveApproval", [input]),
    recordSubscriptionPrivacyReview: (input) => call("subscriptions.privacyReviewRecord", [input]),
    revokeSubscription: (input) => call("subscriptions.revoke", [input]),
    purgeSubscription: (input) => call("subscriptions.purge", [input]),
    fireSubscription: (input) => call("subscriptions.fire", [input]),
    claimSubscriptionDeliveries: (input) => call("subscriptions.deliveriesClaim", [input]),
    authorizeSubscriptionDeliveryCommit: (input) =>
      call("subscriptions.deliveryCommitAuthorize", [input]),
    settleSubscriptionDelivery: (input) => call("subscriptions.deliverySettle", [input]),
    issueSubscriptionFiringAnswerAuthority: (input) =>
      call("subscriptions.answerAuthorityIssue", [input]),
    issueSubscriptionFiringOutcomeAuthority: (input) =>
      call("subscriptions.outcomeAuthorityIssue", [input]),
    recordSubscriptionFiringOutcome: (input) => call("subscriptions.outcomeRecord", [input]),
    useSubscriptionFiringAnswerAuthority: (input) =>
      call("subscriptions.answerAuthorityUse", [input]),
    finalizeSubscriptionCompletionEgress: (input) =>
      call("subscriptions.completionEgressFinalize", [input]),
    finalizeSubscriptionFiringAnswerEgress: (input) =>
      call("subscriptions.answerEgressFinalize", [input]),
    expireSubscriptions: (now) => call("subscriptions.expire", [now]),
    retireConnectionSubscriptions: (input) => call("subscriptions.retireConnections", [input]),
    finalizeConnectionFiringAnswerEgress: (input) =>
      call("subscriptions.connectionAnswerEgressFinalize", [input]),
    subscribeWebhook: (input) => call("mcpEvents.subscribe", [input]),
    unsubscribeWebhook: (input) => call("mcpEvents.unsubscribe", [input]),
    setConnectionHook: (input) => call("mcpEvents.setConnectionHook", [input]),
    removeConnectionHook: (input) => call("mcpEvents.removeConnectionHook", [input]),
    setWatchHook: (input) => call("mcpEvents.setWatchHook", [input]),
    proposeWatchHook: (input) => call("mcpEvents.proposeWatchHook", [input]),
    confirmWatchHook: (input) => call("mcpEvents.confirmWatchHook", [input]),
    removeWatchHook: (input) => call("mcpEvents.removeWatchHook", [input]),
    saveWatchInstructions: (input) => call("watchInstructions.save", [input]),
    requestWatchInstructionsChange: (input) => call("watchInstructions.requestChange", [input]),
    decideWatchInstructionsChange: (input) => call("watchInstructions.decide", [input]),
    removeWatchInstructions: (input) => call("watchInstructions.remove", [input]),
    claimWebhookDeliveries: (input) => call("mcpEvents.claim", [input]),
    settleWebhookDelivery: (input) => call("mcpEvents.settle", [input]),
    pruneMcpEvents: (input) => call("mcpEvents.prune", [input]),
    markWatchApprovalNotificationReady: (input) =>
      call("subscriptions.markApprovalNotificationReady", [input]),
    removeWatchCompileEstimate: (input) => call("mcpEvents.removeCompileEstimate", [input]),
    recordWatchLifecycle: (input) => call("mcpEvents.watchLifecycle", [input]),
    issueMcpEventTicket: (input) => call("mcpEvents.issueTicket", [input]),
    revokeMcpEventTickets: (input) => call("mcpEvents.revokeTickets", [input]),
    openMcpEventStream: (input) => call("mcpEvents.openStream", [input]),
    closeMcpEventStream: (input) => call("mcpEvents.closeStream", [input]),
    closeAllMcpEventStreams: (now) => call("mcpEvents.closeAllStreams", [now]),
    recordMcpStreamDeliveries: (input) => call("mcpEvents.recordStreamDeliveries", [input]),
    recordMcpEventPoll: (input) => call("mcpEvents.recordPoll", [input]),
    claimFiringFollowUps: (input) => call("subscriptions.claimFiringFollowUps", [input]),
    recordFiringOwnerTold: (input) => call("subscriptions.recordFiringOwnerTold", [input]),
    reconcileSubscriptionsPolicy: (policyRevision, reconciledAt) =>
      call("subscriptions.reconcilePolicy", [policyRevision, reconciledAt]),
    markDocsBootstrapProcessed: (docIds, nowIso) =>
      call("cognition.bootstrapMarkProcessed", [docIds, nowIso]),
    readmitFailedBootstrapDoc: (docId) => call("cognition.bootstrapReadmitFailed", [docId]),
    recordCognitionCoverage: (deltas, now) => call("cognition.coverageRecord", [deltas, now]),
    recordSweepTally: (delta, now) => call("cognition.sweepTallyRecord", [delta, now]),
    retractOrphanCognitionCoverage: () => call("cognition.coverageRetractOrphans", []),
    createTemporalAnnotation: (input, now) => call("temporalAnnotations.create", [input, now]),
    updateTemporalAnnotation: (id, patch, now) =>
      call("temporalAnnotations.update", [id, patch, now]),
    invalidateTemporalAnnotation: (id, now) => call("temporalAnnotations.invalidate", [id, now]),
    invalidateTemporalAnnotationsForDoc: (docId, now) =>
      call("temporalAnnotations.invalidateForDoc", [docId, now]),
    markTemporalAnnotationsRefilePresented: async (ids, runId) => {
      await call("temporalAnnotations.refilePresented", [ids, runId]);
    },
    relinkTemporalAnnotationProjections: (moves) =>
      call("temporalAnnotations.relinkProjections", [[...moves]]),
    reviewBrainArtifactsForDeletedDocs: (deletedDocIds) =>
      call("cognition.sourceDeletionReview", [deletedDocIds]),
    createObservation: (input, dependencies, now) =>
      call("cognition.observationCreate", [input, dependencies, now]),
    transitionObservation: (id, transition, now) =>
      call("cognition.observationTransition", [id, transition, now]),
    recordObservationScores: (id, scores, now) =>
      call("cognition.observationScores", [id, scores, now]),
    recordObservationClaims: (id, claims, now) =>
      call("cognition.observationClaims", [id, claims, now]),
    expireObservations: (now) => call("cognition.observationExpire", [now]),
    dropObservationsForResolvedLoop: (loopId, now) =>
      call("cognition.observationDropForLoop", [loopId, now]),
    setObservationUserAction: (id, userAction, now) =>
      call("cognition.observationUserAction", [id, userAction, now]),
    applyTaskCommand: (command, now, opts) => call("cognition.taskCommand", [command, now, opts]),
    recordInterestSignal: (signal, supersede) => call("interest.record", [signal, supersede]),
    supersedeInterestSignals: (by, now) => call("interest.supersede", [by, now]),
    setInterestSignalEmbedding: (id, embedding, now) =>
      call("interest.embedding", [id, embedding, now]),
    resetInterestEmbeddingsNotFrom: (model) => call("interest.resetEmbeddings", [model]),
    setBriefItemReaction: (input, now) => call("interest.reaction", [input, now]),
    enqueueNewNotes: (now) => call("noteAgent.enqueue", [now]),
    skipNewNotes: (now) => call("noteAgent.skip", [now]),
    clearMorningBriefMessageItems: (messageId) =>
      call("cognition.morningBriefItemsClear", [messageId]),
    claimDueNote: (now) => call("noteAgent.claim", [now]),
    reserveNoteHandoff: (input) => call("noteAgent.handoffReserve", [input]),
    claimNoteHandoff: (now) => call("noteAgent.handoffClaim", [now]),
    completeNoteHandoff: (input, now) => call("noteAgent.handoffComplete", [input, now]),
    cancelNoteHandoff: (id) => call("noteAgent.handoffCancel", [id]),
    admitNoteMutation: (...args) => call("noteAgent.admitMutation", args),
    settleNoteMutation: (...args) => call("noteAgent.settleMutation", args),
    finishNoteRun: (entryId, attempt, outcome, now) =>
      call("noteAgent.finish", [entryId, attempt, outcome, now]),
    proposeTaskChange: (loopId, proposal, now) =>
      call("cognition.taskPropose", [loopId, proposal, now]),
    autoApplyTaskChange: (loopId, change, now) =>
      call("cognition.taskAutoApply", [loopId, change, now]),
    withdrawTaskProposal: (loopId, proposedAt) =>
      call("cognition.taskProposalWithdraw", [loopId, proposedAt]),
    pruneClosedObservations: (olderThan, now) =>
      call("cognition.observationPrune", [olderThan, now]),
    replaceMorningBriefItems: (day, runId, observationIds) =>
      call("cognition.morningBriefItems", [day, runId, observationIds]),
    prepareMorningDelivery: (input, now) => call("cognition.morningDelivery", [input, now]),
    markMorningBriefSent: (input, now) => call("cognition.morningBriefSent", [input, now]),
    writeCognitionNotes: (content, opts) => call("cognition.notesWrite", [content, opts]),
    appendCognitionNotes: (text, opts) => call("cognition.notesAppend", [text, opts]),
    editCognitionNotes: (oldText, newText, opts) =>
      call("cognition.notesEdit", [oldText, newText, opts]),
    wipeCognitionNotes: (now) => call("cognition.notesWipe", [now]),

    upsertConversationDocument: (doc, projection, citations) =>
      call("omnesisChat.upsertConversationDocument", [doc, projection, citations]),
    upsertConversationCitations: (sourceDocId, citations, projection) =>
      call("omnesisChat.upsertConversationCitations", [sourceDocId, citations, projection]),

    writeShare: (change) => call("notes.share", [change]),
    appendNoteEntry: (entry, audit, browserAuthority) =>
      call("notes.appendEntry", [entry, audit, browserAuthority]),
    updateNoteEntry: (id, text, now, authority) =>
      call("notes.updateEntry", [id, text, now, authority]),
    updateBrowserNoteEntry: (input) => call("notes.updateBrowserEntry", [input]),
    deleteNoteEntry: (id) => call("notes.deleteEntry", [id]),
    applyNoteEntryTranscript: (id, expected, text, now) =>
      call("notes.applyTranscript", [id, expected, text, now]),
    enqueueVoiceNote: (row) => call("voiceNotes.enqueue", [row]),
    rescheduleVoiceNote: (noteId, attempts, nextAttemptAt) =>
      call("voiceNotes.reschedule", [noteId, attempts, nextAttemptAt]),
    deleteVoiceNote: (noteId) => call("voiceNotes.delete", [noteId]),
    createRecordingSession: (session) => call("recordings.createSession", [session]),
    insertRecordingChunk: (chunk) => call("recordings.insertChunk", [chunk]),
    finishRecordingSession: (id, chunkCount, endedAt, now) =>
      call("recordings.finishSession", [id, chunkCount, endedAt, now]),
    abandonRecordingSession: (id, now) => call("recordings.abandonSession", [id, now]),
    rescheduleRecordingChunk: (sessionId, seq, attempts, nextAttemptAt) =>
      call("recordings.rescheduleChunk", [sessionId, seq, attempts, nextAttemptAt]),
    settleRecordingChunk: (sessionId, seq, outcome, settling) =>
      call("recordings.settleChunk", [sessionId, seq, outcome, settling]),
    purgeRecordingAudio: (settledBefore) => call("recordings.purgeAudio", [settledBefore]),
    setRecordingTitle: (id, title) => call("recordings.setTitle", [id, title]),
    dismissRecordingSuggestion: (sessionId, key, dismissedAt) =>
      call("recordings.dismissSuggestion", [sessionId, key, dismissedAt]),
    markRecordingSessionProjected: (id, revision) =>
      call("recordings.markProjected", [id, revision]),
    assignRecordingVoices: (sessionId, chunks, matches) =>
      call("recordings.assignVoices", [sessionId, chunks, matches ?? []]),
    setRecordingVoiceProfile: (profile) => call("recordings.setVoiceProfile", [profile]),
    deleteRecordingVoiceProfile: (scope) => call("recordings.deleteVoiceProfile", [scope]),
    setRecordingKnownVoice: (voice) => call("recordings.setKnownVoice", [voice]),
    deleteRecordingKnownVoices: (id) =>
      call("recordings.deleteKnownVoices", id === undefined ? [] : [id]),
    closeRecordingConversations: (sessionId, spans, closedAt) =>
      call("recordings.closeConversations", [sessionId, spans, closedAt]),
    setRecordingConversationTitle: (sessionId, n, title) =>
      call("recordings.setConversationTitle", [sessionId, n, title]),
    markRecordingConversationProjected: (sessionId, n, contentHash) =>
      call("recordings.markConversationProjected", [sessionId, n, contentHash]),
    setRecordingSpeaker: (sessionId, speaker, mapping) =>
      call("recordings.setSpeaker", [sessionId, speaker, mapping]),
    addRecordingParticipant: (sessionId, participant, addedAt) =>
      call("recordings.addParticipant", [sessionId, participant, addedAt]),
    removeRecordingParticipant: (sessionId, key) =>
      call("recordings.removeParticipant", [sessionId, key]),
    deleteRecordingSession: (id) => call("recordings.deleteSession", [id]),
    addRecordingMark: (mark) => call("recordings.addMark", [mark]),

    appendAgentMessage: (message) => call("agentMessages.appendMessage", [message]),

    enqueueNearDupInbox: (docIds, reason) => call("nearDup.enqueueInbox", [docIds, reason]),
    applyNearDupBatch: (batch) => call("nearDup.applyBatch", [batch]),
    applyNearDupDfFromStaging: (input) => call("nearDup.applyDfFromStaging", [input]),
    bumpNearDupAlgo: (config) => call("nearDup.bumpAlgo", [config]),
    nearDupAlgoSweepStep: (config) => call("nearDup.algoSweepStep", [config]),
    nearDupGenerationSweepStep: (config) => call("nearDup.generationSweepStep", [config]),
    markNearDupDfDirty: () => call("nearDup.markDfDirty", []),
  };
  gateCalls.set(gate, call);
  return gate;
}

/**
 * Sync-in-Promise adapter for tests. Runs each write directly against
 * the passed db handle. Don't use in production — bypasses the single-
 * writer invariant.
 */
export function directWriteGate(db: Db): WriteGate {
  const gate: WriteGate = {
    ...directKnowledgeGate(db),
    upsertDocuments: async (
      docs,
      canonicalizers,
      writeEpochs,
      cursorRows,
      streams,
      replicaVersionPolicies,
    ) => {
      const registry = canonicalizerRegistryForWrite(canonicalizers);
      const result = upsertDocuments(db, prepareDocumentsForWrite(docs, registry), {
        writeEpochs,
        cursorRows,
        streams,
        replicaVersionPolicies,
      });
      return {
        rejectedSourceIds: result.rejectedSourceIds,
        ignoredReplicaDocuments: result.ignoredReplicaDocuments,
        suppressedDocuments: result.suppressedDocuments,
        ...(result.stalePartCascades ? { stalePartCascades: result.stalePartCascades } : {}),
        ...(result.itemDeclarationChanges
          ? { itemDeclarationChanges: result.itemDeclarationChanges }
          : {}),
      };
    },
    deleteDocuments: async (
      providerId,
      sourceId,
      externalIds,
      expectedWipeEpoch,
      cursorRow,
      streamId,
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
    deleteDocumentForUser: async (providerId, sourceId, externalId, streamId, tombstone) =>
      deleteDocumentForUser(
        db,
        providerId,
        sourceId,
        externalId,
        streamId ?? "",
        tombstone ?? true,
      ),
    reconcileStorageRetentionBindings: async (input) =>
      reconcileStorageRetentionBindings(db, input),
    bindStorageRetentionPolicy: async (input) => bindStorageRetentionPolicy(db, input),
    startHistoryCleanupJob: async (input) => startHistoryCleanupJob(db, input),
    updateHistoryCleanupJob: async (input) => updateHistoryCleanupJob(db, input),
    cancelHistoryCleanupJob: async (input) => cancelHistoryCleanupJob(db, input),
    startStorageTrimJob: async (input) => startStorageTrimJob(db, input),
    applyStorageTrimPage: async (input) => applyStorageTrimPage(db, input),
    failStorageTrimJob: async (input) => failStorageTrimJob(db, input),
    deleteDocumentForRetention: async (providerId, sourceId, externalId) =>
      deleteDocumentForRetention(db, providerId, sourceId, externalId),
    completeDocumentRetention: async (providerId, sourceId, externalId) =>
      completeDocumentRetention(db, providerId, sourceId, externalId),
    membershipInventoryContext: async (args) =>
      db.transaction(() => membershipInventoryContext(db, args))(),
    pruneMembershipInventories: async () => pruneMembershipInventories(db),
    applySnapshotAbsencePlan: async (plan, expectedWipeEpoch, cursorRow) =>
      applySnapshotAbsencePlan(db, plan, expectedWipeEpoch, cursorRow ?? ""),
    applyReplicaOmissions: async (args) => applyReplicaOmissions(db, args),
    judgeAnalyticsTombstones: async (args) => judgeAnalyticsTombstones(db, args),
    recordAnalyticsPresence: async (args) => {
      recordAnalyticsPresence(db, args);
    },
    recordAnalyticsRestorerOmissions: async (args) => recordAnalyticsRestorerOmissions(db, args),
    recordAnalyticsSweepVerdict: async (verdict, now) => {
      recordAnalyticsSweepVerdict(db, verdict, now);
    },
    reclaimStaleAbsences: async (candidates) => reclaimStaleAbsences(db, candidates),
    sweepDueAbsences: async (documentIds, opts) =>
      sweepDueAbsences(db, documentIds, {
        ...opts,
        deleteDocumentsByIds: deleteWholeDocumentsByIds,
      }),
    acknowledgeAbsenceCascade: async (id, part) => acknowledgeAbsenceCascade(db, id, part),
    deleteAllBySource: async (sourceId) => {
      await eachSourceItemsStep(async (after) => deleteSourceItemsStep(db, { sourceId }, after));
      return deleteAllBySource(db, sourceId);
    },
    deleteAllByStream: async (sourceId, streamId) => {
      await eachSourceItemsStep(async (after) =>
        deleteSourceItemsStep(db, { sourceId, streamId }, after),
      );
      return deleteAllByStream(db, sourceId, streamId);
    },
    deleteAllByProvider: async (providerId) => deleteAllByProvider(db, providerId),
    markSourceStatsDirty: async (sourceId) => markSourceStatsDirty(db, sourceId),
    refreshSourceStatsRow: async (sourceId) => refreshSourceStatsRow(db, sourceId),
    upsertSourceStatsRow: async (sourceId, agg) => upsertSourceStatsRow(db, sourceId, agg),
    beginSyncAttempt: async (sourceId, cursorRow) =>
      beginSyncAttempt(db, sourceId, cursorRow ?? ""),
    promoteSourceWireContract: async (sourceId, version) => {
      promoteSourceWireContract(db, sourceId, version);
    },
    preparePendingSourcePage: async (args) => preparePendingSourcePage(db, args),
    replaceSourceSyncIssues: async (sourceId, deviceId, issues, assessments) =>
      replaceSourceSyncIssues(db, sourceId, deviceId, issues, undefined, assessments),
    acknowledgePendingSourcePage: async (args) => acknowledgePendingSourcePage(db, args),
    abandonPendingSourcePage: async (args) => abandonPendingSourcePage(db, args),
    revokeSyncAttempt: async (sourceId, expectedEpoch, cursorRow) =>
      revokeSyncAttempt(db, sourceId, expectedEpoch, cursorRow ?? ""),
    resetMemberCursor: async (sourceId, deviceId, retainCursor, askedContent) => {
      resetMemberCursor(db, sourceId, deviceId, retainCursor, askedContent);
    },
    resetSourceCursors: async (sourceId, memberRows, asked) => {
      resetSourceCursors(db, sourceId, memberRows, asked);
    },
    requestContentPass: async (sourceId, streamIds, content) =>
      requestContentPass(db, sourceId, streamIds, content),
    offerContentPass: async (streams, content) => offerContentPass(db, streams, content),
    commitContentPass: async (commit) => commitContentPass(db, commit),
    cancelContentPass: async (sourceId, content) => cancelContentPass(db, sourceId, content),

    setSyncState: async (sourceId, cursor, meta, writeEpoch, deviceId) =>
      setSyncState(db, sourceId, cursor, meta, undefined, false, writeEpoch, deviceId ?? ""),
    setSourceMeta: async (sourceId, meta) => {
      setSourceMeta(db, sourceId, meta);
    },
    commitSourceFrontier: async (page) => commitSourceFrontier(db, page),
    markSourceFrontier: async (sourceId, deviceId, mark, at) =>
      markSourceFrontier(db, sourceId, deviceId, mark, at),
    upsertWithCursor: async (args, canonicalizers) => {
      const registry = canonicalizerRegistryForWrite(canonicalizers);
      return upsertWithCursor(db, {
        ...args,
        documents: args.documents
          ? prepareDocumentsForWrite(args.documents, registry)
          : args.documents,
      });
    },
    applySourceUrlRecanonicalizationPage: async (cursor, mutations) =>
      writerHandlers["db.applySourceUrlRecanonicalizationPage"](db, cursor, mutations),
    finishSourceUrlRecanonicalization: async (cursor) =>
      writerHandlers["db.finishSourceUrlRecanonicalization"](db, cursor),
    setSyncError: async (sourceId, errorMessage, deviceId, remediation, reporterDeviceId) => {
      setSyncError(db, sourceId, errorMessage, deviceId ?? "", remediation, reporterDeviceId);
    },
    clearSyncError: async (sourceId, deviceId) => {
      clearSyncError(db, sourceId, deviceId);
    },
    recoverReauthReminder: async (principal, deviceId, collapsePrefix, now) =>
      db
        .transaction(() => {
          clearReauthReminder(db, principal, deviceId);
          return supersedeNotificationsByCollapseIdPrefix(db, collapsePrefix, now);
        })
        .immediate(),
    reserveReauthReminder: async (principal, deviceId, now, cfg, sourceId) =>
      reserveActiveReauthReminder(
        db,
        principal,
        deviceId,
        now,
        cfg.reservationTtlMs,
        (existing) => isReminderDue(existing, now, cfg),
        sourceId,
      ),
    releaseReauthReminder: async (token) => releaseReauthReminder(db, token),
    commitReauthReminderNotification: async (token, now, input) =>
      commitReauthReminderNotification(db, token, now, input),
    replaceMobilePermissionHealth: async (input) => replaceOwnedMobilePermissionHealth(db, input),
    reserveMobilePermissionReminder: async (sourceId, now, cfg) =>
      reserveMobilePermissionReminder(db, sourceId, now, cfg),
    releaseMobilePermissionReminder: async (token, episodeId) =>
      releaseMobilePermissionReminder(db, token, episodeId),
    commitMobilePermissionReminderNotification: async (token, episodeId, now, input) =>
      commitMobilePermissionReminderNotification(db, token, episodeId, now, input),

    findOrCreatePerson: async (mention, sourceId, docDate) =>
      findOrCreatePerson(db, mention, sourceId, docDate),
    resolveDocumentPeople: async (docId, people, sourceId, docDate) =>
      resolveDocumentPeople(db, docId, people, sourceId, docDate),
    backfillManyPeople: async (batchSize) => backfillManyPeople(db, batchSize),
    seedFromContacts: async () => seedFromContacts(db),
    upsertSeedFromContacts: async (plan) => upsertSeedFromContacts(db, plan),
    detectSelfFromSourceIds: async (hooks) => detectSelfFromSourceIds(db, hooks),
    bootstrapSelfFromConfig: async (configSelf) => reconcileSelfFromConfig(db, configSelf),
    electSelf: async (choice) => electSelf(db, choice),
    mergePeople: async (winnerId, loserId) => {
      mergePeople(db, winnerId, loserId);
    },
    runMergePass: async () => runMergePass(db),
    collapseTransitiveChains: async () => collapseTransitiveChains(db),
    upsertTransitiveCollapse: async (rows) => upsertTransitiveCollapse(db, rows),
    rebuildPeopleFromDocuments: async (hooks) => {
      rebuildPeopleFromDocuments(db, hooks);
    },
    refreshPeopleCounts: async () => {
      refreshPeopleCounts(db);
    },
    upsertPeopleCounts: async (rows) => upsertPeopleCounts(db, rows),
    advancePeopleCountsWatermark: async (capturedVersion) => {
      advanceOccWatermark(db, { job: "people_counts", capturedVersion });
    },
    zeroPeopleCountsForLosers: async () => zeroPeopleCountsForLosers(db),
    recomputeNamePrimaries: async () => recomputeNamePrimaries(db),
    upsertInteractionScores: async (snapshot) => upsertInteractionScores(db, snapshot),
    markPeopleGraphDirty: async () => {
      markPeopleGraphDirty(db);
    },
    createMergeRule: async (input) => createMergeRule(db, input),
    deleteMergeRule: async (ruleId) => deleteMergeRule(db, ruleId),
    deleteMergeRuleGroup: async (groupId) => deleteMergeRuleGroup(db, groupId),
    upsertAutoDetectedRules: async (candidates) => upsertAutoDetectedRules(db, candidates),
    upsertMergeEquivalences: async (snapshot) => upsertMergeEquivalences(db, snapshot),
    unmergePerson: async (personId) => {
      unmergePerson(db, personId);
    },
    physicalDedupSharedAliases: async () => {
      // Direct-handle path: no token, so the dedup runs to completion in one
      // call. Return just the counts (drop the yield-continuation fields).
      const r = physicalDedupSharedAliases(db);
      return { clustersProcessed: r.clustersProcessed, peopleMerged: r.peopleMerged };
    },
    pruneNoreplyAliases: async () => pruneNoreplyAliases(db),
    upgradePlaceholderCanonicalNames: async () => upgradePlaceholderCanonicalNames(db),
    demoteSharedAddresses: async (nameThreshold, maxEmails) =>
      demoteSharedAddresses(db, nameThreshold, maxEmails),
    upsertMergeCandidates: async (proposals) => upsertMergeCandidates(db, proposals),
    acceptMergeCandidate: async (input) => acceptMergeCandidate(db, input),
    denyMergeCandidate: async (candidateId) => denyMergeCandidate(db, candidateId),
    acceptCollapsedMergeCandidates: async (ids) => ({
      swept: acceptCollapsedMergeCandidates(db, ids).swept,
    }),
    pruneSuppressedMergeCandidates: async () => pruneSuppressedMergeCandidates(db),
    autoApproveHighConfidenceCandidates: async () => autoApproveHighConfidenceCandidates(db),
    applyMergeAdjudication: async (input) => applyMergeAdjudication(db, input),
    reconcilePendingMergeCandidates: async (proposals) =>
      reconcilePendingMergeCandidates(db, proposals),
    upsertTokenLabels: async (rows) => upsertTokenLabels(db, rows),
    mergeCluster: async (personIds, opts) => mergeCluster(db, personIds, opts ?? {}),

    reconcileUnresolvedLinks: async (limit) => reconcileUnresolvedLinks(db, limit),
    beginLinkDeclarationUpdate: async () => beginLinkDeclarationUpdate(db),
    finishLinkDeclarationUpdate: async () => finishLinkDeclarationUpdate(db),
    upsertLinkResolutions: async (batch) => upsertLinkResolutions(db, batch),
    applyExtractedDates: async (entries) => applyExtractedDatesToDb(db, entries),
    applyMentionJudgements: async (records, deferrals, answers, decisions = []) =>
      applyMentionJudgementsToDb(db, records, deferrals, answers, decisions),
    requeueStaleMentionJudgements: async (rubricVersion, limit) =>
      requeueStaleMentionJudgementsInDb(db, rubricVersion, limit),
    resettleMentionJudgements: async (threshold, modelId, limit) =>
      resettleMentionJudgementsInDb(db, threshold, modelId, limit),
    drainPendingEdges: async (limit) => drainPendingEdges(db, { limit }),
    upsertExtractedLinksBatch: async (rows) => upsertExtractedLinksBatch(db, rows),
    advanceTranscriptionVocabularyRebuild: async (settings) =>
      advanceTranscriptionVocabularyRebuild(db, settings),
    applyTranscriptionVocabularyBatch: async (docs) => applyTranscriptionVocabularyBatch(db, docs),
    markLinkStatsDirty: async () => {
      markLinkStatsDirty(db);
    },
    upsertLinkStats: async (agg) => upsertLinkStats(db, agg),
    reconcileLinkStatsCounters: async () => reconcileLinkStatsCounters(db),

    upsertSqliteTableStats: async (rows) => {
      upsertSqliteTableStats(db, rows);
    },
    refreshPlannerStatistics: async () => {
      const result = refreshPlannerStatistics(db, undefined);
      return { analyzed: result.analyzed.length, tables: result.tables.length };
    },

    registerOAuthClient: async (input) => registerOAuthClient(db, input),
    upsertOAuthMetadataClient: async (input) => upsertOAuthMetadataClient(db, input),
    createExecutionBinding: async (input) => createExecutionBinding(db, input),
    createAuthorizationRequest: async (input) => createAuthorizationRequest(db, input),
    enqueueAccessAuthorizationNotification: async (requestId, deviceIds) =>
      enqueueAccessAuthorizationNotification(db, requestId, deviceIds, Date.now()),
    decideAuthorizationRequest: async (input) => decideAuthorizationRequest(db, input),
    issueAuthorizationCode: async (browserHandle) => issueAuthorizationCode(db, browserHandle),
    issueAuthorizationCodeById: async (requestId) => issueAuthorizationCodeById(db, requestId),
    exchangeOAuthToken: async (input) => exchangeOAuthToken(db, input),
    reissueExecutionDeviceTokens: async (input) => reissueExecutionDeviceTokens(db, input),
    updateAccessGrant: async (input) => updateAccessGrant(db, input),
    createAccessLevel: async (input) => createAccessLevel(db, input),
    updateAccessLevel: async (input) => updateAccessLevel(db, input),
    deleteAccessLevel: async (input) => deleteAccessLevel(db, input),
    setAccessConnectionLevel: async (input) => setConnectionLevel(db, input),
    setAccessDeviceLevel: async (input) => setDeviceLevel(db, input),
    renameAccessPrincipal: async (input) => renameAccessPrincipal(db, input),
    setHostIdentityBinding: async (input) => setHostIdentityBinding(db, input),
    removeHostIdentityBinding: async (input) => removeHostIdentityBinding(db, input),
    createHostAgentGrant: async (input) => createHostAgentGrant(db, input),
    revokeHostAgentGrant: async (input) => revokeHostAgentGrant(db, input),
    setHostAgentDefault: async (input) => setHostAgentDefault(db, input),
    setHostAgentGrant: async (input) => setHostAgentGrant(db, input),
    revokeAccessEntity: async (input) => revokeAccessEntity(db, input),
    recordMcpToolInvocationAudit: async (input) => recordMcpToolInvocationAudit(db, input),
    touchPrincipalCredentialUsageBatch: async (rows) => {
      touchPrincipalCredentialUsageBatch(db, rows);
    },
    cleanupExpiredAccessStateBatch: async (phase, now, limit, cursor) =>
      cleanupExpiredAccessStateBatch(db, phase, now, limit, cursor),

    createDevice: async (opts) => createDevice(db, opts),
    createOrAdoptDevice: async (input) => createOrAdoptDevice(db, input),
    deleteDevice: async (id, options) => forgetDeviceWithPermissionInvalidation(db, id, options),
    revokeDevice: async (id, pairingFence, expectedImpactFingerprint, revokedBy) =>
      withPairingGenerationFence(db, pairingFence, () =>
        revokeDeviceWithPermissionInvalidation(
          db,
          id,
          Date.now(),
          expectedImpactFingerprint,
          revokedBy,
        ),
      ),
    renameDevice: async (id, name) => renameDevice(db, id, name),
    replaceDeviceForRepair: async (oldId, opts) => replaceDeviceForRepair(db, oldId, opts),
    updateDeviceCapabilities: async (id, caps, protocolVersion) => {
      return updateDeviceCapabilities(db, id, caps, protocolVersion);
    },
    recordReportedDeviceVersion: async (id, version) =>
      recordReportedDeviceVersion(db, id, version),
    setDeviceUpdateRequest: async (id, request) => setDeviceUpdateRequest(db, id, request),
    beginDeviceDoctorRun: async (input) => beginDeviceDoctorRun(db, input),
    startDeviceDoctorRun: async (input) => startDeviceDoctorRun(db, input),
    requeueDeviceDoctorRun: async (input) => requeueDeviceDoctorRun(db, input),
    failDeviceDoctorRun: async (input) => failDeviceDoctorRun(db, input),
    completeDeviceDoctorRun: async (input) => completeDeviceDoctorRun(db, input),
    updateDeviceSelfInfo: async (id, patch) => {
      updateDeviceSelfInfo(db, id, patch);
    },
    setDeviceNotificationDeliveryHealth: async (id, status, updatedAt) => {
      setNotificationDeliveryHealth(db, id, status, updatedAt);
    },
    setDeviceApnsToken: async (id, registration) => {
      setApnsToken(db, id, registration);
    },
    clearDeviceApnsToken: async (id, expected) => {
      return clearApnsToken(db, id, expected);
    },
    setDeviceFcmToken: async (id, registration) => {
      setFcmToken(db, id, registration);
    },
    clearDeviceFcmToken: async (id, expected) => {
      return clearFcmToken(db, id, expected);
    },
    setDeviceRelayPushConsent: async (id, consent) => setRelayPushConsent(db, id, consent),
    withdrawDeviceRelayPushConsent: async (id) => withdrawRelayPushConsent(db, id),
    setDeviceRelayPushRegistration: async (id, registration) => {
      return setRelayPushRegistration(db, id, registration);
    },
    enqueueNotification: async (input) => enqueueNotification(db, input),
    leaseNotificationWakes: async (input) => leaseNotificationWakes(db, input),
    settleNotificationWake: async (input) => settleNotificationWake(db, input),
    claimNotification: async (input) => claimNotification(db, input),
    confirmNotification: async (input) => confirmNotification(db, input),
    cleanupExpiredNotifications: async (now) => cleanupExpiredNotifications(db, now),
    bootstrapSelfFromDevices: async () => bootstrapSelfFromDevices(db),
    touchDevice: async (id) => {
      touchDevice(db, id);
    },
    createPairing: async (opts) => createPairing(db, opts),
    consumePairing: async (pairingCode, expectedKind) =>
      consumePairing(db, pairingCode, expectedKind),
    redeemDevicePairing: async (input) => redeemDevicePairing(db, input),
    rotateDeviceToken: async (input) => rotateDeviceToken(db, input),
    bindDeviceKey: async (id, devicePublicKey) => bindDeviceKey(db, id, devicePublicKey),
    revokePairing: async (pairingCode) => revokePairing(db, pairingCode),
    redeemAgentIntegrationPairing: async (input) => redeemAgentIntegrationPairing(db, input),
    cleanupExpiredPairings: async () => cleanupExpiredPairings(db),

    createToken: async (deviceId, scopes, name, opts) =>
      createToken(db, deviceId, scopes, name ?? null, opts),
    validateToken: async (rawToken) => validateToken(db, rawToken),
    touchTokenUsage: async (tokenId, deviceId) => {
      touchTokenUsage(db, tokenId, deviceId);
    },
    touchTokenUsageBatch: async (rows) => {
      // Direct (test-mode) gate: no preempt token, so the function
      // commits every row in turn and returns. Yield outcome is
      // structurally impossible here. We ignore the return value to
      // match the void-returning gate interface.
      touchTokenUsageBatch(db, rows);
    },
    reconcileDeviceTokenScopes: async (tokenId, kind) =>
      reconcileDeviceTokenScopes(db, tokenId, kind),
    revokeToken: async (id) => revokeToken(db, id),
    ensureBootstrapToken: async (configDir) => ensureBootstrapToken(db, configDir),
    createSession: async (tokenId, scopes, expiresInMs) =>
      createSession(db, tokenId, scopes, expiresInMs),
    refreshSessionActivity: async (sessionId, sessionTtlMs, throttleMs) =>
      refreshSessionActivity(db, sessionId, sessionTtlMs, throttleMs),
    validateSession: async (sessionId) => validateSession(db, sessionId),
    purgeExpiredSession: async (sessionId) => {
      purgeExpiredSession(db, sessionId);
    },
    deleteSession: async (sessionId) => {
      deleteSession(db, sessionId);
    },
    cleanupExpiredSessions: async () => cleanupExpiredSessions(db),
    cleanupExpiredTokens: async () => cleanupExpiredTokens(db),
    pruneActivityRetentionBatch: async (phase, cutoff, limit) =>
      pruneActivityRetentionBatch(db, phase, cutoff, limit),
    reclaimActivityRetentionPages: async (maxPages) => reclaimActivityRetentionPages(db, maxPages),

    createSource: async (opts) =>
      withPairingGenerationFence(db, opts.pairingFence, () =>
        createSourceWithPermissionInvalidation(db, opts),
      ),
    createSourceWithId: async (id, opts) =>
      withPairingGenerationFence(db, opts.pairingFence, () => createSourceWithId(db, id, opts)),
    updateSource: async (id, patch) => updateSourceWithPermissionInvalidation(db, id, patch),
    moveSource: async (id, patch) =>
      withPairingGenerationFence(db, patch.pairingFence, () =>
        moveSourceWithPermissionInvalidation(db, id, patch),
      ),
    addSourceMember: async (
      id,
      deviceId,
      configOverride,
      memberScopedParams,
      pairingFence,
      allowDetachedRejoin,
    ) =>
      withPairingGenerationFence(db, pairingFence, () =>
        addSourceMember(
          db,
          id,
          deviceId,
          undefined,
          configOverride,
          memberScopedParams,
          allowDetachedRejoin,
        ),
      ),
    updateSourceForMember: async (
      id,
      deviceId,
      patch,
      configOverride,
      memberScopedParams,
      pairingFence,
    ) =>
      withPairingGenerationFence(db, pairingFence, () =>
        updateSourceForMember(db, id, deviceId, patch, configOverride, memberScopedParams),
      ),
    updateSourceMemberConfigOverride: async (
      id,
      deviceId,
      configOverride,
      memberScopedParams,
      pairingFence,
      expectedRevision,
    ) =>
      withPairingGenerationFence(db, pairingFence, () =>
        updateExistingSourceMemberConfigOverride(
          db,
          id,
          deviceId,
          configOverride,
          memberScopedParams,
          expectedRevision,
        ),
      ),
    removeSourceMember: async (id, deviceId, pairingFence) =>
      withPairingGenerationFence(db, pairingFence, () =>
        removeSourceMemberWithPermissionInvalidation(db, id, deviceId),
      ),
    prepareSourceModeTransition: async (
      id,
      toMode,
      expectedOwnerDeviceId,
      memberScopedParams,
      replicaVersionPolicy,
      pairingFence,
      contractAuthorityDeviceId,
    ) =>
      withPairingGenerationFence(db, pairingFence, () =>
        prepareSourceModeTransition(
          db,
          id,
          toMode,
          expectedOwnerDeviceId,
          undefined,
          memberScopedParams,
          replicaVersionPolicy,
          contractAuthorityDeviceId,
        ),
      ),
    adoptSourceModeTransitionBatch: async (id) => adoptSourceModeTransitionBatch(db, id),
    finalizeSourceModeTransition: async (id) => finalizeSourceModeTransition(db, id),
    recordSourceModeTransitionFailure: async (id, message) =>
      recordSourceModeTransitionFailure(db, id, message),
    recordSourceModeTransitionPublicationFailure: async (id, message) =>
      recordSourceModeTransitionPublicationFailure(db, id, message),
    completeSourceModeTransitionPublication: async (id) =>
      completeSourceModeTransitionPublication(db, id),
    recordSourceStreamCleanupFailure: async (job, message) =>
      recordSourceStreamCleanupFailure(db, job, message),
    completeSourceStreamCleanup: async (job) => completeSourceStreamCleanup(db, job),
    deleteSource: async (id) => deleteSourceWithPermissionInvalidation(db, id),
    removeSource: async (id, pairingFence, expectedRevision) =>
      withPairingGenerationFence(db, pairingFence, () =>
        removeSourceWithPermissionInvalidation(db, id, Date.now(), expectedRevision),
      ),
    markSourceRemoved: async (id, opts) => markSourceRemoved(db, id, opts),
    markSourceCleanupDone: async (id) => markSourceCleanupDone(db, id),
    clearSourceRemoved: async (id) => clearSourceRemoved(db, id),
    clearRemovedSourcesHostedBy: async (deviceId, sourceTypes) =>
      clearRemovedSourcesHostedBy(db, deviceId, sourceTypes),
    upsertSourceDocumentProfiles: async (entries, publishedAt) =>
      upsertSourceDocumentProfiles(db, entries, publishedAt),
    completeFilterIndexQueue: async (entries) => completeFilterIndexQueue(db, entries),
    stageFilterListPart: async (args) => {
      let resume: StageFilterListPartArgs["resume"];
      for (;;) {
        const result = stageFilterListPart(db, { ...args, resume });
        if (result.kind === "done") return result.outcome;
        resume = result.resume;
      }
    },
    deleteFilterLists: async (sourceId, deviceId) => deleteFilterLists(db, sourceId, deviceId),
    sweepFilterListRows: async (cursor, limit) => sweepFilterListRows(db, cursor, limit),
    applyFilterValueWork: async (work) => ({ applied: applyFilterValueWork(db, work).applied }),
    applyFilterNameWork: async (work) => ({ applied: applyFilterNameWork(db, work).applied }),
    advanceFilterValuePasses: async (limit) => advanceFilterValuePasses(db, limit),
    mergeFilterPostings: async (level) => {
      mergeFilterPostings(db, level);
    },

    enqueueCognitionRun: async (input, now) => enqueueCognitionRun(db, input, now),
    claimDueCognitionRuns: async (opts) => claimDueCognitionRuns(db, opts),
    finalizeCognitionRun: async (input) => {
      finalizeCognitionRun(db, input);
    },
    recordSettledCognitionRun: async (input) => {
      recordSettledCognitionRun(db, input);
    },
    pullForwardCognitionRuns: async (entries, activeDerivationStageIds) => {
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
    cancelPendingCognitionRuns: async (dedupeKeys) =>
      cancelPendingCognitionRunsByDedupeKeys(db, dedupeKeys),
    retractUnclaimedCognitionRuns: async (dedupeKeys) =>
      retractUnclaimedCognitionRunsByDedupeKeys(db, dedupeKeys),
    cancelScheduledRunsForLoop: async (loopId) => cancelScheduledRunsForLoop(db, loopId),
    setCognitionEngineState: async (key, value) => {
      setCognitionEngineState(db, key, value);
    },
    markAnnotationsRecheckQueued: async (store, ids, now) => {
      markAnnotationsRecheckQueued(db, store, ids, now);
    },
    addToCognitionEngineCounter: async (key, delta) => {
      addToCognitionEngineCounter(db, key, delta);
    },
    recordLiveVoiceUsage: (input) => Promise.resolve().then(() => recordLiveVoiceUsage(db, input)),
    recordCognitionSpend: async (day, mechanism, modelId, usage, opts) => {
      recordCognitionSpend(db, day, mechanism, modelId, usage, opts);
    },
    setDocumentCaption: async (caption) => setDocumentCaption(db, caption),
    setSamePictureLinks: async (entries) => setSamePictureLinks(db, entries),
    hideReplacedCaptions: async (pictures) => hideReplacedCaptions(db, pictures),
    touchDocumentCaptions: async (after, limit) => touchDocumentCaptions(db, after, limit),
    recordCognitionDecision: async (record) => {
      insertCognitionDecision(db, record);
    },
    createOpenLoop: async (input, dependencies, now) =>
      mutateWithConsumptionDependencies(db, dependencies, "loop", input.id, now, () =>
        createOpenLoop(db, input, now),
      ),
    updateOpenLoop: async (id, input, dependencies, now) =>
      mutateWithConsumptionDependencies(db, dependencies, "loop", id, now, () =>
        updateOpenLoop(db, id, input, now),
      ),
    rewriteOpenLoopPeople: async (id, actors, involved) =>
      rewriteOpenLoopPeople(db, id, actors, involved),
    appendOpenLoopLedger: async (loopId, entry, now) => {
      appendOpenLoopLedger(db, loopId, entry, now);
    },
    // The write-gated delete records a consolidation trace (the agent-issued
    // `open_loop_delete` path); the storage default is trace-free.
    deleteOpenLoop: async (id, now) => deleteOpenLoop(db, id, { retire: true, now }),
    createDocAnnotation: async (input, now) => createDocAnnotation(db, input, now, true),
    createDocAnnotationSuperseding: async (input, supersedesId, now) =>
      createDocAnnotationSuperseding(db, input, supersedesId, now, true),
    supersedeDocAnnotationBy: async (id, supersededById, now) =>
      supersedeDocAnnotationBy(db, id, supersededById, now),
    updateDocAnnotation: async (id, patch, now) => updateDocAnnotation(db, id, patch, now),
    deleteDocAnnotation: async (id, now) =>
      retractAnnotationWithDependentRechecks(db, "doc", id, now, () =>
        withdrawKnowledgeOwner(db, "doc_annotation", id, now),
      ),
    invalidateAnnotationsForDoc: async (docId, now) => invalidateAnnotationsForDoc(db, docId, now),
    reviewBrainArtifactsForDeletedDocs: async (deletedDocIds) =>
      reviewBrainArtifactsForDeletedDocs(db, deletedDocIds, Date.now()),
    createPersonAnnotation: async (input, now, budget) =>
      createPersonAnnotation(db, input, now, budget),
    createPersonAnnotationSuperseding: async (input, supersedesId, now, budget) =>
      createPersonAnnotationSuperseding(db, input, supersedesId, now, budget),
    supersedePersonAnnotationBy: async (id, supersededById, now, budget) =>
      supersedePersonAnnotationBy(db, id, supersededById, now, budget),
    revisePersonAnnotation: async (id, patch, now, budget) =>
      revisePersonAnnotation(db, id, patch, now, budget),
    retractPersonAnnotation: async (id, now, budget) =>
      retractAnnotationWithDependentRechecks(db, "person", id, now, () => {
        const owner = getWithdrawalPersonAnnotation(db, id);
        if (budget) {
          if (!owner)
            throw new Error(
              "Person profile changed; reread the complete profile before reconciling",
            );
          assertPersonProfileReceipt(db, owner.personId, budget);
        }
        return withdrawKnowledgeOwner(db, "person_annotation", id, now);
      }),
    invalidatePersonAnnotationsForDoc: async (docId, now) =>
      invalidatePersonAnnotationsForDoc(db, docId, now),
    markConversationSeen: async (conversationId) => markConversationOpened(db, conversationId),
    recordConversationAgentContent: async (conversationId, now) =>
      recordAgentMessage(db, conversationId, now),
    forgetConversationReadState: async (conversationIds) =>
      forgetConversationReadState(db, conversationIds),
    createDevAnnotation: async (input, now) => createDevAnnotation(db, input, now),
    resolveDevAnnotation: async (id, now, resolvedNote) =>
      resolveDevAnnotation(db, id, now, resolvedNote),
    initializeLabFlags: async (flags) => {
      initializeLabFlags(db, flags);
      reconcileSourceFilterIndexing(db);
    },
    setLabFlag: async (id, enabled) => {
      setLabFlag(db, id, enabled);
    },
    deleteDevAnnotation: async (id) => deleteDevAnnotation(db, id),
    beginAnswerTask: async (input) => beginAnswerTask(db, input),
    completeAnswerTask: async (input) => completeAnswerTask(db, input),
    failAnswerTask: async (taskId, ownerId, now, failure) =>
      failAnswerTask(db, taskId, ownerId, now, failure),
    resolvePrivacyApproval: async (input) => resolvePrivacyApproval(db, input),
    expirePrivacyApprovals: async (now) => expirePrivacyApprovals(db, now),
    recoverInterruptedAnswerTasks: async (now) => recoverInterruptedAnswerTasks(db, now),
    appendAnswerAuditEvents: async (inputs) => appendAnswerAuditEvents(db, inputs),
    appendDirectAuditEvent: async (input) => {
      const { session, eventId } = appendDirectAuditEvent(db, input);
      return { sessionId: session.id, eventId };
    },
    deleteDirectAuditSession: async (sessionId) => deleteDirectAuditSession(db, null, sessionId),
    recordAnswerEgress: async (input) =>
      recordAnswerEgress(db, input, recordMcpToolInvocationAudit, currentDeviceAnswerOwner),
    deletePrivacyConversation: async (input) => deletePrivacyConversation(db, input),
    commitPrivacyPolicy: async (input) => commitPrivacyPolicy(db, input),
    deletePrivacyPolicyFamily: async (familyId, now) =>
      deletePrivacyPolicyFamily(db, familyId, now),
    renamePrivacyPolicyFamily: async (familyId, name, now) =>
      renamePrivacyPolicyFamily(db, familyId, name, now),
    markPrivacyPolicyMirrorSynced: async (generation, digest) =>
      markPrivacyPolicyMirrorSynced(db, generation, digest),
    claimAnswerCompletionDeliveries: async (input) => claimAnswerCompletionDeliveries(db, input),
    authorizeAnswerCompletionDelivery: async (input) =>
      authorizeAnswerCompletionDelivery(db, input),
    settleAnswerCompletionDelivery: async (input) => settleAnswerCompletionDelivery(db, input),
    createSubscription: async (input) => createSubscription(db, input),
    setSubscriptionStatus: async (input) => setSubscriptionStatus(db, input),
    resolveSubscriptionApproval: async (input) => resolveSubscriptionApproval(db, input),
    recordSubscriptionPrivacyReview: async (input) => recordSubscriptionPrivacyReview(db, input),
    revokeSubscription: async (input) => revokeSubscription(db, input),
    purgeSubscription: async (input) => purgeSubscription(db, input),
    fireSubscription: async (input) => fireSubscription(db, input),
    claimSubscriptionDeliveries: async (input) => claimSubscriptionDeliveries(db, input),
    authorizeSubscriptionDeliveryCommit: async (input) =>
      authorizeSubscriptionDeliveryCommit(db, input),
    settleSubscriptionDelivery: async (input) => settleSubscriptionDelivery(db, input),
    issueSubscriptionFiringAnswerAuthority: async (input) =>
      issueSubscriptionFiringAnswerAuthority(db, input),
    issueSubscriptionFiringOutcomeAuthority: async (input) =>
      issueSubscriptionFiringOutcomeAuthority(db, input),
    recordSubscriptionFiringOutcome: async (input) => recordSubscriptionFiringOutcome(db, input),
    useSubscriptionFiringAnswerAuthority: async (input) =>
      useSubscriptionFiringAnswerAuthority(db, input),
    finalizeSubscriptionCompletionEgress: async (input) =>
      finalizeSubscriptionCompletionEgress(db, input),
    finalizeSubscriptionFiringAnswerEgress: async (input) =>
      finalizeSubscriptionFiringAnswerEgress(db, input),
    expireSubscriptions: async (now) => expireSubscriptions(db, now),
    retireConnectionSubscriptions: async (input) => retireConnectionSubscriptions(db, input),
    finalizeConnectionFiringAnswerEgress: async (input) =>
      finalizeConnectionFiringAnswerEgress(db, input),
    subscribeWebhook: async (input) => subscribeWebhook(db, input),
    unsubscribeWebhook: async (input) => unsubscribeWebhook(db, input),
    setConnectionHook: async (input) => setConnectionHook(db, input),
    removeConnectionHook: async (input) => removeConnectionHook(db, input),
    setWatchHook: async (input) => setWatchHook(db, input),
    proposeWatchHook: async (input) => proposeWatchHook(db, input),
    confirmWatchHook: async (input) => confirmWatchHook(db, input),
    removeWatchHook: async (input) => removeWatchHook(db, input),
    saveWatchInstructions: async (input) => saveWatchInstructions(db, input),
    requestWatchInstructionsChange: async (input) => requestWatchInstructionsChange(db, input),
    decideWatchInstructionsChange: async (input) => decideWatchInstructionsChange(db, input),
    removeWatchInstructions: async (input) => removeWatchInstructions(db, input),
    claimWebhookDeliveries: async (input) => claimWebhookDeliveries(db, input),
    settleWebhookDelivery: async (input) => settleWebhookDelivery(db, input),
    pruneMcpEvents: async (input) => pruneMcpEvents(db, input),
    markWatchApprovalNotificationReady: async (input) =>
      markWatchApprovalNotificationReady(db, input),
    removeWatchCompileEstimate: async (input) => removeWatchCompileEstimate(db, input),
    recordWatchLifecycle: async (input) => recordWatchLifecycle(db, input),
    issueMcpEventTicket: async (input) => issueEventTicket(db, input),
    revokeMcpEventTickets: async (input) => revokeEventTickets(db, input),
    openMcpEventStream: async (input) => openEventStream(db, input),
    closeMcpEventStream: async (input) => closeEventStream(db, input),
    closeAllMcpEventStreams: async (now) => closeAllEventStreams(db, now),
    recordMcpStreamDeliveries: async (input) => recordStreamDeliveries(db, input),
    recordMcpEventPoll: async (input) => recordEventPoll(db, input),
    claimFiringFollowUps: async (input) => claimFiringFollowUps(db, input),
    recordFiringOwnerTold: async (input) => recordFiringOwnerTold(db, input),
    reconcileSubscriptionsPolicy: async (policyRevision, reconciledAt) =>
      reconcileSubscriptionsPolicy(db, policyRevision, reconciledAt),
    markDocsBootstrapProcessed: async (docIds, nowIso) =>
      markDocsBootstrapProcessed(db, docIds, nowIso),
    readmitFailedBootstrapDoc: async (docId) => readmitFailedBootstrapDoc(db, docId),
    recordCognitionCoverage: async (deltas, now) => recordCognitionCoverage(db, deltas, now),
    recordSweepTally: async (delta, now) => recordSweepTally(db, delta, now),
    retractOrphanCognitionCoverage: async () => retractOrphanCognitionCoverage(db),
    createTemporalAnnotation: async (input, now) => insertTemporalAnnotation(db, input, now),
    updateTemporalAnnotation: async (id, patch, now) =>
      updateTemporalAnnotation(db, id, patch, now),
    invalidateTemporalAnnotation: async (id, now) => invalidateTemporalAnnotation(db, id, now),
    invalidateTemporalAnnotationsForDoc: async (docId, now) =>
      invalidateTemporalAnnotationsForDoc(db, docId, now),
    markTemporalAnnotationsRefilePresented: async (ids, runId) =>
      markTemporalAnnotationsRefilePresented(db, ids, runId),
    relinkTemporalAnnotationProjections: async (moves) =>
      relinkTemporalAnnotationProjections(db, moves),
    createObservation: async (input, dependencies, now) =>
      mutateWithConsumptionDependencies(db, dependencies, "observation", input.id, now, () =>
        createObservation(db, input, now, dependencies.temporalPair),
      ),
    transitionObservation: async (id, transition, now) =>
      transitionObservation(db, id, transition, now),
    recordObservationScores: async (id, scores, now) =>
      recordObservationScores(db, id, scores, now),
    recordObservationClaims: async (id, claims, now) =>
      recordObservationClaims(db, id, claims, now),
    expireObservations: async (now) => expireObservations(db, now),
    dropObservationsForResolvedLoop: async (loopId, now) =>
      dropObservationsForResolvedLoop(db, loopId, now),
    setObservationUserAction: async (id, userAction, now) =>
      setObservationUserAction(db, id, userAction, now),
    applyTaskCommand: async (command, now, opts) => applyTaskCommand(db, command, now, opts),
    recordInterestSignal: async (signal, supersede) => recordInterestSignal(db, signal, supersede),
    supersedeInterestSignals: async (by, now) => supersedeInterestSignals(db, by, now),
    setInterestSignalEmbedding: async (id, embedding, now) =>
      setInterestSignalEmbedding(db, id, embedding, now),
    resetInterestEmbeddingsNotFrom: async (model) => resetInterestEmbeddingsNotFrom(db, model),
    setBriefItemReaction: async (input, now) => applyBriefReaction(db, input, now),
    enqueueNewNotes: async (now) => enqueueNewNotes(db, now),
    skipNewNotes: async (now) => skipNewNotes(db, now),
    clearMorningBriefMessageItems: async (messageId) =>
      clearMorningBriefMessageItems(db, messageId),
    claimDueNote: async (now) => claimDueNote(db, now),
    reserveNoteHandoff: async (input) => reserveNoteHandoff(db, input),
    claimNoteHandoff: async (now) => claimNoteHandoff(db, now),
    completeNoteHandoff: async (input, now) => completeNoteHandoff(db, input, now),
    cancelNoteHandoff: async (id) => cancelNoteHandoff(db, id),
    admitNoteMutation: async (...args) => admitNoteMutation(db, ...args),
    settleNoteMutation: async (...args) => settleNoteMutation(db, ...args),
    finishNoteRun: async (entryId, attempt, outcome, now) =>
      finishNoteRun(db, entryId, attempt, outcome, now),
    proposeTaskChange: async (loopId, proposal, now) =>
      proposeTaskChange(db, loopId, proposal, now),
    autoApplyTaskChange: async (loopId, change, now) =>
      autoApplyTaskChange(db, loopId, change, now),
    withdrawTaskProposal: async (loopId, proposedAt) =>
      withdrawTaskProposal(db, loopId, proposedAt),
    pruneClosedObservations: async (olderThan, now) => pruneClosedObservations(db, olderThan, now),
    replaceMorningBriefItems: async (day, runId, observationIds) =>
      replaceMorningBriefItems(db, day, runId, observationIds),
    prepareMorningDelivery: async (input, now) => prepareMorningDelivery(db, input, now),
    markMorningBriefSent: async (input, now) => markMorningBriefSent(db, input, now),
    writeCognitionNotes: async (content, opts) => writeCognitionNotes(db, content, opts),
    appendCognitionNotes: async (text, opts) => appendCognitionNotes(db, text, opts),
    editCognitionNotes: async (oldText, newText, opts) =>
      editCognitionNotes(db, oldText, newText, opts),
    wipeCognitionNotes: async (now) => wipeCognitionNotes(db, now),

    upsertConversationDocument: async (doc, projection, citations) =>
      upsertConversationDocument(db, doc, projection, citations),
    upsertConversationCitations: async (sourceDocId, citations, projection) =>
      upsertConversationCitations(db, sourceDocId, citations, projection),

    writeShare: async (change) => writeShare(db, change),
    appendNoteEntry: async (entry, audit, browserAuthority) =>
      insertNoteEntry(db, entry, audit, browserAuthority),
    updateNoteEntry: async (id, text, now, authority) =>
      updateNoteEntryText(db, id, text, now, authority),
    updateBrowserNoteEntry: async (input) => updateBrowserNoteEntry(db, input),
    deleteNoteEntry: async (id) => deleteNoteEntry(db, id),
    applyNoteEntryTranscript: async (id, expected, text, now) =>
      applyNoteEntryTranscript(db, id, expected, text, now),
    enqueueVoiceNote: async (row) => insertPendingVoiceNote(db, row),
    rescheduleVoiceNote: async (noteId, attempts, nextAttemptAt) =>
      reschedulePendingVoiceNote(db, noteId, attempts, nextAttemptAt),
    deleteVoiceNote: async (noteId) => deletePendingVoiceNote(db, noteId),
    createRecordingSession: async (session) => insertRecordingSession(db, session),
    insertRecordingChunk: async (chunk) => insertRecordingChunk(db, chunk),
    finishRecordingSession: async (id, chunkCount, endedAt, now) =>
      finishRecordingSession(db, id, chunkCount, endedAt, now),
    abandonRecordingSession: async (id, now) => abandonRecordingSession(db, id, now),
    rescheduleRecordingChunk: async (sessionId, seq, attempts, nextAttemptAt) =>
      rescheduleRecordingChunk(db, sessionId, seq, attempts, nextAttemptAt),
    settleRecordingChunk: async (sessionId, seq, outcome, settling) =>
      settleRecordingChunk(db, sessionId, seq, outcome, settling),
    purgeRecordingAudio: async (settledBefore) => purgeRecordingAudio(db, settledBefore),
    setRecordingTitle: async (id, title) => setRecordingTitle(db, id, title),
    dismissRecordingSuggestion: async (sessionId, key, dismissedAt) =>
      dismissRecordingSuggestion(db, sessionId, key, dismissedAt),
    markRecordingSessionProjected: async (id, revision) =>
      markRecordingSessionProjected(db, id, revision),
    assignRecordingVoices: async (sessionId, chunks, matches) =>
      assignRecordingVoices(db, sessionId, chunks, matches),
    setRecordingVoiceProfile: async (profile) => setRecordingVoiceProfile(db, profile),
    deleteRecordingVoiceProfile: async (scope) => deleteRecordingVoiceProfile(db, scope),
    setRecordingKnownVoice: async (voice) => setRecordingKnownVoice(db, voice),
    deleteRecordingKnownVoices: async (id) => deleteRecordingKnownVoices(db, id),
    closeRecordingConversations: async (sessionId, spans, closedAt) =>
      closeRecordingConversations(db, sessionId, spans, closedAt),
    setRecordingConversationTitle: async (sessionId, n, title) =>
      setRecordingConversationTitle(db, sessionId, n, title),
    markRecordingConversationProjected: async (sessionId, n, contentHash) =>
      markRecordingConversationProjected(db, sessionId, n, contentHash),
    setRecordingSpeaker: async (sessionId, speaker, mapping) =>
      setRecordingSpeaker(db, sessionId, speaker, mapping),
    addRecordingParticipant: async (sessionId, participant, addedAt) =>
      addRecordingParticipant(db, sessionId, participant, addedAt),
    removeRecordingParticipant: async (sessionId, key) =>
      removeRecordingParticipant(db, sessionId, key),
    deleteRecordingSession: async (id) => deleteRecordingSession(db, id),
    addRecordingMark: async (mark) => insertRecordingMark(db, mark),

    appendAgentMessage: async (message) => insertAgentMessage(db, message),

    enqueueNearDupInbox: async (docIds, reason) => enqueueNearDupInbox(db, docIds, reason),
    applyNearDupBatch: async (batch) => stripRemaining(applyNearDupBatch(db, batch)),
    applyNearDupDfFromStaging: async (input) => {
      const result = applyNearDupDfFromStaging(db, input);
      return { rebuilt: result.rebuilt };
    },
    bumpNearDupAlgo: async (config) => bumpNearDupAlgo(db, config),
    nearDupAlgoSweepStep: async (config) => algoSweepStep(db, config),
    nearDupGenerationSweepStep: async (config) => generationSweepStep(db, config),
    markNearDupDfDirty: async () => {
      markNearDupDfDirty(db);
    },
  };
  gateCalls.set(
    gate,
    async <K extends WriterOpName>(
      op: K,
      args: WriterArgs<K>,
    ): Promise<Awaited<WriterReturn<K>>> => {
      const handler = (
        writerHandlers as unknown as Record<string, (db: Db, ...args: unknown[]) => unknown>
      )[op];
      if (!handler) throw new Error("Unsupported direct writer operation");
      return handler(db, ...args) as Awaited<WriterReturn<K>>;
    },
  );
  return gate;
}
