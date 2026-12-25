// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Trusted build code produces inert metadata; update inspection never runs a candidate.
 * `packages` is the folder of the runtime that holds `core` and `gateway`.
 */
export async function writeDesktopUpdateMetadata(
  runtime,
  architecture,
  productVersion,
  { packages = join(runtime, "packages") } = {},
) {
  if (!["arm64", "x64"].includes(architecture) || !/^\d+\.\d+\.\d+$/.test(productVersion))
    throw new Error("Invalid desktop build identity");
  const coreVersion = JSON.parse(
    await readFile(join(packages, "core/package.json"), "utf8"),
  ).version;
  const gatewayVersion = JSON.parse(
    await readFile(join(packages, "gateway/package.json"), "utf8"),
  ).version;
  if (coreVersion !== productVersion || gatewayVersion !== productVersion)
    throw new Error("Desktop update metadata requires lockstep product versions");
  // The gateway's own manifest, so the desktop metadata states exactly what the gateway reports.
  const { GATEWAY_COMPAT: compat } = await import(
    pathToFileURL(join(packages, "gateway/dist/compat.js")).href
  );
  const migrations = compat?.stores?.mainDb?.migrations;
  if (
    compat?.productVersion !== productVersion ||
    compat.stores.mainDb.policy !== "keyed-migrations" ||
    !Number.isSafeInteger(compat.stores.mainDb.version) ||
    compat.stores.mainDb.version < 1 ||
    !Number.isSafeInteger(migrations?.numberedHead) ||
    !Number.isSafeInteger(migrations?.count) ||
    (migrations.head !== null && typeof migrations.head !== "string")
  )
    throw new Error("Invalid embedded compatibility manifest");
  const metadata = {
    format: 1,
    handoffVersion: 2,
    bundleIdentifier: "dev.omnesis.desktop",
    productVersion,
    architecture,
    compat,
  };
  await writeFile(join(runtime, "desktop-update.json"), `${JSON.stringify(metadata, null, 2)}\n`, {
    flag: "wx",
  });
  return metadata;
}
