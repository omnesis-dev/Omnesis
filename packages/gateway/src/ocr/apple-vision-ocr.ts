// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Apple Vision OCR backend — uses the macOS Vision framework
 * (`VNRecognizeTextRequest`) via a tiny Swift helper run as a subprocess, the
 * same isolation pattern the auth subprocess uses. Free, on-device, fast, and
 * multi-language; the recommended backend when the gateway runs on macOS.
 *
 * The helper is compiled on first use (see `apple/swift-helper.ts`). When the
 * gateway runs off macOS, or the Command Line Tools are absent, the backend
 * reports unavailable and images stay unread.
 *
 * The subprocess runner is injectable so unit tests run without macOS.
 */

import { writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createLogger } from "@omnesis/core";
import { appleRuntimeProblem } from "../apple/native-runtimes.js";
import { SwiftHelper } from "../apple/swift-helper.js";
import { processLauncher } from "../process-launcher/index.js";
import type { OcrCapability, OcrResult } from "@omnesis/core";

const log = createLogger("gateway:ocr:apple-vision");

/** Headless Vision OCR: read an image path (argv[1]), print recognized lines. */
const HELPER_SWIFT_SOURCE = `import Foundation
import Vision
import AppKit

/// Vision reads transparent pixels as black, which hides dark text: put the image on white.
func opaque(_ image: CGImage) -> CGImage {
  switch image.alphaInfo {
  case .none, .noneSkipFirst, .noneSkipLast: return image
  default: break
  }
  guard let page = CGContext(
    data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { return image }
  let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
  page.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  page.fill(bounds)
  page.draw(image, in: bounds)
  return page.makeImage() ?? image
}

guard CommandLine.arguments.count > 1 else { exit(2) }
let path = CommandLine.arguments[1]
guard let image = NSImage(contentsOfFile: path),
      let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(3) }
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
if CommandLine.arguments.count > 2 { request.recognitionLanguages = [CommandLine.arguments[2]] }
let handler = VNImageRequestHandler(cgImage: opaque(cg), options: [:])
do {
  try handler.perform([request])
  let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  print(lines.joined(separator: "\\n"))
} catch {
  FileHandle.standardError.write("vision error: \\(error)".data(using: .utf8)!)
  exit(4)
}
`;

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
  const bin = await helper.path();
  const args = [imagePath];
  if (opts.language) args.push(opts.language);
  const run = await processLauncher().run(bin, args, {
    timeoutMs: opts.timeoutMs,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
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
    await writeFile(imagePath, image);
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
