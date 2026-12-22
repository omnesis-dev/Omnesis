// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkDesktopParity,
  macosControls,
  macosPalette,
  matches,
  paletteErrors,
  removeSettledNotes,
  sharedNames,
} from "./check-parity.mjs";

const swift = "macos-experimental/Sources/OmnesisDesktop";
const shared = "packages/desktop-ui/src/screens/notes/notes.ts";
const map = {
  areas: {
    notes: {
      title: "Notes",
      macos: ["OmnesisDesktop/Notes*.swift"],
      shared: ["packages/desktop-ui/src/screens/notes/"],
    },
  },
  macosOnly: [{ reason: "Drawing", files: ["OmnesisDesktop/Theme.swift"] }],
  renderers: { gtk: "desktop/src/Gtk/", winui: "desktop/src/WinUI/" },
};

let root;
let base;
const write = (path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
};
const git = (...args) =>
  execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
const commit = () => {
  git("add", "-A");
  git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "change");
  return git("rev-parse", "HEAD");
};
const note = (more = {}) => ({
  area: "notes",
  changed: "macos",
  status: "settled",
  reason: "Only the drawing of the caret changed on macOS.",
  ...more,
});
const errors = (options = {}) => checkDesktopParity({ root, base, ...options });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "omnesis-parity-"));
  write("desktop/parity/areas.json", map);
  write("desktop/parity/controls.json", { renamed: {}, macosOnly: [] });
  write(`${swift}/NotesView.swift`, 'Button("Save").accessibilityIdentifier("note-save")\n');
  write(`${swift}/Theme.swift`, 'Text("").accessibilityIdentifier("theme")\n');
  write(shared, 'ui.button({ name: "note-save" });\n');
  write("desktop/src/Gtk/Button.cs", "class A {}\n");
  write("desktop/src/WinUI/Button.cs", "class A {}\n");
  git("init", "-q");
  base = commit();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("one side changing alone", () => {
  const addMacControl = () =>
    write(
      `${swift}/NotesView.swift`,
      'Button("Save").accessibilityIdentifier("note-save")\nlet limit = 5\n',
    );

  it("accepts an unchanged tree and a change to both sides", () => {
    expect(errors()).toEqual([]);
    addMacControl();
    write(shared, 'ui.button({ name: "note-save", disabled: true });\n');
    expect(errors()).toEqual([]);
  });

  it.each([
    ["the macOS side", addMacControl, "only the macos side changed"],
    [
      "the shared side",
      () => write(shared, 'f("note-save", 2);\n'),
      "only the shared side changed",
    ],
    ["one renderer", () => write("desktop/src/Gtk/New.cs", "class B {}\n"), "only the gtk side"],
  ])("refuses %s, committed or not", (_, change, message) => {
    change();
    expect(errors()).toEqual([expect.stringContaining(message)]);
    commit();
    expect(errors()).toEqual([expect.stringContaining(message)]);
  });

  it("ignores comments, blank lines and tests", () => {
    write(
      `${swift}/NotesView.swift`,
      '/// Saves.\n\nButton("Save").accessibilityIdentifier("note-save")\n',
    );
    write("packages/desktop-ui/src/screens/notes/notes.test.ts", "test();\n");
    expect(errors()).toEqual([]);
  });

  it("accepts a note for that side, written with the change", () => {
    addMacControl();
    write("desktop/parity/notes/caret.json", note());
    expect(errors()).toEqual([]);
    // The same note does not excuse the next change.
    base = commit();
    write(`${swift}/NotesView.swift`, 'accessibilityIdentifier("note-save")\nlet limit = 6\n');
    expect(errors()).toHaveLength(1);
  });

  it("does not accept a note for the other side or an empty reason", () => {
    addMacControl();
    write("desktop/parity/notes/caret.json", note({ changed: "shared" }));
    expect(errors()).toEqual([expect.stringContaining("only the macos side changed")]);
    write("desktop/parity/notes/caret.json", note({ reason: "n/a" }));
    expect(errors()).toEqual([expect.stringContaining('"reason" says what changed')]);
  });

  it("has nothing to compare with before the map existed", () => {
    git("rm", "-q", "desktop/parity/areas.json");
    base = commit();
    write("desktop/parity/areas.json", map);
    addMacControl();
    expect(errors()).toEqual([]);
  });
});

describe("the map", () => {
  it("refuses a new macOS file in no area, and a pattern without a file", () => {
    write(`${swift}/Calendar.swift`, "struct Calendar {}\n");
    rmSync(join(root, swift, "Theme.swift"));
    expect(errors({ base: undefined })).toEqual([
      expect.stringContaining("Calendar.swift is in no area"),
      expect.stringContaining(
        '"OmnesisDesktop/Theme.swift" in macosOnly (Drawing) matches no file',
      ),
    ]);
  });

  it("matches within one folder, or everything below", () => {
    expect(matches("a/*.ts", "a/b.ts")).toBe(true);
    expect(matches("a/*.ts", "a/b/c.ts")).toBe(false);
    expect(matches("a/", "a/b/c.ts")).toBe(true);
    expect(matches("a.ts", "axts")).toBe(false);
  });
});

describe("controls", () => {
  it("refuses a macOS control that the other applications lack", () => {
    write(`${swift}/NotesView.swift`, 'x.accessibilityIdentifier("note-pin")\n');
    const missing = [expect.stringContaining('"note-pin" is not in the Linux and Windows')];
    expect(errors({ base: undefined })).toEqual(missing);
    write("desktop/parity/controls.json", { renamed: { "note-pin": "note-save" }, macosOnly: [] });
    expect(errors({ base: undefined })).toEqual([]);
    write("desktop/parity/controls.json", {
      renamed: {},
      macosOnly: [{ reason: "Pins are a macOS idea.", controls: ["note-pin", "note-gone"] }],
    });
    expect(errors({ base: undefined })).toEqual([
      expect.stringContaining('no control "note-gone"'),
    ]);
  });

  it("reads fixed names and the fixed start of names completed at run time", () => {
    expect([
      ...macosControls(
        '.accessibilityIdentifier("a-b") .accessibilityIdentifier("row-" + id) .accessibilityIdentifier("item-\\(id)") f(identifier: "c") Locale(identifier: "en") .accessibilityIdentifier(name)',
      ),
    ]).toEqual(["a-b", "row-*", "item-*", "c"]);
    expect([...sharedNames('name: "a-b", name: `row-${id}`, name: `plain`')]).toEqual([
      "a-b",
      "row-*",
      "plain",
    ]);
    expect([...sharedNames('kind: "failed", x === "home"; field("a-b")')]).toEqual(["a-b"]);
  });
});

it("lets a release go once nothing is pending, then drops the settled notes", () => {
  write("desktop/parity/notes/a.json", note());
  write("desktop/parity/notes/b.json", note({ status: "pending" }));
  expect(errors({ release: true })).toEqual([expect.stringContaining("b.json: notes is not")]);
  expect(removeSettledNotes(root)).toEqual(["desktop/parity/notes/a.json"]);
  expect(existsSync(join(root, "desktop/parity/notes/b.json"))).toBe(true);
});

describe("the palette", () => {
  const theme = `
    enum Landing {
        static let base = adaptive(0xFFFFFF, 0x070B12)
    }
    static let lightCanvas: UInt32 = 0xF4F6F8
    static let darkCanvas: UInt32 = 0x0D1117
    static let accent = adaptive(0x075FC4, 0x75B5FF)
    static let focusRing = accent`;
  const palette = {
    canvas: { light: "#F4F6F8", dark: "#0D1117" },
    accent: { light: "#075FC4", dark: "#75B5FF" },
    landingBase: { light: "#FFFFFF", dark: "#070B12" },
  };

  it("is the same in every application", () => {
    expect(paletteErrors(macosPalette(theme), palette)).toEqual([]);
  });

  it("names a colour that changed, came or went on one side only", () => {
    const { canvas, landingBase } = palette;
    const errors = paletteErrors(macosPalette(theme), {
      canvas: { ...canvas, dark: "#000000" },
      landingBase,
      mint: { light: "#19734B", dark: "#86D9AB" },
    });
    expect(errors).toHaveLength(3);
    expect(errors.join()).toMatch(/"canvas".*"accent".*missing.*"mint"/s);
  });
});
