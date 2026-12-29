// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { excludedDocumentIds } from "../source-exclusion.js";
import { knowledgeCueTicket } from "./cue-index.js";
import {
  getOrganizationCohortForBatch,
  isOrganizationCohortCurrent,
  narrowOrganizationSelection,
  type OrganizationCohortSelection,
  type SubjectCohortTally,
} from "./organization-cohorts.js";
import {
  planMaintenanceGroups,
  MaintenancePlanLimitError,
  type MaintenanceArc,
} from "./planner.js";
import {
  captureDiscoveryScope,
  lowWorthOrganizationSources,
  type OrganizationWorthSource,
} from "./organization-worth.js";
import { knowledgeSelectionReads } from "./selection-reads.js";
import { KnowledgeStorageError } from "./types.js";
import type { KnowledgeFrontierInput } from "./work.js";
import type { KnowledgeEngineDeps } from "./engine.js";

interface OrganizationContext {
  deps: KnowledgeEngineDeps;
  id: (prefix: string) => string;
  frontier: (id: string, depth: number) => KnowledgeFrontierInput | null;
  arcs: (id: string) => MaintenanceArc[];
  roots: () => Set<string>;
  source: (id: string) => OrganizationWorthSource | null;
}
/** Why a selected cohort did not start. */
export type OrganizationDropReason =
  "unreadable_source" | "region_limit" | "seed_limit" | "revision_conflict";
interface FittedCohort {
  selection: OrganizationCohortSelection;
  frontier: KnowledgeFrontierInput[];
  regionNodeIds: string[];
  shed: number;
}
type Settings = ReturnType<KnowledgeEngineDeps["getSettings"]>["knowledge"];

/** Explicit joint discovery grouping; cohort membership never adds graph edges. */
export class KnowledgeOrganization {
  private nextSelectionAt = 0;
  /**
   * Selections that could not start, until they may be tried again: subjects
   * by anchor outcome, other selections (retries, chronological cohorts) by
   * input fingerprint.
   */
  private readonly passedOver = new Map<string, number>();
  /** The last line logged per report kind, so a repeated state is not logged every tick. */
  private readonly lastReports = new Map<"subjects", { key: string; at: number }>();
  constructor(private readonly context: OrganizationContext) {}
  async plan(): Promise<number> {
    const { deps } = this.context;
    const cfg = deps.getSettings().knowledge;
    if (cfg.maxSeeds < 2) return 0;
    const now = deps.clock();
    // Empty selections must not rescan settled history on every scheduler tick.
    // Restarting costs one read, while persisted cohorts retain model admission backoff.
    if (now < this.nextSelectionAt) return 0;
    this.nextSelectionAt = now + Math.max(1000, Math.min(60000, cfg.routineDelayMs));
    for (const [key, until] of this.passedOver) if (until <= now) this.passedOver.delete(key);
    // A selection that cannot start is passed over and the next candidate is
    // tried on the same tick, so a failing selection never consumes the tick
    // that a later candidate (a subject behind a retry) could have used.
    for (let attempt = 0; attempt < MAX_SELECTIONS_PER_TICK; attempt++) {
      const outcome = await this.attempt(now, cfg);
      if (outcome !== "dropped") return outcome;
    }
    return 0;
  }

  private async attempt(now: number, cfg: Settings): Promise<0 | 1 | "dropped"> {
    const { deps } = this.context;
    const skipped = (prefix: string) =>
      [...this.passedOver.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    // Subjects are paced like soon work: an important matter without a page
    // should not wait behind the routine cadence of chronological cohorts.
    const subjectIntervalMs = deps.service.tasksEnabled()
      ? Math.max(60000, cfg.soonDelayMs)
      : undefined;
    const { selection, tally } = await knowledgeSelectionReads(deps).knowledgeOrganizationCohort({
      now,
      limit: Math.min(8, cfg.maxSeeds),
      intervalMs: Math.max(60000, cfg.routineDelayMs),
      retryMs: Math.max(60000, cfg.maxReviewIntervalMs),
      excludedSources: deps.getSettings().excludedSources,
      subjectIntervalMs,
      skipSubjects: subjectIntervalMs === undefined ? [] : skipped(SUBJECT_KEY),
      skipFingerprints: skipped(FINGERPRINT_KEY),
    });
    // An opt-out may have overtaken a read on the worker. Reselect without
    // subject grouping or a released retry that came from such a group.
    if (subjectIntervalMs !== undefined && !deps.service.tasksEnabled()) return "dropped";
    if (tally.evaluated && !selection?.subjectLoopId) this.reportSubjects(tally, now, cfg);
    if (!selection) return 0;
    if (
      excludedDocumentIds(
        deps.db,
        deps.getSettings().excludedSources,
        Object.keys(selection.sourceVersions),
      ).size
    )
      return "dropped";
    const screened = await this.screenWorth(selection, now);
    if (!screened || (subjectIntervalMs !== undefined && !deps.service.tasksEnabled()))
      return "dropped";
    const fitted = this.fit(screened, now, cfg);
    if (typeof fitted === "string") return this.drop(selection, fitted, now, cfg);
    const chosen = fitted.selection;
    try {
      await deps.writeGate["knowledge.startOrganization"](
        {
          ...chosen,
          excludedSources: deps.getSettings().excludedSources,
          id: this.context.id("ko"),
          batchId: this.context.id("kb"),
          runId: this.context.id("cog"),
          workPrefix: this.context.id("kw"),
          intervalMs: Math.max(60000, cfg.routineDelayMs),
          retryMs: Math.max(60000, cfg.maxReviewIntervalMs),
          // A chronological choice must not consume a coincidentally
          // matching subject's release, even when Tasks is enabled.
          ...(chosen.subjectLoopId ? { subjectIntervalMs } : {}),
          regionNodeIds: fitted.regionNodeIds,
          frontier: fitted.frontier,
        },
        now,
      );
    } catch (error) {
      if (error instanceof KnowledgeStorageError && error.code === "revision_conflict")
        return this.drop(selection, "revision_conflict", now, cfg, error.message);
      throw error;
    }
    const count = Object.keys(chosen.sourceVersions).length;
    deps.log.info(
      `Organization cohort started: ${this.describe(chosen)}, ${count} source(s)${fitted.shed ? `, ${fitted.shed} shed` : ""}`,
    );
    return 1;
  }

  /**
   * Withdraws members whose current discovery worth is low from organization
   * (their organization coverage becomes `gated`), so evidence admitted under
   * an older rubric cannot feed a page that the current rubric would never
   * have woken. Returns the narrowed selection, or null when fewer than two
   * members remain; the gated members are not selected again, so the next
   * attempt selects afresh. A publication retry re-publishes an earlier
   * outcome and is not screened.
   */
  private async screenWorth(
    selection: OrganizationCohortSelection,
    now: number,
  ): Promise<OrganizationCohortSelection | null> {
    if (selection.publicationRetry) return selection;
    const { deps } = this.context;
    // The whole screen uses one lookup boundary. A later page change
    // keeps the original members available to the organization pass.
    const cueTicket = knowledgeCueTicket(deps.db);
    if (cueTicket === null) return selection;
    const scope = captureDiscoveryScope(deps);
    const low = await lowWorthOrganizationSources(
      deps,
      selection.sourceVersions,
      this.context.source,
      scope,
    );
    if (
      !scope.current() ||
      (selection.subjectLoopId && !scope.tasks) ||
      excludedDocumentIds(
        deps.db,
        deps.getSettings().excludedSources,
        Object.keys(selection.sourceVersions),
      ).size
    )
      return null;
    const withdrawn = Object.keys(low).length;
    if (!withdrawn) return selection;
    const gated = await deps.writeGate["knowledge.gateOrganizationSources"](
      {
        sourceVersions: low,
        cueTicket,
        tasksEnabled: scope.tasks,
        replyTickets: scope.replyTickets,
      },
      now,
    );
    if (gated === null) return selection;
    const { companion } = selection;
    const kept = Object.keys(selection.sourceVersions).filter(
      (id) => !(id in low) && !(companion?.context === id && companion.anchor in low),
    );
    deps.log.info(
      `Organization cohort screened: ${this.describe(selection)}, ${withdrawn} of ${Object.keys(selection.sourceVersions).length} source(s) withdrawn as low worth`,
    );
    return kept.length >= 2 ? narrowOrganizationSelection(selection, kept) : null;
  }

  /**
   * Compute each independent region once. For subject groups prefer the most
   * recently attached evidence. For chronological windows leave expensive
   * outliers for later. A publication retry always keeps its exact membership.
   */
  private fit(
    selection: OrganizationCohortSelection,
    now: number,
    cfg: Settings,
  ): FittedCohort | OrganizationDropReason {
    const subject = selection.subjectLoopId !== undefined;
    const frontier = new Map<string, KnowledgeFrontierInput>();
    const regions = new Map<string, string[]>();
    const roots = this.context.roots();
    let reason: OrganizationDropReason = "unreadable_source";
    if (Object.keys(selection.sourceVersions).length > cfg.maxSeeds) return "seed_limit";
    for (const id of Object.keys(selection.sourceVersions)) {
      const item = this.context.frontier(`source:${id}`, 0);
      if (!item) {
        if (selection.companion?.context === id) continue;
        if (!subject || selection.publicationRetry) return "unreadable_source";
        continue;
      }
      try {
        const [region] = planMaintenanceGroups(
          [
            {
              id,
              revision: selection.sourceVersions[id]!,
              changedAt: now,
              dueAt: now,
              tier: "routine" as const,
              targets: [`source:${id}`],
            },
          ],
          (id) => this.context.arcs(id).map((arc) => arc.dependent),
          roots,
          cfg,
        );
        regions.set(id, region!.nodes);
        frontier.set(id, item);
      } catch (error) {
        if (!(error instanceof MaintenancePlanLimitError)) throw error;
        reason = error.limit === "region" ? "region_limit" : "seed_limit";
        if (selection.publicationRetry || error.limit !== "region" || error.seedId !== id)
          return reason;
      }
    }
    const { companion } = selection;
    if (companion && !frontier.has(companion.anchor)) frontier.delete(companion.context);
    const ids = [...frontier.keys()];
    while (ids.length >= 2) {
      const regionNodeIds = [...new Set(ids.flatMap((id) => regions.get(id)!))];
      // The union is bounded too, even when each individual source region fits.
      if (regionNodeIds.length > cfg.maxVisitedPerSeed) {
        reason = "region_limit";
        if (selection.publicationRetry) return reason;
        // The previous original is optional even if a fresh region is larger.
        const contextIndex = companion ? ids.indexOf(companion.context) : -1;
        if (contextIndex >= 0) {
          ids.splice(contextIndex, 1);
          continue;
        }
        let remove = ids.length - 1;
        if (!subject) {
          for (let i = 0; i < ids.length; i++)
            if (regions.get(ids[i]!)!.length > regions.get(ids[remove]!)!.length) remove = i;
        }
        ids.splice(remove, 1);
        continue;
      }
      const shed = Object.keys(selection.sourceVersions).length - ids.length;
      return {
        selection: shed ? narrowOrganizationSelection(selection, ids) : selection,
        frontier: ids.map((id) => frontier.get(id)!),
        regionNodeIds,
        shed,
      };
    }
    return reason;
  }

  /**
   * A selection that cannot start is passed over so the next candidate (a
   * subject, a chronological cohort) gets the slot; without that the same
   * selection would be chosen again on every tick and hold every cohort kind
   * selected after it. A conflict with work already admitted (an overlapping
   * region, evidence picked up meanwhile) can clear by itself, so it waits one
   * subject interval; a region that does not fit waits a routine delay. The
   * conflict's own message (a fixed string, never content) says which check
   * refused it.
   */
  private drop(
    selection: OrganizationCohortSelection,
    reason: OrganizationDropReason,
    now: number,
    cfg: Settings,
    detail?: string,
  ): "dropped" {
    const retryMs = Math.max(
      60000,
      reason === "revision_conflict" ? cfg.soonDelayMs : cfg.routineDelayMs,
    );
    this.passedOver.set(
      selection.subjectLoopId && !selection.publicationRetry
        ? `${SUBJECT_KEY}${selection.subjectLoopId}`
        : `${FINGERPRINT_KEY}${selection.inputFingerprint}`,
      now + retryMs,
    );
    this.context.deps.log.info(
      `Organization cohort not started: ${this.describe(selection)}, ${Object.keys(selection.sourceVersions).length} source(s), reason ${reason}${detail ? ` (${detail})` : ""}; passing over it for ${retryMs}ms`,
    );
    return "dropped";
  }

  /** Says why the subject pass offered nothing, when that changes or once per routine delay. */
  private reportSubjects(tally: SubjectCohortTally, now: number, cfg: Settings): void {
    const { evaluated: _evaluated, ...counts } = tally;
    if (!this.due("subjects", JSON.stringify(counts), now, Math.max(60000, cfg.routineDelayMs)))
      return;
    this.context.deps.log.info(
      `Subject organization cohorts: none started; ${tally.important} important outcome(s), ${tally.uncovered} without a page, in ${tally.subjects} subject(s); ${tally.waiting} waiting their retry, ${tally.skipped} passed over after a failed start, ${tally.lackingEvidence} with fewer than two considered documents (${tally.lackingConsidered} of their ${tally.lackingDocuments} considered)`,
    );
  }

  private due(kind: "subjects", key: string, now: number, intervalMs: number): boolean {
    const last = this.lastReports.get(kind);
    if (last?.key === key && now < last.at + intervalMs) return false;
    this.lastReports.set(kind, { key, at: now });
    return true;
  }

  private describe(selection: OrganizationCohortSelection): string {
    if (selection.subjectLoopId)
      return this.context.deps.service.tasksEnabled()
        ? `subject anchored on loop ${selection.subjectLoopId}`
        : "subject";
    return selection.publicationRetry ? "retry" : "chronological";
  }

  async current(batchId: string): Promise<boolean> {
    const { deps } = this.context;
    const cohort = getOrganizationCohortForBatch(deps.db, batchId);
    // Privacy cleanup erases cohort reasons and membership before this run resumes.
    // Its durable run marker prevents that erasure becoming an ordinary completed pass.
    const missing =
      !cohort &&
      !!deps.db
        .prepare(
          `SELECT 1 FROM knowledge_batches b JOIN cognition_runs r ON r.id=b.run_id
      WHERE b.id=? AND json_extract(r.payload_json,'$.organizationCohortId') IS NOT NULL`,
        )
        .get(batchId);
    if (
      !missing &&
      (!cohort ||
        cohort.status !== "pending" ||
        ((!cohort.subjectLoopId || deps.service.tasksEnabled()) &&
          isOrganizationCohortCurrent(deps.db, cohort, deps.getSettings().excludedSources)))
    )
      return true;
    await deps.writeGate["knowledge.abandonBatch"](
      { batchId, notBefore: deps.clock() + deps.getSettings().knowledge.routineDelayMs },
      deps.clock(),
    );
    return false;
  }
  view(batchId: string) {
    const { deps } = this.context;
    const cohort = getOrganizationCohortForBatch(deps.db, batchId);
    if (
      !cohort ||
      cohort.status !== "pending" ||
      (cohort.subjectLoopId && !deps.service.tasksEnabled())
    )
      return undefined;
    const sourceIds = Object.keys(cohort.sourceVersions);
    if (excludedDocumentIds(deps.db, deps.getSettings().excludedSources, sourceIds).size)
      return undefined;
    return {
      id: cohort.id,
      inputFingerprint: cohort.inputFingerprint,
      sourceIds,
      ...(cohort.subjectLoopId ? { subject: { loopRef: `loop:${cohort.subjectLoopId}` } } : {}),
      readyToComplete: !deps.db
        .prepare(
          "SELECT 1 FROM knowledge_frontier WHERE batch_id=? AND status IN ('pending','offered','deferred') LIMIT 1",
        )
        .get(batchId),
    };
  }
}

/** Bounds the selections one tick tries after earlier ones could not start. */
const MAX_SELECTIONS_PER_TICK = 3;
const SUBJECT_KEY = "subject:";
const FINGERPRINT_KEY = "fingerprint:";
