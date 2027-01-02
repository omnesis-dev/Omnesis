// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { taskDocumentHidden } from "../../lab/document-policy.js";
import { decisionPayloadErasureGeneration } from "../decision-payload.js";
import { cognitionBudgetVerdict } from "../cognition/budget.js";
import { brainSourceInclusionSql } from "../source-exclusion.js";
import { unreadablePendingClaimIds } from "./unreadable-support.js";
import { rootHintScope, rootInputs, type OrientationHint } from "./root-inputs.js";
import { knowledgeNodeView, type KnowledgeNodeView } from "./node-view.js";
import { joinedKnowledgeSourceRevisionSql, knowledgeSourceRevisionSql } from "./source-revision.js";
import { WIKI_CURATION_TASK, WIKI_LOG_CURATION_TASK } from "./wiki-authoring.js";
import { CHRONOLOGICAL_LOG_REVIEW, isChronologicalLog } from "./wiki-page-shape.js";
import { oneTimePageReview } from "./related-knowledge.js";
import { knowledgeOrganizationVersion } from "./organization-context.js";
import { isHistoricalKnowledgeOwner } from "./owner-maintenance.js";
import { pendingMaintenanceClaimIds, routedClaimScope } from "./claim-maintenance.js";
import { getKnowledgeDependencies, getKnowledgeNode, getKnowledgeNodeContent } from "./storage.js";
import { knowledgeHash } from "./storage-validation.js";
import {
  assertKnowledgeDiscoveryComplete,
  requiredKnowledgeDiscoveryPhases,
} from "./discovery-completion.js";
import { isKnowledgeEvidenceReadable, pendingRemovalClause } from "./storage-source-fence.js";
import {
  listKnowledgeFrontier,
  type KnowledgeDiscoveryGate,
  type KnowledgeFrontierInput,
  type KnowledgeFrontierItem,
} from "./work.js";
import { planMaintenanceGroups } from "./planner.js";
import {
  dueOrganizationReview,
  publishedRetrievalFingerprint,
  sourceHasDiscoveryObligation,
} from "./discovery-gate.js";
import { knowledgeCueTicket, routedSourcesSql } from "./cue-index.js";
import { reviewableRouteSql } from "./route-outcomes.js";
import { pendingRouteReview } from "./route-pages.js";
import {
  discoveryDecisionState,
  judgeKnowledgeVerdict,
  type KnowledgeDecisionDeps,
} from "./decision.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery.js";
import { knowledgeSourceReadiness } from "./engine-readiness.js";
import { KnowledgeGraph } from "./engine-graph.js";
import { KnowledgeIntake } from "./engine-intake.js";
import { KnowledgeBatchPlanner } from "./engine-planning.js";
import { ownsCandidateTurn } from "./candidate-affinity.js";
import { withKnowledgeLookups } from "./read-lookups.js";
import { pendingCandidateDecisions } from "./candidate-decision.js";
import { organizationCandidatesForSource } from "./organization.js";
import {
  fitKnowledgeFrontierItem,
  fitCandidateDecisions,
  wikiInputReview,
  withWikiInputReview,
  MAX_SOURCE_FRONTIER_ITEMS,
  MAINTENANCE_INPUT_PAGE_SIZE,
  sourceOfferBytes,
  SOURCE_READ_PROGRESS_CHARS,
} from "./engine-frontier.js";
import { KnowledgeOrganization } from "./engine-organization.js";
import { captureDiscoveryScope } from "./organization-worth.js";
import {
  recoverRootNavigation,
  ROOT_NAVIGATION_RECOVERY_TASK,
  type RecoverableNavigation,
} from "./navigation-recovery.js";
import { KnowledgeUpkeep } from "./engine-upkeep.js";
import { isolatedKnowledgeRetry } from "./work-retry.js";
import { KnowledgeStorageError, type KnowledgeDependency } from "./types.js";
import { knowledgeSelectionReads, type KnowledgeSelectionReads } from "./selection-reads.js";
import type { ReconciliationMatch } from "./world-routing.js";
import type { KnowledgeService } from "./service.js";
import type { KnowledgeWriteGate } from "./writer.js";
import type { ResolvedBrainSettings } from "../config.js";
import type Database from "better-sqlite3";
import type { DiscoveryPhase } from "./discovery.js";
import type { DerivationStage } from "../../domain/DocumentDerivation.js";
import type { InterestLookup } from "../interest/engine.js";
import type { Logger } from "@omnesis/core";

export interface KnowledgeEngineDeps {
  db: Database.Database;
  writeGate: KnowledgeWriteGate;
  service: KnowledgeService;
  decisions: KnowledgeDecisionDeps;
  /** The owner's past reactions, shown to the urgency gate. Omitted, it judges without them. */
  interest?: InterestLookup;
  getSettings: () => ResolvedBrainSettings;
  clock: () => number;
  log: Logger;
  idGen?: () => string;
  contentPending?: (ids: readonly string[]) => Set<string>;
  activeDerivationStages?: () => readonly DerivationStage[];
  publishedRetrievalBoundary?: () => string | null;
  /** Whether a run is executing in this process now; omitted, only claim age tells. */
  isRunActive?: (runId: string) => boolean;
  /**
   * Where the tick's ledger-scanning selections run. The gateway passes its read
   * worker; omitted, they run synchronously on `db`.
   */
  selectionReads?: KnowledgeSelectionReads;
}
interface SourceInput {
  id: string;
  title: string;
  content: string;
  contentHash: string;
  sourceRevision: string;
  sourceCreatedAt: string | null;
  sourceUpdatedAt: string | null;
  contentTruncated?: boolean;
}
interface BatchRow {
  id: string;
  runId: string;
  status: string;
}
export interface KnowledgeFrontierView {
  batchId: string;
  done: boolean;
  organization?: ReturnType<KnowledgeOrganization["view"]>;
  candidateDecisions?: Array<{ id: string; revision: number }>;
  /**
   * Before an agent turn only: routine source work waits for the decision
   * model, which failed its last judgement, until this time. No items.
   */
  heldUntil?: number;
  items: Array<{
    id: string;
    inputFingerprint: string;
    pendingClaimIds: string[];
    pendingClaimIdsOmitted?: boolean;
    /** Total eligible pending claims when the visible list is a prefix. */
    pendingClaimCount?: number;
    possibleReplies?: Array<{ nodeId: string; claimId: string }>;
    reconciliation?: Array<{ sourceId: string; claimId: string; reason: string }>;
    inputVersions: Record<string, string | number>;
    depth: number;
    source?: SourceInput;
    /** Optional comparison for an original. Grants no read or editing access. */
    compareEarlier?: { ref: string; topic: string; statement: string; check: string };
    completionRequirements?: { requiredPhases: DiscoveryPhase[] };
    inputVersionsOmitted?: boolean;
    inputReview?: { unchangedSources: number; remaining: Record<string, string | number> };
    fetchRequired?: {
      id: string;
      kind: string;
      title: string;
      revision: string | number;
      instruction: string;
    };
    candidates?: ReturnType<typeof organizationCandidatesForSource>;
    node?: KnowledgeNodeView | null;
    orientation?: OrientationHint[];
    recoverableNavigation?: RecoverableNavigation;
    review?: boolean;
    /** Roots always reassess current orientation, even during claim-triggered repair. */
    maintenanceGoal?: "root_orientation" | "wiki_curation";
    maintenanceTask?: string;
  }>;
  interrupted?: boolean;
  /** Bounded deterministic work advanced; continue on another scheduler turn. */
  continuation?: boolean;
}
const sourceKey = (id: string) => `source:${id}`;
type DiscoveryScope = ReturnType<typeof captureDiscoveryScope>;

/**
 * Durable maintenance coordinator. The model edits state; the engine owns input
 * versions, gates, frontier expansion and completion. There is no recursive
 * model dispatch per edge, and the root aggregate is a separate coalesced job.
 */
export class KnowledgeEngine {
  private ticking = false;
  // Only the lookup version for the last few offers. No page text or
  // proposed matches. Eviction or restart costs a fresh reader lookup.
  private readonly offers = new Map<
    string,
    {
      batchId: string;
      runId: string;
      inputFingerprint: string;
      gate: KnowledgeDiscoveryGate;
      current: () => boolean;
    }
  >();
  private readonly graph: KnowledgeGraph;
  private readonly upkeep: KnowledgeUpkeep;
  private readonly planner: KnowledgeBatchPlanner;
  private readonly intake: KnowledgeIntake;
  private readonly organization: KnowledgeOrganization;
  private readonly logReview: (pageId: string) => Promise<boolean>;
  constructor(readonly deps: KnowledgeEngineDeps) {
    this.logReview = oneTimePageReview(deps.service, CHRONOLOGICAL_LOG_REVIEW, () => this.id("kw"));
    this.graph = new KnowledgeGraph(deps.db, () => deps.getSettings().knowledge.maxVisitedPerSeed);
    this.upkeep = new KnowledgeUpkeep(
      deps,
      (prefix) => this.id(prefix),
      () => this.initialRoot(),
    );
    this.intake = new KnowledgeIntake({
      deps,
      id: (prefix) => this.id(prefix),
      source: (id) => this.source(id),
      pageArcs: (id, after, limit) => this.graph.page(id, after, limit),
      roots: () => this.roots(),
    });
    this.organization = new KnowledgeOrganization({
      deps,
      id: (prefix) => this.id(prefix),
      source: (id) => this.source(id),
      frontier: (id, depth) => this.frontier(id, depth),
      arcs: (id) => this.graph.arcs(id),
      roots: () => this.roots(),
    });
    this.planner = new KnowledgeBatchPlanner({
      deps,
      initialRoot: () => this.initialRoot(),
      id: (prefix) => this.id(prefix),
      frontier: (id, depth) => this.readFrontier(id, depth),
      adjacency: async (inputs) => {
        const wanted = [...inputs];
        return this.graph.adjacency(
          wanted.length
            ? await knowledgeSelectionReads(deps).knowledgeArcs(
                wanted,
                deps.getSettings().knowledge.maxVisitedPerSeed,
              )
            : [],
        );
      },
      roots: () => this.roots(),
    });
  }
  private id(prefix: string): string {
    return `${prefix}_${this.deps.idGen?.() ?? randomUUID()}`;
  }
  /**
   * A readable source document, or null. A document from a source excluded
   * from the Brain (`brain.excludedSources`) reads as absent, so intake admits
   * no work for it, an already-batched frontier item settles without a model
   * turn, and a batch's change summary never carries its content. Only the
   * fixed projections below supply SQL. Values are bound on every read.
   */
  private readSource<T>(id: string, columns: string, ...params: number[]): T | null {
    if (!this.deps.service.tasksEnabled() && taskDocumentHidden(this.deps.db, id)) return null;
    const inclusion = brainSourceInclusionSql(
      this.deps.getSettings().excludedSources,
      "d.source_id",
    );
    return (
      this.deps.db
        .prepare<unknown[], T>(
          `SELECT ${columns}
      FROM documents d LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
      WHERE d.id=? AND COALESCE(r.deleted,0)=0 AND ${inclusion.sql}${pendingRemovalClause(this.deps.db)}`,
        )
        .get(...params, id, ...inclusion.params) ?? null
    );
  }
  private source(id: string, cap?: number): SourceInput | null {
    // SQLite text substr stops at NUL and counts code points. Three bytes
    // per UTF-16 unit cover the exact JS slice plus one unit for truncation.
    const body =
      cap === undefined ? "d.content" : "CAST(substr(CAST(d.content AS BLOB),1,?) AS TEXT)";
    const row = this.readSource<SourceInput>(
      id,
      `d.id,d.title,${body} AS content,d.content_hash AS contentHash,
       ${joinedKnowledgeSourceRevisionSql()} AS sourceRevision,
       d.source_created_at AS sourceCreatedAt,d.source_updated_at AS sourceUpdatedAt`,
      ...(cap === undefined ? [] : [3 * (cap + 1)]),
    );
    if (row && cap !== undefined) {
      row.contentTruncated = row.content.length > cap;
      row.content = row.content.slice(0, cap);
    }
    return row;
  }
  /** The batch is the driver. Stale generations and unrelated sources
   * must neither exhaust the hint limit nor fetch a whole source body. */
  private reconciliationHints(
    batchId: string,
    id: string,
    versions: Record<string, string | number>,
    pending: string[],
  ) {
    const inclusion = brainSourceInclusionSql(
      this.deps.getSettings().excludedSources,
      "d.source_id",
    );
    const tasks = this.deps.service.tasksEnabled();
    return this.deps.db
      .prepare<unknown[], { sourceId: string; claimId: string; reason: string }>(
        `
      SELECT h.source_id AS sourceId,h.claim_id AS claimId,h.reason
      FROM json_each(?) v
      CROSS JOIN knowledge_routing_hints h ON h.source_id=substr(v.key,8)
        AND h.source_revision=v.value AND h.node_id=?
      CROSS JOIN documents d ON d.id=h.source_id
      CROSS JOIN knowledge_claims c ON c.node_id=h.node_id AND c.id=h.claim_id
      WHERE substr(v.key,1,7)='source:' AND ${reviewableRouteSql("offer")}
        AND h.claim_id IN (SELECT value FROM json_each(?))
        AND ${knowledgeSourceRevisionSql()}=h.source_revision AND ${inclusion.sql}${pendingRemovalClause(this.deps.db)}
        AND NOT EXISTS(SELECT 1 FROM knowledge_source_revisions r WHERE r.document_id=d.id AND r.deleted=1)
      ORDER BY h.disposition IS NOT NULL,h.ordinal,h.source_id,h.claim_id LIMIT 16`,
      )
      .all(
        JSON.stringify(versions),
        id,
        Number(versions["node:" + id]),
        batchId,
        JSON.stringify(pending),
        ...inclusion.params,
      )
      .filter(
        (h) =>
          (tasks || !taskDocumentHidden(this.deps.db, h.sourceId)) &&
          isKnowledgeEvidenceReadable(this.deps.db, h.sourceId),
      );
  }
  /** A settings change during reader selection invalidates the reply
   * candidates, including negative results. Preserve the original tickets. */
  private async publishCueSlice(): Promise<boolean> {
    const excluded = [...this.deps.getSettings().excludedSources];
    const cues = await knowledgeSelectionReads(this.deps).knowledgePrepareCues(excluded);
    if (!cues.length) return false;
    const current = this.deps.getSettings().excludedSources;
    if (current.length === excluded.length && excluded.every((s, i) => current[i] === s))
      await this.deps.writeGate["knowledge.publishCues"](cues, excluded);
    return true;
  }
  /** A page may be new or edited since the scheduler planned this batch.
   * Help publish one bounded slice. Never spin waiting for other writes. */
  private async routeSource(
    batchId: string,
    runId: string,
    sourceId: string,
    revision: string,
    scope: DiscoveryScope,
    offeredFingerprint?: string,
  ) {
    let ticket = knowledgeCueTicket(this.deps.db);
    if (ticket === null) {
      await this.publishCueSlice();
      ticket = knowledgeCueTicket(this.deps.db);
    }
    if (!scope.current()) return null;
    const matches = await scope.matchChanges(sourceId, revision);
    if (!scope.current()) return null;
    const required = matches.filter((m) => m.reason !== "possible_reply");
    if (required.length) {
      const result = await this.deps.writeGate["knowledge.discoveryTargets"](
        {
          runFence: { batchId, runId, offeredFingerprint },
          sourceId,
          sourceRevision: revision,
          nodeIds: [...new Set(required.map((m) => m.nodeId))],
          routes: required,
        },
        this.deps.clock(),
      );
      if (result === "reroute") return result;
    }
    return { matches, ticket, scope };
  }
  /** A stored node as the Brain reads it in a frontier offer. */
  private nodeView(id: string): KnowledgeNodeView | null {
    const node = this.deps.service.fetch(id, true);
    return node ? knowledgeNodeView(node) : null;
  }

  private roots(): Set<string> {
    return new Set(
      this.deps.db
        .prepare<[], { id: string }>("SELECT id FROM knowledge_nodes WHERE kind='root'")
        .all()
        .map((row) => row.id),
    );
  }
  private frontier(id: string, depth: number, batchId?: string): KnowledgeFrontierInput | null {
    return this.readFrontier(id, depth, batchId)?.input ?? null;
  }
  private readFrontier(
    id: string,
    depth: number,
    batchId?: string,
    dependencies?: readonly KnowledgeDependency[],
  ) {
    const arrivals: string[] = [];
    let orientation: OrientationHint[] | undefined;
    const versions: Record<string, string | number> = {};
    let publishedFingerprint: string | undefined;
    let sourceDates: (string | null)[] | undefined;
    let sourceBytes = 0;
    if (id.startsWith("source:")) {
      const source = this.readSource<
        Pick<SourceInput, "sourceRevision" | "sourceCreatedAt" | "sourceUpdatedAt"> & {
          sourceBytes: number;
        }
      >(
        id.slice(7),
        `${joinedKnowledgeSourceRevisionSql()} AS sourceRevision,
         d.source_created_at AS sourceCreatedAt, d.source_updated_at AS sourceUpdatedAt,
         octet_length(d.content) AS sourceBytes`,
      );
      if (!source) return null;
      versions[id] = source.sourceRevision;
      sourceDates = [source.sourceCreatedAt, source.sourceUpdatedAt];
      sourceBytes = source.sourceBytes;
      publishedFingerprint = publishedRetrievalFingerprint(
        this.deps.db,
        id.slice(7),
        source.sourceRevision,
      );
    } else {
      const node = getKnowledgeNodeContent(this.deps.db, id);
      if (
        !node ||
        node.canonicalFields.withdrawn === true ||
        (node.kind === "loop" && !this.deps.service.tasksEnabled())
      )
        return null;
      versions[`node:${id}`] = node.revision;
      if (node.kind === "wiki" || node.kind === "root")
        versions[`organization:${id}`] = knowledgeOrganizationVersion(this.deps.db, id);
      // Selection is durable input context, not a claim-support relationship.
      // Scope it to source generations retained by this batch, or to a
      // selection whose source already settled its discovery and that is still
      // outstanding on this page. A partial edit carries unanswered pairs
      // to the new revision even when the source settled in an earlier batch.
      // An unsettled selection returns with its requeued source instead.
      if (batchId) {
        // A discovery edge can outlive the source's inclusion. Omit uncited
        // leads from both the offer and its paged input versions after opt-out.
        const inclusion = brainSourceInclusionSql(
          this.deps.getSettings().excludedSources,
          "d.source_id",
        );
        const tasks = this.deps.service.tasksEnabled();
        const discovered = this.deps.db
          .prepare<unknown[], { id: string; revision: string }>(
            `${routedSourcesSql("maintenance")}
          SELECT t.source_id AS id,t.source_revision AS revision
          FROM sources s
          CROSS JOIN documents d ON d.id=s.id
          CROSS JOIN knowledge_discovery_targets t ON t.source_id=s.id AND t.node_id=s.page
            AND t.source_revision=${knowledgeSourceRevisionSql()}
          CROSS JOIN knowledge_nodes n ON n.id=t.node_id
          WHERE s.id IS NOT NULL AND ${inclusion.sql} AND (
            EXISTS(SELECT 1 FROM knowledge_frontier f
              JOIN json_each(f.input_versions_json) v ON v.key='source:'||t.source_id
                AND v.value=t.source_revision
              WHERE f.batch_id=? AND f.node_id='source:'||t.source_id)
            OR ((t.created_at>=n.updated_at OR EXISTS(
                SELECT 1 FROM knowledge_routing_hints h
                  JOIN knowledge_claims c ON c.node_id=h.node_id AND c.id=h.claim_id
                  WHERE h.source_id=t.source_id
                  AND h.source_revision=t.source_revision AND h.node_id=t.node_id
                  AND ${reviewableRouteSql("discovery")}))
              AND EXISTS(SELECT 1 FROM knowledge_discovery_coverage c
                WHERE c.subject_id=t.source_id AND c.input_revision=t.source_revision
                  AND c.phase='interpretation' AND c.status='considered')))
          ORDER BY t.source_id`,
          )
          .all(id, ...inclusion.params, batchId, batchId);
        for (const source of discovered)
          if (
            isKnowledgeEvidenceReadable(this.deps.db, source.id) &&
            (tasks || !taskDocumentHidden(this.deps.db, source.id))
          ) {
            versions[sourceKey(source.id)] = source.revision;
            arrivals.push(source.id);
          }
      }

      if (node.kind === "root") {
        orientation = this.orientation();
        for (const candidate of orientation)
          versions[`orientation:${candidate.id}`] = candidate.meaningRevision;
      }
      const blockers =
        node.kind === "loop" && Array.isArray(node.canonicalFields.blockedBy)
          ? node.canonicalFields.blockedBy
          : [];
      for (const blocker of blockers)
        if (typeof blocker === "string") {
          versions[`blocked_by:${blocker}`] =
            getKnowledgeNodeContent(this.deps.db, blocker)?.meaningRevision ?? "missing";
        }
      // A ref has one version per snapshot, even on a page with hundreds
      // of claims pointing back to the same source. Never reuse this lookup
      // across a yield or a new request for a frontier.
      withKnowledgeLookups(this.deps.db, () => {
        const seen = new Set<string>();
        for (const dep of dependencies ?? getKnowledgeDependencies(this.deps.db, id)) {
          if (seen.has(dep.ref)) continue;
          seen.add(dep.ref);
          try {
            versions[dep.ref] = this.deps.service.referenceRevision(dep.ref);
          } catch {
            versions[dep.ref] = "missing";
          }
        }
      });
    }
    return {
      isDiscoveryTarget: arrivals.length > 0,
      sourceDates,
      sourceBytes,
      orientation,
      arrivals,
      input: {
        nodeId: id,
        inputFingerprint: publishedFingerprint ?? knowledgeHash(versions),
        inputVersions: versions,
        depth,
      },
    };
  }
  private initialRoot(): string | null {
    const root = this.deps.db
      .prepare<[], { id: string }>(
        "SELECT id FROM knowledge_nodes WHERE kind='root' AND trim(plain_text)='' LIMIT 1",
      )
      .get();
    return root && this.orientation().some((node) => node.plainText.trim()) ? root.id : null;
  }
  private orientation() {
    const cfg = this.deps.getSettings();
    return rootInputs(
      this.deps.db,
      cfg.knowledge.maxFrontierNodes,
      this.deps.service.tasksEnabled(),
      cfg.excludedSources,
    );
  }
  diagnostics() {
    return {
      work: this.deps.db
        .prepare("SELECT status,COUNT(*) AS count FROM knowledge_work GROUP BY status")
        .all(),
      batches: this.deps.db
        .prepare("SELECT status,COUNT(*) AS count FROM knowledge_batches GROUP BY status")
        .all(),
      frontier: this.deps.db
        .prepare("SELECT status,COUNT(*) AS count FROM knowledge_frontier GROUP BY status")
        .all(),
    };
  }
  private batchTier(batchId: string): string | undefined {
    return this.deps.db
      .prepare<[string], { tier: string }>("SELECT tier FROM knowledge_batches WHERE id=?")
      .get(batchId)?.tier;
  }

  private batch(batchId: string, runId: string): BatchRow {
    const batch = this.deps.db
      .prepare<[string], BatchRow>(
        "SELECT id,run_id AS runId,status FROM knowledge_batches WHERE id=?",
      )
      .get(batchId);
    if (!batch || batch.runId !== runId)
      throw new KnowledgeStorageError(
        "reference_invalid",
        "Maintenance batch is not owned by this run",
      );
    return batch;
  }

  /** Yield the writer between pages. A restart resumes the same edit before
   * intake can release its batch or offer a successor for this node. */
  private async finishRoutes(nodeId?: string) {
    if (!pendingRouteReview(this.deps.db, nodeId)) return true;
    const reads = knowledgeSelectionReads(this.deps);
    do {
      const page = await reads.knowledgeRoutePage(nodeId);
      if (!page) return true;
      const enabled = await this.deps.writeGate["knowledge.continueRouteOutcomes"](
        page,
        this.deps.getSettings().excludedSources,
      );
      if (!enabled) return false;
      // Recovery only spends one page per tick. An active save can yield
      // through every page before releasing its own frontier.
      if (!nodeId) return !pendingRouteReview(this.deps.db);
    } while (pendingRouteReview(this.deps.db, nodeId));
    return true;
  }

  /** Each scheduler tick is bounded; unfinished intake and cascades remain durable. */
  async tick(): Promise<{ cascading: boolean; enqueued: number }> {
    if (this.ticking) return { cascading: false, enqueued: 0 };
    this.ticking = true;
    try {
      const cfg = this.deps.getSettings().knowledge;
      const cascade = await this.deps.writeGate["knowledge.advanceCascade"](
        cfg.cascadeBatchSize,
        this.deps.clock(),
      );
      for (const id of [...cascade.deletedNodeIds, ...cascade.invalidatedNodeIds])
        await this.deps.service.deps.mirror?.refresh(id);
      if (cascade.pending) return { cascading: true, enqueued: 0 };
      if (!(await this.finishRoutes())) return { cascading: true, enqueued: 0 };
      const owners = await this.deps.writeGate["knowledge.syncOwners"](
        Math.min(512, cfg.cascadeBatchSize),
        this.deps.clock(),
      );
      for (const id of [...owners.updatedNodeIds, ...owners.deletedNodeIds])
        await this.deps.service.deps.mirror?.refresh(id);
      await this.upkeep.recover();
      await this.upkeep.root();
      await this.upkeep.convert();
      // Backfill existing libraries before a cold worth gate can consume their
      // answers. Each writer call admits other work between small publications.
      for (let remaining = 8; remaining > 0; remaining--) {
        if (!(await this.publishCueSlice())) break;
        if (
          remaining === 1 &&
          this.deps.db.prepare("SELECT 1 FROM knowledge_cue_pending LIMIT 1").get()
        )
          return { cascading: true, enqueued: 0 };
      }
      if (
        cognitionBudgetVerdict(this.deps.db, this.deps.getSettings().budget, this.deps.clock())
          .exhausted
      )
        return { cascading: false, enqueued: 0 };
      const publishedThrough = this.deps.publishedRetrievalBoundary?.();
      if (publishedThrough)
        await this.deps.writeGate["knowledge.reconsiderRetrieval"](
          { publishedThrough, limit: cfg.discoveryBatchSize },
          this.deps.clock(),
        );
      await this.intake.intake();
      await this.intake.bootstrap();
      await this.upkeep.reviews();
      await this.upkeep.organization();
      await this.intake.retireExcluded();
      const enqueued = await this.planner.plan();
      return { cascading: false, enqueued: enqueued + (await this.organization.plan()) };
    } finally {
      this.ticking = false;
    }
  }

  /**
   * The decision model's current outage, from its first failed judgement to
   * the next judgement that answers. In memory: a restart asks again.
   */
  private decisionOutage: { since: number; retryAt: number } | null = null;

  /**
   * The next frontier. `preflight` marks the call made before any agent turn:
   * only then can a decision outage hold routine source work instead of
   * failing open into a model run.
   */
  async next(
    batchId: string,
    runId: string,
    opts: { preflight?: boolean; unpresented?: Map<string, string> } = {},
  ): Promise<KnowledgeFrontierView> {
    // A shutdown can leave the run pending after its batch committed completion.
    // Settle that queue receipt without reopening work or resolving a backend.
    if (this.batch(batchId, runId).status === "completed")
      return { batchId, done: true, items: [] };
    if (!ownsCandidateTurn(this.deps.db, batchId)) return { batchId, done: false, items: [] };
    if (!(await this.organization.current(batchId)))
      return { batchId, done: true, interrupted: true, items: [] };
    const unpresented = opts.unpresented ?? new Map<string, string>();
    const result = await this.nextMaintenance(batchId, runId, opts.preflight === true, unpresented);
    if (!(await this.organization.current(batchId)))
      return { batchId, done: true, interrupted: true, items: [] };
    if (!ownsCandidateTurn(this.deps.db, batchId)) return { batchId, done: false, items: [] };
    const organization = this.organization.view(batchId);
    const maxChars = this.deps.getSettings().knowledge.maxFrontierChars;
    const view = fitCandidateDecisions(
      organization ? { ...result, organization } : result,
      maxChars,
    );
    if (!opts.preflight && !opts.unpresented) {
      // Direct reads use the refreshed result. The tool fences its
      // additional asynchronous selection from the start of the call.
      await this.countOffers(batchId, runId, view.items, unpresented, this.offerScope());
      return withWikiInputReview(view, maxChars, (item) => this.inputReview(batchId, runId, item));
    }
    return view;
  }

  /** The presentation write can race with an edit, withdrawal or changed
   * arrival. Check the offered fingerprint and the live wiki together. */
  inputReview(batchId: string, runId: string, item: KnowledgeFrontierView["items"][number]) {
    return this.deps.db.transaction(() => {
      const { id, inputFingerprint } = item;
      const offered = this.deps.db
        .prepare(
          `SELECT 1 FROM knowledge_frontier f JOIN knowledge_batches b ON b.id=f.batch_id
           WHERE f.batch_id=? AND f.node_id=? AND f.input_fingerprint=? AND f.status='offered'
             AND b.run_id=? AND b.status IN ('pending','running')`,
        )
        .get(batchId, id, inputFingerprint, runId);
      if (!offered) return;
      const dependencies = getKnowledgeDependencies(this.deps.db, id);
      if (dependencies.length < MAINTENANCE_INPUT_PAGE_SIZE) return;
      const fresh = this.readFrontier(id, item.depth, batchId, dependencies);
      if (
        fresh?.input.inputFingerprint !== inputFingerprint ||
        fresh.input.inputVersions["node:" + id] !== item.fetchRequired?.revision
      )
        return;
      return wikiInputReview(item, fresh.input.inputVersions, dependencies, fresh.arrivals);
    })();
  }

  offerScope() {
    return {
      tasksEnabled: this.deps.service.tasksEnabled(),
      erasureGeneration: decisionPayloadErasureGeneration(this.deps.db),
    };
  }

  /** The tool can displace items while adding temporal context. Only
   * count identities that fit. No excerpt or verdict is cached here. */
  async countOffers(
    batchId: string,
    runId: string,
    fitted: KnowledgeFrontierView["items"],
    unpresented: ReadonlyMap<string, string>,
    scope: ReturnType<KnowledgeEngine["offerScope"]>,
  ) {
    const items = fitted.filter(
      ({ id, inputFingerprint }) => unpresented.get(id) === inputFingerprint,
    );
    if (!items.length) return;
    await this.deps.writeGate["knowledge.countOffers"]({
      batchId,
      runId,
      ...scope,
      items: items.map(({ id, inputFingerprint }) => ({ id, inputFingerprint })),
    });
  }
  private async nextMaintenance(
    batchId: string,
    runId: string,
    preflight: boolean,
    unpresented: Map<string, string>,
  ): Promise<KnowledgeFrontierView> {
    if (this.batch(batchId, runId).status === "abandoned")
      return { batchId, done: true, interrupted: true, items: [] };
    if (!ownsCandidateTurn(this.deps.db, batchId)) return { batchId, done: false, items: [] };
    const cfg = this.deps.getSettings().knowledge;
    if (
      cognitionBudgetVerdict(this.deps.db, this.deps.getSettings().budget, this.deps.clock())
        .exhausted
    )
      return { batchId, done: false, items: [] };
    await this.planner.adoptOverlappingWork(batchId);
    if (this.batch(batchId, runId).status === "abandoned")
      return { batchId, done: true, interrupted: true, items: [] };
    const cascade = await this.deps.writeGate["knowledge.advanceCascade"](
      cfg.cascadeBatchSize,
      this.deps.clock(),
    );
    for (const id of [...cascade.deletedNodeIds, ...cascade.invalidatedNodeIds])
      await this.deps.service.deps.mirror?.refresh(id);
    if (cascade.pending) return { batchId, done: false, items: [] };
    let progressed = false;
    for (let pass = 0; pass < cfg.maxFrontierNodes; pass++) {
      if (this.batch(batchId, runId).status === "abandoned")
        return { batchId, done: true, interrupted: true, items: [] };
      const all = listKnowledgeFrontier(this.deps.db, batchId);
      if (all.length > cfg.maxFrontierNodes * cfg.maxVisitedPerSeed) {
        await this.deps.writeGate["knowledge.abandonBatch"](
          { batchId, notBefore: this.deps.clock() + cfg.soonDelayMs },
          this.deps.clock(),
        );
        return { batchId, done: true, interrupted: true, items: [] };
      }
      const unresolved = all.filter((item) =>
        ["pending", "offered", "deferred"].includes(item.status),
      );
      if (!unresolved.length) {
        const excluded = this.deps.getSettings().excludedSources;
        const finish = (sources: readonly string[]) =>
          this.deps.writeGate["knowledge.finishBatch"](batchId, this.deps.clock(), runId, sources);
        let done = await finish(excluded);
        // A settings change can overtake the writer. Recheck once so a newly
        // hidden decision does not defer an otherwise completed batch.
        const live = this.deps.getSettings().excludedSources;
        if (!done && JSON.stringify(live) !== JSON.stringify(excluded)) done = await finish(live);
        return {
          batchId,
          done,
          items: [],
          candidateDecisions: done
            ? []
            : pendingCandidateDecisions(
                this.deps.db,
                batchId,
                this.deps.getSettings().excludedSources,
              ),
        };
      }
      const depth = Math.min(...unresolved.map((item) => item.depth));
      const offered: KnowledgeFrontierView["items"] = [];
      let held = false;
      let waitingForTarget = false;
      let offeredSources = 0;
      let remainingSourceBytes = sourceOfferBytes(this.deps.getSettings().documentReadChars);
      let remainingChars =
        cfg.maxFrontierChars - JSON.stringify({ batchId, done: false, items: [] }).length;
      // On a retry, inputs not yet offered come first, so an input an earlier
      // attempt left pending cannot hold the offer window and starve the rest
      // of the batch. A first attempt keeps the stable order it is working in.
      // A readiness probe can prepare the exact same inputs before
      // the real request. Zero attempts means no packet included it.
      const seen = (item: KnowledgeFrontierItem) =>
        Number(item.status === "offered" && item.attempts > 0);
      const retrying =
        (this.deps.db
          .prepare<[string], { attempts: number }>("SELECT attempts FROM cognition_runs WHERE id=?")
          .get(runId)?.attempts ?? 0) > 1;
      for (const item of unresolved
        .filter((row) => row.depth === depth)
        .sort((a, b) => (retrying ? seen(a) - seen(b) : 0))
        .slice(0, cfg.maxFrontierNodes)) {
        // Bound the presented source chunk, not batch membership or independent regions.
        // Complete reads and per-source settlement need room within the run tool budget.
        if (
          item.nodeId.startsWith("source:") &&
          (offeredSources >= MAX_SOURCE_FRONTIER_ITEMS || remainingSourceBytes <= 0)
        )
          continue;
        // A retry can reach the original offer or an overlapping seed
        // before the next recovery tick. Finish the accepted edit first.
        if (!item.nodeId.startsWith("source:") && !(await this.finishRoutes(item.nodeId)))
          return { batchId, done: false, items: [] };
        if (
          !item.nodeId.startsWith("source:") &&
          getKnowledgeNodeContent(this.deps.db, item.nodeId)?.ownerId
        ) {
          // Canonical tools can leave deterministic owner projection queued.
          // Drain this owner before offering a revision that the queued update
          // would immediately supersede, without waiting for unrelated work.
          const owner = await this.deps.writeGate["knowledge.syncOwners"](
            1,
            this.deps.clock(),
            item.nodeId,
          );
          for (const id of [...owner.updatedNodeIds, ...owner.deletedNodeIds])
            await this.deps.service.deps.mirror?.refresh(id);
        }
        const current = this.readFrontier(item.nodeId, item.depth, batchId);
        if (!current) {
          await this.settle(item, runId, "unchanged", []);
          progressed = true;
          continue;
        }
        const fresh = current.input;
        if (fresh.inputFingerprint !== item.inputFingerprint) {
          await this.settle(item, runId, "unchanged", [fresh]);
          progressed = true;
          continue;
        }
        // Always admit the first original, even one larger than the soft
        // budget. Keep later sources in order and leave their decisions and
        // offers untouched. Same-depth owners can still proceed.
        if (offeredSources > 0 && current.sourceBytes > remainingSourceBytes) {
          remainingSourceBytes = 0;
          continue;
        }
        const rootMoved = () =>
          current.orientation &&
          this.frontier(item.nodeId, item.depth, batchId)?.inputFingerprint !==
            item.inputFingerprint;
        const currentNode = item.nodeId.startsWith("source:")
          ? null
          : getKnowledgeNode(this.deps.db, item.nodeId);
        if (
          currentNode &&
          isHistoricalKnowledgeOwner(this.deps.db, currentNode, this.deps.clock())
        ) {
          await this.settle(
            item,
            runId,
            "skipped",
            this.children(item.nodeId, item.depth),
            undefined,
            currentNode.revision,
          );
          progressed = true;
          continue;
        }
        // A page already shaped as a log gets one whole-page consolidation
        // review, whatever brought it into this pass. A review is that pass.
        if (
          currentNode?.kind === "wiki" &&
          item.status !== "offered" &&
          isChronologicalLog(currentNode.plainText) &&
          !this.deps.db
            .prepare(
              "SELECT 1 FROM knowledge_work WHERE batch_id=? AND subject_id=? AND reason='review'",
            )
            .get(batchId, currentNode.id) &&
          (await this.logReview(currentNode.id))
        )
          this.deps.log.info(
            `Wiki ${currentNode.id} queued for review: most of its sections are named by dates`,
          );
        if (item.nodeId.startsWith("source:")) {
          const seed = this.deps.db
            .prepare<[string, string], { inputChangedAt: number | null }>(
              "SELECT MIN(input_changed_at) AS inputChangedAt FROM knowledge_work WHERE subject_kind='source' AND subject_id=? AND input_revision=?",
            )
            .get(item.nodeId.slice(7), String(item.inputVersions[item.nodeId]));
          if (
            !knowledgeSourceReadiness(
              this.deps,
              item.nodeId.slice(7),
              seed?.inputChangedAt ?? this.deps.clock(),
            ).ready
          )
            continue;
        }
        let routing:
          | { matches: ReconciliationMatch[]; scope: DiscoveryScope; ticket: string | null }
          | undefined;
        // A page or task can move between matching and saving. Refresh the
        // whole selection once, before calling a model or counting an offer.
        let rematched = false;
        const route = async (id: string, scope: DiscoveryScope) => {
          const match = () =>
            this.routeSource(
              batchId,
              runId,
              id,
              String(item.inputVersions[item.nodeId]),
              scope,
              item.status === "offered" ? item.inputFingerprint : undefined,
            );
          let result = await match();
          if (result === "reroute" && !rematched) {
            rematched = true;
            result = await match();
          }
          if (result === "reroute") {
            waitingForTarget = true;
            this.offers.delete(item.nodeId);
          }
          return result;
        };
        if (item.status !== "offered") {
          const scope = captureDiscoveryScope(this.deps);
          const sourceId = item.nodeId.startsWith("source:") ? item.nodeId.slice(7) : null;
          const isReview = !!this.deps.db
            .prepare(
              "SELECT 1 FROM knowledge_work WHERE batch_id=? AND subject_id=? AND reason='review'",
            )
            .get(batchId, sourceId ?? item.nodeId);
          // An explicit review never asks for a discovery verdict. Check
          // readability here and read the bounded excerpt only at delivery.
          const decisionSource = sourceId !== null && !isReview ? this.source(sourceId) : null;
          const source =
            sourceId !== null && isReview
              ? this.readSource<{ id: string }>(sourceId, "d.id")
              : decisionSource;
          if (sourceId !== null && !source) {
            await this.settle(item, runId, "unchanged", []);
            progressed = true;
            continue;
          }
          const node = source ? null : this.deps.service.fetch(item.nodeId, true);
          // Only a selection in this exact readable snapshot bypasses the gate.
          const isDiscoveryTarget = current.isDiscoveryTarget;
          const rootOrientation = current.orientation;
          const isInitialRoot =
            !!rootOrientation &&
            !node!.plainText.trim() &&
            rootOrientation.some((candidate) => candidate.plainText.trim());
          // A cheap gate cannot judge root changes from opaque revision IDs alone.
          // If bounded context cannot fit, leave the decision to synthesis.
          const rootContextUnavailable =
            rootOrientation !== undefined &&
            (rootOrientation.length === 0 ||
              rootOrientation.some(
                (candidate) => candidate.contentTruncated || candidate.orientationIncomplete,
              ) ||
              JSON.stringify(rootOrientation).length > Math.min(cfg.maxFrontierChars, 24000));
          const changedInputs =
            source ||
            isReview ||
            isDiscoveryTarget ||
            isInitialRoot ||
            rootContextUnavailable ||
            node?.validity === "stale"
              ? []
              : this.batchSources(batchId);
          const settleBelow = source
            ? this.deps.getSettings().thresholds.discovery
            : this.deps.getSettings().thresholds.impact;
          // Reconcile a possible answer before the low-information classifier.
          // Persist the ordinary discovery edge so a crash or model omission
          // cannot silently drop it. Only the agent can decide its meaning.
          let ticket: string | null = null;
          if (source) {
            const result = await route(source.id, scope);
            if (result === "reroute") continue;
            if (!result) {
              progressed = true;
              continue;
            }
            routing = result;
            ticket = result.ticket;
          }
          const needsReview = (sourceId: string) =>
            dueOrganizationReview(
              this.deps.db,
              sourceId,
              String(item.inputVersions[item.nodeId]),
              this.deps.clock(),
              cfg.maxReviewIntervalMs,
            ) || sourceHasDiscoveryObligation(this.deps.db, sourceId);
          const judged = !(
            isReview ||
            isDiscoveryTarget ||
            isInitialRoot ||
            rootContextUnavailable ||
            node?.validity === "stale" ||
            (source && needsReview(source.id))
          );
          // A routine source the gate would judge waits out a decision outage
          // before any agent turn, rather than failing open into a model run.
          // Only while a decision model is assigned (an unassigned role never
          // answers, so nothing waits for it) and for at most `routineDelay`
          // from the outage's start; after that the gate fails open as before.
          const holdable =
            preflight &&
            judged &&
            !!source &&
            !!this.deps.decisions.getDecision?.() &&
            this.batchTier(batchId) === "routine";
          const outage = this.decisionOutage;
          if (
            holdable &&
            outage &&
            this.deps.clock() < outage.retryAt &&
            this.deps.clock() < outage.since + cfg.routineDelayMs
          ) {
            held = true;
            continue;
          }
          const payloadCapture = judged
            ? ((await knowledgeSelectionReads(this.deps).knowledgeDecisionPayloadSubjects(
                {
                  sourceIds: source ? [source.id] : changedInputs.map((input) => input.id),
                  nodeIds: source
                    ? []
                    : [item.nodeId, ...(rootOrientation ?? []).map((input) => input.id)],
                  nodeRevisions: node
                    ? Object.fromEntries(
                        [node, ...(rootOrientation ?? [])].map((input) => [
                          input.id,
                          input.revision,
                        ]),
                      )
                    : undefined,
                },
                scope.payloadGeneration,
              )) ?? undefined)
            : undefined;
          // Selection awaits the reader. Rebuild the input under a new
          // visibility policy before dispatching any decision request.
          if (!scope.current() || (judged && rootMoved())) {
            progressed = true;
            continue;
          }
          const verdict = !judged
            ? { score: null }
            : await judgeKnowledgeVerdict(
                this.deps.decisions,
                source ? "discovery" : "impact",
                decisionSource
                  ? discoveryDecisionState(decisionSource)
                  : {
                      inputVersions: item.inputVersions,
                      node,
                      changedInputs,
                      ...(rootOrientation ? { orientation: rootOrientation } : {}),
                    },
                {
                  runId,
                  batchId,
                  nodeId: item.nodeId,
                  threshold: settleBelow,
                  payloadCapture,
                },
              );
          // A policy change during judgement can reveal a target without
          // changing either the incoming source or the published page cues.
          if (judged && (!scope.current() || rootMoved())) {
            progressed = true;
            continue;
          }
          if (verdict.failure === "unavailable") {
            const at = this.deps.clock();
            this.decisionOutage = {
              since: this.decisionOutage?.since ?? at,
              retryAt: at + cfg.soonDelayMs,
            };
            if (holdable && at < this.decisionOutage.since + cfg.routineDelayMs) {
              held = true;
              continue;
            }
          } else if (verdict.score !== null) this.decisionOutage = null;
          const score = verdict.score;
          if (
            !isReview &&
            !isDiscoveryTarget &&
            !isInitialRoot &&
            score !== null &&
            score < settleBelow &&
            (source ? !needsReview(source.id) : node?.validity !== "stale")
          ) {
            if (!source) {
              // Skipping inspection is not verification. Its older claim
              // attestations must not survive a changed support version.
              await this.settle(item, runId, "skipped", []);
              progressed = true;
              continue;
            }
            // A concurrent edit can change a negative lookup even if its
            // ticket has already been published. Reuse this source's verdict
            // once after rematching. Under continued churn, offer the source.
            const gate = async (cueTicket: string | null) =>
              cueTicket !== null &&
              (await this.completeSource(batchId, runId, item.nodeId, item.inputFingerprint, {
                cueTicket,
                tasksEnabled: scope.tasks,
                replyTickets: scope.replyTickets,
              })) !== "reroute";
            if (await gate(ticket)) {
              progressed = true;
              continue;
            }
            const retry = await route(source.id, scope);
            if (retry === "reroute") continue;
            if (
              !retry ||
              !scope.current() ||
              (!needsReview(source.id) && (await gate(retry.ticket)))
            ) {
              progressed = true;
              continue;
            }
            routing = retry;
          }
          await this.deps.writeGate["knowledge.frontierOutcome"](
            {
              batchId,
              runId,
              nodeId: item.nodeId,
              inputFingerprint: item.inputFingerprint,
              status: "offered",
              preparing: true,
            },
            this.deps.clock(),
          );
        }
        // A claim resting on a source excluded from the Brain cannot be
        // re-checked by this run; unless its own references changed, it is
        // kept as it is rather than offered for review (unreadable-support.ts).
        const excluded = this.deps.getSettings().excludedSources;
        if (unreadablePendingClaimIds(this.deps.db, { ...item, batchId }, excluded).length > 0)
          await this.deps.writeGate["knowledge.exemptUnreadableClaims"]({
            batchId,
            runId,
            nodeId: item.nodeId,
            inputFingerprint: item.inputFingerprint,
            excluded,
          });
        // Preflight screens the input without showing it to the model.
        // A new page can turn a weak lead into a required repair while the
        // run waits. Persist those new obligations on delivery and resume,
        // including before a suspended run starts another model turn.
        if (item.status === "offered" && item.nodeId.startsWith("source:")) {
          const fresh = await route(item.nodeId.slice(7), captureDiscoveryScope(this.deps));
          if (fresh === "reroute") continue;
          routing = fresh ?? undefined;
        }
        const excerpt = item.nodeId.startsWith("source:")
          ? this.source(
              item.nodeId.slice(7),
              Math.max(
                1000,
                Math.floor(24000 / this.deps.getSettings().knowledge.maxFrontierNodes),
              ),
            )
          : null;
        if (item.nodeId.startsWith("source:") && !excerpt) {
          await this.settle(item, runId, "unchanged", []);
          progressed = true;
          continue;
        }
        const observedRoute =
          excerpt &&
          excerpt.sourceRevision === item.inputVersions[item.nodeId] &&
          routing?.scope.current()
            ? routing
            : undefined;
        if (excerpt) {
          // Routing and delivery cross writer turns. If publication won the
          // race, refresh the frontier before showing the new review phases.
          const published = publishedRetrievalFingerprint(
            this.deps.db,
            excerpt.id,
            excerpt.sourceRevision,
          );
          if (published && published !== item.inputFingerprint) {
            progressed = true;
            continue;
          }
          this.offers.delete(item.nodeId);
          if (observedRoute && observedRoute.ticket !== null) {
            if (this.offers.size >= MAX_SOURCE_FRONTIER_ITEMS)
              this.offers.delete(this.offers.keys().next().value!);
            this.offers.set(item.nodeId, {
              batchId,
              runId,
              inputFingerprint: item.inputFingerprint,
              gate: {
                cueTicket: observedRoute.ticket,
                tasksEnabled: observedRoute.scope.tasks,
                replyTickets: observedRoute.scope.replyTickets,
              },
              current: observedRoute.scope.current,
            });
          }
        }
        const possibleReplies = observedRoute
          ? observedRoute.matches
              .filter(
                (m) =>
                  m.reason === "possible_reply" &&
                  (m.kind !== "loop" || this.deps.service.tasksEnabled()),
              )
              .map(({ nodeId, claimId }) => ({ nodeId, claimId }))
          : [];
        const pendingClaimIds = pendingMaintenanceClaimIds(this.deps.db, item);
        const hints =
          excerpt || !pendingClaimIds.length
            ? []
            : this.reconciliationHints(batchId, item.nodeId, item.inputVersions, pendingClaimIds);
        // The outcome and claim exemptions above crossed writer turns.
        // Never pair a freshly rendered directory with the earlier version
        // map. An erasure must also remove its id from the offer itself.
        const rootRead = current.orientation
          ? this.readFrontier(item.nodeId, item.depth, batchId)
          : undefined;
        if (current.orientation && rootRead?.input.inputFingerprint !== item.inputFingerprint) {
          progressed = true;
          continue;
        }
        const candidate: KnowledgeFrontierView["items"][number] = {
          id: item.nodeId,
          pendingClaimIds,
          ...(hints.length ? { reconciliation: hints } : {}),
          inputFingerprint: item.inputFingerprint,
          inputVersions: item.inputVersions,
          depth: item.depth,
          ...(item.nodeId.startsWith("source:")
            ? {
                source: excerpt!,
                ...(possibleReplies.length ? { possibleReplies } : {}),
                completionRequirements: {
                  requiredPhases: requiredKnowledgeDiscoveryPhases(
                    this.deps.db,
                    item.nodeId.slice(7),
                    String(item.inputVersions[item.nodeId]),
                    this.deps.clock(),
                    this.deps.getSettings().knowledge.maxReviewIntervalMs,
                  ),
                },
                candidates: organizationCandidatesForSource(
                  this.deps.db,
                  item.nodeId.slice(7),
                  this.deps.getSettings().excludedSources,
                ),
              }
            : { node: this.nodeView(item.nodeId) }),
          ...(rootRead?.orientation
            ? { orientation: rootRead.orientation, maintenanceGoal: "root_orientation" as const }
            : {}),
          review: !!this.deps.db
            .prepare(
              "SELECT 1 FROM knowledge_work WHERE batch_id=? AND subject_id=? AND reason='review'",
            )
            .get(batchId, item.nodeId.startsWith("source:") ? item.nodeId.slice(7) : item.nodeId),
        };
        if (candidate.node?.kind === "wiki" && candidate.review) {
          candidate.maintenanceGoal = "wiki_curation";
          candidate.maintenanceTask = isChronologicalLog(candidate.node.markdown)
            ? WIKI_LOG_CURATION_TASK
            : WIKI_CURATION_TASK;
        }
        if (candidate.maintenanceGoal === "root_orientation") {
          candidate.recoverableNavigation = recoverRootNavigation(
            this.deps.db,
            item.nodeId,
            cfg.maxFrontierNodes,
            rootHintScope(
              this.deps.db,
              this.deps.service.tasksEnabled(),
              this.deps.getSettings().excludedSources,
            ),
          );
          if (candidate.recoverableNavigation)
            candidate.maintenanceTask = ROOT_NAVIGATION_RECOVERY_TASK;
        }
        const progressChars = candidate.source ? SOURCE_READ_PROGRESS_CHARS : 0;
        const fitted = fitKnowledgeFrontierItem(
          candidate,
          remainingChars - progressChars - 1,
          offered.length === 0,
        );
        if (!fitted) break;
        offered.push(fitted);
        if (item.attempts === 0) unpresented.set(item.nodeId, item.inputFingerprint);
        if (item.nodeId.startsWith("source:")) {
          offeredSources++;
          remainingSourceBytes = Math.max(0, remainingSourceBytes - current.sourceBytes);
        }
        remainingChars -= JSON.stringify(fitted).length + progressChars + 1;
      }
      if (held && this.decisionOutage) {
        const outage = this.decisionOutage;
        this.deps.log.info(
          `Maintenance batch ${batchId} waits for the decision model before its agent turn`,
        );
        return {
          batchId,
          done: false,
          items: [],
          heldUntil: Math.min(outage.retryAt, outage.since + cfg.routineDelayMs),
        };
      }
      if (offered.length) return { batchId, done: false, items: offered };
      // Let the drainer defer and refund this preflight. An immediate
      // continuation here would spin on a target still under review.
      if (waitingForTarget) return { batchId, done: false, items: [] };
    }
    return { batchId, done: false, items: [], ...(progressed ? { continuation: true } : {}) };
  }

  private batchSources(batchId: string) {
    const rows = this.deps.db
      .prepare<[string], { subject_id: string }>(
        "SELECT subject_id FROM knowledge_work WHERE batch_id=? AND subject_kind='source'",
      )
      .all(batchId);
    const cap = Math.max(500, Math.floor(24000 / Math.max(1, rows.length)));
    return rows.flatMap(({ subject_id }) => {
      const source = this.source(subject_id, cap);
      if (!source) return [];
      const { contentTruncated: _truncated, ...input } = source;
      return [input];
    });
  }
  private async settle(
    item: KnowledgeFrontierItem,
    runId: string,
    status: "skipped" | "unchanged" | "changed",
    append: KnowledgeFrontierInput[],
    resultRevision?: number,
    historicalOwnerRevision?: number,
  ): Promise<void> {
    try {
      await this.deps.writeGate["knowledge.settleFrontier"](
        {
          outcome: {
            batchId: item.batchId,
            runId,
            nodeId: item.nodeId,
            inputFingerprint: item.inputFingerprint,
            status,
            resultRevision,
          },
          append,
          historicalOwnerRevision,
        },
        this.deps.clock(),
      );
    } catch (error) {
      if (
        error instanceof KnowledgeStorageError &&
        error.code === "revision_conflict" &&
        error.message.includes("overlaps an active batch")
      ) {
        await this.deps.writeGate["knowledge.abandonBatch"](
          { batchId: item.batchId, notBefore: this.deps.clock() },
          this.deps.clock(),
        );
      } else throw error;
    }
  }
  /** Recover omitted input context without depending on a predecessor's transcript. */
  maintenanceInputs(
    batchId: string,
    runId: string,
    nodeId: string,
    after?: string,
    limit = MAINTENANCE_INPUT_PAGE_SIZE,
  ) {
    const batch = this.batch(batchId, runId);
    if (["completed", "abandoned"].includes(batch.status))
      throw new KnowledgeStorageError("revision_conflict", "Maintenance batch is no longer active");
    if (!Number.isInteger(limit) || limit < 1 || limit > MAINTENANCE_INPUT_PAGE_SIZE)
      throw new KnowledgeStorageError(
        "claim_invalid",
        `Input page limit must be between 1 and ${MAINTENANCE_INPUT_PAGE_SIZE}`,
      );
    const offered = listKnowledgeFrontier(this.deps.db, batchId).find(
      (item) => item.nodeId === nodeId && item.status === "offered",
    );
    if (!offered)
      throw new KnowledgeStorageError("revision_conflict", "Inputs require an offered frontier");
    const item = this.currentItem(batchId, nodeId, offered.inputFingerprint);
    const keys = Object.keys(item.inputVersions)
      .sort()
      .filter((key) => !after || key > after);
    const page = keys.slice(0, limit);
    return {
      inputFingerprint: item.inputFingerprint,
      inputVersions: Object.fromEntries(page.map((key) => [key, item.inputVersions[key]!])),
      ...(keys.length > limit ? { nextAfter: page.at(-1)! } : {}),
    };
  }

  private currentItem(batchId: string, nodeId: string, fingerprint: string): KnowledgeFrontierItem {
    const item = listKnowledgeFrontier(this.deps.db, batchId).find(
      (row) =>
        row.nodeId === nodeId &&
        row.inputFingerprint === fingerprint &&
        ["pending", "offered", "deferred"].includes(row.status),
    );
    if (!item)
      throw new KnowledgeStorageError("revision_conflict", "Frontier item is no longer current");
    const fresh = this.frontier(nodeId, item.depth, batchId);
    if (!fresh || fresh.inputFingerprint !== fingerprint)
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Frontier inputs changed; request the next frontier again",
      );
    return item;
  }
  private children(
    nodeId: string,
    depth: number,
    source?: { batchId: string; proposedTargets: readonly string[] },
  ): KnowledgeFrontierInput[] {
    const roots = this.roots();
    return this.graph
      .arcs(nodeId)
      .filter((arc) => !roots.has(arc.dependent))
      .flatMap((arc) => {
        const node = getKnowledgeNode(this.deps.db, arc.dependent);
        // A dependent a failed batch could not finish keeps its obligation in
        // its own isolated retry, or is parked; repeating it here would hold
        // this batch open on the same input.
        if (node && isolatedKnowledgeRetry(this.deps.db, node.id, node.revision, this.deps.clock()))
          return [];
        const dependencies = getKnowledgeDependencies(this.deps.db, arc.dependent);
        const refs = dependencies.filter(
          (dep) =>
            dep.relation !== "context" &&
            (dep.targetKind === "source" ? sourceKey(dep.targetId) : dep.targetId) === nodeId,
        );
        // Exact claim versions can stay stable while another claim on the same
        // page changes. Do not turn an unrelated claim edit into a repair task.
        const operational =
          node?.kind === "loop" &&
          Array.isArray(node.canonicalFields.blockedBy) &&
          node.canonicalFields.blockedBy.includes(nodeId);
        if (
          !nodeId.startsWith("source:") &&
          !operational &&
          node?.validity === "current" &&
          refs.length &&
          refs.every((dep) => {
            try {
              return dep.inputVersion === this.deps.service.referenceRevision(dep.ref);
            } catch {
              return false;
            }
          })
        )
          return [];
        // Bind the original discovery inputs on the first append. Otherwise
        // intake snapshots every claim once without them and again with them.
        const fresh = this.readFrontier(arc.dependent, depth + 1, source?.batchId, dependencies);
        if (!fresh) return [];
        const item: KnowledgeFrontierInput = fresh.input;
        if (
          source &&
          node?.kind === "wiki" &&
          node.validity === "current" &&
          fresh.arrivals.includes(nodeId.slice(7)) &&
          !source.proposedTargets.includes(node.id)
        ) {
          const eligible = routedClaimScope(
            this.deps.db,
            source.batchId,
            node.id,
            node.revision,
            fresh.arrivals,
            item.inputVersions,
            dependencies,
          );
          if (eligible) item.eligibleClaimIds = eligible;
        }
        return [item];
      });
  }

  async completeSource(
    batchId: string,
    runId: string,
    nodeId: string,
    inputFingerprint: string,
    gated: false | KnowledgeDiscoveryGate = false,
    phases: DiscoveryPhase[] = ["interpretation", "organization"],
    proposedTargets: string[] = [],
    retrievalBoundary?: string,
  ): Promise<void | "reroute"> {
    this.batch(batchId, runId);
    if (!nodeId.startsWith("source:"))
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Discovery completion requires a source frontier",
      );
    const item = this.currentItem(batchId, nodeId, inputFingerprint);
    if (!gated && item.status !== "offered")
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Read the offered source before completing discovery",
      );
    const sourceId = nodeId.slice(7);
    const sourceRevision = String(item.inputVersions[nodeId]);
    assertKnowledgeDiscoveryComplete(
      this.deps.db,
      sourceId,
      sourceRevision,
      phases,
      this.deps.clock(),
      this.deps.getSettings().knowledge.maxReviewIntervalMs,
    );
    if (proposedTargets.length)
      await this.deps.writeGate["knowledge.discoveryTargets"](
        {
          runFence: { batchId, runId, offeredFingerprint: inputFingerprint },
          sourceId,
          sourceRevision,
          nodeIds: proposedTargets,
        },
        this.deps.clock(),
      );
    // Even an explicit "considered" can otherwise miss a page published
    // during the turn. Rebuild the children after matching and commit under
    // the same fence as the cheap gate. Retry once locally, never re-judge.
    const receipt = this.offers.get(nodeId);
    if (receipt?.batchId === batchId && receipt.runId === runId) this.offers.delete(nodeId);
    for (let attempt = 0; attempt < (gated ? 1 : 2); attempt++) {
      let gate = gated;
      if (
        !gate &&
        attempt === 0 &&
        receipt?.batchId === batchId &&
        receipt.runId === runId &&
        receipt.inputFingerprint === inputFingerprint &&
        receipt.current() &&
        receipt.gate.cueTicket === knowledgeCueTicket(this.deps.db)
      )
        gate = receipt.gate;
      if (!gate) {
        const scope = captureDiscoveryScope(this.deps);
        const result = await this.routeSource(
          batchId,
          runId,
          sourceId,
          sourceRevision,
          scope,
          inputFingerprint,
        );
        if (!result || result === "reroute" || result.ticket === null || !scope.current()) continue;
        gate = {
          cueTicket: result.ticket,
          tasksEnabled: scope.tasks,
          replyTickets: scope.replyTickets,
        };
      }
      const outcome = await this.settleDiscovery(item, runId, gate, {
        gated: !!gated,
        phases,
        proposedTargets,
        retrievalBoundary,
      });
      if (outcome !== "reroute") return;
    }
    return "reroute";
  }

  private async settleDiscovery(
    item: KnowledgeFrontierItem,
    runId: string,
    gate: KnowledgeDiscoveryGate,
    {
      gated,
      phases,
      proposedTargets,
      retrievalBoundary,
    }: {
      gated: boolean;
      phases: DiscoveryPhase[];
      proposedTargets: string[];
      retrievalBoundary?: string;
    },
  ): Promise<void | "reroute"> {
    const { batchId, nodeId, inputFingerprint } = item;
    const sourceId = nodeId.slice(7);
    const sourceRevision = String(item.inputVersions[nodeId]);
    const children = gated ? [] : this.children(nodeId, item.depth, { batchId, proposedTargets });
    const cfg = this.deps.getSettings().knowledge;
    const region = children.length
      ? planMaintenanceGroups(
          [
            {
              id: nodeId,
              revision: inputFingerprint,
              changedAt: 0,
              dueAt: 0,
              tier: "immediate",
              targets: children.map((child) => child.nodeId),
            },
          ],
          (id) => this.graph.arcs(id).map((arc) => arc.dependent),
          this.roots(),
          { maxSeeds: 1, maxVisitedPerSeed: cfg.maxVisitedPerSeed },
        )[0]!.nodes
      : [];
    try {
      return await this.deps.writeGate["knowledge.settleFrontier"](
        {
          gate,
          outcome: {
            batchId,
            runId,
            nodeId,
            inputFingerprint,
            status: gated ? "skipped" : "changed",
          },
          append: children,
          regionNodeIds: region,
          requiredDiscovery: {
            subjectId: sourceId,
            inputRevision: sourceRevision,
            retryMs: this.deps.getSettings().knowledge.maxReviewIntervalMs,
          },
          coverage: [...new Set(phases)].map((phase) => ({
            subjectId: sourceId,
            inputRevision: sourceRevision,
            phase,
            policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
            status: gated ? "gated" : "considered",
            ...(!gated && retrievalBoundary ? { retrievalBoundary } : {}),
            ...(gated
              ? {
                  reconsiderAt:
                    this.deps.clock() + this.deps.getSettings().knowledge.maxReviewIntervalMs,
                }
              : {}),
          })),
        },
        this.deps.clock(),
      );
    } catch (error) {
      if (
        error instanceof KnowledgeStorageError &&
        error.code === "revision_conflict" &&
        error.message.includes("overlaps an active batch")
      ) {
        const released = await this.deps.writeGate["knowledge.abandonBatch"](
          {
            batchId,
            notBefore: this.deps.clock(),
            discoveryHandoff: { runId, sourceId, offeredFingerprint: inputFingerprint },
          },
          this.deps.clock(),
        );
        // The selection survived the collision, but settlement rolled back.
        // End a paid discovery turn only after the writer has requeued it.
        if (!released) throw error;
        if (!gated)
          throw new KnowledgeStorageError(
            "maintenance_handoff",
            "Another maintenance run owns the discovered target. Discovery was requeued. This turn is finished.",
          );
        return;
      } else throw error;
    }
  }

  /** Same frontier check used by saveNode, exposed before caller-side paid checks. */
  preflightSaveNode(batchId: string, runId: string, nodeId: string, inputFingerprint: string) {
    this.batch(batchId, runId);
    const item = this.currentItem(batchId, nodeId, inputFingerprint);
    if (item.status !== "offered")
      throw new KnowledgeStorageError("claim_invalid", "Save must match an offered synthesis node");
    return item;
  }

  /** A successful canonical write, not an agent's declaration, determines changed versus unchanged. */
  async saveNode(
    batchId: string,
    runId: string,
    nodeId: string,
    inputFingerprint: string,
    input: Parameters<KnowledgeService["save"]>[0],
    reviewedClaimIds?: readonly string[],
    runFence?: import("./run-fence.js").KnowledgeRunFence,
    placementAssessment?: import("./placement-assessment.js").KnowledgePlacementAssessment,
    outcomeFence?: import("../storage/outcome-write-fence.js").OutcomeWriteFence,
    curationDeferral?: NonNullable<
      import("./types.js").SaveKnowledgeNodeInput["maintenance"]
    >["curationDeferral"],
    memo?: import("./service.js").KnowledgeVerificationMemo,
    routeReads?: readonly import("./route-outcomes.js").RouteRead[],
  ) {
    const item = this.preflightSaveNode(batchId, runId, nodeId, inputFingerprint);
    if (item.nodeId !== input.id)
      throw new KnowledgeStorageError("claim_invalid", "Save must match an offered synthesis node");
    const result = await this.deps.service.save(
      {
        ...input,
        maintenance: {
          batchId,
          runId,
          inputFingerprint,
          reviewedClaimIds,
          ...(routeReads?.length ? { routeReads } : {}),
          placementAssessment,
          curationDeferral,
          placementRetryDelayMs: this.deps.getSettings().knowledge.routineDelayMs,
        },
      },
      undefined,
      runFence,
      outcomeFence,
      memo,
    );
    if (!(await this.finishRoutes(nodeId)))
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Reconciliation paused while the Brain is disabled",
      );
    const pending = pendingMaintenanceClaimIds(this.deps.db, item);
    const append = result.meaningChanged ? this.children(nodeId, item.depth) : [];
    if (pending.length) {
      const successor = this.frontier(nodeId, item.depth, batchId);
      if (successor) append.unshift({ ...successor, eligibleClaimIds: pending });
    }
    await this.settle(
      item,
      runId,
      result.meaningChanged ? "changed" : "unchanged",
      append,
      pending.length || result.curationDeferral || result.placementAssessment?.status === "deferred"
        ? undefined
        : result.node.revision,
    );
    // Settlement yields to the writer too: recheck before exposing saved prose.
    const current = getKnowledgeNode(this.deps.db, nodeId);
    if (!current)
      throw new KnowledgeStorageError(
        "reference_invalid",
        "Saved synthesis is no longer available",
      );
    if (current.revision !== result.node.revision)
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Saved synthesis changed during settlement",
      );
    return { ...result, node: current };
  }
}
