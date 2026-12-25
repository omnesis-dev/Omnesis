// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { OsSecretStoreBackend } from "@omnesis/core";

/**
 * Where a profile's background service listens for its app. A Unix socket lives in a private
 * directory of its own. A Windows pipe has a machine-wide name any account could claim first, so
 * the service picks a random one at each start and records it inside the private profile.
 */
export type DesktopControlEndpoint =
  { kind: "socket"; directory: string; path: string } | { kind: "recorded-pipe" };

/**
 * What differs between the systems the desktop runtime runs on. Builtins only: the profile is
 * selected through this module before any application dependency loads.
 */
export interface DesktopPlatform {
  readonly name: "macos" | "linux" | "windows";
  /** Never a file or passphrase fallback. */
  readonly secretBackend: OsSecretStoreBackend;
  /** What the owner does when that store is locked, where it can also be missing. */
  readonly secretRecovery?: string;
  /**
   * Who replaces application code. `application`: the app verifies, archives and swaps signed
   * bundles itself. `installer`: a package manager or installer owns one runtime folder, and the
   * background service moves to whatever it finds there.
   */
  readonly codeOwner: "application" | "installer";
  /** Whether a home library may announce its private listener on the local network. */
  readonly offersLan: boolean;
  /** Name of the folder `supportDirectory` returns. */
  readonly supportName: string;
  /** The app's folder in the user's per-application data directory; also the library's folder. */
  supportDirectory(home: string, env: NodeJS.ProcessEnv): string;
  logDirectory(home: string, env: NodeJS.ProcessEnv): string;
  /** The owner's choices about the app itself, which a move or removal of the library leaves alone. */
  settingsDirectory(home: string, env: NodeJS.ProcessEnv): string;
  controlEndpoint(identity: string, env: NodeJS.ProcessEnv): DesktopControlEndpoint;
  /** File name of the release installer for this system. */
  releaseArtifact(version: string, architecture: "arm64" | "x64"): string;
  /** A message written for a Mac, worded for this system. */
  text(message: string): string;
}
