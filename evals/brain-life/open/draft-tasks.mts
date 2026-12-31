// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import {
  call,
  type PuppetPlan,
  structuredData,
  type ToolStep,
  type NextTurn,
  type RunContext,
} from "../../../packages/collector/src/e2e/brain-bench/puppet-plan.js";
import { hash } from "./draft-meter.mjs";
import type { PuppetKnowledgeItem } from "../../../packages/collector/src/e2e/brain-bench/knowledge-puppet.js";
import type { Draft } from "./draft.mjs";
import type { Original, Snapshot } from "./snapshot.mjs";

const owner = z.object({
  id: z.string().min(1),
  title: z.string(),
  description: z.string(),
  state: z.string(),
  userTask: z.literal(false),
  docs: z.array(z.string()),
  ignoredByUser: z.never().optional(),
  withheldByGate: z.never().optional(),
});
const title = z.object({ title: z.string() });
const listings = z.object({ loops: z.array(title), retired: z.array(title) });
const sources = z.object({
  items: z.array(
    z.object({
      ok: z.literal(true),
      value: z.object({ ref: z.string(), stale: z.literal(false), revision: z.string().min(1) }),
    }),
  ),
  deferredRefs: z.array(z.unknown()).max(0),
});

export function taskPlans(
  draft: Draft,
  docs: ReadonlyMap<string, { id: string; removed: boolean }>,
) {
  return (draft.tasks ?? []).map((task) => {
    const claim = draft.claims.find((c) => c.id === task.claimId);
    if (!claim) throw Error("Task lacks a current claim");
    const ids = claim.refs.map((key) => {
      const doc = docs.get(key);
      if (!doc || doc.removed) throw Error("Task lacks a current source");
      return doc.id;
    });
    return {
      key: task.key,
      title: task.title,
      description: claim.text,
      state: task.state,
      docs: ids,
    };
  });
}

type Plan = ReturnType<typeof taskPlans>[number];
type Pending = {
  plan: Plan;
  digest: string;
  id?: string;
  submitted?: { run: string; inputs: string; before: string; declined?: boolean };
};
const action = (name: string, args: Record<string, unknown>): NextTurn => ({
  kind: "tool",
  name,
  args,
});

/** Only an isolated synthetic corpus. Bind a new key to the id the create
 * actually returned. Never adopt a search hit as a task the script owns. */
export function taskController() {
  const saved = new Map<string, { id: string; digest: string }>();
  const receipts = new Map<string, { plan: Plan; versions: Map<string, string> }>();
  let queue: Pending[] = [];
  let start: { run: string; offset: number } | undefined;
  return {
    // A loop's ordinary document attachments are context. For this
    // experiment only, carry across the model's explicit citation for
    // that exact description when the engine offers its mirror for review.
    proof(item: PuppetKnowledgeItem, steps: readonly ToolStep[]): PuppetPlan | undefined {
      const node = item.node;
      if (!node || node.kind !== "loop" || !node.ownerId) return;
      const record = receipts.get(node.ownerId);
      if (!record || node.validity !== "current") return;
      const { plan, versions } = record;
      const state = z.object({ state: z.string() }).safeParse(node.canonicalFields);
      const read = z
        .object({
          claims: z
            .array(
              z.object({
                id: z.literal("legacy"),
                text: z.string(),
                refs: z.array(z.string()),
                verification: z.string(),
              }),
            )
            .length(1),
        })
        .safeParse(node.readOnly);
      const prior = read.data?.claims[0];
      if (
        !prior ||
        prior.verification === "stale" ||
        prior.verification === "rejected" ||
        !state.success ||
        state.data.state !== plan.state ||
        node.title !== plan.title ||
        prior.text !== plan.description ||
        prior.refs.length !== versions.size ||
        [...versions].some(
          ([ref, version]) => !prior.refs.includes(ref) || item.inputVersions[ref] !== version,
        )
      )
        return;
      // The plan consists of one batch read immediately followed by
      // its save. A prior item's receipt in this frontier is unrelated.
      const seen = steps.at(-1);
      if (seen?.name === "knowledge_reference") {
        const reads = sources.parse(structuredData(seen.result)).items;
        if (
          reads.length !== prior.refs.length ||
          reads.some(
            ({ value }, i) =>
              value.ref !== prior.refs[i] || value.revision !== versions.get(value.ref),
          )
        )
          throw Error("Task proof changed before review");
      }
      return {
        calls: [
          call("knowledge_reference", { ref: prior.refs }),
          call("knowledge_save", {
            inputFingerprint: item.inputFingerprint,
            node: {
              id: node.id,
              kind: "loop",
              ownerId: node.ownerId,
              title: node.title,
              markdown: node.markdown,
              expectedRevision: node.revision,
              inputVersions: item.inputVersions,
              metadata: node.metadata,
              claims: [
                {
                  id: prior.id,
                  relations: Object.fromEntries(prior.refs.map((ref) => [ref, "supports"])),
                },
              ],
            },
          }),
        ],
      };
    },
    arm(draft: Draft, originals: ReadonlyMap<string, Original>) {
      const generations = new Map([...originals.values()].map((r) => [r.id, r.documentHash]));
      queue = taskPlans(draft, originals).flatMap((plan) => {
        const digest = hash([plan, plan.docs.map((id) => generations.get(id))]);
        const prior = saved.get(plan.key);
        if (!prior && plan.state !== "open") throw Error("No existing obligation to close");
        return prior?.digest === digest ? [] : [{ plan, digest, id: prior?.id }];
      });
      start = undefined;
    },
    // A handoff is terminal. The driver closes the run before the
    // controller can see that tool result in its next message. Consult
    // only the terminal receipt of a completed, abandoned batch.
    async recover(currentRun: string, terminal: (previousRun: string) => Promise<unknown>) {
      const job = queue[0];
      const prior = job?.submitted;
      if (!job?.id || !prior || prior.run === currentRun || prior.declined !== undefined) return;
      const receipt = await terminal(prior.run);
      prior.declined = z
        .object({
          tool: z.literal("open_loop_update"),
          args: z.object({ id: z.literal(job.id) }),
          result: z.object({ kind: z.literal("error"), code: z.literal("maintenance_handoff") }),
        })
        .safeParse(receipt).success;
    },
    next(ctx: RunContext, steps: ToolStep[]): NextTurn | undefined {
      // Decay checks must not invent evidence of completion or activity.
      if (ctx.kind === "time_based")
        return { kind: "final", text: "No independent task decision in this check." };
      if (!queue.length) return;
      // An update can settle the last item in a run. A successor
      // must read it back. Only an explicit refusal permits a retry.
      if (start && start.run !== ctx.runId) start = undefined;
      if (!start) {
        // The queue belongs to the incoming records. A separate review
        // of a stale owner can finish before a proposed change is even
        // executed. Let that review finish under its own policy.
        const frontier = steps.at(-1);
        if (frontier?.name !== "knowledge_next_frontier") return;
        const result = z
          .object({
            items: z.array(z.object({ source: z.object({ id: z.string().min(1) }).nullish() })),
          })
          .safeParse(structuredData(frontier.result));
        if (!result.data?.items.some((item) => item.source)) return;
        start = { run: ctx.runId, offset: steps.length };
      }
      const job = queue[0]!;
      const { plan, id, digest, submitted } = job;
      const interrupted = submitted && submitted.run !== ctx.runId;
      const retry = interrupted && submitted.declined;
      const resume = interrupted && !retry;
      const since = steps.slice(start.offset);
      const refs = plan.docs.map((doc) => "source:" + doc);
      if (!since.length) return action("knowledge_reference", { ref: refs });
      const reads = sources.parse(structuredData(since[0]!.result)).items;
      if (
        since[0]!.name !== "knowledge_reference" ||
        reads.length !== refs.length ||
        reads.some(({ value }, i) => value.ref !== refs[i])
      )
        throw Error("Task evidence incomplete");
      const inputs = hash(reads.map(({ value }) => [value.ref, value.revision]));
      if (interrupted && (!id || submitted.inputs !== inputs))
        throw Error("Unconfirmed task mutation");
      if (since.length === 1)
        return id
          ? action("open_loop_fetch", { id })
          : action("open_loop_search", { query: plan.title, limit: 25 });
      const receipt = structuredData(since[1]!.result);
      if (id) {
        const prior = owner.parse(receipt);
        if (
          since[1]!.name !== "open_loop_fetch" ||
          prior.id !== id ||
          prior.title !== plan.title ||
          (retry && submitted.before !== hash(receipt)) ||
          (!resume && prior.state !== "open")
        )
          throw Error("Task owner changed");
      } else {
        const prior = listings.parse(receipt);
        if (
          since[1]!.name !== "open_loop_search" ||
          [...prior.loops, ...prior.retired].some((t) => t.title === plan.title)
        )
          throw Error("Existing task with this title");
      }
      const fields = { description: plan.description, docs: plan.docs, annotationDependencies: [] };
      const write = id ? "open_loop_update" : "open_loop_create";
      if (since.length === 2 && !resume) {
        job.submitted = { run: ctx.runId, inputs, before: hash(receipt) };
        return action(
          write,
          id
            ? { id, state: plan.state, ...fields }
            : { title: plan.title, ...fields, confidence: 0.8, importance: 0.6 },
        );
      }
      const accepted = resume
        ? owner.parse(receipt)
        : z
            .object({ loop: owner, droppedDocIds: z.never().optional() })
            .parse(structuredData(since[2]!.result)).loop;
      if (
        (resume ? since.length !== 2 : since.length !== 3 || since[2]!.name !== write) ||
        (id && id !== accepted.id) ||
        accepted.title !== plan.title ||
        accepted.description !== plan.description ||
        accepted.state !== plan.state ||
        plan.docs.length !== accepted.docs.length ||
        plan.docs.some((doc) => !accepted.docs.includes(doc))
      )
        throw Error("Task write did not land");
      receipts.set(accepted.id, {
        plan,
        versions: new Map(reads.map(({ value }) => [value.ref, value.revision])),
      });
      saved.set(plan.key, { id: accepted.id, digest });
      queue.shift();
      // Changing a canonical owner can change the input versions of
      // other work in this very frontier. Read the current offers before
      // attempting another change against the former snapshot.
      if (!queue.length || id) {
        start = undefined;
        return action("knowledge_next_frontier", {});
      }
      start.offset = steps.length;
      return action("knowledge_reference", { ref: queue[0]!.plan.docs.map((d) => "source:" + d) });
    },
  };
}

/** Check the actual canonical state and current support, independently of
 * write acknowledgements and the later factual review. */
export function taskReceipts(draft: Draft, step: Snapshot, ids: Map<string, string>) {
  const docs = new Map(step.documents.map((d) => [d.key, d]));
  const tasks = taskPlans(draft, docs);
  let installed = 0;
  for (const task of tasks) {
    const rows = step.loops.filter((row) => row.title === task.title);
    const row = rows[0];
    if (
      rows.length !== 1 ||
      !row ||
      typeof row.id !== "string" ||
      row.ignored ||
      row.state !== task.state ||
      row.description !== task.description
    )
      continue;
    const owner = step.otherNodes.find((n) => n.kind === "loop" && n.ownerId === row.id);
    if (
      !owner ||
      owner.validity !== "current" ||
      owner.canonicalFields.withdrawn === true ||
      !task.docs.every((doc) => {
        const version = step.documents.find((d) => d.id === doc)?.version;
        return (
          !!version &&
          step.loopEvidence.some((l) => l.loop_id === row.id && l.doc_id === doc) &&
          owner.dependencies.some(
            (dep) =>
              dep.nodeId === owner.id &&
              dep.ref === "source:" + doc &&
              dep.targetKind === "source" &&
              dep.targetId === doc &&
              dep.inputVersion === version &&
              dep.relation === "supports",
          )
        );
      })
    )
      continue;
    const prior = ids.get(task.key);
    if (prior ? prior !== row.id : [...ids.values()].includes(row.id) || task.state !== "open")
      continue;
    ids.set(task.key, row.id);
    installed++;
  }
  const declined = draft.declinedStarts?.length ?? 0;
  return { planned: tasks.length + declined, installed, ...(declined ? { declined } : {}) };
}
