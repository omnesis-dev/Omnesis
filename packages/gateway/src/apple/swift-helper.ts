// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Small Swift programs that reach macOS frameworks from the gateway. The
 * source ships inside the gateway and is compiled once with the Mac's own
 * `swiftc`, so there is no build step and no native npm dependency. Each
 * program runs as a subprocess: a crash in a framework cannot take the
 * gateway down.
 */

import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLogger, runsInManagedRuntime } from "@omnesis/core";
import { assertProcessCleanupConfirmed, processLauncher } from "../process-launcher/index.js";

const log = createLogger("gateway:apple");

/** A first compile takes tens of seconds; a hung compiler is killed. */
const COMPILE_TIMEOUT_MS = 5 * 60_000;
const PROBE_TIMEOUT_MS = 5_000;

/** Desktop builds Vision alongside its gateway. Headless gateways compile on demand. */
export function bundledVisionHelper(): string | null {
  return runsInManagedRuntime()
    ? fileURLToPath(new URL("../ocr/apple-vision-ocr", import.meta.url))
    : null;
}

/** null means the gateway uses the host toolchain instead. */
export async function bundledVisionAvailable(): Promise<boolean | null> {
  const helper = bundledVisionHelper();
  if (!helper) return null;
  const run = await processLauncher().run(helper, ["--check"], {
    timeoutMs: PROBE_TIMEOUT_MS,
    captureStdout: false,
  });
  assertProcessCleanupConfirmed(run);
  return !run.failure && run.exitCode === 0;
}

/** Major version of the macOS SDK, or null without the command line tools. */
export async function macosSdkVersion(): Promise<number | null> {
  // `xcode-select -p` comes first because on a Mac without the tools, running
  // `swiftc` or `xcrun` opens an install dialog on its screen.
  const selected = await processLauncher().run("/usr/bin/xcode-select", ["-p"], {
    timeoutMs: PROBE_TIMEOUT_MS,
    captureStdout: false,
  });
  if (selected.failure || selected.exitCode !== 0) return null;
  const sdk = await processLauncher().run(
    "/usr/bin/xcrun",
    ["--sdk", "macosx", "--show-sdk-version"],
    { timeoutMs: PROBE_TIMEOUT_MS },
  );
  if (sdk.failure || sdk.exitCode !== 0) return null;
  const major = Number.parseInt(new TextDecoder().decode(sdk.stdout), 10);
  return Number.isFinite(major) ? major : null;
}

export class SwiftHelper {
  private compiling: Promise<string> | null = null;
  private readonly directory: string;
  private readonly binary: string;

  constructor(
    private readonly name: string,
    private readonly source: string,
  ) {
    // Named after its source, so an updated gateway never runs an old build.
    const digest = createHash("sha256").update(source).digest("hex").slice(0, 16);
    this.directory = join(tmpdir(), "omnesis-swift-helpers");
    this.binary = join(this.directory, `${name}-${digest}`);
  }

  /** Path of the compiled program, building it on first use. */
  path(): Promise<string> {
    if (existsSync(this.binary)) return Promise.resolve(this.binary);
    this.compiling ??= this.compile().finally(() => {
      this.compiling = null;
    });
    return this.compiling;
  }

  private async compile(): Promise<string> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const attempt = `${this.binary}-${randomUUID()}`;
    const sourcePath = `${attempt}.swift`;
    try {
      await writeFile(sourcePath, this.source, { mode: 0o600 });
      const build = await processLauncher().run("swiftc", ["-O", "-o", attempt, sourcePath], {
        timeoutMs: COMPILE_TIMEOUT_MS,
        captureStdout: false,
      });
      assertProcessCleanupConfirmed(build);
      if (build.failure === "spawn")
        throw new Error(`swiftc failed to start: ${build.failureMessage}`);
      if (build.failure === "timeout")
        throw new Error(`swiftc timed out after ${COMPILE_TIMEOUT_MS}ms`);
      if (build.exitCode !== 0)
        throw new Error(`swiftc exited ${build.exitCode}: ${build.stderr.trim().slice(0, 500)}`);
      await rename(attempt, this.binary);
    } finally {
      await Promise.all([sourcePath, attempt].map((path) => rm(path, { force: true })));
    }
    log.info(`Compiled the ${this.name} helper`);
    return this.binary;
  }
}
