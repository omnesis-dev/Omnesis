// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { summaryExcerpt, type ToolContext, type ToolHandle } from "@omnesis/agent";
import { decisionPayloadErasureGeneration } from "../decision-payload.js";
import { PersonProfileReads } from "../runtime/person-profile-reads.js";
import {
  listTemporalAnnotationsAwaitingRefile,
  listUngroundedTemporalAnnotationsForDoc,
} from "../../enrichment/temporal-annotations/storage.js";
import { recordSourceUse, usedPageSources, type RecordSourceUse } from "./source-use.js";
import { echoKeyError, knowledgeNodeView } from "./node-view.js";
import { KnowledgeReadPages } from "./node-read-pages.js";
import { editingReminder } from "./editing-reminder.js";
import { FrontierEditingReceipts, FrontierReceiptMissing } from "./frontier-editing-receipts.js";
import { assertCurationDeferral } from "./curation-deferral.js";
import { PersonEditorialReview } from "./person-review.js";
import { readKnowledgeReferenceBatch } from "./reference-batch.js";
import {
  DependencyVersionConflict,
  REFERENCE_BATCH_BYTES,
  REFERENCE_BATCH_REFS,
} from "./storage-validation.js";
import { referenceProofFeedback, savedProofFeedback } from "./proof-feedback.js";
import { KnowledgeDependencyReceipts } from "./dependency-receipts.js";
import { fitWikiInventory } from "./wiki-inventory.js";
import { WikiToolReconciliation } from "./wiki-tool-reconciliation.js";
import { assertKnowledgeRunFence } from "./run-fence.js";
import { evidencePairs } from "./evidence-pairs.js";
import { comparisonOriginals, withEarlierFact } from "./earlier-fact.js";
import { comparisonParents, laterEvidenceCurrent, withLaterEvidence } from "./later-evidence.js";
import { withReplyComparison } from "./reply-follow-up.js";
import { knowledgeSelectionReads } from "./selection-reads.js";
import {
  fitCandidateDecisions,
  fitKnowledgeFrontierItem,
  guideFrontier,
  withWikiInputReview,
  MAINTENANCE_INPUT_PAGE_SIZE,
  SOURCE_READ_PROGRESS_CHARS,
} from "./engine-frontier.js";
import { ORGANIZATION_REASON_CODES } from "./organization-cohorts.js";
import {
  WikiPublicationReads,
  assertNoOverlappingScope,
  assertWikiPublicationReceipt,
} from "./wiki-publication.js";
import { WikiValueCheck } from "./wiki-value-check.js";
import {
  assertKnowledgeCandidateEvidenceIds,
  getKnowledgeCandidate,
  listKnowledgeCandidates,
} from "./discovery.js";
import { routeReasons } from "./route-outcomes.js";
import { KnowledgeStorageError } from "./types.js";
import { listKnowledgeLinks } from "./links.js";
import { checkKnowledgeOutcome, KnowledgeOutcomeRejected } from "./outcome-check.js";
import { LOOP_FIELD_REFERENCE_GUIDANCE } from "./references.js";
import { claimInstant as epochMs } from "./evidence-chronology.js";
import { assertKnowledgeSavePreflight } from "./save-preflight.js";
import { applyWikiEdits, WikiEditError } from "./wiki-edit.js";
import { WIKI_REVIEW_REQUEST } from "./wiki-authoring.js";
import { WIKI_RETIREMENT_REASON_MAX } from "./wiki-retirement.js";
import { getKnowledgeNode, getKnowledgeNodeContent } from "./storage.js";
import { ClaimMarkupError, parseClaimMarkup } from "./claims.js";
import { assertKnowledgeClaimPreservation } from "./claim-preservation.js";
import { knowledgePageRefForDocument } from "./document-context.js";
import {
  oneTimePageReview,
  RelatedKnowledgeCheck,
  type KnowledgeMirrorSearch,
} from "./related-knowledge.js";
import {
  assertSubjectTitle,
  chronologicalLogGrowth,
  chronologicalLogRefusal,
  CHRONOLOGICAL_LOG_REVIEW,
  isChronologicalLog,
  wikiSectionShape,
} from "./wiki-page-shape.js";
import { KnowledgeVerificationMemo, type KnowledgeService } from "./service.js";
import type { CheckRecord } from "../record-check/check.js";
import type { BrainSourceFence } from "../source-exclusion.js";
import type { ToolResult } from "@omnesis/core";
import type { KnowledgeEngine, KnowledgeFrontierView } from "./engine.js";

const id = z.string().min(1).max(256);
const reference = z.string().min(1).max(1024);
const referenceUsage =
  'Use "ref" for one reference string or an array of 1–16 strings, each 1–1024 characters. A serialized array must fit in 16 KiB. Use "cursor" only with a single reference.';
// Provider converters flatten unions of objects into independently optional
// fields. Keep the choice under one required key. Normalize old batch calls
// before strict validation, preserving every extra key for rejection.
const referenceArgs = z.preprocess(
  (input) => {
    if (
      input &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      "refs" in input &&
      Array.isArray(input.refs) &&
      !("ref" in input)
    ) {
      const { refs, ...rest } = input;
      return { ...rest, ref: refs };
    }
    return input;
  },
  z
    .strictObject(
      {
        ref: z.union(
          [
            reference,
            z
              .array(reference)
              .min(1)
              .max(REFERENCE_BATCH_REFS)
              .refine(
                (refs) => Buffer.byteLength(JSON.stringify(refs)) <= REFERENCE_BATCH_BYTES,
                "Batch references exceed the 16 KiB serialized input budget. Use a smaller batch.",
              ),
          ],
          { error: referenceUsage },
        ),
        cursor: z.string().uuid().optional(),
      },
      { error: referenceUsage },
    )
    .refine(({ cursor, ref }) => !cursor || typeof ref === "string", referenceUsage),
);
const versions = z.record(z.string(), z.union([z.string(), z.number().int().nonnegative()]));
// The converter keeps inner descriptions on optional fields. Describe
// revisions per operation so edits never suggest creation.
const nodeRevision = z.number().int().nonnegative();
const claimGuidance =
  "Bind claims to subject and time. State only what cited evidence supports. Preserve attribution and distinguish proposals from outcomes. For open questions use node.claims with modality=question, epistemicStatus=unsupported and leads marked context. Use validFrom and validUntil only for exact evidence-backed bounds in integer epoch milliseconds. Start is inclusive and must precede the exclusive end.";

const claimState = z.strictObject(
  {
    id,
    supportLogic: z
      .enum(["all", "any"])
      .optional()
      .describe("Omit to keep existing logic. New claims default to all."),
    attribution: z.string().trim().min(1).max(1000).nullable().optional(),
    modality: z
      .enum([
        "observation",
        "reported",
        "proposal",
        "commitment",
        "inference",
        "recommendation",
        "question",
      ])
      .optional(),
    epistemicStatus: z.enum(["asserted", "disputed", "unsupported"]).optional(),
    relations: z
      .record(z.string(), z.enum(["supports", "contradicts", "context", "depends_on"]))
      .optional()
      .describe(
        "Map only this tag's direct refs. Nested claims own theirs. Split independent facts into siblings. Omission preserves prior relations, including context for converted owner refs. New refs default to supports. After reading, set relations[ref] to supports for evidence establishing the claim and context for merely related refs. A map replaces all relations. {} resets all to supports. Never promote unreviewed context. Tags and asserted status cannot verify claims.",
      ),
    validFrom: epochMs.optional().nullable().describe("Omit to keep, null to clear."),
    validUntil: epochMs.optional().nullable().describe("Omit to keep, null to clear."),
  },
  { error: echoKeyError("claim") },
);
const proposal = z.strictObject(
  {
    id,
    kind: z.enum(["wiki", "root", "loop", "doc_annotation", "person_annotation"]),
    ownerId: id.nullable().optional(),
    title: z.string().min(1).max(1000),
    markdown: z.string().max(262144),
    expectedRevision: nodeRevision.describe(
      "Use 0 for creation. Otherwise use the stored node revision, from knowledge_fetch({id,editing:true}) for wikis. Never guess or use a candidate revision.",
    ),
    inputVersions: versions.describe(
      "Map EVERY claim ref to its exact knowledge_reference revision. Keep source revisions as opaque strings and all other revisions as JSON numbers without quotes. Include newly added dependencies. The frontier is context only. Reading a wiki does not read its cited sources. Fetch each new ref or cite a fetched wiki claim directly.",
    ),
    claims: z.array(claimState).max(1024).optional(),
    claimRemovals: z
      .array(z.object({ id, reason: z.string().trim().min(1).max(1000) }).strict())
      .max(1024)
      .optional()
      .describe(
        "Existing wiki/root only. Give each deliberately dropped claim's ID and reason. Keep every other span, including any you cannot recheck. reviewedClaimIds never authorizes deletion. Never empty a wiki, remove over half the claims when dropping three or more, retitle while removing most claims or reuse a reason more than twice.",
      ),
    navigationRemovals: z
      .array(z.object({ targetId: id, reason: z.string().trim().min(1).max(1000) }).strict())
      .max(128)
      .optional()
      .describe(
        "Existing root only. Explain each dropped readable wiki link by local orientation, association, replacement or budget. Skip retained or unavailable targets. Keep useful navigation during factual repairs. Links establish no facts.",
      ),
    metadata: z
      .strictObject(
        {
          importance: z.number().min(0).max(1).optional(),
          volatility: z.number().min(0).max(1).optional(),
          uncertainty: z.number().min(0).max(1).optional(),
          activity: z.enum(["active", "quiet", "historical"]).optional(),
          nextReviewAt: z.number().optional().nullable(),
          checkpointAt: z.number().optional().nullable(),
        },
        { error: echoKeyError("metadata") },
      )
      .optional(),
  },
  { error: echoKeyError("node") },
);

const knowledgeSaveArgs = z
  .object({
    node: proposal.extend({
      inputVersions: versions
        .optional()
        .describe(
          "Prefer omission. New or edited uses need their own reads or exact overrides. Batch knowledge_reference({ref:[...]}). This run retains each successful read's exact revision. Complete knowledge_fetch covers the node and its claims only, never cited sources. An editing read also preserves unchanged claim trees with unchanged meaning. fetch_many grants no dependency receipt. Exact overrides use Markdown refs as keys, opaque strings for source revisions and JSON numbers otherwise. Wrong overrides fail even after reads.",
        ),
    }),
    candidateId: id
      .optional()
      .describe(
        "ID from knowledge_propose_page. Proposing does not publish. Keep candidate and node IDs and revisions separate.",
      ),
    creationAssessment: z
      .object({
        reason: z.string().trim().min(1).max(1000),
        relatedPageIds: z.array(id).max(16),
      })
      .strict()
      .optional()
      .describe(
        "Required for new wikis only. Read library and candidates first, then knowledge_fetch each relatedPageIds entry. Explain the distinct reusable scope and why existing pages cannot cover it. [] means none selected after retrieval, never proof of absence. Context and padding do not count toward the two-document floor. Inventories and boilerplate fail the configured value check for new or changed wiki prose.",
      ),
    inputFingerprint: z
      .string()
      .optional()
      .describe(
        "For existing maintenance targets, omit after this run receives the frontier then a complete editing:true read matching id, kind, owner and expectedRevision. Otherwise copy the offered fingerprint verbatim at top level. Wrong or blank values fail. Refresh both reads after source, privacy or owner changes. Atomic freshness checks always apply.",
      ),
    reconciliationReasons: z
      .array(z.strictObject({ sourceId: id, claimId: id, reason: z.enum(routeReasons) }))
      .max(16)
      .optional()
      .describe(
        "Only for listed reconciliation pairs, never inferred from inputVersions. For each unchanged reviewed claim that does not cite the lead, first read source:<sourceId> with knowledge_reference or all fetch_many pages via contentOffset. Explain each pair. Use insufficient_evidence to defer. Skip disputed, removed or newly supported claims. Grants no proof or edit rights.",
      ),
    reviewedClaimIds: z
      .array(id)
      .max(1024)
      .optional()
      .describe(
        "List only reviewed pendingClaimIds, a subset for partial review. Omitted untouched claims stay pending. Changes and removals count automatically.",
      ),
    curationDeferral: z
      .object({
        reasonCode: z.literal("insufficient_useful_context"),
        reason: z.string().trim().min(1).max(500),
        factualRepair: z
          .object({ claimIds: z.array(id).min(1).max(8) })
          .strict()
          .optional()
          .describe(
            "Correct or qualify only named existing claims. Keep title, headings, claim IDs and unrelated text. No deletions. Requires enforced integrity and current positive proof. Curation stays due.",
          ),
      })
      .strict()
      .optional()
      .describe(
        "Existing wiki review only, instead of placementAssessment. Review every offered claim against current evidence. Never defer stale or unreviewed claims. If no useful improvement is supported, keep title, visible Markdown, claim structure and qualifiers. Explain missing context in reason. No cosmetic retries after a value refusal. Only replace refs with bounded current evidence and positive proof for every retained claim. Never weaken support or qualifiers. Defers curation to bounded routine review without certifying completion.",
      ),
    placementAssessment: z
      .discriminatedUnion("status", [
        z
          .object({
            status: z.literal("integrated"),
            reason: z.string().trim().min(1).max(500),
            links: z
              .array(
                z
                  .object({
                    fromId: id,
                    toId: id,
                    kind: z.enum(["part_of", "belongs_to_project", "related_to"]),
                    otherRevision: z.number().int().nonnegative(),
                  })
                  .strict(),
              )
              .min(1)
              .max(16),
          })
          .strict(),
        z
          .object({
            status: z.literal("standalone"),
            reason: z.string().trim().min(1).max(500),
          })
          .strict(),
        z
          .object({
            status: z.literal("deferred"),
            reason: z.string().trim().min(1).max(500),
          })
          .strict(),
      ])
      .optional()
      .describe(
        "Required only for terminal review=true wiki saves, excluding partial repairs. Read the wiki library before integrated or standalone. Integrated needs persisted incident links and knowledge_fetch of counterparts. Normal reads suffice for placement. Use editing:true to edit tagged claims. Standalone judges scope without proving no related page exists. Deferred keeps grounded prose and schedules bounded follow-up.",
      ),
  })
  .strict();
type KnowledgeSaveArgs = z.output<typeof knowledgeSaveArgs>;

// One heading rule on edits covers heading, after and before.
const editHeading = z.string().trim().min(1).max(1000);
const editMarkdown = z.string().min(1).max(262144);
const wikiEditOp = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("replace_claim"),
    claimId: id,
    markdown: editMarkdown.describe(
      "One complete replacement claim with the same id, including tags, refs and retained nested claims.",
    ),
  }),
  z.strictObject({
    op: z.literal("replace_section"),
    heading: editHeading,
    markdown: editMarkdown.describe(
      "Tagged replacement for the entire section, opening with the same or a new heading inside its claim tag.",
    ),
  }),
  z.strictObject({
    op: z.literal("insert_section"),
    markdown: editMarkdown.describe(
      "Tagged section including heading. Choose exactly one of after, before or at.",
    ),
    after: editHeading.optional().describe("After the section and its subsections."),
    before: editHeading.optional().describe("Before the section."),
    at: z.enum(["start", "end"]).optional().describe("Page boundary."),
  }),
  z.strictObject({ op: z.literal("delete_section"), heading: editHeading }),
  z.strictObject({
    op: z.literal("replace_text"),
    old: z
      .string()
      .min(1)
      .max(262144)
      .describe(
        "Exact text from the editing markdown, claim tags included; it must occur exactly once.",
      ),
    new: z.string().max(262144),
  }),
]);
const knowledgeEditArgs = knowledgeSaveArgs
  .omit({ candidateId: true, creationAssessment: true, node: true })
  .extend({
    node: proposal.omit({ kind: true, ownerId: true, title: true, markdown: true }).extend({
      expectedRevision: nodeRevision
        .optional()
        .describe(
          "Omit to bind to the latest complete editing read in this run. Explicit revisions must match it.",
        ),
      title: proposal.shape.title.optional().describe("Omit to keep the current title."),
      inputVersions: knowledgeSaveArgs.shape.node.shape.inputVersions,
      edits: z
        .array(wikiEditOp)
        .max(64)
        .describe(
          "Apply edits in order to the tagged Markdown, each to the previous result. [] saves unchanged for reviewedClaimIds or curationDeferral. For heading, after and before use exact text (Costs). Include the level (## Costs) to distinguish matches. A section includes opening claim tags, heading, body and subsections up to the next same or higher heading.",
        ),
    }),
  })
  .strict();

/** A maintenance model can put the page fields beside the review fields.
 * Move only keys in this operation's node schema. The existing strict
 * validators still see every value, including unknowns and duplicates.
 * Providers advertise only the canonical nested schema. */
function groupWriteFields(fields: object) {
  return (input: unknown) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) return input;
    let node: Record<string, unknown>;
    let keys: string[];
    if ("node" in input) {
      const page = input.node;
      if (!page || typeof page !== "object" || Array.isArray(page)) return input;
      // Move version fields intact. Never merge maps or let a duplicate
      // override a stale version or fall back to this run's read receipts.
      keys = ["expectedRevision", "inputVersions"].filter((key) => Object.hasOwn(input, key));
      if (!keys.length || keys.some((key) => key in page)) return input;
      node = { ...page };
    } else {
      if (!Object.hasOwn(input, "id")) return input;
      keys = Object.keys(fields);
      node = {};
    }
    const outer: Record<string, unknown> = { ...input };
    for (const key of keys) {
      if (!Object.hasOwn(outer, key)) continue;
      node[key] = outer[key];
      delete outer[key];
    }
    return { ...outer, node };
  };
}

/** Only conflicts in cited evidence can reuse a page across revision_conflict. */
function correctableEdit(error: unknown): boolean {
  if (error instanceof FrontierReceiptMissing) return false;
  return (
    error instanceof WikiEditError ||
    error instanceof ClaimMarkupError ||
    error instanceof DependencyVersionConflict ||
    (error instanceof KnowledgeStorageError &&
      (error.code === "claim_invalid" ||
        error.code === "reconciliation_not_offered" ||
        error.code === "reconciliation_read_required"))
  );
}

function tool<S extends z.ZodType>(
  name: string,
  description: string,
  schema: S,
  mutates: boolean,
  run: (
    input: z.output<S>,
    invocation: ToolContext,
    record?: RecordSourceUse,
  ) => unknown | Promise<unknown>,
  summarize?: (input: z.output<S>) => string,
  invalidArguments?: string,
): ToolHandle {
  return {
    name,
    description,
    schema,
    mutates,
    ...(summarize
      ? {
          summarize(args: unknown): string | undefined {
            const parsed = schema.safeParse(args);
            return parsed.success ? summarize(parsed.data) : undefined;
          },
        }
      : {}),
    async invoke(args, invocation): Promise<ToolResult> {
      const parsed = schema.safeParse(args);
      if (!parsed.success)
        return {
          kind: "error",
          code: "invalid_arguments",
          message: invalidArguments ?? parsed.error.message,
        };
      try {
        return {
          kind: "structured",
          resultType: name,
          data: await run(parsed.data, invocation, recordSourceUse(invocation)),
        };
      } catch (error) {
        if (error instanceof KnowledgeOutcomeRejected)
          return {
            kind: "structured",
            resultType: "record.not_saved",
            data: {
              reason: `Outcome revision not supported (${error.questionId ?? "belongs"} score ${error.score.toFixed(2)}, below ${error.threshold})`,
              guidance:
                error.questionId === "deadline_support"
                  ? "Keep the useful outcome: use open_loop_update with deadline:null to clear an unsupported deadline, or retrieve evidence establishing this exact action due time before updating it. Then fetch the fresh canonical loop projection and frontier before knowledge_save. Deadline is a canonical loop field, not a knowledge node field. Preserve precision and conditions; expected events and review times are not action deadlines. Existing content and work remain unchanged until a corrected save."
                  : error.questionId === "transition_integrity"
                    ? "Existing canonical content and maintenance work remain unchanged. Re-read the current outcome and original evidence; preserve the supported action, progress and scope or establish the correction with evidence. Submit a substantively corrected revision, not the same proposal rephrased to bypass the check."
                    : "Not saved. Do not retry or reword this proposal. Existing canonical content and maintenance work remain unchanged. Complete unchanged proof maintenance only if current evidence supports it; otherwise leave the unsupported work pending.",
            },
          };
        if (
          error instanceof KnowledgeStorageError ||
          error instanceof ClaimMarkupError ||
          error instanceof WikiEditError
        )
          return { kind: "error", code: error.code, message: error.message };
        throw error;
      }
    },
  };
}
export const KNOWLEDGE_MUTATING_TOOLS = new Set([
  "loop_synthesis_save",
  "doc_annotation_synthesis_save",
  "person_annotation_synthesis_save",
  "knowledge_link",
  "knowledge_evidence",
  "knowledge_save",
  "knowledge_edit",
  "knowledge_retire",
  "knowledge_propose_page",
  "knowledge_candidate_decide",
  "knowledge_next_frontier",
  "knowledge_discovery_complete",
  "knowledge_organization_complete",
  "knowledge_temporal_context",
]);

export function buildKnowledgeTools(
  service: KnowledgeService,
  context: {
    runId: string;
    checkRecord?: CheckRecord;
    personProfileReads?: PersonProfileReads;
    incompleteRetrievalBoundary?: () => string | undefined;
    /** Narrow workflows receive only artifact-scoped owner mutation variants. */
    scopedOwnersOnly?: boolean;
    /** Capture collection read receipts for independently executing maintenance. */
    parallel?: boolean;
    engine?: KnowledgeEngine;
    batchId?: string;
    markTemporalPresented?: (ids: readonly string[], runId: string) => Promise<void>;
    /** Retrieval over current knowledge, so page saves are reconciled with records they do not cite. */
    relatedKnowledge?: KnowledgeMirrorSearch;
    /** A background run's excluded sources, whose documents its saves never show the verifier. */
    sourceFence?: BrainSourceFence;
    /** Shared only with this run's citation fence so it sees the same editing snapshot. */
    dependencyReceipts?: KnowledgeDependencyReceipts;
    /** Current, explicitly read original for an offered reconciliation pair only. */
    routeReadRevision?: (documentId: string) => string | undefined;
  },
): ToolHandle[] {
  // A run that began without task handles cannot acquire them in flight.
  const builtWithTasks = service.tasksEnabled();
  const nodeKinds = builtWithTasks
    ? z.enum(["wiki", "root", "loop", "doc_annotation", "person_annotation"])
    : z.enum(["wiki", "root", "doc_annotation", "person_annotation"]);
  const listModes: ("directory" | "full" | "inventory")[] = ["directory", "full"];
  if (context.batchId) listModes.push("inventory");
  const listKinds = builtWithTasks
    ? z.enum(["wiki", "root", "loop", "doc_annotation", "person_annotation", "observation"])
    : z.enum(["wiki", "root", "doc_annotation", "person_annotation", "observation"]);
  const wikiValue = new WikiValueCheck(service, context.checkRecord, context.sourceFence);
  // A correction while postponing curation requires a second, enforcing
  // decision. Never invite a writer to retry it on an unequipped run.
  const deferral = knowledgeSaveArgs.shape.curationDeferral;
  const curationDeferral =
    context.batchId && context.engine && wikiValue.canRequestFactualRepair()
      ? deferral
      : deferral.unwrap().omit({ factualRepair: true }).optional().describe(deferral.description!);
  const saveArgs = knowledgeSaveArgs.extend({
    curationDeferral,
    node: knowledgeSaveArgs.shape.node.extend({ kind: nodeKinds }),
  });
  const editArgs = knowledgeEditArgs.extend({ curationDeferral });
  const maintenance = !!context.batchId && !!context.engine;
  const personReview = new PersonEditorialReview(
    service.deps.db,
    context.personProfileReads ?? new PersonProfileReads(service.deps.db),
  );
  const verificationMemo = new KnowledgeVerificationMemo();
  const dependencyReceipts = context.dependencyReceipts ?? new KnowledgeDependencyReceipts();
  const frontierEditing = new FrontierEditingReceipts(() =>
    decisionPayloadErasureGeneration(service.deps.db),
  );
  const publicationReads = new WikiPublicationReads(service.deps.db);
  const readPages = new KnowledgeReadPages();
  const readScope = () =>
    JSON.stringify([
      decisionPayloadErasureGeneration(service.deps.db),
      context.sourceFence?.entries() ?? service.deps.getSettings().excludedSources,
      service.tasksEnabled(),
    ]);
  const readCandidates = (input: Parameters<typeof listKnowledgeCandidates>[1]) =>
    listKnowledgeCandidates(service.deps.db, input, context.sourceFence?.entries());
  // A writer or mirror refresh can yield across a settings change. Check
  // before returning prose or recording a receipt, but keep the writer's
  // exact revision rather than adopting a later view of the candidate.
  const checkCandidateResult = (id: string) => {
    if (
      context.sourceFence &&
      !getKnowledgeCandidate(service.deps.db, id, context.sourceFence.entries())
    )
      throw new KnowledgeStorageError(
        "reference_invalid",
        "Candidate result unavailable. Inspect current candidates before retrying.",
      );
  };
  const queueLogReview = oneTimePageReview(service, CHRONOLOGICAL_LOG_REVIEW);
  /** Request the one consolidation review a log-shaped page gets, logging when it is queued. */
  const requestLogReview = async (pageId: string, detail: string, again = false) => {
    if (await queueLogReview(pageId, { again }))
      wikiWrites.info(`Wiki ${pageId} queued for review: ${detail}`);
  };
  const relatedKnowledge = new RelatedKnowledgeCheck(
    service.deps.db,
    context.relatedKnowledge
      ? async (query, limit, signal) =>
          (await context.relatedKnowledge!(query, limit, signal)).filter(
            (id) => !service.taskNodeHidden(id),
          )
      : undefined,
    context.runId,
    (ref) => dependencyReceipts.hasRead(ref),
    service.deps.log.child("related-knowledge"),
  );
  const runFence = context.batchId ? { batchId: context.batchId, runId: context.runId } : undefined;
  const placementReads = runFence
    ? new WikiToolReconciliation(service.deps.db, runFence)
    : undefined;
  const reconciliation = context.parallel ? placementReads : undefined;
  // Both inventory forms use a single read snapshot. CLI receipts follow
  // the exact returned object through delivery, including scope changes.
  function inventory<T extends object>(
    read: () => T,
    tracker: WikiToolReconciliation | undefined,
    keys: (result: T) => string[],
    accept: (result: T) => void,
    delivery: ToolContext["structuredReadDelivery"],
  ): T {
    const scope = delivery && readScope();
    const checked: ToolContext["structuredReadDelivery"] = delivery && {
      maxCharacters: delivery.maxCharacters,
      stage: (data, commit) =>
        delivery.stage(data, () => {
          if (scope === readScope()) commit();
        }),
    };
    return publicationReads.snapshot(
      () => (tracker ? tracker.read(read, keys, checked) : read()),
      accept,
      checked,
    );
  }

  const guarded = (entries: ToolHandle[]): ToolHandle[] =>
    entries.map((entry) =>
      !entry.mutates || !runFence || entry.name === "knowledge_next_frontier"
        ? entry
        : {
            ...entry,
            async invoke(args, invocation) {
              try {
                assertKnowledgeRunFence(service.deps.db, runFence);
              } catch (error) {
                if (error instanceof KnowledgeStorageError)
                  return { kind: "error", code: error.code, message: error.message };
                throw error;
              }
              return entry.invoke(args, invocation);
            },
          },
    );
  // Tool-call summaries name pages by title, never by opaque id.
  // A page may be named by its node id, a wiki: reference or its search hit's document id.
  const nodeTitle = (nodeId: string): string => {
    const db = service.deps.db;
    const id = nodeId.startsWith("wiki:") ? nodeId.slice(5) : nodeId;
    if (service.taskNodeHidden(id)) return "";
    const byNode = db
      .prepare<[string], { title: string }>("SELECT title FROM knowledge_nodes WHERE id = ?")
      .get(id)?.title;
    if (byNode !== undefined) return byNode;
    let ref: string | null;
    try {
      ref = knowledgePageRefForDocument(db, nodeId);
    } catch {
      // A summary is display-only; a store without the corpus tables shows none.
      return "";
    }
    return ref
      ? (db
          .prepare<[string], { title: string }>("SELECT title FROM knowledge_nodes WHERE id = ?")
          .get(ref.slice(5))?.title ?? "")
      : "";
  };
  const saveNode = async (input: KnowledgeSaveArgs, signal?: AbortSignal) => {
    if (input.node.kind === "loop" && !service.tasksEnabled())
      throw new KnowledgeStorageError("reference_invalid", "Knowledge node unavailable");
    if (
      input.curationDeferral &&
      (!context.batchId ||
        !context.engine ||
        input.node.expectedRevision === 0 ||
        input.placementAssessment)
    )
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Curation deferral requires an existing offered wiki review and no placementAssessment",
      );
    const node = dependencyReceipts.complete(input.node);
    // Check the wiki read first: a candidate revision mistaken for a page
    // revision needs the new-page guidance, not a fingerprint request.
    let fence =
      node.kind === "wiki" && reconciliation && node.expectedRevision > 0
        ? reconciliation.nodeFence(node.id, node.expectedRevision)
        : runFence;
    // Only explain how to request a review when an offer check failed.
    // A missing local receipt is never evidence that the page exists.
    const { batchId, engine } = context;
    const maintenance = batchId && engine && node.expectedRevision > 0;
    const checkOffer = <T>(check: () => T): T => {
      try {
        return check();
      } catch (error) {
        if (
          maintenance &&
          node.kind === "wiki" &&
          error instanceof KnowledgeStorageError &&
          (error.code === "revision_conflict" || error.code === "claim_invalid") &&
          !frontierEditing.offerToken(node.id)
        )
          error.message += " " + WIKI_REVIEW_REQUEST;
        throw error;
      }
    };
    const inputFingerprint = maintenance
      ? checkOffer(() => frontierEditing.resolve(node, input.inputFingerprint))
      : input.inputFingerprint;

    // Reject an unread pair before the quality checks. Recheck after their
    // awaits, just before the service captures its own evidence scope.
    const routeReads = (expectedScope?: string) => {
      if (expectedScope && readScope() !== expectedScope)
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Evidence access changed during reconciliation. Read the current frontier again.",
        );
      return frontierEditing.routeReads(
        node.id,
        inputFingerprint,
        input.reconciliationReasons ?? [],
        context.routeReadRevision ?? ((id) => dependencyReceipts.readRevision("source:" + id)),
      );
    };
    const routeScope = input.reconciliationReasons?.length ? readScope() : undefined;
    if (routeScope) checkOffer(() => routeReads());
    if (input.curationDeferral)
      assertCurationDeferral(service.deps.db, {
        ...node,
        maintenance: {
          batchId: context.batchId!,
          runId: context.runId,
          inputFingerprint: inputFingerprint ?? "",
          curationDeferral: input.curationDeferral,
        },
      });
    if (context.parallel && node.kind === "root")
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Root changes require an exclusive root maintenance run",
      );
    if (node.kind === "root" && context.batchId && context.engine && placementReads && fence)
      fence = placementReads.orientationFence(fence);
    if (
      input.placementAssessment &&
      input.placementAssessment.status !== "deferred" &&
      placementReads &&
      fence
    )
      fence = placementReads.placementFence(fence);
    const candidate = input.candidateId
      ? getKnowledgeCandidate(service.deps.db, input.candidateId, context.sourceFence?.entries())
      : null;
    if (input.candidateId && !candidate && context.sourceFence)
      throw new KnowledgeStorageError("reference_invalid", "Page candidate unavailable");
    if (
      node.expectedRevision === 0 &&
      node.kind === "wiki" &&
      (!candidate || candidate.status !== "proposed")
    )
      publicationReads.refuseUnproposed(candidate?.id);
    if (maintenance)
      checkOffer(() =>
        engine.preflightSaveNode(batchId, context.runId, node.id, inputFingerprint ?? ""),
      );
    assertKnowledgeSavePreflight(
      service.deps.db,
      { ...node, rootMaxChars: service.deps.getSettings().knowledge.rootMaxChars },
      fence,
    );
    /** Date-named sections of the page this save replaces, when that page reads as a log. */
    let replacedLogSections: number | null = null;
    // Claim removals and page-shape refusals come before any paid check, not after it.
    if (node.kind === "wiki" || node.kind === "root") {
      const parsed = parseClaimMarkup(node.markdown);
      assertKnowledgeClaimPreservation(
        service.deps.db,
        node,
        parsed.claims.map((claim) => claim.id),
        parsed.text,
      );
      if (node.kind === "wiki") {
        const previous =
          node.expectedRevision > 0 ? getKnowledgeNode(service.deps.db, node.id) : null;
        // A page already shaped as a log needs whole-page curation, whatever this save does.
        if (previous && isChronologicalLog(previous.plainText)) {
          replacedLogSections = wikiSectionShape(previous.plainText).dated.length;
          await requestLogReview(node.id, "most of its sections are named by dates");
        }
        assertSubjectTitle(service.deps.db, node, parsed, previous?.title ?? null);
        const growth = chronologicalLogGrowth(previous?.plainText ?? null, parsed.text);
        if (growth) {
          await requestLogReview(
            node.id,
            `${growth.dated} of its ${growth.sections} sections would be named by dates`,
          );
          throw chronologicalLogRefusal(growth);
        }
      }
    }
    const creationReceipt = candidate
      ? publicationReads.receipt(candidate.id, input.creationAssessment)
      : undefined;
    if (candidate) assertWikiPublicationReceipt(service.deps.db, candidate.id, creationReceipt);
    if (candidate && creationReceipt && node.expectedRevision === 0 && node.kind === "wiki")
      await assertNoOverlappingScope(
        service.deps.db,
        context.relatedKnowledge,
        { id: node.id, title: node.title, markdown: node.markdown, scope: candidate.scope },
        creationReceipt.assessment,
        {
          candidateId: candidate.id,
          log: service.deps.log.child("wiki-publication"),
          discoveryTargets: !!(context.batchId && context.engine),
          ...(signal ? { signal } : {}),
        },
      );
    await relatedKnowledge.assert(node, input.reviewedClaimIds, signal);
    const wikiRepairAssessment = await wikiValue.assess(
      input.curationDeferral?.factualRepair
        ? {
            ...node,
            maintenance: {
              batchId: context.batchId!,
              runId: context.runId,
              inputFingerprint: inputFingerprint!,
              curationDeferral: input.curationDeferral,
            },
          }
        : node,
      signal,
    );
    const personReviewFence = await personReview.prepare(
      node,
      runFence,
      inputFingerprint,
      context.checkRecord,
      signal,
    );
    const outcomeFence = await checkKnowledgeOutcome(
      service,
      context.checkRecord,
      node,
      signal,
      runFence,
      context.sourceFence,
    );
    const result =
      context.batchId && context.engine && node.expectedRevision > 0
        ? await context.engine.saveNode(
            context.batchId,
            context.runId,
            node.id,
            inputFingerprint ?? "",
            {
              ...node,
              personReviewFence,
              ...(wikiRepairAssessment ? { wikiRepairAssessment } : {}),
              ...(context.sourceFence ? { sourceFence: context.sourceFence } : {}),
            },
            input.reviewedClaimIds,
            fence,
            input.placementAssessment,
            outcomeFence,
            input.curationDeferral,
            verificationMemo,
            routeScope ? routeReads(routeScope) : undefined,
          )
        : await service.save(
            context.sourceFence ? { ...node, sourceFence: context.sourceFence } : node,
            candidate
              ? {
                  candidateId: candidate.id,
                  expectedCandidateRevision: candidate.revision,
                  creationReceipt,
                }
              : undefined,
            fence,
            outcomeFence,
            verificationMemo,
          );
    if (candidate) checkCandidateResult(candidate.id);
    if (node.kind === "wiki") relatedKnowledge.noteSaved(result.node.id);
    // Removing claims is bounded per save, so consolidating a long log takes
    // several reviews. A save that shortened the log but left it one queues
    // the next; the number of date-named sections falls each time, so this ends.
    if (replacedLogSections !== null && isChronologicalLog(result.node.plainText)) {
      const remaining = wikiSectionShape(result.node.plainText).dated.length;
      if (remaining < replacedLogSections)
        await requestLogReview(
          result.node.id,
          `consolidation continues, ${remaining} date-named sections remain`,
          true,
        );
    }
    const accepted =
      reconciliation && fence && node.kind === "wiki"
        ? reconciliation.acceptNode(reconciliation.accept(result, fence))
        : placementReads
          ? placementReads.acceptNode(result)
          : result;
    const { quietReviews: _quietReviews, ...metadata } = accepted.node.metadata;
    return {
      ...accepted,
      node: { ...accepted.node, metadata },
      verificationSummary: savedProofFeedback(service.deps.db, accepted.node),
    };
  };
  // One content-free line per wiki/root write, so the share of targeted edits
  // against full replacements can be measured from the logs.
  const wikiWrites = service.deps.log.child("wiki-write");
  const saveAndLog = async (
    input: KnowledgeSaveArgs,
    { abortSignal: signal }: ToolContext,
    record?: RecordSourceUse,
  ) => {
    const page = input.node.kind === "wiki" || input.node.kind === "root";
    const before = page
      ? (getKnowledgeNode(service.deps.db, input.node.id)?.markdown.length ?? 0)
      : 0;
    const result = await saveNode(input, signal);
    record?.(usedPageSources(service.deps.db, result.node));
    if (page)
      wikiWrites.info(
        `Wiki write via knowledge_save on ${result.node.id}: r${input.node.expectedRevision}→r${result.node.revision}, ${before}→${input.node.markdown.length} chars`,
      );
    return result;
  };
  // A splice can fail before checking the frontier. An await can invalidate
  // the offer or evict its read. Confirm both before suggesting any reuse.
  const stillCurrent = (
    request: { id: string; expectedRevision?: number; inputFingerprint?: string },
    base: ReturnType<KnowledgeDependencyReceipts["editingRead"]>,
    scope: string | undefined,
  ) => {
    if (
      !base ||
      (base.kind !== "wiki" && base.kind !== "root") ||
      (base.kind === "root" && context.parallel) ||
      (request.expectedRevision !== undefined && base.revision !== request.expectedRevision) ||
      dependencyReceipts.editingRead(request.id) !== base ||
      scope !== readScope() ||
      getKnowledgeNodeContent(service.deps.db, request.id)?.revision !== base.revision
    )
      return false;
    try {
      assertKnowledgeRunFence(service.deps.db, runFence);
      if (context.batchId && context.engine) {
        const fingerprint = frontierEditing.resolve(
          { id: request.id, kind: base.kind, expectedRevision: base.revision },
          request.inputFingerprint,
        );
        context.engine.preflightSaveNode(context.batchId, context.runId, request.id, fingerprint);
      }
    } catch (error) {
      if (error instanceof KnowledgeStorageError) return false;
      throw error;
    }
    return true;
  };
  /** Splice targeted edits into this run's editing read, then save it exactly as knowledge_save would. */
  const editWiki = async (
    input: z.output<typeof knowledgeEditArgs>,
    { abortSignal: signal }: ToolContext,
    record?: RecordSourceUse,
  ) => {
    const { edits, ...fields } = input.node;
    const ops = edits.map((edit) => edit.op).join(",") || "unchanged";
    const base = dependencyReceipts.editingRead(fields.id);
    const scope = base && readScope();
    try {
      if (
        !base ||
        (fields.expectedRevision !== undefined && base.revision !== fields.expectedRevision)
      )
        throw new KnowledgeStorageError(
          "revision_conflict",
          `Edits apply to the tagged markdown this run read with knowledge_fetch({id, editing:true}) at node.expectedRevision. ${base ? `This run's latest editing read is revision ${base.revision}; ` : ""}fetch the page with editing:true and edit that revision.`,
        );
      if (base.kind !== "wiki" && base.kind !== "root")
        throw new KnowledgeStorageError(
          "claim_invalid",
          "knowledge_edit changes wiki and root pages; other synthesis keeps its own save tools",
        );
      const applied = applyWikiEdits(base.markdown, edits);
      const saved = await saveNode(
        {
          ...input,
          node: {
            ...fields,
            expectedRevision: base.revision,
            kind: base.kind,
            title: fields.title ?? base.title,
            markdown: applied.markdown,
          },
        },
        signal,
      );
      record?.(usedPageSources(service.deps.db, saved.node));
      const { markdown: _markdown, plainText: _plainText, ...node } = saved.node;
      wikiWrites.info(
        `Wiki write via knowledge_edit[${ops}] on ${node.id}: r${base.revision}→r${node.revision}, ${base.markdown.length}→${applied.markdown.length} chars`,
      );
      return {
        ...saved,
        node,
        edit: {
          changedSections: applied.changedSections,
          charsBefore: base.markdown.length,
          charsAfter: applied.markdown.length,
        },
      };
    } catch (error) {
      if (
        error instanceof KnowledgeStorageError ||
        error instanceof ClaimMarkupError ||
        error instanceof WikiEditError ||
        error instanceof KnowledgeOutcomeRejected
      ) {
        wikiWrites.info(
          `Wiki edit refused on ${fields.id} (${error instanceof KnowledgeOutcomeRejected ? "not_saved" : error.code}): ${ops}`,
        );
        if (
          base &&
          correctableEdit(error) &&
          stillCurrent(
            {
              id: fields.id,
              expectedRevision: fields.expectedRevision,
              inputFingerprint: input.inputFingerprint,
            },
            base,
            scope,
          )
        ) {
          const reuse = `Nothing was saved, and this run's editing read of revision ${base.revision} is still the current page: any retry edits it at the same expectedRevision without fetching the page again.`;
          error.message =
            error instanceof DependencyVersionConflict
              ? `${reuse} A page read cannot supply the source versions. ${error.message}`
              : `${error.message} ${reuse}`;
        }
      }
      throw error;
    }
  };
  /** Retire a wiki page this run has read for editing at the exact revision it names. */
  const retireWiki = async (input: { id: string; expectedRevision: number; reason: string }) => {
    const read = dependencyReceipts.editingRead(input.id);
    try {
      if (!read || read.revision !== input.expectedRevision)
        throw new KnowledgeStorageError(
          "revision_conflict",
          `Retire only a page this run read with knowledge_fetch({id, editing:true}) at expectedRevision. ${read ? `This run's latest editing read is revision ${read.revision}; ` : ""}fetch the page with editing:true, review it, and retire that revision.`,
        );
      const retired = await service.deps.writeGate["knowledge.retire"](
        input,
        runFence,
        service.deps.clock(),
      );
      wikiWrites.info(
        `Wiki retired via knowledge_retire on ${retired.id}: r${input.expectedRevision}→r${retired.revision}`,
      );
      return { ...retired, retired: true };
    } catch (error) {
      if (error instanceof KnowledgeStorageError)
        wikiWrites.info(`Wiki retirement refused on ${input.id} (${error.code})`);
      throw error;
    }
  };
  const tools: ToolHandle[] = [
    tool(
      "knowledge_candidates",
      "Inspect page candidates before creating or organizing a subject. Follow nextCursor even when a privacy-filtered page has no items.",
      z
        .object({
          afterId: id.optional(),
          limit: z.number().int().min(1).max(100).optional(),
          status: z.enum(["proposed", "deferred", "published", "merged", "dismissed"]).optional(),
        })
        .strict(),
      false,
      (input, { structuredReadDelivery: delivery }) => {
        const initial = input.status === undefined && input.afterId === undefined;
        return inventory(
          () => readCandidates(input),
          reconciliation,
          ({ items }) => [
            ...(initial ? ["candidates"] : []),
            ...items.map((candidate) => `candidate:${candidate.id}`),
          ],
          ({ items }) =>
            publicationReads.candidatesRead(
              items.map((candidate) => candidate.id),
              initial,
            ),
          delivery,
        );
      },
      (input) => input.status ?? "",
    ),
    tool(
      "knowledge_candidate_decide",
      "Defer or dismiss a candidate, reconsider it, or reconcile it into an existing canonical wiki after updating that page's grounding. Publication of a new wiki is atomic through knowledge_save.",
      z
        .object({
          id,
          expectedRevision: z.number().int().positive(),
          status: z.enum(["proposed", "deferred", "dismissed", "merged"]),
          nodeId: id.optional(),
          reconsiderAt: z.number().optional(),
        })
        .strict(),
      true,
      async (input) => {
        const fence =
          reconciliation?.fence(
            input.status === "merged"
              ? ["pages", `candidate:${input.id}`]
              : [`candidate:${input.id}`],
          ) ?? runFence;
        const result = await service.deps.writeGate["knowledge.settleCandidate"](
          input,
          service.deps.clock(),
          fence,
          context.sourceFence?.entries(),
        );
        checkCandidateResult(result.id);
        return reconciliation && fence
          ? reconciliation.accept(result, fence, [`candidate:${result.id}`])
          : result;
      },
      (input) => input.status,
    ),
    tool(
      "knowledge_links",
      "Read organizational links around a synthesis node. These links are distinct from evidence dependencies in claim refs.",
      z.object({ id }).strict(),
      false,
      (input) =>
        service.taskNodeHidden(input.id)
          ? []
          : listKnowledgeLinks(service.deps.db, input.id).filter(
              (link) => !service.taskNodeHidden(link.fromId) && !service.taskNodeHidden(link.toId),
            ),
      (input) => nodeTitle(input.id),
    ),
    tool(
      "knowledge_link",
      service.tasksEnabled()
        ? "Organize context and outcomes. belongs_to_project connects a node to its project wiki; part_of connects subloops to loops or pages to parent pages. These are navigation links and do not imply evidential support. Actual hierarchy changes schedule review of affected wiki/root pages. After changing hierarchy during maintenance, call knowledge_next_frontier before saving an affected page so its topology input is current. Change operational blocking through open_loop_update."
        : "Organize pages: belongs_to_project connects a node to its project wiki; part_of connects child pages to parent pages. These are navigation links, not evidential support. Hierarchy changes schedule wiki/root review; refresh knowledge_next_frontier before saving a page whose topology changed.",
      z
        .object({
          fromId: id,
          toId: id,
          kind: z.enum([
            "related_to",
            "belongs_to_project",
            "part_of",
            "supersedes",
            "duplicate_of",
          ]),
          fromRevision: z.number().int().positive(),
          toRevision: z.number().int().positive(),
          remove: z.boolean().optional(),
        })
        .strict(),
      true,
      (input) => {
        if (service.taskNodeHidden(input.fromId) || service.taskNodeHidden(input.toId))
          throw new KnowledgeStorageError("reference_invalid", "Knowledge node unavailable");
        return service.deps.writeGate["knowledge.link"](input, runFence, service.deps.clock());
      },
      (input) => [nodeTitle(input.fromId), nodeTitle(input.toId)].filter(Boolean).join(" → "),
    ),
    tool(
      "knowledge_fetch",
      "Read a synthesis node. A complete fetch records exact whole-node and returned claim versions for knowledge_save support; it does not read their original source evidence. Set editing=true only to repair its tagged claims; normal reading strips tags. Its metadata and claims hold exactly the fields knowledge_save accepts on node.metadata and node.claims; references, verification and review state are under readOnly and are never sent back. When jsonPart appears, concatenate the parts in order. Repeat with the same id and editing mode and cursor=nextCursor until null. A partial read grants no editing rights." +
        (maintenance
          ? " After a complete paged edit read you may get alreadyRead instead of the same page. With editing:true use focusClaimId for an exact tagged tree or replay:true for all parts."
          : ""),
      z
        .object({
          id,
          editing: z.boolean().default(false),
          cursor: z.string().uuid().optional(),
          ...(maintenance ? { replay: z.boolean().optional(), focusClaimId: id.optional() } : {}),
        })
        .strict(),
      false,
      (input, { structuredReadDelivery: delivery, timeZone }) => {
        const { snapshot, node } = service.deps.db.transaction(() => {
          const snapshot = input.editing ? service.editingSnapshot(input.id) : null;
          return {
            snapshot,
            node: input.editing ? snapshot?.node : service.fetch(input.id, false),
          };
        })();
        if (!node) return null;
        if (
          maintenance &&
          snapshot &&
          delivery &&
          Number.isFinite(delivery.maxCharacters) &&
          !input.cursor &&
          !input.replay &&
          !readPages.hasEditingPrefix(node.id)
        ) {
          const scope = readScope();
          if (
            (node.kind !== "wiki" || publicationReads.hasWikiRead(node.id, node.revision)) &&
            dependencyReceipts.matchesPagedEditing(snapshot, scope) &&
            stillCurrent({ id: node.id }, dependencyReceipts.editingRead(node.id), scope)
          ) {
            const reminder = editingReminder(
              node,
              typeof input.focusClaimId === "string" ? input.focusClaimId : undefined,
              delivery.maxCharacters,
              timeZone,
            );
            if (reminder) return reminder;
          }
        }
        return readPages.read(
          knowledgeNodeView(node),
          input.editing,
          input.cursor,
          delivery,
          readScope,
          (pagedAudience, firstOffer) => {
            placementReads?.readNode(() => node);
            publicationReads.nodeRead(node);
            dependencyReceipts.rememberNode(node);
            if (!snapshot) return;
            dependencyReceipts.rememberEditing(snapshot, pagedAudience);
            if (
              context.engine &&
              context.batchId &&
              firstOffer &&
              firstOffer === frontierEditing.offerToken(node.id)
            )
              frontierEditing.editing(snapshot, (fingerprint) => {
                context.engine!.preflightSaveNode(
                  context.batchId!,
                  context.runId,
                  input.id,
                  fingerprint,
                );
              });
          },
          timeZone,
          snapshot && maintenance ? frontierEditing.offerToken(node.id) : undefined,
        );
      },
      (input) => nodeTitle(input.id),
    ),
    tool(
      "knowledge_list",
      "List a compact directory of synthesis nodes. Page with afterId set to the last ID. Use knowledge_fetch for the selected page or mode=full for full rows." +
        (context.batchId
          ? " Use mode=inventory for the first wiki directory and candidate reads together (limit per list). Follow nextPage with kind=wiki in directory mode and candidates.nextCursor with knowledge_candidates, each as afterId."
          : ""),
      z
        .object({
          kind: listKinds.optional(),
          mode: z.enum(listModes).default("directory"),
          afterId: id.optional(),
          limit: z.number().int().min(1).max(100).default(30),
        })
        .strict(),
      false,
      (input, { structuredReadDelivery: delivery, timeZone }) => {
        if (input.mode === "inventory") {
          if (input.afterId !== undefined || (input.kind !== undefined && input.kind !== "wiki"))
            throw new KnowledgeStorageError(
              "claim_invalid",
              "Inventory starts at the first wiki page. Use directory mode or knowledge_candidates to continue.",
            );
          return inventory(
            () => {
              const pages = service.directory({ kind: "wiki", limit: input.limit });
              const candidates = readCandidates({ limit: input.limit });
              const max = Math.min(
                service.deps.getSettings().knowledge.maxFrontierChars,
                delivery?.maxCharacters ?? Infinity,
              );
              return fitWikiInventory(pages, candidates, input.limit, max, timeZone);
            },
            placementReads,
            ({ pages, candidates }) => [
              "pages",
              "wikiPages",
              "candidates",
              ...pages.map((page) => `node:${page.id}`),
              ...candidates.items.map((candidate) => `candidate:${candidate.id}`),
            ],
            ({ candidates }) => {
              publicationReads.library();
              publicationReads.candidatesRead(
                candidates.items.map((candidate) => candidate.id),
                true,
              );
            },
            delivery,
          );
        }
        const initial =
          (input.kind === undefined || input.kind === "wiki") && input.afterId === undefined;
        return inventory(
          () => (input.mode === "full" ? service.list(input) : service.directory(input)),
          placementReads,
          (nodes) => [
            ...(initial ? ["pages"] : []),
            ...(initial && input.kind === "wiki" ? ["wikiPages"] : []),
            ...nodes.filter((node) => node.kind === "wiki").map((node) => `node:${node.id}`),
          ],
          () => {
            if (initial) publicationReads.library();
          },
          delivery,
        );
      },
      (input) => (input.kind ? input.kind.replace(/_/g, " ") : ""),
    ),
    tool(
      "knowledge_reference",
      'Read one version with {"ref":"source:<documentId>"} or up to 16 with {"ref":["source:<documentId>","wiki:<pageId>#claim:<claimId>"]}. Use exact IDs. Retry deferredRefs in another batch and oversized items singly. For text ranges or jsonPart, join parts in order. Repeat with the same ref and cursor=nextCursor until null. Only fully delivered references grant read receipts. ' +
        (service.tasksEnabled()
          ? "For a fetched document use source:<documentId>, not doc: or document:. Optional selectors: source:<documentId>#evidence:<evidenceId>, wiki:<pageId>#claim:<claimId> (also loop or annotation claims), or loop:<loopId>#field:<fieldName>. knowledge_save retains this exact read revision for the current run, so you can omit its inputVersions entry. Explicit version overrides remain supported and are never silently refreshed. Scoped owner synthesis tools still require explicit versions. " +
            LOOP_FIELD_REFERENCE_GUIDANCE
          : "For exact evidence use source:<documentId>#evidence:<evidenceId>. For annotation claims use annotation:<annotationId>#claim:<claimId>. knowledge_save retains this exact read revision for the current run. Explicit version overrides remain authoritative. Reading a wiki does not read its original sources."),
      referenceArgs,
      false,
      ({ ref, cursor }, { structuredReadDelivery: delivery, timeZone }) => {
        if (Array.isArray(ref)) {
          const audience = delivery && readScope();
          const batch = service.deps.db.transaction(() =>
            readKnowledgeReferenceBatch(
              ref,
              (value) => referenceProofFeedback(service.reference(value)),
              { maxCharacters: delivery?.maxCharacters, timeZone },
            ),
          )();
          const remember = () => {
            if (delivery && audience !== readScope()) return;
            for (const item of batch.items)
              if (item.ok) dependencyReceipts.rememberReference(item.value);
          };
          if (delivery) delivery.stage(batch, remember);
          else remember();
          return batch;
        }
        const result = service.deps.db.transaction(() =>
          referenceProofFeedback(service.reference(ref)),
        )();
        const revision = result.revision;
        return readPages.read(
          result,
          false,
          cursor,
          delivery,
          readScope,
          () => dependencyReceipts.rememberReference({ ref, revision }),
          timeZone,
        );
      },
      ({ ref }) => (Array.isArray(ref) ? `${ref.length} references` : "1 reference"),
      referenceUsage,
    ),
    tool(
      "knowledge_history",
      "Read privacy-fenced historical synthesis context, never current proof. List bounded meaningful revision summaries with {id,beforeRevision?,limit?}: newest snapshot, content/title edits and oldest retained baseline, skipping verification-only repeats. removedClaimCount reports actual prior claim IDs lost, including legacy replacements; declaredRemovalIntentCount is separate. Follow nextBeforeRevision to locate earlier useful context; read a selected snapshot with {id,revision,offset?} and follow nextOffset to reassemble all chunks. Consult history when a wiki review finds missing context or destructive prior changes. Reconcile historical claims with current sources and later developments before restoring warranted knowledge; history does not grant mutation authority or current evidence versions.",
      z.union([
        z
          .object({
            id,
            beforeRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
            limit: z.number().int().min(1).max(5).optional(),
          })
          .strict(),
        z
          .object({
            id,
            revision: z
              .number()
              .int()
              .positive()
              .max(Number.MAX_SAFE_INTEGER - 1),
            offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
          })
          .strict(),
      ]),
      false,
      (input) => service.history(input),
      (input) => nodeTitle(input.id),
    ),
    tool(
      "knowledge_evidence",
      "Register an exact source quote against the contentHash actually read (returned by knowledge_reference or the source frontier). Copy a contiguous passage exactly, including line breaks. If repeated, specify start (zero-based UTF-16 offset) or select a longer unique passage. Registration is optional: the already-read whole source:<documentId> can be cited directly. Do not substitute the semantic revision/sourceRevision: it also versions title and dates. Returns a stable addressable evidence reference and records its exact version for knowledge_save in this run; explicit inputVersions overrides remain authoritative. This reference supplies only the quoted text: surrounding author, date and other document context are not implicitly included. If a claim needs that context, quote a sufficient contextual span or cite the already-read whole source as support as well. Headings inside claim tags must also be supported.",
      z
        .object({
          documentId: id,
          contentHash: z.string().min(1),
          quote: z.string().min(1).max(32000),
          start: z.number().int().nonnegative().optional(),
        })
        .strict(),
      true,
      async (input) => {
        const result = await service.evidence(input, runFence);
        // Registration returns the exact quote and its committed version. This
        // observes only that selected reference, never the whole source.
        dependencyReceipts.rememberReference(result);
        return result;
      },
      (input) => summaryExcerpt(input.quote),
    ),
    tool(
      "knowledge_propose_page",
      "First call " +
        (context.batchId ? 'knowledge_list({mode:"inventory"}) or both ' : "") +
        'knowledge_list({kind:"wiki"}) and knowledge_candidates({}) without status or afterId filters; follow pagination when needed to inspect relevant scopes. After a revision_conflict, repeat both initial reads and retry if the proposed scope is still useful. Otherwise retain or defer an existing candidate with knowledge_candidate_decide, or record an offered organization cohort as deferred/no_page using knowledge_organization_complete and its supported reasonCode; a failed proposal is not publication or a no-page judgment. Propose a reusable page with a stable identity key, distinct scope and evidence versions keyed by bare document IDs (not source: references). Prefer extending existing context; a document alone does not require its own wiki.',
      z
        .object({
          identityKey: z.string().min(1).max(500),
          title: z.string().min(1).max(1000),
          scope: z.string().min(1).max(8000),
          evidenceVersions: z
            .record(
              z
                .string()
                .describe(
                  'Bare documentId returned by a source read; not a "source:<documentId>" reference.',
                ),
              z
                .string()
                .describe(
                  "Exact observed source revision; never substitute a body hash or guess a version.",
                ),
            )
            .describe(
              "Map bare document IDs to their exact observed source revisions. This key shape differs from knowledge_save inputVersions, which uses reference strings.",
            ),
        })
        .strict(),
      true,
      async (input, _invocation, record) => {
        assertKnowledgeCandidateEvidenceIds(Object.keys(input.evidenceVersions));
        const expectedInventoryRevision = publicationReads.assertInspected();
        const fence = runFence;
        const id = `candidate_${randomUUID()}`;
        const result = await service.deps.writeGate["knowledge.proposeCandidate"](
          { id, ...input, expectedInventoryRevision },
          service.deps.clock(),
          fence,
          context.sourceFence?.entries(),
        );
        checkCandidateResult(result.id);
        publicationReads.acceptProposal(result.id, result.creationInventoryRevision);
        // A matching identity returns the existing candidate without writing.
        if (result.id === id) record?.(result.evidenceIds);
        return reconciliation && fence
          ? reconciliation.accept(result, fence, [`candidate:${result.id}`])
          : result;
      },
      (input) => input.title,
    ),
    tool(
      "knowledge_save",
      [
        "Create a synthesis page or replace a full one. To change part of an existing wiki or root page, use knowledge_edit. Keep claim spans and stable IDs. Explain omissions in node.claimRemovals. reviewedClaimIds reports review and does not authorize removal.",
        'Every nonblank synthesis text span must be covered by tags. Nest <claim id="..." refs="..."> spans as needed. Inside tags use ordinary ## Heading without an extra opening angle bracket. For unsupported text use refs="" and epistemicStatus=unsupported, preserving modality such as question, proposal or recommendation. The verifier checks entailment separately. Never invent evidence or verification.',
        "Prefer extending existing pages. New wikis need a reconciled candidate, top-level creationAssessment and claim support from at least two distinct current documents. Use an annotation or unpublished candidate for one document.",
        "On owned nodes preserve canonical node.ownerId. If omitted, only this run's complete editing read of the same id, kind and expectedRevision can supply it. Never infer it. Explicit null or another owner fails.",
        "Fetch cited originals separately. Retaining unchanged claim versions grants no review credit. In maintenance match the offered frontier. Before revising an existing wiki, read knowledge_fetch({id:targetId,editing:true}) at node.expectedRevision. Neither the embedded frontier node nor an explicit inputFingerprint replaces this target read.",
        "Retention of review=true person annotations is assessed against the whole current profile. First read annotation_search({personId}) through every nextCursor. After refusal, correct, consolidate or retract with canonical person tools before saving. Ordinary proof refresh skips this editorial review.",
        "For an offered canonical owner, operational mutations must succeed BEFORE this terminal save, including state, deadline, retirement, and ledger changes. Saving settles offered claims and can end mutation authority. If a required canonical action is refused or incomplete, reread and reconcile before saving. After changes, use knowledge_next_frontier and knowledge_fetch(editing=true) to refresh the retained owner, input versions and fingerprint. For retired or removed owners follow the new frontier.",
        "Name wikis by subject. New or changed titles repeating a cited document title are refused, as are further date-named sections on mostly date-named pages.",
        `Root is the compact overview. Limit ${service.deps.getSettings().knowledge.rootMaxChars} characters including markup.`,
        claimGuidance,
      ].join(" "),
      maintenance ? z.preprocess(groupWriteFields(saveArgs.shape.node.shape), saveArgs) : saveArgs,
      true,
      saveAndLog,
      (input) => input.node.title,
    ),
    tool(
      "knowledge_edit",
      [
        "Change part of a wiki or root page. Update the current state in place. Adding another date-named section to a mostly date-named page is refused. Use knowledge_save only to create a page or to restructure most of it.",
        "First read knowledge_fetch({id,editing:true}). For one claim prefer replace_claim with its claimId and the complete claim in markdown, including both tags, refs and retained nested claims. Use replace_section or delete_section for whole sections, insert_section for a new tagged section, replace_text for one exact passage. A missing or ambiguous target or a section boundary inside a claim fails without saving. Check the returned headings or occurrence count.",
        "Every knowledge_save check applies to the result. Give node.claimRemovals for dropped claims, node.navigationRemovals for dropped root links and knowledge_reference reads or node.inputVersions for every ref in a changed top-level claim tree, including reused refs in parents and siblings. Untouched trees keep their versions. Maintenance uses the same frontier, fingerprint and review fields.",
        "Success returns revision and changed sections without the page. Fetch again with editing:true before further edits. A refusal saves nothing. Retry without fetching only if the error confirms the editing read is still current.",
        claimGuidance,
      ].join(" "),
      maintenance ? z.preprocess(groupWriteFields(editArgs.shape.node.shape), editArgs) : editArgs,
      true,
      editWiki,
      (input) => nodeTitle(input.node.id),
    ),
    tool(
      "knowledge_retire",
      "Retire an existing wiki page as a deliberate, reviewed decision, when its subject no longer warrants a page: for example most of its claims lost their only support because their sources were deleted, or another page now covers it. Prefer repair when the page is still useful: rewrite claims against current evidence, or drop individual unsupported claims with node.claimRemovals through knowledge_edit. First read knowledge_fetch({id, editing:true}); pass that expectedRevision and a specific reason, which is kept on the retired revision. The page stays on record as withdrawn with its history, but leaves search, the page directory and maintenance and can no longer be cited or edited; pages that read it are marked for review. The root page is never retired.",
      z
        .object({
          id,
          expectedRevision: z.number().int().positive(),
          reason: z.string().trim().min(1).max(WIKI_RETIREMENT_REASON_MAX),
        })
        .strict(),
      true,
      retireWiki,
      (input) => nodeTitle(input.id),
    ),
  ];
  if (context.engine && context.batchId) {
    const engine = context.engine;
    let lookedForUpdate = false;
    let lookedForPrior = false;
    const batchId = context.batchId;
    const sourceReviews = service.deps.log.child("source-review");
    const temporalContext = async (documentId: string, present = true) => {
      service.reference(`source:${documentId}`);
      const excluded = context.sourceFence?.entries();
      const entries = listTemporalAnnotationsAwaitingRefile(
        service.deps.db,
        documentId,
        11,
        context.runId,
        excluded,
      );
      const invalidated = entries.slice(0, 10);
      const ungrounded = listUngroundedTemporalAnnotationsForDoc(
        service.deps.db,
        documentId,
        10,
        excluded,
      );
      if (present && invalidated.length && context.markTemporalPresented)
        await context.markTemporalPresented(
          invalidated.map((entry) => entry.id),
          context.runId,
        );
      return {
        invalidated,
        hasMoreInvalidated: entries.length > 10,
        ungrounded,
      };
    };
    tools.push(
      tool(
        "knowledge_maintenance_inputs",
        "Read a bounded page of input versions for an offered maintenance item, including newly discovered evidence that may not yet appear in its claims. If inputReview is present the editing read and inputReview.remaining already list all inputs. Otherwise when inputVersionsOmitted=true call with the offered id, following nextAfter until absent. Read each input page once per offered inputFingerprint; on a conflict or changed fingerprint refresh the frontier and restart pagination. Inspect newly selected evidence even if uncited. Do not repeatedly page or transcribe unchanged dependency hashes: knowledge_save can preserve versions from an actual editing read. Fetch supporting content for new or revised assertions. These inputs are context to inspect, not automatically supporting evidence.",
        z
          .object({
            id,
            after: z.string().max(1024).optional(),
            limit: z.number().int().min(1).max(MAINTENANCE_INPUT_PAGE_SIZE).optional(),
          })
          .strict(),
        false,
        (input) =>
          engine.maintenanceInputs(batchId, context.runId, input.id, input.after, input.limit),
      ),
      tool(
        "knowledge_temporal_context",
        "Read the next page of time-index entries invalidated by this source change. Account for each: re-file only facts still supported by current evidence, or explain why they no longer hold. Repeat while hasMoreInvalidated=true. Ungrounded live entries require evidence review too.",
        z.object({ documentId: id }).strict(),
        true,
        (input) => temporalContext(input.documentId),
      ),
    );
    tools.push(
      tool(
        "knowledge_next_frontier",
        "Call with {} only: this tool is already bound to the current run and batch. Read the next bounded maintenance frontier. Copy offered IDs verbatim. Omit inputFingerprint on ordinary source completions. Copy any required fingerprints verbatim; request a fresh frontier if the offer or page changed. Follow fetchRequired to retrieve complete nodes or sources; when inputVersionsOmitted, use inputReview.remaining or page knowledge_maintenance_inputs if absent. Read actual evidence separately. If source.contentTruncated is true, fetch the complete source before synthesizing claims. If temporal.contextOmitted is true, call knowledge_temporal_context before completing the source. Process the offers before asking for more work. Only done=true signals completion.",
        z.object({}).strict(),
        true,
        async (_input, { abortSignal: _signal, structuredReadDelivery: delivery }) => {
          const offerScope = engine.offerScope();
          const requestedScope = readScope();
          const unpresented = new Map<string, string>();
          const next = await engine.next(batchId, context.runId, { unpresented });
          // The outer source-read guard adds progress after temporal decoration.
          // Fit the whole envelope here, before presenting any temporal entries,
          // so a large offer can still become a fetchable descriptor.
          const limit =
            Math.min(
              service.deps.getSettings().knowledge.maxFrontierChars,
              delivery?.maxCharacters ?? Infinity,
            ) -
            next.items.filter((item) => item.source).length * SOURCE_READ_PROGRESS_CHARS;
          const frontier = fitCandidateDecisions(next, limit);
          const items: Array<
            KnowledgeFrontierView["items"][number] & {
              temporal?: Awaited<ReturnType<typeof temporalContext>> & { contextOmitted?: boolean };
            }
          > = [];
          const responseSize = (nextItems: unknown[], compareSources?: string[][]) =>
            JSON.stringify({
              kind: "structured",
              resultType: "knowledge_next_frontier",
              data: { ...frontier, items: nextItems, compareSources },
            }).length;
          const fits = (item: unknown) => responseSize([...items, item]) <= limit;
          for (const item of frontier.items) {
            if (!item.source) {
              const fitted = fitKnowledgeFrontierItem(
                item,
                limit - responseSize(items) - 1,
                items.length === 0,
              );
              if (!fitted) break;
              items.push(fitted);
              continue;
            }
            const temporal = await temporalContext(item.source.id, false);
            const decorated = { ...item, temporal };
            if (fits(decorated)) {
              if (temporal.invalidated.length && context.markTemporalPresented)
                await context.markTemporalPresented(
                  temporal.invalidated.map((entry) => entry.id),
                  context.runId,
                );
              items.push(decorated);
              continue;
            }
            const omitted = {
              invalidated: [],
              hasMoreInvalidated: temporal.invalidated.length > 0 || temporal.hasMoreInvalidated,
              ungrounded: [],
              contextOmitted: true,
            };
            let compact = { ...item, temporal: omitted };
            if (!fits(compact)) {
              if (items.length) break;
              const descriptor = fitKnowledgeFrontierItem(
                item,
                limit - responseSize([]) - JSON.stringify(omitted).length - 20,
                true,
              );
              if (!descriptor)
                throw new Error("Knowledge frontier descriptor exceeds context budget");
              compact = { ...descriptor, temporal: omitted };
            }
            if (!fits(compact))
              throw new Error("Knowledge frontier descriptor exceeds context budget");
            items.push(compact);
          }
          // Temporal context may shorten the last excerpt or displace an
          // entire item. Only compare text in this response. Hints never
          // take space away from the original evidence.
          // review marks an explicit recheck. A false flag on new evidence
          // can be mistaken for an instruction to skip the initial review.
          // Keep rechecks and all synthesis node flags intact.
          for (const item of items) if (item.source && item.review === false) delete item.review;
          const data = { ...frontier, items };
          const records = items.flatMap((item) => (item.source ? [item.source] : []));
          const compareSources = records.length < 2 ? [] : evidencePairs(records);
          let packet = guideFrontier(
            compareSources.length && responseSize(items, compareSources) <= limit
              ? { ...data, compareSources }
              : data,
            limit,
            builtWithTasks && service.tasksEnabled(),
          );
          // A screened reply may already be waiting when we first pay to
          // read its subject. Offer a pointer in unused space. The worker
          // never schedules a review and the hint earns no read receipt.
          let decorate: (() => typeof packet) | undefined;
          let earlier: (() => typeof packet) | undefined;
          if (
            records.length &&
            !packet.done &&
            !packet.interrupted &&
            requestedScope === readScope()
          ) {
            const parents = lookedForUpdate ? [] : comparisonParents(records);
            const originals = lookedForPrior ? [] : comparisonOriginals(packet);
            if (parents.length || originals.length) {
              const excluded = [
                ...(context.sourceFence?.entries() ?? service.deps.getSettings().excludedSources),
              ];
              const tasks = builtWithTasks && service.tasksEnabled();
              // Reserve before awaiting, including for overlapping tool calls.
              // A packet without a keyed subject leaves the later-reply check
              // available for the first packet with one.
              if (parents.length) lookedForUpdate = true;
              if (originals.length) lookedForPrior = true;
              try {
                const choice = await knowledgeSelectionReads(
                  engine.deps,
                ).knowledgeFrontierComparison({
                  parents,
                  originals,
                  excluded,
                  tasks,
                  now: service.deps.clock(),
                });
                const pair = choice?.pair;
                const lead = choice?.lead;
                if (pair)
                  decorate = () =>
                    laterEvidenceCurrent(service.deps.db, pair, excluded, tasks)
                      ? withLaterEvidence(packet, pair, limit)
                      : packet;
                if (lead)
                  earlier = () =>
                    withEarlierFact(
                      service.deps.db,
                      packet,
                      lead,
                      excluded,
                      tasks,
                      service.deps.clock(),
                      limit,
                    );
              } catch {
                _signal?.throwIfAborted();
                service.deps.log.warn("Optional comparison unavailable for knowledge frontier");
              }
            }
          }
          const checkPresentation = () => {
            _signal?.throwIfAborted();
            if (requestedScope !== readScope())
              throw new KnowledgeStorageError(
                "revision_conflict",
                "Maintenance scope changed. Fetch the current frontier.",
              );
          };
          // Finish asynchronous selection before counting visible items.
          // Recheck scope and the optional hint after the writer returns.
          checkPresentation();
          if (unpresented.size) {
            await engine.countOffers(batchId, context.runId, items, unpresented, offerScope);
            checkPresentation();
          }
          if (decorate) {
            try {
              packet = decorate();
            } catch {
              service.deps.log.warn("Optional comparison unavailable for knowledge frontier");
            }
          }
          packet = withReplyComparison(
            service.deps.db,
            packet,
            context.sourceFence?.entries() ?? service.deps.getSettings().excludedSources,
            limit,
          );
          packet = withWikiInputReview(packet, limit, (item) =>
            engine.inputReview(batchId, context.runId, item),
          );
          // Resolve the one selected fact against current proof and access
          // after counting offers. Let every other decoration fit first.
          if (earlier) {
            try {
              packet = earlier();
            } catch {
              service.deps.log.warn("Earlier wiki comparison unavailable for knowledge frontier");
            }
          }
          frontierEditing.offered(
            items,
            delivery ? (commit) => delivery.stage(packet, commit) : undefined,
          );
          return packet;
        },
      ),
    );
    tools.push(
      tool(
        "knowledge_organization_complete",
        "Record the joint organization outcome only after all offered sources and synthesis repairs are settled. Copy organization.id and inputFingerprint from knowledge_next_frontier. organized requires the actual wiki target IDs and targetVersions you read, created or updated, with a supports path to this evidence; Use an outcome-compatible reasonCode: organized uses new_context_published, existing_context_updated or already_organized; no_page uses insufficient_shared_context or insufficient_evidence; deferred uses awaiting_more_evidence or insufficient_evidence. Explain richer reasoning in the normal run transcript, not this durable ledger. This does not create dependencies or certify claims. Then call knowledge_next_frontier until done=true.",
        z
          .object({
            id,
            inputFingerprint: z.string().min(1),
            outcome: z.enum(["organized", "no_page", "deferred"]),
            reasonCode: z.enum(ORGANIZATION_REASON_CODES),
            targetIds: z.array(id).max(32).optional(),
            targetVersions: z.record(z.string(), z.number().int().positive()).optional(),
          })
          .strict(),
        true,
        (input) =>
          service.deps.writeGate["knowledge.completeOrganization"](
            {
              ...input,
              batchId,
              runId: context.runId,
              excludedSources: service.deps.getSettings().excludedSources,
              retrievalBoundary: context.incompleteRetrievalBoundary?.(),
              retryAt:
                service.deps.clock() +
                (input.outcome === "deferred"
                  ? Math.max(60000, service.deps.getSettings().knowledge.routineDelayMs)
                  : Math.max(60000, service.deps.getSettings().knowledge.maxReviewIntervalMs)),
            },
            service.deps.clock(),
          ),
      ),
    );
    tools.push(
      tool(
        "knowledge_discovery_complete",
        `Source frontier items only: sourceRead reports this run’s current-generation read progress. complete needs no reread; partial.nextOffset identifies the first unread UTF-16 offset for fetch_many; required needs a full read; unavailable requires refreshing the frontier. Deferred batch references are unread. Finish the presented source chunk before requesting more work. Read the complete source before recording considered coverage in any phase. Untruncated source offers count; truncated offers require a complete fetch_many read, whose pages combine, or a whole-source knowledge_reference at the same generation. After source_read_required, perform the named read and retry. After interpreting an offered source, reconcile existing ${service.tasksEnabled() ? "loops, annotations" : "annotations"} and pages; optionally propose a reusable page. A synthesis node is settled by knowledge_save, then knowledge_next_frontier; never complete a node or pair its fingerprint with a cited source ID. Copy the offered id including source: exactly. Omit inputFingerprint when sourceRead.omitFingerprint is true, including on a fresh unchanged offer after a complete reread. Include canonical owners needing prose repair as targets. Resolve unavailable targets. Refresh after conflicts. After settling the offered group, call knowledge_next_frontier({}) for remaining reviews or a joint decision. Only done=true ends the batch.`,
        z
          .object({
            review: z
              .enum(["use", "unchanged", "wait", "unrelated"])
              .optional()
              .describe(
                "After a complete read, use means you already recorded an action citing this source in this run, are naming an existing review target, or still owe its joint organization decision. It cannot save anything by itself. Use unchanged only for information already covered. An empty lookup alone cannot show that. Use wait for missing context or unrelated for noise. Neither schedules a retry.",
              ),
            id,
            inputFingerprint: z
              .string()
              .min(1)
              .optional()
              .describe(
                "Omit when sourceRead.omitFingerprint is true. Otherwise copy the exact current stamp. Explicit values must match.",
              ),
            targets: z
              .array(id)
              .max(32)
              .optional()
              .describe(
                "Only records needing review. targetsRequested counts routing requests. recordedAction means an accepted write or proposal named this source in this run. Neither proves support.",
              ),
            phases: z
              .array(z.enum(["interpretation", "organization", "conversion"]))
              .optional()
              .describe(
                "Phases actually reviewed in this call. Defaults to interpretation and organization; an explicit subset is valid only when the other required phases already have current coverage. Use [] only when the offered completionRequirements.requiredPhases is empty; the server rechecks current coverage before settlement. Review completionRequirements.requiredPhases before completing. Conversion is optional. Never attest an unreviewed phase.",
              ),
          })
          .strict(),
        true,
        async (input) => {
          if (!input.inputFingerprint)
            throw new KnowledgeStorageError(
              "revision_conflict",
              "Read the current frontier and provide the exact offered id and inputFingerprint.",
            );
          if (
            context.markTemporalPresented &&
            listTemporalAnnotationsAwaitingRefile(
              service.deps.db,
              input.id.startsWith("source:") ? input.id.slice(7) : input.id,
              1,
              context.runId,
              context.sourceFence?.entries(),
            ).length
          )
            throw new KnowledgeStorageError(
              "claim_invalid",
              "Read and account for remaining temporal casualties with knowledge_temporal_context before completing this source",
            );
          const outcome = await engine.completeSource(
            batchId,
            context.runId,
            input.id,
            input.inputFingerprint,
            false,
            input.phases,
            input.targets,
            context.incompleteRetrievalBoundary?.(),
          );
          if (outcome === "reroute")
            throw new KnowledgeStorageError(
              "revision_conflict",
              "Refresh knowledge_next_frontier before settling this source.",
            );
          // Measure adoption per call, including older clients that omit the
          // choice. Only the normal evidence and completion checks decide work.
          sourceReviews.info(
            `Source review label=${input.review ?? "omitted"} targets=${input.targets?.length ?? 0}`,
          );
          return {
            id: input.id,
            settled: true,
            reviewedPhases: [...new Set(input.phases ?? ["interpretation", "organization"])],
            targetsRequested: new Set(input.targets).size,
          };
        },
      ),
    );
  }
  if (context.scopedOwnersOnly) {
    const owners = [
      ["loop_synthesis_save", "loop"],
      ["doc_annotation_synthesis_save", "doc_annotation"],
      ["person_annotation_synthesis_save", "person_annotation"],
    ] as const;
    return guarded([
      ...tools.filter((entry) => !entry.mutates),
      ...owners
        .filter(([, kind]) => kind !== "loop" || service.tasksEnabled())
        .map(([name, kind]) =>
          tool(
            name,
            `Revise tagged claims on an existing canonical ${kind}. The ID must name the existing owner; read its current synthesis revision with knowledge_fetch and current evidence versions with knowledge_reference. This changes prose only, preserving operational fields. It cannot create wiki pages or change another artifact kind.`,
            proposal.omit({ kind: true, ownerId: true }),
            true,
            async (input, { abortSignal: signal }) => {
              if (kind === "loop" && !service.tasksEnabled())
                throw new KnowledgeStorageError("reference_invalid", "Knowledge node unavailable");
              const node = { ...input, kind, ownerId: input.id };
              assertKnowledgeSavePreflight(service.deps.db, node, runFence);
              const outcomeFence = await checkKnowledgeOutcome(
                service,
                context.checkRecord,
                node,
                signal,
                runFence,
                context.sourceFence,
              );
              return service.save(
                context.sourceFence ? { ...node, sourceFence: context.sourceFence } : node,
                undefined,
                runFence,
                outcomeFence,
              );
            },
          ),
        ),
    ]);
  }
  return guarded(tools);
}
