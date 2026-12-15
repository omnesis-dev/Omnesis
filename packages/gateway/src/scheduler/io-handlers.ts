// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Single source of truth for every compute op the worker can dispatch.
 *
 * Mirror of `writer-handlers.ts` for the read-only io runner. Every
 * handler takes the worker's read-only `db` as its first argument.
 *
 * Consumed by:
 *  - `workers/compute-worker.ts` — spreads this map as its dispatch table
 *  - `compute-ops.ts`            — types `COMPUTE_OP_DEFS[].name` as
 *                                  `IoOpName` so misspellings fail
 *                                  to compile and every Task def matches
 *                                  a real handler
 */

import type { AbsenceImportPolicy } from "../absence/import-window.js";
import type Database from "better-sqlite3";
import { readOccMeta } from "../data/occ-materialized.js";
import { collectorRosterSnapshot } from "../collector-declaration-roster.js";
import { computeSqliteTableStats } from "../sqlite-catalog.js";
type Db = Database.Database;

// Handlers import from canonical homes, not the
// (`./people.js`, `./links.js`) wrapper shells. `computeAutoMergePairs`,
// `computeTransitiveCollapse`, and `pickMergeWinner` remain own-logic
// in `people.ts` (move out under merge-service-decomposition).
import {
  planAnalyticsSweep,
  type AnalyticsSweepCandidate,
} from "../data/repositories/AnalyticsReplicaClaimRepository.js";
import {
  computePeopleCountsChunk,
  searchPeople,
  type PersonBrowseCursor,
  type PersonSortBy,
} from "../data/repositories/PersonRepository.js";
import { readWatchDocumentText } from "../watch/document-text.js";
import { readFiringItemSummaries, type FiringItemReadOptions } from "../watch/firing-items.js";
import {
  readWatchItemText,
  readWatchItemWords,
  type ItemWordsRequest,
} from "../watch/item-text.js";
import { getPersonDocuments } from "../data/repositories/DocumentPeopleRepository.js";
import { listMergeJudgeWork } from "../domain/merge/merge-judge.js";
import { listMergeRuleGroups, type MergeRuleGroupsOptions } from "../domain/merge/rule-groups.js";
import { assemblePersonLookup } from "../domain/person-lookup.js";
import { countMessagesByPerson, type MessageCountsQuery } from "../domain/message-counts.js";
import { likeSearchDocuments } from "../search/like-search.js";
import {
  readTemporalStoreWindow,
  type TemporalStoreWindowRequest,
} from "../enrichment/temporal/temporal-store-window.js";
import {
  knowledgeDocumentsReadable,
  type KnowledgeDocumentRef,
} from "../brain/knowledge/retrieval-fence.js";
import {
  enrichAgentSearch,
  enrichGraphContextHits,
  type AgentSearchProvenanceOptions,
  type GraphContextProvenanceOptions,
} from "../search/agent-provenance.js";
import { readSearchResultLinks } from "../search/result-links.js";
import {
  readPrivacyConversationExchanges,
  readPrivacyExchangeFeed,
  type PrivacyConversationExchangesRequest,
  type PrivacyExchangeFeedRequest,
} from "../privacy/exchange-reads.js";
import { computeSeedFromContacts } from "../domain/ContactCardBootstrap.js";
import {
  computeInteractionScores,
  computeInteractionScoresChunk,
  fetchSelfPersonId,
  readInteractionScoresMeta,
} from "../domain/InteractionScoreService.js";
import {
  computeMergeEquivalences,
  fetchMergeEquivalencesData,
  computeAutoDetectedRules,
  fetchAutoDetectData,
  readMergeRulesMeta,
} from "../domain/MergeService.js";
import { resolvePersonId } from "../domain/PeopleResolutionService.js";
import { computeAutoMergePairs, computeTransitiveCollapse, pickMergeWinner } from "../people.js";
import {
  computeEnrichedMergeCandidates,
  findCollapsedMergeCandidates,
  explainMergeCandidateVisibility,
  fetchMergeCandidatesData,
  selectTokensNeedingClassification,
  type MergeCandidateClusterCursor,
} from "../merge-candidates.js";
import { computeSourceStatsRow, listDirtyStatsSourceIds } from "../db.js";
import {
  computeSnapshotAbsencePlan,
  listStaleAbsences,
  listPendingAbsenceCascades,
  listDueAbsences,
  type SnapshotAbsencePolicy,
  type SnapshotAbsenceScope,
} from "../data/repositories/AbsenceRepository.js";
import { computeLinkResolutions } from "../domain/LinkGraphService.js";
import {
  computeLinkStats,
  readLinkStatsFromCounters,
} from "../data/repositories/LinkStatsRepository.js";
import { fetchLinksForBatch, resolveExtractedLinks } from "../domain/LinkExtraction.js";
import { fetchPendingMentionJudgements } from "../enrichment/dates/mention-judgements.js";
import {
  fetchDateExtractionBatch,
  countPendingDateExtraction,
} from "../enrichment/dates/storage.js";
import {
  fetchNearDupInbox,
  fetchNearDupCandidates,
  fetchNearDupDfData,
} from "../near-dupes/NearDupComputeService.js";
import {
  captureDfOccVersion,
  fetchDfDocChunk,
  nearDupFileLikeDocsSince,
} from "../near-dupes/NearDupDfService.js";
import { readNearDupDfBuiltAt, readNearDupDfMeta } from "../near-dupes/meta.js";
import {
  readConversationCleanupCandidates,
  readConversationRetentionCandidates,
} from "../agent/conversation-retention.js";
import { knowledgeDiscoveryByMonth } from "../brain/knowledge/discovery-timeline.js";
import {
  listOrganizationAdmissions,
  type OrganizationAdmissionOptions,
} from "../brain/knowledge/organization.js";
import {
  readOrganizationCohort,
  type OrganizationCohortReadOptions,
} from "../brain/knowledge/selection-reads.js";
import {
  listDueKnowledgeReviews,
  type DueKnowledgeReviewOptions,
} from "../brain/knowledge/review-selection.js";
import {
  hasKnowledgeWorkFromExcludedSources,
  hasRewrittenHistoryChangeWork,
  listStaleKnowledgeWork,
} from "../brain/knowledge/work.js";
import { readKnowledgeArcs } from "../brain/knowledge/engine-graph.js";
import {
  listKnowledgeDiscoveryBacklog,
  type KnowledgeDiscoveryBacklogOptions,
} from "../brain/knowledge/discovery.js";
import { bootstrapCorpusByMonth, countPendingBootstrap } from "../brain/storage/bootstrap.js";
import { readPeopleDirectory } from "../watch/people-directory.js";
import {
  planSourceUrlRecanonicalization,
  type SourceUrlRecanonicalizationCursor,
} from "../domain/SourceUrlRecanonicalization.js";

import {
  fetchTranscriptionVocabularyBatch,
  getTranscriptionVocabulary,
} from "../transcribe/vocabulary/storage.js";
import { ioReadHandlers } from "./read-port.js";
import { IO_READS } from "./io-read-ports.js";
import type { FiringItem, ItemTextRequest, LexicalMatch } from "@omnesis/watch";
import type { DocEvent } from "@omnesis/watch/journal";
import type { SearchResultItem } from "../search/types.js";
import type { IoIndexHandlers } from "./io-index-handlers.js";
import type { IoJournalHandlers } from "./io-journal-handlers.js";
import type { UrlCanonicalizerSpec, TranscriptionContext } from "@omnesis/core";
import type { ExtractedLinkBatchEntry } from "../domain/LinkExtraction.js";
import type { ConversationRetentionFile } from "../agent/conversation-retention.js";
import type { VocabularySettings } from "../transcribe/vocabulary/types.js";

export const ioHandlers = {
  // Every read port in `io-read-ports.ts`: one `io.<name>` handler per read.
  ...ioReadHandlers(IO_READS),
  "io.fetchTranscriptionVocabularyBatch": (db: Db, settings: VocabularySettings) =>
    fetchTranscriptionVocabularyBatch(db, settings),
  "io.getTranscriptionVocabulary": (
    db: Db,
    context: TranscriptionContext,
    settings: VocabularySettings,
  ) => getTranscriptionVocabulary(db, context, settings),
  // Identity op for runner integration tests — verifies the call/result
  // envelope without any DB access.
  "io.echo": <T>(_db: Db, value: T): T => value,
  "io.collectorRosterSnapshot": (db: Db) => collectorRosterSnapshot(db),
  "io.planSourceUrlRecanonicalization": (
    db: Db,
    specs: readonly UrlCanonicalizerSpec[],
    cursor?: SourceUrlRecanonicalizationCursor,
  ) => planSourceUrlRecanonicalization(db, specs, cursor),
  // Smallest non-trivial read op — proves the handle is usable.
  "io.countDocuments": (db: Db) => {
    const row = db.prepare("SELECT COUNT(*) AS n FROM documents").get() as
      { n: number } | undefined;
    return row?.n ?? 0;
  },
  // The lane's backlog. `corpusTotal` rather than a count of already-scanned
  // documents: the partial indexes on `dates_extracted_at` cover only the
  // IS NULL side, so counting the negation is a full table scan — and on an
  // encrypted corpus, a decrypt of every page of the widest table. The caller
  // subtracts.
  // The corpus month by month, split five ways. A grouped scan of the same
  // population the backlog counts, so it rides the same worker for the same
  // reason: on a real corpus it takes seconds, and on the main handle those
  // seconds are the event loop.
  "io.knowledgeDiscoveryByMonth": (db: Db, notBefore: string, excludedSources: string[] = []) =>
    knowledgeDiscoveryByMonth(db, notBefore, excludedSources),
  // The knowledge engine's per-tick selections. Each scans the knowledge
  // ledgers and, on an encrypted store, decrypts every page it reads; on a real
  // corpus that takes seconds, and on the main handle those seconds would be
  // the event loop on every tick.
  "io.knowledgeOrganizationAdmissions": (db: Db, options: OrganizationAdmissionOptions) =>
    listOrganizationAdmissions(db, options),
  "io.knowledgeOrganizationCohort": (db: Db, options: OrganizationCohortReadOptions) =>
    readOrganizationCohort(db, options),
  "io.knowledgeDueReviews": (db: Db, options: DueKnowledgeReviewOptions) =>
    listDueKnowledgeReviews(db, options),
  "io.knowledgeStaleWork": (db: Db, limit: number) => listStaleKnowledgeWork(db, limit),
  "io.knowledgeHasExcludedWork": (db: Db, excludedSources: string[]) =>
    hasKnowledgeWorkFromExcludedSources(db, excludedSources),
  "io.knowledgeHasRewrittenHistoryWork": (db: Db, now: number, recentWindowMs: number) =>
    hasRewrittenHistoryChangeWork(db, now, recentWindowMs),
  "io.knowledgeArcs": (db: Db, inputs: string[], bound: number) =>
    readKnowledgeArcs(db, inputs, bound),
  "io.knowledgeDiscoveryBacklog": (db: Db, options: KnowledgeDiscoveryBacklogOptions) =>
    listKnowledgeDiscoveryBacklog(db, options),
  // The Watch ontology's person directory, re-read on every evaluation pass:
  // the whole people table, mapped and hashed. The rows come back only when
  // the hash differs from the caller's.
  "io.watchDocumentText": (
    db: Db,
    document: DocEvent,
    terms: string[],
    match: LexicalMatch = "token",
  ) => readWatchDocumentText(db, document, terms, match),
  "io.watchItemText": (db: Db, request: ItemTextRequest) => readWatchItemText(db, request),
  "io.watchItemWords": (db: Db, request: ItemWordsRequest) => readWatchItemWords(db, request),
  "io.watchFiringItems": (db: Db, items: FiringItem[], options?: FiringItemReadOptions) =>
    readFiringItemSummaries(db, items, options),
  "io.watchPeopleDirectory": (db: Db, knownHash: string | null) =>
    readPeopleDirectory(db, knownHash),
  // One catalog table's row count and MIN/MAX timestamps for the periodic
  // catalog refresh: a b-tree walk, and a full table scan where the timestamp
  // has no index, so seconds on a large encrypted store. The writer receives
  // only the finished rows.
  "io.sqliteTableStats": (db: Db, tableName: string) => computeSqliteTableStats(db, tableName),
  "io.bootstrapCorpusByMonth": (db: Db, recencyFloor: string, todayIso: string) =>
    bootstrapCorpusByMonth(db, recencyFloor, todayIso),
  "io.bootstrapBacklog": (db: Db, recencyFloor: string) => ({
    remaining: countPendingBootstrap(db, recencyFloor),
    dateScanPending: countPendingDateExtraction(db),
    corpusTotal: (db.prepare("SELECT COUNT(*) AS n FROM documents").get() as { n: number }).n,
  }),
  "io.conversationCleanupCandidates": (
    _db: Db,
    files: readonly ConversationRetentionFile[],
    cutoffMs: number,
  ) => readConversationCleanupCandidates(files, cutoffMs),
  "io.conversationRetentionCandidates": (
    _db: Db,
    files: ConversationRetentionFile[],
    cutoffMs: number,
  ) => readConversationRetentionCandidates(files, cutoffMs),

  // People browse (GET /people). A joined query over people +
  // interaction scores + doc counts that runs ~O(people) and, on the main
  // thread, froze every other request for seconds; here it runs on a read
  // worker at user priority so the event loop stays free.
  "io.browsePeople": (
    db: Db,
    query: string,
    limit: number,
    options: { sortBy?: PersonSortBy; after?: PersonBrowseCursor },
  ) => searchPeople(db, query, limit, options),

  // A page of a person's documents (GET /people/:id/documents). On the main
  // thread, a person on millions of documents froze the gateway for minutes.
  "io.personDocuments": (
    db: Db,
    personId: string,
    options: { role?: string; limit?: number; offset?: number },
  ) => getPersonDocuments(db, personId, options),

  // The merge judge's evidence packs: bounded per candidate, but they read
  // documents and co-interactors of people who can sit on millions of them.
  "io.mergeJudgeWork": (db: Db, limit: number, skip: readonly string[]) =>
    listMergeJudgeWork(db, limit, skip),

  // Person lookup (agent `lookup_people`). The same heavy `searchPeople` join
  // as browse, plus up to ~limit per-candidate follow-ups; on the main thread
  // it froze every request on nearly every agent turn. `experimental` is passed
  // in (computed main-thread) — the worker never reads env.
  "io.lookupPeople": (db: Db, query: string, limit: number, opts: { experimental: boolean }) =>
    assemblePersonLookup(db, query, limit, opts),

  // Per-person message counts (agent `count_messages`). Walks every message
  // document in the window, so it runs on a read worker at user priority.
  "io.messageCounts": (db: Db, query: MessageCountsQuery) => countMessagesByPerson(db, query),

  // Enriched merge-candidate list (GET /people/merge-candidates). Scans the
  // whole pending set (≤5000) with union-find clustering + ranking; ran on the
  // main thread. Read-only, serializable output.
  "io.enrichedMergeCandidates": (
    db: Db,
    opts: {
      status: "pending" | "accepted" | "denied";
      limit: number;
      clusterLimit?: number;
      clusterAfter?: MergeCandidateClusterCursor;
      q?: string;
    },
  ) => computeEnrichedMergeCandidates(db, opts),

  // Per-candidate veto verdicts (GET /people/merge-candidates/visibility).
  // Same resolution + gate evaluation as its sibling minus the ranking, and
  // the accepted/denied sets it can be pointed at are never pruned. Read-only,
  // serializable output.
  "io.mergeCandidateVisibility": (db: Db, opts: { status: "pending" | "accepted" | "denied" }) =>
    explainMergeCandidateVisibility(db, opts),

  // The People → Rules page (GET /people/merge-rule-groups). Grouping resolves
  // the winner of every active rule and enriching a page reads its people's
  // documents, so the read grows with the store and stays off the main thread.
  "io.mergeRuleGroups": (db: Db, opts: MergeRuleGroupsOptions) => listMergeRuleGroups(db, opts),

  // Legacy LIKE search (GET /documents/search) — a leading-wildcard
  // `content LIKE '%q%'` full-table scan. Low-traffic legacy path, moved off
  // the main thread for the same reason as its siblings.
  "io.likeSearchDocuments": (
    db: Db,
    args: {
      query: string;
      sourceIds?: string[];
      hiddenSourceIds: string[];
      limit: number;
    },
  ) => likeSearchDocuments(db, args),

  // A temporal window's `omnesis.db` half — projections, annotations and a
  // page of mentions, normalized into the reader's zone. Search's temporal
  // lane and the agents' `temporal_query` read it for every window they ask
  // about; on the main handle its index walks and per-row normalization would
  // be the event loop.
  "io.temporalStoreWindow": (db: Db, request: TemporalStoreWindowRequest) =>
    readTemporalStoreWindow(db, request),

  // Whether each of a search's hits may be shown. A knowledge mirror's verdict
  // walks its node's ancestors, which on a large page takes a second or more;
  // search fences its whole candidate pool, twice, on every query.
  "io.knowledgeDocumentsReadable": (db: Db, refs: KnowledgeDocumentRef[]) =>
    knowledgeDocumentsReadable(db, refs),

  // An agent search's graph evidence: copies, conversations and link trails
  // for its hits, in one read snapshot. On a large corpus the walk takes a
  // second or more; graph context walks each of its top hits in its own.
  "io.agentSearchProvenance": (
    db: Db,
    results: SearchResultItem[],
    options: AgentSearchProvenanceOptions,
  ) => enrichAgentSearch(db, results, options),
  "io.graphContextProvenance": (
    db: Db,
    hits: SearchResultItem[],
    options: GraphContextProvenanceOptions,
  ) => enrichGraphContextHits(db, hits, options),

  // The links of the results a search returns. They sit in a document's
  // metadata, after its text, so each read walks the whole text.
  "io.searchResultLinks": (db: Db, documentIds: string[]) => readSearchResultLinks(db, documentIds),

  // The Privacy page's exchange pages. Each joins its exchanges with their
  // release, approval and audit records, reads the agent transcripts a
  // failure is presented from, and builds the page's presentation: work that
  // grows with the transcripts' size.
  "io.privacyExchangeFeed": (db: Db, request: PrivacyExchangeFeedRequest, now: number) =>
    readPrivacyExchangeFeed(db, request, now),
  "io.privacyConversationExchanges": (
    db: Db,
    request: PrivacyConversationExchangesRequest,
    now: number,
  ) => readPrivacyConversationExchanges(db, request, now),

  // ── people compute (read halves of compute/upsert splits) ─────────
  "io.peopleCountsChunk": (db: Db, cursor: string | null, batchSize: number) =>
    computePeopleCountsChunk(db, cursor, batchSize),
  "io.mergeCandidates": (db: Db, perStepLimit?: number) => computeAutoMergePairs(db, perStepLimit),
  "io.seedFromContactsPlan": (db: Db) => computeSeedFromContacts(db),
  "io.resolvePairWinner": (db: Db, a: string, b: string) => {
    const ra = resolvePersonId(db, a);
    const rb = resolvePersonId(db, b);
    if (ra === rb) return null;
    return pickMergeWinner(db, ra, rb);
  },
  "io.transitiveCollapse": (db: Db) => computeTransitiveCollapse(db),
  "io.interactionScores": (db: Db, opts?: { halfLifeDays?: number; nowMs?: number }) =>
    computeInteractionScores(db, opts ?? {}),
  "io.interactionScoresMeta": (db: Db) => readInteractionScoresMeta(db),
  "io.peopleCountsMeta": (db: Db) => readOccMeta(db, "people_counts"),
  "io.selfPersonId": (db: Db) => fetchSelfPersonId(db),
  "io.interactionScoresChunk": (db: Db, cursor: string | null, batchSize: number, selfId: string) =>
    computeInteractionScoresChunk(db, cursor, batchSize, selfId),
  "io.mergeEquivalences": (db: Db) => computeMergeEquivalences(db),
  "io.mergeEquivalencesData": (db: Db) => fetchMergeEquivalencesData(db),
  "io.autoDetectedRules": (db: Db) => computeAutoDetectedRules(db),
  "io.autoDetectData": (db: Db) => fetchAutoDetectData(db),
  "io.mergeRulesMeta": (db: Db) => readMergeRulesMeta(db),
  // ── source-stats ───────────────────────────────────────────────────
  "io.dirtyStatsSourceIds": (db: Db) => listDirtyStatsSourceIds(db),
  "io.sourceStatsRow": (db: Db, sourceId: string) => computeSourceStatsRow(db, sourceId),
  // ── merge candidates (read half of people.acceptCollapsedMergeCandidates) ─
  "io.collapsedMergeCandidates": (db: Db) => findCollapsedMergeCandidates(db),

  // ── links compute (read half of links.upsertLinkResolutions split) ─
  "io.linkResolutions": (
    db: Db,
    limit: number,
    fallbackRepresentationSourcePrefixes: string[],
    referenceOnlySourcePrefixes: string[],
    urlTargetRolesReady: boolean,
    knownUrlPatternSources: string[],
    knownUrlPatternDeclarationReady: boolean,
    expectedCollectorRosterRevision: number,
  ) =>
    computeLinkResolutions(
      db,
      limit,
      fallbackRepresentationSourcePrefixes,
      referenceOnlySourcePrefixes,
      urlTargetRolesReady,
      knownUrlPatternSources,
      knownUrlPatternDeclarationReady,
      expectedCollectorRosterRevision,
    ),
  "io.linkStats": (db: Db) => computeLinkStats(db),
  "io.linkStatsCounters": (db: Db) => readLinkStatsFromCounters(db),

  // ── snapshot absence compute (the off-writer half of the reconcile) ──────
  "io.snapshotAbsencePlan": (
    db: Db,
    providerId: string,
    sourceId: string,
    presentExternalIds: string[],
    policy: SnapshotAbsencePolicy,
    scope?: SnapshotAbsenceScope,
  ) => computeSnapshotAbsencePlan(db, providerId, sourceId, presentExternalIds, policy, scope),
  "io.staleAbsences": (db: Db, limit: number) => listStaleAbsences(db, limit),
  "io.dueAbsences": (
    db: Db,
    opts: {
      dueBefore: number;
      minObservations: number;
      limit: number;
      importPolicy?: AbsenceImportPolicy;
    },
  ) => listDueAbsences(db, opts),
  "io.pendingAbsenceCascades": (db: Db, limit: number) => listPendingAbsenceCascades(db, limit),
  "io.planAnalyticsSweep": (db: Db, candidates: AnalyticsSweepCandidate[]) =>
    planAnalyticsSweep(db, candidates),

  // ── near-dupes ─────────────────────────────────────────────────────
  // Cheap PK read on `refresh_meta` for the DF refresh OCC poll.
  "io.nearDupDfMeta": (db: Db) => readNearDupDfMeta(db),
  // Per-algo DF readiness check for the compute drip. Distinct from
  // the global OCC meta above because the algo-sweep wipes the
  // old-algo DF rows but doesn't reset the global watermark.
  "io.nearDupDfBuiltAt": (db: Db, algoVersion: string) => readNearDupDfBuiltAt(db, algoVersion),

  // ── near-dup three-phase pipeline (IO-only fetch ops) ──────────────
  "io.nearDupFetchInbox": (db: Db, batchSize: number, eligibleDocTypes: string[]) =>
    fetchNearDupInbox(db, batchSize, eligibleDocTypes),
  "io.nearDupFetchCandidates": (
    db: Db,
    signedDocs: Array<{ docId: string; bands: number[]; reason: string }>,
    algoVersion: string,
    bandCount: number,
    maxCandidatesPerDoc: number,
  ) => fetchNearDupCandidates(db, signedDocs, algoVersion, bandCount, maxCandidatesPerDoc),
  "io.nearDupFetchDfData": (db: Db, algoVersion: string) => fetchNearDupDfData(db, algoVersion),

  // ── merge-candidates three-phase pipeline (IO-only fetch) ──────────
  "io.fetchMergeCandidatesData": (db: Db) => fetchMergeCandidatesData(db),
  "io.selectTokensNeedingClassification": (db: Db, opts?: { minSpread?: number; limit?: number }) =>
    selectTokensNeedingClassification(db, opts ?? {}),

  // ── link-extraction three-phase pipeline (IO-only fetch) ───────────
  "io.fetchLinksForBatch": (db: Db, batchSize: number) => fetchLinksForBatch(db, batchSize),
  "io.resolveExtractedLinks": (
    db: Db,
    entries: ExtractedLinkBatchEntry[],
    fallbackRepresentationSourcePrefixes: string[],
    referenceOnlySourcePrefixes: string[],
    urlTargetRolesReady: boolean,
    knownUrlPatternSources: string[],
    knownUrlPatternDeclarationReady: boolean,
  ) =>
    resolveExtractedLinks(
      db,
      entries,
      fallbackRepresentationSourcePrefixes,
      referenceOnlySourcePrefixes,
      urlTargetRolesReady,
      knownUrlPatternSources,
      knownUrlPatternDeclarationReady,
    ),

  // ── date-enrichment three-phase pipeline (IO-only fetch) ───────────
  "io.fetchDateExtractionBatch": (
    db: Db,
    limit: number,
    maxChars: number,
    excludeIds: readonly string[],
  ) => fetchDateExtractionBatch(db, limit, maxChars, excludeIds),
  "io.fetchPendingMentionJudgements": (
    db: Db,
    limit: number,
    rubricVersion: string,
    modelId: string,
    now: number,
  ) => fetchPendingMentionJudgements(db, limit, rubricVersion, modelId, now),

  // ── DF snapshot three-phase pipeline (IO-only fetch) ───────────────
  "io.captureDfOccVersion": (db: Db) => captureDfOccVersion(db),
  "io.fetchDfDocChunk": (
    db: Db,
    eligibleDocTypes: string[],
    minContentLength: number,
    maxContentLength: number,
    afterId: string | null,
    limit: number,
  ) =>
    fetchDfDocChunk(
      db,
      new Set(eligibleDocTypes),
      minContentLength,
      maxContentLength,
      afterId,
      limit,
    ),
  "io.nearDupFileLikeDocsSince": (db: Db, builtAtSec: number, fileLikeDocTypes: string[]) =>
    nearDupFileLikeDocsSince(db, builtAtSec, fileLikeDocTypes),
} as const;

export type IoHandlers = typeof ioHandlers & IoJournalHandlers & IoIndexHandlers;
export type IoOpName = keyof IoHandlers;

export type IoArgs<K extends IoOpName> = IoHandlers[K] extends (db: Db, ...rest: infer A) => unknown
  ? A
  : never;

export type IoReturn<K extends IoOpName> = IoHandlers[K] extends (...args: never) => infer R
  ? R
  : never;
