// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { infer, model } from "./luna.mjs";
import {
  dates,
  start,
  snapshot,
  apply,
  applyPaired,
  packet,
  deltaContext,
  author,
  changeSchema as originalSchema,
  reviewSchema,
  separateReview,
  type Library,
} from "./wiki-state.mjs";

const [mode, root, step, variant = "full"] = process.argv.slice(2);
const i = Number(step) - 1;
if (
  !mode ||
  !["dry", "live", "rescore"].includes(mode) ||
  !root ||
  !isAbsolute(root) ||
  !Number.isInteger(i) ||
  !dates[i] ||
  ![
    "full",
    "compact",
    "audit",
    "delta",
    "review",
    "distill",
    "clauses",
    "paired",
    "successor",
  ].includes(variant)
)
  throw Error(
    "Use dry|live|rescore /absolute/output 1.." +
      dates.length +
      " full|compact|audit|delta|review|distill|clauses|paired|successor",
  );
const dir = join(root, String(i + 1));
mkdirSync(dir, { recursive: true, mode: 0o700 });
const read = (name: string) => JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));
const save = (name: string, data: unknown) =>
  writeFileSync(join(dir, name + ".json"), JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
const previous = i ? read("../" + i + "/result") : undefined;
if (i && (previous?.library?.asOf !== dates[i - 1] || previous.variant !== variant))
  throw Error("Missing predecessor");
const prior: Library = previous?.library ?? start;
const view = snapshot(prior, dates[i]!);
const reviewed = ["review", "distill", "clauses", "paired", "successor"].includes(variant);
const delta = variant === "delta" || reviewed ? deltaContext(view) : undefined;
const changeSchema = reviewed ? reviewSchema(view, delta!.selected, variant) : originalSchema;
const input = {
  ...packet(view, delta?.selected),
  ...(delta ? { compareSources: delta.compareSources } : {}),
};
const prompt = author(input, variant);
const fingerprint = createHash("sha256")
  .update(JSON.stringify([model, variant, changeSchema, prompt, prior]))
  .digest("hex");
const meta = {
  model,
  variant,
  step: i + 1,
  asOf: view.asOf,
  fingerprint,
  promptChars: prompt.length,
  records: input.originals.length,
  priorClaims: view.claims.length,
};
if (prompt.length > 350000) throw Error("Input budget exceeded");
process.stdout.write(JSON.stringify(meta) + "\n");
if (mode === "dry") {
  save("response-schema", changeSchema);
  save("dry", meta);
} else {
  if (
    read("dry").fingerprint !== fingerprint ||
    JSON.stringify(read("response-schema")) !== JSON.stringify(changeSchema)
  )
    throw Error("Changed since preflight");
  if (mode === "live") {
    save("attempt", meta);
    infer(dir, prompt);
  }
  if (read("attempt").fingerprint !== fingerprint) throw Error("Mismatched attempt");
  const output = read("answer");
  function evaluate() {
    if (["paired", "successor"].includes(variant))
      return applyPaired(view, output, delta!.selected, variant === "successor");
    const { review, changes } = reviewed
      ? separateReview(view, output)
      : { review: undefined, changes: output };
    return { review, ...apply(view, changes, delta?.selected) };
  }
  const { library, stats, review } = evaluate();
  const events = readFileSync(join(dir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const usage = events.filter((e) => e.type === "turn.completed").map((e) => e.usage);
  if (mode === "live" || !existsSync(join(dir, "result.json")))
    save("result", { ...meta, stats, library, usage, review });
  process.stdout.write(JSON.stringify({ stats, usage }) + "\n");
}
