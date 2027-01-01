// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { examples, type Case, type Split } from "./passages/cases.mjs";
import { grade, summary } from "./passages/grade.mjs";
import { withLibrary } from "./passages/library.mjs";
import { generate, races, type Phase } from "./passages/turn.mjs";

export async function exercise(scene: Case) {
  const run = (side: 0 | 1, phase: Phase) =>
    withLibrary(scene.pages, async (store) => {
      const observation = await generate(store, scene.requests[side], phase);
      return grade(scene, store.ids, side, phase, observation);
    });
  const rows = [await run(0, "ordinary"), await run(1, "ordinary")];
  for (const phase of races) rows.push(await run(0, phase));
  return rows;
}

// Record the helper file too. Generator metadata differences between
// checkouts can change the experiment independently of the reader.
const helper = () =>
  createHash("sha256")
    .update(readFileSync(new URL("./awareness/replay.mts", import.meta.url)))
    .digest("hex");

function check(sha: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: new URL("../../", import.meta.url),
      encoding: "utf8",
      timeout: 10000,
    }).trim();
  if (
    !/^[a-f0-9]{40}$/.test(sha) ||
    git("rev-parse", "HEAD") !== sha ||
    git("status", "--porcelain", "--untracked-files=all")
  )
    throw Error("A frozen clean commit is required");
}

async function run(split: Split, sha?: string) {
  if (split === "transfer") check(sha!);
  const { scenes, digest } = examples(split);
  const trials = [];
  for (const scene of scenes) trials.push(await exercise(scene));
  if (split === "transfer") check(sha!);
  return {
    version: "owner-passages-v1",
    split,
    digest,
    helper: helper(),
    sha,
    node: process.versions.node,
    icu: process.versions.icu,
    ...summary(trials),
  };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    let result;
    if (args[0] === "dev" && args.length === 1) result = await run("dev");
    else if (args[0] === "transfer" && args.length === 2) result = await run("transfer", args[1]);
    else throw Error("Invalid invocation");
    process.stdout.write(JSON.stringify(result) + "\n");
  } catch {
    process.stderr.write(
      "Passage evaluation stopped. Check split, frozen build, inputs and receipt prerequisites.\n",
    );
    process.exitCode = 1;
  }
}
