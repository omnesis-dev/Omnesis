// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNever } from "@omnesis/core";
import { getOpenLoop, updateOpenLoop } from "../storage/open-loops.js";
import { getObservation } from "../storage/observations.js";
import {
  getDocAnnotation,
  listDocAnnotationEvidence,
  updateDocAnnotation,
} from "../storage/annotations.js";
import {
  getPersonAnnotation,
  listPersonAnnotationEvidence,
} from "../storage/person-annotations.js";
import { knowledgeSourceRevisionSql } from "./source-revision.js";
import { historicalObservationFields } from "./owner-maintenance.js";
import { parseClaimMarkup } from "./claims.js";
import { getKnowledgeNode, saveKnowledgeNode } from "./storage.js";
import { isKnowledgeOwnerReadable } from "./storage-fence.js";
import { knowledgeEvidenceAvailability } from "./storage-source-fence.js";
import { knowledgeHash } from "./storage-validation.js";
import {
  KnowledgeStorageError,
  type KnowledgeNodeKind,
  type SaveKnowledgeNodeInput,
} from "./types.js";
import type Database from "better-sqlite3";

export type KnowledgeOwnerKind = Exclude<KnowledgeNodeKind, "wiki" | "root">;

/**
 * Why a legacy owner cannot become a knowledge node from its current inputs:
 * it is missing or privacy-hidden, or it cites more sources than one bounded
 * conversion can record.
 */
export type LegacyOwnerUnconvertibleReason = "owner_unavailable" | "provenance_limit";

export class LegacyOwnerConversionError extends KnowledgeStorageError {
  constructor(
    code: "reference_invalid" | "claim_invalid",
    readonly reason: LegacyOwnerUnconvertibleReason,
    message: string,
  ) {
    super(code, message);
  }
}
export interface KnowledgeOwnerSnapshot {
  id: string;
  kind: KnowledgeOwnerKind;
  title: string;
  markdown: string;
  canonicalFields: Record<string, unknown>;
  evidenceDocumentIds: string[];
  versionFingerprint: string;
}
function snapshot(
  kind: KnowledgeOwnerKind,
  id: string,
  title: string,
  markdown: string,
  fields: Record<string, unknown>,
  documents: string[],
  raw: unknown,
): KnowledgeOwnerSnapshot {
  return {
    kind,
    id,
    title,
    markdown,
    canonicalFields: fields,
    evidenceDocumentIds: [...new Set(documents)],
    versionFingerprint: knowledgeHash([raw, documents]),
  };
}
export function readKnowledgeOwner(
  db: Database.Database,
  kind: KnowledgeOwnerKind,
  id: string,
): KnowledgeOwnerSnapshot {
  switch (kind) {
    case "loop": {
      const row = getOpenLoop(db, id);
      if (!row) {
        if (
          !db
            .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='retired_loops'")
            .get()
        )
          break;
        if (!isKnowledgeOwnerReadable(db, id)) break;
        const retired = db
          .prepare<
            [string],
            {
              title: string;
              description: string;
              outcome: string;
              importance: number;
              actors_json: string;
              involved_json: string;
              deadline_json: string | null;
              retired_at: number;
            }
          >("SELECT * FROM retired_loops WHERE id=?")
          .get(id);
        if (!retired) break;
        const evidence = db
          .prepare<[string], { document_id: string }>(
            "SELECT document_id FROM knowledge_retired_loop_sources WHERE loop_id=?",
          )
          .all(id)
          .map((entry) => entry.document_id);
        return snapshot(
          kind,
          id,
          retired.title,
          retired.description.trim() ? retired.description : retired.title,
          {
            state: "retired",
            outcome: retired.outcome,
            importance: retired.importance,
            actors: JSON.parse(retired.actors_json),
            involved: JSON.parse(retired.involved_json),
            deadline: retired.deadline_json ? JSON.parse(retired.deadline_json) : null,
            retiredAt: retired.retired_at,
          },
          evidence,
          retired,
        );
      }
      return snapshot(
        kind,
        id,
        row.title,
        // Title-only loops are valid canonical outcomes. Keep their existing
        // title as unverified context instead of constructing an empty claim.
        row.description.trim() ? row.description : row.title,
        {
          state: row.state,
          actors: row.actors,
          involved: row.involved,
          deadline: row.deadline,
          blockedBy: row.blockedBy,
          importance: row.importance,
          confidence: row.confidence,
        },
        row.docs,
        row,
      );
    }
    case "observation": {
      const row = getObservation(db, id);
      if (!row) break;
      return snapshot(
        kind,
        id,
        row.summary,
        observationMarkdown(row.summary, row.why),
        {
          state: row.state,
          closeReason: row.closeReason,
          windowStart: row.windowStart,
          relevantUntil: row.relevantUntil,
          relatedLoopIds: row.relatedLoopIds,
          userAuthored: row.userAuthored,
          scores: row.scores,
          wouldPushAt: row.wouldPushAt,
          shippedAt: row.shippedAt,
        },
        row.citations,
        row,
      );
    }
    case "doc_annotation": {
      const row = getDocAnnotation(db, id);
      if (!row) break;
      const evidence = listDocAnnotationEvidence(db, id);
      return snapshot(
        kind,
        id,
        row.claimType,
        row.claimText,
        {
          subjectId: row.docId,
          claimType: row.claimType,
          invalidatedAt: row.invalidatedAt,
          supersededBy: row.supersededBy,
          confidence: row.confidence,
        },
        [row.evidenceDocId, ...evidence.map((e) => e.evidenceDocId)],
        row,
      );
    }
    case "person_annotation": {
      const row = getPersonAnnotation(db, id);
      if (!row) break;
      const evidence = listPersonAnnotationEvidence(db, id);
      return snapshot(
        kind,
        id,
        row.claimType,
        row.claimText,
        {
          subjectId: row.personId,
          claimType: row.claimType,
          invalidatedAt: row.invalidatedAt,
          supersededBy: row.supersededBy,
          confidence: row.confidence,
        },
        [row.evidenceDocId, ...evidence.map((e) => e.evidenceDocId)],
        row,
      );
    }
    default:
      return assertNever(kind);
  }
  throw new LegacyOwnerConversionError(
    "reference_invalid",
    "owner_unavailable",
    "Canonical synthesis owner does not exist",
  );
}

/** Canonical operational fields are read inside the writer transaction, never model supplied. */
export function saveOwnedKnowledgeNode(
  db: Database.Database,
  input: { node: SaveKnowledgeNodeInput; ownerVersion: string },
  now: number,
): ReturnType<typeof saveKnowledgeNode> {
  return db.transaction(() => {
    const proposed = input.node;
    if (
      proposed.kind === "wiki" ||
      proposed.kind === "root" ||
      !proposed.ownerId ||
      proposed.id !== proposed.ownerId
    )
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Owned synthesis must preserve its canonical owner identity",
      );
    const owner = readKnowledgeOwner(db, proposed.kind, proposed.ownerId);
    if (owner.versionFingerprint !== input.ownerVersion)
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Canonical owner changed during synthesis",
      );
    // The proposal was written from the stored node. Owner sync mirrors a
    // canonical edit into it later, so a node that no longer matches its owner
    // was read before an edit (a user's task change, say); saving it would
    // write that older prose back over the edit.
    const stored = getKnowledgeNode(db, proposed.id);
    if (stored && (stored.plainText !== owner.markdown || stored.title !== owner.title))
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Canonical owner changed since this synthesis was read; fetch it again before saving",
      );
    if (
      (proposed.kind === "doc_annotation" || proposed.kind === "person_annotation") &&
      proposed.title !== owner.title
    )
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Annotation classification changes require the canonical annotation tool",
      );
    if (
      (proposed.kind === "doc_annotation" || proposed.kind === "person_annotation") &&
      owner.canonicalFields.invalidatedAt !== null
    )
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Canonical owner can no longer be revised",
      );
    const plain = parseClaimMarkup(proposed.markdown).text;
    if (proposed.kind === "person_annotation" && plain !== owner.markdown)
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Person profile text changes require canonical annotation tools: read the complete profile with annotation_search, then use person_annotation_revise or annotate_person with supersedes. Fetch the updated owner before saving unchanged prose with claim proof markup.",
      );
    // Observations are notes for one morning brief: evidence changes drop or
    // rescore them; synthesis never rewrites what was observed.
    if (
      proposed.kind === "observation" &&
      (plain !== owner.markdown || proposed.title !== owner.title)
    )
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Observations cannot be rewritten by synthesis; note a new observation instead",
      );
    if (
      proposed.kind === "loop" &&
      owner.canonicalFields.state === "retired" &&
      (plain !== owner.markdown || proposed.title !== owner.title)
    )
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Retired outcome snapshots cannot be rewritten by synthesis",
      );
    const result = saveKnowledgeNode(
      db,
      { ...proposed, canonicalFields: owner.canonicalFields },
      now,
    );
    db.prepare("INSERT OR IGNORE INTO knowledge_owner_write_guard(kind,owner_id) VALUES(?,?)").run(
      proposed.kind,
      owner.id,
    );
    try {
      let updated: unknown;
      // Proof maintenance is not new canonical activity, a decay reset, or a verification reset.
      if (proposed.title === owner.title && plain === owner.markdown) updated = true;
      else
        switch (proposed.kind) {
          case "loop":
            updated = updateOpenLoop(
              db,
              owner.id,
              { title: proposed.title, description: plain },
              now,
            );
            break;
          case "observation":
            // Prose changes were refused above; only proof maintenance reaches here.
            updated = true;
            break;
          case "doc_annotation":
            updated = updateDocAnnotation(
              db,
              owner.id,
              {
                claimText: plain,
                // Canonical quote checks have their own progress and evidence
                // invalidation. An unchanged synthesis must not erase that work.
                ...(plain !== owner.markdown
                  ? { verificationState: "unverified" as const, lastVerifiedAt: null }
                  : {}),
              },
              now,
            );
            break;
          case "person_annotation":
            // Text changes were refused before any node write; classification is canonical too.
            throw new KnowledgeStorageError(
              "claim_invalid",
              "Use canonical person annotation tools to edit profile text",
            );
          default:
            return assertNever(proposed.kind);
        }
      if (!updated)
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Canonical owner can no longer be revised",
        );
    } finally {
      db.prepare("DELETE FROM knowledge_owner_write_guard WHERE kind=? AND owner_id=?").run(
        proposed.kind,
        owner.id,
      );
    }
    // This transaction has projected the latest canonical owner into the saved
    // node. A prior update hint is covered; replaying it after mirror refresh
    // would manufacture a revision conflict despite no intervening mutation.
    // Deletions remain independently actionable, and later writes enqueue anew.
    db.prepare(
      "DELETE FROM knowledge_owner_changes WHERE kind=? AND owner_id=? AND operation='update'",
    ).run(proposed.kind, owner.id);
    return result;
  })();
}

/** Upgrade is a conversion, not evidence of completion, verification, or renewed intent. */
export function convertKnowledgeOwner(
  db: Database.Database,
  kind: KnowledgeOwnerKind,
  ownerId: string,
  now: number,
): ReturnType<typeof saveKnowledgeNode> {
  return db.transaction(() => {
    const existing = getKnowledgeNode(db, ownerId);
    if (existing) {
      if (existing.kind !== kind || existing.ownerId !== ownerId)
        throw new KnowledgeStorageError(
          "claim_invalid",
          "Canonical owner identity collides with another synthesis node",
        );
      return { node: existing, meaningChanged: false };
    }
    const owner = readKnowledgeOwner(db, kind, ownerId);
    return saveKnowledgeNode(db, buildLegacyOwnerKnowledge(db, owner, 0, now), now);
  })();
}

/** Resolve fresh canonical owners before the periodic conversion sweep reaches them. */
export function materializeKnowledgeOwner(
  db: Database.Database,
  ownerId: string,
  now: number,
  budget?: { chars: number; references: number },
): ReturnType<typeof getKnowledgeNode> {
  if (!isKnowledgeOwnerReadable(db, ownerId)) return null;
  const owners: Array<[KnowledgeOwnerKind, string]> = [
    ["loop", "open_loops"],
    ["observation", "observations"],
    ["doc_annotation", "doc_annotations"],
    ["person_annotation", "person_annotations"],
  ];
  const matches = owners.filter(
    ([, table]) =>
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) &&
      db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(ownerId),
  );
  if (matches.length > 1)
    throw new KnowledgeStorageError("reference_invalid", "Discovery target identity is ambiguous");
  const kind = matches[0]?.[0];
  if (!kind) return null;
  if (budget) {
    const owner = readKnowledgeOwner(db, kind, ownerId);
    if (
      owner.markdown.length > budget.chars ||
      owner.evidenceDocumentIds.length > budget.references
    )
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Discovery target conversion exceeds the bounded writer budget; ground fewer owners per call",
      );
    budget.chars -= owner.markdown.length;
    budget.references -= owner.evidenceDocumentIds.length;
  }
  return convertKnowledgeOwner(db, kind, ownerId, now).node;
}

export function buildLegacyOwnerKnowledge(
  db: Database.Database,
  owner: KnowledgeOwnerSnapshot,
  expectedRevision: number,
  now: number,
): SaveKnowledgeNodeInput {
  const ownerId = owner.id;
  const kind = owner.kind;
  const versions: Record<string, string> = {};
  // Generated mirrors are not evidence. Deleted or removed sources drop out;
  // the owner's text survives them, as unsupported context for review.
  for (const id of owner.evidenceDocumentIds) {
    if (knowledgeEvidenceAvailability(db, id) !== "readable") continue;
    const doc = db
      .prepare<[string], { content_hash: string }>(
        `SELECT ${knowledgeSourceRevisionSql()} AS content_hash FROM documents d WHERE id=?`,
      )
      .get(id);
    if (doc) versions[`source:${id}`] = doc.content_hash;
  }
  // Escape legacy claim-like syntax: migration must not interpret arbitrary old
  // text as authoritative new provenance markup.
  const escaped = owner.markdown.replace(/<\/?claim\b/g, (token) => `\\${token}`);
  const refs = Object.keys(versions);
  const groups = Array.from({ length: Math.ceil(refs.length / 64) }, (_, index) =>
    refs.slice(index * 64, index * 64 + 64),
  );
  if (groups.length > 16)
    throw new LegacyOwnerConversionError(
      "claim_invalid",
      "provenance_limit",
      "Legacy provenance exceeds the bounded conversion context",
    );
  let markdown = escaped;
  const claimStates: NonNullable<SaveKnowledgeNodeInput["claims"]> = [];
  for (let index = groups.length - 1; index >= 0; index--) {
    const group = groups[index]!;
    const id = index === 0 ? "legacy" : `legacy-context-${index}`;
    markdown = `<claim id="${id}" refs="${group.join(" ")}">${markdown}</claim>`;
    claimStates.push({
      id,
      relations: Object.fromEntries(group.map((ref) => [ref, "context" as const])),
    });
  }
  return {
    id: ownerId,
    ownerId,
    kind,
    title: owner.title,
    markdown,
    expectedRevision,
    inputVersions: versions,
    canonicalFields: owner.canonicalFields,
    claims: claimStates,
    metadata: {
      uncertainty: 1,
      activity:
        (kind === "loop" && owner.canonicalFields.state !== "open") ||
        (kind === "observation" && historicalObservationFields(owner.canonicalFields, now)) ||
        owner.canonicalFields.invalidatedAt != null
          ? "historical"
          : "active",
    },
  };
}

/** The prose of an observation's synthesis node. */
export function observationMarkdown(summary: string, why: string): string {
  return why.trim() ? `${summary}\n\nWhy it matters: ${why}` : summary;
}
