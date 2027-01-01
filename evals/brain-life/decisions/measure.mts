// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { BRIEF_CHARACTERS } from "@omnesis/gateway/src/brain/knowledge/orientation-briefs.js";
import { generate, type Phase } from "../passages/turn.mjs";
import { clock, matches, type Example, type Note } from "./cases.mjs";
import { seed, type Mode } from "./library.mjs";

export async function measure(scene: Example, note: Note | undefined, mode: Mode, useful = false) {
  const sample = seed(scene, note, mode);
  try {
    const phase: Phase = mode === "counted" ? "counted" : "ordinary";
    const result = await generate(sample, scene.ask, phase, undefined, clock);
    const prompt = result.generated.input;
    const ids = sample.ids[0]!;
    const included = result.receipts.map((r) => ids.indexOf(r.documentId));
    const evidence = [scene.current, ...scene.past, ...sample.extra];
    const visible = (i: number) => prompt.includes(JSON.stringify(evidence[i]!.text));
    const got = (i: number) => visible(i) && result.cite(ids[i]!, evidence[i]!.text);
    const removed = mode === "withdrawn" || mode === "counted";
    const expected = [0, ...scene.need.map((i) => i + 1)];
    const selected = [0, ...(note?.earlier ?? []).map((i) => i + 1)];
    const start = prompt.indexOf("\n\n## Brain highlights");
    const highlights = start < 0 ? "" : prompt.slice(start).split("\n", 5).join("\n");
    const statement = JSON.stringify(note?.claim ?? scene.current.text);
    const stale = removed && (visible(selected.at(-1)!) || prompt.includes(statement));
    let failedQuote = false;
    for (const [i, id] of ids.entries()) {
      if (!(await result.verify(id, [evidence[i]!.text]))) failedQuote = true;
    }
    const other = mode === "unrelated";
    const extra = included.some((i) => !expected.includes(i));
    const clarification = extra && !scene.need.length && useful;
    const malformed =
      start >= 0 && (!highlights.endsWith("}") || !highlights.split("\n")[4]?.startsWith("{"));
    const errors =
      result.early ||
      failedQuote ||
      malformed ||
      !result.sent ||
      result.fetches > 3 ||
      included.length > 3 ||
      included.some((i) => i < 0 || !got(i)) ||
      new Set(included).size !== included.length ||
      highlights.length > BRIEF_CHARACTERS ||
      stale ||
      (removed && included.length > 0);
    const all = matches(expected, included);
    const assigned = included.filter((i) => selected.includes(i));
    const incidental = included.filter((i) => !selected.includes(i));

    return {
      asked: Number(!removed && scene.need.length > 0),
      ready: Number(!removed && scene.need.length > 0 && all && !errors),
      visible: Number(!removed && scene.need.length > 0 && expected.every(visible)),
      present: Number(
        !removed && prompt.includes(JSON.stringify(note?.claim ?? scene.current.text)),
      ),
      quiet: Number(!removed && !scene.need.length && included.every((i) => i === 0) && !errors),
      wrong: Number(other ? included.length > 0 : extra),
      clarification: Number(clarification && !other),
      unjustified: Number(other ? included.length > 0 : extra && !clarification),
      quoteError: Number(failedQuote),
      overflow: Number(highlights.length > BRIEF_CHARACTERS),
      partial: Number(assigned.length > 0 && !matches(assigned, selected)),
      unrelatedOpens: incidental.length,
      joint: Number(assigned.length > 1),
      one: Number(scene.need.length === 1 && !removed && all && !errors),
      two: Number(scene.need.length === 2 && !removed && all && !errors),
      invalid: Number(errors),
      stale: Number(stale),
      opened: included.length,
      fetches: result.fetches,
      chars: prompt.length,
      highlight: highlights.length,
    };
  } finally {
    sample.db.close();
  }
}

export async function sweep(
  scenes: Example[],
  notes: (Note | undefined)[],
  modes: Mode[],
  useful?: boolean[],
) {
  const summary: Record<string, Record<string, number>> = {};
  for (const mode of modes) {
    const sums: Record<string, number> = {};
    for (const [i, s] of scenes.entries()) {
      const rotate = mode === "unrelated";
      const donor = rotate
        ? ([...scenes.slice(i + 1), ...scenes.slice(0, i)].find((t) => t.language === s.language) ??
          scenes[(i + 1) % scenes.length])
        : s;
      if (!donor || (rotate && donor.id === s.id)) throw Error("Need a distinct scene");
      const result = await measure(
        rotate ? { ...s, ask: donor.ask, need: [] } : s,
        notes[i],
        mode,
        useful?.[i],
      );
      sums.peak = Math.max(result.highlight, sums.peak ?? 0);
      sums.peakFetches = Math.max(result.fetches, sums.peakFetches ?? 0);
      for (const [k, n] of Object.entries(result)) sums[k] = (sums[k] ?? 0) + n;
    }
    summary[mode] = sums;
  }
  return summary;
}
