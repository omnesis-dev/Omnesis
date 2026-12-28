// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkDesktopParity,
  macosControls,
  macosPalette,
  paletteErrors,
  sharedNames,
} from "./check-parity.mjs";

const swift = "desktop/src/Omnesis.Desktop.MacOS/Sources/OmnesisDesktop";
const shared = "packages/desktop-ui/src/screens/notes/notes.ts";
const surface = (folder, extension) => ({
  title: folder,
  root: folder,
  files: [`*${extension}`],
});

let root;
const write = (path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
};
const errors = () => checkDesktopParity({ root });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "omnesis-parity-"));
  write("surfaces/surfaces.json", {
    surfaces: {
      macos: surface("desktop/src/Omnesis.Desktop.MacOS/Sources/", ".swift"),
      "linux-windows": surface("packages/desktop-ui/src/", ".ts"),
    },
    groups: {},
  });
  write("surfaces/journeys/notes.json", {
    title: "Notes",
    where: { macos: "yes", "linux-windows": "yes" },
    files: { macos: ["OmnesisDesktop/Notes*.swift"], "linux-windows": ["screens/notes/"] },
  });
  write("surfaces/journeys/safari.json", {
    title: "Safari",
    where: { macos: "yes", "linux-windows": "no: Browsers there use the extension." },
    files: { macos: ["OmnesisDesktop/Safari.swift"] },
  });
  write("surfaces/plumbing.json", [
    { reason: "Drawing", files: { macos: ["OmnesisDesktop/Theme.swift"] } },
  ]);
  write("desktop/parity/controls.json", { renamed: {}, macosOnly: [] });
  write(`${swift}/NotesView.swift`, 'Button("Save").accessibilityIdentifier("note-save")\n');
  write(`${swift}/Theme.swift`, 'Text("").accessibilityIdentifier("theme")\n');
  write(shared, 'ui.button({ name: "note-save" });\n');
  write(`${swift}/Safari.swift`, 'Text("").accessibilityIdentifier("safari-setup")\n');
  execFileSync("git", ["-C", root, "init", "-q"]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("controls", () => {
  it("compares only journeys that both applications have", () => {
    expect(errors()).toEqual([]);
  });

  it("refuses a macOS control that the other applications lack", () => {
    write(`${swift}/NotesView.swift`, 'x.accessibilityIdentifier("note-pin")\n');
    const missing = [expect.stringContaining('"note-pin" is not in the Linux and Windows')];
    expect(errors()).toEqual(missing);
    write("desktop/parity/controls.json", { renamed: { "note-pin": "note-save" }, macosOnly: [] });
    expect(errors()).toEqual([]);
    write("desktop/parity/controls.json", {
      renamed: {},
      macosOnly: [{ reason: "Pins are a macOS idea.", controls: ["note-pin", "note-gone"] }],
    });
    expect(errors()).toEqual([expect.stringContaining('no control "note-gone"')]);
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
