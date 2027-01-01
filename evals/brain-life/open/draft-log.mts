// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { draftRequest, dryReply, materialize, type Draft, type Policy } from "./draft.mjs";
import { taskReceipts } from "./draft-tasks.mjs";
import { hash, usage } from "./draft-meter.mjs";
import type { Snapshot } from "./snapshot.mjs";
import type { Episode, Capture } from "./records.mjs";
import type { Guard, RunModel } from "../dialogue-protocol.mjs";

const count = z.number().int().nonnegative();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const start = z.strictObject({
  index: count,
  inputHash: digest,
  promptBytes: count,
  guardExit: z.literal(0).nullable(),
  guardMs: count,
});
const finish = z.strictObject({
  reservationHash: digest,
  ms: count,
  usage,
  text: z.string().min(1).max(65536),
});
function request(policy: Policy, prefix: readonly Episode[], previous?: Draft) {
  const packet = draftRequest(policy, prefix, previous);
  const { system, input, schema } = packet;
  return {
    ...packet,
    inputHash: hash([policy, system, input, schema]),
    promptBytes:
      Buffer.byteLength(system) +
      Buffer.byteLength(input) +
      Buffer.byteLength(JSON.stringify(schema)),
  };
}

/** One inference reservation per library date. A refusal or invalid draft
 * ends the experiment. No gateway permission is implied by a draft. */
export async function compose(
  capture: Pick<Capture, "startDraft" | "finishDraft">,
  policy: Policy,
  prefix: readonly Episode[],
  previous: Draft | undefined,
  run: RunModel,
  check: Guard | undefined,
  signal: AbortSignal,
) {
  const { system, input, schema, read, inputHash, promptBytes } = request(policy, prefix, previous);
  const index = prefix.length - 1;
  signal.throwIfAborted();
  const before = performance.now();
  const guardExit = check ? await check(signal) : null;
  if (check && guardExit !== 0) throw Error("Draft admission declined");
  signal.throwIfAborted();
  const reservation = start.parse({
    index,
    inputHash,
    promptBytes,
    guardExit,
    guardMs: Math.round(performance.now() - before),
  });
  capture.startDraft(index, reservation);
  const time = performance.now();
  const reply = check
    ? await run(system, input, signal, schema)
    : {
        text: dryReply(prefix, previous, policy),
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
      };
  // Save the metered response before parsing its claims. Even a rejected
  // reply has cost, and no partial capture can be scored.
  const result = {
    reservationHash: hash(reservation),
    ms: Math.round(performance.now() - time),
    usage: usage.parse(reply),
    text: reply.text,
  };
  capture.finishDraft(index, result);
  signal.throwIfAborted();
  return read(finish.parse(result).text);
}

/** Replay the prefix, never the final book. This catches future originals,
 * a missing withdrawal, a replaced prior response and a changed prompt. */
export function replayDrafts(
  policy: Policy,
  live: boolean,
  episodes: readonly Episode[],
  get: (name: string) => unknown,
  steps: readonly Snapshot[],
) {
  let previous: Draft | undefined;
  let last: Map<string, string> | undefined;
  const seen = new Set<string>();
  const taskIds = new Map<string, string>();
  return episodes.map((_, index) => {
    const prefix = episodes.slice(0, index + 1);
    const reservation = start.parse(get("draft-start-" + index));
    const result = finish.parse(get("draft-finish-" + index));
    const { read, inputHash, promptBytes } = request(policy, prefix, previous);
    if (
      reservation.index !== index ||
      reservation.inputHash !== inputHash ||
      reservation.promptBytes !== promptBytes ||
      live !== (reservation.guardExit === 0) ||
      result.reservationHash !== hash(reservation) ||
      (live
        ? result.usage.outputTokens === 0
        : Object.values(result.usage).some(Boolean) ||
          result.text !== dryReply(prefix, previous, policy))
    )
      throw Error("Inconsistent draft reservation");
    const draft = read(result.text);
    previous = draft;
    const step = steps[index]!;
    const docs = new Map(step.documents.map((d) => [d.key, d]));
    const page = materialize(draft, docs);
    // The same words can survive an edit to the cited source. Count the
    // page only if the gateway retained each exact, current positive link.
    const installed = step.pages.some(
      (node) =>
        node.id === page.id &&
        node.validity === "current" &&
        node.canonicalFields.withdrawn !== true &&
        node.claims.length === draft.claims.length &&
        node.title === page.title &&
        node.markdown === page.markdown &&
        draft.claims.every(
          (claim) =>
            node.claims.some(
              (c) =>
                c.id === claim.id &&
                c.nodeId === page.id &&
                c.text === claim.text &&
                c.verification !== "stale" &&
                c.verification !== "rejected",
            ) &&
            claim.refs.every((key) => {
              const doc = docs.get(key)!;
              return (
                !!doc.version &&
                node.dependencies.some(
                  (dep) =>
                    dep.nodeId === page.id &&
                    dep.claimId === claim.id &&
                    dep.ref === "source:" + doc.id &&
                    dep.targetId === doc.id &&
                    dep.targetKind === "source" &&
                    dep.relation === "supports" &&
                    dep.inputVersion === doc.version,
                )
              );
            }),
        ),
    );
    const current = installed
      ? new Map(
          draft.claims.map((c) => [
            c.id,
            hash([c.text, [...c.refs].sort().map((key) => [key, docs.get(key)!.version])]),
          ]),
        )
      : undefined;
    // A gap is not evidence of forgetting. Compare adjacent installed
    // snapshots only. Reusing a prior id after a gap never counts as keeping.
    const changes = { retained: 0, revised: 0, added: 0, removed: 0, restored: 0 };
    const lineage = !current
      ? null
      : index === 0
        ? { initial: current.size }
        : last
          ? changes
          : null;
    if (current && last) {
      for (const [id, value] of current) {
        if (last.has(id)) {
          if (last.get(id) === value) changes.retained++;
          else changes.revised++;
        } else if (seen.has(id)) changes.restored++;
        else changes.added++;
      }
      for (const id of last.keys()) if (!current.has(id)) changes.removed++;
    }
    last = current;
    if (current) for (const id of current.keys()) seen.add(id);
    return {
      ...reservation,
      lineage,
      ms: result.ms,
      usage: result.usage,
      responseHash: hash(result.text),
      claims: previous.claims.length,
      installed,
      ...(draft.tasks ? { tasks: taskReceipts(draft, step, taskIds) } : {}),
    };
  });
}
