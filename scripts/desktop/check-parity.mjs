#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Keeps the macOS application and the Linux and Windows applications doing the same things.
// desktop/parity/README.md explains the rules and what to do when this check fails.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntryScript } from "../lib/is-entry-script.mjs";

const repository = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MACOS = "macos-experimental/Sources/";
const PARITY = "desktop/parity/";
const NOTES = `${PARITY}notes/`;
const RENDERERS = "renderers";
const MIN_REASON = 20;

const read = (root, path) => JSON.parse(readFileSync(join(root, path), "utf8"));
const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const matchers = new Map();
/** `*` matches within one folder and a trailing `/` everything below. */
export function matches(pattern, path) {
  let expression = matchers.get(pattern);
  if (!expression) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
    expression = new RegExp(`^${escaped}${pattern.endsWith("/") ? ".*" : ""}$`);
    matchers.set(pattern, expression);
  }
  return expression.test(path);
}

const isTest = (path) => /\.test\.[cm]?[jt]s$|\/(?:tests?|testing|bin|obj|Generated)\//i.test(path);

/** Every macOS source file has one place in the map, and every pattern still names a file. */
export function mapErrors(map, macosFiles) {
  const places = [
    ...Object.entries(map.areas).flatMap(([area, { macos }]) =>
      macos.map((pattern) => [area, pattern]),
    ),
    ...map.macosOnly.flatMap(({ reason, files }) =>
      files.map((pattern) => [`macosOnly (${reason})`, pattern]),
    ),
  ];
  const errors = [];
  for (const file of macosFiles) {
    const found = new Set(
      places.filter(([, pattern]) => matches(pattern, file)).map(([place]) => place),
    );
    if (found.size === 0) {
      errors.push(
        `${MACOS}${file} is in no area. Add it to ${PARITY}areas.json, and add what it does to the Linux and Windows applications.`,
      );
    } else if (found.size > 1) {
      errors.push(`${MACOS}${file} is in more than one area: ${[...found].join(", ")}.`);
    }
  }
  for (const [place, pattern] of places) {
    if (!macosFiles.some((file) => matches(pattern, file))) {
      errors.push(`${PARITY}areas.json: "${pattern}" in ${place} matches no file.`);
    }
  }
  return errors;
}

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

export function noteErrors(map, notes) {
  return notes.flatMap(({ path, note }) => {
    const known = note.area === RENDERERS || Object.hasOwn(map.areas, note.area);
    const sides = note.area === RENDERERS ? Object.keys(map.renderers) : ["macos", "shared"];
    return [
      !known && `${path}: "${note.area}" is not an area.`,
      known && !sides.includes(note.changed) && `${path}: "changed" is ${sides.join(" or ")}.`,
      !["settled", "pending"].includes(note.status) &&
        `${path}: "status" is "settled" or "pending".`,
      (note.reason ?? "").trim().length < MIN_REASON &&
        `${path}: "reason" says what changed and why the other side is right as it is, or what it still needs.`,
    ].filter(Boolean);
  });
}

/** Areas where one side changed alone. `changed` holds the changed files, `notes` the changed notes. */
export function changeErrors(map, changed, notes) {
  const pairs = [
    ...Object.entries(map.areas).map(([area, { title, macos, shared }]) => ({
      area,
      title,
      sides: { macos: macos.map((pattern) => MACOS + pattern), shared },
    })),
    {
      area: RENDERERS,
      title: "Native controls of the Linux and Windows applications",
      sides: Object.fromEntries(
        Object.entries(map.renderers).map(([name, folder]) => [name, [folder]]),
      ),
    },
  ];
  return pairs.flatMap(({ area, title, sides }) => {
    const [one, other] = Object.entries(sides).map(([side, patterns]) => ({
      side,
      patterns,
      files: changed.filter(
        (file) => !isTest(file) && patterns.some((pattern) => matches(pattern, file)),
      ),
    }));
    if (one.files.length > 0 === other.files.length > 0) return [];
    const [touched, missed] = one.files.length > 0 ? [one, other] : [other, one];
    if (notes.some(({ note }) => note.area === area && note.changed === touched.side)) return [];
    return [
      `${title} (${area}): only the ${touched.side} side changed.\n` +
        touched.files.map((file) => `      ${file}\n`).join("") +
        `    Make the same change on the ${missed.side} side (${missed.patterns.slice(0, 3).join(", ")}${missed.patterns.length > 3 ? ", …" : ""})\n` +
        `    or add ${NOTES}<name>.json: ` +
        JSON.stringify({ area, changed: touched.side, status: "settled", reason: "…" }),
    ];
  });
}

/** A branch that starts from before the map existed has no earlier agreement to keep. */
function hasMap(root, base) {
  return git(root, "ls-tree", "--name-only", base, `${PARITY}areas.json`) !== "";
}

/** Files with a change to something other than comments and blank lines, committed or not. */
function changedFiles(root, base) {
  const files = new Set(
    git(root, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean),
  );
  let file;
  for (const line of git(root, "diff", "--no-ext-diff", "--no-renames", "-w", "-U0", base).split(
    "\n",
  )) {
    if (line.startsWith("diff --git ")) file = line.slice(line.lastIndexOf(" b/") + 3);
    else if (/^(?:\+\+\+|---) /.test(line)) continue;
    else if (/^[+-]\s*(?!\/\/|\/?\*|$)\S/.test(line)) files.add(file);
  }
  return [...files];
}

export function readNotes(root = repository) {
  const folder = join(root, NOTES);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({ path: NOTES + name, note: read(root, NOTES + name) }));
}

/** What a release still owes: a change that one application has and another does not. */
export const releaseErrors = (notes) =>
  notes
    .filter(({ note }) => note.status === "pending")
    .map(
      ({ path, note }) => `${path}: ${note.area} is not the same everywhere yet. ${note.reason}`,
    );

/** Settled notes have done their work once a release is cut. */
export function removeSettledNotes(root = repository) {
  const settled = readNotes(root).filter(({ note }) => note.status === "settled");
  for (const { path } of settled) rmSync(join(root, path));
  return settled.map(({ path }) => path);
}

export function checkDesktopParity({ root = repository, base, release = false } = {}) {
  const map = read(root, `${PARITY}areas.json`);
  const notes = readNotes(root);
  const present = (...paths) =>
    git(root, "ls-files", "--cached", "--others", "--exclude-standard", "--", ...paths)
      .split("\n")
      .filter((path) => path && existsSync(join(root, path)));
  const macosFiles = present(MACOS)
    .filter((path) => path.endsWith(".swift"))
    .map((path) => path.slice(MACOS.length));
  const macos = new Map();
  for (const file of macosFiles) {
    if (map.macosOnly.some(({ files }) => files.some((pattern) => matches(pattern, file))))
      continue;
    for (const name of macosControls(readFileSync(join(root, MACOS, file), "utf8"))) {
      macos.set(name, MACOS + file);
    }
  }
  const shared = new Set(
    present("packages/desktop-ui/src/screens", "packages/desktop-ui/src/app")
      .filter((path) => path.endsWith(".ts") && !isTest(path))
      .flatMap((path) => [...sharedNames(readFileSync(join(root, path), "utf8"))]),
  );
  const errors = [
    ...mapErrors(map, macosFiles),
    ...controlErrors(read(root, `${PARITY}controls.json`), macos, shared),
    ...noteErrors(map, notes),
    ...(existsSync(join(root, THEME))
      ? paletteErrors(macosPalette(readFileSync(join(root, THEME), "utf8")), read(root, PALETTE))
      : []),
  ];
  if (base && hasMap(root, base)) {
    const changed = changedFiles(root, base);
    errors.push(
      ...changeErrors(
        map,
        changed,
        notes.filter(({ path }) => changed.includes(path)),
      ),
    );
  }
  if (release) errors.push(...releaseErrors(notes));
  return errors;
}

function main(args) {
  const at = args.indexOf("--base");
  const from = at < 0 ? undefined : args[at + 1];
  if (at >= 0 && !from) throw new Error("--base needs a commit.");
  const base =
    from && (args.includes("--exact") ? from : git(repository, "merge-base", from, "HEAD").trim());
  const errors = checkDesktopParity({ base, release: args.includes("--release") });
  if (errors.length === 0) {
    process.stdout.write("The macOS, Linux and Windows applications match.\n");
    return;
  }
  process.stderr.write(
    `The desktop applications differ (${errors.length}). ${PARITY}README.md says what to do.\n${errors.map((error) => `  - ${error}\n`).join("")}`,
  );
  process.exitCode = 1;
}

if (isEntryScript(import.meta.url)) main(process.argv.slice(2));
