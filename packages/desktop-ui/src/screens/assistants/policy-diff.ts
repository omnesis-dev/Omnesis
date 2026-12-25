// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { DiffLine, Span } from "../../protocol/shapes.js";

type Kind = "same" | "removed" | "added";
interface Change<T> {
  readonly kind: Kind;
  readonly value: T;
}

/** A whole policy that changed everywhere still compares in bounded time. */
const MAX_LINE_CELLS = 250_000;
const MAX_CHARACTER_CELLS = 40_000;
/** Unchanged lines kept around each change. */
const CONTEXT = 2;
const PAGE = 1_000;

/**
 * The longest common subsequence as an edit script; past the bound, the common start and end with
 * everything between them removed and then added.
 */
function compare<T>(before: readonly T[], after: readonly T[], maxCells: number): Change<T>[] {
  const rows = before.length;
  const columns = after.length;
  const as =
    (kind: Kind) =>
    (value: T): Change<T> => ({ kind, value });
  if (rows * columns > maxCells) {
    let start = 0;
    while (start < rows && start < columns && before[start] === after[start]) start++;
    let end = 0;
    const left = Math.min(rows, columns) - start;
    while (end < left && before[rows - 1 - end] === after[columns - 1 - end]) end++;
    return [
      ...before.slice(0, start).map(as("same")),
      ...before.slice(start, rows - end).map(as("removed")),
      ...after.slice(start, columns - end).map(as("added")),
      ...before.slice(rows - end).map(as("same")),
    ];
  }
  const width = columns + 1;
  const table = new Uint32Array((rows + 1) * width);
  for (let left = rows - 1; left >= 0; left--) {
    for (let right = columns - 1; right >= 0; right--) {
      const at = left * width + right;
      table[at] =
        before[left] === after[right]
          ? table[at + width + 1]! + 1
          : Math.max(table[at + width]!, table[at + 1]!);
    }
  }
  const changes: Change<T>[] = [];
  let left = 0;
  let right = 0;
  while (left < rows && right < columns) {
    if (before[left] === after[right]) {
      changes.push({ kind: "same", value: before[left++]! });
      right++;
    } else if (table[(left + 1) * width + right]! >= table[left * width + right + 1]!) {
      changes.push({ kind: "removed", value: before[left++]! });
    } else changes.push({ kind: "added", value: after[right++]! });
  }
  return [
    ...changes,
    ...before.slice(left).map(as("removed")),
    ...after.slice(right).map(as("added")),
  ];
}

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });
/** The characters as a reader sees them, so that an accent or an emoji is never cut in two. */
const charactersOf = (text: string): string[] =>
  Array.from(characters.segment(text), ({ segment }) => segment);

/** One side of a replaced line, with the characters that differ marked. */
function spansOf(changes: readonly Change<string>[], kind: Kind): Span[] {
  const spans: { text: string; highlight?: boolean }[] = [];
  for (const change of changes) {
    if (change.kind !== "same" && change.kind !== kind) continue;
    const highlight = change.kind !== "same";
    const last = spans.at(-1);
    if (last && (last.highlight ?? false) === highlight) last.text += change.value;
    else spans.push({ text: change.value, ...(highlight ? { highlight } : {}) });
  }
  return spans;
}

const plain = (kind: Kind, text: string): DiffLine => ({ kind, spans: [{ text }] });

function lines(before: string, after: string): DiffLine[] {
  const changes = compare(before.split("\n"), after.split("\n"), MAX_LINE_CELLS);
  const result: DiffLine[] = [];
  for (let index = 0; index < changes.length;) {
    const change = changes[index]!;
    if (change.kind === "same") {
      result.push(plain("same", change.value));
      index++;
      continue;
    }
    const removed: string[] = [];
    const added: string[] = [];
    for (; index < changes.length && changes[index]!.kind !== "same"; index++) {
      (changes[index]!.kind === "removed" ? removed : added).push(changes[index]!.value);
    }
    const paired = Math.min(removed.length, added.length);
    for (let pair = 0; pair < paired; pair++) {
      const changed = compare(
        charactersOf(removed[pair]!),
        charactersOf(added[pair]!),
        MAX_CHARACTER_CELLS,
      );
      for (const kind of ["removed", "added"] as const) {
        result.push({ kind, spans: spansOf(changed, kind) });
      }
    }
    result.push(
      ...removed.slice(paired).map((text) => plain("removed", text)),
      ...added.slice(paired).map((text) => plain("added", text)),
    );
  }
  return result;
}

/** The same lines, each with its place in the texts that hold it. */
function numbered(all: readonly DiffLine[]): DiffLine[] {
  let before = 0;
  let after = 0;
  return all.map((line) => ({
    ...line,
    ...(line.kind === "added" ? {} : { before: ++before }),
    ...(line.kind === "removed" ? {} : { after: ++after }),
  }));
}

export interface TextChanges {
  readonly added: number;
  readonly removed: number;
  /** Every changed line, with unchanged runs left out, split so that no page is too long. */
  readonly pages: readonly (readonly DiffLine[])[];
}

/** What turns one policy text into another. No change is ever left out. */
export function textChanges(before: string, after: string): TextChanges {
  const all = numbered(lines(before, after));
  const rows: DiffLine[] = [];
  for (let index = 0; index < all.length;) {
    if (all[index]!.kind !== "same") {
      rows.push(all[index++]!);
      continue;
    }
    const start = index;
    while (all[index]?.kind === "same") index++;
    const run = all.slice(start, index);
    const omitted = run.length - CONTEXT * 2;
    if (omitted <= 1) rows.push(...run);
    else {
      const text = `${omitted} unchanged lines`;
      rows.push(
        ...run.slice(0, CONTEXT),
        { kind: "gap", spans: [{ text }] },
        ...run.slice(-CONTEXT),
      );
    }
  }
  const pages: DiffLine[][] = [];
  for (let start = 0; start === 0 || start < rows.length; start += PAGE) {
    pages.push(rows.slice(start, start + PAGE));
  }
  const count = (kind: Kind): number => rows.filter((row) => row.kind === kind).length;
  return { added: count("added"), removed: count("removed"), pages };
}
