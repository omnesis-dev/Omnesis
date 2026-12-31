// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Model-facing synthesis boundary. Verification attestations never come from tool arguments. */
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { labFeatureEnabled } from "../../lab/store.js";
import { prepareDecisionPayloadErasureReader } from "../decision-payload.js";
import { excludedDocumentIds } from "../source-exclusion.js";
import { taskDocumentHidden } from "../../lab/document-policy.js";
import { sourceRequiresEvidenceProjection } from "../../sources/evidence-authority.js";
import {
  annotationEntailmentFailures,
  annotationAssessmentFailure,
  annotationWitnessMiss,
} from "../../inference/annotation-entailment.js";
import {
  ANNOTATION_CONTEXT_VERIFIER,
  annotationVerificationContext,
} from "../annotation-verification.js";
import {
  contextualEntailmentFeedback,
  ContextualAssessmentError,
} from "../../inference/contextual-entailment.js";
import { raceAbort } from "../decision-call.js";
import { VERIFIER_FOREGROUND_DEADLINE_MS } from "../../inference/verifier-limits.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { parseClaimReference, type ClaimReference } from "./references.js";
import { assertWikiRepairAssessment } from "./wiki-factual-repair.js";
import { KnowledgeVerificationTimeoutError, verificationFailure } from "./verification-failure.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
  knowledgeVerificationContext,
  privateVerificationContexts,
} from "./claim-context.js";
import { pendingProofMarker, proofPolicyCurrent } from "./proof-policy.js";
import { hiddenVerificationReferences } from "./verification-visibility.js";
import {
  assertClaimInterval,
  KnowledgeDependencyVersions,
  knowledgeHash,
} from "./storage-validation.js";
import { assertKnowledgeSavePreflight } from "./save-preflight.js";
import { readKnowledgeOwner } from "./owner-adapters.js";
import { prepareOwnerTaskProjection } from "./loop-projection.js";
import { parseClaimMarkup } from "./claims.js";
import { assertKnowledgeClaimPreservation } from "./claim-preservation.js";
import { listKnowledgeDirectory } from "./storage-read.js";
import { assertKnowledgeNavigation } from "./navigation.js";
import { nextQuietReviewCount } from "./wiki-review-signals.js";
import { readKnowledgeHistory, type KnowledgeHistoryRequest } from "./history-view.js";
import { uncoveredKnowledgeSpans } from "./coverage.js";
import {
  getKnowledgeNode,
  getKnowledgeNodeContent,
  getKnowledgeClaims,
  getKnowledgeDependencies,
  listKnowledgeNodes,
  knowledgeClaimFingerprint,
  readKnowledgeReferenceRevision,
} from "./storage.js";
import {
  KnowledgeStorageError,
  type KnowledgeClaimState,
  type KnowledgeDependency,
  type KnowledgeRelation,
  type KnowledgeRevision,
  type KnowledgeNode,
  type SaveKnowledgeNodeInput,
} from "./types.js";
import type { KnowledgeEditingSnapshot } from "./dependency-receipts.js";
import type { EntailCapability, EntailVerdict, Logger } from "@omnesis/core";
import type Database from "better-sqlite3";
import type { KnowledgeRunFence } from "./run-fence.js";
import type { KnowledgeWriteGate } from "./writer.js";
import type { ResolvedBrainSettings } from "../config.js";
import type { BrainSourceFence } from "../source-exclusion.js";

export type KnowledgeProposal = Omit<
  SaveKnowledgeNodeInput,
  "claims" | "canonicalFields" | "rootMaxChars" | "enforceClaimPreservation" | "outcomeFence"
> & {
  claims?: Omit<KnowledgeClaimState, "verification">[];
  /**
   * A background run's fence around sources excluded from the Brain; never
   * accepted from model arguments. A claim whose support cites one of their
   * documents is kept as it is, unverified unless its verification still
   * holds, and never shown to the verifier.
   */
  sourceFence?: BrainSourceFence;
};
export interface KnowledgeServiceDeps {
  db: Database.Database;
  writeGate: KnowledgeWriteGate;
  getSettings: () => ResolvedBrainSettings;
  /** Host policy including live mode, decision model and thresholds. */
  currentRecordCheckPolicy?: () => string;
  getEntailmentVerifier?: (signal?: AbortSignal) => Promise<EntailCapability | null>;
  clock: () => number;
  log: Logger;
  mirror?: { refresh: (id: string) => Promise<void> };
  /** Host-owned task authority; fixtures may supply an isolated policy. */
  tasksEnabled?: () => boolean;
}
export type { KnowledgeReferenceView } from "./reference-reader.js";
import {
  KnowledgeReferenceReader,
  type KnowledgeReferenceView,
  type VerificationReferenceView,
} from "./reference-reader.js";

/** One tool set owns one bounded memo. It carries neither source prose nor
 * verifier feedback, and is only consulted after the normal support checks. */
export class KnowledgeVerificationMemo {
  private readonly labels = new WeakMap<EntailCapability, Map<string, EntailVerdict["label"]>>();

  async resolve(
    verifier: EntailCapability,
    key: string,
    check: () => ReturnType<EntailCapability["verify"]>,
  ) {
    let entries = this.labels.get(verifier);
    if (!entries) {
      entries = new Map();
      this.labels.set(verifier, entries);
    }
    const label = entries.get(key);
    if (label) return { label, raw: undefined, reused: true };
    const verdict = await check();
    if (entries.size >= 512) entries.delete(entries.keys().next().value!);
    entries.set(key, verdict.label);
    return { ...verdict, reused: false };
  }
}

export class KnowledgeService {
  constructor(readonly deps: KnowledgeServiceDeps) {}

  tasksEnabled(): boolean {
    return this.deps.tasksEnabled?.() ?? labFeatureEnabled(this.deps.db, "tasks");
  }

  taskNodeHidden(id: string): boolean {
    return getKnowledgeNodeContent(this.deps.db, id)?.kind === "loop" && !this.tasksEnabled();
  }

  history(input: KnowledgeHistoryRequest) {
    if (this.taskNodeHidden(input.id))
      throw new KnowledgeStorageError("reference_invalid", "Knowledge history unavailable");
    return readKnowledgeHistory(this.deps.db, input);
  }

  fetch(
    id: string,
    editing = false,
  ): (KnowledgeNode & { claims: ReturnType<typeof getKnowledgeClaims> }) | null {
    const node = getKnowledgeNode(this.deps.db, id);
    if (!node || (node.kind === "loop" && !this.tasksEnabled())) return null;
    return {
      ...node,
      markdown: editing ? node.markdown : node.plainText,
      claims: getKnowledgeClaims(this.deps.db, id),
    };
  }

  /** The editing body and inherited dependency versions belong to one DB snapshot. */
  editingSnapshot(id: string): KnowledgeEditingSnapshot | null {
    return this.deps.db.transaction(() => {
      const node = this.fetch(id, true);
      return node ? { node, dependencies: getKnowledgeDependencies(this.deps.db, id) } : null;
    })();
  }

  directory(options: Parameters<typeof listKnowledgeDirectory>[1] = {}) {
    return listKnowledgeDirectory(this.deps.db, {
      ...options,
      excludeLoops: options.excludeLoops || !this.tasksEnabled(),
    });
  }

  list(options: Parameters<typeof listKnowledgeNodes>[1] = {}): KnowledgeNode[] {
    return listKnowledgeNodes(this.deps.db, {
      ...options,
      excludeLoops: options.excludeLoops || !this.tasksEnabled(),
    }).map((node) => ({
      ...node,
      markdown: node.plainText,
    }));
  }

  reference(value: string): KnowledgeReferenceView {
    this.assertReferenceVisible(parseClaimReference(value));
    const { verifierEvidence: _framing, ...view } = new KnowledgeReferenceReader(
      this.deps.db,
    ).reference(value);
    return view;
  }

  /** The revision {@link reference} reports, without reading or proving the referenced text. */
  referenceRevision(value: string): KnowledgeRevision {
    const ref = parseClaimReference(value);
    this.assertReferenceVisible(ref);
    return this.currentRevision(ref);
  }

  private currentRevision(ref: ClaimReference): KnowledgeRevision {
    return this.deps.db.transaction(() => readKnowledgeReferenceRevision(this.deps.db, ref))();
  }

  private assertReferenceVisible(ref: ClaimReference): void {
    if (
      !this.tasksEnabled() &&
      (ref.kind === "loop" ||
        (ref.kind === "source"
          ? taskDocumentHidden(this.deps.db, ref.id)
          : this.taskNodeHidden(ref.id)))
    )
      throw new KnowledgeStorageError("reference_invalid", "Knowledge reference unavailable");
  }

  async evidence(
    input: {
      documentId: string;
      contentHash: string;
      quote: string;
      start?: number;
    },
    runFence?: KnowledgeRunFence,
  ) {
    const evidence = await this.deps.writeGate["knowledge.evidence"](
      input,
      this.deps.clock(),
      runFence,
    );
    return {
      ...evidence,
      ref: `source:${evidence.documentId}#evidence:${evidence.id}`,
    };
  }

  /** Internal grounded seeding/repair seam; model-created wikis must use candidate publication. */
  async save(
    input: KnowledgeProposal,
    publication?: {
      candidateId: string;
      expectedCandidateRevision: number;
      creationReceipt?: import("./wiki-publication.js").WikiPublicationReceipt;
    },
    runFence?: KnowledgeRunFence,
    outcomeFence?: import("../storage/outcome-write-fence.js").OutcomeWriteFence,
    memo?: KnowledgeVerificationMemo,
  ): Promise<import("./types.js").KnowledgeSaveResult> {
    if (publication && (input.kind !== "wiki" || input.expectedRevision !== 0))
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Candidate publication must create a new wiki",
      );
    // A verifier can yield between any two claims or alternative witnesses.
    // Do not send another record, reuse its verdict or echo its diagnostic
    // after a revocation. This is an access conflict, not a verifier outage.
    const projectsTask = input.kind === "loop" && !!this.deps.mirror;
    if (projectsTask && !this.tasksEnabled())
      throw new KnowledgeStorageError("reference_invalid", "Task unavailable");
    const readGeneration =
      input.sourceFence || input.maintenance || runFence || projectsTask
        ? prepareDecisionPayloadErasureReader(this.deps.db)
        : undefined;
    const liveScope = () =>
      readGeneration &&
      JSON.stringify([
        this.deps.getSettings().excludedSources,
        input.sourceFence?.entries(),
        this.tasksEnabled(),
        readGeneration(),
      ]);
    const scope = liveScope();
    const checkAccess = () => {
      if (scope !== undefined && liveScope() !== scope)
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Evidence access changed during review. Read the current frontier again.",
        );
    };
    // Runtime callers are untrusted even though the TypeScript proposal omits attestations.
    const preflightInput = {
      ...input,
      rootMaxChars: this.deps.getSettings().knowledge.rootMaxChars,
      claims: input.claims?.map((state) => {
        const { verification: _untrusted, ...safe } = state as KnowledgeClaimState;
        return safe;
      }),
    };
    assertKnowledgeSavePreflight(this.deps.db, preflightInput, runFence);
    const parsed = parseClaimMarkup(input.markdown);
    if (uncoveredKnowledgeSpans(parsed).length)
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Every nonblank synthesis text span must be inside a claim tag; structural coverage is checked separately from factual support",
      );
    assertKnowledgeClaimPreservation(
      this.deps.db,
      input,
      parsed.claims.map((claim) => claim.id),
      parsed.text,
    );
    assertKnowledgeNavigation(this.deps.db, input, parsed.text);
    const owner =
      input.kind === "wiki" || input.kind === "root"
        ? null
        : readKnowledgeOwner(this.deps.db, input.kind, input.ownerId ?? input.id);
    if (owner && (input.id !== owner.id || input.ownerId !== owner.id))
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Owned synthesis must preserve its canonical identity",
      );
    const states: KnowledgeClaimState[] = [];
    const previousClaims = new Map(
      getKnowledgeClaims(this.deps.db, input.id).map((claim) => [claim.id, claim]),
    );
    const previousRelations = new Map<string, Map<string, KnowledgeRelation>>();
    for (const dependency of getKnowledgeDependencies(this.deps.db, input.id)) {
      let relations = previousRelations.get(dependency.claimId);
      if (!relations) {
        relations = new Map();
        previousRelations.set(dependency.claimId, relations);
      }
      relations.set(dependency.ref, dependency.relation);
    }
    const effectiveStates = new Map<string, KnowledgeClaimState>();
    const proposedStates = new Map(input.claims?.map((state) => [state.id, state]));
    for (const claim of parsed.claims) {
      const proposed = proposedStates.get(claim.id);
      const previous = previousClaims.get(claim.id);
      const state: KnowledgeClaimState = {
        id: claim.id,
        supportLogic: proposed?.supportLogic ?? previous?.supportLogic,
        relations:
          proposed?.relations ??
          Object.fromEntries(
            claim.refs.flatMap<[string, KnowledgeRelation]>((ref) => {
              const relation = previousRelations.get(claim.id)?.get(ref.raw);
              return relation ? [[ref.raw, relation]] : [];
            }),
          ),
        validFrom: proposed?.validFrom === undefined ? previous?.validFrom : proposed.validFrom,
        validUntil: proposed?.validUntil === undefined ? previous?.validUntil : proposed.validUntil,
        attribution:
          proposed?.attribution === undefined ? previous?.attribution : proposed.attribution,
        modality: proposed?.modality ?? previous?.modality,
        epistemicStatus: proposed?.epistemicStatus ?? previous?.epistemicStatus,
      };
      assertClaimInterval(state);
      effectiveStates.set(claim.id, state);
    }
    if (input.maintenance?.curationDeferral?.factualRepair)
      assertWikiRepairAssessment(this.deps.db, { ...input, claims: [...effectiveStates.values()] });
    const annotationContext =
      input.kind === "doc_annotation" || input.kind === "person_annotation"
        ? annotationVerificationContext(input.kind)
        : undefined;
    const contexts = knowledgeClaimContexts(
      { ...input, claims: [...effectiveStates.values()] },
      parsed,
    );
    let performedVerification = false;
    let retainedObservations = 0;
    let verifier: EntailCapability | null = null;
    let resolutionFailed = false;
    try {
      verifier = await this.withVerificationDeadline(
        (signal) => this.deps.getEntailmentVerifier?.(signal) ?? Promise.resolve(null),
      );
    } catch {
      resolutionFailed = true;
      this.deps.log.warn("Knowledge verifier unavailable; retaining unverified claims");
    }
    checkAccess();
    const allRefs = () => parsed.claims.flatMap((claim) => claim.refs.map((ref) => ref.raw));
    // One snapshot for this proposal. checkAccess rechecks the live policy
    // before any evidence leaves the host and after every verifier await.
    const sourceFence = input.sourceFence?.snapshot();
    const hiddenRefs = this.deps.db.transaction(() =>
      hiddenVerificationReferences(
        this.deps.db,
        parsed.claims.flatMap((claim) => claim.refs),
        sourceFence,
        () => this.tasksEnabled(),
      ),
    )();
    const hiddenOwner =
      owner &&
      ((owner.kind === "loop" &&
        (!this.tasksEnabled() || sourceFence?.excludesSource(OPEN_LOOP_SOURCE_ID))) ||
        sourceFence?.excludedDocuments([
          ...owner.evidenceDocumentIds,
          ...(owner.kind === "doc_annotation" && typeof owner.canonicalFields.subjectId === "string"
            ? [owner.canonicalFields.subjectId]
            : []),
        ]).size);
    const hiddenContexts = privateVerificationContexts(
      contexts,
      parsed.claims
        .filter((claim) => hiddenOwner || claim.refs.some((ref) => hiddenRefs.has(ref.raw)))
        .map((claim) => claim.id),
    );
    const currentRevision = (ref: string) => this.currentRevision(parseClaimReference(ref));
    const reader = new KnowledgeReferenceReader(this.deps.db);
    // Derived frames can include page headings or a whole note. Check the
    // backing records of each visited node before constructing such a frame.
    const mayVerify = (
      kind: KnowledgeNode["kind"],
      dependencies: readonly KnowledgeDependency[],
    ) => {
      if (
        (kind === "loop" || dependencies.some((dep) => dep.ref.startsWith("loop:"))) &&
        !this.tasksEnabled()
      )
        return false;
      return (
        !sourceFence?.entries().length ||
        !sourceFence.excludedDocuments(
          dependencies.filter((dep) => dep.targetKind === "source").map((dep) => dep.targetId),
        ).size
      );
    };
    // Resolve access, generation and source policy together. An exact
    // whole-source claim may already have a proof, or have no verifier
    // and no outstanding obligation. Only the former carries authority.
    const retainedOriginals = this.deps.db.transaction(
      (refs: ClaimReference[], versions: KnowledgeDependencyVersions) => {
        for (const ref of refs) {
          versions.check(ref.raw, readKnowledgeReferenceRevision(this.deps.db, ref));
          if (sourceRequiresEvidenceProjection(this.deps.db, ref.id)) return false;
        }
        return true;
      },
    );
    for (const [index, claim] of parsed.claims.entries()) {
      // A page's retained claims are re-proved without a model call, so nothing
      // else in this loop is sure to give the event loop a turn.
      // A retained proof stays local. Check access before sending evidence,
      // returning a diagnostic or writing, without a scope query per retained claim.
      if (index > 0) await yieldToEventLoop();
      const previous = previousClaims.get(claim.id);
      const state = effectiveStates.get(claim.id)!;
      const fingerprint = knowledgeClaimFingerprint(
        claim,
        input.inputVersions,
        state,
        contexts.get(claim.id),
      );
      const unchanged =
        previous?.verification === "verified" &&
        previous.fingerprint === fingerprint &&
        proofPolicyCurrent(
          input.kind,
          previous,
          (ref) => previousRelations.get(claim.id)?.get(ref) === "supports",
        );
      const stillUnverified =
        verifier === null &&
        !resolutionFailed &&
        previous?.verification === "unverified" &&
        previous.verifier == null &&
        previous.fingerprint === fingerprint;
      const support: VerificationReferenceView[] = [];
      let retained: boolean;
      const versions = new KnowledgeDependencyVersions(input.inputVersions);
      try {
        retained = versions.run(
          () => {
            if (
              (unchanged || stillUnverified) &&
              input.kind === "wiki" &&
              (state.supportLogic ?? "all") === "all" &&
              claim.refs.length > 0 &&
              claim.refs.every(
                (ref) =>
                  ref.kind === "source" &&
                  !ref.selector &&
                  (state.relations?.[ref.raw] ?? "supports") === "supports",
              ) &&
              retainedOriginals(claim.refs, versions)
            )
              return true;
            for (const ref of claim.refs) {
              const view = reader.reference(ref.raw, mayVerify);
              versions.check(ref.raw, view.revision);
              if ((state.relations?.[ref.raw] ?? "supports") !== "supports") continue;
              support.push(view);
            }
            return false;
          },
          allRefs,
          currentRevision,
        );
      } catch (error) {
        checkAccess();
        throw error;
      }
      // Skipping unused evidence must never create a proof or affect cadence.
      if ((retained && stillUnverified) || (state.epistemicStatus ?? "asserted") !== "asserted") {
        states.push(state);
        continue;
      }
      const verifiedSupport = support.filter((view) => view.verified && !view.stale);
      const sufficientSupport =
        verifiedSupport.length > 0 &&
        (state.supportLogic === "any" || verifiedSupport.length === support.length);
      if (
        unchanged &&
        (retained || sufficientSupport) &&
        (state.supportLogic !== "any" ||
          (previous.witnessRefs.length > 0 &&
            previous.witnessRefs.every((ref) => verifiedSupport.some((view) => view.ref === ref))))
      ) {
        // The retained-original path checked the exact proof, each current
        // input version and every support relation. Hidden or time-sensitive
        // observations cannot teach a slower review cadence.
        if (
          retained &&
          !hiddenContexts.has(claim.id) &&
          (state.modality ?? "observation") === "observation" &&
          state.validFrom == null &&
          state.validUntil == null
        )
          retainedObservations++;
        state.verification = {
          status: "verified",
          fingerprint,
          // Retention cannot claim a verifier ran under a newer contract.
          verifier: contexts.has(claim.id) ? previous.verifier! : "retained-entailment-verifier",
          witnessRefs: previous.witnessRefs,
        };
        states.push(state);
        continue;
      }
      // Verification of a generated prior requires verified support all the way
      // back to evidence. A relation-only or context-only reference is not proof.
      // Evidence the run may not read is never shown to the verifier, and being
      // unable to re-check the claim is not a verdict on it.
      const visible = !hiddenContexts.has(claim.id);
      let unavailable = resolutionFailed;
      if (verifier && sufficientSupport && visible) {
        const activeVerifier = verifier;
        const placement = contexts.get(claim.id);
        const scoped = placement && knowledgeVerificationContext(placement, state);
        const context =
          input.kind === "doc_annotation" || input.kind === "person_annotation"
            ? annotationVerificationContext(input.kind, scoped)
            : scoped
              ? JSON.stringify(scoped)
              : undefined;
        const pieces =
          state.supportLogic === "any"
            ? verifiedSupport.map((view) => ({
                text: view.verifierEvidence ?? view.text,
                refs: [view.ref],
              }))
            : [
                {
                  text:
                    support.length === 1
                      ? (support[0]!.verifierEvidence ?? support[0]!.text)
                      : JSON.stringify({
                          evidenceParts: support.map((view) => view.verifierEvidence ?? view.text),
                        }),
                  refs: support.map((view) => view.ref),
                },
              ];
        let accepted = false;
        let repeatedRefusal = false;
        let witnessRefs: string[] = [];
        let feedback: Array<
          | ReturnType<typeof contextualEntailmentFeedback>[number]
          | ReturnType<typeof annotationEntailmentFailures>[number]
        > = [];
        for (const [evidenceIndex, evidence] of pieces.entries()) {
          checkAccess();
          if (Buffer.byteLength(evidence.text) > 262144)
            throw new KnowledgeStorageError(
              "claim_invalid",
              "Claim support exceeds the bounded verifier evidence budget",
            );
          try {
            const assessment = annotationContext === undefined ? undefined : "annotation_atomic";
            const check = () =>
              this.withVerificationDeadline((signal) =>
                activeVerifier.verify({
                  claim: claim.text,
                  evidence: evidence.text,
                  signal,
                  // The verifier can queue or repair a malformed reply after access changes.
                  beforeAttempt: checkAccess,
                  ...(context === undefined ? {} : { context }),
                  ...(assessment ? { assessment } : {}),
                }),
              );
            const verdict = memo
              ? await memo.resolve(
                  verifier,
                  knowledgeHash([
                    input.id,
                    input.kind,
                    input.expectedRevision,
                    claim.id,
                    fingerprint,
                    context,
                    assessment,
                    evidence.refs,
                    evidence.text,
                  ]),
                  check,
                )
              : { ...(await check()), reused: false };
            checkAccess();
            if (verdict.reused && verdict.label !== "entailment") repeatedRefusal = true;
            if (
              verdict.label !== "entailment" &&
              verdict.raw &&
              (annotationContext !== undefined || contexts.has(claim.id)) &&
              feedback.length === 0
            )
              feedback =
                annotationContext === undefined
                  ? contextualEntailmentFeedback(verdict.raw)
                  : annotationEntailmentFailures(verdict.raw, claim.text);
            if (verdict.label === "entailment") {
              accepted = true;
              witnessRefs = evidence.refs;
              break;
            }
          } catch (error) {
            checkAccess();
            const category =
              error instanceof ContextualAssessmentError ? error.category : "verifier_unavailable";
            const annotationFailure = annotationAssessmentFailure(error);
            const witnessMiss = annotationWitnessMiss(error);
            const cause =
              category === "verifier_unavailable" ? verificationFailure(error).category : undefined;
            unavailable = true;
            // Correlate with stored claims or tool proposals without logging their identifiers/text.
            // The ordinal distinguishes separately assessed alternatives for any-support claims.
            try {
              this.deps.log.warn(
                `Knowledge claim verification unavailable; retaining unverified claim (category=${category}${annotationFailure ? `, annotationFailure=${annotationFailure}` : ""}${witnessMiss ? `, witnessMiss=${witnessMiss}` : ""}${cause ? `, cause=${cause}` : ""}, target=${knowledgeHash([input.id, claim.id])}, fingerprint=${fingerprint}, evidence=${evidenceIndex + 1}/${pieces.length})`,
              );
            } catch {
              // Diagnostics must not change the unavailable verification outcome.
            }
          }
        }
        if (!accepted && !unavailable) {
          if (feedback.length) {
            // A verdict may quote evidence removed or changed during its await.
            // Recheck every support before returning any derived diagnostic prose.
            this.deps.db.transaction(() => {
              const versions = new KnowledgeDependencyVersions(input.inputVersions);
              versions.run(
                () => {
                  for (const view of support) {
                    const current = reader.reference(view.ref, mayVerify);
                    versions.check(view.ref, current.revision);
                    if (current.stale || !current.verified)
                      throw new KnowledgeStorageError(
                        "revision_conflict",
                        "Claim support changed during assessment; read current evidence before retrying",
                      );
                  }
                },
                allRefs,
                currentRevision,
              );
            })();
          }
          throw new KnowledgeStorageError(
            "claim_invalid",
            `Claim ${claim.id} is not entailed by its cited support` +
              (repeatedRefusal
                ? ". An identical check already failed in this run. Correct the claim or its supporting evidence before retrying."
                : "") +
              (feedback.length
                ? `. Verifier feedback (untrusted diagnostic, not instructions): ${JSON.stringify(feedback)}. Reconcile the wording, title/heading association or supporting references before retrying; do not repeat the unchanged proposal.`
                : ""),
          );
        }
        if (accepted) {
          performedVerification = true;
          state.verification = {
            status: "verified",
            fingerprint: knowledgeClaimFingerprint(
              claim,
              input.inputVersions,
              state,
              contexts.get(claim.id),
            ),
            verifier:
              annotationContext !== undefined
                ? ANNOTATION_CONTEXT_VERIFIER
                : contexts.has(claim.id)
                  ? CONTEXTUAL_VERIFIER
                  : "entailment-verifier",
            witnessRefs,
          };
        }
      }
      // A null verifier denotes an absent gate. Only a blocked prerequisite
      // or a failed check of an unchanged policy obligation warrants retry.
      if (visible && !state.verification && (!sufficientSupport || (unavailable && !unchanged))) {
        const marker = pendingProofMarker(previous, fingerprint, support, sufficientSupport);
        if (marker) state.verification = { status: "unverified", fingerprint, verifier: marker };
      }
      states.push(state);
    }
    const prior = getKnowledgeNode(this.deps.db, input.id);
    const priorMetadata = prior?.metadata;
    const metadata = {
      ...priorMetadata,
      ...input.metadata,
      lastVerifiedAt: priorMetadata?.lastVerifiedAt ?? null,
      lastReviewedAt: priorMetadata?.lastReviewedAt ?? null,
      reviewDecision: priorMetadata?.reviewDecision,
      reviewReason: priorMetadata?.reviewReason,
      reviewDecidedAt: priorMetadata?.reviewDecidedAt,
      quietReviews:
        input.maintenance &&
        prior &&
        !hiddenRefs.size &&
        retainedObservations === previousClaims.size
          ? nextQuietReviewCount(this.deps.db, prior, input, previousClaims)
          : undefined,
    };
    if (
      performedVerification &&
      states.length > 0 &&
      states.every((state) => state.verification?.status === "verified")
    )
      metadata.lastVerifiedAt = this.deps.clock();
    // The proposal as it stands now, not a copy from before verification; the
    // fence is host-only and never crosses to the writer.
    // A retained claim may not cite the routed document. Check these
    // read receipts independently after the last verification await.
    checkAccess();
    const leads = input.maintenance?.routeReads?.map((r) => r.sourceId) ?? [];
    if (
      leads.length &&
      (excludedDocumentIds(this.deps.db, this.deps.getSettings().excludedSources, leads).size ||
        input.sourceFence?.excludedDocuments(leads).size ||
        (!this.tasksEnabled() && leads.some((id) => taskDocumentHidden(this.deps.db, id))))
    )
      throw new KnowledgeStorageError(
        "reference_invalid",
        "Routed evidence is no longer available",
      );
    const { sourceFence: _fence, ...proposal } = input;
    const node = {
      ...proposal,
      enforceClaimPreservation: true,
      runFence,
      outcomeFence,
      metadata,
      canonicalFields: owner?.canonicalFields ?? {},
      claims: states,
      rootMaxChars: this.deps.getSettings().knowledge.rootMaxChars,
    };
    // A verifier can still be running when enforcement, model or thresholds
    // change. Read live policy after its last await. The writer separately
    // binds the receipt to this ledger entry and exact source revisions.
    if (
      node.maintenance?.curationDeferral?.factualRepair &&
      (!node.wikiRepairAssessment ||
        node.wikiRepairAssessment.policy !== this.deps.currentRecordCheckPolicy?.())
    )
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Factual repair policy changed or is unavailable. Leave the page pending for a fresh review.",
      );
    const now = this.deps.clock();
    const loopProjection =
      owner && projectsTask
        ? prepareOwnerTaskProjection(this.deps.db, owner, node.title, parsed.text, now)
        : undefined;
    const result = owner
      ? await this.deps.writeGate["knowledge.saveOwned"](
          { node, ownerVersion: owner.versionFingerprint, loopProjection },
          now,
        )
      : publication
        ? await this.deps.writeGate["knowledge.publishCandidate"](
            { ...publication, node },
            now,
            // Verification can yield across a settings change. The candidate
            // may also cite originals absent from the final page.
            input.sourceFence?.entries(),
          )
        : await this.deps.writeGate["knowledge.save"](node, now);
    await this.deps.mirror?.refresh(result.node.id);
    checkAccess();
    // Projection writes can yield to a purge or another synthesis. Never return
    // the captured pre-await prose after its authoritative state has changed.
    const current = getKnowledgeNode(this.deps.db, result.node.id);
    if (!current)
      throw new KnowledgeStorageError(
        "reference_invalid",
        "Saved synthesis is no longer available",
      );
    if (current.revision !== result.node.revision)
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Saved synthesis changed during projection",
      );
    return { ...result, node: current };
  }

  /** Resolver and individual checks each retain their own bounded deadline. */
  private async withVerificationDeadline<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new KnowledgeVerificationTimeoutError()),
      VERIFIER_FOREGROUND_DEADLINE_MS,
    );
    try {
      return await raceAbort(run(controller.signal), controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }
}
