// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { labFeatureEnabled } from "../../lab/store.js";
import { answerRouteGuard, type AnswerChallenge } from "./answer-routes.js";
import { claimWindow } from "./evidence-chronology.js";
import {
  placementOnlyClaims,
  requiresContextualProof,
  contextualKnowledgeClaim,
  knowledgeClaimContexts,
  knowledgeVerificationContext,
  selectedClaimSemantics,
  type KnowledgeClaimContext,
} from "./claim-context.js";
import { proofPending, proofPolicyCurrent } from "./proof-policy.js";
import { readKnowledgeSourceEvidence, type KnowledgeSourceMetadata } from "./source-evidence.js";
import {
  parseClaimReference,
  unavailableKnowledgeReference,
  type ClaimReference,
} from "./references.js";
import {
  getKnowledgeNodeContent,
  getKnowledgeDependencies,
  getKnowledgeEvidence,
  resolveKnowledgeReference,
} from "./storage.js";
import { knowledgeNodeFences } from "./storage-fence.js";
import { readStoredKnowledgeClaims } from "./storage-read.js";
import { knowledgeHash } from "./storage-validation.js";
import {
  KnowledgeStorageError,
  type KnowledgeClaim,
  type KnowledgeDependency,
  type KnowledgeNode,
  type KnowledgeRelation,
  type KnowledgeRevision,
} from "./types.js";
import type { ProofRechecks, RecheckAction } from "./proof-rechecks.js";
import type Database from "better-sqlite3";

export interface KnowledgeReferenceView {
  ref: string;
  revision: KnowledgeRevision;
  /** Source body identity for registering quotes; distinct from dependency revision. */
  contentHash?: string;
  sourceMetadata?: KnowledgeSourceMetadata;
  text: string;
  /** Interpretation constraints only, never additional factual evidence. */
  interpretationContext?: KnowledgeClaimContext;
  /** Applies to this exact claim, including when its wording omits its scope. */
  selectedSemantics?: ReturnType<typeof selectedClaimSemantics>;
  stale: boolean;
  /** A generated statement cannot become primary evidence just by being cited. */
  verified: boolean;
  /** Authenticated speech only; raw readable body is not world-fact authority. */
  authorityScope?: "attributed_utterances";
}

/** Host-only proof identity; symbol keys never enter tool or verifier JSON. */
export const selectedReferenceAuthority = Symbol("selected reference authority");

/** Exclusive validity of the shortest-lived premise, used only to
 * withdraw otherwise unchanged prompts when the clock crosses it. */
export const proofDeadline = Symbol("proof deadline");

export interface VerificationReferenceView extends KnowledgeReferenceView {
  readonly [selectedReferenceAuthority]?: string;
  readonly [proofDeadline]?: number;
  verifierEvidence?: string;
  /** Host-only cue for a background save, never included on tool reads. */
  awaitingProof?: true;
}

type SelectedClaim = { targetId: string; revision: number; stale: boolean };

/** One node as every reference into it reads it, within one evaluation. */
interface ReferencedNode {
  node: Omit<KnowledgeNode, "validity">;
  hiddenFromVerifier: boolean;
  /** Each claim as last recorded; the reference's own fence says whether it still holds. */
  claims: KnowledgeClaim[];
  dependencies: KnowledgeDependency[];
  contexts?: Map<string, KnowledgeClaimContext>;
  enclosesQualification?: Set<string>;
  fences?: Map<string, { hidden: boolean; stale: boolean }>;
}

/** Static inputs for one authorized document fetch or orientation snapshot.
 * Keep the walks' budgets, clocks, route checks, rechecks and
 * authority-bearing results independent, even when the selectors overlap. */
export class KnowledgeProofInputs {
  readonly nodes = new Map<string, ReferencedNode>();
  private readonly targets = new Map<string, ReturnType<typeof resolveKnowledgeReference>>();
  private readonly contents = new Map<string, Omit<KnowledgeNode, "validity">>();

  constructor(
    private readonly db: Database.Database,
    readonly observeOriginal?: (id: string, body: string) => void,
  ) {}

  content(id: string) {
    const prior = this.contents.get(id);
    if (prior) return prior;
    const node = getKnowledgeNodeContent(this.db, id);
    if (node) this.contents.set(id, node);
    return node;
  }

  resolve(ref: ClaimReference): ReturnType<typeof resolveKnowledgeReference> {
    const prior = this.targets.get(ref.raw);
    if (prior) return prior;
    const resolved = resolveKnowledgeReference(this.db, ref);
    this.targets.set(ref.raw, resolved);
    return resolved;
  }
}

/** What one read shares: its traversal budget and everything it has read, in one snapshot. */
interface Evaluation {
  remaining: number;
  /** A background verifier must also honor exclusions inside derived evidence. */
  mayVerify?: (
    kind: KnowledgeNode["kind"],
    dependencies: readonly KnowledgeDependency[],
  ) => boolean;
  allowsAnswer?: ReturnType<typeof answerRouteGuard>;
  /** A proposal or report remains usable on its own terms. Its
   * qualification does not become an observation in a later summary. */
  qualified?: WeakSet<VerificationReferenceView>;
  memo: Map<string, VerificationReferenceView>;
  nodes: Map<string, ReferencedNode>;
  inputs?: KnowledgeProofInputs;
}
const newEvaluation = (
  mayVerify?: Evaluation["mayVerify"],
  inputs?: KnowledgeProofInputs,
): Evaluation => ({
  remaining: 8192,
  memo: new Map(),
  nodes: inputs?.nodes ?? new Map(),
  inputs,
  mayVerify,
});

function needsQualification(state: {
  modality?: KnowledgeClaim["modality"];
  attribution?: string | null;
}) {
  return (state.modality ?? "observation") !== "observation" || state.attribution != null;
}

/** Shared read-only support evaluation; all callers retain the same proof/privacy rules. */
export class KnowledgeReferenceReader {
  constructor(
    private readonly db: Database.Database,
    private readonly captureAuthority = false,
    /** Answer reads enforce event validity down the entire proof chain.
     * Maintenance can still verify a historical statement on its own terms. */
    private readonly at?: number,
    private readonly allowSourceRead?: (id: string) => boolean,
    private readonly rechecks?: ProofRechecks,
    /** Owner diagnostics can withhold an explanation for a lead outside
     * their scope. A withheld explanation never restores authority. */
    private readonly inspection?: {
      leadScope: (sourceId: string) => true | "unknown";
      describeChallenge: (
        claim: Pick<KnowledgeClaim, "id" | "nodeId">,
        reason: AnswerChallenge,
        sourceId: string,
      ) => boolean;
    },
  ) {}
  reference(value: string, mayVerify?: Evaluation["mayVerify"]): VerificationReferenceView {
    return this.db.transaction(() =>
      this.readReference(value, new Set(), 0, newEvaluation(mayVerify)),
    )();
  }
  /** The qualified reader selects siblings by the canonical node ID, never
   * an owner alias. Walk their ancestors together but apply each verdict
   * only to that exact selector. Nested reads still resolve independently. */
  claimReferences(
    nodeId: string,
    ids: readonly string[],
    inputs?: KnowledgeProofInputs,
  ): VerificationReferenceView[] {
    if (ids.length > 16)
      throw new KnowledgeStorageError("reference_invalid", "Too many support references");
    if (!ids.length) return [];
    return this.db.transaction(() => {
      const evaluation = newEvaluation(undefined, inputs);
      const page = this.referencedNode(nodeId, evaluation);
      const { node, claims } = page;
      if (
        !node ||
        node.canonicalFields.withdrawn === true ||
        !["wiki", "root", "loop"].includes(node.kind)
      )
        return [];
      const prefix = node.kind === "loop" ? "loop" : "wiki";
      const fences = (page.fences ??= new Map());
      const missing = ids.filter((id) => !fences.has(id));
      const checked = knowledgeNodeFences(
        this.db,
        missing.map((id) => ({ id: nodeId, selector: { kind: "claim", id } })),
      );
      missing.forEach((id, i) => fences.set(id, checked[i]!));
      return ids.flatMap((id) => {
        const claim = claims.find((c) => c.id === id);
        const fence = fences.get(id);
        if (!claim || !fence || fence.hidden) return [];
        const value = `${prefix}:${nodeId}#claim:${id}`;
        try {
          const ref = parseClaimReference(value);
          if (
            ref.kind !== prefix ||
            ref.id !== nodeId ||
            ref.selector?.kind !== "claim" ||
            ref.selector.id !== id
          )
            return [];
          return [
            this.readReference(value, new Set(), 0, evaluation, {
              targetId: nodeId,
              revision: claim.meaningRevision,
              stale: fence.stale,
            }),
          ];
        } catch {
          return [];
        }
      });
    })();
  }

  private readReference(
    value: string,
    seen: Set<string>,
    depth: number,
    evaluation: Evaluation,
    selected?: SelectedClaim,
    purpose: "witness" | "placement" = "witness",
  ): VerificationReferenceView {
    if (depth > 32 || seen.has(value))
      throw new KnowledgeStorageError(
        "reference_invalid",
        "Cyclic or excessively deep claim support",
      );
    // Depth participates in the key: reuse must never bypass the path depth limit.
    const key = `${purpose}:${depth}:${value}`;
    const cached = evaluation.memo.get(key);
    if (cached) return cached;
    if (--evaluation.remaining < 0)
      throw new KnowledgeStorageError(
        "reference_invalid",
        "Claim support exceeds the bounded read budget",
      );
    const result = this.evaluateReference(value, seen, depth, evaluation, selected, purpose);
    evaluation.memo.set(key, result);
    return result;
  }

  private referencedNode(id: string, evaluation: Evaluation): ReferencedNode {
    let read = evaluation.nodes.get(id);
    if (!read) {
      const dependencies = getKnowledgeDependencies(this.db, id);
      const node = (
        evaluation.inputs ? evaluation.inputs.content(id) : getKnowledgeNodeContent(this.db, id)
      )!;
      const hiddenFromVerifier = evaluation.mayVerify?.(node.kind, dependencies) === false;
      read = {
        node,
        hiddenFromVerifier,
        claims: hiddenFromVerifier ? [] : readStoredKnowledgeClaims(this.db, id, dependencies),
        dependencies,
      };
      evaluation.nodes.set(id, read);
    }
    return read;
  }

  private claimContexts(read: ReferencedNode): Map<string, KnowledgeClaimContext> {
    if (read.contexts) return read.contexts;
    const relations = new Map<string, Record<string, KnowledgeRelation>>();
    for (const dependency of read.dependencies) {
      const known = relations.get(dependency.claimId) ?? {};
      known[dependency.ref] = dependency.relation;
      relations.set(dependency.claimId, known);
    }
    const states = read.claims.map((claim) => ({
      id: claim.id,
      supportLogic: claim.supportLogic,
      validFrom: claim.validFrom,
      validUntil: claim.validUntil,
      attribution: claim.attribution,
      modality: claim.modality,
      epistemicStatus: claim.epistemicStatus,
      relations: relations.get(claim.id) ?? {},
    }));
    read.contexts = knowledgeClaimContexts({ ...read.node, claims: states });
    read.enclosesQualification = placementOnlyClaims(read.contexts, states);
    return read.contexts;
  }

  private evaluateReference(
    value: string,
    seen: Set<string>,
    depth: number,
    evaluation: Evaluation,
    selected?: SelectedClaim,
    purpose: "witness" | "placement" = "witness",
  ): VerificationReferenceView {
    const path = new Set(seen);
    path.add(value);
    const ref = parseClaimReference(value);
    // Apply to every uncached source, including selected quotes and nested
    // proof paths. Resolution itself may read metadata for permission checks.
    if (ref.kind === "source" && this.allowSourceRead?.(ref.id) === false)
      throw unavailableKnowledgeReference(ref);
    const target =
      selected ??
      (evaluation.inputs
        ? evaluation.inputs.resolve(ref)
        : resolveKnowledgeReference(this.db, ref));
    if (ref.kind === "source") {
      const evidence = ref.selector ? getKnowledgeEvidence(this.db, ref.selector.id) : null;
      const doc = readKnowledgeSourceEvidence(this.db, ref.id, evidence ?? undefined);
      if (!doc || (ref.selector && !evidence)) throw unavailableKnowledgeReference(ref);
      // Only the ordinary page walk can lend a whole, direct source to
      // navigation. Keep the focused proof walk completely independent.
      if (
        depth === 1 &&
        !this.captureAuthority &&
        !ref.selector &&
        doc.authorityAvailable &&
        !doc.authorityScope
      )
        evaluation.inputs?.observeOriginal?.(ref.id, doc.content);
      return {
        ...(this.captureAuthority
          ? {
              [selectedReferenceAuthority]: knowledgeHash([
                value,
                target.revision,
                doc.contentHash,
                doc.sourceMetadata,
                doc.authorityAvailable,
                doc.authorityScope,
                doc.verifierEvidence,
              ]),
            }
          : {}),
        ref: value,
        revision: target.revision,
        contentHash: doc.contentHash,
        sourceMetadata: doc.sourceMetadata,
        text: evidence?.quote ?? doc.content,
        verifierEvidence: doc.verifierEvidence,
        stale: false,
        verified: doc.authorityAvailable,
        ...(doc.authorityScope ? { authorityScope: doc.authorityScope } : {}),
      };
    }
    const read = this.referencedNode(target.targetId, evaluation);
    const { node, claims } = read;
    if (read.hiddenFromVerifier)
      return {
        ref: value,
        revision: target.revision,
        text: "",
        stale: target.stale,
        verified: false,
      };
    if (ref.selector?.kind === "field") {
      return {
        ...(this.captureAuthority
          ? {
              [selectedReferenceAuthority]: knowledgeHash([
                value,
                target.revision,
                node.id,
                node.kind,
                node.ownerId,
                node.createdAt,
                node.canonicalFields[ref.selector.id],
              ]),
            }
          : {}),
        ref: value,
        revision: target.revision,
        text: JSON.stringify(node.canonicalFields[ref.selector.id]),
        stale: target.stale,
        verified: !target.stale,
      };
    }
    const claim = ref.selector ? claims.find((entry) => entry.id === ref.selector!.id) : undefined;
    if (ref.selector && !claim) throw unavailableKnowledgeReference(ref);
    const context = claim && this.claimContexts(read).get(claim.id);
    const currentPolicy = (candidate: KnowledgeClaim) =>
      proofPolicyCurrent(node.kind, candidate, (witness) =>
        read.dependencies.some(
          (dep) =>
            dep.claimId === candidate.id && dep.ref === witness && dep.relation === "supports",
        ),
      );
    const currentProof = claim && currentPolicy(claim);
    const timeline = this.at !== undefined && claim ? claimWindow(claim, this.at) : undefined;
    const checks =
      ref.kind === "wiki" && ref.selector?.kind === "claim" ? this.rechecks : undefined;
    let action: RecheckAction | undefined;
    let failed: KnowledgeReferenceView[] | undefined;
    let verified = false;
    let qualified = false;
    let deadline = claim?.validUntil ?? Infinity;
    const supportAuthorities: unknown[] = [];
    let completeAuthority = true;
    let parentAuthority: string | undefined;
    // A whole page may contain untagged assertions. Only exact verified spans
    // can support entailment; generated prose never becomes primary evidence.
    if (
      context &&
      !target.stale &&
      claim?.verification === "verified" &&
      (purpose === "placement" || !read.enclosesQualification?.has(claim.id)) &&
      claim?.epistemicStatus === "asserted" &&
      (this.at === undefined ||
        (claim.modality !== "question" &&
          (timeline === "active" || timeline === "undated") &&
          !read.dependencies.some(
            // A child's interpretation carries every enclosing claim's
            // relation map. Even a context-only task ID must stay hidden.
            (dep) =>
              dep.claimId === claim.id &&
              (dep.relation === "contradicts" ||
                (dep.ref.startsWith("loop:") && !labFeatureEnabled(this.db, "tasks"))),
          ))) &&
      currentProof
    ) {
      const supports = read.dependencies.filter(
        (dep) =>
          dep.claimId === claim.id &&
          dep.relation === "supports" &&
          (claim.supportLogic !== "any" || claim.witnessRefs.includes(dep.ref)),
      );
      const allowsAnswer =
        this.at === undefined ||
        (evaluation.allowsAnswer ??= answerRouteGuard(
          this.db,
          undefined,
          this.inspection?.leadScope,
        ))(
          claim,
          node.revision,
          supports,
          checks
            ? (reason, sourceId) => {
                if (this.inspection?.describeChallenge(claim, reason, sourceId) === false) return;
                action = "check_updates";
              }
            : undefined,
        );
      // Trace only the proof actually used. A source listed as context
      // or as an unused alternative cannot corroborate an outcome.
      let hasUnqualifiedSupport = false;
      const supported = (allowsAnswer ? supports : []).map((dep) => {
        try {
          const view = this.readReference(dep.ref, path, depth + 1, evaluation);
          deadline = Math.min(deadline, view[proofDeadline] ?? Infinity);
          if (!view.authorityScope && !evaluation.qualified?.has(view))
            hasUnqualifiedSupport = true;
          if (this.captureAuthority) {
            completeAuthority &&= view[selectedReferenceAuthority] !== undefined;
            supportAuthorities.push([
              dep.ref,
              dep.relation,
              dep.inputVersion,
              view[selectedReferenceAuthority],
            ]);
          }
          if (checks && !view.verified && !view.stale && view.revision === dep.inputVersion)
            (failed ??= []).push(view);
          return view.verified && !view.stale && view.revision === dep.inputVersion;
        } catch {
          return false;
        }
      });
      verified = supported.length > 0 && supported.every(Boolean);
      if (verified && this.at !== undefined) {
        qualified =
          needsQualification(claim) || context.enclosingSemantics.some(needsQualification);
        // Neither attributed utterances nor qualified statements alone
        // prove a bare observation, even after a positive verdict.
        if (!qualified && !hasUnqualifiedSupport) verified = false;
      }
      // Placement can include surrounding assertions. A child's proof must not
      // promote unverified enclosing prose into evidence for another synthesis.
      if (verified && claim.parentId && requiresContextualProof(node.kind)) {
        try {
          const parent = this.readReference(
            `${ref.kind}:${node.id}#claim:${claim.parentId}`,
            path,
            depth + 1,
            evaluation,
            undefined,
            "placement",
          );
          deadline = Math.min(deadline, parent[proofDeadline] ?? Infinity);
          verified = parent.verified && !parent.stale;
          if (checks && !parent.verified && !parent.stale) (failed ??= []).push(parent);
          if (this.captureAuthority) {
            parentAuthority = parent[selectedReferenceAuthority];
            completeAuthority &&= parentAuthority !== undefined;
          }
        } catch {
          verified = false;
        }
      }
    }
    const selectedScopedNote =
      claim &&
      (node.kind === "doc_annotation" || node.kind === "person_annotation" || node.kind === "loop");
    // Plain JSON would authorize every word of the title, siblings and
    // enclosing claims as witness text. Give handles only to the exact span.
    const scopedEvidence =
      depth === 0 && this.at === undefined && verified && claim && context
        ? JSON.stringify({
            sources: [
              {
                authority: "selected_quote",
                title: null,
                text: JSON.stringify(knowledgeVerificationContext(context, claim)),
                selectedQuotes: [claim.text],
              },
            ],
            verifiedReferences: [],
            limitation:
              "Only the selected verified assertions authorize witnesses. Enclosing prose constrains interpretation and does not establish additional facts.",
          })
        : undefined;
    const authority =
      this.captureAuthority && verified && completeAuthority && claim
        ? knowledgeHash({
            ref: value,
            revision: target.revision,
            node: [node.id, node.kind, node.ownerId, node.createdAt],
            claim: [
              claim.text,
              claim.parentId,
              claim.supportLogic,
              claim.fingerprint,
              claim.verifier,
              claim.witnessRefs,
              claim.validFrom,
              claim.validUntil,
              claim.attribution,
              claim.modality,
              claim.epistemicStatus,
            ],
            context,
            supports: supportAuthorities.sort((a, b) =>
              JSON.stringify(a).localeCompare(JSON.stringify(b)),
            ),
            parentAuthority,
          })
        : undefined;
    const pendingPolicy = (candidate: KnowledgeClaim) =>
      proofPending(candidate.verifier) ||
      (candidate.verification === "verified" && !currentPolicy(candidate));
    const awaitingProof =
      evaluation.mayVerify &&
      claim &&
      !verified &&
      (pendingPolicy(claim) ||
        (requiresContextualProof(node.kind) &&
          context?.enclosingSemantics.some((parent) =>
            claims.some((candidate) => candidate.id === parent.id && pendingPolicy(candidate)),
          )));
    const selectedSemantics =
      depth === 0 && this.at === undefined && claim && !evaluation.mayVerify
        ? selectedClaimSemantics(claim)
        : undefined;
    const view: VerificationReferenceView = {
      ...(selectedSemantics ? { selectedSemantics } : {}),
      ...(this.at !== undefined && verified && Number.isFinite(deadline)
        ? { [proofDeadline]: deadline }
        : {}),
      ...(awaitingProof ? { awaitingProof: true as const } : {}),
      ...(authority === undefined ? {} : { [selectedReferenceAuthority]: authority }),
      ref: value,
      revision: target.revision,
      ...(scopedEvidence === undefined ? {} : { verifierEvidence: scopedEvidence }),
      ...(selectedScopedNote ? { interpretationContext: context } : {}),
      text: claim
        ? selectedScopedNote
          ? claim.text
          : contextualKnowledgeClaim(claim.text, context)
        : node.plainText,
      stale: target.stale,
      verified,
    };
    if (verified && qualified) (evaluation.qualified ??= new WeakSet()).add(view);
    if (checks && claim && !verified && !target.stale) {
      if (
        (timeline === "expired" || timeline === "future") &&
        claim.verification === "verified" &&
        currentProof &&
        claim.epistemicStatus === "asserted" &&
        claim.modality !== "question"
      )
        action = "check_dates";
      if (action || failed) checks.record(view, depth, claim, action, failed ?? []);
    }
    return view;
  }
}
