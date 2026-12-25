// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { fileURLToPath } from "node:url";
import { linuxDesktop } from "./linux.js";
import { macosDesktop } from "./macos.js";
import { windowsDesktop } from "./windows.js";
import type { DesktopPlatform } from "./types.js";
export type { DesktopControlEndpoint, DesktopPlatform } from "./types.js";

export function desktopPlatformFor(platform: string): DesktopPlatform {
  switch (platform) {
    case "darwin":
      return macosDesktop;
    case "win32":
      return windowsDesktop;
    default:
      return linuxDesktop;
  }
}

/** Lets a test run one system's rules on another; see `selectedPlatform`. */
export const DESKTOP_PLATFORM_TEST_ENV = "OMNESIS_DESKTOP_TEST_PLATFORM";

/**
 * The system this process runs on. Only TypeScript source honours the test variable, a property
 * of the code's layout: compiled code, which is all an installed app has, never reads it.
 */
function selectedPlatform(): string {
  const source = /[/\\]src[/\\]desktop[/\\]platform[/\\]index\.ts$/u.test(
    fileURLToPath(import.meta.url),
  );
  return (source && process.env[DESKTOP_PLATFORM_TEST_ENV]) || process.platform;
}

const selected = selectedPlatform();
/** Present only while a test runs another system's rules; its children need the same choice. */
export const desktopPlatformTestEnvironment: Readonly<Record<string, string>> =
  selected === process.platform ? {} : { [DESKTOP_PLATFORM_TEST_ENV]: selected };
export const desktopPlatform: DesktopPlatform = desktopPlatformFor(selected);
export const desktopSecretBackend = desktopPlatform.secretBackend;
/** Words a fixed message, written for a Mac, for this system. */
export const desktopText = (message: string): string => desktopPlatform.text(message);
