// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import {
  assertDesktopRecoveryRun,
  desktopRecoveryArtifacts,
  parseArgs,
  readDesktopRecoveryRun,
  readPendingChangesets,
  readRepoState,
} from "./conductor.mjs";
import { formatReleasePrBody, formatTagDryRun, formatVersionDryRun } from "./plan.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const conductor = join(scriptDir, "conductor.mjs");

function runConductor(args) {
  try {
    return {
      code: 0,
      out: execFileSync(process.execPath, [conductor, ...args], { encoding: "utf8" }),
    };
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

test("parses the subcommand, its version argument and every flag", () => {
  expect(parseArgs(["version", "1.2.3", "--dry-run"])).toEqual({
    subcommand: "version",
    options: {
      dryRun: true,
      sign: false,
      allowFailedInstallE2e: false,
      allowSchemaChange: false,
      requestedVersion: "1.2.3",
    },
  });
  expect(parseArgs(["tag", "--allow-schema-change"]).options.allowSchemaChange).toBe(true);
  expect(parseArgs(["pr", "--base", "release/0.8"]).options.base).toBe("release/0.8");
  expect(parseArgs(["sync-main", "0.8.2", "--dry-run"])).toMatchObject({
    subcommand: "sync-main",
    options: { requestedVersion: "0.8.2", dryRun: true },
  });
  expect(parseArgs(["sync-main", "0.8.2", "--prep-ref", "release-preparation"])).toMatchObject({
    options: { requestedVersion: "0.8.2", prepRef: "release-preparation" },
  });
  expect(parseArgs(["tag", "--sign"]).options.sign).toBe(true);
  expect(parseArgs(["tag", "--allow-failed-install-e2e"]).options.allowFailedInstallE2e).toBe(true);
  expect(parseArgs(["status", "--registry", "http://localhost:4873"]).options.registry).toBe(
    "http://localhost:4873",
  );
  expect(parseArgs(["status", "--store-versions", '{"ios":"1.2.3"}']).options.storeVersions).toBe(
    '{"ios":"1.2.3"}',
  );
  expect(parseArgs(["github-release", "1.2.3", "--run", "42"]).options).toMatchObject({
    requestedVersion: "1.2.3",
    runId: "42",
  });
});

test("rejects an unknown flag and a second positional argument", () => {
  expect(() => parseArgs(["plan", "--publish"])).toThrow(/Unknown flag/u);
  expect(() => parseArgs(["tag", "1.2.3", "1.2.4"])).toThrow(/Unexpected argument/u);
  expect(() => parseArgs(["pr", "--base"])).toThrow(/--base needs a value/u);
  expect(() => parseArgs(["sync-main", "0.8.2", "--prep-ref"])).toThrow(
    /--prep-ref needs a value/u,
  );
  expect(() => parseArgs(["tag", "0.8.2", "--prep-ref", "prep"])).toThrow(
    /only valid for sync-main/u,
  );
});

test("a version dry run prints the exact sequence the real run would execute", () => {
  const rendered = formatVersionDryRun({
    productVersion: "0.4.0",
    targetVersion: "0.5.0",
    pendingCount: 2,
    staleNativePaths: ["ios/project.yml", "android/app/build.gradle.kts"],
  });
  expect(rendered).toContain("npx changeset version   (2 pending)");
  expect(rendered).toContain("npm install --package-lock-only");
  expect(rendered).toContain("write 0.5.0 into ios/project.yml");
  expect(rendered).toContain("write 0.5.0 into android/app/build.gradle.kts");
  expect(rendered).toContain("check-product-version.mjs v0.5.0");
  expect(rendered).toMatch(/Dry run — nothing written\.$/u);
});

test("a version dry run with nothing pending omits the changeset step", () => {
  const rendered = formatVersionDryRun({
    productVersion: "0.5.0",
    targetVersion: "0.5.0",
    pendingCount: 0,
    staleNativePaths: [],
  });
  expect(rendered).not.toContain("changeset version");
  expect(rendered).toContain("native project files already carry this version");
});

test("a settled dry run does not promise a lockfile refresh the real run skips", () => {
  const rendered = formatVersionDryRun({
    productVersion: "0.5.0",
    targetVersion: "0.5.0",
    pendingCount: 0,
    staleNativePaths: [],
    settled: true,
  });
  expect(rendered).not.toContain("--package-lock-only");
  expect(rendered).toContain("sync-plugin-versions.mjs");
});

test("a tag dry run never suggests pushing, and says whether it would sign", () => {
  const unsigned = formatTagDryRun({ tag: "v0.5.0", version: "0.5.0", sign: false });
  expect(unsigned).toContain('git tag -a v0.5.0 -m "Omnesis 0.5.0"');
  expect(unsigned).toContain("never pushed by this script");
  expect(unsigned).not.toContain("git push");
  expect(formatTagDryRun({ tag: "v0.5.0", version: "0.5.0", sign: true })).toContain("git tag -s");
  expect(
    formatTagDryRun({ tag: "v0.8.2", version: "0.8.2", sign: false, allowSchemaChange: true }),
  ).toContain("preflight-tag.mjs v0.8.2 --allow-schema-change");
});

test("the PR body carries the changelog section and what merging sets in motion", () => {
  const body = formatReleasePrBody("0.5.0", "- Something shipped.");
  expect(body).toContain("Release `v0.5.0`.");
  expect(body).toContain("- Something shipped.");
  expect(body).toContain("npm run release -- tag");
  expect(formatReleasePrBody("0.5.0", null)).toContain("No changelog section for this version yet");
  expect(body).toContain("lands the release commit on `main`");
});

test("a patch release's PR body names its branch and the dispatch that validates it", () => {
  const body = formatReleasePrBody("0.8.2", "- A fix.", "release/0.8");
  expect(body).toContain("lands the release commit on `release/0.8`");
  expect(body).toContain("gh workflow run full-validation.yml --ref release/0.8");
});

test("an unknown subcommand prints the usage and exits non-zero", () => {
  const result = runConductor(["publish"]);
  expect(result.code).toBe(2);
  expect(result.out).toMatch(/Unknown subcommand: publish/u);
  expect(result.out).toMatch(/npm run release -- <subcommand>/u);
});

test("no subcommand prints the usage", () => {
  const { out } = runConductor([]);
  expect(out).toMatch(/plan \[x\.y\.z\]/u);
  expect(out).toMatch(/sync-main <x\.y\.z>/u);
  expect(out).toMatch(/--base <branch>/u);
  expect(out).toMatch(/--allow-schema-change/u);
});

test("sync-main needs the patch release's version", () => {
  const result = runConductor(["sync-main"]);
  expect(result.code).toBe(1);
  expect(result.out).toMatch(/Usage: release sync-main <x\.y\.z>/u);
});

test("the tag dry run changes nothing in the repository", () => {
  const before = execFileSync("git", ["status", "--porcelain"], {
    cwd: join(scriptDir, "..", ".."),
    encoding: "utf8",
  });
  const result = runConductor(["tag", "99.0.0", "--dry-run"]);
  expect(result.code).toBe(0);
  expect(result.out).toContain("Would preflight and create v99.0.0");
  expect(
    execFileSync("git", ["status", "--porcelain"], {
      cwd: join(scriptDir, "..", ".."),
      encoding: "utf8",
    }),
  ).toBe(before);
});

test("the version command refuses a version that is not strict SemVer", () => {
  const result = runConductor(["version", "1.2", "--dry-run"]);
  expect(result.code).toBe(1);
  expect(result.out).toMatch(/strict SemVer/u);
});

const desktopRecoveryBinding = { version: "1.2.3", sha: "a".repeat(40) };
const completedReleaseJobs = [
  { name: "verify", conclusion: "success" },
  { name: "packages", conclusion: "success" },
  { name: "images (gateway, amd64)", conclusion: "success" },
  { name: "images-manifest (gateway)", conclusion: "success" },
  { name: "desktop (arm64)", conclusion: "success" },
  { name: "desktop (x64)", conclusion: "success" },
];
test("manual desktop recovery cannot bypass same-run policy, both architectures or source binding", () => {
  const policy = { ...desktopRecoveryBinding, format: 1, enabled: true };
  expect(desktopRecoveryArtifacts(completedReleaseJobs, policy, desktopRecoveryBinding)).toEqual([
    { artifact: "desktop-release-arm64", folder: "desktop/arm64" },
    { artifact: "desktop-release-x64", folder: "desktop/x64" },
  ]);
  expect(() =>
    desktopRecoveryArtifacts(completedReleaseJobs, null, desktopRecoveryBinding),
  ).toThrow(/missing/);
  expect(() =>
    desktopRecoveryArtifacts(
      completedReleaseJobs,
      { ...policy, sha: "b".repeat(40) },
      desktopRecoveryBinding,
    ),
  ).toThrow(/another release/);
  expect(() =>
    desktopRecoveryArtifacts(
      completedReleaseJobs,
      { ...policy, enabled: false },
      desktopRecoveryBinding,
    ),
  ).toThrow(/conflicts/);
  for (const conclusion of ["skipped", "failure"])
    expect(() =>
      desktopRecoveryArtifacts(
        completedReleaseJobs.map((job) =>
          job.name === "desktop (x64)" ? { ...job, conclusion } : job,
        ),
        policy,
        desktopRecoveryBinding,
      ),
    ).toThrow(/desktop/);
});
test("recovery fetches the Debian packages exactly when the run's policy published them", () => {
  const mac = { ...desktopRecoveryBinding, format: 1, enabled: true, linux: false };
  const linuxJobs = ["arm64", "x64"].map((arch) => ({
    name: `desktop-linux / package (${arch})`,
    conclusion: "success",
  }));
  const both = [...completedReleaseJobs, ...linuxJobs];
  const recover = (jobs, policy) => desktopRecoveryArtifacts(jobs, policy, desktopRecoveryBinding);
  expect(recover(both, { ...mac, linux: true }).map(({ artifact }) => artifact)).toEqual([
    "desktop-release-arm64",
    "desktop-release-x64",
    "desktop-release-linux-arm64",
    "desktop-release-linux-x64",
  ]);
  const headless = completedReleaseJobs.filter((job) => !job.name.startsWith("desktop"));
  expect(recover([...headless, ...linuxJobs], { ...mac, enabled: false, linux: true })).toEqual([
    { artifact: "desktop-release-linux-arm64", folder: "desktop/linux-arm64" },
    { artifact: "desktop-release-linux-x64", folder: "desktop/linux-x64" },
  ]);
  expect(() => recover(both, mac)).toThrow(/conflicts/);
  expect(() => recover(both, { ...mac, enabled: false, linux: true })).toThrow(/conflicts/);
  expect(() => recover(both.slice(0, -1), { ...mac, linux: true })).toThrow(/desktop-linux/);
});
test("legacy and explicitly disabled headless recovery do not require desktop artifacts", () => {
  const legacy = completedReleaseJobs.filter((job) => !job.name.startsWith("desktop"));
  expect(desktopRecoveryArtifacts(legacy, null, desktopRecoveryBinding)).toEqual([]);
  const qa = completedReleaseJobs.map((job) => ({
    ...job,
    name: job.name.replace("desktop (", "desktop QA ("),
  }));
  expect(
    desktopRecoveryArtifacts(
      qa,
      { ...desktopRecoveryBinding, enabled: false },
      desktopRecoveryBinding,
    ),
  ).toEqual([]);
  expect(() =>
    desktopRecoveryArtifacts(
      qa,
      { ...desktopRecoveryBinding, enabled: true },
      desktopRecoveryBinding,
    ),
  ).toThrow(/desktop/);
  expect(
    desktopRecoveryArtifacts(
      legacy,
      { ...desktopRecoveryBinding, enabled: false },
      desktopRecoveryBinding,
    ),
  ).toEqual([]);
});

test("desktop recovery rejects foreign-repository and lookalike-workflow evidence", () => {
  const run = {
    html_url: "https://github.com/omnesis-dev/Omnesis/actions/runs/123",
    path: ".github/workflows/release.yml",
    event: "push",
    head_sha: desktopRecoveryBinding.sha,
    head_branch: "v1.2.3",
  };
  expect(() => assertDesktopRecoveryRun(run, "123", desktopRecoveryBinding.sha)).not.toThrow();
  for (const change of [
    { html_url: "https://github.com/example/fork/actions/runs/123" },
    { path: ".github/workflows/lookalike.yml" },
    { head_sha: "b".repeat(40) },
    { event: "pull_request" },
    { event: "workflow_dispatch", head_branch: "feature" },
  ])
    expect(() =>
      assertDesktopRecoveryRun({ ...run, ...change }, "123", desktopRecoveryBinding.sha),
    ).toThrow();
  expect(() =>
    assertDesktopRecoveryRun(
      { ...run, event: "workflow_dispatch", head_branch: "main" },
      "123",
      desktopRecoveryBinding.sha,
    ),
  ).not.toThrow();
});

test("enabled recovery replaces hostile default-host success with actual canonical job evidence", () => {
  const claimed = {
    workflowName: "release",
    url: "https://github.com/omnesis-dev/Omnesis/actions/runs/123",
    jobs: completedReleaseJobs,
  };
  const calls = [];
  const read = (command, args) => {
    calls.push(args);
    if (args[0] === "run")
      return JSON.stringify({
        ...claimed,
        jobs: completedReleaseJobs.map((job) =>
          job.name === "desktop (x64)" ? { ...job, conclusion: "failure" } : job,
        ),
      });
    return JSON.stringify({
      html_url: claimed.url,
      path: ".github/workflows/release.yml",
      event: "push",
      head_sha: desktopRecoveryBinding.sha,
    });
  };
  expect(() => readDesktopRecoveryRun("123", desktopRecoveryBinding.sha, read)).toThrow(/desktop/);
  expect(calls[0]).toContain("github.com/omnesis-dev/Omnesis");
  expect(calls[1][calls[1].indexOf("--hostname") + 1]).toBe("github.com");
  expect(claimed.jobs.every((job) => job.conclusion === "success")).toBe(true);
});

const changesetFixtures = [];
afterEach(() => {
  for (const root of changesetFixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

function changesetWorkspace(frontmatter) {
  const root = mkdtempSync(join(tmpdir(), "omnesis-release-workspaces-"));
  changesetFixtures.push(root);
  mkdirSync(join(root, ".changeset"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ workspaces: ["packages/*", "extension"] }),
  );
  for (const [directory, name] of [
    ["packages/cli", "omnesis"],
    ["packages/core", "@omnesis/core"],
    ["extension", "@omnesis/browser-extension"],
  ]) {
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(
      join(root, directory, "package.json"),
      JSON.stringify({ name, version: "0.8.1" }),
    );
  }
  writeFileSync(
    join(root, ".changeset/fixture.md"),
    `---\n${frontmatter}\n---\n\nInvented release note.\n`,
  );
  return root;
}

test("pending changesets accept actual scoped and unscoped workspace names", () => {
  const root = changesetWorkspace(
    'omnesis: minor\n"@omnesis/core": patch\n"@omnesis/browser-extension": none',
  );
  expect(readPendingChangesets(root)).toMatchObject([
    {
      packages: ["omnesis", "@omnesis/core", "@omnesis/browser-extension"],
      bumps: ["minor", "patch", "none"],
    },
  ]);
});

test.each(["@omnesis/cli", "nonexistent-package"])(
  "release state rejects unknown %s before planning or writing versions",
  (unknown) => {
    const root = changesetWorkspace(`omnesis: minor\n"${unknown}": patch`);
    const paths = ["package.json", "packages/cli/package.json", ".changeset/fixture.md"];
    const before = paths.map((path) => readFileSync(join(root, path), "utf8"));
    // Native state files deliberately do not exist: invalid package names must
    // fail in the shared plan/version state reader before later release steps.
    expect(() => readRepoState(root, "0.9.0")).toThrow(
      `.changeset/fixture.md names unknown workspace package(s): ${unknown}`,
    );
    expect(paths.map((path) => readFileSync(join(root, path), "utf8"))).toEqual(before);
  },
);

test("unknown package names cannot hide behind an unrecognized bump", () => {
  const root = changesetWorkspace('omnesis: minor\n"missing-package": typo');
  expect(() => readPendingChangesets(root)).toThrow(
    "unknown workspace package(s): missing-package",
  );
});
