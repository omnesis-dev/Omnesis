// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which models that ship with macOS this gateway can run, and what stands in
 * the way of the others. The model picker offers them from this.
 */

import { release } from "node:os";
import { NATIVE_RUNTIME_NAMES } from "@omnesis/core";
import { bundledVisionAvailable, macosSdkVersion } from "./swift-helper.js";
import type { CapabilityRole, NativeRuntimeIssue, NativeRuntimeStatus } from "@omnesis/core";

/** First macOS, and first SDK, with the on-device `SpeechTranscriber`. */
const APPLE_SPEECH_MACOS = 26;

type AppleRuntime = "apple-vision" | "apple-speech";

/** The Mac facts availability depends on. Injectable so tests run anywhere. */
export interface MacEnvironment {
  /** Major macOS version, or null when the gateway does not run on macOS. */
  macosVersion(): number | null;
  /** Major macOS SDK version, or null without the command line tools. */
  sdkVersion(): Promise<number | null>;
  bundledVisionAvailable?(): Promise<boolean | null>;
}

export const hostMacEnvironment: MacEnvironment = {
  macosVersion() {
    if (process.platform !== "darwin") return null;
    // Darwin 25 is macOS 26; before that macOS was numbered Darwin minus 9.
    const darwin = Number.parseInt(release(), 10);
    return darwin >= 25 ? darwin + 1 : darwin - 9;
  },
  sdkVersion: macosSdkVersion,
  bundledVisionAvailable,
};

const REASONS: Record<NativeRuntimeIssue, (name: string) => string> = {
  "macos-too-old": (name) => `${name} needs macOS ${APPLE_SPEECH_MACOS} or later on the gateway.`,
  "tools-missing": (name) =>
    `${name} needs Apple's Command Line Tools on the gateway. Install them with \`xcode-select --install\`.`,
  "tools-too-old": (name) =>
    `${name} needs the Command Line Tools for macOS ${APPLE_SPEECH_MACOS} or later. Update them in System Settings → General → Software Update on the gateway.`,
};

function issueFor(
  runtime: AppleRuntime,
  macos: number,
  sdk: number | null,
): NativeRuntimeIssue | undefined {
  if (runtime === "apple-speech" && macos < APPLE_SPEECH_MACOS) return "macos-too-old";
  if (sdk === null) return "tools-missing";
  if (runtime === "apple-speech" && sdk < APPLE_SPEECH_MACOS) return "tools-too-old";
  return undefined;
}

function statusOf(
  id: AppleRuntime,
  role: CapabilityRole,
  issue: NativeRuntimeIssue | undefined,
): NativeRuntimeStatus {
  const name = NATIVE_RUNTIME_NAMES[id];
  return {
    id,
    role,
    name,
    available: issue === undefined,
    ...(issue ? { issue, reason: REASONS[issue](name) } : {}),
  };
}

/** Check the selected helper only. A bundled Vision never requires an SDK. */
async function visionStatus(
  environment: MacEnvironment,
  macos: number,
  sdkVersion: () => Promise<number | null>,
): Promise<NativeRuntimeStatus> {
  const bundled = await environment.bundledVisionAvailable?.();
  if (bundled == null)
    return statusOf("apple-vision", "ocr", issueFor("apple-vision", macos, await sdkVersion()));
  const ready = statusOf("apple-vision", "ocr", undefined);
  return bundled
    ? ready
    : {
        ...ready,
        available: false,
        reason: "The bundled Apple Vision helper could not start on this Mac.",
      };
}

/** Status of every Apple runtime, or an empty list off macOS. */
export async function appleRuntimes(
  environment: MacEnvironment = hostMacEnvironment,
): Promise<NativeRuntimeStatus[]> {
  const macos = environment.macosVersion();
  if (macos === null) return [];
  const sdk = await environment.sdkVersion();
  return [
    await visionStatus(environment, macos, async () => sdk),
    statusOf("apple-speech", "transcriber", issueFor("apple-speech", macos, sdk)),
  ];
}

/** Why `runtime` cannot run on this gateway, or null when it can. */
export async function appleRuntimeProblem(
  runtime: AppleRuntime,
  environment: MacEnvironment = hostMacEnvironment,
): Promise<string | null> {
  const macos = environment.macosVersion();
  if (macos === null) return `${NATIVE_RUNTIME_NAMES[runtime]} only runs on macOS.`;
  const status =
    runtime === "apple-vision"
      ? await visionStatus(environment, macos, () => environment.sdkVersion())
      : statusOf(
          "apple-speech",
          "transcriber",
          issueFor("apple-speech", macos, await environment.sdkVersion()),
        );
  return status.reason ?? null;
}
