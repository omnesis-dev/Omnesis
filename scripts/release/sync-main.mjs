// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Carrying a patch release cut on another branch back onto `main`
 * (`npm run release -- sync-main <x.y.z>`).
 *
 * A patch release (v0.8.2, tagged on `release/0.8`) is not an ancestor of
 * `main`, so `main` learns of it only through a commit that records what the
 * release did to the tree:
 *
 * - its changelog sections, in every changelog that gained one, placed in
 *   version order and skipped when `main` already has them;
 * - its product version, while `main` is below it, so that `main`'s next
 *   release is numbered after the patch rather than reusing its number. That
 *   rewrites everything `release version` writes; the CLI surface the
 *   installer is held to becomes the patch's own recorded surface, the CLI the
 *   newest release ships;
 * - the changesets the patch consumed, deleted from `main` so its next release
 *   does not announce them a second time — but only while `main` adopts the
 *   patch's version. A `main` already past the patch's line has not released
 *   those changes to its own users yet, and keeps their changesets.
 *
 * Release content is read from its tag with git. An optional preparation ref
 * with the identical tree supplies deletion history erased by a squash. This
 * runs from main's tooling whatever the release branch carries.
 */

import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareStableVersions, highestStableTag } from "./highest-version.mjs";
import {
  formatReleasedMigrations,
  RELEASED_MIGRATIONS_PATH,
  releaseEntryFromRevision,
  releaseEntryMatches,
  withRelease,
} from "./released-migrations.mjs";

import {
  HTTP_HISTORY,
  HTTP_FLOOR,
  recordSurface,
  snapshot,
  formatHttpHistory,
} from "./http-history.mjs";
import { extractSurface } from "./http-surface.mjs";

export const RELEASED_SURFACE_FILE = "scripts/release/released-cli-surface.json";
const SCHEMA_VERSION_PATH = "packages/gateway/src/data/schema-version.ts";
const PRODUCT_MANIFEST = "packages/cli/package.json";
const STABLE_HEADING = /^##\s+((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))\s*$/u;

// ── Changelogs ──────────────────────────────────────────────────────────

/**
 * The `## X.Y.Z` sections of a changelog, each with its heading and every
 * line up to the next `## ` heading.
 */
export function changelogSections(text) {
  const lines = text.split("\n");
  const sections = [];
  let current = null;
  for (const line of lines) {
    if (line.startsWith("## ")) {
      current = null;
      const version = line.match(STABLE_HEADING)?.[1];
      if (version) {
        current = { version, lines: [] };
        sections.push(current);
      }
    }
    current?.lines.push(line);
  }
  return sections.map(({ version, lines: body }) => ({
    version,
    text: `${body.join("\n").trimEnd()}\n`,
  }));
}

/** The sections `patchText` has that `baseText` (the base release's copy) lacks. */
export function sectionsAddedSince(patchText, baseText) {
  const known = new Set(changelogSections(baseText ?? "").map((section) => section.version));
  return changelogSections(patchText).filter((section) => !known.has(section.version));
}

/**
 * `mainText` with each of `sections` it lacks inserted before the first
 * section of a lower version, or at the end. Returns the text and the
 * versions it added.
 */
export function mergeChangelogSections(mainText, sections) {
  let text = mainText;
  const added = [];
  for (const section of sections) {
    const present = changelogSections(text).some((entry) => entry.version === section.version);
    if (present) continue;
    const lines = text.split("\n");
    const at = lines.findIndex((line) => {
      const version = line.match(STABLE_HEADING)?.[1];
      return version !== undefined && compareStableVersions(version, section.version) < 0;
    });
    if (at === -1) {
      text = `${text.trimEnd()}\n\n${section.text}`;
    } else {
      text = [...lines.slice(0, at), ...section.text.split("\n"), ...lines.slice(at)].join("\n");
    }
    added.push(section.version);
  }
  return { text, added };
}

// ── The plan ────────────────────────────────────────────────────────────

/**
 * What carrying the patch onto `main` changes, from facts read beforehand.
 * Pure, so a dry run and the real run share it.
 *
 * `changelogs` is `[{ path, patchText, baseText, mainText }]`, `mainText`
 * null when `main` has no such file. `consumedChangesets` are the paths the
 * patch's own commits deleted; `mainChangesets` the ones `main` holds.
 */
export function planSyncMain({
  version,
  mainVersion,
  consumedChangesets,
  mainChangesets,
  changelogs,
  retainedChangesets = [],
  migrations = { entry: null, mainText: null },
  http = null,
}) {
  const order = compareStableVersions(version, mainVersion);
  const adoptsVersion = order >= 0;
  const notes = retainedChangesets.map((path) => `${path} changed on main; kept pending.`);
  const changelogEdits = [];
  for (const { path, patchText, baseText, mainText, packageName } of changelogs) {
    const sections = sectionsAddedSince(patchText, baseText);
    if (sections.length === 0) continue;
    if (mainText === null && !packageName) {
      notes.push(`${path} does not exist on main; its ${version} section stays on the branch.`);
      continue;
    }
    const merged = mergeChangelogSections(mainText ?? `# ${packageName}\n`, sections);
    if (merged.added.length > 0) changelogEdits.push({ path, ...merged });
  }
  const present = new Set(mainChangesets);
  const deleteChangesets = adoptsVersion
    ? consumedChangesets.filter((path) => present.has(path))
    : [];
  if (!adoptsVersion) {
    notes.push(
      `main is at ${mainVersion}, past ${version}: its version stays, and the changesets ` +
        "the patch consumed stay pending for main's next release.",
    );
  }
  // main's convergence test replays the order a database this release
  // migrated took, whichever version main is at.
  let httpEdit = null;
  if (http?.mainText && compareStableVersions(version, HTTP_FLOOR) >= 0) {
    const current = JSON.parse(http.mainText);
    const routes =
      http.routes ?? (http.tagText && snapshot(JSON.parse(http.tagText), "v" + version));
    if (!routes) throw new Error("Missing tagged HTTP declarations for v" + version);
    const updated = recordSurface(current, "v" + version, routes, { imported: true });
    if (updated !== current) httpEdit = { path: HTTP_HISTORY, text: formatHttpHistory(updated) };
  }
  let migrationsEdit = null;
  if (migrations.entry === null) {
    notes.push(`v${version} records no migrations; ${RELEASED_MIGRATIONS_PATH} is left as it is.`);
  } else if (migrations.mainText === null) {
    notes.push(
      `${RELEASED_MIGRATIONS_PATH} does not exist on main; v${version}'s order stays on the branch.`,
    );
  } else {
    const onMain = JSON.parse(migrations.mainText);
    if (!releaseEntryMatches(onMain, version, migrations.entry)) {
      migrationsEdit = {
        path: RELEASED_MIGRATIONS_PATH,
        text: formatReleasedMigrations(withRelease(onMain, version, migrations.entry)),
      };
    }
  }
  return {
    bumpVersion: order > 0,
    mainVersion,
    version,
    changelogEdits,
    deleteChangesets,
    migrationsEdit,
    httpEdit,
    notes,
    empty:
      order <= 0 &&
      changelogEdits.length === 0 &&
      deleteChangesets.length === 0 &&
      migrationsEdit === null &&
      httpEdit === null,
  };
}

export function formatSyncMainPlan(plan, branch) {
  if (plan.empty) {
    return [`main already carries v${plan.version}; nothing to sync.`, ...plan.notes].join("\n");
  }
  const lines = [`Carry v${plan.version} onto main on a new branch ${branch}:`];
  if (plan.bumpVersion) {
    lines.push(
      `  version ${plan.mainVersion} → ${plan.version}: workspace manifests, plugin and extension ` +
        "manifests, the lockfile, the native project files, the recorded CLI surface " +
        `(v${plan.version}'s own), the lockstep guard`,
    );
  }
  for (const edit of plan.changelogEdits) {
    lines.push(`  ${edit.path}: add ${edit.added.map((v) => `## ${v}`).join(", ")}`);
  }
  for (const path of plan.deleteChangesets) lines.push(`  delete ${path}`);
  if (plan.httpEdit) lines.push(`  ${plan.httpEdit.path}: record v${plan.version} HTTP contracts`);
  if (plan.migrationsEdit) {
    lines.push(`  ${plan.migrationsEdit.path}: record v${plan.version}'s migrations, in its order`);
  }
  for (const note of plan.notes) lines.push(`  ${note}`);
  return lines.join("\n");
}

// ── Reading the patch and main ──────────────────────────────────────────

function show(root, git, revision, path) {
  const result = git(root, ["show", `${revision}:${path}`]);
  return result.code === 0 ? result.stdout : null;
}

function lines(output) {
  return output.split(/\r?\n/u).filter(Boolean);
}

function mustGit(root, git, args, what) {
  const result = git(root, args);
  if (result.code !== 0) throw new Error(`${what}: ${result.stderr.trim()}`);
  return result.stdout;
}

/** A preparation ref supplies history only when its entire release tree agrees. */
function prepHistory(root, git, tag, prepRef) {
  if (prepRef === undefined) return tag;
  const commit = mustGit(
    root,
    git,
    ["rev-parse", "--verify", "--end-of-options", `${prepRef}^{commit}`],
    "Could not resolve --prep-ref",
  ).trim();
  const tree = (ref) =>
    mustGit(root, git, ["rev-parse", `${ref}^{tree}`], "Could not read release tree").trim();
  if (tree(commit) !== tree(tag)) {
    throw new Error(`--prep-ref must have exactly the same Git tree as ${tag}.`);
  }
  return commit;
}

// Old maintenance branches may not write a snapshot. Inspect the tagged
// sources without importing a package or depending on the working tree.
export function readTaggedHttp(root, git, tag) {
  const prefix = "packages/gateway/src/";
  const paths = lines(
    mustGit(
      root,
      git,
      ["grep", "-l", "-E", "app[[:space:]]*\\.|export const", tag, "--", prefix + "*.ts"],
      "Could not enumerate HTTP declarations for " + tag,
    ),
  );
  const files = paths
    .filter((path) => !path.endsWith(".test.ts"))
    .map((spec) => {
      if (!spec.startsWith(tag + ":" + prefix))
        throw new Error("Unexpected gateway path at " + tag);
      return [
        spec.slice(tag.length + 1 + prefix.length),
        mustGit(root, git, ["show", spec], "Could not read " + spec),
      ];
    });
  return extractSurface(files, { legacyMetadata: tag.startsWith("v0.7.") });
}

/** The facts `planSyncMain` reasons over, read with git from `tag` and `main`. */
export function readSyncMainFacts(root, git, { version, tag, main, prepRef }) {
  const history = prepHistory(root, git, tag, prepRef);
  const merged = lines(
    mustGit(
      root,
      git,
      ["tag", "--merged", tag, "--list", "v*"],
      "Could not list the tags the release contains",
    ),
  );
  const base = highestStableTag(merged.filter((name) => name !== tag));
  if (!base) throw new Error(`${tag} contains no earlier release to compare it with.`);
  if (git(root, ["merge-base", "--is-ancestor", base, history]).code !== 0) {
    throw new Error(`--prep-ref history must contain the base release ${base}.`);
  }
  const deletedChangesets = [
    ...new Set(
      lines(
        mustGit(
          root,
          git,
          [
            "log",
            "--diff-filter=D",
            "--name-only",
            "--format=",
            `${base}..${history}`,
            "--",
            ".changeset",
          ],
          "Could not read the changesets the release consumed",
        ),
      ).filter((path) => path.endsWith(".md") && !path.endsWith("/README.md")),
    ),
  ];
  const retainedChangesets = [];
  const consumedChangesets = deletedChangesets.filter((path) => {
    // A note present in the published tree is still pending, even if an
    // earlier commit deleted a file of the same name.
    if (show(root, git, tag, path) !== null) return false;
    const current = show(root, git, main, path);
    if (current === null) return false;
    const deletion = mustGit(
      root,
      git,
      ["log", "-1", "--diff-filter=D", "--format=%H", `${base}..${history}`, "--", path],
      `Could not read the deletion of ${path}`,
    ).trim();
    if (current !== show(root, git, `${deletion}^`, path)) {
      retainedChangesets.push(path);
      return false;
    }
    return true;
  });
  const mainChangesets = lines(
    mustGit(
      root,
      git,
      ["ls-tree", "--name-only", `${main}:.changeset`],
      "Could not list main's changesets",
    ),
  ).map((name) => `.changeset/${name}`);
  const changelogPaths = lines(
    mustGit(root, git, ["ls-tree", "-r", "--name-only", tag], `Could not list the files of ${tag}`),
  ).filter((path) => path === "CHANGELOG.md" || path.endsWith("/CHANGELOG.md"));
  const changelogs = changelogPaths.map((path) => {
    const manifestPath = path.slice(0, -"CHANGELOG.md".length) + "package.json";
    const packageAt = (revision) => {
      const text = show(root, git, revision, manifestPath);
      return text === null ? null : JSON.parse(text).name;
    };
    const packageName = packageAt(main);
    return {
      path,
      patchText: show(root, git, tag, path),
      baseText: show(root, git, base, path),
      mainText: show(root, git, main, path),
      packageName: packageName && packageName === packageAt(tag) ? packageName : null,
    };
  });
  const mainManifest = show(root, git, main, PRODUCT_MANIFEST);
  if (mainManifest === null) throw new Error(`Could not read ${PRODUCT_MANIFEST} on main`);
  const mainText = show(root, git, main, HTTP_HISTORY);
  const tagText = show(root, git, tag, HTTP_HISTORY);
  const needsBackfill =
    mainText &&
    compareStableVersions(tag, HTTP_FLOOR) >= 0 &&
    !JSON.parse(tagText ?? "{}").releases?.[tag];
  const surface = show(root, git, tag, RELEASED_SURFACE_FILE);
  if (surface === null) throw new Error(`Could not read ${RELEASED_SURFACE_FILE} at ${tag}`);
  return {
    base,
    surface,
    facts: {
      version,
      mainVersion: JSON.parse(mainManifest).version,
      consumedChangesets,
      retainedChangesets,
      mainChangesets,
      changelogs,
      http: {
        tagText,
        mainText,
        routes: needsBackfill ? readTaggedHttp(root, git, tag) : null,
      },
      migrations: {
        entry: releaseEntryFromRevision(version, {
          releasedMigrationsText: show(root, git, tag, RELEASED_MIGRATIONS_PATH),
          schemaVersionText: show(root, git, tag, SCHEMA_VERSION_PATH),
        }),
        mainText: show(root, git, main, RELEASED_MIGRATIONS_PATH),
      },
    },
  };
}

// ── Applying it ─────────────────────────────────────────────────────────

/**
 * Write `plan` into the checkout at `root`, which is on the new branch off
 * `main`. `applyVersion(root, from, to, surface)` moves the product version
 * from `main`'s to the patch's everywhere `release version` writes it,
 * recording `surface` as the released CLI surface; it runs only when the plan
 * bumps the version.
 */
export function applySyncMainPlan(root, plan, { surface, applyVersion }) {
  // Recorded first: the version guard `applyVersion` ends with requires it.
  if (plan.migrationsEdit) {
    writeFileSync(join(root, plan.migrationsEdit.path), plan.migrationsEdit.text);
  }
  if (plan.httpEdit) writeFileSync(join(root, plan.httpEdit.path), plan.httpEdit.text);
  if (plan.bumpVersion) applyVersion(root, plan.mainVersion, plan.version, surface);
  for (const edit of plan.changelogEdits) writeFileSync(join(root, edit.path), edit.text);
  for (const path of plan.deleteChangesets) rmSync(join(root, path), { force: true });
}

/**
 * The whole command against the checkout at `root`: fetch, read the release
 * at `v<version>` and `origin/main`, print the plan, and — unless it is a dry
 * run or there is nothing to carry — commit it on `sync-main/v<version>`, a
 * new branch off origin/main, then print how to push it and open its pull
 * request. Returns the branch it committed on, or null.
 */
export function syncMain(
  root,
  version,
  { git, applyVersion, dryRun = false, prepRef, log = console.log },
) {
  const tag = `v${version}`;
  mustGit(
    root,
    git,
    ["fetch", "origin", "main:refs/remotes/origin/main", "--tags"],
    "Could not fetch origin/main and tags",
  );
  if (git(root, ["rev-parse", "--verify", "--quiet", `${tag}^{commit}`]).code !== 0) {
    throw new Error(`${tag} does not exist here or on origin.`);
  }
  const history = prepHistory(root, git, tag, prepRef);
  // Other worktrees can fetch into the shared remote-tracking ref. Read and
  // apply metadata against one immutable main snapshot throughout this run.
  const main = mustGit(
    root,
    git,
    ["rev-parse", "origin/main^{commit}"],
    "Could not resolve main",
  ).trim();
  const readFacts = () =>
    readSyncMainFacts(root, git, {
      version,
      tag,
      main,
      prepRef: prepRef === undefined ? undefined : history,
    });
  if (git(root, ["merge-base", "--is-ancestor", tag, main]).code === 0) {
    if (prepRef !== undefined) readFacts();
    log(`${tag} is already on main; nothing to sync.`);
    return null;
  }
  const { base, surface, facts } = readFacts();
  const plan = planSyncMain(facts);
  const branch = `sync-main/${tag}`;
  log(`${tag} was cut from ${base} on a branch main does not contain.`);
  log(formatSyncMainPlan(plan, branch));
  if (plan.empty) return null;
  if (dryRun) {
    log("Dry run — nothing changed.");
    return null;
  }
  if (mustGit(root, git, ["status", "--porcelain"], "Could not read the working tree").trim()) {
    throw new Error("The working tree is not clean; commit or stash first.");
  }
  if (git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).code === 0) {
    throw new Error(`Branch ${branch} already exists; delete it or finish it first.`);
  }
  mustGit(
    root,
    git,
    ["switch", "--quiet", "--no-track", "-c", branch, main],
    `Could not create ${branch}`,
  );
  applySyncMainPlan(root, plan, { surface, applyVersion });
  mustGit(root, git, ["add", "--all"], "Could not stage the changes");
  mustGit(
    root,
    git,
    ["commit", "--quiet", "-m", `Carry the ${tag} release onto main`],
    "Could not commit",
  );
  log(`Committed on ${branch}. Next:`);
  log(`  git push --set-upstream origin ${branch}`);
  log(
    `  gh pr create --base main --head ${branch} --title "Carry ${tag} onto main" ` +
      `--body "Records the ${tag} patch release on main: its changelog and migration order, ` +
      'and its version and consumed changesets while main is below it."',
  );
  return branch;
}

/**
 * Set every product workspace manifest and its lock entry to `to`, including
 * private workspaces that drifted from `from`. Edit manifest fields as text so
 * the rest of each file keeps its formatting. `changeset version` does this for a release; carrying a
 * patch onto `main` must not consume `main`'s own pending changesets to do it.
 */
export function setWorkspaceVersions(root, _from, to) {
  const rootManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const field = /^( {2}"version":\s*)"[^"\n]+"/mu;
  const directories = (rootManifest.workspaces ?? []).flatMap((pattern) => {
    if (!pattern.endsWith("/*")) return [pattern];
    const parent = pattern.slice(0, -2);
    if (!existsSync(join(root, parent))) return [];
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`);
  });
  const lockPath = join(root, "package-lock.json");
  const lock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, "utf8")) : null;
  let lockChanged = false;
  const changed = [];
  const edits = [];
  for (const directory of directories) {
    const path = join(root, directory, "package.json");
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    const manifest = JSON.parse(text);
    if (manifest.name !== "omnesis" && !manifest.name?.startsWith("@omnesis/")) continue;
    if (!manifest.version || !field.test(text)) {
      throw new Error(`Could not write the product version in ${directory}/package.json`);
    }
    if (lock) {
      const locked = lock.packages?.[directory];
      if (!locked) throw new Error(`${directory} is missing from package-lock.json`);
      if (locked.version !== to) {
        locked.version = to;
        lockChanged = true;
      }
    }
    if (manifest.version !== to) {
      edits.push({ path, text: text.replace(field, `$1${JSON.stringify(to)}`) });
      changed.push(`${directory}/package.json`);
    }
  }
  for (const edit of edits) writeFileSync(edit.path, edit.text);
  if (lockChanged) {
    writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    changed.push("package-lock.json");
  }
  return changed;
}
