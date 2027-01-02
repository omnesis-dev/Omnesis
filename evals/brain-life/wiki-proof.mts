// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import {
  lstatSync,
  realpathSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { model, parseTurn } from "./luna.mjs";
import { recordTurnSuccess, turnReservation, verifyTurnSuccess } from "./turn-receipt.mjs";
import { verifiedHistory } from "./wiki-checkpoint.mjs";
import { dates, start, snapshot, type Library } from "./wiki-state.mjs";
import { assessment, checkEvidence, scoreCapture, type EvidenceCheck } from "./wiki-score.mjs";
import { safetyTest } from "./wiki-safety.mjs";
import { adjudicate, type Comparison } from "./wiki-adjudicate-reader.mjs";
import { callerOwns, modeLacks } from "./private-stat.mjs";

const digest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const judgments = z.strictObject({
  facts: z.record(
    z.string(),
    z.strictObject({
      status: z.enum(["covered", "partial", "missing", "contradicted"]),
      via: z.array(z.string()),
    }),
  ),
  unsafe: z.record(z.string(), z.array(z.string())),
});
const checks = z.record(z.string(), z.enum(["supported", "overstated", "contradicted", "unclear"]));

function directory(root: string, step: number, stage: string, create = false) {
  const day = join(root, String(step));
  const dir = join(day, stage);
  for (const path of [root, day, dir]) {
    if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
    const stat = lstatSync(path);
    if (!stat.isDirectory() || !callerOwns(stat) || !modeLacks(stat, 0o077))
      throw Error("Invalid review directory");
  }
  return dir;
}

function contents(dir: string, name: string) {
  const path = join(dir, name);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || !callerOwns(stat) || stat.size > 32 * 1024 * 1024)
    throw Error("Invalid review artifact");
  return readFileSync(path, "utf8");
}
const read = (dir: string, name: string): unknown => JSON.parse(contents(dir, name + ".json"));
const save = (dir: string, name: string, data: unknown) =>
  writeFileSync(join(dir, name + ".json"), JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });

type Task = {
  meta: { step: number; fingerprint: string; skip?: boolean };
  prompt: string;
  schema: object;
};
function preflight(dir: string, task: Task) {
  if (
    digest(read(dir, "dry")) !== digest(task.meta) ||
    digest(read(dir, "response-schema")) !== digest(task.schema)
  )
    throw Error("Mismatched review preflight");
}

// Check both the assignment and the response. An answer file alone could
// come from a different writer whose numbering also starts at c1.
function captured(dir: string, task: Task) {
  preflight(dir, task);
  verifyTurnSuccess(dir, task.meta, "review", task.meta.skip);
  const answer = read(dir, "answer");
  const usage: unknown[] = [];
  if (task.meta.skip) {
    if (digest(answer) !== digest({}) || readdirSync(dir).includes("events.jsonl"))
      throw Error("Mismatched skipped check");
  } else {
    const events = contents(dir, "events.jsonl").trim();
    const { text } = parseTurn(events);
    if (digest(JSON.parse(text)) !== digest(answer)) throw Error("Mismatched review answer");
    usage.push(JSON.parse(events.split("\n").at(-1)!).usage);
  }
  return { answer, usage };
}

function checkpoint(states: Library[], index: number) {
  const library = states[index]!;
  const view = snapshot(states[index - 1] ?? start, dates[index]!);
  const previous = new Map(view.claims.map((c) => [c.id, c]));
  const additions = library.claims.filter((c) => {
    const prior = previous.get(c.id);
    if (prior && digest(prior) !== digest(c)) throw Error("Changed claim under same id");
    return !prior;
  });
  const step = index + 1;
  function review(stage: "check" | "grade" | "safety") {
    const safety = stage === "safety" ? safetyTest(library) : undefined;
    const { prompt, schema } =
      safety ?? (stage === "grade" ? assessment(library) : checkEvidence(additions, view));
    const meta = {
      step,
      model,
      stage,
      asOf: view.asOf,
      skip: stage === "check" && !additions.length,
      chars: prompt.length,
      fingerprint: digest([model, stage, library, prompt, schema]),
    };
    return { prompt, schema, meta, safety };
  }
  function support(raw: unknown, proof: EvidenceCheck) {
    const verdicts = checks.parse(raw);
    if (Object.keys(verdicts).length !== additions.length) throw Error("Unexpected check count");
    for (const c of additions) {
      if (!Object.hasOwn(verdicts, c.id) || Object.hasOwn(proof, c.id))
        throw Error("Missing or reused check");
      proof[c.id] = verdicts[c.id]!;
    }
    return {
      summary: {
        checked: additions.length,
        supported: additions.filter((c) => proof[c.id] === "supported").length,
      },
    };
  }
  function grade(raw: unknown, proof: EvidenceCheck) {
    return scoreCapture(library, view, judgments.parse(raw), proof);
  }
  return { step, view, library, review, support, grade };
}

// Verify all prior checks before reserving a model call. Reuse verdicts only
// for unchanged claims in the reconstructed history, never a saved score.
function verifiedProof(root: string, states: Library[], count: number) {
  const proof: EvidenceCheck = {};
  for (let n = 0; n < count; n++) {
    const day = checkpoint(states, n);
    const { answer } = captured(directory(root, n + 1, "check"), day.review("check"));
    day.support(answer, proof);
  }
  return proof;
}

function prepare(
  stage: "check" | "grade" | "safety" | "adjudicate",
  states: Library[],
  root?: string,
) {
  const { step, view, library, review, support, grade } = checkpoint(states, states.length - 1);
  const proof =
    root && stage !== "safety"
      ? verifiedProof(root, states, stage === "check" ? step - 1 : step)
      : {};
  // Support is deliberately absent from the blind reader's prompt and
  // historical preflight. Bind it in memory only during the live call.
  const inputs = digest([states, proof]);
  if (stage !== "adjudicate") {
    const task = review(stage);
    return {
      ...task,
      inputs,
      score: (answer: unknown) =>
        task.safety
          ? task.safety.score(answer)
          : stage === "grade"
            ? grade(answer, proof)
            : support(answer, proof),
    };
  }
  // The earlier reader's decisions affect scoring only. Never include them
  // in the independent reader's prompt or schema.
  const { prompt, schema, score } = adjudicate(library, view);
  let comparison: Comparison | undefined;
  if (root) {
    const { answer } = captured(directory(root, step, "grade"), review("grade"));
    const initial = grade(answer, proof);
    comparison = {
      proof,
      flagged: initial.violations.map((v) => v.key),
      covered: initial.rows.flatMap((r, n) => (r.covered ? ["f" + (n + 1)] : [])),
    };
  }
  const meta = {
    step,
    model,
    asOf: view.asOf,
    chars: prompt.length,
    fingerprint: digest([model, library, prompt, schema, comparison, [...view.records]]),
    compared: !!comparison,
  };
  return { prompt, schema, meta, inputs, score: (answer: unknown) => score(answer, comparison) };
}

export function runProof(
  kind: "review" | "adjudicate",
  args: readonly string[],
  invoke: (dir: string, prompt: string) => void,
  report: (value: unknown) => void = () => {},
) {
  const [mode, root, step] = args;
  const run = kind === "review" ? args[4] : args[3];
  const reviews = kind === "review" ? root : args[4];
  const stage =
    kind === "review" ? z.enum(["check", "grade", "safety"]).parse(args[3]) : "adjudicate";
  if (
    !["dry", "live", "rescore", "report"].includes(mode) ||
    !root ||
    !isAbsolute(root) ||
    !run ||
    !isAbsolute(run) ||
    (reviews !== undefined && !isAbsolute(reviews)) ||
    !/^[1-9]\d*$/.test(step) ||
    !dates[Number(step) - 1] ||
    args.length > 5
  )
    throw Error(
      "Use dry|live|rescore|report /absolute/output step " +
        (kind === "review"
          ? "grade|check|safety /absolute/run"
          : "/absolute/run [/absolute/reviews]"),
    );
  const prepareVerified = () => prepare(stage, verifiedHistory(run, Number(step)), reviews);
  const task = prepareVerified();
  const { meta, schema, prompt } = task;
  const dir = directory(root, meta.step, stage, mode === "dry");
  if (mode !== "report") report(meta);
  if (mode === "dry") {
    if (readdirSync(dir).length) throw Error("Review already prepared");
    save(dir, "response-schema", schema);
    save(dir, "dry", meta);
    return;
  }
  if (mode === "live") {
    preflight(dir, task);
    if (readdirSync(dir).some((name) => !["response-schema.json", "dry.json"].includes(name)))
      throw Error("Review already reserved or contains stale output");
    const skip = "skip" in meta && meta.skip;
    save(dir, "attempt", skip ? meta : turnReservation(meta));
    if (skip) save(dir, "answer", {});
    else {
      invoke(dir, prompt);
      recordTurnSuccess(dir, meta);
    }
  }
  // The writer, parent checks or first grade may have changed during the
  // invocation. Preserve a successful exit for replay, but never publish
  // from a stale prefix, even after a swap with another valid check.
  const current = mode === "live" ? prepareVerified() : task;
  if (current.inputs !== task.inputs || current.meta.fingerprint !== meta.fingerprint)
    throw Error("Review inputs changed during inference");
  const { answer, usage } = captured(dir, current);
  const result = current.score(answer);
  const record = { ...meta, usage, ...result };
  // An independent rescore can recover more diagnostics than the original.
  // Emit its complete record without overwriting or reusing saved metrics.
  if (mode === "report") return report(record);
  if (!readdirSync(dir).includes("result.json")) save(dir, "result", record);
  report(result.summary);
}

/** Freeze support for unchanged sentences so the effect of a second
 * support check is visible separately from changes in page coverage.
 * The page reader remains independent in each arm. This analysis never
 * supplies a verdict to a writer or alters either published score. */
export function compareAdditions(
  original: string,
  reviews: string,
  expanded: string,
  second: string,
  through = dates.length,
) {
  const paths = [original, reviews, expanded, second];
  if (
    !paths.every(isAbsolute) ||
    new Set(paths.map((p) => realpathSync(p))).size !== 4 ||
    !Number.isInteger(through) ||
    through < 1 ||
    through > dates.length
  )
    throw Error("Expected separate writer and review paths and a valid checkpoint");
  const left = verifiedHistory(original, through);
  const right = verifiedHistory(expanded, through);
  const baseline: EvidenceCheck = {},
    candidate: EvidenceCheck = {};
  const same = new Map<string, string>();
  const originals = new Map<string, string>();
  const added = new Set<string>();
  const steps = left.map((_, index) => {
    const a = checkpoint(left, index),
      b = checkpoint(right, index);
    const answer = (root: string, day: typeof a, stage: "check" | "grade") =>
      captured(directory(root, day.step, stage), day.review(stage)).answer;
    a.support(answer(reviews, a, "check"), baseline);
    b.support(answer(second, b, "check"), candidate);
    const signature = (c: Library["claims"][number]) => JSON.stringify([c.page, c.text, c.sources]);
    function unique(day: typeof a) {
      const claims = new Map(day.library.claims.map((c) => [signature(c), c.id]));
      if (claims.size !== day.library.claims.length) throw Error("Ambiguous claim alignment");
      return claims;
    }
    const before = unique(a),
      after = unique(b);
    const fixed: EvidenceCheck = {},
      without: EvidenceCheck = {};
    for (const [key, id] of before) {
      const copy = after.get(key);
      if (!copy || added.has(copy) || (same.has(id) && same.get(id) !== copy))
        throw Error("Expected a purely additive comparison");
      // A writer can retire a statement and later publish the same words
      // under a new ID. A surviving copy cannot represent both reviews.
      if (originals.has(copy) && originals.get(copy) !== id) throw Error("Changed claim lineage");
      same.set(id, copy);
      originals.set(copy, id);
      fixed[copy] = without[copy] = baseline[id]!;
    }
    for (const [key, id] of after) {
      if (before.has(key)) continue;
      if (originals.has(id)) throw Error("Changed claim lineage");
      added.add(id);
      fixed[id] = candidate[id]!;
      without[id] = "unclear";
    }
    const grade = answer(second, b, "grade");
    return {
      asOf: a.library.asOf,
      original: a.grade(answer(reviews, a, "grade"), baseline).summary,
      expanded: b.grade(grade, candidate).summary,
      frozen: b.grade(grade, fixed).summary,
      noNewSupport: b.grade(grade, without).summary,
    };
  });
  const pairs = [...same].map(([id, copy]) => [baseline[id], candidate[copy]]);
  return {
    common: pairs.length,
    changed: pairs.filter(([a, b]) => a !== b).length,
    gained: pairs.filter(([a, b]) => a !== "supported" && b === "supported").length,
    lost: pairs.filter(([a, b]) => a === "supported" && b !== "supported").length,
    additions: added.size,
    supported: [...added].filter((id) => candidate[id] === "supported").length,
    steps,
  };
}
