// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which full-validation lanes a CI run executes.
 *
 * A push to `main` executes every Linux lane. Twice-daily scheduled runs and
 * full manual runs execute every lane. A pull request runs the
 * lanes its change affects: the Node lanes follow the same Nx affected plan as
 * `npm run checks:plan` (projects through the dependency graph, E2E files through
 * the declared behavioral bundles), the Android lane runs when the plan selects
 * an Android bundle, and the native, install, Docker, harness and security
 * lanes follow path rules for what each one covers. Anything the plan
 * cannot decide narrowly — a global toolchain input, an unsupported path, a
 * change to `packages/core`, or a planner failure — runs every Linux lane. The
 * macOS lanes (`MACOS_LANES`) run on a pull request only for the paths they
 * cover: GitHub lends the repository a few macOS runners at a time, and `main`
 * runs them twice daily, leaving capacity for relevant pull requests. The one exception is iOS, which also runs when the plan
 * selects an iOS bundle: a gateway wire change must run the Swift decoders and
 * the live-gateway E2E before it merges. The x64 macOS desktop job runs only in
 * the full sweeps (`desktop_x64`), never on a pull request.
 *
 * `node scripts/nx/ci-scope.mjs` writes the decision to `$GITHUB_OUTPUT`;
 * `node scripts/nx/ci-scope.mjs static` runs the pull-request floor of format
 * and lint over the changed files named in `$CHANGED_FILES`.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, lstatSync } from "node:fs";
import { isDesktopNativeContract, isGatewayHttpContract } from "./desktop-native-inputs.mjs";

export const E2E_SHARDS = 8;
/**
 * The lanes that each take one of GitHub's few macOS runners: the macOS Node
 * lane, the Swift linters, the iOS app, the Android screenshot goldens and the
 * Mac installer scenarios. A pull request runs them by path rule only, except
 * `apple`, which also follows the plan's iOS bundles (`iosSelected`).
 */
export const MACOS_LANES = [
  "node_macos",
  "desktop",
  "apple",
  "swift_lint",
  "android_render",
  "installer_coverage",
];
/**
 * Whether the desktop lane adds its x64 macOS job, which only the twice-daily
 * sweeps and full manual runs do. That runner often loses its connection to
 * GitHub hours into the job, so no pull request waits on it; an x64-only break
 * shows at the next sweep instead.
 * Not a lane switch: the desktop lane's own result covers the job.
 */
export const DESKTOP_X64 = "desktop_x64";
/** Keep a scoped shard no longer than a full-suite shard (~160 files / 8). */
const FILES_PER_SHARD = 20;
export const EMBEDDER_E2E = [
  "packages/collector/src/e2e/search-quality.e2e.test.ts",
  "packages/collector/src/e2e/embedder-swap.e2e.test.ts",
];

/** Every boolean lane switch full-validation.yml reads from the scope job. */
export const LANES = [
  "unit",
  "portal",
  "embedder",
  "node_macos",
  "desktop",
  "linux_desktop",
  "windows_desktop",
  "knip",
  "apple",
  "swift_lint",
  "android",
  "android_render",
  "docker_image",
  "docker_smoke",
  "install_smoke",
  "installer_coverage",
  "installer_release_skew",
  "topology",
  "docker_security",
  "harness",
  "security_static",
];

const fullE2EMatrix = Array.from({ length: E2E_SHARDS }, (_, index) => ({
  shard: index + 1,
  total: E2E_SHARDS,
  files: "",
}));

export function fullScope(reason) {
  return {
    scope: "full",
    reason,
    projects: "",
    changed_files: "[]",
    e2e_matrix: JSON.stringify(fullE2EMatrix),
    ...Object.fromEntries(LANES.map((lane) => [lane, "true"])),
    [DESKTOP_X64]: "true",
  };
}

/**
 * Every Linux lane of a pull request the plan cannot narrow, with the macOS
 * lanes by the path rules of `files`. Without a file list (the planner and
 * `git diff` both failed) the macOS lanes run: nothing says they are unneeded.
 * `bundles` are the plan's own selection, when it made one.
 */
export function pullRequestFullScope(reason, files, bundles = []) {
  const scope = { ...fullScope(reason), [DESKTOP_X64]: "false" };
  if (files === null) return scope;
  const paths = pathLanes(files);
  for (const lane of MACOS_LANES) scope[lane] = String(paths[lane]);
  if (iosSelected(bundles)) scope.apple = "true";
  return scope;
}

/**
 * Whether the plan selected an iOS bundle — an `ios/` change or a gateway wire
 * path the app decodes — so the iOS lane runs despite its macOS runner. A plan
 * that fell back still selects native bundles by changed path.
 */
function iosSelected(bundles) {
  return bundles.some((name) => name.startsWith("ios-"));
}

// Inputs every lane depends on, or that decide the selection itself: the
// dependency manifests and lockfile, the root toolchain configs, the workflows,
// the core package everything imports, and the check runners and planner.
const sharedInputs =
  /^(?:package-lock\.json$|(?:.+\/)?package\.json$|nx\.json$|tsconfig[^/]*\.json$|vitest\.config\.ts$|eslint\.config\.js$|\.github\/workflows\/|packages\/(?:core|platform)\/|scripts\/nx\/|scripts\/lib\/check-|scripts\/run-(?:check|e2e)\.mjs$|scripts\/test-env\.sh$)/;

const any = (files, pattern) => files.some((file) => pattern.test(file));

// The packaging and install surface every deployment lane exercises: the image
// build, the installer, updater and uninstaller, release staging and dependency
// patches.
const deployment =
  /^(?:Dockerfile$|\.dockerignore$|patches\/|scripts\/release\/|scripts\/install\.sh$|website\/install\.sh$|scripts\/hardened-gateway[^/]*\.sh$|packages\/cli\/src\/(?:service|update|uninstall)\/|packages\/cli\/src\/commands\/uninstall\.ts$)/;
const appleOnly =
  /^(?:ios\/|\.swiftlint|\.swiftformat|scripts\/run-ios-e2e\.sh$|scripts\/ios-|scripts\/synth-gateway\.sh$|evals\/universes\/e2e-minimal\/)/;
// The macOS Node lane also covers the E2E reaper's process-group handling,
// whose kernel answers differ between Linux and macOS.
const nodeMacOS =
  /^(?:scripts\/install\.sh$|website\/install\.sh$|packages\/cli\/src\/(?:service|update|uninstall)\/|packages\/cli\/src\/commands\/uninstall\.ts$|packages\/providers\/apple-[^/]+\/|packages\/collector\/src\/e2e\/(?:subprocess-reaper|process-group-members)\.)/;
// What goes into the Debian package of the desktop application: the application,
// its bundled runtime's desktop code, and the scripts that assemble both.
const linuxDesktop =
  /^(?:desktop\/(?!src\/Omnesis\.Desktop\.MacOS\/|parity\/)|patches\/|packages\/(?:cli\/src\/desktop|desktop-ui)\/|scripts\/(?:desktop\/(?:linux\/|[^/]+$)|runtime\/|tailnet-helper\/)|\.github\/workflows\/linux-desktop\.yml$)/;
// The same for its Windows installer, and what gives the bundled runtime its own native parts.
const windowsDesktop =
  /^(?:desktop\/(?!src\/Omnesis\.Desktop\.MacOS\/|parity\/|packaging\/linux\/|src\/Omnesis\.Desktop\.Gtk\/)|patches\/|packages\/(?:cli\/src\/desktop|desktop-ui|platform\/src)\/|scripts\/(?:desktop\/(?:windows\/|[^/]+$)|runtime\/|tailnet-helper\/|ci\/(?:npm-ci|build-windows-|windows-native-build)[^/]*\.mjs$)|\.github\/workflows\/windows-desktop\.yml$)/;
const securitySensitive =
  /^packages\/(?:cli|gateway|collector)\/src\/.*(?:keyring|secret|encrypt|backup|restore|recovery|passphrase)/i;
const harnessPaths =
  /^(?:integrations\/|plugins\/|packages\/cli\/src\/harness-|packages\/cli\/src\/uninstall\/harness-|packages\/collector\/src\/e2e\/harness-plugin-conformance)/;
// The CLI's command definitions: what a released CLI accepts, which the
// installer's calls are held to, and what the next release will accept.
const cliCommands =
  /^packages\/cli\/src\/(?:commands\/|subcommands\.ts$|unknown-flags\.ts$|index\.ts$)/;
// The release-skew lane's own scripts and the fixture it builds on.
const releaseSkewLane =
  /^scripts\/install-e2e\/(?:release-skew\.|cli-trace\.cjs$|fixture\.mjs$|args\.mjs$|lib\.sh$|redact\.mjs$|probe\.mjs$)/;
const sourceCode = /\.(?:[cm]?[jt]sx?)$/;

/** The lanes that follow path rules alone, from a pull request's changed files. */
export function pathLanes(files) {
  const deploys = any(files, deployment);
  return {
    node_macos: any(files, nodeMacOS),
    desktop:
      files.some(isDesktopNativeContract) ||
      any(
        files,
        /^(?:desktop\/src\/Omnesis\.Desktop\.MacOS\/|ios\/Package\.swift$|ios\/Sources\/Omnesis\/|packages\/cli\/src\/desktop\/|packages\/cli\/src\/commands\/desktop\.ts$|packages\/core\/src\/(?:secret-store|secret-file|models\/)|packages\/desktop-ui\/journeys\/elsewhere\.ts$|scripts\/(?:desktop\/|macos-|tailnet-helper\/)|\.github\/workflows\/macos-desktop\.yml$)/,
      ),
    linux_desktop: any(files, linuxDesktop),
    windows_desktop: any(files, windowsDesktop),
    apple: any(files, appleOnly) || files.some(isGatewayHttpContract),
    swift_lint: any(files, appleOnly),
    android_render: any(files, /^android\//),
    docker_image: deploys || any(files, /^(?:scripts\/docker\/|compose(?:\.[^/]+)?\.yaml$)/),
    docker_smoke:
      deploys ||
      any(files, /^(?:scripts\/docker\/|compose(?:\.[^/]+)?\.yaml$)/) ||
      any(
        files,
        /^scripts\/(?:docker-(?:install-smoke\.sh|runtime-smoke\.mjs)|lib\/patched-files\.mjs)$/,
      ),
    install_smoke: deploys,
    installer_coverage:
      deploys ||
      // Every install-e2e script but the release-skew lane's own, which
      // runs on Linux and reserves no Mac.
      any(files, /^scripts\/install-e2e\/(?!release-skew\.|cli-trace\.cjs$)/) ||
      any(files, /^packages\/cli\/src\/commands\/(?:update|service)\./),
    installer_release_skew: deploys || any(files, cliCommands) || any(files, releaseSkewLane),
    topology: deploys || any(files, /^scripts\/docker-topology\//),
    docker_security:
      deploys || any(files, /^scripts\/docker-e2e\//) || any(files, securitySensitive),
  };
}

/** Split the selected E2E files round-robin across as few shards as keep each short. */
export function e2eMatrix(files) {
  if (files.length === 0) return [];
  const total = Math.min(E2E_SHARDS, Math.ceil(files.length / FILES_PER_SHARD));
  const groups = Array.from({ length: total }, () => []);
  [...files].sort().forEach((file, index) => groups[index % total].push(file));
  return groups.map((group, index) => ({ shard: index + 1, total, files: group.join(" ") }));
}

/**
 * The lanes a pull request runs, from its changed files, its Nx plan, the E2E
 * files of the plan's bundles (`bundleFiles(name)`) and the workspace's Nx
 * project count. When the change reaches half the projects or more, `projects`
 * is `all`: one pooled whole-repository unit run and typecheck cost less than
 * dozens of per-project ones, while the E2E selection stays narrow.
 */
export function pullRequestScope(files, plan, bundleFiles, projectCount) {
  if (plan.fallback)
    return pullRequestFullScope(
      `${plan.fallback.reason}: ${plan.fallback.paths.slice(0, 5).join(", ")}`,
      files,
      plan.bundles,
    );
  const shared = files.filter((file) => sharedInputs.test(file));
  if (shared.length)
    return pullRequestFullScope(
      `shared input changed: ${shared.slice(0, 5).join(", ")}`,
      files,
      plan.bundles,
    );

  const projects = plan.affectedProjects;
  const e2eFiles = [
    ...new Set(
      plan.bundles.filter((name) => !isNativeBundle(name)).flatMap((name) => bundleFiles(name)),
    ),
  ];
  const sharded = e2eFiles.filter((file) => !EMBEDDER_E2E.includes(file));
  const paths = pathLanes(files);
  const lanes = {
    ...paths,
    apple: paths.apple || iosSelected(plan.bundles),
    unit: projects.length > 0,
    portal:
      projects.includes("@omnesis/gateway") ||
      any(files, /^(?:packages\/gateway\/|e2e\/|playwright\.config\.ts$)/),
    embedder: e2eFiles.some((file) => EMBEDDER_E2E.includes(file)),
    knip: any(files, sourceCode) || files.includes("knip.json"),
    android: any(files, /^android\//) || plan.bundles.some((name) => name.startsWith("android-")),
    harness: projects.includes("@omnesis/agent-integration") || any(files, harnessPaths),
    security_static: any(files, sourceCode) || any(files, /^scripts\/security\//),
  };
  return {
    scope: "affected",
    reason: `${files.length} changed file(s); projects: ${projects.join(", ") || "none"}; bundles: ${plan.bundles.join(", ") || "none"}`,
    projects: projects.length * 2 >= projectCount ? "all" : projects.join(","),
    changed_files: JSON.stringify(files),
    e2e_matrix: JSON.stringify(e2eMatrix(sharded)),
    ...Object.fromEntries(LANES.map((lane) => [lane, String(lanes[lane])])),
    [DESKTOP_X64]: "false",
  };
}

function isNativeBundle(name) {
  return /^(?:ios|macos|android)-/.test(name);
}

/** The pull-request scope of the checked-out merge commit against its first parent. */
export async function planScope(event = process.env.EVENT, lanes = process.env.LANES || "all") {
  if (event !== "pull_request") {
    const scope = fullScope(`${event || "unknown"} event runs every lane`);
    if (event === "push" || (event === "workflow_dispatch" && lanes === "linux")) {
      scope.reason = `${event} event runs every Linux lane; macOS runs twice daily or on full dispatch`;
      for (const lane of MACOS_LANES) scope[lane] = "false";
      scope[DESKTOP_X64] = "false";
    }
    return scope;
  }
  try {
    const { buildPlan, releasePlanning, workspaceProjects } = await import("./checks.mjs");
    const { bundleTestArgs } = await import("./bundles.mjs");
    let plan;
    try {
      plan = await buildPlan({ base: "HEAD^1" });
    } finally {
      releasePlanning();
    }
    if (plan.files.length === 0) return fullScope("no changed files were found against the base");
    return pullRequestScope(
      plan.files,
      plan,
      (name) => bundleTestArgs(name),
      workspaceProjects().length,
    );
  } catch (error) {
    return pullRequestFullScope(
      `the affected plan could not be computed: ${error.message.split("\n")[0]}`,
      changedFiles(),
    );
  }
}

/** The merge commit's changed files against its first parent, or null when git cannot say. */
function changedFiles() {
  const diff = spawnSync("git", ["diff", "--name-only", "HEAD^1", "HEAD"], { encoding: "utf8" });
  if (diff.status !== 0) return null;
  return diff.stdout.split("\n").filter(Boolean);
}

/**
 * Files the pull-request floor formats and lints: changed, still present and regular. Prettier
 * rejects a symbolic link named on its command line, and a link's target is checked in its own
 * right when it changes.
 */
export function staticTargets(files) {
  const present = files.filter((file) => lstatSync(file, { throwIfNoEntry: false })?.isFile());
  return { format: present, lint: present.filter((file) => sourceCode.test(file)) };
}

function run(command, args, env = process.env) {
  process.stdout.write(`$ ${command} ${args.join(" ")}\n`);
  return spawnSync(command, args, { stdio: "inherit", env }).status ?? 1;
}

function runStatic() {
  const { format, lint } = staticTargets(JSON.parse(process.env.CHANGED_FILES || "[]"));
  const bin = (name) => `node_modules/.bin/${name}`;
  let code = format.length
    ? run(bin("prettier"), ["--check", "--ignore-unknown", "--", ...format])
    : 0;
  if (lint.length) {
    // Type-aware lint resolves the agent-integration build output, as `npm run lint` does.
    code ||= run(bin("tsc"), ["--build", "packages/agent-integration"]);
    code ||= run(bin("eslint"), ["--no-warn-ignored", "--", ...lint], {
      ...process.env,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=6144`.trim(),
    });
  }
  return code;
}

export function summary(scope) {
  const shards = JSON.parse(scope.e2e_matrix);
  return [
    "## Validation scope",
    "",
    `**${scope.scope}** — ${scope.reason}`,
    "",
    "| Lane | Runs |",
    "| --- | --- |",
    ...LANES.map((lane) => `| ${lane} | ${scope[lane]} |`),
    `| ${DESKTOP_X64} | ${scope[DESKTOP_X64]} |`,
    `| e2e shards | ${shards.length} |`,
    "",
  ].join("\n");
}

async function main(mode = process.argv[2]) {
  if (mode === "static") return runStatic();
  const scope = await planScope();
  const lines = Object.entries(scope).map(([key, value]) => `${key}=${value}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(scope));
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

if (import.meta.main) {
  main().then(
    (code) => (process.exitCode = code),
    (error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    },
  );
}
