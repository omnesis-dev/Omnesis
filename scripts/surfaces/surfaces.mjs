// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Which application each journey belongs in, and whether a change reached all of them.
// surfaces/README.md explains the rules.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MAP = "surfaces/";
export const ANSWERS = `${MAP}answers/`;
const JOURNEYS = `${MAP}journeys/`;
const PLUMBING = `${MAP}plumbing.json`;
const MIN_REASON = 20;
const STATES = ["yes", "simpler", "no", "ask"];

const read = (root, path) => JSON.parse(readFileSync(join(root, path), "utf8"));
const jsonIn = (root, folder) =>
  existsSync(join(root, folder))
    ? readdirSync(join(root, folder))
        .filter((name) => name.endsWith(".json"))
        .sort()
    : [];
export const git = (root, ...args) =>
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

export const isTest = (path) =>
  /\.test\.[cm]?[jt]s$|\.test-support\.|\.d\.ts$|\/(?:(?:[\w-]+-)?tests?|testFixtures|testing|androidTest\w*|bin|obj|Generated|vendor)\//i.test(
    path,
  );

/** Reads the map: every journey as a flat list, parents first, with where it belongs worked out. */
export function readMap(root) {
  const { surfaces, groups } = read(root, `${MAP}surfaces.json`);
  const journeys = [];
  const add = (id, node, parent) => {
    const where = { ...parent?.where };
    // The narrower a name, the later it is applied: "all", then a group, then one surface.
    const given = Object.entries(node.where ?? {});
    for (const wide of [true, false]) {
      for (const [name, value] of given.filter(([name]) => (name === "all") === wide)) {
        for (const surface of groups[name] ?? []) where[surface] = parsePlace(value);
      }
    }
    for (const [name, value] of given) if (surfaces[name]) where[name] = parsePlace(value);
    const journey = { id, node, parent, where, title: node.title };
    journeys.push(journey);
    for (const [child, inner] of Object.entries(node.journeys ?? {}))
      add(`${id}/${child}`, inner, journey);
  };
  for (const name of jsonIn(root, JOURNEYS))
    add(name.slice(0, -5), read(root, JOURNEYS + name), undefined);
  return { surfaces, groups, journeys, plumbing: read(root, PLUMBING) };
}

function parsePlace(value) {
  const [, state, reason] = /^(\w+)(?::\s*([^]*))?$/.exec(value) ?? [];
  return { state, reason: reason ?? "", value };
}

const belongs = (journey, surface) => ["yes", "simpler"].includes(journey.where[surface]?.state);
const within = (id, ancestor) => id === ancestor || id.startsWith(`${ancestor}/`);
const related = (one, other) => within(one, other) || within(other, one);

/** Patterns are relative to the surface's folder; one that starts with `/` is relative to the repository. */
const absolute = (surface, pattern) =>
  pattern.startsWith("/") ? pattern.slice(1) : surface.root + pattern;

/** Every file pattern of the map with its place, the most precise first. */
export function patterns(map) {
  const places = [
    ...map.journeys.map(({ id, node }) => ({ id, files: node.files })),
    ...map.plumbing.map(({ reason, files }) => ({ plumbing: reason, files })),
  ];
  return places
    .flatMap((place) =>
      Object.entries(place.files ?? {}).flatMap(([surface, list]) =>
        list.map((given) => {
          const pattern = map.surfaces[surface] && absolute(map.surfaces[surface], given);
          return { ...place, surface, given, pattern };
        }),
      ),
    )
    .filter(({ pattern }) => pattern)
    .sort((a, b) => b.pattern.replaceAll("*", "").length - a.pattern.replaceAll("*", "").length);
}

/** The place of a file: the most precise pattern that names it. */
export function placeOf(list, path) {
  const found = list.filter(({ pattern }) => matches(pattern, path));
  const precise = (entry) => entry.pattern.replaceAll("*", "").length;
  const best = found.filter((entry) => precise(entry) === precise(found[0]));
  return { place: best[0], tied: best.filter(({ id }) => id !== best[0].id) };
}

/** Interface files the map has to place. */
export function interfaceFiles(root, map) {
  const tracked = git(root, "ls-files", "--cached", "--others", "--exclude-standard")
    .split("\n")
    .filter((path) => path && !isTest(path) && existsSync(join(root, path)));
  return Object.values(map.surfaces).flatMap(({ root: folder, within: wider, files }) =>
    tracked.filter(
      (path) =>
        path.startsWith(wider ?? folder) &&
        files.some((name) => matches(name, path.slice(path.lastIndexOf("/") + 1))),
    ),
  );
}

export function mapErrors(root, map) {
  const errors = [];
  const names = [...Object.keys(map.surfaces), ...Object.keys(map.groups)];
  for (const { id, node, parent, where } of map.journeys) {
    if (!node.title) errors.push(`${id}: give it a "title".`);
    for (const name of [...Object.keys(node.where ?? {}), ...Object.keys(node.files ?? {})])
      if (!names.includes(name)) errors.push(`${id}: "${name}" is not a surface.`);
    for (const [surface, { drawing, title }] of Object.entries(map.surfaces)) {
      const place = where[surface];
      if (!place) {
        if (!drawing) errors.push(`${id}: "where" does not say whether the ${title} has it.`);
        continue;
      }
      const inherited = parent?.where[surface] === place;
      if (!STATES.includes(place.state)) {
        errors.push(`${id}: "${place.value}" for ${surface} starts with ${STATES.join(", ")}.`);
      } else if (place.state === "ask") {
        errors.push(
          `${id}: nobody has decided yet whether the ${title} should have this. Ask the maintainer you work for, then write the answer. ${place.reason}`,
        );
      } else if (!inherited && place.state !== "yes" && place.reason.length < MIN_REASON) {
        errors.push(`${id}: "${place.value}" for ${surface} needs a reason: "${place.state}: …".`);
      }
      if (place.state === "no" && node.files?.[surface])
        errors.push(`${id}: the ${title} does not have this, and yet it has files for it.`);
      if (belongs({ where }, surface) && !node.aloneOnly && !hasFiles(map, id, surface))
        errors.push(
          `${id}: it belongs in the ${title}, and no file there does it. Build it, or record that it is owed (npm run surfaces -- answer).`,
        );
    }
  }
  const list = patterns(map);
  const used = new Set();
  const everything = git(root, "ls-files", "--cached", "--others", "--exclude-standard")
    .split("\n")
    .filter((path) => path && existsSync(join(root, path)));
  for (const entry of list)
    if (everything.some((path) => matches(entry.pattern, path))) used.add(entry);
  for (const entry of list.filter((one) => !used.has(one)))
    errors.push(`${entry.id ?? PLUMBING}: "${entry.given}" for ${entry.surface} names no file.`);
  for (const path of interfaceFiles(root, map)) {
    const { place, tied } = list.some(({ pattern }) => matches(pattern, path))
      ? placeOf(list, path)
      : {};
    if (!place) {
      errors.push(
        `${path} has no place in the map. If it is part of an existing journey, add it there. If it is a new journey, decide where it belongs (${MAP}README.md, "A new journey") and ask if in doubt.`,
      );
    } else if (tied.length > 0) {
      errors.push(
        `${path} is in ${[place, ...tied].map(({ id }) => id ?? "plumbing").join(" and ")}.`,
      );
    }
  }
  return errors;
}

/** A journey's files on one surface can also stand in the journey around it, or in one inside it. */
function hasFiles(map, id, surface) {
  return (
    map.journeys.some((one) => related(one.id, id) && one.node.files?.[surface]) ||
    (map.owed ?? []).some((debt) => debt.surface === surface && related(debt.journey, id))
  );
}

export function readAnswers(root) {
  return jsonIn(root, ANSWERS).map((name) => ({
    path: ANSWERS + name,
    answer: read(root, ANSWERS + name),
  }));
}

const expand = (map, names) =>
  Object.keys(names ?? {}).flatMap((name) => map.groups[name] ?? [name]);

export function answerErrors(map, answers) {
  return answers.flatMap(({ path, answer }) => {
    const ids = answer.journeys ?? [];
    const given = [...Object.entries(answer.notNeeded ?? {}), ...Object.entries(answer.owed ?? {})];
    return [
      ids.length === 0 && `${path}: "journeys" names the journeys it is about.`,
      ...ids
        .filter((id) => id !== "all" && !map.journeys.some((one) => one.id === id))
        .map((id) => `${path}: there is no journey "${id}".`),
      given.length === 0 && `${path}: say what is "notNeeded" or "owed", for each surface.`,
      ...given.flatMap(([name, reason]) => [
        !map.surfaces[name] && !map.groups[name] && `${path}: "${name}" is not a surface.`,
        String(reason).trim().length < MIN_REASON &&
          `${path}: say why for ${name}: what you looked at there, or exactly what is missing.`,
      ]),
      answer.owed && ids.includes("all") && `${path}: name the journeys that are owed.`,
    ].filter(Boolean);
  });
}

/** What is still owed, one line for each journey and surface. */
export function debts(map, answers) {
  return answers.flatMap(({ path, answer }) =>
    Object.entries(answer.owed ?? {}).flatMap(([name, reason]) =>
      (map.groups[name] ?? [name]).flatMap((surface) =>
        (answer.journeys ?? []).map((journey) => ({ path, journey, surface, reason })),
      ),
    ),
  );
}

/**
 * Journeys that changed on one surface and not on another where they belong.
 * `written` are the answers this change adds or edits; `paid` the debts it removes from the map.
 */
export function unanswered(map, changed, { written = [], paid = [] } = {}) {
  const list = patterns(map);
  const touched = new Map();
  const surfacesTouched = new Map();
  for (const path of changed) {
    if (isTest(path) || !list.some(({ pattern }) => matches(pattern, path))) continue;
    const { id, surface } = placeOf(list, path).place;
    if (!id) continue;
    if (!touched.has(id)) touched.set(id, new Map());
    const files = touched.get(id);
    files.set(surface, [...(files.get(surface) ?? []), path]);
    surfacesTouched.set(surface, new Set([...(surfacesTouched.get(surface) ?? []), id]));
  }
  const alone = (id, surface) => [...surfacesTouched.get(surface)].every((one) => one === id);
  const reached = (journey, surface) =>
    journey.node.aloneOnly
      ? surfacesTouched.has(surface)
      : [...touched].some(([id, files]) => files.has(surface) && related(id, journey.id));
  const answered = (id, surface) =>
    written.some(
      ({ answer }) =>
        (answer.journeys ?? []).some((one) => one === "all" || within(id, one)) &&
        [...expand(map, answer.notNeeded), ...expand(map, answer.owed)].includes(surface),
    );
  // Work that pays a debt answers for the surfaces it was owed after: they had the change first.
  const paying = (id, files) =>
    [...files.keys()].every((surface) =>
      paid.some((debt) => debt.surface === surface && related(debt.journey, id)),
    );
  return [...touched].flatMap(([id, files]) => {
    const journey = map.journeys.find((one) => one.id === id);
    const from = [...files.keys()].filter(
      (surface) => !journey.node.aloneOnly || alone(id, surface),
    );
    if (from.length === 0 || paying(id, files)) return [];
    const missing = Object.keys(map.surfaces).filter(
      (surface) =>
        belongs(journey, surface) && !reached(journey, surface) && !answered(id, surface),
    );
    return missing.length === 0
      ? []
      : [{ journey, from, missing, files: from.flatMap((surface) => files.get(surface)) }];
  });
}

/** Files with a change to something other than comments and blank lines, committed or not. */
export function changedFiles(root, base) {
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

export const filesAt = (root, ref, folder) =>
  git(root, "ls-tree", "-r", "--name-only", ref, folder).split("\n").filter(Boolean);

/** Debts recorded at `base` that this change removed. */
function paidDebts(root, map, base, current) {
  const before = filesAt(root, base, ANSWERS)
    .filter((path) => path.endsWith(".json"))
    .map((path) => ({ path, answer: JSON.parse(git(root, "show", `${base}:${path}`)) }));
  const key = ({ journey, surface }) => `${journey} ${surface}`;
  const left = new Set(debts(map, current).map(key));
  return debts(map, before).filter((debt) => !left.has(key(debt)));
}

/** Everything wrong with the map, and with what a change since `base` reached. */
export function checkSurfaces({ root, base }) {
  const map = readMap(root);
  const answers = readAnswers(root);
  map.owed = debts(map, answers);
  const errors = [...mapErrors(root, map), ...answerErrors(map, answers)];
  // A branch that starts before the map existed has nothing to compare with.
  if (!base || filesAt(root, base, `${MAP}surfaces.json`).length === 0)
    return { map, errors, gaps: [], owed: map.owed };
  const changed = changedFiles(root, base);
  const gaps = unanswered(map, changed, {
    written: answers.filter(({ path }) => changed.includes(path)),
    paid: paidDebts(root, map, base, answers),
  });
  return { map, errors, gaps, owed: map.owed };
}

/** The files of a journey on one surface, or of the journey around it. */
export function filesOf(map, journey, surface) {
  for (let one = journey; one; one = one.parent) {
    const found = one.node.files?.[surface];
    if (found) return found.map((pattern) => absolute(map.surfaces[surface], pattern));
  }
  return map.journeys
    .filter(({ id }) => within(id, journey.id))
    .flatMap(({ node }) => node.files?.[surface] ?? [])
    .map((pattern) => absolute(map.surfaces[surface], pattern));
}
