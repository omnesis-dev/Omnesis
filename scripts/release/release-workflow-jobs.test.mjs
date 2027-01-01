// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which jobs of the release workflow run, for each way a release can be armed.
 *
 * GitHub skips a job whose condition names no status function as soon as any
 * job before it, at any distance, was skipped, and the run still ends green.
 * These tests evaluate every job condition in `.github/workflows/release.yml`
 * by that rule, so an optional job that is off cannot silently stop the jobs
 * that publish.
 */

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parse } from "yaml";

const { jobs } = parse(
  readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
);
const needsOf = (name) => [jobs[name].needs ?? []].flat();
const ancestors = (name) => [
  ...new Set(needsOf(name).flatMap((need) => [need, ...ancestors(need)])),
];

function jobRuns(name, results, outputs, github) {
  const upstream = ancestors(name).map((job) => results[job]);
  const scope = {
    needs: Object.fromEntries(
      needsOf(name).map((job) => [
        job,
        { result: results[job], outputs: job === "verify" ? outputs : {} },
      ]),
    ),
    vars: { OMNESIS_APT_PUBLISH: "1" },
    github,
    success: () => upstream.every((result) => result === "success"),
    failure: () => upstream.includes("failure"),
    cancelled: () => false,
    always: () => true,
  };
  const condition = String(jobs[name].if ?? "success()")
    .replace(/^\$\{\{|\}\}$/gu, "")
    .replace(/\bneeds\.([\w-]+)/gu, 'needs["$1"]');
  const value = new Function(...Object.keys(scope), `return Boolean(${condition});`)(
    ...Object.values(scope),
  );
  return value && (/\b(success|failure|cancelled|always)\(\)/u.test(condition) || scope.success());
}

function plan({ outputs = {}, github, fails = [] } = {}) {
  const armed = {
    preview: "false",
    distribution: "true",
    launcher_armed: "true",
    images_armed: "true",
    desktop_build: "true",
    desktop_armed: "true",
    ...outputs,
  };
  const event = { ref_type: "tag", event_name: "push", ...github };
  const results = {};
  const settle = (name) => {
    if (results[name]) return;
    needsOf(name).forEach(settle);
    results[name] = !jobRuns(name, results, armed, event)
      ? "skipped"
      : fails.includes(name)
        ? "failure"
        : "success";
  };
  Object.keys(jobs).forEach(settle);
  return Object.keys(jobs).filter((name) => results[name] !== "skipped");
}

const every = Object.keys(jobs);
const without = (...names) => every.filter((name) => !names.includes(name));

test("a release with the desktop app runs every job", () => {
  expect(plan()).toEqual(every);
});

test("a release without the desktop app still publishes on every other channel", () => {
  expect(plan({ outputs: { desktop_build: "false", desktop_armed: "false" } })).toEqual(
    without("desktop"),
  );
});

test("a source-only release still publishes its images and its page", () => {
  expect(
    plan({
      outputs: {
        distribution: "false",
        launcher_armed: "false",
        desktop_build: "false",
        desktop_armed: "false",
      },
    }),
  ).toEqual(without("runtimes", "desktop", "launcher", "apt"));
});

test("an image rehearsal builds the images and tags none", () => {
  expect(plan({ outputs: { desktop_build: "false", images_armed: "false" } })).toEqual(
    without("desktop", "images-manifest"),
  );
});

test("a dispatched run leaves APT alone", () => {
  expect(plan({ github: { ref_type: "branch", event_name: "workflow_dispatch" } })).toEqual(
    without("apt"),
  );
});

test("a private desktop preview publishes nothing", () => {
  expect(
    plan({
      outputs: {
        preview: "true",
        distribution: "false",
        launcher_armed: "false",
        images_armed: "false",
        desktop_armed: "false",
      },
    }),
  ).toEqual(["verify", "desktop"]);
});

test.each([
  ["verify", ["verify"]],
  ["runtimes", ["verify", "runtimes", "desktop"]],
  ["desktop", ["verify", "runtimes", "desktop"]],
  ["packages", ["verify", "runtimes", "desktop", "packages"]],
  ["images", ["verify", "runtimes", "desktop", "packages", "images"]],
  ["images-manifest", without("github-release", "launcher", "apt")],
  ["github-release", without("launcher", "apt")],
])("nothing publishes after a failed %s job", (job, ran) => {
  expect(plan({ fails: [job] })).toEqual(ran);
});
