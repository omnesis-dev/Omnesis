// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, cp, mkdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { inventoryBundle } from "../desktop/native-inventory.mjs";
import { smokeRuntimeEnvironment } from "../desktop/smoke-runtime.mjs";

const execute = promisify(execFile);

/**
 * Only status is safe on a hosted Mac. Connecting an account requires a
 * Keychain and control of the trust store. The isolated account container
 * owns those boundaries for both directions of the sync test.
 */
export async function checkDesktopPeer(source, gateway, url, version) {
  const bytes = await readFile(join(source, "desktop-runtime.json"));
  const manifest = JSON.parse(bytes);
  assert.equal(manifest.productVersion, version);
  assert.equal(manifest.architecture, process.arch);
  assert.equal(manifest.runtimeLauncher, "runtime-exec");
  const home = await realpath(gateway.home);
  // The native launcher leases the parent directory before opening the payload.
  const cache = join(home, "runtime-cache");
  await mkdir(cache, { mode: 0o700 });
  const runtime = join(cache, createHash("sha256").update(bytes).digest("hex"));
  await cp(source, runtime, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    force: false,
    errorOnExist: true,
  });
  await chmod(runtime, 0o700);
  const inventory = (await inventoryBundle(runtime, process.arch)).filter(
    (entry) => entry.path !== "desktop-runtime.json",
  );
  assert(
    JSON.stringify(inventory) === JSON.stringify(manifest.inventory),
    "Desktop peer failed its native inventory check",
  );
  const command = execute(
    join(runtime, "runtime-exec"),
    ["--node", join(runtime, "packages/cli/dist/index.js"), "desktop", "bridge"],
    {
      cwd: runtime,
      timeout: 30_000,
      killSignal: "SIGKILL",
      maxBuffer: 65_536,
      env: {
        ...smokeRuntimeEnvironment(runtime, home),
        OMNESIS_CONFIG_DIR: await realpath(gateway.config),
        OMNESIS_GATEWAY_URL: url,
      },
    },
  );
  const { stdin, stdout } = command.child;
  stdin.on("error", () => {});
  stdout.on("data", (chunk) => {
    if (chunk.includes("\n") && !stdin.writableEnded) stdin.end();
  });
  stdin.write(JSON.stringify({ version: 1, id: "isolation", command: "status" }) + "\n");
  // Never echo a bridge response, command line or inherited credentials into CI.
  const result = await command.catch((error) => {
    const status = Number.isInteger(error.code) ? error.code : "unknown";
    throw new Error(
      `Desktop bridge launch failed (exit ${status}, killed ${Boolean(error.killed)})`,
    );
  });
  let response;
  try {
    response = JSON.parse(result.stdout);
  } catch {
    throw new Error("Desktop bridge did not return a single JSON status frame");
  }
  assert(
    response?.ok &&
      response.version === 1 &&
      response.id === "isolation" &&
      response.result?.phase === "welcome" &&
      !response.result.connection,
    "The bundled Desktop bridge must open unconfigured beside the running headless installation",
  );
}
