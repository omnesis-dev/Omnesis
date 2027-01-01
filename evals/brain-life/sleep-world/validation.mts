// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { digest, prefix, rowId, worldId, type Row, type Split, type World } from "./material.mjs";
import { locate } from "./registry.mjs";
import { prompt, schedule, world } from "./prefix.mjs";
import { questions } from "./questions.mjs";
import type { PairKey } from "./assessment.mjs";

const tokens = (s: string) =>
  new Set(
    s
      .normalize("NFKC")
      .toLowerCase()
      .match(/\p{L}+/gu),
  );
const time = (s: string) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
// Changes to a sealed question, original, clock, pair or answer require an
// explicit new measurement. Never compare scores across different digests.
const pins = {
  dev: "e140266c0a8af978531b056d2d2cc7ec984899cb640ef6cccc67fdebefb92715",
  holdout: "3682281b21e7b193773a12cf9cab4f884f898d2aa0354a1cfa281271178fabb4",
};

export function audit(split: Split, keys: Record<string, PairKey>) {
  const ids = schedule(split);
  let records = 0,
    edits = 0,
    deletions = 0,
    stages = 0,
    unknown = 0,
    minPrior = Infinity,
    alternatives = 0,
    noSharedLongWord = 0;
  const positions = [0, 0, 0, 0];
  const kinds = new Set<string>();
  const entries = new Set<string>();
  const check = (condition: boolean, reason: string) => {
    if (!condition) throw Error("Invalid sleep-world " + split + " / " + reason);
  };
  const receipts = ids.map((id) => {
    const { life, arm } = locate(split, id);
    const source = world(split, id);
    const q = questions[split][life.slug];
    const pair = keys[life.slug];
    const key = pair.arms[arm];
    entries.add(life.slug);
    kinds.add(pair.kind);
    const last = source.stages.at(-1)!;
    check(
      source.stages.length >= 4 &&
        q.endsWith("?") &&
        Date.parse(last.at) - Date.parse(source.stages[0].at) >= 60 * 86_400_000,
      "schedule",
    );
    stages += source.stages.length;
    let previous = "";
    const known = new Map<string, Row>();
    const retired = new Set<string>();
    const latest = new Map<string, string>();
    const earlier = new Set<string>();
    for (const stage of source.stages) {
      check(time(stage.at) && previous < stage.at && stage.upserts.length > 0, "clock");
      const ids = [...stage.removes, ...stage.upserts.map((row) => row.id)];
      check(new Set(ids).size === ids.length, "duplicate operation");
      for (const row of stage.upserts) {
        const old = known.get(row.id);
        check(
          !retired.has(row.id) && !!row.title.trim() && row.content.length >= 60,
          "empty source",
        );
        check(
          time(row.updated) &&
            previous < row.updated &&
            row.updated <= stage.at &&
            row.created === (old?.created ?? row.updated),
          "version",
        );
        check(!/[‹›]/u.test(row.content) && old?.content !== row.content, "body");
        if (stage !== last)
          for (const token of tokens(row.title + " " + row.content)) earlier.add(token);
        if (old) edits++;
        else records++;
        known.set(row.id, row);
        latest.set(row.id, stage.at);
      }
      for (const remove of stage.removes) {
        check(known.delete(remove), "removal");
        retired.add(remove);
        deletions++;
      }
      previous = stage.at;
    }
    check(
      known.size >= 6 &&
        isDeepStrictEqual(prefix(source, source.stages.length), [...known.values()]),
      "snapshot",
    );
    const twin = world(split, worldId(life, arm === 0 ? 1 : 0));
    const changed = singleChange(source, twin);
    check(
      !!changed &&
        isDeepStrictEqual(last, twin.stages.at(-1)) &&
        prompt(split, id) === prompt(split, twin.id),
      "counterfactual",
    );
    check(pair.arms[0].answer !== pair.arms[1].answer, "unchanged result");
    const options = pair.options;
    const lower = options.map((name) => name.toLowerCase());
    const questionTerms = tokens(q);
    check(
      new Set(lower).size === options.length &&
        options.length === 4 &&
        lower.every(
          (name) => /^[a-z]+$/.test(name) && !earlier.has(name) && !questionTerms.has(name),
        ),
      "shortcut",
    );
    const index = options.indexOf(key.answer);
    if (key.answer === "UNKNOWN") unknown++;
    else {
      check(index >= 0, "answer label");
      positions[index]++;
    }
    const witnesses = new Set<string>();
    const priorNights: Set<string>[] = [];
    let decision = 0;
    let overlap = false;
    for (const slot of key.proof) {
      check(slot.length >= 1, "empty witness group");
      if (slot.length > 1) alternatives++;
      const nights = new Set<string>();
      for (const [ref, anchor] of slot) {
        const rid = rowId(life, ref);
        const row = known.get(rid);
        check(
          !witnesses.has(rid) &&
            !!row &&
            anchor.trim() === anchor &&
            anchor.length >= 12 &&
            anchor.length <= 1024 &&
            row.content.includes(anchor),
          "original",
        );
        witnesses.add(rid);
        nights.add(latest.get(rid)!);
        if (latest.get(rid) === last.at) {
          decision++;
          const labels =
            row!.content
              .normalize("NFKC")
              .toLowerCase()
              .match(/\p{L}+/gu) ?? [];
          const quoted = tokens(anchor);
          check(
            slot.length === 1 &&
              isDeepStrictEqual(
                labels.filter((term) => lower.includes(term)),
                lower,
              ) &&
              (index < 0
                ? lower.filter((label) => quoted.has(label)).length >= 2
                : quoted.has(lower[index])),
            "offer",
          );
        } else {
          const terms = tokens(row!.title + " " + row!.content);
          if ([...terms].some((word) => word.length >= 6 && questionTerms.has(word)))
            overlap = true;
        }
      }
      if (!nights.has(last.at)) priorNights.push(nights);
    }
    if (!overlap) noSharedLongWord++;
    // Even when proof slots admit alternatives, no single stage can cover
    // the past of an answerable world.
    const singleNight =
      priorNights.length === 0 ||
      [...priorNights[0]].some((night) => priorNights.every((nights) => nights.has(night)));
    check(
      decision === 1 && priorNights.length > 0 && (index < 0 || !singleNight),
      "independent support",
    );
    check(!changed || witnesses.has(changed) || retired.has(changed), "irrelevant intervention");
    if (index >= 0) minPrior = Math.min(minPrior, key.proof.length - 1);
    return digest({ source, question: prompt(split, id), pair });
  });
  check(
    ids.length >= 24 &&
      entries.size * 2 === ids.length &&
      entries.size === Object.keys(keys).length &&
      entries.size === Object.keys(questions[split]).length,
    "coverage",
  );
  check(positions.every((n) => n === positions[0]) && unknown * 4 === ids.length, "balance");
  check(noSharedLongWord === ids.length, "lexical overlap");
  const fingerprint = digest(["sleep-world-v1", split, receipts]);
  if (fingerprint !== pins[split]) throw Error("Changed sleep-world " + split + " roster");
  return {
    version: 1,
    digest: fingerprint,
    worlds: ids.length,
    pairs: entries.size,
    stages,
    records,
    edits,
    deletions,
    unanswerable: unknown,
    minPrior,
    alternatives,
    noSharedLongWord,
    positions,
    kinds: kinds.size,
  };
}

function singleChange(a: World, b: World) {
  const changes: string[] = [];
  if (a.stages.length !== b.stages.length) return;
  for (const [i, left] of a.stages.entries()) {
    const right = b.stages[i];
    if (left.at !== right.at || left.upserts.length !== right.upserts.length) return;
    for (const [j, row] of left.upserts.entries()) {
      const next = right.upserts[j];
      if (!isDeepStrictEqual({ ...row, content: next.content }, next)) return;
      if (row.content !== next.content) changes.push(row.id);
    }
    for (const id of new Set([...left.removes, ...right.removes]))
      if (left.removes.includes(id) !== right.removes.includes(id)) changes.push(id);
  }
  if (changes.length !== 1) return;
  const uid = changes[0];
  const active = (w: World) => prefix(w, w.stages.length).find((row) => row.id === uid);
  if (!isDeepStrictEqual(active(a), active(b))) return uid;
  return undefined;
}
