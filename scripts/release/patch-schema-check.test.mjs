// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  SCHEMA_VERSION_FILE,
  parseSchemaVersion,
  patchSchemaChange,
} from "./patch-schema-check.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "release test",
  GIT_AUTHOR_EMAIL: "maya@example.com",
  GIT_COMMITTER_NAME: "release test",
  GIT_COMMITTER_EMAIL: "maya@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

function runGit(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv });
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

describe("parseSchemaVersion", () => {
  test("reads the repository's own declaration", () => {
    const source = readFileSync(join(repoRoot, SCHEMA_VERSION_FILE), "utf8");
    expect(parseSchemaVersion(source)).toBeGreaterThan(0);
  });

  test("returns null without the declaration", () => {
    expect(parseSchemaVersion("export const OTHER = 3;\n")).toBeNull();
  });
});

describe("patchSchemaChange", () => {
  let repo;
  const git = (...args) => {
    const result = runGit(repo, args);
    if (result.code !== 0) throw new Error(result.stderr);
    return result.stdout;
  };
  const commitSchema = (version, message) => {
    mkdirSync(join(repo, dirname(SCHEMA_VERSION_FILE)), { recursive: true });
    writeFileSync(
      join(repo, SCHEMA_VERSION_FILE),
      `/** The live schema version. */\nexport const LATEST_SCHEMA_VERSION = ${version};\n`,
    );
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "omnesis-schema-check-"));
    git("init", "-q", "-b", "main");
    commitSchema(224, "0.8.0");
    git("tag", "-a", "v0.8.0", "-m", "0.8.0");
    commitSchema(225, "0.8.1");
    git("tag", "-a", "v0.8.1", "-m", "0.8.1");
    commitSchema(226, "a migration on main");
    git("tag", "-a", "v0.9.0", "-m", "0.9.0");
    git("switch", "-q", "-c", "release/0.8", "v0.8.1");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  test("passes a branch whose schema is its base release's", () => {
    writeFileSync(join(repo, "fix.txt"), "a fix\n");
    git("add", "fix.txt");
    git("commit", "-q", "-m", "a fix");
    expect(patchSchemaChange(repo, runGit)).toBeNull();
  });

  test("refuses a branch that moved the schema, naming both versions and the base", () => {
    commitSchema(226, "a migration on the branch");
    const result = patchSchemaChange(repo, runGit);
    expect(result.refusal).toMatch(
      /LATEST_SCHEMA_VERSION is 226 here and 225 at v0\.8\.1, the release this branch starts from/u,
    );
    expect(result.refusal).toMatch(/skip or misapply/u);
  });

  test("the override turns the refusal into a note", () => {
    commitSchema(226, "main's migration, cherry-picked");
    expect(patchSchemaChange(repo, runGit, { allowed: true })).toEqual({
      note: expect.stringMatching(
        /^! LATEST_SCHEMA_VERSION is 226 here.*--allow-schema-change\.$/u,
      ),
    });
  });

  test("ignores prerelease tags when choosing the base release", () => {
    commitSchema(226, "a migration on the branch");
    git("tag", "-a", "v0.8.2-rc.1", "-m", "candidate");
    expect(patchSchemaChange(repo, runGit).refusal).toMatch(/at v0\.8\.1,/u);
  });

  test("a base release without the file still refuses, saying so", () => {
    git("switch", "-q", "--orphan", "fresh");
    writeFileSync(join(repo, "README"), "x\n");
    git("add", "README");
    git("commit", "-q", "-m", "a release before the schema file");
    git("tag", "-a", "v0.0.1", "-m", "0.0.1");
    commitSchema(1, "the schema file");
    expect(patchSchemaChange(repo, runGit).refusal).toMatch(
      /v0\.0\.1 declares no LATEST_SCHEMA_VERSION/u,
    );
  });

  test("no base release means nothing to compare", () => {
    git("switch", "-q", "--orphan", "untagged");
    commitSchema(1, "first");
    expect(patchSchemaChange(repo, runGit)).toBeNull();
  });
});
