// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { win32 } from "node:path";
import { desktopWording } from "./wording.js";
import type { DesktopPlatform } from "./types.js";

/** Windows matches variable names without case; a copied environment does not. */
function localAppData(home: string, env: NodeJS.ProcessEnv): string {
  const name = Object.keys(env).find((key) => key.toUpperCase() === "LOCALAPPDATA");
  const value = name === undefined ? undefined : env[name];
  return value && win32.isAbsolute(value)
    ? win32.resolve(value)
    : win32.resolve(home, "AppData", "Local");
}

export const windowsDesktop: DesktopPlatform = {
  name: "windows",
  secretBackend: "windows-credential-manager",
  supportName: "Omnesis Desktop",
  codeOwner: "installer",
  // Listening beyond loopback asks the owner about Windows Firewall, which the installer settles.
  offersLan: false,
  supportDirectory: (home, env) => win32.join(localAppData(home, env), "Omnesis Desktop"),
  logDirectory: (home, env) => win32.join(localAppData(home, env), "Omnesis Desktop Logs"),
  settingsDirectory: (home, env) => win32.join(localAppData(home, env), "Omnesis Desktop Settings"),
  controlEndpoint: () => ({ kind: "recorded-pipe" }),
  releaseArtifact: (version, architecture) => `Omnesis-${version}-windows-${architecture}.exe`,
  // The store opens with the Windows session, so there is no separate lock to open.
  text: desktopWording([
    [/\bUnlock (?:your|this) Mac's Keychain\b/gu, "Sign in to Windows again"],
    [/\bUnlock (?:the macOS |the login )?Keychain\b/gu, "Sign in to Windows again"],
    [/\bUnlock your Mac\b/gu, "Sign in to Windows again"],
    [/\bunlock this Mac\b/gu, "sign in to Windows again"],
    [/\b(?:your|this) Mac's Keychain\b/gu, "Windows Credential Manager"],
    [/\b(?:the macOS |the login )?Keychain\b/gu, "Windows Credential Manager"],
    [/\b(this|This|your|Your) Mac\b/gu, "$1 PC"],
  ]),
};
