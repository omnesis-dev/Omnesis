// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Generates the translated pages of a built site tree from its English pages
 * and the catalogs, and gives each English page that has translations its
 * language switcher and alternates. A string without a usable translation stays
 * English, so editing an English page never breaks the build.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { parse, serialize } from "parse5";
import { ENGLISH, LANGUAGES, SITE_ORIGIN, UNTRANSLATED_DOCS } from "./languages.mjs";
import {
  assertUniqueIds,
  decodeText,
  escapeText,
  messageId,
  parseMessage,
  translationProblems,
} from "./message.mjs";
import {
  applyTranslations,
  attribute,
  elements,
  hasClass,
  readPage,
  scriptStrings,
} from "./page.mjs";

export const CATALOG_DIR = "scripts/site/i18n/catalogs";
const STYLESHEET = "/i18n/site.css";
const SCRIPT = "/i18n/docs.js";
/** The one string the switcher itself shows. */
export const SWITCHER_LABEL = "Language";

/** The translated pages: site-relative files and the URL path each serves. */
export function translatedPages(siteDir) {
  const docs = existsSync(join(siteDir, "docs"))
    ? readdirSync(join(siteDir, "docs"))
        .filter((f) => f.endsWith(".html") && !UNTRANSLATED_DOCS.includes(f))
        .sort()
    : [];
  return ["index.html", "404.html", ...docs.map((f) => `docs/${f}`)]
    .filter((file) => existsSync(join(siteDir, file)))
    .map((file) => ({
      file,
      path: `/${file.replace(/\.html$/, "").replace(/(^|\/)index$/, "$1")}`,
      // The error page is served in place of any URL, so it has no address of its own.
      indexed: file !== "404.html",
    }));
}

/** The catalogs present in the checkout, by language directory. */
export function readCatalogs(repo) {
  return new Map(
    LANGUAGES.map((language) => [language.dir, join(repo, CATALOG_DIR, `${language.dir}.json`)])
      .filter(([, path]) => existsSync(path))
      .map(([dir, path]) => [dir, JSON.parse(readFileSync(path, "utf8"))]),
  );
}

const localePath = (language, path) => (language === ENGLISH ? path : `/${language.dir}${path}`);
const isAlternate = (el) =>
  attribute(el, "rel") === "alternate" && attribute(el, "hreflang") !== undefined;

function alternates(path, languages) {
  return [ENGLISH, ...languages]
    .map((l) => [l.tag, localePath(l, path)])
    .concat([["x-default", path]])
    .map(([tag, p]) => `<link rel="alternate" hreflang="${tag}" href="${SITE_ORIGIN}${p}" />`)
    .join("\n    ");
}

function switcher(path, current, languages, label) {
  const items = [ENGLISH, ...languages]
    .map(
      (l) =>
        `<li><a href="${localePath(l, path)}" hreflang="${l.tag}" lang="${l.tag}"` +
        `${l === current ? ' aria-current="true"' : ""}>${l.name}</a></li>`,
    )
    .join("");
  return (
    '<details class="lang-switch"><summary>' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/></svg>' +
    `<span class="lang-label">${escapeText(label)}</span> <span>${current.dir.toUpperCase()}</span>` +
    `</summary><ul>${items}</ul></details>`
  );
}

/**
 * Adds the alternates, the stylesheet and the switcher to `html` at the places
 * the parser reports, leaving every other byte of the page as it was.
 */
export function addLanguageChrome(html, { path, current, languages, label }) {
  const document = parse(html, { sourceCodeLocationInfo: true });
  const edits = [];
  for (const el of elements(document)) {
    const location = el.sourceCodeLocation;
    if (el.tagName === "head" && location?.endTag) {
      const at = location.endTag.startOffset;
      const links = `${alternates(path, languages)}\n    <link rel="stylesheet" href="${STYLESHEET}" />`;
      edits.push([at, at, `${links}\n  `]);
    } else if (hasClass(el, "nav-right") && location?.endTag) {
      const at = location.endTag.startOffset;
      edits.push([at, at, switcher(path, current, languages, label)]);
    } else if (el.tagName === "link" && isAlternate(el) && location) {
      // A page from an older release may name its own alternates.
      edits.push([location.startOffset, location.endOffset, ""]);
    }
  }
  return edits
    .sort((a, b) => b[0] - a[0])
    .reduce((page, [start, end, text]) => page.slice(0, start) + text + page.slice(end), html);
}

/**
 * Where a link on the English page at `from` points on its translation: a
 * translated page stays inside the language, anything else is addressed from
 * the root so it keeps resolving from under the language directory.
 */
export function localizeLink(link, { from, language, paths }) {
  if (!link || /^(?:#|\?|[a-z][a-z0-9+.-]*:|\/\/)/i.test(link)) return link;
  const url = new URL(link, `${SITE_ORIGIN}${from}`);
  const path = url.pathname.replace(/\.html$/, "").replace(/\/index$/, "/");
  const rest = `${url.pathname}${url.search}${url.hash}`;
  if (!paths.has(path)) return rest;
  const relative = !link.startsWith("/");
  if (relative && posix.dirname(`${from}_`) === posix.dirname(`${path}_`)) return link;
  return `/${language.dir}${rest}`;
}

const runtimeTable = (strings, translated) =>
  Object.fromEntries(
    strings
      .map((s) => [s, translated(s)])
      .filter(([, value]) => value !== undefined)
      .map(([s, value]) => [s, decodeText(value)]),
  );

/**
 * One page in one language. `shared` lists the strings the chrome script looks
 * up; `problems` collects translations that had to be left in English.
 */
export function localizePage(html, options) {
  const { path, language, languages, paths, catalog, shared = [], indexed = true } = options;
  const translated = (message) => {
    const id = messageId(message);
    const value = Object.hasOwn(catalog, id) ? catalog[id] : undefined;
    if (value === undefined) return undefined;
    return translationProblems(message, value).length === 0 ? value : undefined;
  };
  const { document, slots, runtime } = readPage(html);
  assertUniqueIds([...slots.map((slot) => slot.message), ...shared, ...runtime]);
  applyTranslations(slots, translated, parseMessage);

  const url = `${SITE_ORIGIN}${localePath(language, path)}`;
  const removed = [];
  let head;
  for (const el of elements(document)) {
    if (el.tagName === "head") head = el;
    if (el.tagName === "html") el.attrs.find((a) => a.name === "lang").value = language.tag;
    if (el.tagName === "link" && isAlternate(el)) {
      removed.push(el);
      continue;
    }
    for (const attr of el.attrs) {
      if (
        (attr.name === "href" && attribute(el, "rel") === "canonical") ||
        (attr.name === "content" && attribute(el, "property") === "og:url")
      ) {
        attr.value = url;
      } else if (
        el.tagName === "script" &&
        attr.name === "src" &&
        /(^|\/)docs\.js$/.test(attr.value)
      ) {
        attr.value = SCRIPT;
      } else if (["href", "src", "poster", "xlink:href"].includes(attr.name)) {
        attr.value = localizeLink(attr.value, { from: path, language, paths });
      } else if (attr.name === "srcset") {
        attr.value = attr.value
          .split(",")
          .map((candidate) => {
            const [link, ...descriptor] = candidate.trim().split(/\s+/);
            return [localizeLink(link, { from: path, language, paths }), ...descriptor].join(" ");
          })
          .join(", ");
      }
    }
  }
  for (const el of removed)
    el.parentNode.childNodes.splice(el.parentNode.childNodes.indexOf(el), 1);

  if (head) {
    const table = runtimeTable([...shared, ...runtime], translated);
    const source =
      `window.OMNESIS_HOME=${JSON.stringify(`/${language.dir}/`)};` +
      `window.OMNESIS_I18N=${JSON.stringify(table).replace(/</g, "\\u003c")};`;
    // Ahead of every other script in the head, so each finds the table.
    const script = {
      nodeName: "script",
      tagName: "script",
      attrs: [],
      namespaceURI: head.namespaceURI,
      parentNode: head,
    };
    script.childNodes = [{ nodeName: "#text", value: source, parentNode: script }];
    const first = head.childNodes.findIndex((n) => n.tagName === "script");
    head.childNodes.splice(first < 0 ? head.childNodes.length : first, 0, script);
  }

  const page = serialize(document);
  if (!indexed) {
    return page.replace("</head>", `<link rel="stylesheet" href="${STYLESHEET}" />\n  </head>`);
  }
  return addLanguageChrome(page, {
    path,
    current: language,
    languages,
    label: translated(SWITCHER_LABEL) ?? SWITCHER_LABEL,
  });
}

const write = (path, content) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

/**
 * Writes every language that has a catalog into `siteDir` and returns the files
 * written. `repo` provides the catalogs and the chrome script: translated pages
 * run the checkout's docs.js, which looks its strings up, whichever release the
 * docs themselves come from.
 */
export function localizeSite({ repo, siteDir, release, log = () => {} }) {
  const catalogs = readCatalogs(repo);
  const languages = LANGUAGES.filter((language) => catalogs.has(language.dir));
  if (languages.length === 0) return [];

  const pages = translatedPages(siteDir);
  const paths = new Set(pages.filter((p) => p.indexed).map((p) => p.path));
  const chrome = readFileSync(join(repo, "website/docs/docs.js"), "utf8");
  write(join(siteDir, SCRIPT), chrome);
  copyFileSync(join(import.meta.dirname, "site.css"), join(siteDir, STYLESHEET));

  const written = [];
  for (const page of pages) {
    const english = readFileSync(join(siteDir, page.file), "utf8");
    for (const language of languages) {
      const file = `${language.dir}/${page.file}`;
      write(
        join(siteDir, file),
        localizePage(english, {
          ...page,
          language,
          languages,
          paths,
          catalog: catalogs.get(language.dir),
          shared: scriptStrings(chrome),
        }),
      );
      written.push(file);
    }
    if (page.indexed) {
      write(
        join(siteDir, page.file),
        addLanguageChrome(english, {
          path: page.path,
          current: ENGLISH,
          languages,
          label: SWITCHER_LABEL,
        }),
      );
    }
  }
  for (const language of languages) {
    write(join(siteDir, language.dir, "docs/release.json"), `${JSON.stringify(release)}\n`);
  }

  const sitemap = join(siteDir, "sitemap.xml");
  if (existsSync(sitemap)) {
    const entries = languages
      .flatMap((l) =>
        [...paths].map((p) => `  <url><loc>${SITE_ORIGIN}/${l.dir}${p}</loc></url>\n`),
      )
      .join("");
    writeFileSync(
      sitemap,
      readFileSync(sitemap, "utf8").replace("</urlset>", `${entries}</urlset>`),
    );
  }
  log(`Translated ${pages.length} pages into ${languages.map((l) => l.dir).join(", ")}`);
  return written;
}
