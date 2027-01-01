// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { decodePageCursor, encodePageCursor } from "../../http/pagination-cursor.js";
import { labFeatureEnabled } from "../../lab/store.js";
import { isCognitionAuthoredDocument } from "../cognition-authored.js";
import { createBrainSourceFence } from "../source-exclusion.js";
import { answerRouteGuard, type AnswerChallenge } from "./answer-routes.js";
import { resolveKnowledgeDocumentAlias } from "./document-context.js";
import { orientationSourceBudget } from "./orientation-claims.js";
import { ProofRechecks, type RecheckAction } from "./proof-rechecks.js";
import { withKnowledgeLookups } from "./read-lookups.js";
import { KnowledgeProofInputs, KnowledgeReferenceReader } from "./reference-reader.js";
import { pendingRouteReview } from "./route-pages.js";
import { isKnowledgeDocumentReadable } from "./retrieval-fence.js";
import { KNOWLEDGE_SOURCE_ID } from "./source-meta.js";
import { standaloneAnswerChecks } from "./standalone-answer-checks.js";
import { knowledgeHash } from "./storage-validation.js";
import {
  inspectionDependencies,
  inspectionHeaderAllowed,
  prepareInspectionEvidence,
} from "./verification-visibility.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
const LIMIT = 16; // One claimReferences walk, in page order.

const cursorSchema = z
  .object({
    revision: z.number().int().positive().safe(),
    slot: z.number().int().positive().safe(),
    mark: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
type Cursor = z.infer<typeof cursorSchema>;
const scope = (id: string) => "knowledge-answer-checks:" + knowledgeHash([id]);

// Decode before dispatch so a malformed or cross-page cursor remains a 400.
export function answerChecksCursor(id: string, raw: string) {
  return decodePageCursor(raw, scope(id), (value) => cursorSchema.safeParse(value).data ?? null);
}

export interface KnowledgeAnswerChecks {
  revision: number;
  index: {
    state: "pending" | "indexed" | "empty" | "not_applicable";
    cues: number | null;
  };
  checks: {
    claimId: string;
    result: "qualified" | RecheckAction | "open_question" | "unknown";
    reason?: AnswerChallenge;
    /** A live document challenging this exact claim. It is not proof. */
    sourceId?: string;
  }[];
  truncated: boolean;
  nextCursor?: string;
  incomplete?: true;
  /** Only isolated assertions were readable. No page-wide diagnostics or leads. */
  standaloneOnly?: true;
  hasOpenQuestions: boolean | null;
  applyingReview: boolean;
}

function pageIndex(db: Db, id: string, kind: string): KnowledgeAnswerChecks["index"] {
  if (kind === "root") return { state: "not_applicable", cues: null };
  // A queued edit can still have postings from the previous revision.
  if (db.prepare("SELECT 1 FROM knowledge_cue_pending WHERE node_id=?").get(id))
    return { state: "pending", cues: null };
  const { cues } = db
    .prepare<[string], { cues: number }>(
      `SELECT COUNT(*) AS cues FROM knowledge_cues WHERE owner_key=(
         SELECT owner_key FROM knowledge_cue_owners WHERE node_id=?)`,
    )
    .get(id)!;
  return { state: cues ? "indexed" : "empty", cues };
}

interface Position {
  slot: number;
  start: number;
  id: string;
}

// A cursor can appear in URL logs. Keep claim IDs and text out of it.
// Rowids are only locators. Check the anchor even after a VACUUM or reuse.
function mark(position: Position, createdAt: number, revision: number) {
  return knowledgeHash([createdAt, revision, position.slot, position.start, position.id]);
}

/** Read-only preview of proof eligibility. A positive result says nothing
 * about which statements a particular query selected or delivered to chat.
 * The owner can inspect an actual live challenge without copying its text. */
export function readKnowledgeAnswerChecks(
  db: Db,
  id: string,
  now: number,
  excludedSources: readonly string[],
  cursor?: Cursor | null,
): KnowledgeAnswerChecks | null | "stale" {
  return db.transaction(() => withKnowledgeLookups(db, inspect))();

  function inspect(): KnowledgeAnswerChecks | null | "stale" {
    const fence = createBrainSourceFence(db, () => excludedSources);
    const alias = `wiki:${id}`;
    const documentId = resolveKnowledgeDocumentAlias(db, alias);
    const evidence = prepareInspectionEvidence(db, fence);
    // Even a link to a challenge identifies the statement it challenges.
    // Require the whole context before offering page diagnostics or evidence links.
    const visible = inspectionDependencies(
      db,
      fence,
      labFeatureEnabled(db, "tasks"),
      1024,
      (sourceId) => !!evidence(sourceId),
      () => {},
    );
    if (
      !documentId ||
      fence.excludesSource(KNOWLEDGE_SOURCE_ID) ||
      !isKnowledgeDocumentReadable(db, documentId)
    )
      return null;
    const inputs = new KnowledgeProofInputs(db);
    const node = inputs.content(id);
    if (!node) return null;
    const visibleLead = (sourceId: string) => {
      const target = evidence(sourceId);
      return (
        !!target?.source_id && !isCognitionAuthoredDocument(target.source_id, target.document_type)
      );
    };
    if (!visible(id)) {
      if (cursor) return null;
      return standaloneAnswerChecks(db, node, now, excludedSources, visibleLead, LIMIT);
    }
    let after: Position | undefined;
    if (cursor) {
      if (cursor.revision !== node.revision) return "stale";
      after = db
        .prepare<[number, string], Position>(
          "SELECT rowid slot,span_start start,id FROM knowledge_claims WHERE rowid=? AND node_id=?",
        )
        .get(cursor.slot, id);
      if (!after || mark(after, node.createdAt, node.revision) !== cursor.mark) return "stale";
    }
    // Restrict the sort to this node (at most 1,024 claims). Advance on
    // the last visited key even if a proof fence hides that particular row.
    const selected = db
      .prepare<[string, number, string, number], Position>(
        `SELECT rowid slot,span_start start,id FROM knowledge_claims
         WHERE node_id=? AND (span_start,id)>(?,?) ORDER BY span_start,id LIMIT ?`,
      )
      .all(id, after?.start ?? -1, after?.id ?? "", LIMIT + 1);
    const ids = selected.slice(0, LIMIT).map((row) => row.id);
    const last = selected.length > LIMIT ? selected[LIMIT - 1] : undefined;
    const nextCursor =
      last &&
      encodePageCursor(scope(id), {
        revision: node.revision,
        slot: last.slot,
        mark: mark(last, node.createdAt, node.revision),
      });
    let incomplete = false;
    const allow = orientationSourceBudget(db, () => {}, excludedSources);
    const direct = new Map<string, { reason: AnswerChallenge; sourceId: string }>();
    const rechecks = new ProofRechecks();
    const reader = new KnowledgeReferenceReader(
      db,
      false,
      now,
      (sourceId) => {
        const allowed = allow(sourceId);
        if (!allowed) incomplete = true;
        return allowed;
      },
      rechecks,
      {
        leadScope(sourceId) {
          if (inspectionHeaderAllowed(db, sourceId)) return true;
          incomplete = true;
          return "unknown";
        },
        describeChallenge(claim, reason, sourceId) {
          if (!visibleLead(sourceId)) return false;
          if (claim.nodeId === id) direct.set(claim.id, { reason, sourceId });
          return true;
        },
      },
    );
    const views = reader.claimReferences(id, ids, inputs);
    const { reasons } = rechecks.present(db, id, (target) =>
      resolveKnowledgeDocumentAlias(db, `wiki:${target}`),
    );
    const page = inputs.nodes.get(id);
    let questionLead: ReturnType<typeof answerRouteGuard> | undefined;
    const checks: KnowledgeAnswerChecks["checks"] = [];
    for (const claimId of ids) {
      const view = views.find((candidate) => candidate.ref === `${alias}#claim:${claimId}`);
      const claim = page?.claims.find((candidate) => candidate.id === claimId);
      if (!view || !page || !claim) {
        incomplete = true;
        continue;
      }
      if (claim.modality === "question" && claim.epistemicStatus === "unsupported") {
        // Open questions cannot pass a proof check. Probe their live routing
        // separately and attach only a demonstrated lead, never its contents.
        const row: KnowledgeAnswerChecks["checks"][number] = { claimId, result: "open_question" };
        if (!view.stale) {
          questionLead ??= answerRouteGuard(db, undefined, visibleLead);
          const supports = page.dependencies.filter(
            (dep) => dep.claimId === claimId && dep.relation === "supports",
          );
          questionLead(claim, node.revision, supports, (reason, sourceId) => {
            row.reason = reason;
            row.sourceId = sourceId;
          });
        }
        checks.push(row);
        continue;
      }
      const result =
        view.verified && !view.stale ? "qualified" : (reasons.get(claimId) ?? "unknown");
      const challenge = result === "check_updates" ? direct.get(claimId) : undefined;
      checks.push({ claimId, result, ...challenge });
    }
    return {
      revision: node.revision,
      applyingReview: !!pendingRouteReview(db, id),
      index: pageIndex(db, id, node.kind),
      checks,
      truncated: !!nextCursor || incomplete,
      ...(nextCursor ? { nextCursor } : {}),
      ...(incomplete ? { incomplete: true as const } : {}),
      hasOpenQuestions: checks.some((row) => row.result === "open_question")
        ? true
        : incomplete || cursor || nextCursor
          ? null
          : false,
    };
  }
}
