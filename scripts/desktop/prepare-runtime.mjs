#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { cpSync, chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assembleRuntime, checkHelperPolicy } from "../runtime/assemble-runtime.mjs";
import { NODE_RUNTIME } from "./node-runtime.mjs";
import { inventoryBundle, machoArchitectures } from "./native-inventory.mjs";
import { copyNodeTools } from "./runtime-assets.mjs";
import { buildDesktopAnalytics } from "./build-analytics.mjs";
import { stageDesktopAnalytics } from "./stage-analytics.mjs";
import { smokeRuntime } from "./smoke-runtime.mjs";
import { writeDesktopUpdateMetadata } from "./update-metadata.mjs";
import { parseArguments } from "./arguments.mjs";

/** Build and install on the target Mac; never install dependencies into the source checkout. */
export async function prepareRuntime({
  architecture = process.arch,
  output,
  cache,
  analyticsCache,
  runtimeExec,
  build = true,
  analyticsReceipt,
  tailscaleHelper = "required",
}) {
  checkHelperPolicy(tailscaleHelper);
  if (process.platform !== "darwin" || process.arch !== architecture)
    throw new Error("Prepare the desktop runtime on macOS with the target architecture");
  if (process.versions.node !== NODE_RUNTIME.version)
    throw new Error(`Build using pinned Node ${NODE_RUNTIME.version}`);
  if (!runtimeExec || !machoArchitectures(readFileSync(runtimeExec))?.includes(architecture))
    throw new Error("A native runtime-exec built for the target architecture is required");
  return assembleRuntime(
    { output, cache, build, tailscaleHelper },
    async ({ target, distribution, input, node, staged, tailscaleHelperPresent }) => {
      // The Mac app replaces the upstream analytics engine and guards every Node launch.
      await inventoryBundle(target, architecture);
      const analytics = await buildDesktopAnalytics({
        architecture,
        cache: analyticsCache ?? (cache ? join(resolve(cache), "analytics") : undefined),
      });
      await stageDesktopAnalytics({ target, architecture, build: analytics });
      cpSync(runtimeExec, join(target, "runtime-exec"));
      chmodSync(join(target, "runtime-exec"), 0o755);
      copyNodeTools(distribution, target);
      await writeDesktopUpdateMetadata(target, architecture, staged.productVersion);
      const inventory = await inventoryBundle(target, architecture);
      writeFileSync(
        join(target, "desktop-runtime.json"),
        `${JSON.stringify(
          {
            format: 1,
            architecture,
            nodeVersion: NODE_RUNTIME.version,
            codeUsageProtocol: 1,
            dataUsageProtocol: 1,
            processAuthorityProtocol: 3,
            runtimeLauncher: "runtime-exec",
            tailscaleHelper: tailscaleHelperPresent ? "present" : "absent",
            ...staged,
            inventory,
          },
          null,
          2,
        )}\n`,
      );
      // Native restore requires the sealed inventory and real runtime-exec/data-use owner.
      await smokeRuntime(target, {
        analyticsRestore: { input, upstreamNode: node, architecture, receipt: analyticsReceipt },
      });
    },
  );
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["out", "cache", "arch", "runtime-exec", "analytics-receipt", "analytics-cache"],
    booleans: ["no-build", "tailscale-helper-best-effort"],
    required: ["out", "cache", "runtime-exec"],
  });
  await prepareRuntime({
    output: args.get("out"),
    cache: args.get("cache"),
    analyticsCache: args.get("analytics-cache"),
    architecture: args.get("arch") ?? process.arch,
    runtimeExec: args.get("runtime-exec"),
    build: !args.has("no-build"),
    analyticsReceipt: args.get("analytics-receipt"),
    tailscaleHelper: args.has("tailscale-helper-best-effort") ? "best-effort" : "required",
  });
}
