// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { cognitionBudgetVerdict } from "../cognition/budget.js";
import { brainSourceInclusionSql } from "../source-exclusion.js";
import {
  candidateAffinity,
  candidateBatchWork,
  candidateCoordinationKeys,
} from "./candidate-affinity.js";
import { knowledgeSourceRevisionSql } from "./source-revision.js";
import { knowledgeDecisionErasureGeneration } from "./decision-debug.js";
import { knowledgeSelectionReads } from "./selection-reads.js";

import { judgeKnowledgeVerdict, knowledgeUrgencyState } from "./decision.js";
import { knowledgeSourceReadiness } from "./engine-readiness.js";
import {
  scheduleKnowledgeChange,
  KNOWLEDGE_AWAITING_URGENCY,
  planMaintenanceGroups,
  packMaintenanceGroups,
  MaintenancePlanLimitError,
  type MaintenanceAdjacency,
  type MaintenanceGroup,
  type MaintenanceSeed,
} from "./planner.js";
import { KnowledgeStorageError } from "./types.js";
import {
  waitingForKnowledgeRetry,
  type KnowledgeFrontierInput,
  type KnowledgeWork,
} from "./work.js";
import type { KnowledgeEngineDeps } from "./engine.js";

interface PlanningContext {
  initialRoot: () => string | null;
  deps: KnowledgeEngineDeps;
  id: (prefix: string) => string;
  frontier: (
    id: string,
    depth: number,
  ) => {
    input: KnowledgeFrontierInput;
    sourceDates?: readonly (string | null)[];
  } | null;
  /** Dependents for one synchronous planning pass, with `inputs` read up front. */
  adjacency: (inputs: Iterable<string>) => Promise<MaintenanceAdjacency>;
  roots: () => Set<string>;
}
const sourceKey = (id: string) => `source:${id}`;
const RECENT_SOURCE_WINDOW_MS = 7 * 86_400_000;
/** The graph input a work item's subject is. */
const target = (item: KnowledgeWork) =>
  item.subjectKind === "source" ? sourceKey(item.subjectId) : item.subjectId;

/** Planning and late admission share the same durable component reservations. */
export class KnowledgeBatchPlanner {
  /**
   * When work awaiting an urgency verdict is next judged again. A judgement
   * that comes back empty means the decision model is still unavailable, so
   * the rest waits a soon delay instead of asking it again every tick. In
   * memory: a restart asks once more.
   */
  private urgencyRetryAt = 0;
  constructor(private readonly context: PlanningContext) {}
  async plan(): Promise<number> {
    const cfg = this.context.deps.getSettings().knowledge;
    const reads = knowledgeSelectionReads(this.context.deps);
    const workWindow = cfg.maxSeeds * cfg.maxVisitedPerSeed;
    let work = await reads.knowledgePlanningWork(workWindow);
    if (!work.length) return 0;
    // Refresh only stale/missing subjects. Healthy older work cannot monopolize
    // the reconciliation window when there is a large backlog.
    const stale = await reads.knowledgeStaleWork(512);
    if (stale.length) {
      await this.context.deps.writeGate["knowledge.refreshWork"](stale, this.context.deps.clock());
      work = await reads.knowledgePlanningWork(workWindow);
    }
    // Classify only settled evidence, before deciding whether its tier is due.
    // Held work starts in the latest tier so an urgency verdict can promote it;
    // so does work scheduled while no verdict was available, judged again
    // while the decision model answers.
    const rejudge =
      !!this.context.deps.decisions.getDecision?.() &&
      this.context.deps.clock() >= this.urgencyRetryAt;
    for (const item of work
      .filter(
        (item) =>
          item.subjectKind === "source" &&
          (["pending_content", "derivation"].includes(item.lastError ?? "") ||
            (rejudge && item.lastError === KNOWLEDGE_AWAITING_URGENCY)),
      )
      .slice(0, cfg.discoveryBatchSize)) {
      const awaiting = item.lastError === KNOWLEDGE_AWAITING_URGENCY;
      if (awaiting && this.context.deps.clock() < this.urgencyRetryAt) continue;
      if (!knowledgeSourceReadiness(this.context.deps, item.subjectId, item.inputChangedAt).ready)
        continue;
      const now = this.context.deps.clock();
      if (
        cognitionBudgetVerdict(this.context.deps.db, this.context.deps.getSettings().budget, now)
          .exhausted
      )
        break;
      const erasureGeneration = this.context.deps.decisions.record
        ? knowledgeDecisionErasureGeneration(this.context.deps.db)
        : 0;
      // An excluded source is never judged; its work is retired before planning.
      const included = brainSourceInclusionSql(
        this.context.deps.getSettings().excludedSources,
        "d.source_id",
      );
      const source = this.context.deps.db
        .prepare<
          unknown[],
          { title: string; content: string; contentHash: string; sourceRevision: string }
        >(
          `SELECT title,content,content_hash AS contentHash,${knowledgeSourceRevisionSql()} AS sourceRevision FROM documents d WHERE id=? AND ${included.sql}`,
        )
        .get(item.subjectId, ...included.params);
      if (!source || source.sourceRevision !== item.inputRevision) continue;
      const decisionId = this.context.deps.decisions.record ? this.context.id("kd") : undefined;
      const { score, failure } = await judgeKnowledgeVerdict(
        this.context.deps.decisions,
        "urgency",
        await knowledgeUrgencyState(
          { documentId: item.subjectId, title: source.title, content: source.content },
          this.context.deps.interest,
        ),
        {
          nodeId: `source:${item.subjectId}`,
          ...(decisionId
            ? {
                id: decisionId,
                urgencyCapture: {
                  sourceId: item.subjectId,
                  inputRevision: item.inputRevision,
                  erasureGeneration,
                  policy: {
                    immediateThreshold: cfg.immediateThreshold,
                    soonThreshold: cfg.soonThreshold,
                    soonDelayMs: cfg.soonDelayMs,
                    routineDelayMs: cfg.routineDelayMs,
                  },
                },
              }
            : {}),
        },
      );
      const retryUrgency = score === null && failure !== "input_limit";
      if (awaiting && retryUrgency) {
        // Still no verdict: the work keeps its routine schedule and its mark.
        this.urgencyRetryAt = now + cfg.soonDelayMs;
        continue;
      }
      try {
        await this.context.deps.writeGate["knowledge.enqueue"](
          {
            ...item,
            ...scheduleKnowledgeChange(score, item.createdAt, cfg),
            ...(decisionId
              ? { urgencyDecision: { id: decisionId, anchorAt: item.createdAt } }
              : {}),
            ...(retryUrgency ? { readinessReason: KNOWLEDGE_AWAITING_URGENCY } : {}),
          },
          now,
        );
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError && error.code === "revision_conflict"))
          throw error;
      }
    }
    work = await reads.knowledgePlanningWork(workWindow);
    const byId = new Map(work.map((item) => [item.id, item]));
    const arcs = await this.context.adjacency(work.map(target));
    const roots = this.context.roots();
    const affinityKeys = candidateCoordinationKeys(this.context.deps.db, work);
    const seed = (item: KnowledgeWork): MaintenanceSeed => ({
      id: item.id,
      revision: item.inputRevision,
      changedAt: item.createdAt,
      dueAt: item.dueAt,
      tier: item.tier,
      targets: [target(item)],
      coordinationKeys: affinityKeys(item.id),
    });
    // Work a failed batch left unfinished is planned alone below, so it can
    // neither hold a fresh region's batch open nor ride in on its deadline.
    const now = this.context.deps.clock();
    let eligible = work.filter(
      (item) => item.failures === 0 && !waitingForKnowledgeRetry(item, now),
    );
    let groups: ReturnType<typeof planMaintenanceGroups> = [];
    while (eligible.length) {
      try {
        groups = planMaintenanceGroups(eligible.map(seed), arcs, roots, {
          ...cfg,
          maxSeeds: cfg.maxSeeds * cfg.maxVisitedPerSeed,
        });
        break;
      } catch (error) {
        if (!(error instanceof MaintenancePlanLimitError)) throw error;
        this.context.deps.log.warn(
          "Knowledge maintenance region exceeds its configured bound; affected seed remains pending",
        );
        if (error.limit !== "region" || !error.seedId) return 0;
        eligible = eligible.filter((item) => item.id !== error.seedId);
      }
    }
    const initialRoot = this.context.initialRoot();
    let enqueued = 0;
    // Unrelated routine source changes share a run, up to `maxSeeds` sources
    // and one seed's region bound, instead of paying a run's fixed prompt
    // each. Urgent tiers, node work, retries (excluded above), work not yet
    // due or ready, and regions an active batch holds keep their own batches.
    const reserved = this.context.deps.db.prepare(
      "SELECT 1 FROM knowledge_batch_regions r JOIN knowledge_batches b ON b.id=r.batch_id WHERE r.node_id=? AND b.status NOT IN ('completed','abandoned') LIMIT 1",
    );
    const packed = packMaintenanceGroups(
      groups,
      (group) =>
        group.tier === "routine" &&
        group.dueAt <= now &&
        group.seeds.every((seed) => {
          const item = byId.get(seed.id)!;
          return (
            item.subjectKind === "source" &&
            item.failures === 0 &&
            knowledgeSourceReadiness(this.context.deps, item.subjectId, item.inputChangedAt).ready
          );
        }) &&
        !group.nodes.some((node) => reserved.get(node)),
      { maxSeeds: cfg.maxSeeds, maxNodes: cfg.maxVisitedPerSeed },
    );
    for (const group of packed) {
      if (!(await this.admit(group, group.seeds.slice(0, cfg.maxSeeds), byId, initialRoot)))
        continue;
      enqueued++;
      if (!groups.includes(group))
        this.context.deps.log.info(
          `Packed ${group.seeds.length} unrelated routine source changes into one maintenance batch`,
        );
    }
    for (const item of work) {
      if (item.failures === 0 || item.dueAt > this.context.deps.clock()) continue;
      let solo: ReturnType<typeof planMaintenanceGroups>[number] | undefined;
      try {
        // Admissions above awaited the writer, so this pass reads arcs afresh.
        solo = planMaintenanceGroups([seed(item)], await this.context.adjacency([]), roots, {
          ...cfg,
          maxSeeds: 1,
        })[0];
      } catch (error) {
        if (!(error instanceof MaintenancePlanLimitError)) throw error;
        continue;
      }
      if (solo && (await this.admit(solo, solo.seeds, byId, initialRoot))) enqueued++;
    }
    return enqueued;
  }

  /** Start one batch for a due, ready group; false when it is not admitted now. */
  private async admit(
    group: MaintenanceGroup,
    groupSeeds: readonly MaintenanceSeed[],
    byId: ReadonlyMap<string, KnowledgeWork>,
    initialRoot: string | null,
  ): Promise<boolean> {
    if (group.dueAt > this.context.deps.clock()) return false;
    if (
      group.seeds.some((seed) => {
        const item = byId.get(seed.id)!;
        return (
          item.subjectKind === "source" &&
          !knowledgeSourceReadiness(this.context.deps, item.subjectId, item.inputChangedAt).ready
        );
      })
    )
      return false;
    const seeds = groupSeeds.map((seed) => byId.get(seed.id)!);
    for (const seed of seeds)
      if (seed.lastError)
        await this.context.deps.writeGate["knowledge.enqueue"](seed, this.context.deps.clock());
    const frontier: KnowledgeFrontierInput[] = [];
    // Use only the admitted seeds and the dates on their authorized revisions.
    // A new local receipt can describe an old import. An old record can have a
    // current edit. Dates are a scheduling hint, never evidence of urgency.
    const at = this.context.deps.clock();
    const since =
      at -
      Math.min(RECENT_SOURCE_WINDOW_MS, this.context.deps.getSettings().knowledge.recentWindowMs);
    let recentSourceWorkId: string | undefined;
    for (const seed of seeds) {
      const item = this.context.frontier(
        seed.subjectKind === "source" ? sourceKey(seed.subjectId) : seed.subjectId,
        0,
      );
      if (!item) continue;
      frontier.push(item.input);
      if (
        !recentSourceWorkId &&
        group.tier === "routine" &&
        seed.subjectKind === "source" &&
        seed.reason === "change" &&
        seed.failures === 0 &&
        seed.dueAt <= at &&
        item.input.inputVersions[item.input.nodeId] === seed.inputRevision &&
        item.sourceDates?.some((stamp) => {
          const time = stamp ? Date.parse(stamp) : NaN;
          return time >= since && time <= at;
        })
      )
        recentSourceWorkId = seed.id;
    }
    if (!frontier.length) return false;
    const batchId = this.context.id("kb");
    const runId = this.context.id("cog");
    try {
      // Ready urgent work inherits priority into the region owner even when
      // its seed capacity is full and adoption must wait for that run.
      const now = this.context.deps.clock();
      const dueWork = group.seeds
        .map((seed) => byId.get(seed.id)!)
        .filter(
          (item) =>
            item.dueAt <= now && !["pending_content", "derivation"].includes(item.lastError ?? ""),
        );
      const witness =
        dueWork.find((item) => item.tier === "immediate") ??
        dueWork.find((item) => item.tier === "soon");
      if (witness)
        await this.context.deps.writeGate["knowledge.promoteBlockingBatches"](
          {
            work: {
              id: witness.id,
              generation: witness.generation,
              inputRevision: witness.inputRevision,
            },
            regionNodeIds: group.nodes,
          },
          this.context.deps.clock(),
        );
      await this.context.deps.writeGate["knowledge.startBatch"](
        {
          id: batchId,
          runId,
          tier: group.tier,
          work: seeds.map((seed) => ({
            id: seed.id,
            generation: seed.generation,
            inputRevision: seed.inputRevision,
          })),
          regionNodeIds: group.nodes,
          frontier,
        },
        {
          id: runId,
          kind: "synthesis",
          payload: {
            focus: "knowledge-maintenance",
            batchId,
            ...(recentSourceWorkId ? { recentSourceWorkId } : {}),
            ...(initialRoot &&
            seeds.some((seed) => seed.subjectKind === "node" && seed.subjectId === initialRoot)
              ? { schedulingClass: "initial-root" }
              : {}),
          },
          notBefore: group.dueAt,
        },
        this.context.deps.clock(),
      );
      return true;
    } catch (err) {
      if (err instanceof KnowledgeStorageError && err.code === "revision_conflict") return false;
      throw err;
    }
  }

  async adoptOverlappingWork(batchId: string): Promise<void> {
    const cfg = this.context.deps.getSettings().knowledge;
    const existing = this.context.deps.db
      .prepare<[string], { count: number }>(
        "SELECT COUNT(*) AS count FROM knowledge_work WHERE batch_id=?",
      )
      .get(batchId)!.count;
    if (existing >= cfg.maxSeeds) return;
    // A retry of work a failed batch left unfinished stays alone.
    if (
      this.context.deps.db
        .prepare("SELECT 1 FROM knowledge_work WHERE batch_id=? AND failures>0 LIMIT 1")
        .get(batchId)
    )
      return;
    const owned = this.context.deps.db
      .prepare<[string], { node_id: string }>(
        "SELECT node_id FROM knowledge_batch_regions WHERE batch_id=?",
      )
      .all(batchId)
      .map((row) => row.node_id);
    const work = (
      await knowledgeSelectionReads(this.context.deps).knowledgePlanningWork(
        cfg.maxSeeds * cfg.maxVisitedPerSeed,
      )
    ).filter(
      (item) => item.failures === 0 && !waitingForKnowledgeRetry(item, this.context.deps.clock()),
    );
    if (!work.length) return;
    const arcs = await this.context.adjacency([...owned, ...work.map(target)]);
    const affinityKeys = candidateCoordinationKeys(this.context.deps.db, work),
      roots = this.context.roots();
    let groups;
    try {
      groups = planMaintenanceGroups(
        [
          {
            id: "active-region",
            revision: "current",
            changedAt: 0,
            dueAt: 0,
            tier: "immediate",
            targets: owned,
            coordinationKeys: candidateAffinity(
              this.context.deps.db,
              candidateBatchWork(this.context.deps.db, batchId),
            ).keys,
          },
          ...work.map((item) => ({
            id: item.id,
            revision: item.inputRevision,
            changedAt: item.createdAt,
            dueAt: item.dueAt,
            tier: item.tier,
            targets: [target(item)],
            coordinationKeys: affinityKeys(item.id),
          })),
        ],
        arcs,
        roots,
        {
          maxSeeds: cfg.maxSeeds * cfg.maxVisitedPerSeed + 1,
          maxVisitedPerSeed: cfg.maxSeeds * cfg.maxVisitedPerSeed,
        },
      );
    } catch (error) {
      if (error instanceof MaintenancePlanLimitError) return;
      throw error;
    }
    const group = groups.find((candidate) =>
      candidate.seeds.some((seed) => seed.id === "active-region"),
    )!;
    const ids = new Set(group.seeds.map((seed) => seed.id));
    const adopted = work.filter((item) => ids.has(item.id)).slice(0, cfg.maxSeeds - existing);
    if (!adopted.length) return;
    const frontier = adopted.flatMap((item) => {
      const next = this.context.frontier(
        item.subjectKind === "source" ? sourceKey(item.subjectId) : item.subjectId,
        0,
      );
      return next ? [next.input] : [];
    });
    try {
      await this.context.deps.writeGate["knowledge.adoptWork"](
        {
          batchId,
          regionNodeIds: group.nodes,
          work: adopted.map((item) => ({
            id: item.id,
            generation: item.generation,
            inputRevision: item.inputRevision,
          })),
          frontier,
        },
        this.context.deps.clock(),
      );
    } catch (error) {
      if (error instanceof KnowledgeStorageError && error.code === "revision_conflict") {
        if (error.message.includes("overlaps an active batch"))
          await this.context.deps.writeGate["knowledge.abandonBatch"](
            { batchId, notBefore: this.context.deps.clock() },
            this.context.deps.clock(),
          );
      } else throw error;
    }
  }
}
