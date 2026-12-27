// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { longitudinal } from "./longitudinal.mjs";
import { episodes } from "./cases.js";
import { database, populate } from "./replay.mjs";
import { prompt, schema, score, scripted, type Answer } from "./score.mjs";

const [mode = "dry", root, pass] = process.argv.slice(2);
if (
  !["dry", "live", "rescore"].includes(mode) ||
  !root ||
  !isAbsolute(root) ||
  !["one", "two"].includes(pass ?? "")
)
  throw Error("Use dry|live|rescore /absolute/scratch/path one|two");
const dir = join(root, pass!);
mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = database();
const replay = populate(db, episodes);
const controls = longitudinal(db);
if (controls.failed) throw Error(JSON.stringify(controls.failures));
const input = prompt(replay);
const fingerprint = createHash("sha256").update(input).digest("hex");
const corpus = replay.fingerprint;
const model = "gpt-6-luna";
const answerPath = join(dir, "answer.json");
const schemaPath = join(dir, "response-schema.json");
const record = join(dir, "attempt.json");
const load = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const save = (file: string, obj: unknown, once = false) =>
  writeFileSync(file, JSON.stringify(obj, null, 2) + "\n", {
    mode: 0o600,
    flag: once ? "wx" : "w",
  });
const dryPath = join(dir, "dry.json");
const total = Object.values(replay.channels).reduce((a, b) => a + b, 0);
if (
  total < 280000 ||
  total < 10 * replay.original ||
  episodes.length < 160 ||
  input.length > 500000
)
  throw Error("Dataset size or context budget failed");
process.stdout.write(
  JSON.stringify({ mode, pass, corpus, total, promptChars: input.length }) + "\n",
);
if (mode === "live") {
  if (load(dryPath).fingerprint !== fingerprint) throw Error("Validate these exact inputs first");
  if (pass === "two") {
    const first = load(join(root, "one", "result.json"));
    if (first.corpus !== corpus || first.fingerprint === fingerprint)
      throw Error("Expected the same life and a revised intervention");
  }
  save(schemaPath, schema);
  // Exclusive creation precedes spawn. On interruption use rescore, never retry.
  save(record, { model, corpus, fingerprint }, true);
  const run = spawnSync(
    "codex",
    [
      "exec",
      "--ignore-user-config",
      "--disable",
      "shell_tool",
      "--disable",
      "unified_exec",
      "--disable",
      "plugins",
      "--disable",
      "hooks",
      "--disable",
      "apps",
      "--ephemeral",
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "-c",
      'web_search="disabled"',
      "-c",
      'model_reasoning_effort="medium"',
      "-m",
      model,
      "--json",
      "--output-schema",
      schemaPath,
      "-o",
      answerPath,
      "-",
    ],
    { cwd: dir, input, encoding: "utf8", timeout: 3600000, maxBuffer: 32 * 1024 * 1024 },
  );
  writeFileSync(join(dir, "events.jsonl"), run.stdout ?? "", { mode: 0o600 });
  writeFileSync(join(dir, "stderr.log"), run.stderr ?? "", { mode: 0o600 });
  if (run.status !== 0)
    throw Error("Model attempt failed. Inspect private log. Automatic retries disabled.");
}
if (mode !== "dry" && load(record).fingerprint !== fingerprint)
  throw Error("Inputs changed since this attempt");
const answers: Answer[] = mode === "dry" ? scripted(replay) : load(answerPath).answers;
const result = score(db, replay, answers);
if (
  mode === "dry" &&
  (result.synthesis.saved !== result.retrieval.joint || result.synthesis.unsupported)
)
  throw Error("Scripted writer or rubric mismatch");
const usage =
  mode === "dry"
    ? null
    : readFileSync(join(dir, "events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((event) => event.type === "turn.completed")
        .map((event) => event.usage);
save(mode === "dry" ? dryPath : join(dir, "result.json"), {
  ...result,
  controls,
  model: mode === "dry" ? "scripted" : model,
  usage,
  fingerprint,
  promptChars: input.length,
});
db.close();
process.stdout.write(
  JSON.stringify({
    routing: result.router,
    retrieval: result.retrieval,
    synthesis: result.synthesis,
    usage,
  }) + "\n",
);
