// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { counts, exact, files, type Sample, type Split } from "./cases.mjs";
import type { Receipt } from "./journey.mjs";

function methodHash() {
  const digest = createHash("sha256");
  for (const file of [
    "../interrupt.mts",
    "README.md",
    "cases.mts",
    "store.mts",
    "maintenance.mts",
    "journey.mts",
    "judge.mts",
    "ambient.jsonl",
  ]) {
    const bytes = readFileSync(new URL(file, import.meta.url));
    digest.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  return digest.digest("hex");
}

const count = z.number().int().nonnegative();
const ms = z.number().finite().nonnegative();
const slice = z
  .object({
    histories: count,
    positives: count,
    changes: count,
    cleanPositives: count,
    cleanControls: count,
    mandatory: count,
    matched: count,
    durable: count,
    spurious: count,
  })
  .strict();

const report = z
  .object({
    protocol: z.literal("interrupt-1"),
    split: z.enum(["demo", "sealed"]),
    inputHash: z.string(),
    methodHash: z.string(),
    coverage: z
      .object({
        completed: count,
        errors: count,
        facts: count,
        eligible: count,
        lifecycleFailures: count,
        issues: z.record(z.string(), count),
        ambientDocuments: count,
        rejectedWrites: count,
      })
      .strict(),
    quality: slice,
    rates: z
      .object({
        matchPrecision: z.number().min(0).max(1).nullable(),
        durablePrecision: z.number().min(0).max(1).nullable(),
        durableRecall: z.number().min(0).max(1).nullable(),
      })
      .strict(),
    authority: z
      .object({
        immediate: count,
        delayed: count,
        collateralImmediate: count,
        collateralDelayed: count,
      })
      .strict(),
    cost: z
      .object({
        sourceOffers: count,
        plannedPages: count,
        pendingClaims: count,
        reviewBytes: count,
        advisory: count,
        ambientTargets: count,
        ambientMatches: count,
        ambientAdvisory: count,
      })
      .strict(),
    matcherMs: z.object({ p50: ms, p95: ms, ambientMean: ms }),
    slices: z.record(z.string(), slice),
  })
  .strict();

type Report = z.infer<typeof report>;
type Entry = { sample: Sample; receipt: Receipt | null };
const hits = (ids: number[], expected: number[]) =>
  ids.filter((id) => expected.includes(id)).length;
const rounded = (value: number) => Math.round(value * 10000) / 10000;
const fraction = (n: number, d: number) => (d ? rounded(n / d) : null);

function summarize(rows: Entry[]) {
  const result = {
    histories: rows.length,
    positives: 0,
    changes: 0,
    cleanPositives: 0,
    cleanControls: 0,
    mandatory: 0,
    matched: 0,
    durable: 0,
    spurious: 0,
  };
  for (const { sample, receipt } of rows) {
    const { review, pages } = sample;
    result.positives += Number(!!review.length);
    result.changes += review.length;
    if (!receipt) continue;
    const correct = hits(receipt.mandatory, review);
    result.mandatory += receipt.mandatory.length;
    result.matched += correct;
    result.durable += hits(receipt.durable, review);
    result.spurious += receipt.mandatory.length - correct;
    const pageFor = pages.flatMap((page, i) => page.slice(1).map(() => i));
    const wantedPages = new Set(review.map((i) => pageFor[i])).size;
    if (
      !receipt.issues.length &&
      receipt.eligible === pageFor.length &&
      !receipt.background.mandatory &&
      !receipt.background.pages &&
      receipt.planned === wantedPages &&
      receipt.offered === !!review.length &&
      [receipt.mandatory, receipt.durable, receipt.immediate, receipt.delayed].every((ids) =>
        exact(ids, review),
      )
    ) {
      if (review.length) result.cleanPositives++;
      else result.cleanControls++;
    }
  }
  return result;
}

// Overlapping diagnostic slices. Never count them as independent trials or
// disclose case IDs, examples, raw outputs or per-history score vectors.
function grouped(rows: Entry[]) {
  const groups = new Map<string, Entry[]>();
  for (const row of rows) {
    const { kind, field, language, link, shared, pages } = row.sample;
    for (const key of [
      "kind/" + kind,
      "field/" + field,
      language === "en" ? "english" : "otherLanguages",
      link ? "linked" : "unlinked",
      shared ? "sharedEvidence" : "separateEvidence",
      pages.length > 1 ? "nearbyPages" : "singlePage",
    ]) {
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
  }
  return Object.fromEntries(
    [...groups]
      .filter(([, subset]) => subset.length >= 4)
      .sort(([a], [b]) => a.localeCompare(b, "en"))
      .map(([key, subset]) => [key, summarize(subset)]),
  );
}

export function grade(split: Split, rows: Entry[]): Report {
  const quality = summarize(rows);
  const coverage: Report["coverage"] = {
    completed: 0,
    errors: 0,
    facts: 0,
    eligible: 0,
    lifecycleFailures: 0,
    issues: {},
    ambientDocuments: 0,
    rejectedWrites: 0,
  };
  const cost = {
    sourceOffers: 0,
    plannedPages: 0,
    pendingClaims: 0,
    reviewBytes: 0,
    advisory: 0,
    ambientTargets: 0,
    ambientMatches: 0,
    ambientAdvisory: 0,
  };
  const authority = { immediate: 0, delayed: 0, collateralImmediate: 0, collateralDelayed: 0 };
  const times: number[] = [];
  let ambientMs = 0;
  for (const { sample, receipt } of rows) {
    coverage.facts += sample.pages.reduce((n, p) => n + p.length - 1, 0);
    if (!receipt) {
      coverage.errors++;
      continue;
    }
    coverage.completed++;
    coverage.eligible += receipt.eligible;
    coverage.ambientDocuments += receipt.background.documents;
    coverage.rejectedWrites += receipt.rejected;
    if (receipt.issues.length) coverage.lifecycleFailures++;
    for (const code of receipt.issues) coverage.issues[code] = (coverage.issues[code] ?? 0) + 1;
    cost.sourceOffers += Number(receipt.offered);
    cost.plannedPages += receipt.planned;
    cost.pendingClaims += receipt.pending;
    cost.reviewBytes += receipt.reviewBytes;
    cost.advisory += receipt.advisory;
    cost.ambientTargets += receipt.background.pages;
    cost.ambientMatches += receipt.background.mandatory;
    cost.ambientAdvisory += receipt.background.advisory;
    const first = hits(receipt.immediate, sample.review);
    const later = hits(receipt.delayed, sample.review);
    authority.immediate += first;
    authority.delayed += later;
    authority.collateralImmediate += receipt.immediate.length - first;
    authority.collateralDelayed += receipt.delayed.length - later;
    times.push(receipt.ms);
    ambientMs += receipt.background.ms;
  }
  times.sort((a, b) => a - b);
  const quantile = (p: number) => rounded(times[Math.ceil(p * times.length) - 1] ?? 0);
  return report.parse({
    protocol: "interrupt-1",
    split,
    inputHash: files[split],
    methodHash: methodHash(),
    coverage,
    quality,
    cost,
    authority,
    rates: {
      matchPrecision: fraction(quality.matched, quality.mandatory),
      durablePrecision: fraction(quality.durable, quality.mandatory),
      durableRecall: fraction(quality.durable, quality.changes),
    },
    matcherMs: {
      p50: quantile(0.5),
      p95: quantile(0.95),
      ambientMean: rounded(ambientMs / Math.max(1, coverage.ambientDocuments)),
    },
    slices: grouped(rows),
  });
}

export function valid(current: Report) {
  const { coverage: c, quality: q, split, cost, authority } = current;
  const expected = counts[split];
  return (
    current.methodHash === methodHash() &&
    current.inputHash === files[split] &&
    !c.errors &&
    !c.lifecycleFailures &&
    !Object.keys(c.issues).length &&
    expected.histories === q.histories &&
    c.completed === q.histories &&
    q.positives * 2 === q.histories &&
    q.changes === expected.changes &&
    c.eligible === expected.facts &&
    c.facts === c.eligible &&
    c.ambientDocuments === q.histories * 32 &&
    c.rejectedWrites === cost.sourceOffers * 4 &&
    q.cleanControls <= q.histories - q.positives &&
    q.cleanPositives <= q.positives &&
    q.cleanPositives <= q.durable &&
    q.mandatory === q.matched + q.spurious &&
    q.mandatory <= c.facts &&
    q.matched === q.durable &&
    q.matched <= q.changes &&
    q.durable === authority.immediate &&
    q.spurious === authority.collateralImmediate &&
    q.durable <= authority.delayed &&
    q.spurious <= authority.collateralDelayed &&
    cost.sourceOffers <= cost.plannedPages &&
    cost.plannedPages <= q.mandatory &&
    q.mandatory <= cost.pendingClaims &&
    cost.pendingClaims <= c.facts
  );
}

export function compare(control: unknown, candidate: unknown) {
  const a = report.parse(control);
  const b = report.parse(candidate);
  if (a.split !== b.split || a.methodHash !== b.methodHash || a.inputHash !== b.inputHash)
    throw new Error("Cannot compare different trials");
  const minimumGain = Math.ceil(counts[a.split].histories / 16);
  const delta = {
    cleanPositives: b.quality.cleanPositives - a.quality.cleanPositives,
    durable: b.quality.durable - a.quality.durable,
    cleanControls: b.quality.cleanControls - a.quality.cleanControls,
    spurious: b.quality.spurious - a.quality.spurious,
    ambientTargets: b.cost.ambientTargets - a.cost.ambientTargets,
    plannedPages: b.cost.plannedPages - a.cost.plannedPages,
    pendingClaims: b.cost.pendingClaims - a.cost.pendingClaims,
    reviewBytes: b.cost.reviewBytes - a.cost.reviewBytes,
  };
  const checks = {
    validControl: valid(a),
    validCandidate: valid(b),
    cleanGain: delta.cleanPositives >= minimumGain,
    moreDurable: delta.durable > 0,
    preserveControls: delta.cleanControls >= 0,
    preservePrecision: delta.spurious <= 0,
    noMoreIncidental: delta.ambientTargets <= 0,
    boundedWork: delta.plannedPages <= delta.durable,
  };
  return {
    protocol: a.protocol,
    split: a.split,
    methodHash: a.methodHash,
    inputHash: a.inputHash,
    minimumGain,
    delta,
    checks,
    accepted: Object.values(checks).every(Boolean),
  };
}
