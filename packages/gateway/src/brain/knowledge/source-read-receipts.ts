// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { decisionPayloadErasureGeneration } from "../decision-payload.js";
import { knowledgeSourceRevisionSql, readKnowledgeSourceRevision } from "./source-revision.js";
import {
  missingSourceAction,
  needsRecordedAction,
  trackSourceUse,
  sourceActionReceipt,
  type SourceReadProof,
  type SourceOffer,
} from "./source-use.js";
import { groupSourceReviews } from "./source-review-group.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import { knowledgeHash } from "./storage-validation.js";
import type { BrainSourceFence } from "../source-exclusion.js";
import type { ToolContext, ToolHandle } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";
import type Database from "better-sqlite3";

const observationSources = z.object({ citations: z.array(z.string().min(1)).min(1).max(100) });
const completion = z
  .object({ id: z.string(), inputFingerprint: z.unknown().optional() })
  .passthrough();
const settlement = z.object({ id: z.string(), settled: z.literal(true) }).passthrough();
const sourceView = z
  .object({
    id: z.string(),
    contentHash: z.string(),
    sourceRevision: z.string().optional(),
    content: z.string(),
    contentTruncated: z.boolean().optional(),
  })
  .passthrough();
const organization = z.object({
  sourceIds: z.array(z.string()),
  readyToComplete: z.literal(false),
});
const frontierView = z
  .object({
    items: z.array(
      z
        .object({
          id: z.string(),
          inputFingerprint: z.string(),
          source: sourceView.optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();
// One batch can mix numeric knowledge revisions with opaque source revisions.
const referenceView = z.object({
  contentRange: z.unknown().optional(),
  ref: z.string(),
  revision: z.union([z.string(), z.number().int().nonnegative()]),
  text: z.string(),
});
const contentRange = z.object({
  offset: z.number().int().nonnegative().safe(),
  returnedCharacters: z.number().int().nonnegative().safe(),
  totalCharacters: z.number().int().nonnegative().safe(),
  truncated: z.boolean(),
});
const MAX_READ_SOURCES = 512;
const MAX_READ_INTERVALS = 128;
const MAX_REPEATED_STAMP_ERRORS = 4;
const fetchArgs = z.object({ documents: z.array(z.object({ documentId: z.string() })) });

// Give each invocation its own snapshot. A later fetch (even in the same run)
// must never upgrade the versions this observation is allowed to cite.
const observationReads = Symbol("observationReads");
type ObservationContext = ToolContext & {
  [observationReads]?: () => ReadonlyMap<string, string> | undefined;
};

export function observationReadRevisions(context: ObservationContext) {
  return context[observationReads]?.();
}

export function observationReadRequired(): ToolResult {
  return {
    kind: "error",
    code: "source_read_required",
    message:
      "Read each complete original source with fetch_many before noting an observation. If a result was cut, retry with smaller maxContentChars and page with contentOffset. Read changed sources again.",
  };
}

interface ReadOptions {
  requireObservationReads?: boolean;
  sourceFence?: BrainSourceFence;
}
interface SourceReadGuard {
  wrap(tools: ToolHandle[]): ToolHandle[];
  routeRevision(id: string): string | undefined;
}

export function withKnowledgeSourceReadReceipts(
  db: Database.Database,
  tools: ToolHandle[],
  options: ReadOptions = {},
): ToolHandle[] {
  return createKnowledgeSourceReadGuard(db, options).wrap(tools);
}

/** Run-local proof of complete source content actually returned through a tool.
 * A successor re-reads unresolved inputs; terminal coverage is already durable.
 */
export function createKnowledgeSourceReadGuard(
  db: Database.Database,
  options: ReadOptions = {},
): SourceReadGuard {
  const readVersions = new Map<string, SourceReadProof>();
  let sequence = 0;
  const acceptRead = (id: string, revision: string, explicit: boolean) => {
    const prior = readVersions.get(id);
    if (prior?.revision === revision) {
      prior.explicit ||= explicit;
    } else {
      readVersions.set(id, { revision, explicit, sequence: ++sequence, used: false });
    }
  };
  const partialReads = new Map<string, { revision: string; intervals: Array<[number, number]> }>();
  let refusedStamp: { key: string; count: number } | undefined;
  let privacyGeneration = decisionPayloadErasureGeneration(db);
  const refreshPrivacy = () => {
    const current = decisionPayloadErasureGeneration(db);
    if (current !== privacyGeneration) {
      readVersions.clear();
      partialReads.clear();
      refusedStamp = undefined;
      privacyGeneration = current;
    }
    return current;
  };
  const boundReads = () => {
    for (const reads of [readVersions, partialReads])
      while (reads.size > MAX_READ_SOURCES) reads.delete(reads.keys().next().value!);
  };
  const readable = (id: string) =>
    !options.sourceFence?.excludedDocuments([id]).size && isKnowledgeEvidenceReadable(db, id);
  // Delivery acknowledgements can arrive out of order. In the rare case
  // that versions differ, only the current one may replace stored progress.
  const canCommit = (id: string, revision: string, generation: number) => {
    if (privacyGeneration !== generation) return false;
    const whole = readVersions.get(id);
    const pages = partialReads.get(id);
    if ((!whole || whole.revision === revision) && (!pages || pages.revision === revision))
      return true;
    return (
      refreshPrivacy() === generation &&
      readKnowledgeSourceRevision(db, id) === revision &&
      readable(id)
    );
  };
  const currentRead = (id: string, explicitOnly = false) => {
    const read = readVersions.get(id);
    if (!read || (explicitOnly && !read.explicit)) return;
    return readKnowledgeSourceRevision(db, id) === read.revision && readable(id)
      ? read.revision
      : undefined;
  };
  // A full frontier offer can settle discovery, but only a deliberate whole
  // reference or complete fetch qualifies for an unchanged-claim explanation.
  // This never populates knowledge_save's dependency or editing receipts.
  const routeRevision = db.transaction((id: string) => {
    refreshPrivacy();
    return currentRead(id, true);
  });
  // Once different inputs have been offered for a source, its id alone
  // no longer identifies what the agent reviewed.
  const offered = new Map<string, SourceOffer>();
  const snapshot = (id: string) =>
    db
      .prepare<[string], { content: string; revision: string }>(
        `SELECT content,${knowledgeSourceRevisionSql()} AS revision FROM documents d WHERE id=?`,
      )
      .get(id);
  // Validate while the read is in scope, then stage only the version and
  // offsets. A privacy reset during delivery must not restore older receipts.
  const record = (
    id: string,
    revision: string,
    text: string,
    generation: number,
    deliver: (commit: () => void) => void,
    current = snapshot(id),
    explicit = true,
  ) => {
    if (
      refreshPrivacy() === generation &&
      current?.revision === revision &&
      current.content === text &&
      readable(id)
    ) {
      deliver(() => {
        if (!canCommit(id, revision, generation)) return;
        acceptRead(id, revision, explicit);
        if (explicit || partialReads.get(id)?.revision !== revision) partialReads.delete(id);
        boundReads();
      });
      return true;
    }
    return false;
  };
  const recordPage = (
    id: string,
    prior: { content: string; revision: string },
    text: string,
    rawRange: unknown,
    generation: number,
    current: NonNullable<ReturnType<typeof snapshot>>,
    deliver: (commit: () => void) => void,
  ) => {
    const parsed = contentRange.safeParse(rawRange);
    if (!parsed.success) return;
    const range = parsed.data;
    const end = range.offset + range.returnedCharacters;
    if (
      range.totalCharacters !== prior.content.length ||
      range.returnedCharacters !== text.length ||
      !text.length ||
      end > range.totalCharacters ||
      prior.content.slice(range.offset, end) !== text
    )
      return;
    if (
      refreshPrivacy() !== generation ||
      current?.revision !== prior.revision ||
      current.content !== prior.content ||
      !readable(id)
    )
      return;
    const revision = prior.revision;
    deliver(() => mergePage(id, revision, generation, range.offset, end, range.totalCharacters));
  };
  const mergePage = (
    id: string,
    revision: string,
    generation: number,
    offset: number,
    end: number,
    total: number,
  ) => {
    if (!canCommit(id, revision, generation)) return;
    const previous = partialReads.get(id);
    const intervals: Array<[number, number]> = [
      ...(previous?.revision === revision ? previous.intervals : []),
      [offset, end],
    ];
    intervals.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const interval of intervals) {
      const last = merged.at(-1);
      if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
      else merged.push([...interval]);
    }
    if (merged.length === 1 && merged[0]![0] === 0 && merged[0]![1] === total) {
      acceptRead(id, revision, true);
      partialReads.delete(id);
    } else if (merged.length <= MAX_READ_INTERVALS) {
      partialReads.set(id, { revision, intervals: merged });
    } else partialReads.delete(id);
    boundReads();
  };
  // Only a contiguous, delivered prefix of this exact revision advances the
  // offset. A later page can arrive first, leaving a gap at the beginning.
  const unread = (id: string, revision: string) => {
    const partial = partialReads.get(id);
    const first = partial?.revision === revision ? partial.intervals[0] : undefined;
    return {
      status: first ? "partial" : "required",
      nextOffset: first?.[0] === 0 ? first[1] : 0,
    } as const;
  };
  // A refusal can follow a source change without a new frontier. Never
  // recommend an old position after replacement, erasure or exclusion.
  const resume = db.transaction((id: string, item: SourceOffer) => {
    if (
      item.settled ||
      item.generation !== refreshPrivacy() ||
      readKnowledgeSourceRevision(db, id) !== item.revision ||
      !readable(id)
    )
      return;
    return {
      nextOffset: unread(id, item.revision).nextOffset,
      revision: item.revision,
      generation: item.generation,
    };
  });
  function wrapTool(tool: ToolHandle): ToolHandle {
    const track =
      tool.mutates === true &&
      !options.requireObservationReads &&
      tool.name !== "knowledge_next_frontier" &&
      tool.name !== "knowledge_discovery_complete";
    if (
      !track &&
      ![
        "knowledge_next_frontier",
        "knowledge_reference",
        "fetch_many",
        "knowledge_discovery_complete",
        ...(options.requireObservationReads ? ["observation_note"] : []),
      ].includes(tool.name)
    )
      return tool;
    return {
      ...tool,
      async invoke(args, context): Promise<ToolResult> {
        const generation = refreshPrivacy();
        if (track) {
          // A sibling read finishing during a write cannot retroactively
          // qualify it. Bind the advice to this attempt and source revision.
          const before = sequence;
          if (!before) return tool.invoke(args, context);
          const accepted = new Map<string, SourceReadProof>();
          const result = await tool.invoke(
            args,
            trackSourceUse(context, (ids) => {
              for (const id of ids) {
                const read = readVersions.get(id);
                if (read && read.sequence <= before) accepted.set(id, read);
              }
            }),
          );
          return sourceActionReceipt(result, accepted, {
            generation,
            before,
            offered,
            readVersions,
            refreshPrivacy,
            currentRead,
            limit: context.structuredReadDelivery?.maxCharacters,
          });
        }
        if (tool.name === "observation_note") {
          const parsed = observationSources.safeParse(args);
          if (parsed.success) {
            const reads = new Map<string, string>();
            for (const id of new Set(parsed.data.citations)) {
              const revision = currentRead(id);
              if (!revision) return observationReadRequired();
              reads.set(id, revision);
            }
            const checked: ObservationContext = {
              ...context,
              [observationReads]: () => (refreshPrivacy() === generation ? reads : undefined),
            };
            return tool.invoke(args, checked);
          }
        }
        if (tool.name === "knowledge_discovery_complete") {
          const parsed = completion.safeParse(args);
          if (!parsed.success || !parsed.data.id.startsWith("source:"))
            return tool.invoke(args, context);
          const { id, inputFingerprint } = parsed.data;
          const item = offered.get(id);
          const inferred =
            inputFingerprint === undefined && item?.stable && item.generation === generation;
          // A read hint must name an actually offered source, not a guessed ID.
          // The engine still rechecks durable frontier authority at settlement.
          // A new read cannot revive an offer made before an erasure.
          // Ask for both again, even with an exact explicit fingerprint.
          if (
            !item ||
            item.generation !== generation ||
            (!inferred && item.fingerprint !== inputFingerprint)
          ) {
            // Re-reading the same frontier cannot fix the same transcription
            // error. Bound that one retry loop without retaining raw arguments.
            // The driver's normal tool cap stops inference. Only the drainer
            // can continue durable work, and only after actual progress.
            if (
              item &&
              !item.settled &&
              item.generation === generation &&
              typeof inputFingerprint === "string"
            ) {
              const key = knowledgeHash([id, item.fingerprint, item.revision, inputFingerprint]);
              refusedStamp = { key, count: refusedStamp?.key === key ? refusedStamp.count + 1 : 1 };
              if (refusedStamp.count >= MAX_REPEATED_STAMP_ERRORS)
                return {
                  kind: "error",
                  code: "tool_iteration_cap",
                  message:
                    "Repeated the same invalid discovery fingerprint. No source was settled by this attempt.",
                };
            }
            return {
              kind: "error",
              code: "revision_conflict",
              message:
                item && item.generation !== generation
                  ? "Evidence access changed. Request knowledge_next_frontier for a current offer and follow its sourceRead instructions."
                  : item?.stable
                    ? "The explicit inputFingerprint does not match. Request knowledge_next_frontier. If sourceRead.omitFingerprint is true, keep the offered id and omit inputFingerprint entirely. Do not repeat the rejected value."
                    : "This source has no unambiguous current offer. Request knowledge_next_frontier and copy its exact offered id and inputFingerprint before retrying. Never substitute a search result or reconstruct an ID.",
            };
          }
          refusedStamp = undefined;
          const documentId = id.slice(7);
          if (currentRead(documentId) !== item.revision) {
            const missing = resume(documentId, item);
            return {
              kind: "error",
              code: "source_read_required",
              message: missing
                ? `Read the complete source before completing discovery. Use fetch_many with documentId=${JSON.stringify(documentId)} and contentOffset=${missing.nextOffset}, the first unread position. Continue until the entire source is read, then retry this review. If the source changed, request knowledge_next_frontier.`
                : "This offer is no longer available for completion. Request knowledge_next_frontier before reading or reviewing it again.",
            };
          }
          if (item.settled)
            return {
              kind: "error",
              code: "revision_conflict",
              message:
                "This source offer was already settled in this run. No changes were made. Do not resubmit it to change a label or target. Continue with knowledge_next_frontier.",
            };
          const recordedAction = readVersions.get(documentId)?.used === true;
          if (!item.joint && needsRecordedAction(args) && !recordedAction)
            return missingSourceAction();
          const result = await tool.invoke(
            inferred ? { ...parsed.data, inputFingerprint: item.fingerprint } : args,
            context,
          );
          // Acknowledgement describes this commit only. It grants no authority
          // for another offer, including one delivered while the writer ran.
          if (result.kind !== "structured" || result.resultType !== tool.name) return result;
          const receipt = settlement.safeParse(result.data);
          if (
            !receipt.success ||
            receipt.data.id !== id ||
            offered.get(id) !== item ||
            refreshPrivacy() !== generation
          )
            return result;
          item.settled = true;
          return {
            ...result,
            data: {
              ...receipt.data,
              recordedAction,
              nextAction: item.joint
                ? "After these sources, call knowledge_next_frontier({}) for remaining reviews and the joint decision. Batch complete only on done=true."
                : "After these sources, call knowledge_next_frontier({}). Batch complete only on done=true.",
              ...(item.joint ? { jointDecisionPending: true } : {}),
            },
          };
        }
        // Fetch results lack a required content hash. Capture it BEFORE the read,
        // then require exact returned spans and unchanged generation on return.
        // Check the real tool's bounds before loading any body. Several
        // slices of one document share a single before/after snapshot pair.
        const requested =
          tool.name === "fetch_many" && tool.schema.safeParse(args).success
            ? fetchArgs.safeParse(args)
            : undefined;
        const ids = new Set(
          requested?.success ? requested.data.documents.map((d) => d.documentId) : [],
        );
        const before = new Map([...ids].map((id) => [id, snapshot(id)] as const));
        // Frontier decoration below produces a new data object. Rebind only
        // receipts for the inner packet that actually reached this wrapper.
        const pending: Array<{ data: object; commit: () => void }> = [];
        const result = await tool.invoke(
          args,
          tool.name === "knowledge_next_frontier" && context.structuredReadDelivery
            ? {
                ...context,
                structuredReadDelivery: {
                  maxCharacters: context.structuredReadDelivery.maxCharacters,
                  stage: (data, commit) => pending.push({ data, commit }),
                },
              }
            : context,
        );
        const structuredDelivery = (data: object) => (commit: () => void) => {
          if (context.structuredReadDelivery) context.structuredReadDelivery.stage(data, commit);
          else commit();
        };
        if (tool.name === "knowledge_next_frontier" && result.kind === "structured") {
          const parsed = frontierView.safeParse(result.data);
          if (parsed.success) {
            const deliver = structuredDelivery(parsed.data);
            refreshPrivacy();
            for (const { data, commit } of pending)
              if (data === result.data && generation === privacyGeneration) deliver(commit);
            // A joint pass settles its sources before it can record the
            // separate organization decision. Keep that path reachable.
            const joint = new Set(organization.safeParse(parsed.data.organization).data?.sourceIds);
            for (const item of parsed.data.items) {
              if (!item.source || item.id !== `source:${item.source.id}`) continue;
              const { id, inputFingerprint } = item;
              const source = item.source;
              const revision = source.sourceRevision ?? source.contentHash;
              const jointSource = joint.has(source.id);
              // Stability describes input identity, never read authority. After
              // erasure a new offer and a complete read must both be delivered
              // in the new generation. Different inputs stay ambiguous even
              // if a later delivery restores the first version.
              const stable = () => {
                const prior = offered.get(id);
                return (
                  !prior ||
                  (prior.stable &&
                    prior.fingerprint === inputFingerprint &&
                    prior.revision === revision &&
                    prior.joint === jointSource)
                );
              };
              deliver(() => {
                if (privacyGeneration !== generation) return;
                // A late offer makes omission ambiguous but cannot replace
                // the offer for the revision that is still current.
                const prior = offered.get(id);
                if (
                  prior?.generation === generation &&
                  prior.revision !== revision &&
                  readKnowledgeSourceRevision(db, source.id) === prior.revision
                ) {
                  // Keep the identity pinned by an in-flight commit.
                  prior.stable = false;
                  return;
                }
                offered.set(id, {
                  sequence: ++sequence,
                  fingerprint: inputFingerprint,
                  revision,
                  joint: jointSource,
                  generation,
                  stable: stable(),
                });
              });
              // A truncated offer can report prior progress but cannot prove
              // a read. Keep its potentially large body out of this lookup.
              const current = source.contentTruncated ? undefined : snapshot(source.id);
              const currentRevision = source.contentTruncated
                ? readKnowledgeSourceRevision(db, source.id)
                : current?.revision;
              // The status describes this response if delivered. Other calls
              // may rely on it only after the host accepts the entire packet.
              const inline =
                !!current &&
                record(source.id, revision, source.content, generation, deliver, current, false);
              const available = inline || (currentRevision === revision && readable(source.id));
              const complete =
                inline || (available && readVersions.get(source.id)?.revision === revision);
              item.sourceRead = available
                ? {
                    omitFingerprint: stable(),
                    ...(complete ? { status: "complete" } : unread(source.id, revision)),
                  }
                : { status: "unavailable" };
            }
            return { ...result, data: parsed.data };
          }
        }
        if (tool.name === "knowledge_reference" && result.kind === "structured") {
          if (!result.data || typeof result.data !== "object") return result;
          const deliver = structuredDelivery(result.data);
          const batch = z
            .object({
              items: z.array(
                z.union([
                  z.object({ ok: z.literal(true), value: referenceView }),
                  z.object({ ok: z.literal(false) }),
                ]),
              ),
              deferredRefs: z.array(z.string()),
            })
            .safeParse(result.data);
          const views = batch.success
            ? batch.data.items.flatMap((item) => (item.ok ? [item.value] : []))
            : [referenceView.safeParse(result.data).data];
          for (const view of views) {
            if (
              typeof view?.revision === "string" &&
              view.ref.startsWith("source:") &&
              !view.ref.includes("#")
            ) {
              const id = view.ref.slice(7);
              if (view.contentRange === undefined) {
                record(id, view.revision, view.text, generation, deliver);
                continue;
              }
              // Unlike fetch_many, a reference returns the version read.
              // Verify each exact span against that same current source.
              const current = snapshot(id);
              if (current?.revision === view.revision)
                recordPage(id, current, view.text, view.contentRange, generation, current, deliver);
            }
          }
        }
        if (tool.name === "fetch_many" && result.kind === "document.batch") {
          const after = new Map<string, ReturnType<typeof snapshot>>();
          for (const [index, item] of result.items.entries()) {
            if (item.kind !== "document") continue;
            const id = item.ref.documentId;
            // A receipt is for the requested position. A swapped result
            // cannot complete another record's last missing interval.
            if (!requested?.success || requested.data.documents[index]?.documentId !== id) continue;
            const prior = before.get(id);
            if (!prior) continue;
            if (!after.has(id)) after.set(id, snapshot(id));
            const current = after.get(id);
            if (!current) continue;
            const deliver = (commit: () => void) => {
              if (context.deliverDocumentRead) context.deliverDocumentRead(id, commit, index);
              else commit();
            };
            // An empty range past the end also equals an empty original.
            // Ranges always have to prove their position and length.
            if (
              item.document.id === item.ref.documentId &&
              item.document.contentRange === undefined &&
              item.document.content === prior.content
            )
              record(
                item.ref.documentId,
                prior.revision,
                item.document.content,
                generation,
                deliver,
                current,
              );
            else if (
              item.document.id === item.ref.documentId &&
              typeof item.document.content === "string"
            )
              recordPage(
                item.ref.documentId,
                prior,
                item.document.content,
                item.document.contentRange,
                generation,
                current,
                deliver,
              );
          }
        }
        return result;
      },
    };
  }
  function pinReview(id: string, use: boolean, inputFingerprint?: string) {
    const generation = refreshPrivacy();
    const item = offered.get(id);
    const documentId = id.slice(7);
    const read = readVersions.get(documentId);
    if (
      !item ||
      (!item.stable && item.fingerprint !== inputFingerprint) ||
      item.generation !== generation
    )
      return;
    if (read?.revision !== item.revision)
      return inputFingerprint === undefined || item.fingerprint === inputFingerprint
        ? resume(documentId, item)
        : undefined;
    if (use && !item.joint && !read.used) return;
    const current = () =>
      refreshPrivacy() === generation &&
      offered.get(id) === item &&
      !item.settled &&
      readVersions.get(documentId) === read &&
      currentRead(documentId) === item.revision;
    return current() ? current : undefined;
  }
  return {
    wrap: (tools) => tools.map((tool) => groupSourceReviews(wrapTool(tool), pinReview)),
    routeRevision,
  };
}
