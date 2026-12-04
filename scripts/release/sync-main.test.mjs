// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  RELEASED_SURFACE_FILE,
  changelogSections,
  mergeChangelogSections,
  planSyncMain,
  sectionsAddedSince,
  setWorkspaceVersions,
  syncMain,
} from "./sync-main.mjs";

const CHANGELOG = "packages/cli/CHANGELOG.md";

describe("changelog sections", () => {
  const main = [
    "# omnesis",
    "",
    "## Unreleased",
    "",
    "## 0.9.0",
    "",
    "### Changes",
    "",
    "- Nine.",
    "",
    "## 0.8.1",
    "",
    "- Eight one.",
    "",
  ].join("\n");

  test("reads each stable section with its body, skipping other headings", () => {
    expect(changelogSections(main).map((section) => section.version)).toEqual(["0.9.0", "0.8.1"]);
    expect(changelogSections(main)[0].text).toBe("## 0.9.0\n\n### Changes\n\n- Nine.\n");
  });

  test("finds what a release added since its base", () => {
    const base = "# omnesis\n\n## 0.8.1\n\n- Eight one.\n";
    const patch = "# omnesis\n\n## 0.8.2\n\n- Eight two.\n\n## 0.8.1\n\n- Eight one.\n";
    expect(sectionsAddedSince(patch, base)).toEqual([
      { version: "0.8.2", text: "## 0.8.2\n\n- Eight two.\n" },
    ]);
    expect(sectionsAddedSince(patch, null).map((section) => section.version)).toEqual([
      "0.8.2",
      "0.8.1",
    ]);
  });

  test("inserts a section in version order, once", () => {
    const section = { version: "0.8.2", text: "## 0.8.2\n\n- Eight two.\n" };
    const { text, added } = mergeChangelogSections(main, [section]);
    expect(added).toEqual(["0.8.2"]);
    expect(changelogSections(text).map((entry) => entry.version)).toEqual([
      "0.9.0",
      "0.8.2",
      "0.8.1",
    ]);
    expect(text).toContain("- Nine.\n\n## 0.8.2\n\n- Eight two.\n\n## 0.8.1");
    expect(mergeChangelogSections(text, [section])).toEqual({ text, added: [] });
  });

  test("a section above every other lands before the newest one, below the title", () => {
    const { text } = mergeChangelogSections(main, [
      { version: "1.0.0", text: "## 1.0.0\n\n- One.\n" },
    ]);
    expect(text).toContain("## Unreleased\n\n## 1.0.0\n\n- One.\n\n## 0.9.0");
  });

  test("a section below every other is appended", () => {
    const { text } = mergeChangelogSections(main, [
      { version: "0.7.9", text: "## 0.7.9\n\n- Old.\n" },
    ]);
    expect(text.endsWith("- Eight one.\n\n## 0.7.9\n\n- Old.\n")).toBe(true);
  });
});

describe("planSyncMain", () => {
  const changelog = (mainText) => ({
    path: CHANGELOG,
    patchText: "## 0.8.2\n\n- Fix.\n\n## 0.8.1\n\n- Old.\n",
    baseText: "## 0.8.1\n\n- Old.\n",
    mainText,
  });
  const recorded = (releases) => JSON.stringify({ format: 1, releases, forks: {} }, null, 2) + "\n";
  const PATCH_ORDER = { numberedHead: 225, keyed: ["2030-01-02-fix", "2030-01-01-base"] };
  const facts = (overrides = {}) => ({
    version: "0.8.2",
    mainVersion: "0.8.1",
    consumedChangesets: [".changeset/fix.md", ".changeset/branch-only.md"],
    mainChangesets: [".changeset/fix.md", ".changeset/feature.md"],
    changelogs: [changelog("## 0.8.1\n\n- Old.\n")],
    migrations: {
      entry: PATCH_ORDER,
      mainText: recorded({ "v0.8.1": { numberedHead: 225, keyed: ["2030-01-01-base"] } }),
    },
    ...overrides,
  });

  test("records the patch's migration order on main, whichever version main is at", () => {
    for (const mainVersion of ["0.8.1", "0.9.0"]) {
      const plan = planSyncMain(facts({ mainVersion }));
      expect(plan.migrationsEdit.path).toBe("scripts/release/released-migrations.json");
      expect(JSON.parse(plan.migrationsEdit.text).releases).toEqual({
        "v0.8.1": { numberedHead: 225, keyed: ["2030-01-01-base"] },
        "v0.8.2": PATCH_ORDER,
      });
    }
    // Already recorded: nothing to carry for it.
    const carried = planSyncMain(
      facts({
        mainVersion: "0.8.2",
        mainChangesets: [".changeset/feature.md"],
        changelogs: [changelog("## 0.8.2\n\n- Fix.\n\n## 0.8.1\n\n- Old.\n")],
        migrations: { entry: PATCH_ORDER, mainText: recorded({ "v0.8.2": PATCH_ORDER }) },
      }),
    );
    expect(carried.migrationsEdit).toBeNull();
    expect(carried.empty).toBe(true);
  });

  test("a release that records no migrations is reported, and the file is left alone", () => {
    const plan = planSyncMain(facts({ migrations: { entry: null, mainText: recorded({}) } }));
    expect(plan.migrationsEdit).toBeNull();
    expect(plan.notes.join("\n")).toMatch(/v0\.8\.2 records no migrations/u);
  });

  test("a main below the patch adopts its version, changelog and consumed changesets", () => {
    const plan = planSyncMain(facts());
    expect(plan).toMatchObject({
      bumpVersion: true,
      deleteChangesets: [".changeset/fix.md"],
      empty: false,
      notes: [],
    });
    expect(plan.changelogEdits[0]).toMatchObject({ path: CHANGELOG, added: ["0.8.2"] });
  });

  test("a main past the patch takes only its changelog and keeps its changesets", () => {
    const plan = planSyncMain(
      facts({
        mainVersion: "0.9.0",
        changelogs: [changelog("## 0.9.0\n\n- New.\n\n## 0.8.1\n\n- Old.\n")],
      }),
    );
    expect(plan.bumpVersion).toBe(false);
    expect(plan.deleteChangesets).toEqual([]);
    expect(plan.changelogEdits[0].text).toBe(
      "## 0.9.0\n\n- New.\n\n## 0.8.2\n\n- Fix.\n\n## 0.8.1\n\n- Old.\n",
    );
    expect(plan.notes.join("\n")).toMatch(/main is at 0\.9\.0, past 0\.8\.2/u);
  });

  test("a main that already carries the patch has nothing to do", () => {
    const plan = planSyncMain(
      facts({
        mainVersion: "0.8.2",
        mainChangesets: [".changeset/feature.md"],
        changelogs: [changelog("## 0.8.2\n\n- Fix.\n\n## 0.8.1\n\n- Old.\n")],
        migrations: { entry: PATCH_ORDER, mainText: recorded({ "v0.8.2": PATCH_ORDER }) },
      }),
    );
    expect(plan.empty).toBe(true);
  });

  test("a changelog main does not have is reported, not created", () => {
    const plan = planSyncMain(facts({ changelogs: [changelog(null)] }));
    expect(plan.changelogEdits).toEqual([]);
    expect(plan.notes[0]).toMatch(/does not exist on main/u);
  });
});

describe("sync-main on a fixture repository", () => {
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "release test",
    GIT_AUTHOR_EMAIL: "maya@example.com",
    GIT_COMMITTER_NAME: "release test",
    GIT_COMMITTER_EMAIL: "maya@example.com",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const runGit = (root, args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv });
    return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  let dir;
  let origin;
  let work;
  const git = (root, ...args) => {
    const result = runGit(root, args);
    if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const write = (root, files) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
  };
  const manifest = (name, version) => `{\n  "name": "${name}",\n  "version": "${version}"\n}\n`;
  const versioned = (version, changelog) => ({
    "packages/cli/package.json": manifest("omnesis", version),
    "packages/core/package.json": manifest("@omnesis/core", version),
    [CHANGELOG]: changelog,
    [RELEASED_SURFACE_FILE]: `{ "version": "${version}" }\n`,
  });
  const commit = (root, message, files = {}, removed = []) => {
    write(root, files);
    for (const path of removed) rmSync(join(root, path));
    git(root, "add", "--all");
    git(root, "commit", "-q", "-m", message);
  };
  const read = (path) => readFileSync(join(work, path), "utf8");
  // Writes what `release version` would, in miniature.
  const applyVersion = vi.fn((root, from, to, surface) => {
    setWorkspaceVersions(root, from, to);
    writeFileSync(join(root, RELEASED_SURFACE_FILE), surface);
  });
  const sync = (options = {}) => {
    const lines = [];
    const branch = syncMain(work, "0.8.2", {
      git: runGit,
      applyVersion,
      log: (line) => lines.push(line),
      ...options,
    });
    return { branch, output: lines.join("\n") };
  };

  const v081 = "# omnesis\n\n## 0.8.1\n\n- Eight one.\n";
  const v082 =
    "# omnesis\n\n## 0.8.2\n\n- A shared fix.\n- A branch-only fix.\n\n## 0.8.1\n\n- Eight one.\n";

  beforeEach(() => {
    applyVersion.mockClear();
    dir = mkdtempSync(join(tmpdir(), "omnesis-sync-main-"));
    origin = join(dir, "origin");
    mkdirSync(origin);
    git(origin, "init", "-q", "-b", "main");
    commit(origin, "0.8.1", {
      "package.json": '{\n  "private": true,\n  "workspaces": ["packages/*"]\n}\n',
      ".changeset/README.md": "Changesets.\n",
      ...versioned("0.8.1", v081),
    });
    git(origin, "tag", "-a", "v0.8.1", "-m", "0.8.1");
    commit(origin, "A feature on main", {
      ".changeset/feature.md": "---\nomnesis: minor\n---\n\nA feature.\n",
    });
    commit(origin, "A shared fix", {
      "fix.txt": "fixed\n",
      ".changeset/shared-fix.md": "---\nomnesis: patch\n---\n\nA shared fix.\n",
    });
    git(origin, "switch", "-q", "-c", "release/0.8", "v0.8.1");
    git(origin, "cherry-pick", "-x", "main");
    commit(origin, "A branch-only fix", {
      "branch.txt": "fixed\n",
      ".changeset/branch-only.md": "---\nomnesis: patch\n---\n\nA branch-only fix.\n",
    });
    commit(origin, "Release v0.8.2", versioned("0.8.2", v082), [
      ".changeset/shared-fix.md",
      ".changeset/branch-only.md",
    ]);
    git(origin, "tag", "-a", "v0.8.2", "-m", "0.8.2");
    git(origin, "switch", "-q", "main");
    work = join(dir, "work");
    git(dir, "clone", "-q", origin, work);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("commits the patch's changelog, version and consumed changesets onto a branch off main", () => {
    const { branch, output } = sync();
    expect(branch).toBe("sync-main/v0.8.2");
    expect(git(work, "rev-parse", "--abbrev-ref", "HEAD")).toBe("sync-main/v0.8.2");
    expect(git(work, "rev-parse", "HEAD~1")).toBe(git(work, "rev-parse", "origin/main"));
    expect(git(work, "log", "-1", "--format=%s")).toBe("Carry the v0.8.2 release onto main");
    expect(git(work, "status", "--porcelain")).toBe("");

    expect(read(CHANGELOG)).toBe(v082);
    expect(JSON.parse(read("packages/core/package.json")).version).toBe("0.8.2");
    expect(JSON.parse(read("packages/cli/package.json")).version).toBe("0.8.2");
    expect(read(RELEASED_SURFACE_FILE)).toBe('{ "version": "0.8.2" }\n');
    expect(applyVersion).toHaveBeenCalledWith(work, "0.8.1", "0.8.2", '{ "version": "0.8.2" }\n');
    // The shared fix's changeset is consumed; main's own feature stays pending.
    expect(existsSync(join(work, ".changeset/shared-fix.md"))).toBe(false);
    expect(existsSync(join(work, ".changeset/feature.md"))).toBe(true);
    expect(read("fix.txt")).toBe("fixed\n");
    expect(existsSync(join(work, "branch.txt"))).toBe(false);
    expect(output).toMatch(/gh pr create --base main --head sync-main\/v0\.8\.2/u);
  });

  test("a dry run prints the plan and changes nothing", () => {
    const { branch, output } = sync({ dryRun: true });
    expect(branch).toBeNull();
    expect(output).toMatch(/version 0\.8\.1 → 0\.8\.2/u);
    expect(output).toMatch(/packages\/cli\/CHANGELOG\.md: add ## 0\.8\.2/u);
    expect(output).toMatch(/delete \.changeset\/shared-fix\.md/u);
    expect(output).toMatch(/Dry run — nothing changed\./u);
    expect(git(work, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(applyVersion).not.toHaveBeenCalled();
  });

  test("once main carries the patch, a second run has nothing to do", () => {
    sync();
    git(origin, "switch", "-q", "--detach");
    git(work, "push", "-q", "origin", "sync-main/v0.8.2:main");
    git(work, "switch", "-q", "--detach", "origin/main");
    applyVersion.mockClear();
    const { branch, output } = sync();
    expect(branch).toBeNull();
    expect(output).toMatch(/main already carries v0\.8\.2; nothing to sync\./u);
    expect(applyVersion).not.toHaveBeenCalled();
  });

  test("a main already past the patch takes its changelog section only", () => {
    commit(
      origin,
      "Release v0.9.0",
      versioned("0.9.0", `# omnesis\n\n## 0.9.0\n\n- Nine.\n\n## 0.8.1\n\n- Eight one.\n`),
      [".changeset/feature.md", ".changeset/shared-fix.md"],
    );
    commit(origin, "Another fix", {
      ".changeset/later-fix.md": "---\nomnesis: patch\n---\n\nLater.\n",
    });
    const { branch, output } = sync();
    expect(branch).toBe("sync-main/v0.8.2");
    expect(applyVersion).not.toHaveBeenCalled();
    expect(JSON.parse(read("packages/cli/package.json")).version).toBe("0.9.0");
    expect(read(CHANGELOG)).toBe(
      "# omnesis\n\n## 0.9.0\n\n- Nine.\n\n## 0.8.2\n\n- A shared fix.\n- A branch-only fix.\n\n## 0.8.1\n\n- Eight one.\n",
    );
    expect(existsSync(join(work, ".changeset/later-fix.md"))).toBe(true);
    expect(output).toMatch(/main is at 0\.9\.0, past 0\.8\.2/u);
  });

  test("a release already on main has nothing to sync", () => {
    git(origin, "tag", "-a", "v0.8.3", "-m", "on main", "main");
    const lines = [];
    expect(
      syncMain(work, "0.8.3", { git: runGit, applyVersion, log: (line) => lines.push(line) }),
    ).toBeNull();
    expect(lines).toEqual(["v0.8.3 is already on main; nothing to sync."]);
  });

  test("refuses a dirty tree and an existing branch", () => {
    write(work, { "stray.txt": "x\n" });
    expect(() => sync()).toThrow(/not clean/u);
    rmSync(join(work, "stray.txt"));
    git(work, "branch", "sync-main/v0.8.2");
    expect(() => sync()).toThrow(/already exists/u);
  });

  test("refuses a release tag that does not exist", () => {
    expect(() => syncMain(work, "0.8.9", { git: runGit, applyVersion, log: () => {} })).toThrow(
      /v0\.8\.9 does not exist/u,
    );
  });
});

describe("setWorkspaceVersions", () => {
  let root;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "omnesis-workspace-versions-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("moves only the manifests at the lockstep version, keeping their formatting", () => {
    const files = {
      "package.json": '{ "workspaces": ["packages/*", "extension"] }\n',
      "packages/cli/package.json":
        '{\n  "name": "omnesis",\n  "version": "0.8.1",\n  "files": ["dist"]\n}\n',
      "packages/telemetry/package.json":
        '{\n  "name": "@omnesis/telemetry",\n  "version": "0.7.8"\n}\n',
      "extension/package.json": '{\n  "name": "@omnesis/extension",\n  "version": "0.8.1"\n}\n',
    };
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    expect(setWorkspaceVersions(root, "0.8.1", "0.8.2").sort()).toEqual([
      "extension/package.json",
      "packages/cli/package.json",
    ]);
    expect(readFileSync(join(root, "packages/cli/package.json"), "utf8")).toBe(
      '{\n  "name": "omnesis",\n  "version": "0.8.2",\n  "files": ["dist"]\n}\n',
    );
    expect(
      JSON.parse(readFileSync(join(root, "packages/telemetry/package.json"), "utf8")).version,
    ).toBe("0.7.8");
  });
});
