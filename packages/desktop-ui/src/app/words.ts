// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Platform } from "../protocol/host.js";

/** Words that differ between operating systems, so screens read naturally on each. */
export interface Words {
  readonly thisComputer: string;
  /** At the start of a sentence. */
  readonly ThisComputer: string;
  readonly keyStore: string;
  readonly fileManager: string;
  readonly defaultLocation: string;
}

const words: { readonly [P in Platform]: Words } = {
  linux: {
    thisComputer: "this computer",
    ThisComputer: "This computer",
    keyStore: "the login keyring",
    fileManager: "Files",
    defaultLocation: "Your home folder on this computer",
  },
  windows: {
    thisComputer: "this PC",
    ThisComputer: "This PC",
    keyStore: "Windows Credential Manager",
    fileManager: "File Explorer",
    defaultLocation: "Your user folder on this PC",
  },
};

export const wordsFor = (platform: Platform): Words => words[platform];
