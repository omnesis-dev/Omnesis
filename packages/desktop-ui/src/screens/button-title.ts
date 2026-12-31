// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const MINOR_WORDS = new Set(
  "a an the and or but to in on at for of with as by from into".split(" "),
);

/**
 * A source's own wording, which it writes in sentence case, as a button writes it: every word
 * starts with a capital except the small ones between the first and the last. The Mac app's
 * `asButtonTitle` follows the same rule.
 */
export const buttonTitle = (text: string): string =>
  text
    .split(" ")
    .map((word, index, words) =>
      index > 0 && index < words.length - 1 && MINOR_WORDS.has(word)
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
