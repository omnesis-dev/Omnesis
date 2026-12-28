#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashFile, inventoryBundle, refreshRuntimeInventory } from "./native-inventory.mjs";
import { stageInstallerLayout } from "./dmg-layout.mjs";
import { parseArguments } from "./arguments.mjs";
import { assertReleaseApplication } from "./release-application.mjs";

/** Bundle containers must be sealed after the native code they enclose. */
export function nestedCodeBundles(entries) {
  const bundles = new Set();
  for (const entry of entries) {
    const parts = entry.path.split("/");
    for (let index = 0; index < parts.length - 1; index += 1)
      if (/\.(?:app|appex|framework|xpc)$/u.test(parts[index]))
        bundles.add(parts.slice(0, index + 1).join("/"));
  }
  return [...bundles].sort(
    (a, b) => b.split("/").length - a.split("/").length || a.localeCompare(b),
  );
}

/**
 * The entitlements each signed bundle carries, from the files the Xcode project names. Only the
 * Safari extension has any: it is sandboxed, which Safari requires of every web extension, and its
 * app group is what lets it look up the Safari capture agent's Mach service.
 */
export const BUNDLE_ENTITLEMENTS = new Map([
  ["Contents/PlugIns/OmnesisSafariExtension.appex", "OmnesisSafariExtension.entitlements"],
]);

/**
 * Bare tools carry no Info.plist codesign would read their identifier from, so each is signed under
 * the identifier its peers check: the background helper trusts the runtime launcher, and every
 * Safari capture client trusts the capture agent.
 */
export const TOOL_IDENTIFIERS = new Map([
  ["runtime-exec", "dev.omnesis.desktop.runtime-exec"],
  ["OmnesisSafariCapture", "dev.omnesis.desktop.capture"],
]);

/** The Safari capture agent's launchd job, which names its Mach service under the team's app group. */
export const CAPTURE_AGENT_PLIST =
  "Contents/Library/LaunchAgents/dev.omnesis.desktop.capture.plist";

/** The team a Developer ID identity names, as `Developer ID Application: Name (TEAMID)`. */
export function teamOfIdentity(identity) {
  return /\(([A-Z0-9]{10})\)\s*$/u.exec(identity)?.[1];
}

/** A property list with Xcode's team prefix filled in, as codesign and launchd take it. */
export async function expandEntitlements(source, team, output, flag = "wx") {
  const plist = (await readFile(source, "utf8")).replaceAll("$(TeamIdentifierPrefix)", `${team}.`);
  if (plist.includes("$(")) throw new Error(`Unexpanded build setting in ${basename(source)}`);
  await writeFile(output, plist, { flag });
  return output;
}

/** Signing and notarization are explicit build operations; this never publishes an artifact. */
export async function distribute({
  app,
  architecture,
  identity,
  team,
  output,
  notaryProfile,
  keychain,
  run = execFileSync,
  platform = process.platform,
}) {
  if (platform !== "darwin") throw new Error("Sign and package the app on macOS");
  if (!identity || identity === "-")
    throw new Error("A Developer ID Application signing identity is required");
  app = resolve(app);
  output = resolve(output);
  if (!app.endsWith(".app") || !output.endsWith(".dmg"))
    throw new Error("Expected .app input and .dmg output");
  try {
    await lstat(output);
    throw new Error("DMG output must not already exist");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await assertReleaseApplication(app, run);
  team ??= teamOfIdentity(identity);
  if (!/^[A-Z0-9]{10}$/u.test(team ?? ""))
    throw new Error("Name the signing team, or sign with an identity that names it");
  const entries = await inventoryBundle(app, architecture);
  const exec = (command, args) => {
    if (keychain && command === "codesign" && args.includes("--sign"))
      args = ["--keychain", keychain, ...args];
    if (keychain && command === "xcrun" && args[0] === "notarytool")
      args = [...args, "--keychain", keychain];
    return run(command, args, { stdio: "inherit" });
  };
  const nodeEntitlements = fileURLToPath(new URL("./node-entitlements.plist", import.meta.url));
  const temporary = await mkdtemp(join(tmpdir(), "omnesis-desktop-package-"));
  try {
    const entitlements = new Map();
    for (const [bundle, file] of BUNDLE_ENTITLEMENTS)
      entitlements.set(
        bundle,
        await expandEntitlements(
          fileURLToPath(
            new URL(`../../desktop/src/Omnesis.Desktop.MacOS/${file}`, import.meta.url),
          ),
          team,
          join(temporary, file),
        ),
      );
    const sign = (path, bundle) => {
      const args = ["--force", "--options", "runtime", "--timestamp", "--sign", identity];
      if (entitlements.has(bundle)) args.push("--entitlements", entitlements.get(bundle));
      exec("codesign", [...args, path]);
    };
    // Sign nested code individually, deepest paths first. --deep is verification,
    // never a substitute for explicitly signing each native dependency.
    for (const entry of entries
      .filter((item) => item.architectures)
      .sort((a, b) => b.path.length - a.path.length)) {
      const args = ["--force", "--options", "runtime", "--timestamp", "--sign", identity];
      if (entry.path === "Contents/Resources/runtime/node")
        args.push("--entitlements", nodeEntitlements);
      const identifier = TOOL_IDENTIFIERS.get(basename(entry.path));
      if (identifier) args.push("--identifier", identifier);
      exec("codesign", [...args, join(app, entry.path)]);
    }
    for (const bundle of nestedCodeBundles(entries)) sign(join(app, bundle), bundle);
    // The capture agent's Mach service names the team this copy is signed for, which may not be
    // the team the build was made with; the outer signature then seals the job as written here.
    await mkdir(join(app, dirname(CAPTURE_AGENT_PLIST)), { recursive: true });
    await expandEntitlements(
      fileURLToPath(
        new URL(
          `../../desktop/src/Omnesis.Desktop.MacOS/LaunchAgents/${basename(CAPTURE_AGENT_PLIST)}`,
          import.meta.url,
        ),
      ),
      team,
      join(app, CAPTURE_AGENT_PLIST),
      "w",
    );
    // codesign changes Mach-O bytes, so the unsigned build inventory is stale.
    // Seal these updated runtime hashes inside the outer app signature.
    await refreshRuntimeInventory(join(app, "Contents/Resources/runtime"), architecture);
    sign(app, "");
    exec("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
    // Apple signatures can change native dependency bytes or vendor signature
    // trailers. Qualify the signed runtime, including offline encrypted DuckDB,
    // before making an installer; an unsigned build's smoke is insufficient.
    exec(process.execPath, [
      fileURLToPath(new URL("./smoke-runtime.mjs", import.meta.url)),
      "--runtime",
      join(app, "Contents/Resources/runtime"),
    ]);
    if (notaryProfile) {
      const zip = join(temporary, "Omnesis.zip");
      exec("ditto", ["-c", "-k", "--keepParent", app, zip]);
      exec("xcrun", ["notarytool", "submit", zip, "--keychain-profile", notaryProfile, "--wait"]);
      exec("xcrun", ["stapler", "staple", app]);
      exec("spctl", ["--assess", "--type", "execute", "--verbose=2", app]);
    }
    const volume = join(temporary, "volume");
    await cp(app, join(volume, "Omnesis.app"), { recursive: true, verbatimSymlinks: true });
    await symlink("/Applications", join(volume, "Applications"));
    await stageInstallerLayout(volume);
    // -ov is intentionally absent: no existing artifact is replaced.
    exec("hdiutil", [
      "create",
      "-volname",
      "Omnesis",
      "-srcfolder",
      volume,
      "-format",
      "UDZO",
      output,
    ]);
    if (notaryProfile) {
      exec("codesign", ["--timestamp", "--sign", identity, output]);
      exec("xcrun", [
        "notarytool",
        "submit",
        output,
        "--keychain-profile",
        notaryProfile,
        "--wait",
      ]);
      exec("xcrun", ["stapler", "staple", output]);
      exec("xcrun", ["stapler", "validate", output]);
    }
    await writeFile(`${output}.sha256`, `${await hashFile(output)}  ${basename(output)}\n`, {
      flag: "wx",
    });
    return { output, notarized: Boolean(notaryProfile) };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const options = parseArguments(process.argv.slice(2), {
    values: ["app", "arch", "identity", "team", "out", "notary-profile", "keychain"],
    required: ["app", "arch", "identity", "out"],
  });
  await distribute({
    app: options.get("app"),
    architecture: options.get("arch"),
    identity: options.get("identity"),
    team: options.get("team"),
    output: options.get("out"),
    notaryProfile: options.get("notary-profile"),
    keychain: options.get("keychain"),
  });
}
