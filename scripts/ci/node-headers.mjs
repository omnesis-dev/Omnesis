// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Dependency installation imports this before workspace aliases exist, so it
// uses Node's own modules only.
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** Reject partial or different-version headers before any native install runs. */
export async function completeNodeHeaders(
  root,
  version,
  platform = process.platform,
  arch = process.arch,
) {
  try {
    for (const name of ["node.h", "node_api.h", "common.gypi", "config.gypi"]) {
      const text = (await readFile(join(root, "include", "node", name), "utf8")).trim();
      if (!text || (name.endsWith(".gypi") && !text.endsWith("}"))) return false;
    }
    const header = await readFile(join(root, "include", "node", "node_version.h"), "utf8");
    const parts = ["MAJOR", "MINOR", "PATCH"].map(
      (part) => new RegExp(`^#define\\s+NODE_${part}_VERSION\\s+(\\d+)`, "mu").exec(header)?.[1],
    );
    if (parts.join(".") !== version) return false;
    if (platform === "win32" && (await readFile(join(root, arch, "node.lib"))).length === 0)
      return false;
    return true;
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return false;
    throw error;
  }
}

/**
 * How many times `node-gyp install` runs. The headers come from nodejs.org,
 * and a download that ends early makes node-gyp exit partway through
 * extraction ("Completion callback never invoked!"), so a failed install is
 * retried from an empty directory before the caller gives up.
 */
export const HEADER_INSTALL_ATTEMPTS = 3;
/** The pause before installing the headers again. */
export const HEADER_INSTALL_RETRY_DELAY_MS = 5_000;

/**
 * Installs the headers of Node `version` for `arch` under `devdir` with
 * node-gyp and returns their root, `devdir/<version>`, once
 * `headersComplete` accepts them. On Windows, node-gyp given an explicit
 * nodedir links `$(Configuration)/node.lib`, so the import library is also
 * staged for Release and Debug. `run(args, options)` runs one Node
 * subprocess and resolves to its exit code.
 */
export async function installNodeHeaders({
  nodeGyp,
  devdir,
  version,
  platform,
  arch,
  run,
  options,
  headersComplete = completeNodeHeaders,
  retryDelayMs = HEADER_INSTALL_RETRY_DELAY_MS,
  report = (line) => process.stderr.write(`${line}\n`),
}) {
  const { signal } = options;
  const headers = join(devdir, version);
  // A thrown failure (a timeout, an abort, an unconfirmed cleanup) is not
  // retried: only an install that ended on its own leaves nothing still
  // writing into the directory that the next attempt starts from.
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    const code = await run(
      // Verbose logging names each file as the headers tarball is extracted, so
      // a slow or stalled extraction shows how far it got and when.
      [
        nodeGyp,
        "install",
        version,
        `--devdir=${devdir}`,
        `--arch=${arch}`,
        "--ensure",
        "--loglevel=verbose",
      ],
      options,
    );
    const outcome =
      code !== 0
        ? `exited with code ${code}`
        : (await headersComplete(headers, version, platform, arch))
          ? undefined
          : "left incomplete headers";
    if (outcome === undefined) break;
    report(`node-gyp install attempt ${attempt} of ${HEADER_INSTALL_ATTEMPTS} ${outcome}`);
    // `--ensure` accepts whatever an earlier attempt left behind, so every
    // attempt after a failure starts from an empty directory. Windows can keep
    // a file in use for a while after the process that opened it ended.
    await rm(devdir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    if (attempt >= HEADER_INSTALL_ATTEMPTS)
      throw new Error(
        `Could not prepare complete headers for the running Node version and architecture after ${HEADER_INSTALL_ATTEMPTS} attempts`,
      );
    if (retryDelayMs > 0) await delay(retryDelayMs, undefined, { signal });
  }
  if (platform === "win32")
    for (const configuration of ["Release", "Debug"]) {
      await mkdir(join(headers, configuration), { recursive: true });
      await copyFile(join(headers, arch, "node.lib"), join(headers, configuration, "node.lib"));
    }
  return headers;
}
