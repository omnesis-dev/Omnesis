// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Counts interface text still written into the portal's `html` templates
// instead of going through `t()`: text between tags, and literal `title`,
// `placeholder`, `aria-label` and `alt` attributes. It reads only the
// templates' static parts, so code and `${…}` expressions never count.
//
// `hardcoded-text.test.ts` holds each file to the count recorded in
// `hardcoded-text-baseline.json`, which may only go down. After moving a
// file's strings into the catalogs, lower its entry with
// `node packages/gateway/portal/js/i18n/hardcoded-text.mjs --write`.

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const PORTAL_JS = join(HERE, "..");
export const BASELINE_PATH = join(HERE, "hardcoded-text-baseline.json");

const HOLE = "\u0001";

/**
 * Every html`…` template in a source file as one string, each `${…}`
 * replaced by a placeholder character; nested templates come out separately.
 */
export function templateStatics(source) {
  const templates = [];
  const scanTemplate = (start) => {
    // `start` is just past the opening backtick; returns the index past the closing one.
    let text = "";
    let i = start;
    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\") { text += source.slice(i, i + 2); i += 2; continue; }
      if (ch === "`") { i += 1; break; }
      if (ch === "$" && source[i + 1] === "{") {
        text += HOLE;
        i = scanExpression(i + 2);
        continue;
      }
      text += ch;
      i += 1;
    }
    templates.push(text);
    return i;
  };
  const scanExpression = (start) => {
    // Past the `${`; returns the index past the matching `}`.
    let depth = 1;
    let i = start;
    while (i < source.length && depth > 0) {
      const ch = source[i];
      if (ch === "\"" || ch === "'") { i = skipString(i, ch); continue; }
      if (ch === "`") {
        const tagged = /html\s*$/.test(source.slice(Math.max(0, i - 8), i));
        i = tagged ? scanTemplate(i + 1) : skipPlainTemplate(i + 1);
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      i += 1;
    }
    return i;
  };
  const skipString = (start, quote) => {
    let i = start + 1;
    while (i < source.length && source[i] !== quote && source[i] !== "\n") i += source[i] === "\\" ? 2 : 1;
    return i + 1;
  };
  const skipPlainTemplate = (start) => {
    let i = start;
    while (i < source.length && source[i] !== "`") {
      if (source[i] === "\\") { i += 2; continue; }
      if (source[i] === "$" && source[i + 1] === "{") { i = scanExpression(i + 2); continue; }
      i += 1;
    }
    return i + 1;
  };

  const opener = /\bhtml`/g;
  let match;
  while ((match = opener.exec(source))) {
    opener.lastIndex = scanTemplate(match.index + match[0].length);
  }
  return templates;
}

const WORD = /\p{L}{2,}/u;
const TAG = /<[^<>]*>/g;
const LITERAL_ATTRIBUTE = /\b(?:title|placeholder|aria-label|alt|label)="([^"\u0001]*)"/g;
const COMMENT = /<!--[\s\S]*?-->/g;
const RAW_TEXT = /<(style|script)\b[^>]*>[\s\S]*?<\/\1>/g;

/** How many hardcoded interface strings a source file's templates carry. */
export function countHardcodedText(source) {
  let count = 0;
  for (const template of templateStatics(source)) {
    const markup = template.replace(COMMENT, " ").replace(RAW_TEXT, " ");
    for (const tag of markup.match(TAG) ?? []) {
      for (const [, value] of tag.matchAll(LITERAL_ATTRIBUTE)) {
        if (WORD.test(value)) count += 1;
      }
    }
    for (const text of markup.split(TAG)) {
      if (WORD.test(text.replace(/&[a-z]+;/g, " "))) count += 1;
    }
  }
  return count;
}

function* portalSources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) yield* portalSources(file);
    else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) yield file;
  }
}

/**
 * A portal file's baseline key: its path relative to `root` with forward
 * slashes, so the baseline reads the same on every platform. `paths` is the
 * platform's path module (`node:path`, or `path.win32` in a test).
 */
export function baselineKey(file, root = PORTAL_JS, paths = path) {
  return paths.relative(root, file).split(paths.sep).join("/");
}

/** `{ relativePath: count }` for every portal module with hardcoded text, sorted by path. */
export function measurePortal() {
  const counts = {};
  for (const file of portalSources(PORTAL_JS)) {
    const count = countHardcodedText(readFileSync(file, "utf8"));
    if (count > 0) counts[baselineKey(file)] = count;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

export function readBaseline() {
  return JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const current = measurePortal();
  if (process.argv.includes("--write")) {
    writeFileSync(BASELINE_PATH, `${JSON.stringify(current, null, 2)}\n`);
  }
  const total = Object.values(current).reduce((a, b) => a + b, 0);
  process.stdout.write(`${total} hardcoded interface strings in ${Object.keys(current).length} portal files\n`);
}
