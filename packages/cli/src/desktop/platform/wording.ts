// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Phrases replaced in order, so a specific one must come before the words it contains. */
export type DesktopPhrases = readonly (readonly [from: RegExp, to: string])[];

const computer: DesktopPhrases = [
  [/\bin Applications\b/gu, "installed here"],
  [/\bfrom the Applications folder\b/gu, "from its installer"],
  [/\bMac\b/gu, "computer"],
];

/** Rewords fixed messages only; a message never carries a name the person chose. */
export function desktopWording(secretStore: DesktopPhrases): (message: string) => string {
  const phrases = [...secretStore, ...computer];
  return (message) => phrases.reduce((text, [from, to]) => text.replace(from, to), message);
}
