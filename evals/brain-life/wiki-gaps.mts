// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { inspectWriter, type PairedCheckpoint } from "./wiki-checkpoint.mjs";
import { checkpoints } from "./synthesis/index.js";
import { accountsQuestions } from "./transfer/accounts.js";
import { editionsQuestions } from "./transfer/editions.js";
import { tripsQuestions } from "./transfer/trips.js";
import { yardQuestions } from "./transfer/yard.js";
import type { StreamDocument } from "./stream/types.js";

type Target = {
  asOf: string;
  holdout?: boolean;
  evidence: readonly { id: string; anchor: string }[];
};
const visible = (d: StreamDocument, now: number) =>
  Date.parse(d.arrived ?? d.at) <= now && (!d.deleted || Date.parse(d.deleted) > now);

/** Retrospective diagnostics only. A document can be cited for a different
 * fact. Never pass these questions or annotations back to the writer. */
export function wikiGaps(steps: readonly PairedCheckpoint[], targets: readonly Target[]) {
  const originals = new Map<string, { label: string; record: StreamDocument; first: number }>();
  for (const [i, { view }] of steps.entries()) {
    if (!(Date.parse(view.asOf) > (i ? Date.parse(steps[i - 1]!.view.asOf) : -Infinity)))
      throw Error("Invalid publication clock");
    for (const [label, record] of view.records)
      if (!originals.has(record.id)) originals.set(record.id, { label, record, first: i });
  }
  const gaps = {
    publicationLag: 0,
    withdrawn: 0,
    edited: 0,
    rejected: 0,
    use: 0,
    unchanged: 0,
    wait: 0,
    unrelated: 0,
  };
  const checks = {
    total: targets.length,
    withEvidence: 0,
    publicationLag: 0,
    eligible: 0,
    complete: 0,
    eligibleMissing: 0,
    onlyRejected: 0,
    mixedRejected: 0,
    other: 0,
  };
  let required = 0,
    cited = 0,
    missingOutsideSelection = 0;
  for (const target of targets) {
    const now = Date.parse(target.asOf);
    if (target.holdout || !Number.isFinite(now)) throw Error("Expected dated development checks");
    const ids = new Set<string>();
    for (const { id, anchor } of target.evidence) {
      const d = originals.get(id)?.record;
      if (!d || !visible(d, now) || !anchor || !d.body.includes(anchor))
        throw Error("Unavailable check evidence");
      ids.add(id);
    }
    if (!ids.size) continue;
    checks.withEvidence++;
    required += ids.size;
    const end = steps.findLastIndex((s) => Date.parse(s.view.asOf) <= now);
    const past = steps.slice(0, end + 1);
    const missing: (keyof typeof gaps)[] = [];
    for (const id of ids) {
      const { first, label } = originals.get(id)!;
      if (first > end) {
        missing.push("publicationLag");
        continue;
      }
      const latest = steps[end]!;
      const uses = (claim: { sources: string[] }) => claim.sources.includes(label);
      const linked = latest.library.claims.filter(uses);
      if (linked.some((c) => c.sources.every((r) => visible(latest.view.records.get(r)!, now)))) {
        cited++;
        continue;
      }
      if (!latest.selected.has(label)) missingOutsideSelection++;
      // A withdrawn co-source invalidates the claim even between writes.
      if (linked.length) {
        missing.push("withdrawn");
        continue;
      }
      const last = past.findLastIndex((s) => s.library.claims.some(uses));
      if (last >= 0) {
        missing.push(past[last + 1]!.view.claims.some(uses) ? "edited" : "withdrawn");
      } else if (past.some((s) => s.rejectedEdits.some(uses))) {
        missing.push("rejected");
      } else {
        const decision = steps[first]!.review[label];
        if (!decision) throw Error("Missing arrival decision");
        missing.push(decision);
      }
    }
    for (const reason of missing) gaps[reason]++;
    if (missing.includes("publicationLag")) {
      checks.publicationLag++;
      continue;
    }
    checks.eligible++;
    if (!missing.length) {
      checks.complete++;
      continue;
    }
    checks.eligibleMissing++;
    if (missing.every((x) => x === "rejected")) checks.onlyRejected++;
    else if (missing.includes("rejected")) checks.mixedRejected++;
    else checks.other++;
  }
  return {
    publications: steps.length,
    writes: {
      proposed: steps.reduce((n, s) => n + s.stats.added + s.stats.rejected, 0),
      rejected: steps.reduce((n, s) => n + s.stats.rejected, 0),
    },
    checks,
    originals: {
      required,
      cited,
      gaps,
      eligibleMissing: required - cited - gaps.publicationLag,
      missingOutsideSelection,
    },
    method: [
      "Each check with evidence needs every distinct required original cited anywhere in a surviving claim. Source presence alone cannot establish factual coverage or support.",
      "Publication lag excludes a check from eligibility when any required original arrived after the last publication available at the check time. Among eligible incomplete checks, onlyRejected means every missing original was classified as rejected. Mixed means some were.",
      "Original counts repeat across checks. Classify a missing original by lag first, then loss of a previous citation to withdrawal or editing, then an earlier rejected write, then the arrival decision. This order describes the recorded history without proving causation.",
      "Of the missing originals already visible by publication, missingOutsideSelection counts those absent from the latest selection of originals. The writer may have seen them earlier.",
    ],
  };
}

if (import.meta.main) {
  const [root, variant, ...extra] = process.argv.slice(2);
  if (
    !root ||
    extra.length ||
    (variant !== "paired" && variant !== "anchored" && variant !== "transfer")
  )
    throw Error("Expected an absolute writer path and paired, anchored or transfer");
  const transfer = variant === "transfer";
  const targets = transfer
    ? [...tripsQuestions, ...editionsQuestions, ...yardQuestions, ...accountsQuestions]
    : checkpoints.flatMap((c) => c.facets.map((f) => ({ asOf: c.asOf, evidence: f.evidence })));
  const result = wikiGaps(inspectWriter(root, variant), targets);
  process.stdout.write(
    JSON.stringify(
      { variant, unit: transfer ? "development question" : "dated fact", ...result },
      null,
      2,
    ) + "\n",
  );
}
