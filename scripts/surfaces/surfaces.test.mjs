// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "./cli.mjs";
import { checkSurfaces, git as run, matches, readMap } from "./surfaces.mjs";

const WHY = "Looked at the page there, and it already does this.";
let root;
let base;

const write = (path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
};
const git = (...args) =>
  run(
    root,
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    ...args,
  ).trim();
const commit = () => {
  git("add", "-A");
  git("commit", "-qm", "change");
  return git("rev-parse", "HEAD");
};
const check = () => checkSurfaces({ root, base });
/** Each unanswered journey with the surfaces it did not reach. */
const gaps = () =>
  Object.fromEntries(check().gaps.map(({ journey, missing }) => [journey.id, missing]));

const settings = {
  title: "Settings",
  where: { all: "yes" },
  files: { web: ["settings/"], phone: ["Settings*.swift"], desk: ["settings/"] },
  journeys: {
    models: {
      title: "Models",
      where: { desk: "simpler: One page with a plain question." },
      files: { web: ["settings/models.js"], phone: ["SettingsModels.swift"] },
    },
    raw: {
      title: "Raw configuration",
      where: { apps: "no: It is for people who look inside." },
      files: { web: ["settings/raw.js"] },
    },
  },
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "omnesis-surfaces-"));
  write("surfaces/surfaces.json", {
    surfaces: {
      web: { title: "portal", root: "web/", files: ["*.js"] },
      phone: { title: "phone app", root: "phone/", files: ["*.swift"] },
      desk: { title: "desktop app", root: "desk/", files: ["*.ts"] },
    },
    groups: { apps: ["phone", "desk"], all: ["web", "phone", "desk"] },
  });
  write("surfaces/journeys/settings.json", settings);
  write("surfaces/journeys/wording.json", {
    title: "Wording",
    where: { all: "yes" },
    aloneOnly: true,
    files: { web: ["text.js"] },
  });
  write("surfaces/plumbing.json", [{ reason: "Requests", files: { web: ["api.js"] } }]);
  for (const path of [
    "web/settings/main.js",
    "web/settings/models.js",
    "web/settings/raw.js",
    "web/text.js",
    "web/api.js",
    "phone/SettingsMain.swift",
    "phone/SettingsModels.swift",
    "desk/settings/main.ts",
  ])
    write(path, "one();\n");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  base = commit();
  git("update-ref", "refs/remotes/origin/main", base);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a change", () => {
  it("is refused until it reaches every surface the journey belongs in", () => {
    write("web/settings/main.js", "two();\n");
    expect(gaps()).toEqual({ settings: ["phone", "desk"] });
    commit();
    expect(gaps()).toEqual({ settings: ["phone", "desk"] });
    write("phone/SettingsMain.swift", "two();\n");
    write("desk/settings/main.ts", "two();\n");
    expect(gaps()).toEqual({});
  });

  it("follows where the journey belongs, and a place inherited from the journey around it", () => {
    write("web/settings/raw.js", "two();\n");
    expect(gaps()).toEqual({});
    write("phone/SettingsModels.swift", "two();\n");
    // The change to raw.js touches the portal, but not this journey.
    expect(gaps()).toEqual({ "settings/models": ["web", "desk"] });
    // The desktop application does both jobs in one file, mapped to the wider journey.
    write("desk/settings/main.ts", "two();\n");
    expect(gaps()["settings/models"]).toEqual(["web"]);
  });

  it("ignores comments, blank lines, tests, plumbing and text changed with its page", () => {
    write("web/settings/main.js", "// Why.\n\none();\n");
    write("web/settings/main.test.js", "test();\n");
    write("web/api.js", "two();\n");
    expect(gaps()).toEqual({});
    write("web/text.js", "two();\n");
    expect(gaps()).toEqual({ wording: ["phone", "desk"] });
    write("web/settings/raw.js", "two();\n");
    expect(gaps()).toEqual({});
  });

  it("has nothing to compare with before the map existed", () => {
    git("rm", "-rq", "--cached", "surfaces");
    git("commit", "-qm", "before");
    base = git("rev-parse", "HEAD");
    write("web/settings/main.js", "two();\n");
    expect(gaps()).toEqual({});
  });
});

describe("an answer", () => {
  it("covers the surfaces it names, for that journey and those inside it, in this change only", () => {
    write("web/settings/models.js", "two();\n");
    answer(root, ["settings", "--not-needed", "phone", WHY]);
    expect(gaps()).toEqual({ "settings/models": ["desk"] });
    answer(root, ["settings/models", "--owed", "desk", "The page still lists the old models."]);
    expect(gaps()).toEqual({});
    base = commit();
    write("web/settings/models.js", "three();\n");
    expect(gaps()).toEqual({ "settings/models": ["phone", "desk"] });
    expect(check().owed).toMatchObject([{ journey: "settings/models", surface: "desk" }]);
  });

  it("is refused without a reason, a known journey and a known surface", () => {
    expect(() => answer(root, ["settings", "--not-needed", "phone", "n/a"])).toThrow("say why");
    expect(() => answer(root, ["setings", "--not-needed", "phone", WHY])).toThrow("no journey");
    expect(() => answer(root, ["settings", "--not-needed", "fridge", WHY])).toThrow("surface");
    expect(() => answer(root, ["settings"])).toThrow("notNeeded");
  });

  it("removes answers that main already has, and keeps what is owed", () => {
    answer(root, ["settings", "--not-needed", "apps", WHY]);
    answer(root, ["settings/models", "--owed", "desk", "The page still lists the old models."]);
    git("update-ref", "refs/remotes/origin/main", commit());
    git("checkout", "-qb", "next");
    answer(root, ["settings", "--not-needed", "phone", WHY]);
    expect(readdirSync(join(root, "surfaces/answers")).toSorted()).toEqual([
      "main-settings-models.json",
      "next-settings.json",
    ]);
  });

  it("is not needed again by the work that pays a debt", () => {
    write("surfaces/answers/late.json", {
      journeys: ["settings/models"],
      owed: { desk: "The page still lists the old models." },
    });
    base = commit();
    write("desk/settings/main.ts", "two();\n");
    expect(gaps()).toEqual({ settings: ["web", "phone"] });
    rmSync(join(root, "surfaces/answers/late.json"));
    expect(gaps()).toEqual({});
  });
});

describe("the map", () => {
  const errors = () => check().errors;
  const change = (more) => write("surfaces/journeys/settings.json", { ...settings, ...more });

  it("refuses an interface file without a place, and a pattern without a file", () => {
    write("phone/Calendar.swift", "one();\n");
    rmSync(join(root, "web/api.js"));
    expect(errors()).toEqual([
      expect.stringContaining('"api.js" for web names no file'),
      expect.stringContaining("phone/Calendar.swift has no place in the map"),
    ]);
  });

  it("asks where a journey belongs until somebody has decided", () => {
    change({ where: { web: "yes", phone: "yes" } });
    expect(errors()).toContainEqual(expect.stringContaining("whether the desktop app has it"));
    change({ where: { web: "yes", phone: "yes", desk: "ask: Is it too technical?" } });
    expect(errors()).toContainEqual(expect.stringContaining("Ask the maintainer"));
    change({ where: { web: "yes", phone: "yes", desk: "no" }, files: { web: ["settings/"] } });
    expect(errors()).toContainEqual(expect.stringContaining("needs a reason"));
  });

  it("refuses a journey that a surface should have and does not, unless it is owed", () => {
    write("surfaces/journeys/notes.json", {
      title: "Notes",
      where: { all: "yes", desk: "no: Its owner writes notes elsewhere." },
      files: { web: ["notes.js"] },
    });
    write("web/notes.js", "one();\n");
    expect(errors()).toEqual([expect.stringContaining("belongs in the phone app, and no file")]);
    answer(root, ["notes", "--owed", "phone", "There is no page for notes at all yet."]);
    expect(errors()).toEqual([]);
  });

  it("matches within one folder, or everything below", () => {
    expect(matches("a/*.ts", "a/b.ts")).toBe(true);
    expect(matches("a/*.ts", "a/b/c.ts")).toBe(false);
    expect(matches("a/", "a/b/c.ts")).toBe(true);
    expect(matches("a.ts", "axts")).toBe(false);
  });
});

describe("this repository", () => {
  const repository = join(dirname(fileURLToPath(import.meta.url)), "../..");

  it("keeps the inside of the gateway in the portal, and the desktop applications alike", () => {
    const { journeys } = readMap(repository);
    const { where: debug } = journeys.find(({ id }) => id === "debug");
    const has = Object.keys(debug).filter((surface) => debug[surface].state !== "no");
    expect(has).toEqual(["portal"]);
    // Each of these differs by decision; the journey says why.
    const differ = journeys.filter(
      ({ where }) => where.macos?.state !== where["linux-windows"]?.state,
    );
    expect(differ.map(({ id }) => id)).toEqual([
      "assistants",
      "notes",
      "notes/quick",
      "phone-sources/safari",
      "sources/add",
    ]);
  });

  it("explains every command the README names", () => {
    const readme = readFileSync(join(repository, "surfaces/README.md"), "utf8");
    for (const command of ["list", "show", "answer"])
      expect(readme).toContain(`npm run surfaces -- ${command}`);
  });
});
