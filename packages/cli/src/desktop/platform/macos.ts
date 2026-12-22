// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join, resolve } from "node:path";
import type { DesktopPlatform } from "./types.js";

export const macosDesktop: DesktopPlatform = {
  name: "macos",
  secretBackend: "macos-keychain",
  codeOwner: "application",
  supportName: "Omnesis Desktop",
  offersLan: true,
  supportDirectory: (home) => resolve(home, "Library", "Application Support", "Omnesis Desktop"),
  logDirectory: (home) => resolve(home, "Library", "Logs", "Omnesis Desktop"),
  settingsDirectory: (home) =>
    resolve(home, "Library", "Application Support", "Omnesis Desktop Settings"),
  // A short private directory avoids Darwin's small Unix-socket pathname limit.
  controlEndpoint: (identity) => {
    const directory = join("/tmp", `omnesis-desktop-${process.getuid?.() ?? "user"}-${identity}`);
    return { kind: "socket", directory, path: join(directory, "control.sock") };
  },
  releaseArtifact: (version, architecture) => `Omnesis-${version}-macos-${architecture}.dmg`,
  text: (message) => message,
};
