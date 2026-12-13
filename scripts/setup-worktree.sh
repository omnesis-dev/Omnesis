#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

#
# setup-worktree.sh — wire up node_modules in a secondary git worktree so that
# cross-workspace package resolution points at THIS worktree's source, not the
# primary's.
#
# Why this exists:
#
#   `npm install` in a fresh worktree currently fails on a dedup quirk
#   (`Invalid Version:` from @clack/prompts resolution). The historical
#   workaround — symlinking the whole `node_modules` to the primary worktree —
#   is subtly broken: inside a hoisted npm workspace, `node_modules/@omnesis/<pkg>`
#   are themselves symlinks of the form `../../packages/<pkg>`. Resolved relative
#   to the PRIMARY's node_modules they land in the PRIMARY's `packages/<pkg>`,
#   so edits to a shared workspace package in your worktree are invisible to
#   every other package in the same worktree (imports read the primary's copy).
#   Tests then hard-fail with bogus "no exported member X" errors, or — worse —
#   pass green against stale code.
#
# The fix is a symlink FARM rather than a single symlink: mirror every top-level
# entry from an existing install's node_modules (so third-party deps stay shared
# and are not downloaded per worktree), but give `@omnesis`, the unscoped
# `omnesis` entry package, and `.bin/omnesis` LOCAL links whose relative targets
# resolve into the CURRENT worktree. The `@omnesis` links come from this
# worktree's own workspace manifests, so they never lag behind the last install.
# Every `<workspace>/node_modules` the lockfile fills (esbuild, whatsapp, …) is
# symlinked straight to the install's: their nested `@omnesis` dirs are empty
# and never shadow the root farm.
#
# Which install the farm points at:
#
#   The primary's, when it matches this worktree's package-lock.json. Otherwise
#   a dependency store keyed by the lockfile, the patches and the platform:
#   `npm ci` runs once there for each distinct lockfile, and every worktree on
#   that lockfile shares the result. A primary whose install predates the
#   branch (a dependency added, bumped or patched since) would otherwise make
#   local typechecks, lint and tests fail, or pass, for reasons unrelated to
#   the change. The store lives under
#   ${OMNESIS_WORKTREE_DEPS_DIR:-${XDG_CACHE_HOME:-~/.cache}/omnesis/worktree-deps};
#   entries no worktree has used for 14 days are removed.
#
#   --shared-only   never install: farm the primary's install even when it
#                   differs from the lockfile, and exit 3 after reporting how.
#
# Idempotent: safe to re-run. Refuses to run in the primary worktree.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$here"

# Current worktree root and the primary worktree (first entry of `worktree list`).
worktree="$(git rev-parse --show-toplevel)"
# Print the first `worktree` line's path but DON'T `exit` early: awk exiting closes
# the pipe while `git` is still writing, which under `set -o pipefail` aborts the
# script with SIGPIPE (141) once there are enough worktrees to fill the pipe buffer.
primary="$(git worktree list --porcelain | awk '/^worktree / && !f {print $2; f=1}')"

if [ "$worktree" = "$primary" ]; then
  echo "Refusing to run: this IS the primary worktree ($primary)." >&2
  echo "setup-worktree.sh is only for secondary worktrees created via 'git worktree add'." >&2
  exit 1
fi

shared_only=0
for arg in "$@"; do
  case "$arg" in
    --shared-only) shared_only=1 ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

echo "Primary:  $primary"
echo "Worktree: $worktree"

# --- Choose the install the farm points at -----------------------------------
deps_check="$worktree/scripts/check-worktree-deps.mjs"
drifted=0
deps="$primary"

# Build (or wait for) the store entry for this worktree's lockfile and print
# its path. One builder at a time per entry; a second caller waits for it.
ensure_dependency_store() {
  local key store_root store lock build holder waited=0
  key="$(node "$deps_check" --key --lock "$worktree")"
  store_root="${OMNESIS_WORKTREE_DEPS_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/omnesis/worktree-deps}"
  store="$store_root/$key"
  lock="$store.lock"
  mkdir -p "$store_root"
  if [ ! -f "$store/.complete" ]; then
    until mkdir "$lock" 2>/dev/null; do
      [ -f "$store/.complete" ] && break
      holder="$(cat "$lock/pid" 2>/dev/null || true)"
      if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
        rm -rf "$lock"
        continue
      fi
      if [ "$waited" -ge 2400 ]; then
        echo "Gave up after 40 minutes waiting for another install of $store (pid ${holder:-unknown})." >&2
        return 1
      fi
      [ "$waited" -eq 0 ] && echo "Another worktree is installing these dependencies; waiting for it." >&2
      sleep 5
      waited=$((waited + 5))
    done
    if [ ! -f "$store/.complete" ]; then
      echo "$$" > "$lock/pid"
      trap 'rm -rf "$lock"' EXIT
      build="$store.build.$$"
      rm -rf "$build"
      mkdir -p "$build"
      echo "Installing this lockfile's dependencies once into $store (a few minutes)." >&2
      # The install needs the manifests, the patches and the install scripts:
      # every tracked or new file at the root and under the workspace roots.
      (
        cd "$worktree"
        roots="$(node -e 'const w=require("./package.json").workspaces??[];console.log([...new Set(w.map((p)=>p.split("/")[0]))].join("\n"))')"
        {
          git ls-files -z --cached -- ':(glob)*'
          # shellcheck disable=SC2086
          git ls-files -z --cached --others --exclude-standard -- scripts patches $roots
        } | while IFS= read -r -d '' file; do
          [ -f "$file" ] && printf '%s\0' "$file"
        done | tar --null -T - -cf - | tar -xf - -C "$build"
      )
      if ! (cd "$build" && npm ci --no-audit --no-fund >&2); then
        echo "npm ci failed in $build; it is kept for inspection." >&2
        return 1
      fi
      if ! node "$deps_check" --lock "$worktree" --installed "$build" >&2; then
        echo "The fresh install in $build does not match the lockfile; it is kept for inspection." >&2
        return 1
      fi
      : > "$build/.complete"
      rm -rf "$store"
      mv "$build" "$store"
    fi
    rm -rf "$lock"
    trap - EXIT
  fi
  : > "$store/.last-used"
  # Retire entries no worktree has set up against for two weeks.
  find "$store_root" -mindepth 1 -maxdepth 1 -type d ! -name "$key" ! -name '*.lock' ! -name '*.build.*' \
    -exec sh -c '[ -n "$(find "$1/.last-used" -mtime +14 2>/dev/null)" ] && rm -rf "$1"' _ {} \; 2>/dev/null || true
  printf '%s\n' "$store"
}

if [ -f "$worktree/package-lock.json" ] && [ -f "$deps_check" ]; then
  if [ -d "$primary/node_modules" ] &&
    node "$deps_check" --lock "$worktree" --installed "$primary" --quiet; then
    echo "Dependencies: the primary's install matches this worktree's lockfile."
  elif [ "$shared_only" -eq 1 ]; then
    drifted=1
  else
    echo "Dependencies: the primary's install differs from this worktree's lockfile."
    deps="$(ensure_dependency_store)"
    echo "Dependencies: $deps"
  fi
fi

if [ ! -d "$deps/node_modules" ]; then
  echo "No node_modules at $deps/node_modules." >&2
  echo "Run 'npm install' in the primary worktree first." >&2
  exit 1
fi

# --- Root node_modules symlink farm ------------------------------------------
# Rebuild from scratch each run. Only ever touch a plain symlink or a farm WE
# created (marked by a sentinel file); never clobber a real npm install.
farm_marker=".omnesis-worktree-farm"
if [ -L node_modules ]; then
  rm -f node_modules
elif [ -d node_modules ]; then
  if [ -f "node_modules/$farm_marker" ]; then
    rm -rf node_modules
  else
    echo "node_modules exists and is not a worktree farm — refusing to delete." >&2
    echo "If this is a stale npm install, remove it by hand and re-run." >&2
    exit 1
  fi
fi

mkdir -p node_modules node_modules/@omnesis node_modules/.bin
: > "node_modules/$farm_marker"

# Mirror every top-level entry from the install EXCEPT workspace links and .bin,
# which are handled below. Skip per-worktree caches and lockfile/junk so each
# worktree keeps its own.
for entry in "$deps"/node_modules/* "$deps"/node_modules/.bin; do
  [ -e "$entry" ] || continue
  name="$(basename "$entry")"
  case "$name" in
    @omnesis | omnesis | .bin | .cache | .vite | .package-lock.json | .DS_Store) continue ;;
  esac
  ln -sfn "$entry" "node_modules/$name"
done

# Keep tool binaries shared, but make the product binary resolve through the
# local unscoped workspace link rather than back into the primary checkout.
for entry in "$deps"/node_modules/.bin/*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  name="$(basename "$entry")"
  [ "$name" = "omnesis" ] && continue
  ln -sfn "$entry" "node_modules/.bin/$name"
done
ln -sfn ../omnesis/src/index.ts node_modules/.bin/omnesis

# Link every @omnesis workspace package declared by THIS worktree's root
# manifest, the way npm links workspaces: `node_modules/@omnesis/<name>` ->
# `../../<workspace dir>`. Reading the worktree's own workspaces, not the
# primary's node_modules, means a package added on this branch (or on a main
# the primary has not reinstalled since) is linked too.
node - <<'NODE' | while IFS=$'\t' read -r name dir; do
const { existsSync, readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const root = JSON.parse(readFileSync("package.json", "utf8"));
const dirs = (root.workspaces ?? []).flatMap((pattern) => {
  if (!pattern.endsWith("/*")) return [pattern];
  const parent = pattern.slice(0, -2);
  return readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${parent}/${entry.name}`);
});
for (const dir of dirs) {
  const manifest = join(dir, "package.json");
  if (!existsSync(manifest)) continue;
  const { name } = JSON.parse(readFileSync(manifest, "utf8"));
  if (typeof name === "string" && name.startsWith("@omnesis/")) {
    process.stdout.write(`${name.slice("@omnesis/".length)}\t${dir}\n`);
  }
}
NODE
  ln -sfn "../../$dir" "node_modules/@omnesis/$name"
done

# The product entry package is deliberately unscoped. Its workspace location
# is stable even before the primary checkout has refreshed node_modules for the
# rename, so wire it directly into this worktree.
ln -sfn ../packages/cli node_modules/omnesis

# --- Per-package node_modules ------------------------------------------------
# Symlink each nested node_modules straight to the install's. Their nested
# @omnesis dirs are empty, so they never shadow the root farm; this just makes
# package-local third-party deps (esbuild, whatsapp, …) available. The lockfile
# names every such directory; a checkout without one falls back to the
# top-level packages.
link_nested() {
  local dir="$1" src="$deps/$1"
  # Skip what the install does not hold (nothing installed there, or a
  # broken/circular symlink).
  [ -d "$src" ] || return 0
  [ -e "$src/." ] || return 0
  [ -d "$(dirname "$dir")" ] || return 0
  ln -sfn "$src" "$dir"
}
# Drop the links an earlier run made, so one that pointed at another install
# does not outlive it.
find . -maxdepth 4 -path ./node_modules -prune -o -name node_modules -type l -exec rm -f {} + 2>/dev/null || true
if [ -f package-lock.json ] && [ -f "$deps_check" ]; then
  while IFS= read -r dir; do
    link_nested "$dir"
  done < <(node "$deps_check" --nested)
else
  for pdir in "$deps"/packages/*/; do
    link_nested "packages/$(basename "$pdir")/node_modules"
  done
fi

# The DuckDB extension builds npm's postinstall fetched into the install
# (gitignored, so a new worktree has none; scripts/duckdb-extensions.mjs).
for stale in packages/gateway/duckdb-extensions/v*; do
  [ -L "$stale" ] && rm -f "$stale"
done
for bundle in "$deps"/packages/gateway/duckdb-extensions/v*; do
  [ -d "$bundle" ] || continue
  ln -sfn "$bundle" "packages/gateway/duckdb-extensions/$(basename "$bundle")"
done

echo ""
echo "Done. Verifying cross-package resolution:"
# `cd … && pwd -P` resolves all symlinks to a physical path using only POSIX
# builtins — portable to BSD/macOS, unlike GNU-only `readlink -f`.
resolved="$(cd node_modules/@omnesis/core 2>/dev/null && pwd -P || true)"
echo "  node_modules/@omnesis/core -> $resolved"
case "$resolved" in
  "$worktree"/*) echo "  ✓ resolves into THIS worktree" ;;
  *) echo "  ✗ WARNING: does not resolve into this worktree — check the setup" >&2 ;;
esac
resolved_cli="$(cd node_modules/omnesis 2>/dev/null && pwd -P || true)"
resolved_bin="$(cd node_modules/.bin 2>/dev/null && cd "$(dirname "$(readlink omnesis)")" 2>/dev/null && pwd -P || true)"
echo "  node_modules/omnesis -> $resolved_cli"
echo "  node_modules/.bin/omnesis -> $resolved_bin"
case "$resolved_cli:$resolved_bin" in
  "$worktree"/*:"$worktree"/*) echo "  ✓ product package and binary resolve into THIS worktree" ;;
  *) echo "  ✗ WARNING: product package or binary does not resolve into this worktree" >&2 ;;
esac

if [ -f package-lock.json ] && [ -f "$deps_check" ]; then
  if ! node "$deps_check"; then
    if [ "$drifted" -eq 1 ]; then
      echo "    --shared-only kept the primary's install. Run without it to get an exact one." >&2
      exit 3
    fi
    echo "  ✗ the worktree's dependencies still differ from its lockfile — check the setup" >&2
    exit 1
  fi
fi

echo ""
echo "Next (not done by this script — see CLAUDE.md § worktree):"
echo "  • symlink the embedding model into your test config dir"
echo "  • export OMNESIS_CONFIG_DIR / ports before spawning your own gateway"
