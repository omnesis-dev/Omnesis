// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const technical = [
  "://",
  "/home/",
  "/tmp/",
  ":\\",
  "{",
  "}",
  "[",
  "]",
  "=",
  "`",
  "0x",
  "errno",
  "ECONN",
  "ENOENT",
  "EACCES",
  "exit code",
  "status code",
  "stack trace",
  ".js",
  ".ts",
  "undefined",
  "null",
  "Exception",
];

/** One short sentence written for people, with no codes, paths, addresses or programmer punctuation. */
export function isPlain(text: string): boolean {
  const sentence = text.trim();
  return (
    sentence.length >= 8 &&
    sentence.length <= 200 &&
    /^\p{Lu}[^\n]*[.…!?]$/u.test(sentence) &&
    !technical.some((mark) => sentence.includes(mark)) &&
    !/\(-?\d+\)|error -?\d+|\d{3,}/i.test(sentence)
  );
}

/** What the library's answer 507 means. Its own words there are figures and folders. */
const LIBRARY_FULL =
  "The computer that keeps your library doesn’t have enough free space. Free some space, then try again.";

/** The failure in its own words when they suit the owner, and in the page's words otherwise. */
export function failureText(
  error: unknown,
  otherwise = "Something didn’t work. Please try again.",
): string {
  const text = error instanceof Error ? error.message : String(error);
  if (isPlain(text)) return text.trim();
  const full = error instanceof Error && "status" in error && error.status === 507;
  return full ? LIBRARY_FULL : otherwise;
}
