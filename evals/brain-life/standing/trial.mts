// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { requireCandidate } from "../qualification-custody.mjs";
import { catalog, type Split } from "./cases.mjs";
import { assess, report } from "./score.mjs";
import { timeline } from "./timeline.mjs";

async function run(split: Split) {
  const { rows, keys, digest } = catalog(split);
  const series = [];
  for (const [i, row] of rows.entries()) {
    const key = keys[i]!;
    const kind = key[0];
    const replay = await timeline(row, kind === "change" || kind === "retract");
    series.push({
      kind,
      linked: row[5][1] === "N",
      routed: replay.routed,
      rows: replay.observed.map((o) => assess(row, key, replay, o)),
    });
  }
  return {
    version: "owner-standing-v1",
    split,
    digest,
    node: process.version,
    icu: process.versions.icu,
    ...report(series),
  };
}
export const demo = () => run("demo");

if (import.meta.main) {
  const [split, sha, ...rest] = process.argv.slice(2);
  if (
    rest.length ||
    (split !== "demo" && split !== "sealed") ||
    (split === "demo" ? sha !== undefined : !sha?.match(/^[a-f0-9]{40}$/))
  )
    throw Error("Expected demo or sealed with frozen commit");
  try {
    if (sha) requireCandidate(sha);
    const result = await run(split);
    if (sha) requireCandidate(sha);
    process.stdout.write(JSON.stringify({ ...result, sha }) + "\n");
  } catch {
    throw Error("Invalid standing trial");
  }
}
