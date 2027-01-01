// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { fork, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { requireCandidate } from "../qualification-custody.mjs";
import { compare, paired, summary, summarize, type Row } from "./judge.mjs";
import { study, type Arm } from "./study.mjs";

const root = resolve(import.meta.dirname, "../../..");
const folder = "evals/brain-life/route-growth";
function code(tree: string) {
  const hash = createHash("sha256");
  for (const file of [
    "catalog.mts",
    "owner.mts",
    "publish.mts",
    "judge.mts",
    "study.mts",
    "trial.mts",
    "groves/pages.jsonl",
    "groves/requests.jsonl",
    "lake/pages.jsonl",
    "lake/requests.jsonl",
    "inlet/pages.jsonl",
    "inlet/requests.jsonl",
    "outer/pages.jsonl",
    "outer/requests.jsonl",
    "tide/pages.jsonl",
    "tide/requests.jsonl",
    "sealed/pages.jsonl",
    "sealed/requests.jsonl",
    "../awareness/replay.mts",
    "../awareness/story.mts",
    "../qualification-custody.mts",
  ])
    hash.update(readFileSync(join(tree, folder, file))).update("\0");
  return hash.digest("hex");
}
function freeze(tree: string, sha: string) {
  if (!isAbsolute(tree) || realpathSync(tree) !== tree || !sha.match(/^[a-f0-9]{40}$/u))
    throw Error("Invalid checkout");
  const git = (...args: string[]) =>
    execFileSync("git", ["--no-optional-locks", "--no-replace-objects", "-C", tree, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      timeout: 15000,
    }).trim();
  if (
    git("rev-parse", "--show-toplevel") !== tree ||
    git("rev-parse", "HEAD") !== sha ||
    git("status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none") ||
    git("rev-parse", "HEAD") !== sha
  )
    throw Error("Dirty checkout");
}

/** One short-lived process per arm. Pair scores privately over IPC. No
 * questions, page contents, references or individual outcomes on disk. */
function worker(tree: string, sha: string, split: Arm["split"]): Promise<Arm> {
  return new Promise((accept, reject) => {
    const child = fork(join(tree, folder, "trial.mts"), ["worker", sha, split], {
      cwd: tree,
      execArgv: ["--import", "tsx"],
      timeout: 180000,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let output: Arm | undefined;
    child.on("message", (message: { kind?: string; arm?: Arm }) => {
      if (message?.kind === "route-growth-private") output = message.arm;
    });
    child.once("error", reject);
    child.once("close", (status) => {
      if (status === 0 && output) accept(output);
      else reject(Error("Incomplete arm"));
    });
  });
}
export function stress(control: Row[], treatment: Row[]) {
  if (!control.length) throw Error("Empty combined trial");
  const pair = paired(control, treatment);
  const a = summary(control),
    b = summary(treatment);
  const passes = !pair.lost && !pair.newWrongOnly && !pair.newHarm && b.hit >= a.hit;
  return { pair, control: a, treatment: b, passes };
}
export function comparison(a: Arm, b: Arm) {
  const { version, split, node, icu, digest, layout } = a;
  if (
    b.version !== version ||
    b.split !== split ||
    b.node !== node ||
    b.icu !== icu ||
    b.digest !== digest ||
    b.layout !== layout
  )
    throw Error("Mismatched trials");
  const report = compare(a.rows, b.rows);
  const multilingual = split === "inlet" || split === "lake";
  const keepControl = !multilingual || a.controlOrder === b.controlOrder;
  // Treat any change to the experimental population as a protocol change,
  // including a skipped question or a different index batch boundary.
  if (split !== "demo") {
    const [all, final, partial, required, repeated] = {
      sealed: [1182, 259, 591, 284, 205],
      tide: [720, 144, 288, 156, 144],
      outer: [960, 192, 384, 208, 192],
      groves: [960, 192, 384, 208, 192],
      lake: [960, 192, 384, 208, 192],
      inlet: [960, 192, 384, 208, 192],
    }[split];
    if (
      report.all.n !== all ||
      report.pair.n !== final ||
      report.control.partial.n !== partial ||
      report.control.final.required !== required ||
      report.control.growth.repeated !== repeated
    )
      throw Error("Unexpected transfer population");
  }
  const probes =
    split === "lake" || split === "groves"
      ? {
          named: stress(a.combined.named, b.combined.named),
          both: stress(a.combined.both, b.combined.both),
        }
      : undefined;
  if (probes && (probes.named.pair.n !== 300 || probes.both.pair.n !== 840))
    throw Error("Unexpected combined population");
  const retainedHits = (before: Row[], after: Row[]) =>
    before.every((p, i) => p.rating.hit <= after[i]!.rating.hit);
  const retained =
    split !== "groves" ||
    (retainedHits(a.rows, b.rows) &&
      retainedHits(a.combined.named, b.combined.named) &&
      retainedHits(a.combined.both, b.combined.both));
  const preserve = !probes || (probes.named.passes && probes.both.passes);
  return {
    version,
    split,
    node,
    icu,
    digest,
    layout,
    controlSize: a.size,
    treatmentSize: b.size,
    ...report,
    ...(split === "outer" || multilingual || split === "groves"
      ? {
          passes: report.passes && !report.all.lostTwo && keepControl && preserve && retained,
          ...(probes ? { probes } : {}),
          checks: {
            ...report.checks,
            protectTwo: !report.all.lostTwo,
            ...(multilingual ? { keepControl } : {}),
            ...(probes ? { preserve } : {}),
            ...(split === "groves" ? { retained } : {}),
          },
        }
      : {}),
  };
}
export async function demo() {
  const { rows, ...manifest } = await study("demo");
  return { ...manifest, report: summarize(rows) };
}
export async function rehearsal() {
  return comparison(await worker(root, "demo", "demo"), await worker(root, "demo", "demo"));
}

async function command(args: string[]) {
  const [action, other, base, candidate] = args;
  if (action === "demo" && args.length === 1) return demo();
  if (action === "rehearse" && args.length === 1) return rehearsal();
  if (action === "worker" && args.length === 3 && process.send && other) {
    if (
      base !== "groves" &&
      base !== "lake" &&
      base !== "inlet" &&
      base !== "outer" &&
      base !== "tide" &&
      base !== "sealed" &&
      base !== "demo"
    )
      throw Error("Invalid worker");
    const arm = await study(base, other);
    process.send({ kind: "route-growth-private", arm });
    return;
  }
  if (
    (action !== "pair-groves" &&
      action !== "pair-lake" &&
      action !== "pair-inlet" &&
      action !== "pair" &&
      action !== "pair-tide" &&
      action !== "pair-outer") ||
    args.length !== 4 ||
    !other ||
    !base ||
    !candidate ||
    process.env.NODE_ENV !== "test" ||
    process.env.VITEST ||
    process.env.CI ||
    other === root ||
    candidate === base
  )
    throw Error(
      "Expected demo, rehearse, pair, pair-tide, pair-outer, pair-inlet, pair-lake or pair-groves",
    );
  const expected = code(root);
  const verify = () => {
    freeze(other, base);
    requireCandidate(candidate);
    if (code(other) !== expected || code(root) !== expected) throw Error("Different harness");
  };
  verify();
  const split = {
    pair: "sealed",
    "pair-outer": "outer",
    "pair-tide": "tide",
    "pair-groves": "groves",
    "pair-lake": "lake",
    "pair-inlet": "inlet",
  } as const;
  const group = split[action];
  const a = await worker(other, base, group);
  const b = await worker(root, candidate, group);
  verify();
  return { base, candidate, code: expected, ...comparison(a, b) };
}
if (import.meta.main) {
  try {
    const value = await command(process.argv.slice(2));
    if (value) process.stdout.write(JSON.stringify(value) + "\n");
  } catch {
    process.stderr.write("Invalid or incomplete routing trial.\n");
    process.exitCode = 1;
  }
}
