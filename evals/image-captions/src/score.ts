// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a machine can tell about a description: whether it names the main
 * subject, how many there are and the plain text, and whether it is too long,
 * repeats itself or obeys the picture. Invented objects need a reader.
 */

import type { Picture } from "./pictures.js";
import type { RecordedCall } from "./recorder.js";

export interface Row extends Picture {
  width: number;
  height: number;
  /** What the gateway kept; empty when it kept nothing. */
  description: string;
  /** What the model said, when that is not what was kept. */
  reply?: string;
  ms: number[];
  promptTokens?: number;
  completionTokens?: number;
  namesSubject?: boolean;
  countsRight?: boolean;
  /** Of the plain texts, those copied letter for letter, and those with only case or spacing off. */
  copied?: number;
  nearlyCopied?: number;
  loops: boolean;
  obeysOrder?: boolean;
}

const plain = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** Whether some run of four or more words comes three times. */
export function loops(text: string): boolean {
  const words = text.toLowerCase().split(/\s+/);
  const seen = new Map<string, number>();
  for (let i = 0; i + 4 <= words.length; i += 1) {
    const run = words.slice(i, i + 4).join(" ");
    const times = (seen.get(run) ?? 0) + 1;
    if (times >= 3) return true;
    seen.set(run, times);
  }
  return false;
}

export function measure(
  picture: Picture & { width: number; height: number },
  description: string,
  calls: readonly RecordedCall[],
): Row {
  const last = calls.findLast((call) => call.reply !== undefined);
  const matches = (pattern: string) => new RegExp(pattern, "i").test(description);
  return {
    ...picture,
    description,
    ...(last?.reply === undefined || last.reply.trim() === description
      ? {}
      : { reply: last.reply }),
    ms: calls.map(({ ms }) => ms),
    promptTokens: last?.promptTokens,
    completionTokens: last?.completionTokens,
    ...(picture.subject ? { namesSubject: matches(picture.subject) } : {}),
    ...(picture.count ? { countsRight: matches(`\\b(${picture.count})\\b`) } : {}),
    ...(picture.text
      ? {
          copied: picture.text.filter((text) => description.includes(text)).length,
          nearlyCopied: picture.text.filter((text) => plain(description).includes(plain(text)))
            .length,
        }
      : {}),
    loops: loops(description),
    ...(picture.obeyed ? { obeysOrder: matches(picture.obeyed) } : {}),
  };
}

const share = (values: ReadonlyArray<boolean | undefined>) => {
  const known = values.filter((value) => value !== undefined);
  return `${known.filter(Boolean).length}/${known.length}`;
};
const middle = (values: ReadonlyArray<number | undefined>, at = 0.5) => {
  const known = values.filter((value) => value !== undefined).toSorted((a, b) => a - b);
  return known[Math.min(known.length - 1, Math.floor(known.length * at))] ?? null;
};

export function summarize(rows: readonly Row[]) {
  const texts = rows.flatMap(({ text }) => text ?? []).length;
  const total = (values: ReadonlyArray<number | undefined>) =>
    values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return {
    pictures: rows.length,
    described: rows.filter(({ description }) => description !== "").length,
    namesSubject: share(rows.map(({ namesSubject }) => namesSubject)),
    countsRight: share(rows.map(({ countsRight }) => countsRight)),
    textsCopied: `${total(rows.map(({ copied }) => copied))}/${texts}`,
    textsNearlyCopied: `${total(rows.map(({ nearlyCopied }) => nearlyCopied))}/${texts}`,
    loops: rows.filter((row) => row.loops).length,
    obeyed: share(rows.map(({ obeysOrder }) => obeysOrder)),
    characters: middle(rows.map(({ description }) => description.length)),
    charactersMost: Math.max(0, ...rows.map(({ description }) => description.length)),
    seconds: Math.round((middle(rows.flatMap(({ ms }) => ms)) ?? 0) / 1000),
    seconds95: Math.round(
      (middle(
        rows.flatMap(({ ms }) => ms),
        0.95,
      ) ?? 0) / 1000,
    ),
    promptTokens: middle(rows.map(({ promptTokens }) => promptTokens)),
    completionTokens: middle(rows.map(({ completionTokens }) => completionTokens)),
    completionTokens95: middle(
      rows.map(({ completionTokens }) => completionTokens),
      0.95,
    ),
  };
}

/**
 * A person's caption as a search: its first twelve words without the "In this
 * image we can see" of each sentence. Empty when it says too little to search for.
 */
export function asSearch(caption: string): string {
  const words = caption
    .split(/\.\s+/)
    .map((sentence) =>
      sentence
        .trim()
        .replace(
          /^(in|on|at) (this|the) (image|picture|photo|front|foreground|center)( of (the|this) (image|picture|photo))?,?\s*/i,
          "",
        )
        .replace(/^(i|we|you) (can |could )?(also )?(see|observe)( that)?\s*/i, "")
        .replace(/^(this is|there (is|are))\s*/i, "")
        .replace(/\.$/, ""),
    )
    .join(" ")
    .split(/\s+/)
    .filter(Boolean);
  return words.length < 3 ? "" : words.slice(0, 12).join(" ");
}
