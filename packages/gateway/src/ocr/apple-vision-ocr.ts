// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Apple Vision OCR backend — uses the macOS Vision framework
 * (`VNRecognizeTextRequest`) via a tiny Swift helper run as a subprocess, the
 * same isolation pattern the auth subprocess uses. Free, on-device, fast, and
 * multi-language; the recommended backend when the gateway runs on macOS.
 *
 * Desktop ships the compiled helper. Headless installations need the Swift
 * toolchain to compile the same source to a cached binary on first use.
 *
 * The subprocess runner is injectable so unit tests run without macOS.
 */

import { existsSync } from "node:fs";
import { writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createLogger, runsInManagedRuntime } from "@omnesis/core";
import { assertProcessCleanupConfirmed, processLauncher } from "../process-launcher/index.js";
import { HELPER_SWIFT_SOURCE } from "./apple-vision-helper.js";
import type { OcrCapability, OcrResult } from "@omnesis/core";

const log = createLogger("gateway:ocr:apple-vision");

// The desktop package ships this helper next to the compiled OCR module.
// Never launch the Swift toolchain in a managed runtime: on a consumer Mac
// even a version probe can open a developer-tools installation prompt.
const BUNDLED_HELPER = fileURLToPath(new URL("./apple-vision-ocr", import.meta.url));
const CACHE_DIR = join(tmpdir(), "omnesis-ocr");
const HELPER_BIN = join(CACHE_DIR, "apple-vision-ocr");
/** A first compile of the helper takes tens of seconds; a hung compiler is killed. */
const COMPILE_TIMEOUT_MS = 5 * 60_000;

/** Run the helper on `imagePath` and return its stdout (recognized text). */
export type VisionHelperRunner = (
  imagePath: string,
  opts: { language?: string; timeoutMs: number; signal?: AbortSignal },
) => Promise<string>;

async function commandPresent(cmd: string, args: string[]): Promise<boolean> {
  const run = await processLauncher().run(cmd, args, { timeoutMs: 5_000, captureStdout: false });
  assertProcessCleanupConfirmed(run);
  return !run.failure && run.exitCode === 0;
}

/** Whether the bundled helper or the Swift toolchain is usable. Injected runner ⇒ true. */
export async function appleVisionAvailable(runner?: VisionHelperRunner): Promise<boolean> {
  if (runner) return true;
  if (process.platform !== "darwin") return false;
  if (runsInManagedRuntime()) return commandPresent(BUNDLED_HELPER, ["--check"]);
  return commandPresent("swiftc", ["--version"]);
}

let compilePromise: Promise<string> | null = null;

/** Compile the helper once (cached on disk + in-process) and return its path. */
function ensureHelperCompiled(): Promise<string> {
  if (existsSync(HELPER_BIN)) return Promise.resolve(HELPER_BIN);
  if (compilePromise) return compilePromise;
  compilePromise = (async () => {
    await mkdir(CACHE_DIR, { recursive: true });
    const src = join(CACHE_DIR, "apple-vision-ocr.swift");
    await writeFile(src, HELPER_SWIFT_SOURCE);
    const build = await processLauncher().run("swiftc", ["-O", "-o", HELPER_BIN, src], {
      timeoutMs: COMPILE_TIMEOUT_MS,
      captureStdout: false,
    });
    if (build.failure === "spawn")
      throw new Error(`swiftc failed to start: ${build.failureMessage}`);
    if (build.failure === "timeout")
      throw new Error(`swiftc timed out after ${COMPILE_TIMEOUT_MS}ms`);
    if (build.exitCode !== 0)
      throw new Error(`swiftc exited ${build.exitCode}: ${build.stderr.trim().slice(0, 500)}`);
    log.info("Compiled the Apple Vision OCR helper");
    return HELPER_BIN;
  })().catch((e) => {
    // Allow a later retry rather than caching the failure forever.
    compilePromise = null;
    throw e;
  });
  return compilePromise;
}

const defaultRunner: VisionHelperRunner = async (imagePath, opts) => {
  const bin = runsInManagedRuntime() ? BUNDLED_HELPER : await ensureHelperCompiled();
  const args = [imagePath];
  if (opts.language) args.push(opts.language);
  const run = await processLauncher().run(bin, args, {
    timeoutMs: opts.timeoutMs,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  assertProcessCleanupConfirmed(run);
  if (run.failure === "timeout")
    throw new Error(`apple-vision helper timed out after ${opts.timeoutMs}ms`);
  if (run.failure === "aborted")
    throw new Error("apple-vision helper stopped: the caller stopped waiting");
  if (run.failure) throw new Error(`apple-vision helper failed to start: ${run.failureMessage}`);
  if (run.exitCode !== 0)
    throw new Error(
      `apple-vision helper exited ${run.exitCode}: ${run.stderr.trim().slice(0, 300)}`,
    );
  return Buffer.from(run.stdout).toString("utf-8");
};

export interface AppleVisionOcrOptions {
  /** Injectable for tests; defaults to compiling + spawning the Swift helper. */
  runHelper?: VisionHelperRunner;
  timeoutMs?: number;
}

export class AppleVisionOcr implements OcrCapability {
  readonly name = "apple-vision-ocr";
  readonly modelId = "apple-vision";
  private readonly runHelper: VisionHelperRunner;
  private readonly timeoutMs: number;

  constructor(opts: AppleVisionOcrOptions = {}) {
    this.runHelper = opts.runHelper ?? defaultRunner;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  async recognize(
    image: Uint8Array,
    _mimeType: string,
    opts?: { language?: string; signal?: AbortSignal },
  ): Promise<OcrResult> {
    // The helper reads the image from a path, so spill the bytes to a temp file
    // for the call and remove it afterwards.
    const imagePath = join(tmpdir(), `omnesis-ocr-${randomUUID()}`);
    await writeFile(imagePath, image, { mode: 0o600, flag: "wx" });
    try {
      const text = (
        await this.runHelper(imagePath, {
          language: opts?.language,
          timeoutMs: this.timeoutMs,
          signal: opts?.signal,
        })
      ).trim();
      log.debug(`Apple Vision OCR: ${image.byteLength} bytes → ${text.length} chars`);
      return { text, language: opts?.language };
    } finally {
      await rm(imagePath, { force: true }).catch(() => {});
    }
  }

  async dispose(): Promise<void> {}
}
