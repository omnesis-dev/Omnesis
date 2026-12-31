// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { labFeatureEnabled } from "../../lab/store.js";
import { systemClock } from "../storage/types.js";
import { chronologyGuidance, selectKnowledgeChronology } from "./evidence-chronology.js";
import {
  CLAIM_EXCERPT_CHARS,
  focusClaimGroups,
  linkedClaimGroup,
  originalCues,
  PROVENANCE_CHARS,
} from "./document-context-focus.js";
import { shareSupportScope } from "./shared-support.js";
import { readFocusedKnowledgeSupport, readQualifiedKnowledgeSupport } from "./qualified-support.js";
import {
  knowledgeAnswerGuidance,
  knowledgeAnswerPolicy,
  type KnowledgeAnswerOptions,
} from "./answer-policy.js";
import { proofPending, proofPolicyCurrentSql } from "./proof-policy.js";
import { ProofRechecks } from "./proof-rechecks.js";
import { knowledgeLookup, withKnowledgeLookups, knowledgeTablePresent } from "./read-lookups.js";
import { KnowledgeProofInputs } from "./reference-reader.js";
import { isKnowledgeDocumentReadable } from "./retrieval-fence.js";
import { parseClaimReference } from "./references.js";
import { resolveKnowledgeReference } from "./storage-validation.js";
import { KNOWLEDGE_SOURCE_ID, KNOWLEDGE_PROVIDER_ID } from "./source-meta.js";
import type { FreshKnowledgeProjection } from "./projection-read.js";
import type { KnowledgeClaim } from "./types.js";
import type { ToolContext } from "@omnesis/agent";
import type Database from "better-sqlite3";

type Db = Database.Database;

/** Same bounded, privacy-fenced context as a normal projection read. */
export function readKnowledgeNodeDocumentContext(
  db: Db,
  nodeId: string,
  options: KnowledgeAnswerOptions = {},
) {
  if (!knowledgeTablePresent(db, "knowledge_nodes")) return undefined;
  const id = projectionId(db, nodeId, "direct");
  if (!id) return undefined;
  const context = readKnowledgeDocumentContext(db, id, options);
  return context ? { ...context, documentId: id } : undefined;
}
const PROVENANCE_LIMIT = 32;
const NAVIGATION_LIMIT = 16;

// Deliberate reads can reach history. A malformed legacy node must neither
// supply a route nor interrupt lookup of unrelated pages.
export const unwithdrawnNodeSql = `CASE WHEN json_valid(n.fields_json) AND json_valid(n.metadata_json)
  THEN json_extract(n.fields_json,'$.withdrawn') IS NOT 1 END`;

/** Identity only. Both pointer and direct context reads check the mirror's
 * readability and effective revision before exposing it. */
export function projectionId(db: Db, nodeId: string, path: "direct" | "nested"): string | null {
  const node = db
    .prepare<[string], { kind: string }>(
      `SELECT kind FROM knowledge_nodes n WHERE id=? AND ${unwithdrawnNodeSql}`,
    )
    .get(nodeId);
  // An authorized direct read has its own gate. Its nested links can point
  // at a task that is no longer available at the time of this read.
  if (!node || (path === "nested" && node.kind === "loop" && !labFeatureEnabled(db, "tasks")))
    return null;
  const row = db
    .prepare<[string, string, string], { id: string }>(
      `SELECT id FROM documents WHERE rowid=(
        SELECT rowid FROM documents WHERE provider_id=? AND source_id=? AND external_id=? LIMIT 1)`,
    )
    .get(KNOWLEDGE_PROVIDER_ID, KNOWLEDGE_SOURCE_ID, nodeId);
  return row?.id ?? null;
}

/**
 * A maintained wiki or root page's `wiki:<nodeId>` reference from the id of its
 * corpus projection — the id a search hit carries. Null for every other document.
 */
export function knowledgePageRefForDocument(db: Db, documentId: string): string | null {
  if (!knowledgeTablePresent(db, "knowledge_nodes")) return null;
  const node = db
    .prepare<[string, string, string], { id: string }>(
      `SELECT n.id FROM documents d JOIN knowledge_nodes n ON n.id=d.external_id WHERE d.id=? AND d.provider_id=? AND d.source_id=? AND n.kind IN ('wiki','root') AND ${unwithdrawnNodeSql} LIMIT 1`,
    )
    .get(documentId, KNOWLEDGE_PROVIDER_ID, KNOWLEDGE_SOURCE_ID);
  return node ? `wiki:${node.id}` : null;
}

export function resolveKnowledgeDocumentAlias(db: Db, id: string): string | null {
  if (!id.startsWith("wiki:")) return id;
  if (!/^wiki:[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
  if (!knowledgeTablePresent(db, "knowledge_nodes")) return null;
  // Resolve identity only. The fetch port applies source authorization and its
  // byte cap before the ordinary full-read privacy/revision fence materializes it.
  return (
    knowledgeLookup<[string, string, string], { id: string }>(
      db,
      `SELECT id FROM documents WHERE rowid=(
          SELECT d.rowid FROM documents d JOIN knowledge_nodes n ON n.id=d.external_id
          WHERE d.provider_id=? AND d.source_id=? AND n.id=? AND n.kind IN ('wiki','root')
            AND ${unwithdrawnNodeSql} LIMIT 1)`,
    ).get(KNOWLEDGE_PROVIDER_ID, KNOWLEDGE_SOURCE_ID, id.slice(5))?.id ?? null
  );
}

/**
 * Pointer-only context for an already-authorized projection read. The caller holds
 * the document-read SQLite snapshot and omits this overlay for restricted grants.
 * Limits bound rows inspected as well as output; filtered pointers are not counted
 * or identified. A truncated page is a lead, never a complete evidence inventory.
 */
export function readKnowledgeDocumentContext(
  db: Db,
  documentId: string,
  options: KnowledgeAnswerOptions = {},
) {
  return readKnowledgeDocumentViews(db, documentId, options)?.context;
}

function readDocumentNode(db: Db, documentId: string) {
  const document = db
    .prepare<[string], { source_id: string; external_id: string }>(
      "SELECT source_id,external_id FROM documents WHERE id=?",
    )
    .get(documentId);
  if (document?.source_id !== KNOWLEDGE_SOURCE_ID || !isKnowledgeDocumentReadable(db, documentId))
    return undefined;
  return db
    .prepare<
      [string],
      { id: string; kind: string; revision: number; validity: string; text_length: number }
    >(
      "SELECT n.id,n.kind,n.revision,json_extract(d.metadata,'$.extra.knowledgeValidity') AS validity,length(n.plain_text) AS text_length FROM knowledge_nodes n JOIN documents d ON d.external_id=n.id WHERE d.id=?",
    )
    .get(documentId);
}

/** Build the receipt and the optional presentation together in the authorized
 * fetch transaction. Only the exact mirror validator can supply a fresh view. */
export function readKnowledgeDocumentViews(
  db: Db,
  document: string | FreshKnowledgeProjection,
  options: KnowledgeAnswerOptions,
  focus?: ToolContext["knowledgeFocus"],
) {
  const node =
    typeof document === "string"
      ? readDocumentNode(db, document)
      : {
          id: document.node.id,
          kind: document.node.kind,
          revision: document.node.revision,
          validity: document.node.validity,
          text_length: document.node.plainText.length,
        };
  if (!node) return undefined;
  return withKnowledgeLookups(db, () => {
    const allow = options.allowVerifiedAnswers !== false;
    let inputs: ContextInputs | undefined;
    if (db.inTransaction && focus && (node.kind === "wiki" || node.kind === "root")) {
      const pointers: ContextInputs["pointers"] = new Map();
      const cues =
        allow &&
        options.asOf === undefined &&
        node.kind === "wiki" &&
        node.validity === "current" &&
        focus.question &&
        focus.claimId === undefined &&
        focus.asOf === undefined
          ? originalCues(db, focus.question, pointers)
          : undefined;
      inputs = { proofs: new KnowledgeProofInputs(db, cues?.observe), pointers, cues };
    }
    const context = buildKnowledgeDocumentContext(db, node, options, inputs);
    const focused = focus && focusKnowledgeDocumentContext(db, context, focus, allow, inputs);
    return { context, focused };
  });
}

interface ContextInputs {
  proofs: KnowledgeProofInputs;
  pointers: Map<string, NonNullable<ReturnType<typeof pointer>>>;
  cues: ReturnType<typeof originalCues>;
}

function pointer(db: Db, id: string) {
  if (!isKnowledgeDocumentReadable(db, id)) return null;
  return (
    db
      .prepare<
        [string],
        {
          documentId: string;
          title: string;
          sourceCreatedAt: string | null;
          sourceUpdatedAt: string | null;
        }
      >(
        "SELECT id AS documentId,substr(title,1,300) AS title,substr(source_created_at,1,64) AS sourceCreatedAt,substr(source_updated_at,1,64) AS sourceUpdatedAt FROM documents WHERE id=?",
      )
      .get(id) ?? null
  );
}

export type KnowledgeProvenance = ReturnType<typeof readProvenance>;

function readProvenance(
  db: Db,
  node: { id: string; validity: string },
  characters: number,
  inputs?: ContextInputs,
  focus?: Pick<ReturnType<typeof focusClaimGroups>, "ids" | "truncated">,
) {
  const dependencies = db
    .prepare<
      (string | number)[],
      {
        claim_id: string;
        parent_id: string | null;
        ref: string | null;
        relation: string;
        claim_text: string;
        text_length: number;
        input_version_json: string;
        verification: KnowledgeClaim["verification"];
        verifier: string | null;
        contextual: number;
        epistemic_status: KnowledgeClaim["epistemicStatus"];
        modality: KnowledgeClaim["modality"];
        support_logic: KnowledgeClaim["supportLogic"];
        attribution: string | null;
        valid_from: number | null;
        valid_until: number | null;
      }
    >(
      `SELECT c.id AS claim_id,c.parent_id,d.ref,d.relation,d.input_version_json,substr(c.text,1,${CLAIM_EXCERPT_CHARS}) AS claim_text,length(c.text) AS text_length,c.verification,c.verifier,${proofPolicyCurrentSql("contextual")} AS contextual,c.epistemic_status,c.modality,c.support_logic,substr(c.attribution,1,300) AS attribution,c.valid_from,c.valid_until FROM
      ${focus ? "json_each(?) ranked CROSS JOIN knowledge_claims c ON c.id=ranked.value" : "knowledge_claims c"}
      LEFT JOIN knowledge_dependencies d ON c.node_id=d.node_id AND c.id=d.claim_id WHERE c.node_id=? ORDER BY ${focus ? "ranked.key" : "c.id"},d.ref LIMIT ?`,
    )
    .all(...(focus ? [JSON.stringify(focus.ids)] : []), node.id, PROVENANCE_LIMIT + 1);
  const provenance = dependencies.slice(0, PROVENANCE_LIMIT).flatMap((dependency) => {
    try {
      if (dependency.ref === null) return [];
      const ref = parseClaimReference(dependency.ref);
      const resolved = inputs ? inputs.proofs.resolve(ref) : resolveKnowledgeReference(db, ref);
      const id =
        resolved.targetKind === "source"
          ? resolved.targetId
          : projectionId(db, resolved.targetId, "nested");
      const target = id ? (inputs?.pointers.get(id) ?? pointer(db, id)) : null;
      if (!target) return [];
      inputs?.pointers.set(target.documentId, target);
      return [
        {
          claimId: dependency.claim_id,
          relation: dependency.relation,
          ref: dependency.ref,
          ...target,
          ...(ref.selector?.kind === "claim" ? { targetClaimId: ref.selector.id } : {}),
          observedVersion: JSON.parse(dependency.input_version_json) as string | number,
          currentVersion: resolved.revision,
          stale: resolved.stale || JSON.parse(dependency.input_version_json) !== resolved.revision,
        },
      ];
    } catch {
      return [];
    }
  });
  // The preview can suppress an entire group with an unavailable
  // dependency. Do not infer independence from what happens to remain.
  if (inputs && !focus && dependencies.length !== provenance.length) inputs.cues = undefined;
  const claims: Array<
    Pick<
      KnowledgeClaim,
      | "id"
      | "verification"
      | "epistemicStatus"
      | "modality"
      | "supportLogic"
      | "attribution"
      | "validFrom"
      | "validUntil"
    > & {
      parentId?: string;
      incomplete?: boolean;
      excerpt: string;
      truncated: boolean;
      verificationScope: "claim_text" | "page_context" | null;
    }
  > = [];
  let remainingClaimCharacters = Math.min(PROVENANCE_CHARS, characters);
  for (const dependency of dependencies.slice(0, PROVENANCE_LIMIT)) {
    if (
      (dependency.ref !== null &&
        !provenance.some((item) => item.claimId === dependency.claim_id)) ||
      claims.some((claim) => claim.id === dependency.claim_id)
    )
      continue;
    const excerpt = dependency.claim_text.slice(0, remainingClaimCharacters);
    remainingClaimCharacters -= excerpt.length;
    claims.push({
      id: dependency.claim_id,
      ...(dependency.parent_id ? { parentId: dependency.parent_id } : {}),
      ...(dependencies.some(
        (row) =>
          row.claim_id === dependency.claim_id &&
          row.ref !== null &&
          !provenance.some((item) => item.claimId === row.claim_id && item.ref === row.ref),
      )
        ? { incomplete: true }
        : {}),
      excerpt,
      truncated: excerpt.length < dependency.text_length,
      // Until individually evaluated, a stale page cannot vouch for this claim.
      verification: node.validity === "stale" ? "stale" : dependency.verification,
      verificationScope: dependency.contextual
        ? "page_context"
        : dependency.verifier && !proofPending(dependency.verifier)
          ? "claim_text"
          : null,
      epistemicStatus: dependency.epistemic_status,
      modality: dependency.modality,
      supportLogic: dependency.support_logic,
      attribution: dependency.attribution,
      validFrom: dependency.valid_from,
      validUntil: dependency.valid_until,
    });
  }
  // Surface the relationship only if the enclosing claim survived the
  // same pointer and visibility checks as the child.
  const shown = new Map(claims.map((claim) => [claim.id, claim]));
  for (const claim of claims) {
    if (claim.parentId && !shown.has(claim.parentId)) {
      delete claim.parentId;
      claim.incomplete = true;
    }
  }
  // A visible parent can itself be missing a qualification. Carry that gap
  // down without exposing hidden identifiers or depending on lexical ID order.
  for (const claim of claims) {
    let parent = claim.parentId;
    for (let depth = 1; parent; depth++) {
      const enclosing = shown.get(parent);
      if (!enclosing || enclosing.incomplete || depth >= shown.size) {
        claim.incomplete = true;
        break;
      }
      parent = enclosing.parentId;
    }
  }
  return {
    claims,
    items: provenance,
    limit: PROVENANCE_LIMIT,
    truncated: focus
      ? focus.truncated ||
        focus.ids.length !== claims.length ||
        claims.some((claim) => claim.incomplete)
      : dependencies.length > PROVENANCE_LIMIT,
  };
}

function buildKnowledgeDocumentContext(
  db: Db,
  node: {
    id: string;
    kind: string;
    revision: number;
    validity: string;
    text_length: number;
  },
  options: KnowledgeAnswerOptions,
  inputs?: ContextInputs,
) {
  const at = options.asOf ?? options.now ?? systemClock();
  const pointers = readProvenance(db, node, node.text_length, inputs);
  const { claims, items: provenance } = pointers;
  const { verifiedSupport, truncated: supportTruncated } = readQualifiedKnowledgeSupport(
    db,
    node.id,
    { asOf: options.asOf, now: at, inputs: inputs?.proofs },
  );
  for (const claim of claims) {
    if (
      verifiedSupport.some(
        (view) =>
          view.ref === `${node.kind === "loop" ? "loop" : "wiki"}:${node.id}#claim:${claim.id}`,
      )
    )
      claim.verification = "verified";
  }
  const links = db
    .prepare<[string, string, number], { from_id: string; to_id: string; kind: string }>(
      "SELECT from_id,to_id,kind FROM knowledge_links WHERE from_id=? OR to_id=? ORDER BY from_id,to_id,kind LIMIT ?",
    )
    .all(node.id, node.id, NAVIGATION_LIMIT + 1);
  const navigation = links.slice(0, NAVIGATION_LIMIT).flatMap((link) => {
    const id = projectionId(db, link.from_id === node.id ? link.to_id : link.from_id, "nested");
    const target = id ? pointer(db, id) : null;
    return target
      ? [
          {
            direction: link.from_id === node.id ? "outgoing" : "incoming",
            relationship: link.kind,
            ...target,
          },
        ]
      : [];
  });
  const chronological =
    options.asOf !== undefined ||
    claims.some(
      (claim) =>
        claim.validFrom !== null ||
        claim.validUntil !== null ||
        claim.epistemicStatus !== "asserted" ||
        claim.modality === "question",
    ) ||
    provenance.some((item) => item.relation === "contradicts");
  return {
    nodeId: node.id,
    kind: node.kind,
    revision: node.revision,
    validity: node.validity,
    answerPolicy: knowledgeAnswerPolicy(verifiedSupport, options),
    guidance:
      "This is a summary Omnesis wrote, not a source. " +
      knowledgeAnswerGuidance(verifiedSupport, options) +
      " verifiedSupport lists statements individually checked against current sources; other prose is orientation. For claims outside verifiedSupport, provenance.claims lists each claim, and provenance.items gives the documentId (with matching claimId) each rests on; read those with fetch_many. References sharing a claimId support that claim together under its supportLogic, not phrase by phrase. A stale summary, a stale item or a missing pointer grants no additional authority beyond verifiedSupport. Source timestamps describe when a record was created or changed, not when its events happened, and the summary's own timestamps describe when it was written or maintained; check later evidence when currentness matters. A current validity means its sources have not changed since, not that every statement still describes today. Navigation links are for finding related pages, not support. A truncated list is incomplete." +
      (chronological
        ? " Claim time bounds use epoch milliseconds with validFrom inclusive and validUntil exclusive. " +
          chronologyGuidance
        : ""),
    verifiedSupport,
    supportCoverage: { partial: node.validity !== "current", truncated: supportTruncated },
    provenance: pointers,
    ...(chronological
      ? { chronology: selectKnowledgeChronology(pointers, at, options.asOf !== undefined) }
      : {}),
    navigation: {
      items: navigation,
      limit: NAVIGATION_LIMIT,
      truncated: links.length > NAVIGATION_LIMIT,
    },
  };
}

/**
 * Owner-only presentation in the original authorized read transaction.
 * A complete current focus can qualify statements beyond the ordinary page
 * budget. Return their host-only citation proof separately from the document.
 */
function focusKnowledgeDocumentContext(
  db: Db,
  context: ReturnType<typeof buildKnowledgeDocumentContext>,
  focus: NonNullable<ToolContext["knowledgeFocus"]>,
  allowVerifiedAnswers: boolean,
  inputs?: ContextInputs,
) {
  if (context.kind !== "wiki" && context.kind !== "root")
    return focus.claimId === undefined ? { context, authorities: undefined } : undefined;
  const at = focus.asOf ?? systemClock();
  const link =
    focus.claimId === undefined ? undefined : linkedClaimGroup(db, context.nodeId, focus.claimId);
  if (focus.claimId !== undefined && !link) return;
  const dateOnly = !link && focus.asOf !== undefined && !focus.question;
  // Retain the original timeline and item indices when everything fits. A
  // shortened per-claim preview alone does not justify dropping other dates.
  const keepOrder =
    dateOnly &&
    !context.provenance.truncated &&
    !context.provenance.claims.some((c) => c.truncated && c.excerpt.length < CLAIM_EXCERPT_CHARS);
  const selected =
    link ??
    (keepOrder
      ? undefined
      : focusClaimGroups(
          db,
          context.nodeId,
          dateOnly ? undefined : focus.question,
          at,
          PROVENANCE_LIMIT,
          focus.asOf !== undefined,
        ));
  const provenance = selected
    ? readProvenance(
        db,
        { id: context.nodeId, validity: context.validity },
        PROVENANCE_CHARS,
        inputs,
        selected,
      )
    : context.provenance;
  if (
    link &&
    (provenance.claims.length !== link.ids.length || provenance.claims.some((c) => c.incomplete))
  )
    return;
  const checks = new ProofRechecks();
  const qualified =
    allowVerifiedAnswers &&
    focus.asOf === undefined &&
    selected?.ids.length &&
    !selected.missingReference &&
    !selected.omittedMatch &&
    provenance.claims.length === selected.ids.length &&
    !provenance.claims.some((claim) => claim.incomplete || claim.epistemicStatus === "disputed") &&
    !provenance.items.some((item) => item.relation === "contradicts")
      ? readFocusedKnowledgeSupport(
          db,
          context.nodeId,
          selected.ids.map((id) => `wiki:${context.nodeId}#claim:${id}`),
          at,
          checks,
          inputs?.proofs,
        )
      : undefined;
  const { rows, reasons } = checks.present(db, context.nodeId, (id) =>
    resolveKnowledgeDocumentAlias(db, "wiki:" + id),
  );
  const checkedSupport =
    qualified?.verifiedSupport ??
    (!link && focus.asOf === undefined
      ? context.verifiedSupport.filter((view) =>
          provenance.claims.some(
            (claim) => !claim.incomplete && view.ref === `wiki:${context.nodeId}#claim:${claim.id}`,
          ),
        )
      : []);
  for (const claim of provenance.claims) {
    if (checkedSupport.some((view) => view.ref === `wiki:${context.nodeId}#claim:${claim.id}`))
      claim.verification = "verified";
    // On a complete current selection the stored verdict may predate a
    // challenge, or a bounded proof may have failed without a known cause.
    else if (
      (link || (qualified && claim.verificationScope === "page_context")) &&
      claim.verification === "verified"
    )
      claim.verification = "unverified";
  }
  // Exact links share the same premise checks. They are navigation
  // only, including when every premise still verifies.
  const verifiedSupport = link ? [] : checkedSupport;
  const authorities = link ? undefined : qualified?.authorities;
  const ranked =
    inputs?.cues && selected && selected.ids.length === provenance.claims.length && !rows.length
      ? inputs.cues.order(context.provenance, provenance, (id) =>
          context.verifiedSupport.some((view) => view.ref === `wiki:${context.nodeId}#claim:${id}`),
        )
      : undefined;
  function buildView(provenance: KnowledgeProvenance, mode: "full" | "undated" | "leads") {
    const support = mode === "leads" ? [] : verifiedSupport;
    const policy = {
      asOf: focus.asOf,
      allowVerifiedAnswers: authorities !== undefined && mode !== "leads",
    };
    return {
      ...context,
      answerPolicy: knowledgeAnswerPolicy(support, policy),
      verifiedSupport: support,
      supportCoverage: {
        ...context.supportCoverage,
        truncated:
          mode === "leads" ||
          context.supportCoverage.truncated ||
          provenance.truncated ||
          qualified?.truncated === true,
      },
      provenance,
      ...(link ? { linkedClaim: link.linkedClaim } : {}),
      ...(rows.length ? { rechecks: rows } : {}),
      chronology:
        mode === "full"
          ? selectKnowledgeChronology(provenance, at, focus.asOf !== undefined, reasons)
          : undefined,
      guidance:
        (link
          ? "Follow this claim and its enclosing conditions. Compare linkedClaim.currentVersion with observedVersion. "
          : dateOnly
            ? "This is the current summary viewed at the requested event time. "
            : "This summary prioritizes question matches. ") +
        "Other claims or oversized groups may be omitted. Absence cannot establish a negative. " +
        (rows.length
          ? "Rechecks rank premises by affected claims. Batch their documentIds in fetch_many (omitted means here). Check originals for later updates or applicable dates. These leads can be incomplete. "
          : "Use fetch_many on the relevant provenance.items documents for source checks. ") +
        (selected?.missingReference
          ? "At least one requested identifier lacks a matching group here. Check the exact identifiers in original documents. "
          : "") +
        (link
          ? "Reopen originals and check later evidence."
          : knowledgeAnswerGuidance(support, policy)) +
        " " +
        (mode === "full"
          ? chronologyGuidance
          : "These observations have no event bounds. Source dates do not establish event dates."),
    };
  }
  // Try the ordinary read first if an optional pointer caused a cut.
  // For independent undated claims the timeline only repeats the
  // claim-to-document mapping. Drop that duplication before giving up
  // any qualified support. Never keep a partial set of focused proofs.
  // All inputs are materialized before the read transaction ends.
  function* shorter() {
    if (ranked?.ordinary)
      yield { context: buildView(ranked.ordinary, "full"), keepFocusedProof: true };
    yield { context: buildView(provenance, "undated"), keepFocusedProof: true };
    if (ranked?.ordinary)
      yield { context: buildView(ranked.ordinary, "undated"), keepFocusedProof: true };
    const choices = ranked?.ordinary ? [provenance, ranked.ordinary] : [provenance];
    if (authorities)
      for (const pointers of choices) {
        const excerpts = new Map(
          pointers.claims.map((claim) => [
            `wiki:${context.nodeId}#claim:${claim.id}`,
            claim.excerpt,
          ]),
        );
        const shared = shareSupportScope(verifiedSupport, excerpts);
        // Only share identical fields. Keep the verification verdict,
        // logic, source timestamps and both revisions beside each item.
        const groups = pointers.claims.map(
          ({ id, excerpt, verification, supportLogic, ...common }) => ({
            claim: { id, excerpt, verification, supportLogic },
            common,
          }),
        );
        const constraints = groups[0]?.common;
        if (
          shared &&
          constraints &&
          groups.every((row) => JSON.stringify(row.common) === JSON.stringify(constraints))
        ) {
          // Keep each verified statement intact. Its copy in provenance
          // can be recovered by exact claim ID, regardless of order.
          const text = new Map(shared.verifiedSupport.map((s) => [s.ref, s.text]));
          const claims = groups.map(({ claim: { excerpt, ...claim } }) =>
            claim.verification === "verified" &&
            text.get("wiki:" + context.nodeId + "#claim:" + claim.id) === excerpt
              ? claim
              : { ...claim, excerpt },
          );
          yield {
            context: {
              ...buildView(pointers, "undated"),
              ...shared,
              provenance: { ...pointers, sharedClaimFields: constraints, claims },
              guidance:
                "Apply sharedClaimFields per claim and verifiedSupportScope per statement. " +
                "Missing excerpts match verifiedSupport by #claim:id. Omission cannot establish absence. " +
                "Check leads via fetch_many. No event bounds. Source dates do not establish event dates. " +
                knowledgeAnswerGuidance(verifiedSupport),
            },
            keepFocusedProof: true,
          };
        }
      }
    // A long optional lead can make even one complete group too
    // large. Give the original order the same chance at each size.
    for (let count = provenance.claims.length; count > 0; count--) {
      for (const pointers of choices) {
        if (pointers.claims.length < count) continue;
        const prefix = {
          ...pointers,
          claims: pointers.claims.slice(0, count),
          items: pointers.items.slice(0, count),
          truncated: pointers.truncated || count < pointers.claims.length,
        };
        yield { context: buildView(prefix, "leads"), keepFocusedProof: false };
      }
    }
  }
  return {
    authorities,
    context: buildView(provenance, "full"),
    smaller: ranked ? shorter : undefined,
  };
}
