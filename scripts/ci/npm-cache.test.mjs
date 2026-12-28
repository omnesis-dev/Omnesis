// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const dir = join(root, ".github", "workflows");
const MAIN_ONLY = "${{ github.ref == 'refs/heads/main' && 'npm' || '' }}";
const RESTORE = /^\.\/(candidate\/)?\.github\/actions\/restore-npm-cache$/u;

const setupNodeJobs = readdirSync(dir)
  .filter((file) => /\.ya?ml$/u.test(file))
  .flatMap((file) =>
    Object.entries(parse(readFileSync(join(dir, file), "utf8")).jobs ?? {})
      .filter(([, job]) =>
        (job.steps ?? []).some((step) => step.uses?.startsWith("actions/setup-node@")),
      )
      .map(([name, job]) => ({ id: `${file} ${name}`, steps: job.steps })),
  );

// Every npm cache entry is close to a gigabyte. Pull requests and test
// branches saving their own filled the repository's 10 GB cache limit within
// the hour, and eviction then removed main's entries: the npm cache and every
// other lane's (Gradle, SwiftPM, the desktop analytics build). Only main saves;
// everything else restores main's entries.
describe("only main saves the npm cache", () => {
  test("there are jobs that set up Node", () => {
    expect(setupNodeJobs.length).toBeGreaterThan(10);
  });

  test("no package manager field turns on setup-node's automatic cache", () => {
    // setup-node caches, and saves, on its own when package.json names npm as
    // its package manager, whatever the cache input says.
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(manifest.packageManager).toBeUndefined();
    expect(manifest.devEngines?.packageManager).toBeUndefined();
  });

  for (const { id, steps } of setupNodeJobs) {
    test(id, () => {
      steps.forEach((step, index) => {
        if (!step.uses?.startsWith("actions/setup-node@") || step.with?.cache === undefined) return;
        expect(step.with.cache, "setup-node saves its cache from every ref").toBe(MAIN_ONLY);
        const restore = steps[index + 1];
        expect(restore?.uses, "no npm cache restore after setup-node").toMatch(RESTORE);
        expect(restore.with?.["cache-dependency-path"]).toBe(step.with["cache-dependency-path"]);
        // A local action needs the checkout before it.
        const checkout = steps.findIndex((s) => s.uses?.startsWith("actions/checkout@"));
        expect(checkout).toBeGreaterThan(-1);
        expect(checkout).toBeLessThan(index);
      });
    });
  }

  test("the restore action reads setup-node's entry off main and never saves", () => {
    const action = parse(
      readFileSync(join(root, ".github", "actions", "restore-npm-cache", "action.yml"), "utf8"),
    );
    // The runner evaluates an expression anywhere in action.yml, and fails to
    // load the action when one in its metadata names a context it lacks there.
    expect(JSON.stringify([action.description, action.inputs])).not.toContain("${{");
    const steps = action.runs.steps;
    for (const step of steps) expect(step.if).toBe("github.ref != 'refs/heads/main'");
    expect(steps.some((step) => /^actions\/cache(\/save)?@/u.test(step.uses ?? ""))).toBe(false);
    const restore = steps.find((step) => step.uses?.startsWith("actions/cache/restore@"));
    expect(restore.uses).toMatch(/@[a-f0-9]{40}$/u);
    expect(steps.map((step) => step.run ?? "").join("\n")).toContain(
      "node-cache-${RUNNER_OS}-${arch}-npm-",
    );
    expect(restore.with["restore-keys"]).toBe("${{ steps.npm-cache.outputs.prefix }}");
  });
});

describe("only main saves the reference embedding model", () => {
  test("ci.yml e2e-embedder", () => {
    const { steps } = parse(readFileSync(join(dir, "ci.yml"), "utf8")).jobs["e2e-embedder"];
    const cache = steps.filter((step) => /omnesis-test-embedder/u.test(step.with?.path ?? ""));
    expect(cache.map((step) => step.uses.split("@")[0])).toEqual([
      "actions/cache/restore",
      "actions/cache/save",
    ]);
    expect(cache[1].if).toContain("github.ref == 'refs/heads/main'");
  });
});

// The same limit holds for every other cache a workflow saves: a pull
// request's quarter-gigabyte desktop analytics build evicted main's, and the
// x64 macOS desktop job then spent most of its time rebuilding it.
describe("only main saves any explicit cache", () => {
  const saves = readdirSync(dir)
    .filter((file) => /\.ya?ml$/u.test(file))
    .flatMap((file) =>
      Object.entries(parse(readFileSync(join(dir, file), "utf8")).jobs ?? {}).flatMap(
        ([name, job]) =>
          (job.steps ?? [])
            .filter((step) => step.uses?.startsWith("actions/cache/save@"))
            .map((step) => ({ id: `${file} ${name} ${step.name ?? step.uses}`, step })),
      ),
    );

  test("there are explicit cache saves", () => {
    expect(saves.length).toBeGreaterThan(3);
  });

  for (const { id, step } of saves) {
    test(id, () => {
      expect(step.if).toContain("github.ref == 'refs/heads/main'");
    });
  }
});
