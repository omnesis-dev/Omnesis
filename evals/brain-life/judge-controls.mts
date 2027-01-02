// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Standalone development calibration. Only "live" accepts one opaque case
 * key. No packet files, answer files, or split names may be passed in. */
import { randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { calibrationInstructions, rubricHash } from "./calibration-score.mjs";
import { controls, digest, type Control } from "./judge-controls-plan.mjs";
import { evaluate, report, type Outcome } from "./judge-controls-report.mjs";
import { parseTurn, withInference, model } from "./luna.mjs";
import {
  recordModelFailure,
  recordModelSuccess,
  reserveModelAttempt,
  verifiedModelFailure,
} from "./reader-receipt.mjs";
import { callerOwns, modeLacks } from "./private-stat.mjs";

const cases = controls();
const manifest = {
  format: "judge-controls-v2",
  model,
  rubricHash,
  instructions: digest(calibrationInstructions),
  inputs: cases.map(({ key, packetSha256, attempt }) => ({
    key,
    packetSha256,
    fingerprint: attempt.fingerprint,
  })),
};
const roster = digest(manifest);
const preflight = ["dry.json", "response-schema.json"];
const output = [
  "answer.json",
  "events.jsonl",
  "stderr.log",
  "attempt.json",
  "completion.json",
  "failure.json",
];
type Invoke = Parameters<Parameters<typeof withInference>[1]>[0];
function directory(path: string) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || !callerOwns(stat) || !modeLacks(stat, 0o077))
    throw Error("Use a private control directory");
}
function file(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || !callerOwns(stat) || stat.nlink !== 1 || stat.size > 32 * 1024 * 1024)
    throw Error("Unsafe control file");
}
function read(path: string) {
  file(path);
  return readFileSync(path, "utf8");
}
const save = (path: string, value: unknown) =>
  writeFileSync(path, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
function verify(path: string, expected: unknown) {
  if (read(path) !== JSON.stringify(expected) + "\n") throw Error("Changed control assignment");
}
// The roster and CLI inputs stay comparable across runs. A fresh run ID
// binds the external lock, attempt and terminal receipt to this preparation.
function verifiedRun(path: string) {
  const raw = read(path);
  let runId: unknown;
  try {
    runId = JSON.parse(raw)?.runId;
  } catch {
    throw Error("Changed control assignment");
  }
  if (
    typeof runId !== "string" ||
    !/^[a-f0-9]{32}$/.test(runId) ||
    raw !== JSON.stringify({ ...manifest, runId }) + "\n"
  )
    throw Error("Changed control assignment");
  return runId;
}
const scope = ({ key, attempt, packetSha256 }: Control, runId: string) => ({
  id: key,
  attempt,
  packetSha256,
  runId,
});
const lock = (c: Control, runId: string) => ({
  roster,
  assignment: digest(scope(c, runId)),
});

function replay(root: string, control: Control, runId: string): Outcome {
  const { key, attempt, schema } = control;
  const dir = join(root, key);
  directory(dir);
  const names = readdirSync(dir);
  for (const name of names) {
    if (!preflight.includes(name) && !output.includes(name))
      throw Error("Unexpected control artifact");
    file(join(dir, name));
  }
  verify(join(dir, "dry.json"), attempt);
  verify(join(dir, "response-schema.json"), schema);
  const reserved = join(root, key + ".started.json");
  if (!lstatSync(reserved, { throwIfNoEntry: false }) && names.length === 2)
    return { control, state: "pending" };
  verify(reserved, lock(control, runId));
  // These controls have never had a legacy success path.
  const binding = scope(control, runId);
  if (
    JSON.parse(read(join(dir, "attempt.json"))).outcome !== digest(binding) ||
    !names.includes("stderr.log")
  )
    throw Error("Unconfirmed control attempt");
  if (verifiedModelFailure(dir, binding)) return { control, state: "failed" };
  const { text, ...usage } = parseTurn(read(join(dir, "events.jsonl")));
  const answer: unknown = JSON.parse(read(join(dir, "answer.json")));
  if (digest(JSON.parse(text)) !== digest(answer)) throw Error("Mismatched control turn");
  const result = evaluate(control, answer);
  return { control, state: result ? "graded" : "invalid", result, usage };
}

export function runControls(args: string[], invoke: Invoke) {
  const [mode, root, key] = args;
  const target = cases.find((c) => c.key === key);
  if (
    !root ||
    !isAbsolute(root) ||
    !["dry", "status", "live", "collect"].includes(mode) ||
    (mode === "live" ? !target || args.length !== 3 : args.length !== 2)
  )
    throw Error("dry|status|collect /private/directory or live /private/directory c001");
  const repo = resolve(import.meta.dirname, "../..");
  if (root !== resolve(root) || root === repo || root.startsWith(repo + sep))
    throw Error("Use private scratch outside the checkout");
  if (mode === "dry") {
    if (realpathSync(dirname(root)) !== dirname(root))
      throw Error("Use a canonical control directory");
    if (!lstatSync(root, { throwIfNoEntry: false })) mkdirSync(root, { mode: 0o700 });
  }
  directory(root);
  if (realpathSync(root) !== root) throw Error("Use a canonical control directory");
  const plan = join(root, "manifest.json");
  if (mode === "dry") {
    if (readdirSync(root).length) throw Error("Prepare controls in an empty directory");
    for (const c of cases) {
      const dir = join(root, c.key);
      mkdirSync(dir, { mode: 0o700 });
      save(join(dir, "dry.json"), c.attempt);
      save(join(dir, "response-schema.json"), c.schema);
    }
    save(plan, { ...manifest, runId: randomBytes(16).toString("hex") });
    return {
      roster,
      model,
      cases: cases.length,
      questions: new Set(cases.map((c) => c.reading.id)).size,
      chars: cases.reduce((n, c) => n + c.prompt.length, 0),
      pending: cases.map((c) => c.key),
    };
  }
  const runId = verifiedRun(plan);
  const allowed = new Set([
    "manifest.json",
    ...cases.flatMap((c) => [c.key, c.key + ".started.json"]),
  ]);
  if (readdirSync(root).some((f) => !allowed.has(f))) throw Error("Unknown control assignment");
  if (target) {
    if (replay(root, target, runId).state !== "pending") throw Error("Control already reserved");
    // Separate exclusive lock survives an accidentally removed capture.
    // Interruptions are blocked, never queued again as unstarted cases.
    save(join(root, target.key + ".started.json"), lock(target, runId));
    const dir = join(root, target.key);
    const binding = scope(target, runId);
    reserveModelAttempt(dir, binding);
    invoke(dir, target.prompt, (run) => recordModelFailure(dir, binding, run));
    recordModelSuccess(dir, binding);
    const { state, usage } = replay(root, target, runId);
    return { roster, key, state, usage };
  }
  const rows = cases.map((control): Outcome => {
    try {
      return replay(root, control, runId);
    } catch {
      return { control, state: "blocked" };
    }
  });
  const keys = (state: Outcome["state"]) =>
    rows.filter((r) => r.state === state).map((r) => r.control.key);
  const pending = keys("pending"),
    blocked = keys("blocked");
  if (mode === "collect" && (pending.length || blocked.length))
    throw Error("Incomplete or changed controls. Inspect status before collecting.");
  const recorded = rows.map(({ control, state, usage, result }) => ({
    key: control.key,
    state,
    usage,
    result,
  }));
  const progress = {
    roster,
    model,
    graded: keys("graded").length,
    pending,
    blocked,
    failed: keys("failed"),
    invalid: keys("invalid"),
    resultsSha256: digest(recorded),
  };
  if (mode === "status") return progress;
  return { ...progress, ...report(rows) };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  await withInference(args[0], (invoke) => {
    process.stdout.write(JSON.stringify(runControls(args, invoke)) + "\n");
  });
}
