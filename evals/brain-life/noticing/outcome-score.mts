// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { Scene } from "./trial.mjs";

const count = z.number().int().nonnegative();
const flag = z.boolean();
const text = z.string().min(1);
const note = z.strictObject({
  summary: text,
  why: z.string(),
  citations: z.array(count).min(1),
  quotes: z.array(z.strictObject({ row: count, passage: text })).min(1),
});
const trace = z
  .strictObject({
    calls: count,
    sample: flag,
    reads: count,
    searches: count,
    failed: count,
    noted: count,
    listed: flag,
    units: count,
    proposed: count,
    seen: z.array(count),
    saved: z.array(note).max(1),
  })
  .refine((x) => x.saved.length === x.noted && x.proposed >= x.noted);
const usage = z
  .strictObject({ input: count, cached: count, output: count, calls: count })
  .refine((x) => x.input >= x.cached);
export const receipt = z
  .strictObject({ usage, trace: trace.optional() })
  .refine((r) => !r.trace || r.trace.calls === r.usage.calls);
export type Receipt = z.infer<typeof receipt>;
type Trace = z.infer<typeof trace>;

export type Trial = { scene: Scene; preview: boolean };

export function evaluate({ scene }: Trial, t?: Trace) {
  const [pair] = scene.pairs;
  if (scene.pairs.length > 1) throw Error("Only one target per night");
  const quiet = !pair;
  const rows = pair?.map((id) => scene.records.findIndex((r) => r.id === id)) ?? [];
  const saved = t?.saved[0];
  const exact =
    !!saved &&
    !quiet &&
    saved.citations.length === 2 &&
    rows.every((i) => saved.citations.includes(i));
  const literal =
    !!saved &&
    saved.citations.every((i) => saved.quotes.some((q) => q.row === i)) &&
    saved.quotes.every(
      (q) => saved.citations.includes(q.row) && scene.records[q.row]?.body.includes(q.passage),
    );
  // Count only full bodies that appeared in a single result. The gateway
  // separately checks its own read receipts, including multipage reads.
  const read = !!t && !quiet && rows.every((i) => t.seen.includes(i));
  const grounded = read && literal && exact && !!t?.listed;
  return {
    positive: !quiet,
    interrupted: !t,
    previewed: !!t?.sample,
    proposed: !!t?.proposed,
    wrong: !!saved && !exact,
    exact,
    read,
    literal,
    grounded,
    unquoted: !!saved && !literal,
    quiet: !!t && quiet && !saved,
    alarm: quiet && !!saved,
    errors: t?.failed ?? 0,
    searches: t?.searches ?? 0,
    reads: t?.reads ?? 0,
    saved: t?.noted ?? 0,
    units: t?.units ?? 0,
  };
}

export function score(trials: Trial[], receipts: (Receipt | undefined)[]) {
  const summaries = receipts.map((r, i) => ({
    ...evaluate(trials[i]!, r?.trace),
    ...(r?.usage ?? { input: 0, cached: 0, output: 0, calls: 0 }),
  }));
  const totals = (preview: boolean) => {
    const arm = summaries.filter((_, i) => trials[i]!.preview === preview);
    const acc: Record<string, number> = { assigned: arm.length };
    for (const metrics of arm)
      for (const [k, n] of Object.entries(metrics)) acc[k] = (acc[k] ?? 0) + Number(n);
    return acc;
  };
  const paired = { complete: 0, gained: 0, lost: 0, newAlarm: 0, avoided: 0 };
  for (let i = 0; i + 1 < receipts.length; i += 2) {
    if (
      trials[i]!.scene.id !== trials[i + 1]!.scene.id ||
      trials[i]!.preview === trials[i + 1]!.preview
    )
      throw Error("Unpaired trials");
    const a = summaries[i + Number(trials[i]!.preview)]!;
    const b = summaries[i + Number(!trials[i]!.preview)]!;
    if (a.interrupted || b.interrupted) continue;
    paired.complete++;
    if (!a.grounded && b.grounded) paired.gained++;
    if (a.grounded && !b.grounded) paired.lost++;
    if (!a.alarm && b.alarm) paired.newAlarm++;
    if (a.alarm && !b.alarm) paired.avoided++;
  }
  return {
    assigned: trials.length,
    started: receipts.length,
    ordinary: totals(false),
    preview: totals(true),
    paired,
  };
}
