// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files a project's unit target reaches outside the project's own root.
 *
 * A project whose `nx-unit` command names its own Vitest config with
 * `--config` may list test files and coverage files that live in other
 * projects: `packages/cloud-relay/vitest.config.ts` runs gateway, portal, CLI
 * and core suites and holds their sources to its per-file coverage gate. Nx
 * attributes those files to the projects that own them, and the dependency
 * graph points the other way, so on its own Nx would neither mark the project
 * affected by a change to one of them nor rehash its unit target.
 *
 * Static fixture reads supplement the Vitest config. The workspace plugin turns each
 * project's reach into its `unitReach` named input, which the `nx-unit` target
 * hashes, and the affected planner selects the project when a change touches
 * a reached file. Run directly, this module prints every reaching project's
 * globs as JSON for the planner.
 */
import { readFileSync, existsSync, globSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import picomatch from "picomatch";

const projectRoots = [
  "extension",
  "packages/*",
  "packages/providers/*",
  "packages/providers-synth/*",
];

/** The npm workspace manifests the workspace plugin builds projects from. */
export const PROJECT_MANIFESTS = `{${projectRoots.join(",")}}/package.json`;

/** The Vitest config a manifest's own `nx-unit` command names, or null when it names none. */
export function unitConfigPath(manifest) {
  const command = manifest?.nx?.targets?.["nx-unit"]?.command;
  if (typeof command !== "string") return null;
  return command.match(/--config(?:=|\s+)(\S+)/)?.[1] ?? null;
}

function patterns(value, where) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
    throw new Error(`${where} must be an array of glob strings`);
  return value;
}

/**
 * The repository-relative globs outside `projectRoot` that a resolved Vitest
 * config tests (`test.include`) or measures (`test.coverage.include`), with
 * `!` exclusions kept in place. `workspaceRoot` is where the unit command runs,
 * which is what Vitest resolves the globs against unless the config sets a root.
 */
export function reachOf(config, projectRoot, workspaceRoot = process.cwd()) {
  const base = relative(
    workspaceRoot,
    resolve(workspaceRoot, config.test?.root ?? config.root ?? "."),
  ).replaceAll("\\", "/");
  const anchor = (glob) => {
    const negated = glob.startsWith("!");
    const body = negated ? glob.slice(1) : glob;
    if (isAbsolute(body)) throw new Error(`Unsupported absolute Vitest glob: ${glob}`);
    return `${negated ? "!" : ""}${posix.normalize(posix.join(base, body))}`;
  };
  const globs = [
    ...patterns(config.test?.include, "test.include"),
    ...patterns(config.test?.coverage?.include, "test.coverage.include"),
  ].map(anchor);
  // A glob under the project's own root adds nothing Nx does not already know.
  const outside = globs.filter((glob) => !glob.replace(/^!/, "").startsWith(`${projectRoot}/`));
  return outside.some((glob) => !glob.startsWith("!")) ? [...new Set(outside)] : [];
}

/** Load a Vitest config the way Vitest does: TypeScript, with `.js` specifiers naming `.ts` files. */
async function loadConfig(path) {
  const { tsImport } = await import("tsx/esm/api");
  const module = await tsImport(pathToFileURL(resolve(path)).href, import.meta.url);
  const config = await (typeof module.default === "function" ? module.default({}) : module.default);
  if (!config || typeof config !== "object") throw new Error(`${path} exports no Vitest config`);
  return config;
}

// These suites read JSON with fs, outside their Vitest include patterns.
// A changed copy must both select its consumer and invalidate the cached result.
const fixtureReads = {
  "packages/core/package.json": [
    "wire-fixtures/*.json",
    "ios/Tests/OmnesisTests/wire-fixtures/*.json",
    "android/core-transport/src/test/resources/wire-fixtures/*.json",
  ],
  "packages/gateway/package.json": [
    "wire-fixtures/*.json",
    "ios/Tests/OmnesisTests/wire-fixtures/privacy-policy-sections.json",
    "android/core-transport/src/test/resources/wire-fixtures/privacy-policy-sections.json",
  ],
  "packages/desktop-ui/package.json": ["wire-fixtures/*.json"],
};

/** The reach of the project whose manifest is at `manifestPath`, or [] when it reaches nothing. */
export async function manifestReach(manifestPath, workspaceRoot = process.cwd()) {
  const manifest = JSON.parse(readFileSync(join(workspaceRoot, manifestPath), "utf8"));
  const configPath = unitConfigPath(manifest);
  const fixtures = fixtureReads[manifestPath] ?? [];
  if (!configPath) return fixtures;
  const absolute = resolve(workspaceRoot, configPath);
  if (!existsSync(absolute))
    throw new Error(`${manifestPath} runs nx-unit with a missing config: ${configPath}`);
  return [
    ...fixtures,
    ...reachOf(await loadConfig(absolute), dirname(manifestPath), workspaceRoot),
  ];
}

/** Every workspace project that reaches outside its root, by Nx project name. */
async function workspaceReach(workspaceRoot = process.cwd()) {
  const reach = {};
  const manifests = projectRoots
    .flatMap((root) => globSync(`${root}/package.json`, { cwd: workspaceRoot }))
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => !path.includes("node_modules/"))
    .sort();
  for (const path of manifests) {
    const globs = await manifestReach(path, workspaceRoot);
    if (globs.length === 0) continue;
    const name = JSON.parse(readFileSync(join(workspaceRoot, path), "utf8")).name;
    reach[name ?? dirname(path)] = globs;
  }
  return reach;
}

/** The files among `files` each project's reach names, for the projects it names any of. */
export function reachedFiles(reach, files) {
  const reached = {};
  for (const [name, globs] of Object.entries(reach)) {
    const include = globs.filter((glob) => !glob.startsWith("!"));
    const exclude = globs.filter((glob) => glob.startsWith("!")).map((glob) => glob.slice(1));
    const isIncluded = picomatch(include, { dot: true });
    const isExcluded = exclude.length ? picomatch(exclude, { dot: true }) : () => false;
    const named = files.filter((file) => isIncluded(file) && !isExcluded(file));
    if (named.length) reached[name] = named;
  }
  return reached;
}

if (import.meta.main) {
  process.stdout.write(`${JSON.stringify(await workspaceReach())}\n`);
}
