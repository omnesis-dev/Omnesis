// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isolate } from "../gateway.mjs";
import { collection, collections, transfer } from "./cross.mjs";
import { byType, crowded, delivery, readWriters, type Exposure } from "./delivery.mjs";
import { supplied } from "./library.mjs";
import { banks } from "./run.mjs";

export function independent() {
  const lives = [...banks(), ...collections.map(collection), ...transfer.map(collection)];
  const seen = new Set<string>();
  for (const { h, questions } of lives) {
    for (const t of [
      ...questions.map((x) => x.q),
      ...h.pages.map((p) => p.title),
      ...[...h.rows.values()].map((r) => r.body),
    ]) {
      const digest = t
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}]/gu, "");
      if (!digest || seen.has(digest)) throw Error("Non-independent histories");
      seen.add(digest);
    }
  }
}

export async function run(root?: string, later = false) {
  independent();
  const writers = root ? await readWriters(root, later) : undefined;
  const normal: Exposure[] = [],
    short: Exposure[] = [],
    busy: Exposure[] = [];
  const libraries = [];
  for (const letter of later ? transfer : collections) {
    const stories = collection(letter);
    const h = stories.h;
    const edition = writers?.edition(letter, h) ?? supplied(h);
    const trials = await delivery(stories, edition);
    normal.push(...trials);
    short.push(...(await delivery(stories, edition, 2000)));
    for (const part of crowded(stories)) busy.push(...(await delivery(part, edition)));
    libraries.push({ letter, ...byType(trials).summary });
  }
  return {
    libraries,
    writer: writers?.summaries,
    ordinary: byType(normal),
    short: byType(short),
    busy: byType(busy),
  };
}

if (import.meta.main) {
  const [selection, root, ...rest] = process.argv.slice(2);
  const later = selection?.startsWith("later-") ?? false;
  const mode = later ? selection?.slice(6) : selection;
  if (
    rest.length ||
    !(
      (mode === "supplied" && !root) ||
      (mode === "written" &&
        root &&
        !process.env.CI &&
        !process.env.VITEST &&
        process.env.NODE_ENV !== "test")
    )
  )
    throw Error("Expected [later-]supplied or [later-]written /private/study");
  const restore = isolate();
  try {
    process.stdout.write(JSON.stringify(await run(root, later)) + "\n");
  } finally {
    restore();
  }
}
