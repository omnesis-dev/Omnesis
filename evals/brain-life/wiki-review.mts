// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { dates, start, snapshot, type Library } from "./wiki-state.mjs";
import { assessment, checkEvidence, scoreCapture, type EvidenceCheck } from "./wiki-score.mjs";
import { safetyTest } from "./wiki-safety.mjs";
import { infer, model } from "./luna.mjs";

const [mode, root, step, stage, run] = process.argv.slice(2);
const i = Number(step) - 1;
if (
  !mode ||
  !["dry", "live", "rescore"].includes(mode) ||
  !root ||
  !run ||
  !isAbsolute(root) ||
  !isAbsolute(run) ||
  !Number.isInteger(i) ||
  !dates[i] ||
  !["grade", "check", "safety"].includes(stage ?? "")
)
  throw Error("Use dry|live|rescore /absolute/reviews step grade|check|safety /absolute/run");
const dir = join(root, String(i + 1), stage!);
mkdirSync(dir, { recursive: true, mode: 0o700 });
const read = (name: string) => JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));
const save = (name: string, data: unknown) =>
  writeFileSync(join(dir, name + ".json"), JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
const state = (n: number): Library =>
  JSON.parse(readFileSync(join(run, String(n), "result.json"), "utf8")).library;
const prior = i ? state(i) : start;
const view = snapshot(prior, dates[i]!);
const library = state(i + 1);
if (library.asOf !== view.asOf) throw Error("Incompatible clock");
const additions = library.claims.filter((c) => !view.claims.some((old) => c.id === old.id));
const safety = stage === "safety" ? safetyTest(library) : undefined;
const { prompt, schema } =
  safety ?? (stage === "grade" ? assessment(library) : checkEvidence(additions, view));
const digest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const fingerprint = digest([model, stage, library, prompt, schema]);
const skip = stage === "check" && !additions.length;
const meta = {
  step: i + 1,
  model,
  stage,
  asOf: view.asOf,
  skip,
  chars: prompt.length,
  fingerprint,
};
process.stdout.write(JSON.stringify(meta) + "\n");
if (mode === "dry") {
  save("response-schema", schema);
  save("dry", meta);
} else {
  if (read("dry").fingerprint !== fingerprint || digest(read("response-schema")) !== digest(schema))
    throw Error("Changed since preflight");
  if (mode === "live") {
    save("attempt", meta);
    if (skip) save("answer", {});
    else infer(dir, prompt);
  }
  if (read("attempt").fingerprint !== fingerprint) throw Error("Mismatched attempt");
  const output = read("answer");
  const proof: EvidenceCheck = {};
  // Reuse the independent support verdict when a claim persists unchanged.
  // A citation to a removed source withdraws the claim before each write.
  for (let n = 0; !safety && n <= i; n++) {
    const check = read("../../" + (n + 1) + "/check/answer");
    for (const c of state(n + 1).claims) {
      if (proof[c.id]) continue;
      if (!Object.hasOwn(check, c.id)) throw Error("Missing support check");
      proof[c.id] = check[c.id];
    }
  }
  const result = safety
    ? safety.score(output)
    : stage === "grade"
      ? scoreCapture(library, view, output, proof)
      : {
          summary: {
            checked: additions.length,
            supported: additions.filter((c) => proof[c.id] === "supported").length,
          },
        };
  const usage = skip
    ? []
    : readFileSync(join(dir, "events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((e) => e.type === "turn.completed")
        .map((e) => e.usage);
  if (!existsSync(join(dir, "result.json"))) save("result", { ...meta, usage, ...result });
  process.stdout.write(JSON.stringify(result.summary) + "\n");
}
