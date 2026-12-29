#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The macOS application and the Linux and Windows applications have the same controls and colours.
// desktop/parity/README.md explains the rules and what to do when this check fails.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntryScript } from "../lib/is-entry-script.mjs";
import { git, isTest, matches, patterns, placeOf, readMap } from "../surfaces/surfaces.mjs";

const repository = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MACOS = "desktop/src/Omnesis.Desktop.MacOS/Sources/";
const PARITY = "desktop/parity/";

const read = (root, path) => JSON.parse(readFileSync(join(root, path), "utf8"));

/** Names of controls in Swift. One completed at run time is given as its fixed start and `*`. */
export function macosControls(source) {
  const found = new Set();
  const literal =
    /(?:accessibilityIdentifier\(|(?<!\b(?:Locale|TimeZone|Calendar|loginItem)\()\bidentifier: )\(?"((?:[^"\\]|\\(?!\())*)(\\\(|"(\s*\+)?)/g;
  for (const [, name, end, joined] of source.matchAll(literal)) {
    if (name !== "") found.add(end === "\\(" || joined ? `${name}*` : name);
  }
  return found;
}

/** Where a text in TypeScript is a value and never the name of a control. */
const VALUE =
  /(?:\bcase |[!=]== |\bfrom |\bimport |\b(?:gap|icon|kind|mode|phase|size|status|style|symbol|tone|type|width): )$/;

/**
 * Every text in TypeScript that could name a control, in the same form. Names also reach a control
 * through the functions that draw it, so not only those written beside `name:` count.
 */
export function sharedNames(source) {
  const found = new Set();
  for (const { 2: text, index } of source.matchAll(/(["'])([a-z0-9-]+)\1/g)) {
    if (!VALUE.test(source.slice(Math.max(0, index - 16), index))) found.add(text);
  }
  for (const [, text, end] of source.matchAll(/`([a-z0-9-]+)(`|\$\{)/g)) {
    found.add(end === "`" ? text : `${text}*`);
  }
  return found;
}

/** Every control of the macOS application has a counterpart, or a reason for having none. */
export function controlErrors(controls, macos, shared) {
  const errors = [];
  const without = new Map(
    controls.macosOnly.flatMap(({ reason, controls: names }) =>
      names.map((name) => [name, reason]),
    ),
  );
  for (const [name, file] of macos) {
    const target = controls.renamed[name] ?? name;
    const excused = without.has(name);
    if (shared.has(target)) {
      if (excused)
        errors.push(`${PARITY}controls.json: "${name}" is on both sides now. Remove it.`);
    } else if (!excused) {
      errors.push(
        `${file}: the control "${name}" is not in the Linux and Windows applications. Add it there under the same name, or say why not in ${PARITY}controls.json.`,
      );
    }
  }
  for (const name of [...without.keys(), ...Object.keys(controls.renamed)]) {
    if (!macos.has(name)) {
      errors.push(
        `${PARITY}controls.json: the macOS application has no control "${name}". Remove it.`,
      );
    }
  }
  return errors;
}

const THEME = `${MACOS}OmnesisDesktop/DesktopTheme.swift`;
const PALETTE = "desktop/palette.json";

/** The palette of the macOS application: each colour's name with its light and dark value. */
export function macosPalette(source) {
  const colours = new Map();
  const canvas = /lightCanvas: UInt32 = 0x(\w{6})[^]*?darkCanvas: UInt32 = 0x(\w{6})/.exec(source);
  if (canvas) colours.set("canvas", [canvas[1], canvas[2]]);
  const landing = /enum Landing \{[^}]*\}/.exec(source)?.[0] ?? "";
  const read = (text, named) => {
    for (const [, name, light, dark] of text.matchAll(
      /static let (\w+) = adaptive\(0x(\w{6}), 0x(\w{6})\)/g,
    )) {
      colours.set(named(name), [light, dark]);
    }
  };
  read(source.replace(landing, ""), (name) => name);
  read(landing, (name) => `landing${name[0].toUpperCase()}${name.slice(1)}`);
  return new Map(
    [...colours].map(([name, values]) => [
      name,
      values.map((value) => `#${value.toUpperCase()}`).join(" / "),
    ]),
  );
}

/** The three applications wear the same colours. */
export function paletteErrors(macos, palette) {
  const shared = new Map(
    Object.entries(palette).map(([name, { light, dark }]) => [name, `${light} / ${dark}`]),
  );
  return [...new Set([...macos.keys(), ...shared.keys()])]
    .filter((name) => macos.get(name) !== shared.get(name))
    .map(
      (name) =>
        `The colour "${name}" is ${macos.get(name) ?? "missing"} in ${THEME} and ${shared.get(name) ?? "missing"} in ${PALETTE}. Make them the same, then run npm run desktop:protocol.`,
    );
}

/** The two applications' controls and colours. `npm run surfaces` compares what they do. */
export function checkDesktopParity({ root = repository } = {}) {
  const map = readMap(root);
  const list = patterns(map);
  const present = (...paths) =>
    git(root, "ls-files", "--cached", "--others", "--exclude-standard", "--", ...paths)
      .split("\n")
      .filter((path) => path && existsSync(join(root, path)));
  // A control counts where the journey is one that both applications have.
  const both = (path) => {
    if (!list.some(({ pattern }) => matches(pattern, path))) return true;
    const { id } = placeOf(list, path).place;
    const where = map.journeys.find((journey) => journey.id === id)?.where;
    return where !== undefined && where["linux-windows"]?.state !== "no";
  };
  const macos = new Map();
  for (const path of present(MACOS).filter((file) => file.endsWith(".swift") && both(file))) {
    for (const name of macosControls(readFileSync(join(root, path), "utf8"))) macos.set(name, path);
  }
  const shared = new Set(
    present(...["screens", "app", "library"].map((folder) => `packages/desktop-ui/src/${folder}`))
      .filter((path) => path.endsWith(".ts") && !isTest(path))
      .flatMap((path) => [...sharedNames(readFileSync(join(root, path), "utf8"))]),
  );
  return [
    ...controlErrors(read(root, `${PARITY}controls.json`), macos, shared),
    ...(existsSync(join(root, THEME))
      ? paletteErrors(macosPalette(readFileSync(join(root, THEME), "utf8")), read(root, PALETTE))
      : []),
  ];
}

if (isEntryScript(import.meta.url)) {
  const errors = checkDesktopParity();
  if (errors.length === 0) {
    process.stdout.write("The desktop applications have the same controls and colours.\n");
  } else {
    process.stderr.write(
      `The desktop applications differ (${errors.length}). ${PARITY}README.md says what to do.\n${errors.map((error) => `  - ${error}\n`).join("")}`,
    );
    process.exitCode = 1;
  }
}
