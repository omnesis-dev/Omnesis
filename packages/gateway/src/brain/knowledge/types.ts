// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export type KnowledgeNodeKind =
  "wiki" | "root" | "loop" | "doc_annotation" | "person_annotation" | "observation";
export type KnowledgeValidity = "current" | "stale";
export type KnowledgeVerification = "unverified" | "verified" | "rejected" | "stale";
export type KnowledgeRelation = "supports" | "contradicts" | "context" | "depends_on";
export type KnowledgeModality =
  | "observation"
  | "reported"
  | "proposal"
  | "commitment"
  | "inference"
  | "recommendation"
  | "question";
export type KnowledgeEpistemicStatus = "asserted" | "disputed" | "unsupported";
export type KnowledgeRevision = string | number;

export interface KnowledgeReviewMetadata {
  importance?: number;
  volatility?: number;
  uncertainty?: number;
  activity?: "active" | "quiet" | "historical";
  nextReviewAt?: number | null;
  lastVerifiedAt?: number | null;
  lastReviewedAt?: number | null;
  checkpointAt?: number | null;
  reviewDecision?: "now" | "defer" | "dormant";
  reviewReason?: string;
  reviewDecidedAt?: number;
  /** Candidate streak. Requires matching completed work at this revision before use. */
  quietReviews?: { revision: number; count: number };
  /** When a one-time review was last requested, by request reason. */
  reviewRequests?: Record<string, number>;
}

export interface KnowledgeNode {
  id: string;
  kind: KnowledgeNodeKind;
  ownerId: string | null;
  title: string;
  markdown: string;
  plainText: string;
  revision: number;
  meaningRevision: number;
  validity: KnowledgeValidity;
  metadata: KnowledgeReviewMetadata;
  canonicalFields: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface KnowledgeClaimState {
  /** Claim IDs come from the markup; every supplied state must match a parsed claim. */
  id: string;
  supportLogic?: "all" | "any";
  attribution?: string | null;
  modality?: KnowledgeModality;
  epistemicStatus?: KnowledgeEpistemicStatus;
  relations?: Record<string, KnowledgeRelation>;
  validFrom?: number | null;
  validUntil?: number | null;
  /** Attestations are produced by the trusted verifier, never accepted from model tools. */
  verification?: {
    /** A pending policy repair is explicitly unverified, never an attestation. */
    status: "verified" | "rejected" | "unverified";
    fingerprint: string;
    verifier: string;
    /** Exact sufficient branch accepted for any-support entailment. */
    witnessRefs?: string[];
  };
}

export interface KnowledgeClaim {
  id: string;
  meaningRevision: number;
  nodeId: string;
  text: string;
  parentId: string | null;
  start: number;
  end: number;
  refs: string[];
  supportLogic: "all" | "any";
  attribution: string | null;
  modality: KnowledgeModality;
  epistemicStatus: KnowledgeEpistemicStatus;
  verification: KnowledgeVerification;
  verifier?: string | null;
  fingerprint: string;
  witnessRefs: string[];
  validFrom: number | null;
  validUntil: number | null;
}

export interface KnowledgeSaveResult {
  node: KnowledgeNode;
  meaningChanged: boolean;
  /** Internal writer receipt; stripped before exposing tool results. */
  reconciliationReceipt?: import("./reconciliation.js").KnowledgeReconciliationReceipt;
  placementAssessment?: import("./placement-assessment.js").KnowledgePlacementRecord;
  curationDeferral?: import("./curation-deferral.js").KnowledgeCurationDeferralRecord;
}

export interface SaveKnowledgeNodeInput {
  /** Trusted enforced repair authorization, never accepted from model arguments. */
  wikiRepairAssessment?: import("./wiki-factual-repair.js").WikiRepairAssessment;
  /** Trusted explicit person-review admission; never accepted from model arguments. */
  personReviewFence?: import("./person-review.js").PersonReviewFence;
  outcomeFence?: import("../storage/outcome-write-fence.js").OutcomeWriteFence;
  runFence?: import("./run-fence.js").KnowledgeRunFence;
  /** Internal scheduler lease, never supplied by model arguments. */
  maintenance?: {
    batchId: string;
    runId: string;
    inputFingerprint: string;
    reviewedClaimIds?: readonly string[];
    routeReads?: readonly import("./route-outcomes.js").RouteRead[];
    placementAssessment?: import("./placement-assessment.js").KnowledgePlacementAssessment;
    placementRetryDelayMs?: number;
    curationDeferral?: {
      reason: string;
      reasonCode: "insufficient_useful_context";
      factualRepair?: { claimIds: string[] };
    };
  };
  id: string;
  kind: KnowledgeNodeKind;
  ownerId?: string | null;
  title: string;
  markdown: string;
  /** Zero means create; updates must name the exact revision read by the caller. */
  expectedRevision: number;
  /** Every reference names its observed source content hash or synthesis meaningRevision; edit revision is only for OCC. */
  inputVersions: Record<string, KnowledgeRevision>;
  claims?: KnowledgeClaimState[];
  /** Explicit intent for omitted wiki/root claims; independent of review completion. */
  claimRemovals?: Array<{ id: string; reason: string }>;
  /** Explicit local intent for removing readable wiki navigation from an existing root. */
  navigationRemovals?: Array<{ targetId: string; reason: string }>;
  /** Internal model-save boundary flag, never accepted from tool arguments. */
  enforceClaimPreservation?: boolean;
  metadata?: KnowledgeReviewMetadata;
  canonicalFields?: Record<string, unknown>;
  /** Root budget applies to the tagged representation too, so prompt injection stays bounded. */
  rootMaxChars?: number;
}

export interface KnowledgeChange {
  seq: number;
  kind:
    | "source_changed"
    | "source_evidence_changed"
    | "source_deleted"
    | "node_changed"
    | "node_invalidated"
    | "node_deleted";
  entityId: string;
  revision: string;
  at: number;
}

export interface KnowledgeDependency {
  nodeId: string;
  claimId: string;
  ref: string;
  targetId: string;
  targetKind: "source" | "node";
  relation: KnowledgeRelation;
  inputVersion: KnowledgeRevision;
}

export class KnowledgeStorageError extends Error {
  constructor(
    readonly code:
      | "revision_conflict"
      | "reconciliation_not_offered"
      | "reconciliation_read_required"
      | "excluded_source"
      | "reference_invalid"
      | "claim_invalid"
      | "cycle"
      | "root_conflict"
      | "maintenance_handoff",
    message: string,
  ) {
    super(message);
    this.name = "KnowledgeStorageError";
  }
}
