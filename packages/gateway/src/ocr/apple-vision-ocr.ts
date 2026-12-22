// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Apple Vision OCR backend — uses the macOS Vision framework
 * (`VNRecognizeTextRequest`) via a tiny Swift helper run as a subprocess, the
 * same isolation pattern the auth subprocess uses. Free, on-device, fast, and
 * multi-language; the recommended backend when the gateway runs on macOS.
 *
 * Desktop ships the compiled helper. Headless installations use SwiftHelper
 * to build the same source on first use with the Command Line Tools.
 *
 * The subprocess runner is injectable so unit tests run without macOS.
 */

import { writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createLogger } from "@omnesis/core";
import { appleRuntimeProblem } from "../apple/native-runtimes.js";
import { bundledVisionHelper, SwiftHelper } from "../apple/swift-helper.js";
import { assertProcessCleanupConfirmed, processLauncher } from "../process-launcher/index.js";
import { HELPER_SWIFT_SOURCE } from "./apple-vision-helper.js";
import type { OcrCapability, OcrResult } from "@omnesis/core";

const log = createLogger("gateway:ocr:apple-vision");

const helper = new SwiftHelper("apple-vision", HELPER_SWIFT_SOURCE);

/** Run the helper on `imagePath` and return its stdout (recognized text). */
export type VisionHelperRunner = (
  imagePath: string,
  opts: { language?: string; timeoutMs: number; signal?: AbortSignal },
) => Promise<string>;

/** Why Apple Vision cannot run on this gateway, or null. An injected runner always can. */
export async function appleVisionProblem(runner?: VisionHelperRunner): Promise<string | null> {
  return runner ? null : appleRuntimeProblem("apple-vision");
}

const defaultRunner: VisionHelperRunner = async (imagePath, opts) => {
  const bin = bundledVisionHelper() ?? (await helper.path());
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
