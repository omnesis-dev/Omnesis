// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Which files a note shows inside itself. */

import { posix } from "node:path";
import { resolveEffectiveMimeType } from "@omnesis/core";

/**
 * `![[file]]`, up to the `#` of a page or the `|` of an alias or size.
 * Obsidian allows no bracket in a link, and leaving them out keeps the match
 * linear on a line full of `![[`.
 */
const WIKI_EMBED = /!\[\[([^[\]\n|#]+)[^[\]\n]*\]\]/g;

/** `![alt](path "title")` or `![alt](<path with spaces> "title")`. */
const MARKDOWN_EMBED = /!\[[^[\]\n]*\]\([ \t]*(?:<([^<>\n]+)>|((?:[^\s()<>]|\([^\s()<>]*\))+))/g;

/** `https:`, `data:`, `file:` and the rest: an address, not a path in the vault. */
const HAS_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** The note's text without its code, where `![[…]]` is an example rather than an embed. */
function withoutCode(content: string): string {
  let fence: string | undefined;
  const kept: string[] = [];
  for (const line of content.split("\n")) {
    const marker = /^[\s>]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== undefined) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    kept.push(line.replace(/`+[^`]*`+/g, " "));
  }
  return kept.join("\n");
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    // A stray `%` in a file name that was never encoded.
    return path;
  }
}

/** The type of a file Omnesis may read, or undefined for a note and for a type it knows nothing of. */
export function embeddedFileType(path: string): string | undefined {
  const name = posix.basename(path);
  if (/\.(?:md|markdown)$/i.test(name)) return undefined;
  return resolveEffectiveMimeType(name, "") || undefined;
}

/**
 * The link of every file a note embeds, in order, once each and as written.
 * Embedded notes, pictures on the web and types Omnesis cannot read are left
 * out. `VaultFiles.resolve` says which file a link means.
 */
export function extractFileEmbeds(content: string): string[] {
  if (!content.includes("![")) return [];
  const text = withoutCode(content);
  const found: Array<{ at: number; link: string }> = [];
  for (const match of text.matchAll(WIKI_EMBED)) {
    // In a table the `|` before an alias is written `\|`.
    found.push({ at: match.index, link: match[1]!.replace(/\\$/, "").trim() });
  }
  for (const match of text.matchAll(MARKDOWN_EMBED)) {
    const target = (match[1] ?? match[2]!).trim();
    if (HAS_SCHEME.test(target)) continue;
    // `#` starts a page or heading; one that belongs to the name is encoded.
    found.push({ at: match.index, link: decodePath(target.split("#")[0]!) });
  }
  found.sort((a, b) => a.at - b.at);
  return [...new Set(found.map(({ link }) => link))].filter(
    (link) => !link.includes("\0") && embeddedFileType(link) !== undefined,
  );
}
