#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `npm run release -- <subcommand>` — the one entry point for cutting an
 * Omnesis release.
 *
 *   plan                 what a release would do to the repository as it stands
 *   version <x.y.z>      apply the pending changesets and write x.y.z everywhere
 *   pr                   open (or refresh) the release pull request
 *   tag                  preflight, then create the annotated tag — never pushed
 *   status               where the released artifacts currently stand
 *   github-release       create the release page a workflow run could not
 *   sync-main <x.y.z>    commit a patch release's changelog and version onto a
 *                        branch off main — never pushed
 *
 * Every subcommand takes `--dry-run` and every subcommand is re-runnable: each
 * one inspects the tree, does only what is still missing, and says so when
 * there is nothing left to do.
 *
 * The boundary this script holds: it operates on public code and public
 * channels only. Publishing is the tag-triggered workflow's job, not a local
 * command; store submission needs credentials that are deliberately not here,
 * so the script names it as the next step and stops. Nothing outside the
 * repository is read — a wrapper that knows about store builds passes what it
 * knows in through `--store-versions`, and its absence changes nothing.
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readNotes, releaseErrors, removeSettledNotes } from "../desktop/check-parity.mjs";
import { extractChangelogSection, readChangelogSection } from "./changelog.mjs";
import { checkProductVersion } from "./check-product-version.mjs";
import {
  NATIVE_VERSION_FILES,
  assertStrictSemver,
  planNativeVersionWrites,
  writeNativeVersions,
} from "./native-versions.mjs";
import {
  buildReleasePlan,
  decideTag,
  formatPlan,
  formatReleasePrBody,
  formatTagDryRun,
  formatVersionDryRun,
  parseChangeset,
  releasePrRefusal,
  resolveTargetVersion,
} from "./plan.mjs";
import {
  publishBinaryGitHubRelease,
  releaseRunEvidence,
  writeReleaseFiles,
} from "./github-release.mjs";
import {
  DESKTOP_ARCHITECTURES,
  desktopArtifactFolder,
  readDesktopReleasePolicy,
} from "./desktop-artifacts.mjs";
import { isHighestStable } from "./highest-version.mjs";
import { OVERRIDE_FLAG as ALLOW_FAILED_INSTALL_E2E } from "./install-e2e-gate.mjs";
import { ALLOW_SCHEMA_CHANGE_FLAG } from "./patch-schema-check.mjs";
import { foreignLineTags, preflightTag } from "./preflight-tag.mjs";
import { RELEASED_SURFACE_FILE, setWorkspaceVersions, syncMain } from "./sync-main.mjs";
import { syncPluginVersions } from "./sync-plugin-versions.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ── Effects ─────────────────────────────────────────────────────────────

/** Run a command, returning its trimmed stdout; throws on a non-zero exit. */
function capture(command, args, { quiet = false } = {}) {
  return execFileSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", quiet ? "pipe" : "inherit"],
  }).trim();
}

/** Run a command for its effect, streaming its output. */
function run(command, args) {
  execFileSync(command, args, { cwd: repoRoot, stdio: "inherit" });
}

/** Run git for its result, failure included, as the release checks expect. */
function runGit(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Run a command whose failure is information rather than an error. */
function tryCapture(command, args) {
  try {
    return capture(command, args, { quiet: true });
  } catch {
    return null;
  }
}

// ── Repository state ────────────────────────────────────────────────────

function readProductVersion(root) {
  return JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8")).version;
}

/** The package the CLI is published as: the manifest is the one place that names it. */
function cliPackageName(root) {
  return JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8")).name;
}

/**
 * Every pending `.changeset/*.md`. A file whose frontmatter names no
 * recognized bump is an error rather than something to skip: silently dropping
 * it would make the plan report fewer pending changes than `changeset version`
 * is about to apply.
 */
export function readPendingChangesets(root) {
  const dir = join(root, ".changeset");
  if (!existsSync(dir)) return [];
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const workspaceNames = new Set(
    globSync(
      manifest.workspaces.map((pattern) => `${pattern}/package.json`),
      { cwd: root },
    ).map((path) => JSON.parse(readFileSync(join(root, path), "utf8")).name),
  );
  return readdirSync(dir)
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .map((name) => {
      const entry = {
        id: name.replace(/\.md$/u, ""),
        ...parseChangeset(readFileSync(join(dir, name), "utf8")),
      };
      if (entry.bumps.length === 0) {
        throw new Error(`.changeset/${name} declares no patch/minor/major bump`);
      }
      const unknown = entry.packages.filter((name) => !workspaceNames.has(name));
      if (unknown.length > 0) {
        throw new Error(
          `.changeset/${name} names unknown workspace package(s): ${unknown.join(", ")}`,
        );
      }
      return entry;
    });
}

/**
 * Everything the plan reasons over. `probeRemote` is off by default because it
 * is the one network call here: only `plan`, which reports on the tag step,
 * needs to know whether origin already carries the tag.
 */
export function readRepoState(root, requestedVersion, { probeRemote = false, base } = {}) {
  const productVersion = readProductVersion(root);
  const pendingChangesets = readPendingChangesets(root);
  const target = resolveTargetVersion({ productVersion, pendingChangesets, requestedVersion });
  const tag = `v${target}`;
  return {
    productVersion,
    requestedVersion,
    pendingChangesets,
    nativeVersions: planNativeVersionWrites(root, target),
    branch: tryCapture("git", ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "(detached)",
    base,
    treeClean: (tryCapture("git", ["status", "--porcelain"]) ?? "dirty") === "",
    localTagExists: tryCapture("git", ["rev-parse", "--verify", `refs/tags/${tag}`]) !== null,
    remoteTagExists:
      probeRemote &&
      Boolean(tryCapture("git", ["ls-remote", "--tags", "--refs", "origin", `refs/tags/${tag}`])),
    changelogSection: readChangelogSection(root, target),
    foreignLineTags: foreignLineTags(
      root,
      runGit,
      tag,
      (tryCapture("git", ["tag", "--list", "v*"]) ?? "").split(/\r?\n/u).filter(Boolean),
    ),
  };
}

function repoOwner() {
  const url = tryCapture("git", ["remote", "get-url", "origin"]) ?? "";
  const owner = url.match(/[:/]([^/:]+)\/[^/]+?(?:\.git)?$/u)?.[1];
  // Interpolated into a `gh api` path below, so it must be a plain path
  // segment and never a traversal.
  return owner && /^[\w.-]+$/u.test(owner) && owner !== ".." ? owner : null;
}

// ── plan ────────────────────────────────────────────────────────────────

function commandPlan({ requestedVersion, base }) {
  // A report, never a gate: it exits 0 even when it lists blockers, because
  // the blockers are the answer. `version` and `tag` are the commands that
  // refuse.
  const state = readRepoState(repoRoot, requestedVersion, { probeRemote: true, base });
  console.log(formatPlan(buildReleasePlan(state)));
  return 0;
}

// ── version ─────────────────────────────────────────────────────────────

/**
 * Apply the pending changesets and write the target version into every place
 * that carries it, including the iOS and Android project files.
 *
 * The lockfile is refreshed with `--package-lock-only`: the release commit
 * needs the lockfile to agree with the bumped manifests, and rebuilding
 * `node_modules` here would be both slow and destructive in a worktree that
 * shares its dependency tree with another checkout.
 */
function commandVersion({ requestedVersion, dryRun }) {
  if (!requestedVersion) throw new Error("Usage: release version <x.y.z> [--dry-run]");
  assertStrictSemver(requestedVersion);
  const state = readRepoState(repoRoot, requestedVersion);
  // Only the changeset step gates versioning. A dirty tree is expected here —
  // this command is what dirties it — and the tag step's own preconditions are
  // checked when the tag is cut.
  const blocked = buildReleasePlan(state).steps.find(
    (entry) => entry.id === "changeset" && entry.state === "blocked",
  );
  if (blocked) throw new Error(`Cannot version to ${requestedVersion}: ${blocked.detail}`);
  const unfinished = releaseErrors(readNotes());
  if (unfinished.length > 0) {
    throw new Error(
      `Cannot version to ${requestedVersion}: the desktop applications differ.\n${unfinished.join("\n")}`,
    );
  }

  const stale = state.nativeVersions.filter((entry) => entry.changed).map((entry) => entry.path);
  const settled =
    state.pendingChangesets.length === 0 &&
    state.productVersion === requestedVersion &&
    stale.length === 0;

  if (dryRun) {
    console.log(
      formatVersionDryRun({
        productVersion: state.productVersion,
        targetVersion: requestedVersion,
        pendingCount: state.pendingChangesets.length,
        staleNativePaths: stale,
        settled,
      }),
    );
    return 0;
  }

  if (state.pendingChangesets.length > 0) run("npx", ["changeset", "version"]);
  writeVersionFields(requestedVersion, { settled });
  removeSettledNotes();
  if (settled) return 0;
  console.log("Next: commit the release, open the PR with `npm run release -- pr`.");
  return 0;
}

/**
 * Write `version` into everything that carries it once the workspace manifests
 * do: the plugin, extension and contract manifests, the lockfile, the native
 * project files, the recorded CLI surface and migrations, and the lockstep
 * guard. The surface and migrations are this tree's own unless `surface` names
 * another release's, whose migrations its caller has already recorded.
 */
function writeVersionFields(version, { settled = false, surface = null } = {}) {
  // Re-synchronized even when the manifests already carry the target: a plugin
  // manifest or lockfile that drifted is exactly what this command exists to
  // repair, and both steps are idempotent.
  syncPluginVersions(repoRoot);
  if (!settled) run("npm", ["install", "--package-lock-only"]);
  const written = writeNativeVersions(repoRoot, version);
  for (const path of written) console.log(`  wrote ${version} into ${path}`);
  // The installer served from main installs this release once it is tagged,
  // so its CLI surface becomes the one the installer's calls are held to.
  if (surface === null) {
    run(process.execPath, [
      join(repoRoot, "scripts", "release", "cli-surface.mjs"),
      "--write",
      join(repoRoot, RELEASED_SURFACE_FILE),
    ]);
  } else {
    writeFileSync(join(repoRoot, RELEASED_SURFACE_FILE), surface);
  }
  // The migrations this release applies, in its order, so main's convergence
  // test replays the path a database it migrated takes. A patch carried onto
  // main by sync-main brings its own entry instead.
  if (surface === null) {
    run(process.execPath, [
      join(repoRoot, "scripts", "release", "released-migrations.mjs"),
      "record",
      version,
    ]);
    run(process.execPath, [
      join(repoRoot, "scripts", "release", "released-http.mjs"),
      "record",
      version,
    ]);
  }
  checkProductVersion(repoRoot, `v${version}`);
  console.log(`Product version ${version} is consistent across the repository.`);
}

// ── pr ──────────────────────────────────────────────────────────────────

/**
 * `base` is the branch the release commit lands on: `main`, or the release
 * branch a patch release is cut from (`--base release/0.8`).
 */
function commandPr({ dryRun, base = "main" }) {
  // The PR describes the version the branch actually carries; there is no
  // target to resolve, because `version` has already run by this point.
  const version = readProductVersion(repoRoot);
  const branch = tryCapture("git", ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "(detached)";
  const refusal = releasePrRefusal(branch, base);
  if (refusal) throw new Error(refusal);
  const body = formatReleasePrBody(version, readChangelogSection(repoRoot, version), base);
  const title = `Release v${version}`;
  const existing = tryCapture("gh", [
    "pr",
    "view",
    "--json",
    "number,url",
    "--jq",
    '"\\(.number) \\(.url)"',
  ]);
  const [existingNumber, existingUrl] = existing ? existing.split(" ") : [];

  if (dryRun) {
    console.log(
      existing
        ? `Would push ${branch} and refresh ${existingUrl}`
        : `Would push ${branch} and open "${title}" (${branch} → ${base})`,
    );
    console.log("");
    console.log(body);
    console.log("");
    console.log("Dry run — nothing opened.");
    return 0;
  }

  const dir = mkdtempSync(join(tmpdir(), "omnesis-release-"));
  try {
    const bodyFile = join(dir, "pr-body.md");
    writeFileSync(bodyFile, `${body}\n`);
    // `gh pr create` refuses a branch the remote does not have, and a refresh
    // describes the commit the remote branch carries.
    run("git", ["push", "--set-upstream", "origin", branch]);
    if (existing) {
      // The REST endpoint, because `gh pr edit` fails on GitHub's retired
      // Projects (classic) GraphQL field.
      run("gh", [
        "api",
        "--silent",
        "-X",
        "PATCH",
        `repos/{owner}/{repo}/pulls/${existingNumber}`,
        "-f",
        `title=${title}`,
        "-F",
        `body=@${bodyFile}`,
      ]);
      console.log(`Refreshed ${existingUrl}`);
    } else {
      run("gh", ["pr", "create", "--base", base, "--title", title, "--body-file", bodyFile]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return 0;
}

// ── tag ─────────────────────────────────────────────────────────────────

/**
 * Create the annotated release tag on the verified commit. Pushing it is left
 * to the operator: the push is what arms every downstream publication, so it
 * stays one deliberate, separately typed command.
 */
function commandTag({ requestedVersion, dryRun, sign, allowFailedInstallE2e, allowSchemaChange }) {
  const version = requestedVersion ?? readProductVersion(repoRoot);
  assertStrictSemver(version);
  const tag = `v${version}`;

  const decision = decideTag({
    existingSha: tryCapture("git", ["rev-parse", "--verify", `${tag}^{commit}`]),
    headSha: capture("git", ["rev-parse", "HEAD"]),
  });
  if (decision.kind === "mismatch") {
    throw new Error(
      `${tag} already exists and points at ${decision.existingSha}, not HEAD (${decision.headSha}).`,
    );
  }
  if (decision.kind === "exists") {
    console.log(`${tag} already exists at ${decision.sha}.`);
    console.log(`Next: git push origin ${tag}`);
    return 0;
  }

  if (dryRun) {
    console.log(formatTagDryRun({ tag, version, sign, allowFailedInstallE2e, allowSchemaChange }));
    return 0;
  }

  const { sha, notes } = preflightTag(repoRoot, tag, {
    allowFailedInstallE2e,
    allowSchemaChange,
  });
  for (const line of notes) console.log(line);
  run("git", ["tag", sign ? "-s" : "-a", tag, "-m", `Omnesis ${version}`, sha]);
  console.log(`Created ${sign ? "signed " : ""}annotated tag ${tag} at ${sha}.`);
  if (!sign) {
    console.log("Unsigned — pass --sign to sign it with your configured release key.");
  }
  console.log(`Next: git push origin ${tag}`);
  return 0;
}

// ── status ──────────────────────────────────────────────────────────────

function npmDistTags(root, registry) {
  const args = ["view", cliPackageName(root), "dist-tags", "--json"];
  if (registry) args.push("--registry", registry);
  const raw = tryCapture("npm", args);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function imageTags(owner, image) {
  if (!owner) return null;
  const raw = tryCapture("gh", [
    "api",
    `/orgs/${owner}/packages/container/${image}/versions`,
    "--jq",
    '[.[].metadata.container.tags[]] | unique | join(", ")',
  ]);
  return raw || null;
}

function parseStoreVersions(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    throw new Error('--store-versions expects a JSON object, e.g. \'{"ios":"0.4.0"}\'');
  }
}

function commandStatus({ registry, storeVersions }) {
  // The store versions are the one fact this repository cannot know: the
  // builds are submitted with credentials that live outside it. A wrapper that
  // does know passes them in; without one the slot says so rather than
  // guessing. Parsed first so a malformed argument fails before the network
  // probes below spend time on it.
  const stores = parseStoreVersions(storeVersions ?? process.env.OMNESIS_RELEASE_STORE_VERSIONS);
  const owner = repoOwner();
  console.log(`Checked-in product version: ${readProductVersion(repoRoot)}`);

  const newestTag = tryCapture("git", ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*"]);
  const headTag = tryCapture("git", ["describe", "--tags", "--exact-match", "--match", "v[0-9]*"]);
  console.log(
    `Newest tag reachable from HEAD: ${newestTag ?? "(none)"}${headTag ? " (HEAD is this tag)" : ""}`,
  );

  const tags = npmDistTags(repoRoot, registry);
  const registryLabel = registry ?? "the default registry";
  console.log(
    tags
      ? `npm dist-tags on ${registryLabel}: ${Object.entries(tags)
          .map(([t, v]) => `${t}=${v}`)
          .join(", ")}`
      : `npm dist-tags on ${registryLabel}: unavailable (omnesis is not published there, or the registry is unreachable)`,
  );

  for (const image of ["omnesis-gateway", "omnesis-collector"]) {
    const found = imageTags(owner, image);
    console.log(
      `Image tags for ${image}: ${found ?? "unavailable (unpublished, or no package read access)"}`,
    );
  }

  if (stores) {
    for (const [store, storeVersion] of Object.entries(stores)) {
      console.log(`Store version (${store}): ${storeVersion}`);
    }
  } else {
    console.log('Store versions: not supplied (pass --store-versions \'{"ios":"…"}\').');
  }
  return 0;
}

// ── github-release ──────────────────────────────────────────────────────

/**
 * Create the GitHub Release page from a release workflow run whose images and
 * packages finished but whose `github-release` job did not create the page.
 * It uses that run's own artifacts and the same notes code as the workflow,
 * and the operator's `gh` login instead of the run's token.
 */
export function assertDesktopRecoveryRun(run, runId, sha) {
  if (
    run.html_url !== `https://github.com/omnesis-dev/Omnesis/actions/runs/${runId}` ||
    run.path !== ".github/workflows/release.yml" ||
    !["push", "workflow_dispatch"].includes(run.event) ||
    (run.event === "push" ? run.head_sha !== sha : run.head_branch !== "main")
  )
    throw new Error("Desktop recovery requires the canonical stable-tag release workflow run.");
}

/** Refetch enabled recovery evidence from GitHub.com, never from inherited GH_HOST/default-repo metadata. */
export function readDesktopRecoveryRun(
  runId,
  sha,
  read = capture,
  desktopRequired = true,
  linuxRequired = false,
) {
  if (!/^\d+$/u.test(runId) || !/^[a-f0-9]{40}$/u.test(sha))
    throw new Error("Invalid desktop recovery run binding.");
  const run = JSON.parse(
    read(
      "gh",
      [
        "run",
        "view",
        runId,
        "--repo",
        "github.com/omnesis-dev/Omnesis",
        "--json",
        "workflowName,headBranch,event,jobs,url",
      ],
      { quiet: true },
    ),
  );
  if (
    run.url !== `https://github.com/omnesis-dev/Omnesis/actions/runs/${runId}` ||
    run.workflowName !== "release"
  )
    throw new Error("Desktop recovery cannot consume another repository's artifacts.");
  const metadata = JSON.parse(
    read(
      "gh",
      ["api", "--hostname", "github.com", `repos/omnesis-dev/Omnesis/actions/runs/${runId}`],
      { quiet: true },
    ),
  );
  assertDesktopRecoveryRun(metadata, runId, sha);
  const evidence = releaseRunEvidence(run.jobs, desktopRequired, linuxRequired);
  if (evidence.refusal) throw new Error(evidence.refusal);
  return { run, evidence };
}

const desktopReleaseJob = (job) =>
  /^desktop(?:-linux \/ package)? \((?:arm64|x64)\)$/u.test(job.name);

/** The installers this run published, as the release folders and artifact names they have. */
export function desktopRecoveryArtifacts(jobs, policy, { version, sha }) {
  const desktopJobs = jobs.filter(desktopReleaseJob);
  if (desktopJobs.length && !policy)
    throw new Error("This release run is missing its desktop publication policy.");
  if (policy && (policy.version !== version || policy.sha !== sha))
    throw new Error("This run's desktop policy belongs to another release.");
  const selected = { macos: Boolean(policy?.enabled), linux: Boolean(policy?.linux) };
  const evidence = releaseRunEvidence(jobs, selected.macos, selected.linux);
  if ((selected.macos || selected.linux) && evidence.refusal) throw new Error(evidence.refusal);
  const conflicting = desktopJobs.filter(
    (job) =>
      job.conclusion !== "skipped" && !selected[job.name.includes("linux") ? "linux" : "macos"],
  );
  if (conflicting.length)
    throw new Error("Desktop run evidence conflicts with its disabled policy.");
  return ["macos", "linux"]
    .filter((platform) => selected[platform])
    .flatMap((platform) =>
      DESKTOP_ARCHITECTURES.map((architecture) => {
        const folder = desktopArtifactFolder(architecture, platform);
        return { artifact: folder.replace("desktop/", "desktop-release-"), folder };
      }),
    );
}

function commandGithubRelease({ requestedVersion, runId, dryRun }) {
  const version = requestedVersion ?? readProductVersion(repoRoot);
  assertStrictSemver(version);
  const tag = `v${version}`;
  if (!runId || !/^\d+$/u.test(runId)) {
    throw new Error("Usage: release github-release [x.y.z] --run <release workflow run id>");
  }

  const remote = (ref) =>
    tryCapture("git", ["ls-remote", "--tags", "origin", ref])?.split(/\s+/u)[0] || null;
  const sha = remote(`refs/tags/${tag}^{}`) ?? remote(`refs/tags/${tag}`);
  if (!sha) throw new Error(`${tag} does not exist on origin.`);
  // GitHub marks a new release Latest unless told otherwise; only the highest
  // stable version takes it.
  const latest = isHighestStable(
    version,
    capture("git", ["ls-remote", "--tags", "--refs", "origin", "refs/tags/v*"], { quiet: true })
      .split("\n")
      .map((line) => line.match(/\trefs\/tags\/(\S+)$/u)?.[1])
      .filter(Boolean),
  );

  let workflowRun = JSON.parse(
    capture("gh", ["run", "view", runId, "--json", "workflowName,headBranch,event,jobs,url"]),
  );
  if (workflowRun.workflowName !== "release") {
    throw new Error(`Run ${runId} is a ${workflowRun.workflowName} run, not a release run.`);
  }
  // A dispatch runs on a branch and names its tag only as an input, so the
  // artifact's tarball names are what bind it to this version.
  if (workflowRun.event === "push" && workflowRun.headBranch !== tag) {
    throw new Error(`Run ${runId} was started by ${workflowRun.headBranch}, not ${tag}.`);
  }
  let evidence = releaseRunEvidence(workflowRun.jobs);
  if (evidence.refusal) throw new Error(`Run ${runId} cannot be finished: ${evidence.refusal}.`);
  const desktopJobs = workflowRun.jobs.filter(desktopReleaseJob);
  // Legacy/headless completion preserves its existing non-mutating already-published shortcut.
  if (desktopJobs.length === 0) {
    const existing = tryCapture("gh", ["release", "view", tag, "--json", "url", "--jq", ".url"]);
    if (existing) {
      console.log(`${tag} already has its release page: ${existing}`);
      return 0;
    }
  }

  const dir = mkdtempSync(join(tmpdir(), "omnesis-github-release-"));
  try {
    const repositoryFlags =
      workflowRun.url === `https://github.com/omnesis-dev/Omnesis/actions/runs/${runId}`
        ? ["--repo", "github.com/omnesis-dev/Omnesis"]
        : [];
    capture(
      "gh",
      ["run", "download", runId, ...repositoryFlags, "--name", "release-artifacts", "--dir", dir],
      {
        quiet: true,
      },
    );
    const policy = readDesktopReleasePolicy(dir);
    const distribution = existsSync(join(dir, "distribution.json"));
    const staged = (jobs) =>
      jobs.some(
        (job) =>
          job.name === "packages" &&
          job.steps?.some(
            (step) => step.name === "Stage distribution assets" && step.conclusion === "success",
          ),
      );
    if (staged(workflowRun.jobs) !== distribution)
      throw new Error("Distribution evidence does not match this run.");
    const binary = Boolean(policy?.enabled || policy?.linux || distribution);
    if (binary) {
      // Initial artifacts already use the canonical repo when their claimed URL is canonical;
      // reject a different context and replace every job/arming fact with canonical evidence.
      if (workflowRun.url !== `https://github.com/omnesis-dev/Omnesis/actions/runs/${runId}`)
        throw new Error("Desktop recovery cannot consume another repository's artifacts.");
      const canonical = readDesktopRecoveryRun(
        runId,
        sha,
        capture,
        Boolean(policy?.enabled),
        Boolean(policy?.linux),
      );
      if (staged(canonical.run.jobs) !== distribution)
        throw new Error("Distribution evidence does not match the canonical run.");
      workflowRun = canonical.run;
      evidence = canonical.evidence;
    }
    const installers = desktopRecoveryArtifacts(workflowRun.jobs, policy, { version, sha });
    for (const { artifact, folder } of installers)
      capture(
        "gh",
        [
          "run",
          "download",
          runId,
          "--repo",
          "github.com/omnesis-dev/Omnesis",
          "--name",
          artifact,
          "--dir",
          join(dir, folder),
        ],
        { quiet: true },
      );
    const tarballs = existsSync(join(dir, "tarballs")) ? readdirSync(join(dir, "tarballs")) : [];
    if (tarballs.length === 0 || tarballs.some((name) => !name.endsWith(`-${version}.tgz`))) {
      throw new Error(`Run ${runId}'s release artifacts were not built for ${version}.`);
    }
    // The changelog as the tagged commit carries it, whatever is checked out.
    const changelog = capture("git", ["show", `${sha}:packages/cli/CHANGELOG.md`], { quiet: true });
    const notes = writeReleaseFiles(
      dir,
      extractChangelogSection(changelog, version),
      evidence.packagesPublished,
      { version, sha, distribution },
    );
    const args = [
      "release",
      "create",
      tag,
      "--verify-tag",
      "--target",
      sha,
      "--title",
      `Omnesis ${version}`,
      "--notes-file",
      join(dir, "NOTES.md"),
      `--latest=${latest}`,
      join(dir, "artifacts/install.sh"),
      join(dir, "SHA256SUMS.txt"),
    ];
    if (dryRun) {
      console.log(notes);
      console.log(
        `Would create the ${tag} release at ${sha} from run ${runId}` +
          (latest ? ", marked Latest." : ", not marked Latest: a higher release exists."),
      );
      console.log("Dry run — nothing created.");
      return 0;
    }
    if (binary) publishBinaryGitHubRelease({ directory: dir, version, sha, distribution });
    else {
      const existing = tryCapture("gh", ["release", "view", tag, "--json", "url", "--jq", ".url"]);
      if (!existing) run("gh", args);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`Created the ${tag} release page.`);
  return 0;
}

// ── sync-main ───────────────────────────────────────────────────────────

/**
 * Carry a patch release cut on another branch onto `main` (sync-main.mjs):
 * commit, on a new branch off origin/main, the release's changelog sections
 * and migration order, its version while main is below it, and the deletion
 * of the changesets it consumed. It reads the release from its tag and never
 * pushes; the pull
 * request is opened by the operator with the command it prints.
 */
function commandSyncMain({ requestedVersion, dryRun, prepRef }) {
  if (!requestedVersion)
    throw new Error("Usage: release sync-main <x.y.z> [--prep-ref <ref>] [--dry-run]");
  assertStrictSemver(requestedVersion);
  syncMain(repoRoot, requestedVersion, {
    git: runGit,
    dryRun,
    prepRef,
    applyVersion: (root, from, version, surface) => {
      setWorkspaceVersions(root, from, version);
      // Only workspace lock records change: a metadata carry-forward must
      // not resolve dependencies again or consume main's pending changesets.
      writeVersionFields(version, { surface, settled: true });
    },
  });
  return 0;
}

// ── Entry point ─────────────────────────────────────────────────────────

const SUBCOMMANDS = {
  plan: commandPlan,
  version: commandVersion,
  pr: commandPr,
  tag: commandTag,
  status: commandStatus,
  "github-release": commandGithubRelease,
  "sync-main": commandSyncMain,
};

const VALUE_FLAGS = {
  "--registry": "registry",
  "--store-versions": "storeVersions",
  "--run": "runId",
  "--base": "base",
  "--prep-ref": "prepRef",
};

export function parseArgs(argv) {
  const [subcommand, ...rest] = argv;
  const options = {
    dryRun: false,
    sign: false,
    allowFailedInstallE2e: false,
    allowSchemaChange: false,
  };
  const positional = [];
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--sign") options.sign = true;
    else if (arg === ALLOW_FAILED_INSTALL_E2E) options.allowFailedInstallE2e = true;
    else if (arg === ALLOW_SCHEMA_CHANGE_FLAG) options.allowSchemaChange = true;
    else if (VALUE_FLAGS[arg]) {
      const value = rest[++index];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${arg} needs a value`);
      }
      options[VALUE_FLAGS[arg]] = value;
    } else if (arg.startsWith("-")) throw new Error(`Unknown flag: ${arg}`);
    else positional.push(arg);
  }
  if (positional.length > 1) throw new Error(`Unexpected argument: ${positional[1]}`);
  if (options.prepRef !== undefined && subcommand !== "sync-main") {
    throw new Error("--prep-ref is only valid for sync-main");
  }
  options.requestedVersion = positional[0];
  return { subcommand, options };
}

function usage() {
  return [
    "Usage: npm run release -- <subcommand> [options]",
    "",
    "  plan [x.y.z]        what a release would do to the repository as it stands",
    "  version <x.y.z>     apply pending changesets and write x.y.z everywhere",
    "  pr                  open or refresh the release pull request",
    "  tag [x.y.z]         preflight, then create the annotated tag (never pushed)",
    "  status              current tag, npm dist-tags, image tags, store versions",
    "  github-release [x.y.z] --run <id>",
    "                      create the release page a release run could not",
    "  sync-main <x.y.z>   commit a patch release's changelog, version and consumed",
    "                      changesets onto a new branch off origin/main (never pushed)",
    "",
    "A release may be cut on any branch: a patch release is cut on a branch started",
    "at an earlier release tag (git switch -c release/0.8 v0.8.1), with --base",
    "release/0.8 for its pull request.",
    "",
    "  --dry-run           print what would happen; change nothing",
    "  --base <branch>     (plan, pr) the branch the release commit lands on (default main)",
    "  --prep-ref <ref>    (sync-main) preparation history whose tree equals the release tag",
    "  --sign              (tag) sign the tag with your configured release key",
    `  ${ALLOW_FAILED_INSTALL_E2E}  (tag) release although the install/update lanes are red`,
    `  ${ALLOW_SCHEMA_CHANGE_FLAG}     (tag) release a commit main lacks although it changes the`,
    "                      gateway's schema version since its base release",
    "  --registry <url>    (status) query this registry instead of the default",
    "  --store-versions    (status) JSON object of store versions from a wrapper",
    "  --run <id>          (github-release) the release workflow run to finish",
    "",
    `Native project files written by \`version\`: ${NATIVE_VERSION_FILES.join(", ")}`,
  ].join("\n");
}

if (import.meta.main) {
  try {
    const { subcommand, options } = parseArgs(process.argv.slice(2));
    const handler = SUBCOMMANDS[subcommand];
    if (!handler) {
      console.error(subcommand ? `Unknown subcommand: ${subcommand}\n` : "");
      console.error(usage());
      process.exitCode = 2;
    } else {
      process.exitCode = handler(options);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
