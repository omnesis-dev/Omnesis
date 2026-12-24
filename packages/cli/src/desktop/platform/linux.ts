// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { posix } from "node:path";
import { desktopWording } from "./wording.js";
import type { DesktopPlatform } from "./types.js";

const SOCKET = "control.sock";
/** `sun_path` holds 108 bytes including its terminator. */
const SOCKET_PATH_LIMIT = 107;

/** The XDG specification ignores a relative value. */
function base(value: string | undefined, fallback: string): string {
  return value && posix.isAbsolute(value) ? posix.resolve(value) : fallback;
}

export const linuxDesktop: DesktopPlatform = {
  name: "linux",
  secretBackend: "secret-service",
  secretRecovery:
    "Omnesis keeps your library’s key in your login keyring, which is locked or missing. Unlock it, or create a keyring named Login in your passwords app, then try again.",
  codeOwner: "installer",
  supportName: "omnesis-desktop",
  offersLan: true,
  supportDirectory: (home, env) =>
    posix.join(base(env.XDG_DATA_HOME, posix.resolve(home, ".local", "share")), "omnesis-desktop"),
  settingsDirectory: (home, env) =>
    posix.join(base(env.XDG_CONFIG_HOME, posix.resolve(home, ".config")), "omnesis-desktop"),
  logDirectory: (home, env) =>
    posix.join(
      base(env.XDG_STATE_HOME, posix.resolve(home, ".local", "state")),
      "omnesis-desktop",
      "logs",
    ),
  controlEndpoint: (identity, env) => {
    const user = process.getuid?.() ?? "user";
    // A shell opened without a login session has no variable but shares the same directory.
    const session = `/run/user/${user}`;
    const runtime = base(env.XDG_RUNTIME_DIR, existsSync(session) ? session : "/tmp");
    const inside = posix.join(runtime, `omnesis-desktop-${user}-${identity}`);
    const directory =
      posix.join(inside, SOCKET).length <= SOCKET_PATH_LIMIT
        ? inside
        : posix.join("/tmp", posix.basename(inside));
    return { kind: "socket", directory, path: posix.join(directory, SOCKET) };
  },
  releaseArtifact: (version, architecture) => `Omnesis-${version}-linux-${architecture}.deb`,
  text: desktopWording([
    [/\b(?:your|this) Mac's Keychain\b/gu, "your login keyring"],
    [/\bthe (?:macOS|login) Keychain\b/gu, "your login keyring"],
    [/\bUnlock Keychain\b/gu, "Unlock your login keyring"],
    [/\b(from|in) Keychain\b/gu, "$1 your login keyring"],
    [/^Keychain\b/gu, "Your login keyring"],
    [/\bKeychain\b/gu, "keyring"],
  ]),
};
