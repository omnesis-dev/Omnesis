// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ANNOTATION_CONTEXT_VERIFIER } from "../annotation-verification.js";
import {
  CONTEXTUAL_VERIFIER,
  hasClaimQualifiers,
  requiresContextualProof,
} from "./claim-context.js";
import { placementOnlySql } from "./nested-claims.js";
import type { KnowledgeClaim } from "./types.js";

const singleContextual = "contextual-entailment-verifier-v6";
const singleAnnotation = "annotation-context-verifier-v4";
const priorContextual = "contextual-entailment-verifier-v5";
const priorAnnotation = "annotation-context-verifier-v3";
/** A required generated witness needs a current proof before we can retry. */
export const WAITING_FOR_PROOF = "awaiting-prerequisite-verification";
/** A direct witness was ready, but the verifier could not give a verdict.
 * No generated prerequisite needs to wake this review. */
const RETRY_DIRECT = "awaiting-direct-verification";

/** Both markers carry no authority. A verdict or changed input clears them. */
export function proofPending(verifier: KnowledgeClaim["verifier"]): boolean {
  return verifier === WAITING_FOR_PROOF || verifier === RETRY_DIRECT;
}

/** Preserve only an existing, unchanged obligation. A projected stale
 * ancestor leaves the recorded verifier intact. Physical invalidation
 * clears it. Only a formerly chosen prerequisite can start a blocked review. */
export function pendingProofMarker(
  previous: KnowledgeClaim | undefined,
  fingerprint: string,
  support: readonly { ref: string; awaitingProof?: true; verified: boolean; stale: boolean }[],
  sufficient: boolean,
): string | undefined {
  if (!previous || previous.fingerprint !== fingerprint) return;
  const pending = proofPending(previous.verifier);
  if (sufficient) {
    if (!pending && previous.verification !== "verified") return;
    // An outage on the first attempt is possible even when no generated
    // proof is involved. Mixed proofs still wait on every required premise.
    const direct = (view: (typeof support)[number]) =>
      view.verified && !view.stale && !view.ref.includes("#claim:");
    return (previous.supportLogic === "any" ? support.some(direct) : support.every(direct))
      ? RETRY_DIRECT
      : WAITING_FOR_PROOF;
  }
  if (
    !pending &&
    previous.verification !== "verified" &&
    !(previous.verification === "stale" && previous.verifier)
  )
    return;
  if (
    support.some(
      (view) =>
        view.awaitingProof &&
        (pending || previous.supportLogic !== "any" || previous.witnessRefs.includes(view.ref)),
    )
  )
    return WAITING_FOR_PROOF;
  return;
}

/** An old verdict is equivalent only when neither its asserted meaning nor
 * its authorized evidence changed. Ignore context links and unchosen branches. */
export function proofPolicyCurrent(
  kind: string,
  claim: KnowledgeClaim,
  supports: (ref: string) => boolean,
): boolean {
  const annotation = kind === "doc_annotation" || kind === "person_annotation";
  if (!requiresContextualProof(kind)) return true;
  if (claim.verifier === (annotation ? ANNOTATION_CONTEXT_VERIFIER : CONTEXTUAL_VERIFIER))
    return true;
  const prior = annotation ? priorAnnotation : priorContextual;
  const recent = claim.verifier === (annotation ? singleAnnotation : singleContextual);
  // These labels track qualifiers and placement, but also cover builds
  // which could bind a selected quote to its first occurrence. A passage
  // needs a new verdict unless the upgrade established a unique match.
  const unique = claim.verifier === prior + "-unique";
  if (!recent && ((!unique && claim.verifier !== prior) || hasClaimQualifiers(claim))) return false;
  const chosen = (claim.supportLogic === "any" ? claim.witnessRefs : claim.refs).filter(supports);
  // These verdicts never identified a contribution from every required
  // part. An alternative or a context link does not add a required part.
  return (
    chosen.length === 1 &&
    !chosen.some(
      (ref) => (!recent && ref.includes("#claim:")) || (!unique && ref.includes("#evidence:")),
    )
  );
}

/** Same contract in storage. Requires knowledge_claims c and, for mixed
 * readers, knowledge_nodes n. CASE keeps the dependency lookup (by the
 * claim's primary-key prefix) off the path for current proofs. */
export function proofPolicyCurrentSql(kind: "contextual" | "mixed"): string {
  const marker = (contextual: string, annotation: string) =>
    kind === "contextual"
      ? `'${contextual}'`
      : `CASE WHEN n.kind IN ('doc_annotation','person_annotation') THEN '${annotation}' ELSE '${contextual}' END`;
  const prior = marker(priorContextual, priorAnnotation);
  const recent = marker(singleContextual, singleAnnotation);
  return `(CASE
    WHEN c.verifier=${marker(CONTEXTUAL_VERIFIER, ANNOTATION_CONTEXT_VERIFIER)} THEN 1
    WHEN c.verifier IN (${recent},${prior}, ${prior}||'-unique') AND (
      c.verifier=${recent} OR (c.modality='observation'
      AND c.attribution IS NULL AND c.valid_from IS NULL AND c.valid_until IS NULL))
    THEN (
      SELECT COUNT(*)=1 AND COALESCE(MAX(
        (c.verifier!=${recent} AND instr(proof.ref,'#claim:')>0) OR
        (c.verifier!=${prior}||'-unique' AND instr(proof.ref,'#evidence:')>0)
      ),0)=0 FROM knowledge_dependencies proof
      WHERE proof.node_id=c.node_id AND proof.claim_id=c.id AND proof.relation='supports'
        AND (c.support_logic!='any' OR proof.ref IN (SELECT value FROM json_each(c.witness_refs_json)))
    )
    ELSE 0 END)`;
}

/** Same eligibility for nomination and admission. A failed direct check
 * needs only the existing retry delay. A dependent waiting for generated
 * support also needs a current verdict at the cited meaning.
 * At most 64 dependency rows per waiting claim and 16 levels of placement
 * per selected claim. Never follow a page's unrelated siblings. The retry delay
 * and the full proof and visibility checks at save time still apply. */
export const proofPolicyDueSql = `(CASE
  WHEN c.verification='verified' THEN NOT ${proofPolicyCurrentSql("mixed")}
  WHEN c.verification='unverified' AND c.verifier='${RETRY_DIRECT}' THEN 1
  WHEN c.verification='unverified' AND c.verifier='${WAITING_FOR_PROOF}' THEN (
    SELECT SUM(ready)>=CASE WHEN c.support_logic='any' THEN 1 ELSE COUNT(*) END FROM (
      SELECT (
        WITH RECURSIVE placement(id,depth) AS (
          SELECT substr(d.ref,instr(d.ref,'#claim:')+7),1
          UNION ALL
          SELECT p.parent_id,a.depth+1 FROM placement a
          JOIN knowledge_claims p ON p.node_id=d.target_id AND p.id=a.id
          WHERE a.depth<16 AND p.parent_id IS NOT NULL
        )
        SELECT MIN(CASE WHEN c.verification='verified' AND c.epistemic_status='asserted'
          AND (a.depth>1 OR (d.input_version_json=CAST(c.meaning_revision AS TEXT) AND NOT ${placementOnlySql}))
          AND (a.depth<16 OR c.parent_id IS NULL)
          AND n.id IS NOT NULL AND COALESCE(json_extract(n.fields_json,'$.withdrawn'),0)!=1
          AND ${proofPolicyCurrentSql("mixed")} THEN 1 ELSE 0 END)
        FROM placement a LEFT JOIN knowledge_claims c ON c.node_id=d.target_id AND c.id=a.id
        LEFT JOIN knowledge_nodes n ON n.id=d.target_id
      ) AS ready FROM knowledge_dependencies d
      WHERE d.node_id=c.node_id AND d.claim_id=c.id AND d.relation='supports'
        AND d.target_kind='node' AND instr(d.ref,'#claim:')>0
    )
  ) ELSE 0 END)`;
