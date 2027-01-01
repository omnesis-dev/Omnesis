// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { NotFoundError, StalePageCursorError } from "../../http/errors.js";
import { brainAdminReads, type BrainAdminReads } from "../admin-reads.js";
import { answerChecksCursor } from "./answer-checks.js";
import { indexInspectionRequest, type IndexInspectionOptions } from "./index-inspection.js";
import {
  readPendingKnowledgeWork,
  type PendingKnowledgeWorkOptions,
} from "./pending-work-query.js";
import { readKnowledgeSubjectRef } from "./subject-ref.js";
import { readKnowledgeBatches, type KnowledgeBatchListOptions } from "./batch-query.js";
import {
  listKnowledgeDecisionAudit,
  listKnowledgeDecisionAuditPage,
  type KnowledgeDecisionAuditOptions,
  listKnowledgeDecisionsForNode,
  readKnowledgeDecisionAudit,
} from "./decision-query.js";
import {
  readKnowledgeLibrary,
  readKnowledgeLibraryRetirement,
  type KnowledgeLibraryOptions,
} from "./library.js";
import { readKnowledgeConnections } from "./connections.js";
import {
  getKnowledgeNode,
  getKnowledgeClaims,
  getKnowledgeDependencies,
  listKnowledgeNodes,
} from "./storage.js";
import { listKnowledgeNodeRevisions } from "./storage-history.js";
import { listKnowledgeLinks } from "./links.js";
import { readKnowledgeStaleCauses } from "./stale-causes.js";
import { readKnowledgeStatus } from "./status-snapshot.js";
import type { ReviewInspectionOptions } from "./review-inspection.js";
import type Database from "better-sqlite3";

/** Operator diagnostics use canonical fenced reads. Answer checks additionally
 * require the projection the agent would open to be visible and current. */
export class KnowledgeQueryService {
  private readonly adminReads: BrainAdminReads;
  constructor(
    private readonly db: Database.Database,
    reads?: Partial<BrainAdminReads>,
  ) {
    this.adminReads = brainAdminReads(db, reads);
  }
  list(options: Parameters<typeof listKnowledgeNodes>[1]) {
    return listKnowledgeNodes(this.db, options).map((node) => ({
      ...node,
      markdown: node.plainText,
    }));
  }
  library(options: KnowledgeLibraryOptions = {}) {
    return readKnowledgeLibrary(this.db, options);
  }
  libraryRetirement(id: string) {
    return readKnowledgeLibraryRetirement(this.db, id);
  }
  fetch(id: string, editing = false) {
    return this.db.transaction(() => {
      const node = getKnowledgeNode(this.db, id);
      if (!node) throw new NotFoundError("Knowledge node not found");
      return {
        ...node,
        subjectRef: readKnowledgeSubjectRef(this.db, id, node.kind),
        markdown: editing ? node.markdown : node.plainText,
        claims: getKnowledgeClaims(this.db, id),
        dependencies: getKnowledgeDependencies(this.db, id),
        links: listKnowledgeLinks(this.db, id),
        staleCauses: node.validity === "stale" ? readKnowledgeStaleCauses(this.db, node) : null,
      };
    })();
  }

  connections(id: string, options: { cursor?: string; limit?: number } = {}) {
    return readKnowledgeConnections(this.db, id, options);
  }
  history(id: string, beforeRevision?: number) {
    this.fetch(id);
    // History displays thirty revisions. A direct link displays just one.
    // Both need the preceding snapshot to compute the oldest displayed diff.
    return listKnowledgeNodeRevisions(this.db, id, {
      beforeRevision,
      limit: beforeRevision === undefined ? 31 : 2,
    });
  }
  pendingWork(options: PendingKnowledgeWorkOptions) {
    return readPendingKnowledgeWork(this.db, options);
  }
  status() {
    return readKnowledgeStatus(this.db);
  }

  statusSnapshot(view?: "maintenance") {
    if (view === "maintenance") return this.adminReads.brainKnowledgeMaintenance();
    return this.adminReads.brainKnowledgeStatus();
  }

  async answerChecks(id: string, now: number, excludedSources: readonly string[], cursor?: string) {
    const after = cursor ? answerChecksCursor(id, cursor) : undefined;
    const checks = await this.adminReads.brainKnowledgeAnswerChecks(
      id,
      now,
      excludedSources,
      after,
    );
    if (checks === "stale") throw new StalePageCursorError();
    if (!checks) throw new NotFoundError("Knowledge node not found");
    return checks;
  }

  async questionIndex(options: IndexInspectionOptions, excludedSources: readonly string[]) {
    const request = indexInspectionRequest(options);
    const page = await this.adminReads.brainKnowledgeQuestionIndex(request, excludedSources);
    if (!page) throw new StalePageCursorError();
    return page;
  }

  reviewInspection(now: number, options: ReviewInspectionOptions) {
    return this.adminReads.brainKnowledgeReviewInspection(now, options);
  }
  async recordInspection(id: string, now: number, options: ReviewInspectionOptions) {
    const record = await this.adminReads.brainKnowledgeRecordInspection(id, now, options);
    if (!record) throw new NotFoundError("Record unavailable");
    return record;
  }

  nodeDecisions(id: string) {
    return listKnowledgeDecisionsForNode(this.db, id);
  }
  decision(id: string) {
    return readKnowledgeDecisionAudit(this.db, id);
  }
  decisions(limit = 100) {
    return listKnowledgeDecisionAudit(this.db, limit);
  }
  decisionsPage(options: KnowledgeDecisionAuditOptions = {}) {
    return listKnowledgeDecisionAuditPage(this.db, options);
  }
  batches(limit = 30) {
    return readKnowledgeBatches(this.db, { limit }).items;
  }
  batchesPage(options: KnowledgeBatchListOptions = {}) {
    return readKnowledgeBatches(this.db, options);
  }
  async batch(id: string) {
    const row = await this.adminReads.brainKnowledgeBatch(id);
    if (!row) throw new NotFoundError("Knowledge batch not found");
    return row;
  }
}
