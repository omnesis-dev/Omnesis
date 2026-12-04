// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The release workflow's pointer decisions, run as the workflow runs them.
 *
 * Every step that moves a moving pointer — the npm dist-tag, the GitHub
 * Release's Latest mark, the images' major.minor tag — decides it from the
 * remote's tags right before it writes. These tests take each step's shell
 * out of `.github/workflows/release.yml` and run it with bash against a real
 * git remote, so a lower patch released after a higher one, a higher release
 * pushed while a run is in flight, a moved tag and a missing script are each
 * proven to end in the right pointer or a failed step, never a silent wrong
 * write. `gh` is a recorder on PATH; nothing reaches GitHub or npm.
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parse } from "yaml";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workflow = parse(readFileSync(join(repoRoot, ".github/workflows/release.yml"), "utf8"));
const gitEnv = {
  GIT_AUTHOR_NAME: "release test",
  GIT_AUTHOR_EMAIL: "maya@example.com",
  GIT_COMMITTER_NAME: "release test",
  GIT_COMMITTER_EMAIL: "maya@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

function stepRun(job, name) {
  const step = workflow.jobs[job].steps.find((entry) => entry.name === name);
  if (!step) throw new Error(`${job} has no step ${name}`);
  return step.run;
}

let dir;
let checkout;
let publisher;
let remote;
let shas;

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...gitEnv } }).trim();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-release-pointers-"));
  remote = join(dir, "remote.git");
  checkout = join(dir, "checkout");
  git(dir, "init", "-q", "--bare", remote);
  git(dir, "init", "-q", "-b", "main", checkout);
  mkdirSync(join(checkout, "scripts", "release"), { recursive: true });
  cpSync(
    join(repoRoot, "scripts/release/highest-version.mjs"),
    join(checkout, "scripts/release/highest-version.mjs"),
  );
  git(checkout, "add", "-A");
  shas = {};
  for (const version of ["0.8.1", "0.8.2", "0.8.3", "0.9.0", "0.9.1"]) {
    git(checkout, "commit", "-q", "--allow-empty", "-m", version);
    shas[version] = git(checkout, "rev-parse", "HEAD");
  }
  git(checkout, "remote", "add", "origin", remote);
  git(checkout, "push", "-q", "origin", "main");
  // Releases are tagged elsewhere and pushed: the checkout a job runs in only
  // learns of them from the remote.
  publisher = join(dir, "publisher");
  git(dir, "clone", "-q", remote, publisher);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Push annotated release tags for `versions` to the remote. */
function release(...versions) {
  for (const version of versions) {
    git(publisher, "tag", "-a", `v${version}`, shas[version], "-m", version);
    git(publisher, "push", "-q", "origin", `v${version}`);
  }
}

/** Run a step's script the way the runner does: bash -e, with its outputs and env files. */
function runStep(script, { tag, targetSha = shas[tag.slice(1)], expressions = {} }) {
  const temp = mkdtempSync(join(dir, "runner-"));
  const bin = join(temp, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$@" >> "${join(temp, "gh.log")}"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  let body = script;
  for (const [expression, value] of Object.entries(expressions))
    body = body.replaceAll(expression, value);
  const output = join(temp, "output");
  const env = join(temp, "env");
  writeFileSync(output, "");
  writeFileSync(env, "");
  const result = spawnSync("bash", ["-e", "-c", body], {
    cwd: checkout,
    encoding: "utf8",
    env: {
      ...process.env,
      ...gitEnv,
      PATH: `${bin}:${process.env.PATH}`,
      RELEASE_TAG: tag,
      TARGET_SHA: targetSha,
      REPOSITORY_TOKEN: "test-token",
      GH_TOKEN: "test-token",
      GITHUB_SERVER_URL: "https://github.example.com",
      GITHUB_OUTPUT: output,
      GITHUB_ENV: env,
      RUNNER_TEMP: temp,
    },
  });
  const read = (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  };
  return {
    code: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: read(output),
    env: read(env),
    gh: read(join(temp, "gh.log")),
  };
}

const npmStep = stepRun("packages", "Re-attest remote tag before npmjs publication");
const registryStep = stepRun(
  "packages",
  "Re-attest remote tag before configured-registry publication",
);
const lineStep = stepRun("images-manifest", "Decide the line tag");
const createStep = stepRun("github-release", "Create the GitHub Release");
const reportStep = stepRun("verify", "Report the moving release pointers");
const createExpressions = (tag) => ({ "${{ needs.verify.outputs.sha }}": shas[tag.slice(1)] });

describe("the npm dist-tag, decided before publishing", () => {
  test("the highest release publishes as latest", () => {
    release("0.8.1", "0.9.0", "0.9.1");
    for (const step of [npmStep, registryStep]) {
      const run = runStep(step, { tag: "v0.9.1" });
      expect(run.code, run.stderr).toBe(0);
      expect(run.env).toBe("NPM_DIST_TAG=latest\n");
    }
  });

  test("a patch released after a higher release publishes under its line's tag", () => {
    release("0.8.1", "0.9.0", "0.8.2");
    const run = runStep(npmStep, { tag: "v0.8.2" });
    expect(run.code, run.stderr).toBe(0);
    expect(run.env).toBe("NPM_DIST_TAG=release-0.8\n");
  });

  test("a higher release pushed while the run was in flight is seen at publish time", () => {
    // verify ran when v0.8.2 was the highest; v0.9.0 arrived before the rerun.
    release("0.8.1", "0.8.2");
    expect(runStep(npmStep, { tag: "v0.8.2" }).env).toBe("NPM_DIST_TAG=latest\n");
    release("0.9.0");
    expect(runStep(npmStep, { tag: "v0.8.2" }).env).toBe("NPM_DIST_TAG=release-0.8\n");
  });

  test("a tag that no longer resolves to the verified commit stops the job", () => {
    release("0.8.1", "0.8.2");
    const run = runStep(npmStep, { tag: "v0.8.2", targetSha: shas["0.8.1"] });
    expect(run.code).not.toBe(0);
    expect(run.stdout).toContain("no longer resolves to the verified commit");
    expect(run.env).toBe("");
  });

  test("a missing decision script fails the step instead of publishing with an empty tag", () => {
    release("0.8.1", "0.8.2");
    rmSync(join(checkout, "scripts/release/highest-version.mjs"));
    const run = runStep(npmStep, { tag: "v0.8.2" });
    expect(run.code).not.toBe(0);
    expect(run.env).toBe("");
  });
});

describe("the images' major.minor tag", () => {
  test("moves only to the highest release of its line", () => {
    release("0.8.1", "0.9.0", "0.8.2");
    expect(runStep(lineStep, { tag: "v0.8.2" }).output).toContain("line_tag=true\n");
    release("0.8.3");
    expect(runStep(lineStep, { tag: "v0.8.2" }).output).toContain("line_tag=false\n");
  });

  test("a missing decision script fails the step", () => {
    release("0.8.1");
    rmSync(join(checkout, "scripts/release/highest-version.mjs"));
    expect(runStep(lineStep, { tag: "v0.8.1" }).code).not.toBe(0);
  });
});

describe("the GitHub Release's Latest mark", () => {
  test("only the highest stable release is marked Latest", () => {
    release("0.8.1", "0.9.0", "0.8.2");
    const lower = runStep(createStep, { tag: "v0.8.2", expressions: createExpressions("v0.8.2") });
    expect(lower.code, lower.stderr).toBe(0);
    expect(lower.gh).toContain("--latest=false");
    release("0.9.1");
    const higher = runStep(createStep, { tag: "v0.9.1", expressions: createExpressions("v0.9.1") });
    expect(higher.gh).toContain("--latest=true");
  });

  test("a missing decision script creates no release", () => {
    release("0.8.1");
    rmSync(join(checkout, "scripts/release/highest-version.mjs"));
    const run = runStep(createStep, { tag: "v0.8.1", expressions: createExpressions("v0.8.1") });
    expect(run.code).not.toBe(0);
    expect(run.gh).toBe("");
  });
});

test("verify reports the pointers from the checkout's tags, and fails without the script", () => {
  release("0.8.1", "0.9.0", "0.8.2");
  git(checkout, "fetch", "-q", "--tags", "origin");
  const run = runStep(reportStep, { tag: "v0.8.2" });
  expect(run.code, run.stderr).toBe(0);
  expect(run.stdout).toContain("npm_dist_tag=release-0.8 latest=false line_tag=true");
  rmSync(join(checkout, "scripts/release/highest-version.mjs"));
  expect(runStep(reportStep, { tag: "v0.8.2" }).code).not.toBe(0);
});
