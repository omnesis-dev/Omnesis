#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// npm run surfaces: checks that a change reached every application it belongs in.

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntryScript } from "../lib/is-entry-script.mjs";
import {
  ANSWERS,
  MAP,
  answerErrors,
  checkSurfaces,
  filesAt,
  filesOf,
  git,
  matches,
  patterns,
  placeOf,
  readAnswers,
  readMap,
} from "./surfaces.mjs";

const repository = join(dirname(fileURLToPath(import.meta.url)), "../..");
const HELP = `npm run surfaces                          check this branch against origin/main
npm run surfaces -- list                  every journey and where it belongs
npm run surfaces -- show <journey|file>   one journey, and its files in every application
npm run surfaces -- answer <journey,…> [--not-needed <surface,…> <why>]… [--owed <surface,…> <what>]…

${MAP}README.md explains the rules.`;

const indent = (lines, by) => lines.map((line) => " ".repeat(by) + line).join("\n");
const some = (list, most = 4) =>
  list.length > most ? [...list.slice(0, most), `… and ${list.length - most} more`] : list;

function describeGap(map, { journey, from, missing, files }) {
  const title = (surface) => map.surfaces[surface].title;
  return [
    `${journey.title} (${journey.id}) changed only in the ${from.map(title).join(" and the ")}:`,
    indent(some(files), 4),
    "  It belongs in these as well:",
    ...missing.map((surface) => {
      const place = journey.where[surface];
      const how = place.state === "simpler" ? `, simpler there: ${place.reason}` : "";
      return `    ${surface}: ${some(filesOf(map, journey, surface), 3).join(", ") || "nothing yet"}${how}`;
    }),
  ].join("\n");
}

const HOW = `
For each one, open that page and look at it, then either
  - make the change there, in this pull request;
  - or, if it needs nothing, say what you found:
      npm run surfaces -- answer <journey> --not-needed <surface,…> "why it is right as it is"
  - or, if you cannot do it now, record exactly what is missing:
      npm run surfaces -- answer <journey> --owed <surface,…> "what is still to do there"
If you do not know whether a journey should be somewhere, ask the maintainer you work for.
${MAP}README.md has the rules.
`;

function check(root, args) {
  const at = args.indexOf("--base");
  let base;
  if (at >= 0) base = args[at + 1];
  else if (!args.includes("--no-base"))
    base = git(root, "merge-base", "origin/main", "HEAD").trim();
  if (at >= 0 && !base) throw new Error("--base needs a commit.");
  const { map, errors, gaps, owed } = checkSurfaces({ root, base });
  const lines = owed.map(
    ({ journey, surface, reason, path }) => `  - ${journey}, ${surface}: ${reason} (${path})`,
  );
  if (lines.length > 0) process.stdout.write(`Owed (${lines.length}):\n${lines.join("\n")}\n\n`);
  if (errors.length > 0)
    process.stderr.write(
      `The map of journeys needs work (${errors.length}):\n${errors.map((error) => `  - ${error}\n`).join("")}\n`,
    );
  if (gaps.length > 0)
    process.stderr.write(`${gaps.map((gap) => describeGap(map, gap)).join("\n\n")}\n${HOW}`);
  if (errors.length + gaps.length > 0) return 1;
  process.stdout.write("Every journey this branch changes was changed or answered everywhere.\n");
  return 0;
}

function list(root) {
  const map = readMap(root);
  const shown = Object.keys(map.surfaces).filter((surface) => !map.surfaces[surface].drawing);
  const mark = { yes: "yes", simpler: "simpler", no: "–", ask: "ASK" };
  const names = map.journeys.map(({ id }) => `${"  ".repeat(id.split("/").length - 1)}${id}`);
  const width = Math.max(...names.map((name) => name.length)) + 2;
  process.stdout.write(`${"".padEnd(width)}${shown.map((name) => name.padEnd(15)).join("")}\n`);
  map.journeys.forEach((journey, index) => {
    const cells = shown.map((name) => mark[journey.where[name]?.state].padEnd(15)).join("");
    process.stdout.write(`${names[index].padEnd(width)}${cells}${journey.title}\n`);
  });
  return 0;
}

function show(root, [wanted]) {
  const map = readMap(root);
  let journey = map.journeys.find(({ id }) => id === wanted);
  if (!journey && wanted && existsSync(resolve(wanted))) {
    const path = relative(root, resolve(wanted));
    const all = patterns(map);
    if (all.some(({ pattern }) => matches(pattern, path))) {
      const { place } = placeOf(all, path);
      if (!place.id) {
        process.stdout.write(`${path} belongs to no journey. ${place.plumbing}\n`);
        return 0;
      }
      journey = map.journeys.find(({ id }) => id === place.id);
    }
  }
  if (!journey)
    throw new Error(`No journey or mapped file "${wanted}". Try: npm run surfaces -- list`);
  process.stdout.write(`${journey.id}: ${journey.title}\n`);
  for (const [surface, place] of Object.entries(journey.where)) {
    process.stdout.write(`\n${map.surfaces[surface].title} (${surface}): ${place.value}\n`);
    if (["yes", "simpler"].includes(place.state))
      process.stdout.write(`${indent(filesOf(map, journey, surface), 4)}\n`);
  }
  return 0;
}

/** Answers already on main have done their work, unless something is still owed. */
function prune(root) {
  const base = git(root, "merge-base", "origin/main", "HEAD").trim();
  const merged = new Set(filesAt(root, base, ANSWERS));
  for (const { path, answer: old } of readAnswers(root))
    if (merged.has(path) && !old.owed) rmSync(join(root, path));
}

export function answer(root, [ids, ...args]) {
  const written = { journeys: (ids ?? "").split(",").filter(Boolean) };
  const kinds = { "--not-needed": "notNeeded", "--owed": "owed" };
  for (let at = 0; at < args.length; at += 3) {
    const kind = kinds[args[at]];
    if (!kind || !args[at + 2]) throw new Error(HELP);
    for (const surface of args[at + 1].split(","))
      written[kind] = { ...written[kind], [surface]: args[at + 2] };
  }
  const branch = git(root, "rev-parse", "--abbrev-ref", "HEAD").trim();
  const slug = `${branch}-${written.journeys.join("-")}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 90);
  let path = `${ANSWERS}${slug}.json`;
  for (let more = 2; existsSync(join(root, path)); more++) path = `${ANSWERS}${slug}-${more}.json`;
  const errors = answerErrors(readMap(root), [{ path, answer: written }]);
  if (errors.length > 0) throw new Error(errors.join("\n"));
  prune(root);
  mkdirSync(join(root, ANSWERS), { recursive: true });
  writeFileSync(join(root, path), `${JSON.stringify(written, null, 2)}\n`);
  process.stdout.write(`Wrote ${path}. Commit it with the change.\n`);
  return 0;
}

const commands = { check, list, show, answer };

if (isEntryScript(import.meta.url)) {
  const [first, ...rest] = process.argv.slice(2);
  const named = Object.hasOwn(commands, first ?? "");
  try {
    if (["help", "--help"].includes(first)) process.stdout.write(`${HELP}\n`);
    else if (first && !named && !first.startsWith("--")) throw new Error(HELP);
    else
      process.exitCode = named
        ? commands[first](repository, rest)
        : check(repository, process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
