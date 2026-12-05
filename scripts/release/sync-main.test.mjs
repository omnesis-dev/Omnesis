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
  readSyncMainFacts,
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

  test("creates a missing changelog only when its package exists with the same name", () => {
    const plan = planSyncMain(
      facts({
        changelogs: [{ ...changelog(null), packageName: "omnesis" }],
      }),
    );
    expect(plan.changelogEdits[0].text).toBe("# omnesis\n\n## 0.8.2\n\n- Fix.\n");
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

  test("uses an identical-tree preparation ref to recover changesets hidden by a squash", () => {
    git(origin, "switch", "-q", "-c", "prep", "release/0.8^");
    const note = "---\nomnesis: patch\n---\n\nA prepared fix.\n";
    commit(origin, "A fix added during preparation", { ".changeset/prepared.md": note });
    commit(origin, "Version the preparation", versioned("0.8.2", v082), [
      ".changeset/shared-fix.md",
      ".changeset/branch-only.md",
      ".changeset/prepared.md",
    ]);
    const prepRef = git(origin, "rev-parse", "HEAD");
    git(origin, "switch", "-q", "-c", "published", "v0.8.1");
    git(origin, "merge", "--squash", "prep");
    commit(origin, "Squash the prepared release");
    // These tags exist only in this disposable fixture repository.
    git(origin, "tag", "-f", "-a", "v0.8.2", "-m", "Squashed release");
    git(work, "tag", "-d", "v0.8.2");
    git(work, "fetch", "-q", "origin", "prep");
    git(origin, "switch", "-q", "main");
    commit(origin, "Main receives the prepared fix and unrelated pending work", {
      ".changeset/prepared.md": note,
      ".changeset/pending.md": "---\nomnesis: minor\n---\n\nPending work.\n",
    });
    const { output } = sync({ prepRef });
    expect(output).toContain("delete .changeset/prepared.md");
    expect(existsSync(join(work, ".changeset/prepared.md"))).toBe(false);
    expect(existsSync(join(work, ".changeset/shared-fix.md"))).toBe(false);
    expect(existsSync(join(work, ".changeset/pending.md"))).toBe(true);
    expect(existsSync(join(work, ".changeset/feature.md"))).toBe(true);
    expect(git(work, "rev-parse", "HEAD~1")).toBe(git(work, "rev-parse", "origin/main"));
    expect(read(CHANGELOG)).toBe(v082);
  });

  test("rejects missing, different-tree and unrelated preparation history before mutation", () => {
    const orphan = git(work, "commit-tree", "v0.8.2^{tree}", "-m", "Unrelated identical tree");
    for (const [prepRef, error] of [
      ["missing-preparation", /Could not resolve --prep-ref/u],
      ["origin/main", /exactly the same Git tree/u],
      [orphan, /must contain the base release/u],
    ]) {
      expect(() => sync({ prepRef })).toThrow(error);
      expect(git(work, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
      expect(git(work, "status", "--porcelain")).toBe("");
      expect(git(work, "branch", "--list", "sync-main/v0.8.2")).toBe("");
      expect(applyVersion).not.toHaveBeenCalled();
    }
  });

  test("keeps a same-path changeset that main edited after the released fix", () => {
    const pending = "---\nomnesis: minor\n---\n\nNew pending work at an old path.\n";
    commit(origin, "Revise a pending changeset", { ".changeset/shared-fix.md": pending });
    const { output } = sync();
    expect(read(".changeset/shared-fix.md")).toBe(pending);
    expect(output).toContain(".changeset/shared-fix.md changed on main; kept pending.");
  });

  test("uses the inspected main snapshot even when another worktree fetches before branch creation", () => {
    const inspectedMain = git(work, "rev-parse", "origin/main");
    commit(origin, "A concurrent main update", { "concurrent.txt": "Uninspected work.\n" });
    const laterMain = git(origin, "rev-parse", "main");
    // Keep the command's fetch snapshot fixed, then simulate another fetch
    // after its plan is read but immediately before the branch is created.
    const racingGit = (root, args) => {
      if (args[0] === "fetch") return { code: 0, stdout: "", stderr: "" };
      if (args[0] === "switch") {
        git(work, "fetch", "-q", "origin", "main");
      }
      return runGit(root, args);
    };
    sync({ git: racingGit });
    expect(git(work, "rev-parse", "origin/main")).toBe(laterMain);
    expect(git(work, "rev-parse", "HEAD~1")).toBe(inspectedMain);
    expect(existsSync(join(work, "concurrent.txt"))).toBe(false);
  });

  test("creates new changelogs for matching main packages without resurrecting absent or renamed packages", () => {
    git(origin, "switch", "-q", "release/0.8");
    commit(origin, "Release package changelogs", {
      ...versioned(
        "0.8.3",
        "# omnesis\n\n## 0.8.3\n\n- Next fix.\n" + v082.slice("# omnesis\n".length),
      ),
      "packages/core/CHANGELOG.md": "# @omnesis/core\n\n## 0.8.3\n\n- Core fix.\n",
      "packages/absent/package.json": manifest("@omnesis/absent", "0.8.3"),
      "packages/absent/CHANGELOG.md": "# @omnesis/absent\n\n## 0.8.3\n\n- Branch package.\n",
      "packages/reused/package.json": manifest("@omnesis/released-name", "0.8.3"),
      "packages/reused/CHANGELOG.md": "# @omnesis/released-name\n\n## 0.8.3\n\n- Branch name.\n",
    });
    git(origin, "tag", "-a", "v0.8.3", "-m", "0.8.3");
    git(origin, "switch", "-q", "main");
    commit(origin, "Main has a different package at the reused path", {
      "packages/reused/package.json": manifest("@omnesis/main-name", "0.8.1"),
    });
    syncMain(work, "0.8.3", { git: runGit, applyVersion, log: () => {} });
    expect(read("packages/core/CHANGELOG.md")).toBe("# @omnesis/core\n\n## 0.8.3\n\n- Core fix.\n");
    expect(existsSync(join(work, "packages/absent"))).toBe(false);
    expect(existsSync(join(work, "packages/reused/CHANGELOG.md"))).toBe(false);
  });

  test("does not consume a note reintroduced in the published tree", () => {
    git(origin, "switch", "-q", "release/0.8");
    commit(origin, "Keep a pending note in the release tree", {
      ".changeset/shared-fix.md": "---\nomnesis: patch\n---\n\nStill pending.\n",
    });
    git(origin, "tag", "-a", "v0.8.3", "-m", "Next release");
    git(work, "fetch", "-q", "origin", "--tags");
    const { facts } = readSyncMainFacts(work, runGit, {
      version: "0.8.3",
      tag: "v0.8.3",
      main: "origin/main",
    });
    expect(facts.consumedChangesets).not.toContain(".changeset/shared-fix.md");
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

  test("validates optional preparation ancestry even when the release is already on main", () => {
    git(origin, "tag", "-a", "v0.8.3", "-m", "on main", "main");
    const orphan = git(work, "commit-tree", "main^{tree}", "-m", "Unrelated same tree");
    expect(() =>
      syncMain(work, "0.8.3", {
        git: runGit,
        applyVersion,
        prepRef: orphan,
        log: () => {},
      }),
    ).toThrow(/must contain the base release/u);
    expect(git(work, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(work, "status", "--porcelain")).toBe("");
    expect(applyVersion).not.toHaveBeenCalled();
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

  test("moves product workspaces including stale private versions, without changing third-party locks", () => {
    const files = {
      "package.json": '{ "version": "9.9.9", "workspaces": ["packages/*", "extension"] }\n',
      "packages/cli/package.json":
        '{\n  "name": "omnesis",\n  "version": "0.8.1",\n  "files": ["dist"]\n}\n',
      "packages/telemetry/package.json":
        '{\n  "name": "@omnesis/telemetry",\n  "private": true,\n  "version": "0.7.8"\n}\n',
      "packages/external/package.json":
        '{\n  "name": "fictional-independent-workspace",\n  "version": "0.8.1"\n}\n',
      "extension/package.json": '{\n  "name": "@omnesis/extension",\n  "version": "0.8.1"\n}\n',
    };
    const external = {
      version: "0.8.1",
      resolved: "https://example.com/dependency.tgz",
      integrity: "sha512-fictional",
    };
    files["package-lock.json"] =
      JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            "": { version: "9.9.9" },
            "packages/cli": { version: "0.8.1" },
            "packages/telemetry": { version: "0.7.8" },
            extension: { version: "0.8.1" },
            "packages/external": { version: "0.8.1" },
            "node_modules/dependency": external,
          },
        },
        null,
        2,
      ) + "\n";
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    expect(setWorkspaceVersions(root, "0.8.1", "0.8.2").sort()).toEqual([
      "extension/package.json",
      "package-lock.json",
      "packages/cli/package.json",
      "packages/telemetry/package.json",
    ]);
    expect(readFileSync(join(root, "packages/cli/package.json"), "utf8")).toBe(
      '{\n  "name": "omnesis",\n  "version": "0.8.2",\n  "files": ["dist"]\n}\n',
    );
    expect(
      JSON.parse(readFileSync(join(root, "packages/telemetry/package.json"), "utf8")).version,
    ).toBe("0.8.2");
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe(files["package.json"]);
    expect(readFileSync(join(root, "packages/external/package.json"), "utf8")).toBe(
      files["packages/external/package.json"],
    );
    const locked = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
    expect(locked.packages["node_modules/dependency"]).toEqual(external);
    expect(locked.packages[""]).toEqual({ version: "9.9.9" });
    expect(locked.packages["packages/external"]).toEqual({ version: "0.8.1" });
    for (const directory of ["packages/cli", "packages/telemetry", "extension"]) {
      expect(locked.packages[directory].version).toBe("0.8.2");
    }
    expect(setWorkspaceVersions(root, "0.8.2", "0.8.2")).toEqual([]);
  });

  test("refuses missing workspace lock records before writing any manifests", () => {
    const cli = '{\n  "name": "omnesis",\n  "version": "0.8.1"\n}\n';
    mkdirSync(join(root, "packages/cli"), { recursive: true });
    mkdirSync(join(root, "packages/core"), { recursive: true });
    writeFileSync(join(root, "package.json"), '{"workspaces":["packages/cli","packages/core"]}');
    writeFileSync(join(root, "packages/cli/package.json"), cli);
    writeFileSync(
      join(root, "packages/core/package.json"),
      '{\n  "name": "@omnesis/core",\n  "version": "0.8.1"\n}\n',
    );
    const lock = '{"packages":{"packages/cli":{"version":"0.8.1"}}}\n';
    writeFileSync(join(root, "package-lock.json"), lock);
    expect(() => setWorkspaceVersions(root, "0.8.1", "0.8.2")).toThrow(
      /missing from package-lock/u,
    );
    expect(readFileSync(join(root, "packages/cli/package.json"), "utf8")).toBe(cli);
    expect(readFileSync(join(root, "package-lock.json"), "utf8")).toBe(lock);
  });
});
