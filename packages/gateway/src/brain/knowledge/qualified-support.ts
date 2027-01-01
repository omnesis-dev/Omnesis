// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { systemClock } from "../storage/types.js";
import { knowledgeLookup } from "./read-lookups.js";
import { proofPolicyCurrentSql } from "./proof-policy.js";
import {
  KnowledgeReferenceReader,
  type KnowledgeProofInputs,
  selectedReferenceAuthority,
  proofDeadline,
} from "./reference-reader.js";
import { getKnowledgeNodeContent } from "./storage-read.js";
import { knowledgeHash } from "./storage-validation.js";
import type { ProofRechecks } from "./proof-rechecks.js";
import type Database from "better-sqlite3";

/** A qualified statement; the optional symbol is host-only and never serialized. */
export interface QualifiedKnowledgeSupport {
  readonly [selectedReferenceAuthority]?: string;
  ref: string;
  revision: string | number;
  text: string;
  interpretationContext?: string;
}

/** Bind a current, bounded selection to its exact statements and transitive
 * proofs. The caller owns the page access check and the read transaction.
 * Keep only selectors and digests in the host's citation receipts. */
export function readFocusedKnowledgeSupport(
  db: Database.Database,
  nodeId: string,
  capturedRefs: readonly string[],
  now?: number,
  rechecks?: ProofRechecks,
  inputs?: KnowledgeProofInputs,
) {
  return focusedSupport(db, nodeId, capturedRefs, "deliver", now, rechecks, inputs);
}

/** A turn can receive several independently bounded focused reads. Recheck
 * their union under one snapshot and expose only the proof digests. The
 * 16-reference ceiling and each statement's delivery cap still apply. */
export function revalidateFocusedAuthorities(
  db: Database.Database,
  nodeId: string,
  capturedRefs: readonly string[],
) {
  return focusedSupport(db, nodeId, capturedRefs, "revalidate").authorities;
}

function focusedSupport(
  db: Database.Database,
  nodeId: string,
  capturedRefs: readonly string[],
  purpose: "deliver" | "revalidate",
  now?: number,
  rechecks?: ProofRechecks,
  inputs?: KnowledgeProofInputs,
) {
  const result = qualifiedSupport(
    db,
    nodeId,
    { capturedRefs, captureAuthority: true, now, inputs },
    purpose,
    rechecks,
  );
  const authorities = new Map<string, string>();
  const verifiedSupport = result.verifiedSupport.map(
    ({ [selectedReferenceAuthority]: proof, ...statement }) => {
      if (proof) authorities.set(statement.ref, knowledgeHash([statement, proof]));
      return statement;
    },
  );
  return {
    verifiedSupport,
    truncated: result.truncated,
    authorities:
      capturedRefs.length && !result.truncated && authorities.size === capturedRefs.length
        ? authorities
        : undefined,
  };
}

/** Exact claim authority, independently of unrelated stale sibling assertions.
 * Callers retain their whole-page privacy and exact projection/read fences. */
export function readQualifiedKnowledgeSupport(
  db: Database.Database,
  nodeId: string,
  options: {
    asOf?: number;
    now?: number;
    capturedRefs?: readonly string[];
    /** For a ranked preview, spend the read and delivery budgets in selection order. */
    inCaptureOrder?: boolean;
    captureAuthority?: boolean;
    inputs?: KnowledgeProofInputs;
    /** Optional owner previews can skip expensive originals, never grant support. */
    allowSourceRead?: (id: string) => boolean;
    inspectDeadline?: (ref: string, until: number) => void;
  } = {},
): { verifiedSupport: QualifiedKnowledgeSupport[]; truncated: boolean } {
  return qualifiedSupport(db, nodeId, options, "deliver");
}

function qualifiedSupport(
  db: Database.Database,
  nodeId: string,
  options: NonNullable<Parameters<typeof readQualifiedKnowledgeSupport>[2]>,
  purpose: "deliver" | "revalidate",
  rechecks?: ProofRechecks,
) {
  return db.transaction(() => {
    const node = options.inputs
      ? options.inputs.content(nodeId)
      : getKnowledgeNodeContent(db, nodeId);
    const verifiedSupport: QualifiedKnowledgeSupport[] = [];
    if (
      !node ||
      !["wiki", "root", "loop"].includes(node.kind) ||
      node.canonicalFields.withdrawn === true
    )
      return { verifiedSupport, truncated: false };
    if (
      options.capturedRefs &&
      (options.capturedRefs.length > 16 ||
        new Set(options.capturedRefs).size !== options.capturedRefs.length)
    )
      return { verifiedSupport, truncated: true };
    const at = options.asOf ?? options.now ?? systemClock();
    const prefix = node.kind === "loop" ? "loop" : "wiki";
    const selected = options.capturedRefs?.map((ref) => {
      const start = `${prefix}:${nodeId}#claim:`;
      return ref.startsWith(start) ? ref.slice(start.length) : "";
    });
    const claims = knowledgeLookup<
      (string | number)[],
      {
        id: string;
        epistemic_status: string;
        modality: string;
        attribution: string | null;
        valid_from: number | null;
        valid_until: number | null;
      }
    >(
      db,
      `SELECT id,epistemic_status,modality,attribution,valid_from,valid_until
      FROM knowledge_claims c WHERE node_id=? AND verification='verified'
      AND epistemic_status='asserted' AND ${proofPolicyCurrentSql("contextual")} AND modality!='question'
      AND (valid_from IS NULL OR valid_from<=?) AND (valid_until IS NULL OR valid_until>?)
      ${options.asOf === undefined ? "" : "AND (valid_from IS NOT NULL OR valid_until IS NOT NULL)"}
      ${options.capturedRefs ? `AND id IN (SELECT value FROM json_each(?))` : ""}
      ORDER BY span_start,id LIMIT 17`,
    ).all(nodeId, at, at, ...(selected ? [JSON.stringify(selected)] : []));
    if (selected && options.inCaptureOrder)
      claims.sort((a, b) => selected.indexOf(a.id) - selected.indexOf(b.id));
    let truncated = claims.length > 16;
    let bytes = 0;
    const views = new KnowledgeReferenceReader(
      db,
      options.captureAuthority,
      at,
      options.allowSourceRead,
      rechecks,
    ).claimReferences(
      nodeId,
      claims.slice(0, 16).map((claim) => claim.id),
      options.inputs,
    );
    for (const view of views) {
      if (!view.verified || view.stale) continue;
      const claim = claims.find((claim) => view.ref === `${prefix}:${nodeId}#claim:${claim.id}`)!;
      const value = {
        ...(view[selectedReferenceAuthority]
          ? { [selectedReferenceAuthority]: view[selectedReferenceAuthority] }
          : {}),
        ref: view.ref,
        revision: view.revision,
        ...(view.interpretationContext
          ? { interpretationContext: JSON.stringify(view.interpretationContext) }
          : {}),
        text: JSON.stringify({
          statement: view.text,
          semantics: {
            epistemicStatus: claim.epistemic_status,
            modality: claim.modality,
            attribution: claim.attribution,
            validFrom: claim.valid_from,
            validUntil: claim.valid_until,
          },
        }),
      };
      const size = Buffer.byteLength(JSON.stringify(value));
      if (size > 16_384 || (purpose === "deliver" && bytes + size > 16_384)) {
        truncated = true;
        continue;
      }
      bytes += size;
      const deadline = view[proofDeadline];
      if (deadline !== undefined) options.inspectDeadline?.(view.ref, deadline);
      verifiedSupport.push(value);
    }
    // A bounded traversal may withhold a candidate without returning a view.
    if (views.length < Math.min(claims.length, 16)) truncated = true;
    return { verifiedSupport, truncated };
  })();
}
