// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Platform } from "../protocol/host.js";

/** Words that differ between operating systems, so screens read naturally on each. */
export interface Words {
  readonly thisComputer: string;
  /** At the start of a sentence. */
  readonly ThisComputer: string;
  /** In the title of a menu item. */
  readonly thisComputerTitle: string;
  readonly keyStore: string;
  readonly fileManager: string;
  readonly defaultLocation: string;
  /** How the owner removes the application itself. */
  readonly uninstallHint: string;
  /** Installs a downloaded installer by hand, where opening it may lead nowhere. */
  readonly installCommand?: (path: string) => string;
}

const words: { readonly [P in Platform]: Words } = {
  linux: {
    thisComputer: "this computer",
    ThisComputer: "This computer",
    thisComputerTitle: "This Computer",
    keyStore: "the login keyring",
    fileManager: "Files",
    defaultLocation: "Your home folder on this computer",
    uninstallHint: "Remove Omnesis in your software app.",
    installCommand: (path) => `sudo apt install '${path.replaceAll("'", `'\\''`)}'`,
  },
  windows: {
    thisComputer: "this PC",
    ThisComputer: "This PC",
    thisComputerTitle: "This PC",
    keyStore: "Windows Credential Manager",
    fileManager: "File Explorer",
    defaultLocation: "Your user folder on this PC",
    uninstallHint: "Uninstall Omnesis in Settings, under Apps.",
  },
};

export const wordsFor = (platform: Platform): Words => words[platform];
