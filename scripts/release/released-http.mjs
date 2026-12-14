// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import {
  HTTP_HISTORY,
  checkHistory,
  checkPreparation,
  formatHttpHistory,
  enforceCompatibility,
  recordSurface,
  snapshot,
} from "./http-history.mjs";
import { STABLE_TAG } from "./highest-version.mjs";
import { readSurface } from "./http-surface.mjs";

const root = resolve(import.meta.dirname, "../..");

export function checkHttp(root, args) {
  const [action = "guard", version] = args;
  const file = join(root, HTTP_HISTORY);
  const tag = "v" + version;
  let history = JSON.parse(readFileSync(file, "utf8"));
  const versions = Object.keys(
    JSON.parse(readFileSync(join(root, "scripts/release/released-migrations.json"), "utf8"))
      .releases,
  );
  if (action === "verify-tag") {
    if (!STABLE_TAG.test(version) || !args[2])
      throw new Error("Expected a tag and its baseline checkout");
    const original = readSurface(resolve(args[2]), { legacyMetadata: version.startsWith("v0.7.") });
    if (!isDeepStrictEqual(snapshot(history, version), original))
      throw new Error("HTTP contract does not match the tagged source at " + version);
    return "Verified HTTP declarations from " + version;
  }
  const routes = readSurface(root);
  if (action === "record" || action === "check") {
    if (!STABLE_TAG.test(tag)) throw new Error("Expected stable release version");
    if (action === "record") history = recordSurface(history, tag, routes);
    if (!isDeepStrictEqual(snapshot(history, tag), routes))
      throw new Error("Stale HTTP contract for " + tag);
  } else if (action !== "guard") throw new Error("Expected guard, record or check");
  let previous;
  if (action === "guard" && version === "--base") {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    if (git("ls-tree", "HEAD^1", "--", HTTP_HISTORY).trim())
      previous = JSON.parse(git("show", "HEAD^1:" + HTTP_HISTORY));
  }
  checkHistory(history, versions, previous);
  const manifest = join(root, "packages/core/package.json");
  const current = existsSync(manifest)
    ? "v" + JSON.parse(readFileSync(manifest, "utf8")).version
    : undefined;
  checkPreparation(history, previous, current, routes);
  enforceCompatibility(history, routes, action === "guard" ? current : tag);
  if (action === "record") writeFileSync(file, formatHttpHistory(history));
  return (
    "Checked " +
    Object.keys(routes).length +
    " HTTP declarations against " +
    Object.keys(history.releases).length +
    " stable releases."
  );
}

if (import.meta.main) console.log(checkHttp(root, process.argv.slice(2)));
