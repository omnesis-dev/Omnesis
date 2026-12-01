// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  KEYED_MIGRATIONS_FILE,
  SCHEMA_VERSION_FILE,
  parseMigrationKeys,
  parseNumberedHead,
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

describe("parseNumberedHead", () => {
  test("reads the repository's own declaration", () => {
    const source = readFileSync(join(repoRoot, SCHEMA_VERSION_FILE), "utf8");
    expect(parseNumberedHead(source)).toBeGreaterThan(0);
  });

  test("returns null without the declaration", () => {
    expect(parseNumberedHead("export const OTHER = 3;\n")).toBeNull();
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
      /The numbered schema head is 226 here and 225 at v0\.8\.1, the release this branch starts from/u,
    );
    expect(result.refusal).toMatch(/skip or misapply/u);
  });

  test("the override turns the refusal into a note", () => {
    commitSchema(226, "main's migration, cherry-picked");
    expect(patchSchemaChange(repo, runGit, { allowed: true })).toEqual({
      note: expect.stringMatching(
        /^! The numbered schema head is 226 here.*--allow-schema-change\.$/u,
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
      /v0\.0\.1 declares no numbered schema head/u,
    );
  });

  test("no base release means nothing to compare", () => {
    git("switch", "-q", "--orphan", "untagged");
    commitSchema(1, "first");
    expect(patchSchemaChange(repo, runGit)).toBeNull();
  });
});

describe("keyed migrations on a patch branch", () => {
  let repo;
  const git = (...args) => {
    const result = runGit(repo, args);
    if (result.code !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  const commitKeyed = (keys, message) => {
    mkdirSync(join(repo, dirname(SCHEMA_VERSION_FILE)), { recursive: true });
    writeFileSync(
      join(repo, SCHEMA_VERSION_FILE),
      "export const LEGACY_SCHEMA_HEAD = 225;\n" +
        "export const KEYED_SCHEMA_VERSION = 1_000_000;\n" +
        "export const LATEST_SCHEMA_VERSION = KEYED_SCHEMA_VERSION;\n",
    );
    writeFileSync(
      join(repo, KEYED_MIGRATIONS_FILE),
      "export const KEYED_MIGRATIONS = [\n" +
        keys.map((key) => `  {\n    key: "${key}",\n    description: "x",\n  },\n`).join("") +
        "];\n",
    );
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "omnesis-keyed-check-"));
    git("init", "-q", "-b", "main");
    commitKeyed(["2030-01-01-base"], "0.9.0");
    git("tag", "-a", "v0.9.0", "-m", "0.9.0");
    commitKeyed(["2030-01-01-base", "2030-01-05-on-main"], "a migration on main");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-q", "-c", "release/0.9", "v0.9.0");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  test("reads keys in list order and the numbered head of either layout", () => {
    expect(
      parseMigrationKeys(
        '  {\n    key: "2030-01-02-b",\n  },\n  {\n    key: "2030-01-01-a",\n  },\n',
      ),
    ).toEqual(["2030-01-02-b", "2030-01-01-a"]);
    // A tree from before keyed migrations, such as an older release branch,
    // has no such file.
    const own = join(repoRoot, KEYED_MIGRATIONS_FILE);
    if (existsSync(own)) {
      expect(parseMigrationKeys(readFileSync(own, "utf8")).length).toBeGreaterThan(0);
    }
    expect(parseNumberedHead("export const LEGACY_SCHEMA_HEAD = 225;\n")).toBe(225);
    expect(parseNumberedHead("export const LATEST_SCHEMA_VERSION = 220;\n")).toBe(220);
  });

  test("a keyed migration cherry-picked from main is listed, not refused", () => {
    commitKeyed(["2030-01-01-base", "2030-01-05-on-main"], "cherry-pick main's migration");
    const result = patchSchemaChange(repo, runGit);
    expect(result.refusal).toBeUndefined();
    expect(result.note).toMatch(/adds keyed migration\(s\) 2030-01-05-on-main/u);
    expect(result.note).not.toMatch(/origin\/main does not have/u);
  });

  test("a keyed migration only on the branch is listed, and main's missing key is named", () => {
    commitKeyed(["2030-01-01-base", "2030-01-09-branch-only"], "a branch-only migration");
    const result = patchSchemaChange(repo, runGit);
    expect(result.refusal).toBeUndefined();
    expect(result.note).toMatch(/origin\/main does not have 2030-01-09-branch-only yet/u);
  });

  test("a branch adding no keyed migration has nothing to say", () => {
    writeFileSync(join(repo, "fix.txt"), "a fix\n");
    git("add", "fix.txt");
    git("commit", "-q", "-m", "a fix");
    expect(patchSchemaChange(repo, runGit)).toBeNull();
  });
});
