// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { arms, decide, receipt } from "./reader.mjs";
import { schedule } from "./run.mjs";
import { mark } from "./scoring.mjs";
import { episodes, hash, type View, variations } from "./world.mjs";

const reading = z.object({
  subjects: z.array(z.object({ identity: z.string(), source: z.string(), file: z.string() })),
});
const codes = (s: string) => s.match(/\b[A-Z]{3}-\d{5}\b/gu) ?? [];

/** An exact final citation set can hide a swap. Independently verify
 * every proposed pairing against the visible references. A subject
 * without a proposed detail has no association to check. */
export function associations(view: View, answer: unknown) {
  const parsed = reading.safeParse(answer);
  if (!parsed.success) return;
  let wrong = 0,
    links = 0;
  const used = new Set<string>();
  for (const row of parsed.data.subjects) {
    const id = row.source || row.file;
    if (!id) continue;
    links++;
    const body = view.records.find((r) => r.id === row.identity && r.title)?.body;
    const detail = row.source
      ? view.records.find((r) => r.id === row.source && !r.title)?.body
      : view.cabinet.find((r) => r.id === row.file)?.title;
    const key = codes(body ?? ""),
      target = codes(detail ?? "");
    if (used.has(id) || key.length !== 1 || target.length !== 1 || key[0] !== target[0]) wrong++;
    used.add(id);
  }
  return { links, wrong };
}

if (import.meta.main) {
  const session = argumentsFor(["study", "transfer"] as const);
  if (session.mode !== "report") throw Error("Offline reports only");
  const content = readFileSync(new URL(session.bank + ".json", import.meta.url), "utf8");
  const packets = schedule(episodes(JSON.parse(content))).map(({ arm, index, unit }) => ({
    arm,
    dir: join(session.root, arm + "-" + index),
    unit,
  }));
  // Match the original sealed experiment without editing any of its
  // rules. The extra diagnostic never changes a recorded action or score.
  const plan = {
    dataset: hash(content),
    shapes: arms.map(receipt),
    requests: packets.map(({ arm, unit }) => [arm, hash(unit.input)]),
    rules: ["world", "reader", "scoring", "run", "../manual-replay", "../luna"].map((f) =>
      hash(readFileSync(new URL(f + ".mts", import.meta.url), "utf8")),
    ),
  };
  const stats = new Map(
    variations.map((k) => [k, { links: 0, wrong: 0, strict: 0, strictWithWrongLink: 0 }]),
  );
  const audit = await replay(session, plan, packets, receipt, (arm, { scene }, answer) => {
    if (arm !== "branches") return;
    const r = stats.get(scene.variation)!;
    const check = associations(scene.view, answer);
    if (!check) return;
    const strict = mark(scene.target, decide(arm, scene.view, answer)).strict;
    r.links += check.links;
    r.wrong += check.wrong;
    r.strict += strict;
    if (check.wrong) r.strictWithWrongLink += strict;
  });
  process.stdout.write(JSON.stringify({ ...audit, stats: Object.fromEntries(stats) }) + "\n");
}
