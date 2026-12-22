// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The translator workflow of the website (see docs/i18n.md):
 *
 *   node scripts/site/translate.mjs extract  --chunks <dir> [--all]
 *   node scripts/site/translate.mjs check    --chunks <dir> <lang>…
 *   node scripts/site/translate.mjs assemble --chunks <dir> [<lang>…]
 *
 * `extract` writes the English strings that some language still lacks as
 * `<dir>/en/*.json`, translators write the same files under `<dir>/<lang>/`,
 * `check` validates them and `assemble` merges them into the catalogs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LANGUAGES, UNTRANSLATED_DOCS } from "./i18n/languages.mjs";
import { CATALOG_DIR, readCatalogs, SWITCHER_LABEL } from "./i18n/localize.mjs";
import { assertUniqueIds, messageId, translationProblems } from "./i18n/message.mjs";
import { pageMessages, scriptStrings } from "./i18n/page.mjs";
import { resolveNewestStableTag } from "./stable-tag.mjs";
import { isEntryScript } from "../lib/is-entry-script.mjs";

const CHUNK_BYTES = 12_000;

/**
 * Every English string the translated pages can show, by the page it first
 * appears on. The docs are read both as checked out and as they are at
 * `tag`, the release the live docs are built from.
 */
export function sourceMessages(repo, tag) {
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const read = (path) => readFileSync(join(repo, path), "utf8");
  const seen = new Set();
  const groups = new Map();
  const add = (group, messages) => {
    for (const message of messages) {
      if (seen.has(message)) continue;
      seen.add(message);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(message);
    }
  };
  add("chrome", [SWITCHER_LABEL, ...scriptStrings(read("website/docs/docs.js"))]);
  add("landing", pageMessages(read("website/index.html")));
  add("404", pageMessages(read("website/404.html")));

  const translated = (path) =>
    path.endsWith(".html") && !UNTRANSLATED_DOCS.includes(basename(path));
  const current = readdirSync(join(repo, "website/docs"))
    .map((f) => `website/docs/${f}`)
    .filter(translated);
  const released = tag
    ? git("ls-tree", "-r", "--name-only", `refs/tags/${tag}`, "--", "website/docs")
        .split("\n")
        .filter(translated)
    : [];
  for (const path of [...new Set([...released, ...current])].sort()) {
    const group = `docs-${basename(path, ".html")}`;
    if (released.includes(path)) add(group, pageMessages(git("show", `refs/tags/${tag}:${path}`)));
    if (current.includes(path)) add(group, pageMessages(read(path)));
  }
  assertUniqueIds(seen);
  return groups;
}

const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const size = (value) => Buffer.byteLength(JSON.stringify(value, null, 2));

/** Writes `<chunks>/en`, one or more files per page, each about 12 KB at most. */
export function extract({ repo, chunks, tag, all = false }) {
  const catalogs = [...readCatalogs(repo).values()];
  const missing = (message) =>
    all || catalogs.length === 0 || catalogs.some((c) => !Object.hasOwn(c, messageId(message)));
  const dir = join(chunks, "en");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const files = [];
  let chunk = {};
  let name = [];
  const flush = () => {
    if (Object.keys(chunk).length === 0) return;
    const file = `${String(files.length + 1).padStart(3, "0")}-${name[0]}.json`;
    writeJson(join(dir, file), chunk);
    files.push({ file, bytes: size(chunk), strings: Object.keys(chunk).length });
    chunk = {};
    name = [];
  };
  for (const [group, messages] of sourceMessages(repo, tag)) {
    for (const message of messages.filter(missing)) {
      const id = messageId(message);
      if (size({ ...chunk, [id]: message }) > CHUNK_BYTES) flush();
      chunk[id] = message;
      if (!name.includes(group)) name.push(group);
    }
    // A new page starts a new file unless the current one is still small.
    if (size(chunk) > CHUNK_BYTES / 2) flush();
  }
  flush();
  return files;
}

/** The translations of one language's chunks, and what is wrong with them. */
export function checkChunks({ chunks, lang }) {
  const english = join(chunks, "en");
  const problems = [];
  const translations = [];
  for (const file of readdirSync(english)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const source = readJson(join(english, file));
    const path = join(chunks, lang, file);
    if (!existsSync(path)) {
      problems.push(`${lang}/${file}: missing`);
      continue;
    }
    let target;
    try {
      target = readJson(path);
    } catch (error) {
      problems.push(`${lang}/${file}: not JSON (${error.message})`);
      continue;
    }
    for (const [id, message] of Object.entries(source)) {
      if (!Object.hasOwn(target, id)) {
        problems.push(`${lang}/${file}: ${id} is missing`);
        continue;
      }
      const found = translationProblems(message, target[id]);
      for (const what of found) problems.push(`${lang}/${file}: ${id}: ${what}`);
      if (found.length === 0) translations.push([message, target[id]]);
    }
    for (const id of Object.keys(target)) {
      if (!Object.hasOwn(source, id))
        problems.push(`${lang}/${file}: ${id} is not in the English chunk`);
    }
  }
  return { problems, translations };
}

/**
 * Merges a language's chunks into its catalog, keeping only strings the pages
 * still use, in page order. Refuses when the chunks have problems.
 */
export function assemble({ repo, chunks, lang, tag }) {
  const { problems, translations } = checkChunks({ chunks, lang });
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const path = join(repo, CATALOG_DIR, `${lang}.json`);
  const catalog = new Map(Object.entries(existsSync(path) ? readJson(path) : {}));
  for (const [message, translation] of translations) catalog.set(messageId(message), translation);
  const messages = [...sourceMessages(repo, tag).values()].flat();
  const kept = messages.map(messageId).filter((id) => catalog.has(id));
  mkdirSync(join(repo, CATALOG_DIR), { recursive: true });
  writeJson(path, Object.fromEntries(kept.map((id) => [id, catalog.get(id)])));
  return { translated: kept.length, missing: messages.length - kept.length };
}

function main(argv) {
  const repo = resolve(fileURLToPath(import.meta.url), "../../..");
  const [command, ...rest] = argv;
  const at = rest.indexOf("--chunks");
  if (at < 0 || !rest[at + 1]) throw new Error("--chunks <dir> is required");
  const chunks = resolve(rest[at + 1]);
  const flags = rest.filter((a, i) => i !== at && i !== at + 1);
  let langs = flags.filter((a) => !a.startsWith("--"));
  const unknown = langs.filter((l) => !LANGUAGES.some((known) => known.dir === l));
  if (unknown.length > 0) throw new Error(`Unknown language ${unknown.join(", ")}`);

  if (command === "extract") {
    const tag = resolveNewestStableTag(repo, process.env);
    const files = extract({ repo, chunks, tag, all: flags.includes("--all") });
    const total = (key) => files.reduce((sum, f) => sum + f[key], 0);
    console.log(
      `${files.length} chunks, ${total("strings")} strings, ${total("bytes")} bytes in ${join(chunks, "en")} (docs from ${tag} and the checkout)`,
    );
  } else if (command === "check") {
    if (langs.length === 0) throw new Error("check needs a language");
    for (const lang of langs) {
      const { problems, translations } = checkChunks({ chunks, lang });
      console.log(
        problems.length > 0
          ? `${problems.join("\n")}\n${lang}: ${problems.length} problems`
          : `${lang}: ${translations.length} strings OK`,
      );
      if (problems.length > 0) process.exitCode = 1;
    }
  } else if (command === "assemble") {
    if (langs.length === 0)
      langs = LANGUAGES.map((l) => l.dir).filter((l) => existsSync(join(chunks, l)));
    const tag = resolveNewestStableTag(repo, process.env);
    for (const lang of langs) {
      const result = assemble({ repo, chunks, lang, tag });
      console.log(`${lang}: ${result.translated} strings, ${result.missing} still English`);
    }
  } else {
    throw new Error("Usage: translate.mjs extract|check|assemble --chunks <dir> [<lang>…]");
  }
}

if (isEntryScript(import.meta.url)) main(process.argv.slice(2));
