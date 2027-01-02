// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { captureDecisionPayloadSubjects } from "../decision-payload.js";
import { directReadPort, type ReadPort } from "../../scheduler/read-port.js";
import { selectEarlierFact } from "./earlier-fact.js";
import { selectLaterEvidence } from "./later-evidence.js";
import { prepareKnowledgeCues } from "./cue-index.js";
import { selectSupersededRoutes } from "./route-retention.js";
import { readRoutePage } from "./route-pages.js";
import { matchWorldChanges, type RoutingInput } from "./world-routing.js";
import { replyTicket } from "./reply-links.js";
import { selectReplyProfileReview } from "./reply-profile-review.js";
import {
  listOrganizationAdmissions,
  type OrganizationAdmission,
  type OrganizationAdmissionOptions,
} from "./organization.js";
import {
  newSubjectCohortTally,
  selectOrganizationCohort,
  type OrganizationCohortOptions,
  type OrganizationCohortSelection,
  type SubjectCohortTally,
} from "./organization-cohorts.js";
import {
  listDueKnowledgeReviews,
  type DueKnowledgeReview,
  type DueKnowledgeReviewOptions,
} from "./review-selection.js";
import {
  hasKnowledgeWorkFromExcludedSources,
  hasRewrittenHistoryChangeWork,
  listKnowledgePlanningWork,
  listStaleKnowledgeWork,
} from "./work.js";
import { readKnowledgeArcs, type KnowledgeArcRead } from "./engine-graph.js";
import {
  listKnowledgeDiscoveryBacklog,
  type DiscoveryDocument,
  type KnowledgeDiscoveryBacklogOptions,
} from "./discovery.js";
import { listRecoverableKnowledgeBatches } from "./batch-recovery.js";
import { selectLegacyOwnerPage } from "./owner-conversion.js";
import type Database from "better-sqlite3";

/**
 * Reads of `KnowledgeEngine.tick` and `KnowledgeEngine.next` declared as a read port
 * (`scheduler/read-port.ts`), so each is one `io.<name>` op with no further
 * wiring. The planning window reads each pending work row in due order and
 * batch recovery visits every open batch, so on a large backlog each takes a
 * second or more. A decision's payload capture walks the privacy closure of its
 * subjects and checks that each is still readable, which reads a document row
 * per cited source.
 */
export const KNOWLEDGE_ENGINE_READS = {
  /** The planner's pending-work window; see `listKnowledgePlanningWork`. */
  knowledgePlanningWork: listKnowledgePlanningWork,
  knowledgeLegacyOwnerPage: selectLegacyOwnerPage,
  knowledgePrepareCues: prepareKnowledgeCues,
  // Prefer an original over an earlier wiki statement. When both are
  // possible the worker spends at most one round trip on the packet.
  knowledgeFrontierComparison: (
    db: Database.Database,
    input: Parameters<typeof selectEarlierFact>[1] & {
      parents: { id: string; revision: string }[];
    },
  ):
    | { pair: NonNullable<ReturnType<typeof selectLaterEvidence>>; lead?: never }
    | { lead: NonNullable<ReturnType<typeof selectEarlierFact>>; pair?: never }
    | null => {
    const { parents, ...scope } = input;
    const pair = selectLaterEvidence(db, { ...scope, originals: parents });
    if (pair) return { pair };
    const lead = selectEarlierFact(db, scope);
    return lead ? { lead } : null;
  },
  knowledgeReplyProfileReview: selectReplyProfileReview,
  knowledgeSupersededRoutes: selectSupersededRoutes,
  knowledgeRoutePage: readRoutePage,
  // Graph links and message declarations can change without a new revision.
  // Keep the declaration even for a negative match on a complete message.
  knowledgeMatchChanges: (db: Database.Database, input: RoutingInput) =>
    db.transaction(() => {
      let declared: boolean | undefined;
      const matches = matchWorldChanges(db, input, (value) => {
        declared = value;
      });
      return { matches, replyTicket: replyTicket(db, input.id, input.excluded, declared) };
    })(),
  /** Open batches whose run is over; see `listRecoverableKnowledgeBatches`. */
  knowledgeRecoverableBatches: listRecoverableKnowledgeBatches,
  /** The privacy subjects of a decision's request; see `captureDecisionPayloadSubjects`. */
  knowledgeDecisionPayloadSubjects: captureDecisionPayloadSubjects,
};

/**
 * Cohort selection options as plain data: the passed-over keys travel as
 * arrays and the subject tally comes back in the result.
 */
export interface OrganizationCohortReadOptions extends Omit<
  OrganizationCohortOptions,
  "skipSubjects" | "skipFingerprints" | "subjectTally"
> {
  skipSubjects?: readonly string[];
  skipFingerprints?: readonly string[];
}

export interface OrganizationCohortRead {
  selection: OrganizationCohortSelection | null;
  tally: SubjectCohortTally;
}

/**
 * The knowledge engine's heaviest reads: each scans the knowledge ledgers to
 * choose what the next tick works on, and returns only the choice. The gateway
 * runs them on a read worker so a tick never stalls the main event loop. Each
 * read takes its own snapshot after the tick's previous write has committed,
 * and the writer refuses an action whose node or source revision has moved, so
 * these reads are exactly as current as reads on the main handle.
 */
export interface KnowledgeSelectionReads extends ReadPort<typeof KNOWLEDGE_ENGINE_READS> {
  knowledgeOrganizationAdmissions(
    options: OrganizationAdmissionOptions,
  ): Promise<OrganizationAdmission[]>;
  knowledgeOrganizationCohort(
    options: OrganizationCohortReadOptions,
  ): Promise<OrganizationCohortRead>;
  knowledgeDueReviews(options: DueKnowledgeReviewOptions): Promise<DueKnowledgeReview[]>;
  /** Pending work the planner refreshes before planning; see `listStaleKnowledgeWork`. */
  knowledgeStaleWork(limit: number): Promise<string[]>;
  /** Whether pending source work belongs to a source excluded from the Brain. */
  knowledgeHasExcludedWork(excludedSources: readonly string[]): Promise<boolean>;
  /** Whether pending reactive work reads unread history; see `hasRewrittenHistoryChangeWork`. */
  knowledgeHasRewrittenHistoryWork(now: number, recentWindowMs: number): Promise<boolean>;
  /** The planner's graph read for a planning pass; see `readKnowledgeArcs`. */
  knowledgeArcs(inputs: readonly string[], bound: number): Promise<KnowledgeArcRead>;
  /** Documents admission may read next; see `listKnowledgeDiscoveryBacklog`. */
  knowledgeDiscoveryBacklog(
    options: KnowledgeDiscoveryBacklogOptions,
  ): Promise<DiscoveryDocument[]>;
}

export function readOrganizationCohort(
  db: Database.Database,
  options: OrganizationCohortReadOptions,
): OrganizationCohortRead {
  const { skipSubjects, skipFingerprints, ...rest } = options;
  const tally = newSubjectCohortTally();
  const selection = selectOrganizationCohort(db, {
    ...rest,
    ...(skipSubjects ? { skipSubjects: new Set(skipSubjects) } : {}),
    ...(skipFingerprints ? { skipFingerprints: new Set(skipFingerprints) } : {}),
    subjectTally: tally,
  });
  return { selection, tally };
}

/** The same reads on the caller's own handle, for runtimes without a read worker. */
export function directKnowledgeSelectionReads(db: Database.Database): KnowledgeSelectionReads {
  return {
    ...directReadPort(KNOWLEDGE_ENGINE_READS, db),
    knowledgeOrganizationAdmissions: (options) =>
      Promise.resolve(listOrganizationAdmissions(db, options)),
    knowledgeOrganizationCohort: (options) => Promise.resolve(readOrganizationCohort(db, options)),
    knowledgeDueReviews: (options) => Promise.resolve(listDueKnowledgeReviews(db, options)),
    knowledgeStaleWork: (limit) => Promise.resolve(listStaleKnowledgeWork(db, limit)),
    knowledgeHasExcludedWork: (excludedSources) =>
      Promise.resolve(hasKnowledgeWorkFromExcludedSources(db, excludedSources)),
    knowledgeHasRewrittenHistoryWork: (now, recentWindowMs) =>
      Promise.resolve(hasRewrittenHistoryChangeWork(db, now, recentWindowMs)),
    knowledgeArcs: (inputs, bound) => Promise.resolve(readKnowledgeArcs(db, inputs, bound)),
    knowledgeDiscoveryBacklog: (options) =>
      Promise.resolve(listKnowledgeDiscoveryBacklog(db, options)),
  };
}

/** The reads a knowledge engine was given, or its own handle's when it was given none. */
export function knowledgeSelectionReads(deps: {
  db: Database.Database;
  selectionReads?: KnowledgeSelectionReads;
}): KnowledgeSelectionReads {
  return deps.selectionReads ?? directKnowledgeSelectionReads(deps.db);
}
