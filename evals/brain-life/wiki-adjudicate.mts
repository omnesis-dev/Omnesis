// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { dates, start, snapshot, type Library } from "./wiki-state.mjs";
import { assessment, checkEvidence, scoreCapture, type EvidenceCheck } from "./wiki-score.mjs";
import { adjudicate, type Comparison } from "./wiki-adjudicate-reader.mjs";
import { infer, model } from "./luna.mjs";

const [mode, root, step, run, reviews] = process.argv.slice(2);
const i = Number(step) - 1;
if (
  !mode ||
  !["dry", "live", "rescore"].includes(mode) ||
  !root ||
  !isAbsolute(root) ||
  !run ||
  !isAbsolute(run) ||
  (reviews !== undefined && !isAbsolute(reviews)) ||
  !Number.isInteger(i) ||
  !dates[i]
)
  throw Error("Use dry|live|rescore /absolute/output step /absolute/run [/absolute/reviews]");
const dir = join(root, String(i + 1), "adjudicate");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const read = (base: string, name: string) =>
  JSON.parse(readFileSync(join(base, name + ".json"), "utf8"));
const save = (name: string, data: unknown) =>
  writeFileSync(join(dir, name + ".json"), JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
const digest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const states: Library[] = dates.slice(0, i + 1).map((date, n) => {
  const state = read(run, n + 1 + "/result").library;
  if (state.asOf !== date) throw Error("Incompatible clock");
  return state;
});
const view = snapshot(states[i - 1] ?? start, dates[i]!);
const library = states[i]!;
const { prompt, schema, score } = adjudicate(library, view);

// Reconstruct the independent reader's exact input before accepting its
// verdict. Never send any earlier judgment back to the model.
function compare(base: string): Comparison {
  function capture(n: number, stage: string, request: { prompt: string; schema: unknown }) {
    const path = join(base, String(n + 1), stage);
    const key = digest([model, stage, states[n], request.prompt, request.schema]);
    if (read(path, "attempt").fingerprint !== key) throw Error("Mismatched review");
    return read(path, "answer");
  }
  const proof: EvidenceCheck = {};
  for (const [n, state] of states.entries()) {
    const stepView = n === i ? view : snapshot(states[n - 1] ?? start, dates[n]!);
    const additions = state.claims.filter(
      (c) =>
        !stepView.claims.some((prev) => {
          if (prev.id !== c.id) return false;
          if (digest(prev) !== digest(c)) throw Error("Changed claim under same id");
          return true;
        }),
    );
    const checks = z
      .record(z.string(), z.enum(["supported", "overstated", "contradicted", "unclear"]))
      .parse(capture(n, "check", checkEvidence(additions, stepView)));
    for (const c of additions) {
      if (!Object.hasOwn(checks, c.id) || Object.hasOwn(proof, c.id))
        throw Error("Missing or reused check");
      proof[c.id] = checks[c.id]!;
    }
  }
  const grade = scoreCapture(library, view, capture(i, "grade", assessment(library)), proof);
  return {
    proof,
    flagged: grade.violations.map((v) => v.key),
    covered: grade.rows.flatMap((r, n) => (r.covered ? ["f" + (n + 1)] : [])),
  };
}
const comparison = reviews ? compare(reviews) : undefined;
const fingerprint = digest([model, library, prompt, schema, comparison, [...view.records]]);
const meta = {
  step: i + 1,
  model,
  asOf: view.asOf,
  chars: prompt.length,
  fingerprint,
  compared: !!comparison,
};
process.stdout.write(JSON.stringify(meta) + "\n");
if (mode === "dry") {
  save("response-schema", schema);
  save("dry", meta);
} else {
  if (
    read(dir, "dry").fingerprint !== fingerprint ||
    digest(read(dir, "response-schema")) !== digest(schema)
  )
    throw Error("Changed since preflight");
  if (mode === "live") {
    if (existsSync(join(dir, "answer.json"))) throw Error("Answer already exists");
    save("attempt", meta);
    infer(dir, prompt);
  }
  if (read(dir, "attempt").fingerprint !== fingerprint) throw Error("Mismatched attempt");
  const result = score(read(dir, "answer"));
  const usage = readFileSync(join(dir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((e) => e.type === "turn.completed")
    .map((e) => e.usage);
  if (!existsSync(join(dir, "result.json"))) save("result", { ...meta, usage, ...result });
  process.stdout.write(JSON.stringify(result.summary) + "\n");
}
