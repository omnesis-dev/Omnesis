// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether a snippet says nothing the title does not: a document with no text
 * of its own is indexed as its title, after the name of its type.
 */
export function repeatsTitle(snippet, title, documentType) {
  const plain = (text) => text.toLowerCase().replace(/[#\s]+/g, " ").trim();
  if (!title) return false;
  const rest = plain(plain(snippet).replace(plain(title), ""));
  return rest === "" || rest === documentType.toLowerCase();
}
