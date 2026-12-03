// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test, vi } from "vitest";
import { preflightTag } from "./preflight-tag.mjs";

// The orchestration tests supply a fixed cohort; real tag selection has its
// own git-fixture tests, while the gate still checks real job identities here.
vi.mock("../upgrade-compat/cohort.mjs", async (importOriginal) => ({
  ...(await importOriginal()),
  buildCohort: () => ({
    candidate: { sha: "abc123" },
    baselines: [{ tag: "v0.7.0", sha: "b".repeat(40) }],
  }),
}));

const run = (overrides = {}) => ({
  id: 42,
  head_sha: "abc123",
  event: "schedule",
  status: "completed",
  conclusion: "success",
  created_at: "2026-09-08T04:00:00Z",
  html_url: "https://github.com/example/repo/actions/runs/42",
  ...overrides,
});

const installRun = (overrides = {}) => ({
  id: 7,
  head_sha: "def456",
  head_branch: "main",
  event: "schedule",
  status: "completed",
  conclusion: "success",
  display_title: "Install e2e (schedule)",
  created_at: "2026-09-08T03:00:00Z",
  html_url: "https://github.com/example/repo/actions/runs/7",
  ...overrides,
});

const listing = (runs) => ({
  code: 0,
  stdout: JSON.stringify({ workflow_runs: runs }),
  stderr: "",
});

/**
 * A fake `gh api` serving the full-validation runs of the release commit and
 * the install/update lane runs on main, by the event each query asks for.
 */
const upgradeRun = (overrides = {}) =>
  run({
    display_title: "Upgrade compatibility (schedule)",
    ...overrides,
  });

const ghWith =
  (fullValidation, install = [installRun()], upgrades = [upgradeRun()]) =>
  (_root, args) => {
    const path = args[1];
    if (path.includes("full-validation.yml")) return listing(fullValidation);
    if (path.includes("upgrade-compatibility.yml")) return listing(upgrades);
    if (path.includes("/attempts/"))
      return {
        code: 0,
        stdout: JSON.stringify({
          jobs: ["cohort", "verdict", `Upgrade from v0.7.0 @ ${"b".repeat(40)}`].map((name) => ({
            name,
            status: "completed",
            conclusion: "success",
          })),
        }),
        stderr: "",
      };
    const event = /event=([a-z_]+)/u.exec(path)?.[1];
    return listing(install.filter((r) => r.event === event));
  };

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const schemaFile = (version) => ok(`// header\nexport const LATEST_SCHEMA_VERSION = ${version};\n`);
const SCHEMA_PATH = "packages/gateway/src/data/schema-version.ts";

function fakeGit(overrides = {}) {
  const calls = [];
  const git = (_root, args) => {
    const command = args.join(" ");
    calls.push(command);
    if (overrides[command]) return overrides[command];
    if (command === "rev-parse HEAD") return ok("abc123\n");
    if (command === "symbolic-ref --quiet --short HEAD") return ok("main\n");
    if (command === "rev-list --left-right --count HEAD...origin/main") return ok("0\t0\n");
    if (command.startsWith("show-ref ")) return { code: 1, stdout: "", stderr: "" };
    return ok();
  };
  git.calls = calls;
  return git;
}

/** A checkout of a patch branch started at v0.8.1, `ahead` commits off main. */
const branchGit = ({ ahead = 3, behind = 40, headSchema = 225, baseSchema = 225 } = {}) =>
  fakeGit({
    "symbolic-ref --quiet --short HEAD": ok("release/0.8\n"),
    "rev-list --left-right --count HEAD...origin/main": ok(`${ahead}\t${behind}\n`),
    "tag --merged HEAD --list v*": ok("v0.7.9\nv0.8.0\nv0.8.1\nv0.8.1-rc.1\n"),
    [`show HEAD:${SCHEMA_PATH}`]: schemaFile(headSchema),
    [`show v0.8.1:${SCHEMA_PATH}`]: schemaFile(baseSchema),
  });

const preflight = (gh, options = {}) =>
  preflightTag("/repo", "v0.3.0", { git: fakeGit(), checkVersion: vi.fn(), gh, ...options });

test("passes the exact clean origin/main commit with an unused tag", () => {
  const check = vi.fn();
  const gh = vi.fn(ghWith([run()]));
  const { sha, notes } = preflightTag("/repo", "v0.3.0", {
    git: fakeGit(),
    checkVersion: check,
    gh,
  });
  expect(sha).toBe("abc123");
  expect(check).toHaveBeenCalledWith("/repo", "v0.3.0");
  expect(gh.mock.calls[0][1].join(" ")).toContain(
    "actions/workflows/full-validation.yml/runs?head_sha=abc123",
  );
  expect(notes).toEqual([
    "ℹ Tagging abc123 on main: 0 commit(s) origin/main lacks, 0 commit(s) on origin/main not in this release.",
    "✔ full-validation: green — https://github.com/example/repo/actions/runs/42",
    "✔ Historical upgrade compatibility: green — https://github.com/example/repo/actions/runs/42",
    expect.stringMatching(/^✔ Install\/update lanes: green \(full run, .*runs\/7$/u),
  ]);
});

test("tags a commit on a release branch, reporting how it diverges from main", () => {
  const git = branchGit();
  const { sha, notes } = preflight(ghWith([run()]), { git });
  expect(sha).toBe("abc123");
  expect(notes[0]).toBe(
    "ℹ Tagging abc123 on release/0.8: 3 commit(s) origin/main lacks, 40 commit(s) on origin/main not in this release.",
  );
  expect(git.calls.some((command) => command.startsWith("merge-base"))).toBe(false);
});

test("names a detached HEAD", () => {
  const git = fakeGit({ "symbolic-ref --quiet --short HEAD": { code: 1, stdout: "", stderr: "" } });
  expect(preflight(ghWith([run()]), { git }).notes[0]).toMatch(
    /^ℹ Tagging abc123 on a detached HEAD:/u,
  );
});

test("refuses when HEAD cannot be compared with origin/main", () => {
  const git = fakeGit({
    "rev-list --left-right --count HEAD...origin/main": { code: 128, stdout: "", stderr: "bad" },
  });
  expect(() => preflight(ghWith([run()]), { git })).toThrow(/Could not compare HEAD/u);
});

// Main moves on while the release commit's CI runs; a pull request merged
// after it must not force a second release commit.
test("tags a release commit that main has since moved past, and says so", () => {
  const git = fakeGit({ "rev-list --left-right --count HEAD...origin/main": ok("0\t2\n") });
  const { sha, notes } = preflight(ghWith([run()]), { git });
  expect(sha).toBe("abc123");
  expect(notes[0]).toBe(
    "ℹ Tagging abc123 on main: 0 commit(s) origin/main lacks, 2 commit(s) on origin/main not in this release.",
  );
});

test("a commit main already has is not checked for a schema change", () => {
  const git = fakeGit();
  preflight(ghWith([run()]), { git });
  expect(git.calls.some((command) => command.startsWith("tag --merged"))).toBe(false);
});

test("a branch commit whose schema version is its base release's passes", () => {
  const git = branchGit();
  preflight(ghWith([run()]), { git });
  expect(git.calls).toContain(`show v0.8.1:${SCHEMA_PATH}`);
});

test("refuses a branch commit whose schema version moved since its base release", () => {
  expect(() => preflight(ghWith([run()]), { git: branchGit({ headSchema: 226 }) })).toThrow(
    /The numbered schema head is 226 here and 225 at v0\.8\.1[\s\S]*--allow-schema-change/u,
  );
});

test("--allow-schema-change releases the schema change and says so", () => {
  const { notes } = preflight(ghWith([run()]), {
    git: branchGit({ headSchema: 226 }),
    allowSchemaChange: true,
  });
  expect(notes[1]).toMatch(
    /^! The numbered schema head is 226 here and 225 at v0\.8\.1.*Releasing anyway: --allow-schema-change\.$/u,
  );
});

test("refuses a commit with no full-validation run, naming how to start one", () => {
  expect(() => preflight(ghWith([]))).toThrow(
    /No full-validation run for abc123.*gh workflow run full-validation\.yml --ref main/u,
  );
});

test.each(["push", "pull_request"])("a %s run does not count for the release commit", (event) => {
  expect(() => preflight(ghWith([run({ event })]))).toThrow(/No full-validation run/u);
});

test("refuses a commit whose validation failed, naming the run", () => {
  expect(() => preflight(ghWith([run({ conclusion: "failure" })]))).toThrow(
    /ended as failure.*actions\/runs\/42/u,
  );
});

test("waits for a run still in progress", () => {
  const running = run({ status: "in_progress", conclusion: null });
  expect(() => preflight(ghWith([running]))).toThrow(/still running/u);
});

test("names an unreadable full-validation listing", () => {
  const gh = () => ({ code: 1, stdout: "", stderr: "HTTP 401" });
  expect(() => preflight(gh)).toThrow(/Could not read the full-validation runs: HTTP 401/u);
});

test("refuses existing local or remote tags", () => {
  const local = fakeGit({
    "show-ref --verify --quiet refs/tags/v0.3.0": { code: 0, stdout: "", stderr: "" },
  });
  expect(() => preflight(ghWith([run()]), { git: local })).toThrow(/Local tag/u);
  const remote = fakeGit({
    "ls-remote --tags --refs origin refs/tags/v0.3.0": {
      code: 0,
      stdout: "abc\trefs/tags/v0.3.0\n",
      stderr: "",
    },
  });
  expect(() => preflight(ghWith([run()]), { git: remote })).toThrow(/Remote tag/u);
});

test("refuses a validated commit while the newest full install/update run is red", () => {
  const red = installRun({ conclusion: "failure" });
  expect(() => preflight(ghWith([run()], [red]))).toThrow(
    /Install\/update lanes: failure[\s\S]*--allow-failed-install-e2e/u,
  );
});

test("refuses a validated commit while a push run newer than the full run is red", () => {
  const push = installRun({
    event: "push",
    conclusion: "failure",
    created_at: "2026-09-08T05:00:00Z",
  });
  expect(() => preflight(ghWith([run()], [installRun(), push]))).toThrow(
    /Install\/update lanes: failure \(push to main/u,
  );
});

test("passes over a cancelled install/update run to the one before it", () => {
  const cancelled = installRun({ conclusion: "cancelled", created_at: "2026-09-08T05:00:00Z" });
  const { notes } = preflight(ghWith([run()], [installRun(), cancelled]));
  expect(notes[3]).toMatch(/^✔ Install\/update lanes: green/u);
});

test("warns and proceeds with no full install/update run yet", () => {
  const { sha, notes } = preflight(ghWith([run()], []));
  expect(sha).toBe("abc123");
  expect(notes[3]).toMatch(/No completed full install\/update run on main yet/u);
});

test("refuses when the install/update runs cannot be read, naming the override", () => {
  const gh = (root, args) =>
    args[1].includes("install-e2e.yml")
      ? { code: 1, stdout: "", stderr: "HTTP 502" }
      : ghWith([run()])(root, args);
  expect(() => preflight(gh)).toThrow(
    /Could not read the install\/update lane runs: HTTP 502[\s\S]*--allow-failed-install-e2e/u,
  );
});

test("the override releases past red install/update lanes and says so", () => {
  const red = installRun({ conclusion: "failure" });
  const { sha, notes } = preflight(ghWith([run()], [red]), { allowFailedInstallE2e: true });
  expect(sha).toBe("abc123");
  expect(notes.join("\n")).toMatch(
    /! Install\/update lanes: failure[\s\S]*Releasing anyway: --allow-failed-install-e2e/u,
  );
});

test("the override never excuses a missing or red full validation", () => {
  expect(() =>
    preflight(ghWith([run({ conclusion: "failure" })]), { allowFailedInstallE2e: true }),
  ).toThrow(/ended as failure/u);
  expect(() => preflight(ghWith([]), { allowFailedInstallE2e: true })).toThrow(
    /No full-validation run/u,
  );
});

test("accepts an explicit all-lanes manual validation", () => {
  const full = run({
    event: "workflow_dispatch",
    display_title: "full-validation (workflow_dispatch, lanes: all)",
  });
  expect(preflight(ghWith([full])).sha).toBe("abc123");
});

test("refuses a Linux-only manual validation", () => {
  const linux = run({
    event: "workflow_dispatch",
    display_title: "full-validation (workflow_dispatch, lanes: linux)",
  });
  expect(() => preflight(ghWith([linux]))).toThrow(/No full-validation run/u);
});

test("accepts an all-lanes manual validation dispatched on the release branch", () => {
  const full = run({
    event: "workflow_dispatch",
    head_branch: "release/0.8",
    display_title: "full-validation (workflow_dispatch, lanes: all)",
  });
  expect(preflight(ghWith([full]), { git: branchGit() }).sha).toBe("abc123");
});

test("on a release branch, names the dispatch that validates that branch", () => {
  expect(() => preflight(ghWith([]), { git: branchGit() })).toThrow(
    /gh workflow run full-validation\.yml --ref release\/0\.8/u,
  );
});

test("says when the release is below the highest one and which pointers it takes", () => {
  const git = branchGit();
  const tags = fakeGit({ "tag --list v*": ok("v0.8.1\nv0.9.0\n") });
  const both = (root, args) => {
    const command = args.join(" ");
    return command === "tag --list v*" ? tags(root, args) : git(root, args);
  };
  const { notes } = preflightTag("/repo", "v0.8.2", {
    git: both,
    checkVersion: vi.fn(),
    gh: ghWith([run()]),
  });
  expect(notes[1]).toBe(
    "ℹ v0.8.2 is below the highest release: it publishes under the npm dist-tag release-0.8 and is not marked Latest.",
  );
});

test("refuses a release in a minor line another branch already released in", () => {
  // main, after carrying a v0.8.2 patch, would tag v0.8.3 without it.
  const git = fakeGit({
    "tag --list v*": ok("v0.8.0\nv0.8.1\nv0.8.2\nv0.9.0-rc.1\n"),
    "merge-base --is-ancestor v0.8.2 HEAD": { code: 1, stdout: "", stderr: "" },
  });
  expect(() =>
    preflightTag("/repo", "v0.8.3", { git, checkVersion: vi.fn(), gh: ghWith([run()]) }),
  ).toThrow(
    /v0\.8\.2 was released from a branch this commit does not contain, in v0\.8\.3's own 0\.8 line\. Release a new minor \(v0\.9\.0\) from main/u,
  );
});

test("a release whose line's earlier tags are all in its history passes", () => {
  const git = fakeGit({ "tag --list v*": ok("v0.8.0\nv0.8.1\nv0.7.9\n") });
  expect(() =>
    preflightTag("/repo", "v0.8.2", { git, checkVersion: vi.fn(), gh: ghWith([run()]) }),
  ).not.toThrow();
  expect(git.calls).toContain("merge-base --is-ancestor v0.8.1 HEAD");
  expect(git.calls).not.toContain("merge-base --is-ancestor v0.7.9 HEAD");
});

test.each([{}, { allowFailedInstallE2e: true }, { allowSchemaChange: true }])(
  "tagging cannot override missing historical upgrade evidence: %j",
  (options) => {
    expect(() => preflight(ghWith([run()], [installRun()], []), options)).toThrow(
      /Historical upgrade compatibility.*missing/u,
    );
  },
);

test("a green full-validation run cannot mask a failing historical upgrade cohort", () => {
  expect(() =>
    preflight(ghWith([run()], [installRun()], [upgradeRun({ conclusion: "failure" })])),
  ).toThrow(/Historical upgrade compatibility.*failure/u);
});
