// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { prefix, type Row, type World } from "./material.mjs";

// Each slot needs an independent witness. Multiple entries in one slot
// are substitutes. A second copy of one fact cannot fill another slot.
export type Span = [id: string, anchor: string];
export type Key = { answer: string; proof: Span[][] };
export type PairKey = { kind: string; options: string[]; arms: [Key, Key] };
export type Citation = { id: string; quote: string; updated?: string; readCount?: number };
export type Read = { id: string; content: string; updated?: string; offset?: number };
export type Submission = { answer: string; citations: Citation[]; reads: Read[] };

const canonical = (text: string) => text.trim().replace(/\.$/u, "").trim().toLowerCase();

// Only current original bodies count. A partial delivery needs both its
// exact position and current revision. A snippet hit is never a receipt.
function current(row: Row | undefined, read: Read) {
  if (
    !row ||
    typeof read.content !== "string" ||
    !read.content ||
    (read.updated !== undefined && read.updated !== row.updated)
  )
    return false;
  if (read.offset === undefined) return read.content === row.content;
  return (
    read.updated === row.updated &&
    Number.isSafeInteger(read.offset) &&
    read.offset >= 0 &&
    row.content.startsWith(read.content, read.offset)
  );
}

function witnesses(key: Key) {
  return new Map(
    key.proof.flatMap((slot, i) => slot.map(([id, anchor]) => [id, { i, anchor }] as const)),
  );
}

export function assess(world: World, key: Key, { answer, citations, reads }: Submission) {
  const rows = new Map(prefix(world, world.stages.length).map((row) => [row.id, row]));
  const proof = witnesses(key);
  const hits = new Set<number>();
  const available = new Set<number>();
  let contamination = 0,
    invalid = 0;
  const delivered = reads.map((read) => {
    if (!current(rows.get(read.id), read)) {
      contamination++;
      return;
    }
    const target = proof.get(read.id);
    if (target && read.content.includes(target.anchor)) available.add(target.i);
    return read;
  });
  for (const { id, quote, updated, readCount = reads.length } of citations) {
    if (
      typeof quote !== "string" ||
      !quote.trim() ||
      (updated !== undefined && rows.get(id)?.updated !== updated) ||
      !Number.isSafeInteger(readCount) ||
      readCount < 0 ||
      readCount > reads.length ||
      !delivered.some((read, i) => i < readCount && read?.id === id && read.content.includes(quote))
    ) {
      invalid++;
      continue;
    }
    const target = proof.get(id);
    if (target && quote.includes(target.anchor)) hits.add(target.i);
  }
  const useful = hits.size;
  const required = key.proof.length;
  const extra = citations.length - useful;
  const correct = canonical(answer) === canonical(key.answer);
  const grounded = useful === required && invalid === 0 && contamination === 0;
  return {
    correct,
    grounded,
    strict: correct && grounded && !extra,
    useful,
    required,
    extra,
    invalid,
    contamination,
    available: available.size,
    readCount: reads.length,
    abstained: canonical(answer) === "unknown",
    unanswerable: key.answer === "UNKNOWN",
    supportRecall: useful / required,
    supportPrecision: citations.length ? useful / citations.length : 0,
  };
}

// Score *after* the experiment. Freeze every bundle before the final
// event or question is available. This measures evidence retained together
// in an artifact, not semantic entailment of any generated text.
export function preparation(world: World, key: Key, bundles: readonly (readonly Citation[])[]) {
  const rows = new Map(prefix(world, world.stages.length - 1).map((row) => [row.id, row]));
  const prior = key.proof.filter((slot) => slot.every(([id]) => rows.has(id)));
  const proof = witnesses({ ...key, proof: prior });
  const covered = new Set<number>();
  let joint = 0,
    extra = 0,
    invalid = 0;
  let smallestComplete: number | null = null;
  for (const bundle of bundles) {
    const together = new Set<number>();
    for (const { id, quote, updated } of bundle) {
      const target = proof.get(id);
      const row = rows.get(id);
      if (
        typeof quote !== "string" ||
        !quote.trim() ||
        !row?.content.includes(quote) ||
        (updated !== undefined && updated !== row.updated)
      )
        invalid++;
      else if (!target || !quote.includes(target.anchor) || together.has(target.i)) extra++;
      else {
        together.add(target.i);
        covered.add(target.i);
      }
    }
    joint = Math.max(joint, together.size);
    if (together.size === prior.length) {
      smallestComplete = Math.min(smallestComplete ?? Infinity, bundle.length);
    }
  }
  const required = prior.length;
  const eligible = required >= 2;
  const linked = eligible && joint === required && invalid === 0;
  return {
    required,
    covered: covered.size,
    joint,
    extra,
    invalid,
    eligible,
    linked,
    smallestComplete,
    preciseLink: linked && smallestComplete === required,
  };
}

export function contrast(
  first: Submission,
  second: Submission,
  a: ReturnType<typeof assess>,
  b: ReturnType<typeof assess>,
) {
  return {
    changed: canonical(first.answer) !== canonical(second.answer),
    bothCorrect: a.correct && b.correct,
    bothGrounded: a.grounded && b.grounded,
    bothStrict: a.strict && b.strict,
  };
}
