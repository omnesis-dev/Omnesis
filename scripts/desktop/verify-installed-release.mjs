// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { verifyDesktopArtifact } from "../release/desktop-artifacts.mjs";
import { assertReleaseApplication } from "./release-application.mjs";
import { releaseToolEnvironment } from "./release-build.mjs";
import { smokeRuntime } from "./smoke-runtime.mjs";

function invoke(tool, args, options) {
  return execFileSync(tool, args, {
    env: releaseToolEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 180_000,
    ...options,
  });
}

/** Exercise the bytes delivered on the DMG, never the pre-packaging build directory. */
export async function verifyInstalledRelease(
  { root, version, sha, team, architecture },
  run = invoke,
  smoke = smokeRuntime,
) {
  if (!/^[A-Z0-9]{10}$/u.test(team ?? "")) throw new Error("Missing release team");
  const { path: image } = verifyDesktopArtifact(
    join(root, "desktop-artifacts"),
    { version, sha },
    architecture,
  );
  const requirement = `anchor apple generic and certificate leaf[subject.OU] = "${team}"`;
  run("/usr/bin/codesign", ["--verify", "--strict", `-R=${requirement}`, image]);
  run("/usr/bin/xcrun", ["stapler", "validate", image]);
  run("/usr/sbin/spctl", [
    "--assess",
    "--type",
    "open",
    "--context",
    "context:primary-signature",
    image,
  ]);

  const scratch = await mkdtemp(join(root, "installed-release-"));
  const volume = join(scratch, "volume");
  const source = join(volume, "Omnesis.app");
  const app = join(scratch, "Applications", "Omnesis.app");
  await mkdir(join(scratch, "Applications"));
  // Keep the mount outside any recursive cleanup path, even on a partial attach.
  run("/usr/bin/hdiutil", [
    "attach",
    "-readonly",
    "-nobrowse",
    "-noautoopen",
    "-mountpoint",
    volume,
    image,
  ]);
  try {
    if (!(await lstat(source)).isDirectory()) throw new Error("Missing installer application");
    run("/usr/bin/ditto", [source, app]);
  } finally {
    run("/usr/bin/hdiutil", ["detach", volume]);
  }
  try {
    run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    run("/usr/bin/codesign", [
      "--verify",
      `-R=${requirement} and identifier "dev.omnesis.desktop"`,
      app,
    ]);
    run("/usr/bin/xcrun", ["stapler", "validate", app]);
    run("/usr/sbin/spctl", ["--assess", "--type", "execute", app]);
    await assertReleaseApplication(app, run);
    for (const binary of [
      "Contents/MacOS/Omnesis",
      "Contents/Library/LoginItems/OmnesisBackground.app/Contents/MacOS/OmnesisBackground",
    ]) {
      run("/usr/bin/lipo", [
        join(app, binary),
        "-verify_arch",
        architecture === "x64" ? "x86_64" : "arm64",
      ]);
    }
    const bundleVersion = run("/usr/bin/plutil", [
      "-extract",
      "CFBundleShortVersionString",
      "raw",
      join(app, "Contents/Info.plist"),
    ]);
    const runtime = join(app, "Contents/Resources/runtime");
    const manifest = JSON.parse(await readFile(join(runtime, "desktop-runtime.json"), "utf8"));
    if (
      String(bundleVersion).trim() !== version ||
      manifest.productVersion !== version ||
      manifest.architecture !== architecture
    )
      throw new Error("Installed app does not match its release version or architecture");
    await smoke(runtime);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.platform !== "darwin" || process.arch !== process.env.DESKTOP_ARCH)
    throw new Error("Qualify the signed installer on its native Mac architecture");
  await verifyInstalledRelease({
    root: await realpath(process.env.RUNNER_TEMP),
    version: process.env.RELEASE_TAG?.replace(/^v/u, ""),
    sha: process.env.RELEASE_SHA,
    team: process.env.OMNESIS_DESKTOP_TEAM_ID,
    architecture: process.arch,
  });
}
