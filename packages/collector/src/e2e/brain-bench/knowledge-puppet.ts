// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A deterministic model policy for the real maintenance-tool protocol. No gateway state is mocked. */
import { z } from "zod";
import {
  call,
  emitNextPlanned,
  structuredData,
  type NextTurn,
  type PuppetPlan,
  type RunContext,
  type ToolStep,
} from "./puppet-plan.js";

const itemSchema = z
  .object({
    id: z.string(),
    inputFingerprint: z.string(),
    inputVersions: z.record(z.string(), z.union([z.string(), z.number()])),
    inputReview: z
      .object({
        unchangedSources: z.number().int().positive(),
        remaining: z.record(z.string(), z.union([z.string(), z.number()])),
      })
      .optional(),
    pendingClaimIds: z.array(z.string()).optional(),
    completionRequirements: z
      .object({
        requiredPhases: z.array(z.enum(["interpretation", "organization"])),
      })
      .optional(),
    depth: z.number(),
    fetchRequired: z.object({ id: z.string(), kind: z.string() }).passthrough().optional(),
    source: z
      .object({
        id: z.string(),
        title: z.string(),
        content: z.string(),
        contentHash: z.string(),
        sourceRevision: z.string().optional(),
        contentTruncated: z.boolean().optional(),
      })
      .optional(),
    node: z
      .object({
        id: z.string(),
        kind: z.string(),
        title: z.string(),
        markdown: z.string(),
        revision: z.number(),
        ownerId: z.string().nullable(),
        claims: z.array(z.unknown()).optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();
const organizationSchema = z.object({
  id: z.string(),
  inputFingerprint: z.string(),
  sourceIds: z.array(z.string()),
  subject: z.object({ loopRef: z.string() }).optional(),
  readyToComplete: z.boolean(),
});
const frontierSchema = z
  .object({
    batchId: z.string(),
    done: z.boolean(),
    items: z.array(itemSchema),
    organization: organizationSchema.optional(),
  })
  .passthrough();
export type PuppetKnowledgeItem = z.infer<typeof itemSchema>;
export interface KnowledgePuppetPolicy {
  organize?: (
    cohort: z.infer<typeof organizationSchema>,
    ctx: RunContext,
    steps: readonly ToolStep[],
  ) => PuppetPlan;
  organizationOutcome?: (
    cohort: z.infer<typeof organizationSchema>,
    steps: readonly ToolStep[],
  ) => {
    outcome: "organized" | "no_page" | "deferred";
    reasonCode:
      | "insufficient_shared_context"
      | "already_organized"
      | "insufficient_evidence"
      | "awaiting_more_evidence"
      | "new_context_published"
      | "existing_context_updated";
    targetIds?: string[];
    targetVersions?: Record<string, number>;
  };
  /** Script decisions from the actual source/node payload offered by the engine. */
  plan: (item: PuppetKnowledgeItem, ctx: RunContext, steps: readonly ToolStep[]) => PuppetPlan;
  /** Opt-in contention recovery: reacquire the real frontier and rebuild all
   * reads after a revision conflict or changed source review obligations.
   * Bounded per run; negative-path refusals
   * remain explicit and are never retried. */
  maxRevisionConflictRetries?: number;
  /** Explicit negative-path scenarios may continue after an exact canonical-tool refusal. */
  expectedRefusals?: (item: PuppetKnowledgeItem) => readonly { tool: string; code: string }[];
  /** A source may discover existing nodes that had no dependency edge when it arrived. */
  targets?: (item: PuppetKnowledgeItem, steps: readonly ToolStep[]) => string[];
  /**
   * Offered items the model leaves unfinished, as a model does with an input
   * it judges too large for this run. The puppet works the rest of the
   * frontier and ends its turn once only these remain.
   */
  leavePending?: (item: PuppetKnowledgeItem) => boolean;
}

const MAX_SOURCE_REREADS = 2;
/** The paging cursor of a one-document `fetch_many` result. */
const pageSchema = z.object({
  items: z.array(
    z.object({
      document: z
        .object({ contentRange: z.object({ nextOffset: z.number() }).partial().optional() })
        .optional(),
    }),
  ),
});
function isSourceReadRefusal(step: ToolStep): boolean {
  const result = step.result as { kind?: unknown; code?: unknown } | null;
  return result?.kind === "error" && result.code === "source_read_required";
}

export function knowledgePuppet(
  policy: KnowledgePuppetPolicy,
): (ctx: RunContext, steps: readonly ToolStep[]) => NextTurn | null {
  return (ctx, steps) => {
    if (ctx.flavour !== "synthesis.knowledge") return null;
    let frontierAt = -1;
    for (let i = steps.length - 1; i >= 0; i--)
      if (steps[i]!.name === "knowledge_next_frontier") {
        frontierAt = i;
        break;
      }
    if (frontierAt < 0) return { kind: "tool", name: "knowledge_next_frontier", args: {} };
    const parsed = frontierSchema.safeParse(structuredData(steps[frontierAt]!.result));
    const last = steps.at(-1);
    const isConflict = (step: ToolStep): boolean =>
      step.result !== null &&
      typeof step.result === "object" &&
      (step.result as { kind?: unknown }).kind === "error" &&
      (step.result as { code?: unknown }).code === "revision_conflict";
    const isSourceReviewConflict = (step: ToolStep): boolean => {
      const result = step.result as { kind?: unknown; code?: unknown; message?: unknown } | null;
      return (
        step.name === "knowledge_discovery_complete" &&
        result?.kind === "error" &&
        result.code === "claim_invalid" &&
        typeof result.message === "string" &&
        result.message.startsWith(
          "Source discovery is incomplete: organization still requires review.",
        )
      );
    };
    const expectedConflict =
      parsed.success &&
      last &&
      parsed.data.items.some((item) =>
        policy
          .expectedRefusals?.(item)
          .some(
            (expected) =>
              expected.tool === last.name &&
              expected.code === (last.result as { code?: unknown } | null)?.code,
          ),
      );
    // Publication may rearm organization after an all-covered source offer.
    // Reacquire current obligations without replaying interpretation writes.
    const sourceReviewChanged =
      parsed.success &&
      last &&
      isSourceReviewConflict(last) &&
      parsed.data.items.some(
        (item) =>
          item.source &&
          item.id === last.args?.id &&
          item.inputFingerprint === last.args?.inputFingerprint &&
          item.completionRequirements?.requiredPhases.length === 0,
      );
    if (
      last &&
      (isConflict(last) || sourceReviewChanged) &&
      policy.maxRevisionConflictRetries &&
      !expectedConflict
    ) {
      const conflicts = steps.filter(
        (step) => isConflict(step) || isSourceReviewConflict(step),
      ).length;
      if (conflicts <= policy.maxRevisionConflictRetries)
        return { kind: "tool", name: "knowledge_next_frontier", args: {} };
      return {
        kind: "final",
        text: "Maintenance frontier-conflict retry budget exhausted; preserve pending work.",
      };
    }
    if (!parsed.success)
      return {
        kind: "final",
        text: "Maintenance frontier failed validation; preserve the batch for retry.",
      };
    const frontier = parsed.data;
    if (frontier.done) return { kind: "final", text: "The engine reports this batch complete." };
    if (frontier.organization?.readyToComplete) {
      const since = steps.slice(frontierAt + 1);
      if (since.some((step) => step.name === "knowledge_organization_complete"))
        return { kind: "tool", name: "knowledge_next_frontier", args: {} };
      const plan = policy.organize?.(frontier.organization, ctx, since) ?? { calls: [] };
      const next = emitNextPlanned(plan, since, false);
      if (next.kind === "tool") return next;
      return {
        kind: "tool",
        name: "knowledge_organization_complete",
        args: {
          id: frontier.organization.id,
          inputFingerprint: frontier.organization.inputFingerprint,
          ...(policy.organizationOutcome?.(frontier.organization, since) ?? {
            outcome: "no_page",
            reasonCode: "insufficient_shared_context",
          }),
        },
      };
    }
    let after = frontierAt + 1;
    const left = frontier.items.filter((item) => policy.leavePending?.(item));
    for (const offeredItem of frontier.items) {
      if (left.includes(offeredItem)) continue;
      let item = offeredItem;
      // Publication can re-offer the SAME source generation solely for its
      // outstanding organization phase. Replaying interpretation mutations
      // would create fresh canonical owners for already-covered evidence.
      // Original joint-cohort members were likewise already interpreted.
      const cohortMember =
        !!item.source && !!frontier.organization?.sourceIds.includes(item.source.id);
      const skipSourceInterpretation =
        !!item.source &&
        (item.completionRequirements
          ? !item.completionRequirements.requiredPhases.includes("interpretation")
          : cohortMember);
      const since = steps.slice(after);
      const sourceCompletion = (): NextTurn => ({
        kind: "tool",
        name: "knowledge_discovery_complete",
        args: {
          id: item.id,
          inputFingerprint: item.inputFingerprint,
          targets: skipSourceInterpretation ? [] : (policy.targets?.(item, since) ?? []),
          ...(item.completionRequirements
            ? { phases: item.completionRequirements.requiredPhases }
            : {}),
        },
      });
      // The tool contract: a `source_read_required` refusal names the read to
      // perform before retrying. Read receipts are conservatively dropped on
      // any privacy erasure in the run, including the run's own loop delete.
      const readRefusals = item.source
        ? since.filter(
            (step) =>
              step.name === "knowledge_discovery_complete" &&
              step.args?.id === item.id &&
              isSourceReadRefusal(step),
          )
        : [];
      const rereading = readRefusals.length > 0 && readRefusals.length <= MAX_SOURCE_REREADS;
      const settledAt = since.findIndex((step) => {
        if (item.source)
          return (
            step.name === "knowledge_discovery_complete" &&
            step.args?.id === item.id &&
            step.args?.inputFingerprint === item.inputFingerprint &&
            !(rereading && isSourceReadRefusal(step))
          );
        // A retired page leaves the frontier; the next frontier settles it.
        if (step.name === "knowledge_retire")
          return (
            step.args?.id === item.id &&
            (step.result as { kind?: unknown } | null)?.kind === "structured"
          );
        const node = step.args?.node;
        const saved = z
          .object({ node: z.object({ id: z.string(), revision: z.number() }) })
          .safeParse(structuredData(step.result));
        const expectedRevision =
          node && typeof node === "object"
            ? (node as { expectedRevision?: unknown }).expectedRevision
            : undefined;
        const receiptSave =
          step.args?.inputFingerprint === undefined &&
          saved.success &&
          saved.data.node.id === item.id &&
          typeof expectedRevision === "number" &&
          saved.data.node.revision === expectedRevision + 1;
        return (
          (step.name === "knowledge_save" || step.name === "knowledge_edit") &&
          node !== null &&
          typeof node === "object" &&
          (node as { id?: unknown }).id === item.id &&
          (step.args?.inputFingerprint === item.inputFingerprint || receiptSave)
        );
      });
      if (
        (settledAt >= 0 ? since.slice(0, settledAt + 1) : since).some(
          (step) =>
            step.result === null ||
            (typeof step.result === "object" &&
              (step.result as { kind?: unknown }).kind === "error" &&
              !(
                rereading &&
                step.name === "knowledge_discovery_complete" &&
                isSourceReadRefusal(step)
              ) &&
              (((step.name === "knowledge_save" ||
                step.name === "knowledge_edit" ||
                step.name === "knowledge_retire") &&
                !item.source) ||
                step.name === "knowledge_discovery_complete" ||
                !policy
                  .expectedRefusals?.(item)
                  .some(
                    (expected) =>
                      expected.tool === step.name &&
                      expected.code === (step.result as { code?: unknown }).code,
                  ))),
        )
      )
        return {
          kind: "final",
          text: "A maintenance tool was refused or its result is missing; preserve pending work for retry.",
        };
      if (settledAt >= 0) {
        after += settledAt + 1;
        continue;
      }
      if (rereading && item.source) {
        const refusedAt = since.lastIndexOf(readRefusals.at(-1)!);
        // Reread the whole source, following each page's nextOffset to its end.
        const lastPage = since
          .slice(refusedAt + 1)
          .filter(
            (step) =>
              step.name === "fetch_many" &&
              (step.args?.documents as Array<{ documentId?: unknown }> | undefined)?.[0]
                ?.documentId === item.source!.id &&
              (step.result as { kind?: unknown } | null)?.kind === "document.batch",
          )
          .at(-1);
        const nextOffset = lastPage
          ? pageSchema.safeParse(lastPage.result).data?.items[0]?.document?.contentRange?.nextOffset
          : undefined;
        if (!lastPage || nextOffset !== undefined)
          return {
            kind: "tool",
            name: "fetch_many",
            args: {
              documents: [
                {
                  documentId: item.source.id,
                  ...(nextOffset !== undefined ? { contentOffset: nextOffset } : {}),
                },
              ],
            },
          };
        return sourceCompletion();
      }
      if (item.fetchRequired?.kind === "source" && item.source) {
        const ref = `source:${item.source.id}`;
        const fetched = [...since]
          .reverse()
          .find((step) => step.name === "knowledge_reference" && step.args?.ref === ref);
        if (!fetched) return { kind: "tool", name: "knowledge_reference", args: { ref } };
        const view = z
          .object({ text: z.string(), revision: z.union([z.string(), z.number()]) })
          .safeParse(structuredData(fetched.result));
        if (
          !view.success ||
          view.data.revision !== (item.source.sourceRevision ?? item.source.contentHash)
        )
          return {
            kind: "final",
            text: "Source changed during required fetch; preserve pending work.",
          };
        item = { ...item, source: { ...item.source, content: view.data.text } };
      }
      if (
        (item.fetchRequired && item.fetchRequired.kind !== "source") ||
        item.node?.kind === "wiki"
      ) {
        const fetched = [...since]
          .reverse()
          .find(
            (step) =>
              step.name === "knowledge_fetch" &&
              step.args?.id === item.id &&
              step.args?.editing === true,
          );
        if (!fetched)
          return { kind: "tool", name: "knowledge_fetch", args: { id: item.id, editing: true } };
        const node = itemSchema.shape.node.safeParse(structuredData(fetched.result));
        if (!node.success || !node.data)
          return { kind: "final", text: "Required synthesis fetch failed; preserve pending work." };
        item = { ...item, node: node.data };
      }
      if (item.fetchRequired?.kind === "root" && !item.orientation) {
        const listed = [...since].reverse().find((step) => step.name === "knowledge_list");
        if (!listed)
          return { kind: "tool", name: "knowledge_list", args: { kind: "wiki", limit: 30 } };
        const orientation = z.array(z.unknown()).safeParse(structuredData(listed.result));
        if (!orientation.success)
          return { kind: "final", text: "Root orientation unavailable; preserve pending work." };
        item = { ...item, orientation: orientation.data };
      }
      // Skipping repeated interpretation never bypasses the current-source read.
      const plan = skipSourceInterpretation
        ? {
            calls: item.source?.contentTruncated
              ? [call("fetch_many", { documents: [{ documentId: item.source.id }] })]
              : [],
          }
        : policy.plan(item, ctx, steps);
      const planSteps = item.fetchRequired
        ? since.filter(
            (step) =>
              !(
                step.name === "knowledge_fetch" &&
                step.args?.id === item.id &&
                step.args?.editing === true
              ),
          )
        : since;
      const next = emitNextPlanned(plan, planSteps, false);
      if (next.kind === "tool") {
        if (
          (next.name === "knowledge_save" || next.name === "knowledge_edit") &&
          item.node &&
          next.args.reviewedClaimIds === undefined &&
          typeof next.args.node === "object" &&
          next.args.node !== null &&
          (next.args.node as { id?: unknown }).id === item.id
        ) {
          // These policies synthesize the entire offered page. A partial-review
          // scenario names its exact subset explicitly, including an empty set.
          return { ...next, args: { ...next.args, reviewedClaimIds: item.pendingClaimIds ?? [] } };
        }
        return next;
      }
      if (item.source) return sourceCompletion();
      return {
        kind: "final",
        text: `Scripted synthesis plan did not save offered node ${item.id}; preserve unfinished maintenance.`,
      };
    }
    if (left.length && left.length === frontier.items.length)
      return {
        kind: "final",
        text: "Left the remaining offered inputs pending for a later run.",
      };
    return { kind: "tool", name: "knowledge_next_frontier", args: {} };
  };
}
