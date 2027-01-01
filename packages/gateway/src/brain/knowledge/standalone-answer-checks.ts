// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { knowledgeClaimContexts, privateVerificationContexts } from "./claim-context.js";
import { ClaimMarkupError, parseClaimMarkup } from "./claims.js";
import { orientationSourceBudget } from "./orientation-claims.js";
import { KnowledgeReferenceReader } from "./reference-reader.js";
import { getKnowledgeDependencies, readStoredKnowledgeClaims } from "./storage-read.js";
import { KnowledgeStorageError, type KnowledgeNode } from "./types.js";
import type { KnowledgeAnswerChecks } from "./answer-checks.js";
import type Database from "better-sqlite3";

/** A large or partly inaccessible linked page can make a whole-library
 * walk impossible. In the same read snapshot, check only independent
 * assertions from the already readable revision. Never return leads,
 * explanations, counts, cursors or any text from the surrounding page. */
export function standaloneAnswerChecks(
  db: Database.Database,
  node: Omit<KnowledgeNode, "validity">,
  now: number,
  excludedSources: readonly string[],
  original: (id: string) => boolean,
  limit: number,
): KnowledgeAnswerChecks | null {
  // Only the life overview has the same independent sections as chat.
  // A wiki with an inaccessible input stays unavailable as a whole.
  if (node.kind !== "root") return null;
  if (node.canonicalFields.withdrawn === true) return null;
  // Bound the local walk independently of the size of the linked graph.
  if (
    db
      .prepare("SELECT 1 FROM knowledge_dependencies WHERE node_id=? LIMIT 1 OFFSET 1024")
      .get(node.id)
  )
    return null;
  let parsed, contexts;
  try {
    parsed = parseClaimMarkup(node.markdown);
    contexts = knowledgeClaimContexts(node, parsed);
  } catch (error) {
    if (error instanceof ClaimMarkupError || error instanceof KnowledgeStorageError) return null;
    throw error;
  }
  const dependencies = getKnowledgeDependencies(db, node.id);
  const byClaim = Map.groupBy(dependencies, (dep) => dep.claimId);
  const stored = new Map(
    readStoredKnowledgeClaims(db, node.id, dependencies).map((c) => [c.id, c]),
  );
  if (stored.size !== parsed.claims.length) return null;
  const parents = new Set(parsed.claims.map((c) => c.parentId));
  const hidden: string[] = [];
  const accessible = new Map<string, boolean>();
  for (const claim of parsed.claims) {
    const row = stored.get(claim.id);
    if (
      !row ||
      row.text !== claim.text ||
      row.parentId !== claim.parentId ||
      row.start !== claim.contentSpan.start ||
      row.end !== claim.contentSpan.end
    )
      return null;
    const deps = byClaim.get(claim.id) ?? [];
    // Include context and unused alternatives. Do not guess when the
    // materialized rows disagree with the references in this revision.
    if (
      row.parentId ||
      parents.has(row.id) ||
      row.epistemicStatus !== "asserted" ||
      row.modality !== "observation" ||
      deps.length !== claim.refs.length ||
      !deps.some((dep) => dep.relation === "supports") ||
      !claim.refs.every((ref) => {
        if (
          ref.kind !== "source" ||
          !deps.some(
            (dep) => dep.targetKind === "source" && dep.targetId === ref.id && dep.ref === ref.raw,
          )
        )
          return false;
        if (!accessible.has(ref.id)) accessible.set(ref.id, original(ref.id));
        return accessible.get(ref.id);
      })
    )
      hidden.push(claim.id);
  }
  // A sibling outside the first batch can supply a shared heading.
  const blocked = privateVerificationContexts(contexts, hidden);
  const ids = parsed.claims
    .map((c) => c.id)
    .filter((id) => !blocked.has(id))
    .slice(0, limit);
  if (!ids.length) return null;
  const allow = orientationSourceBudget(db, () => {}, excludedSources);
  const reader = new KnowledgeReferenceReader(
    db,
    false,
    now,
    (id) => !!accessible.get(id) && allow(id),
    undefined,
    {
      leadScope: (id) => (original(id) ? true : "unknown"),
      describeChallenge: () => false,
    },
  );
  const views = reader.claimReferences(node.id, ids);
  const checks: KnowledgeAnswerChecks["checks"] = [];
  for (const claimId of ids) {
    const view = views.find((v) => v.ref === `wiki:${node.id}#claim:${claimId}`);
    if (view)
      checks.push({ claimId, result: view.verified && !view.stale ? "qualified" : "unknown" });
  }
  if (!checks.length) return null;
  return {
    revision: node.revision,
    standaloneOnly: true,
    checks,
    incomplete: true,
    truncated: true,
    applyingReview: false,
    hasOpenQuestions: null,
    index: { state: "not_applicable", cues: null },
  };
}
