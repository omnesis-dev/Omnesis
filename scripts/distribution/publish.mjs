// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Publish exactly the launcher attached to the completed GitHub Release.
// Its digest comes from the packaging job, independently of the download.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { inspectReleaseFile } from "../release/desktop-artifacts.mjs";
import { publishGraph } from "../release/publish-graph.mjs";
import { publicationPolicy } from "./npm.mjs";

export async function publishLauncher({ version, sha256, registry, tag }) {
  const tarball = resolve(`omnesis-omnesis-${version}.tgz`);
  if (
    !/^[0-9]+\.[0-9]+\.[0-9]+$/u.test(version) ||
    inspectReleaseFile(tarball, 1024 * 1024).sha256 !== sha256
  )
    throw new Error("Expected the exact launcher produced by this workflow");
  const pkg = JSON.parse(
    execFileSync("/usr/bin/tar", ["-xOzf", tarball, "package/package.json"], {
      env: { PATH: "/usr/bin:/bin" },
    }),
  );
  const targets = Object.keys(pkg.archives).sort();
  if (
    pkg.name !== "@omnesis/omnesis" ||
    pkg.version !== version ||
    targets.join(",") !== "darwin-arm64,darwin-x64,linux-arm64,linux-x64"
  )
    throw new Error("Incomplete launcher manifest");
  const policy = publicationPolicy(
    { publish: true, registry, tag, access: "public" },
    version,
    targets,
  );
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(tarball)).digest("base64");
  await publishGraph({
    ...policy,
    packages: [{ pkg }],
    stage: () => tarball,
    pack: () => ({ tarball, integrity }),
  });
}

if (import.meta.main) {
  if (process.env.OMNESIS_RELEASE_PUBLISH !== "1") throw new Error("npm publication is not armed");
  await publishLauncher({
    version: process.env.RELEASE_TAG?.slice(1),
    sha256: process.env.LAUNCHER_SHA256,
    registry: process.env.PACKAGE_REGISTRY,
    tag: process.env.NPM_DIST_TAG,
  });
}
