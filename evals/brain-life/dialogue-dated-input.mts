// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { digest } from "./dialogue-run.mjs";
import { inventory } from "./history.js";
import { streamDocuments, type StreamDocument } from "./stream/index.js";
import { questions, timelineExtension } from "./stream-replay.mjs";
import type { Probe } from "./queries/index.js";
import type { DatedSplit } from "./qualification-plan.mjs";

export const DATED_SPLIT = "stream-transfer-dev";

// A spread copy could pair one timeline's fingerprint with another's row
// selector. Only the complete assignment built below may open a journal.
const assignments = new WeakSet<object>();
export function assertDatedAssignment(data: ReturnType<typeof datedInputs>) {
  if (!assignments.has(data)) throw Error("Expected a complete dated dialogue assignment");
}

function instant(stamp: string | undefined) {
  const time = Date.parse(stamp ?? "");
  if (!Number.isFinite(time)) throw Error("Invalid dated dialogue timestamp");
  return new Date(time).toISOString();
}

/** Reconstruct a full, independent roster before indexing each question.
 * Arrival is inclusive. Withdrawal is exclusive, including a replacement
 * taking the same identity at that instant. Preserve source and receipt time
 * separately. Neither the withdrawal date nor the evaluation key is a field
 * in a gateway record. */
export function datedInputs(documents: StreamDocument[], questions: Probe[], split?: DatedSplit) {
  const windows = documents
    .map(({ id, title, body, at, arrived, deleted }) => {
      const row = {
        id,
        title,
        content: body,
        created: instant(at),
        updated: instant(arrived ?? at),
      };
      const end = deleted === undefined ? null : instant(deleted);
      if (!id || (end !== null && end < row.updated))
        throw Error("Invalid dated dialogue interval");
      return { row, end };
    })
    .filter(({ row, end }) => row.updated !== end)
    .sort((a, b) => a.row.updated.localeCompare(b.row.updated) || a.row.id.localeCompare(b.row.id));
  type Window = (typeof windows)[number];
  const versions = new Map<string, Window[]>();
  for (const entry of windows) {
    const { id, updated } = entry.row;
    const same = versions.get(id) ?? [];
    const previous = same.at(-1);
    if (previous && (!previous.end || previous.end > updated))
      throw Error("Overlapping dated dialogue revisions");
    same.push(entry);
    versions.set(id, same);
  }
  const visible = ({ row, end }: Window, now: string) =>
    row.updated <= now && (end === null || end > now);
  const cutoffs = new Map<string, string>();
  const references = new Map<string, string>();
  const probes = questions.map(({ id, asOf, question, answer, kind, evidence }) => {
    const at = instant(asOf);
    if (cutoffs.has(id) || !question.trim() || !answer.trim())
      throw Error("Invalid dated dialogue question");
    cutoffs.set(id, at);
    references.set(id, answer);
    // A bad key rejects the run. It can never change the population.
    const gold = evidence.map(({ part, key, anchor }) => {
      const current = versions.get(key)?.find((entry) => visible(entry, at));
      if (part !== "native" || !anchor || !current?.row.content.includes(anchor))
        throw Error("Dated dialogue evidence unavailable at cutoff");
      return Object.freeze({ id: key, anchor });
    });
    Object.freeze(gold);
    return Object.freeze({
      id,
      kind,
      asOf: at,
      question:
        question +
        "\n\nAnswer as of " +
        at +
        " (UTC). Interpret relative dates, including today and now, from that instant.",
      gold,
      originals: windows.filter((entry) => visible(entry, at)).length,
    });
  });
  Object.freeze(probes);
  const data = Object.freeze({
    ...(split ? { split } : {}),
    pool: Object.freeze({ timeline: digest(windows), references: digest([...references]) }),
    probes,
    // Freezing a Map leaves set/delete usable. Keep the grading keys private.
    get references(): ReadonlyMap<string, string> {
      return new Map(references);
    },
    rowsFor(id: string) {
      const at = cutoffs.get(id);
      if (!at) throw Error("Unknown dated dialogue question");
      return windows.filter((entry) => visible(entry, at)).map(({ row }) => ({ ...row }));
    },
  });
  assignments.add(data);
  return data;
}

export function datedDevelopment() {
  return datedSnapshot(DATED_SPLIT, questions(DATED_SPLIT));
}

export function datedSnapshot(split: typeof DATED_SPLIT | DatedSplit, probes: Probe[]) {
  // Keep the same dated native inventory and stream layers as replayTimeline.
  const native = [...inventory()].filter(
    (d) => /^\d{4}-\d{2}-\d{2}/.test(d.at) && Number.isFinite(Date.parse(d.at)),
  );
  return datedInputs(
    [...native, ...streamDocuments, ...timelineExtension(split)],
    probes,
    split === DATED_SPLIT ? undefined : split,
  );
}
