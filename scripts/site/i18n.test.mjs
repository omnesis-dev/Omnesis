// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildSite, checkPageLinks } from "./build.mjs";
import { LANGUAGES } from "./i18n/languages.mjs";
import { CATALOG_DIR, localizeLink, localizePage, readCatalogs } from "./i18n/localize.mjs";
import { assertUniqueIds, messageId, translationProblems } from "./i18n/message.mjs";
import { pageMessages } from "./i18n/page.mjs";
import { assemble, checkChunks, extract, sourceMessages } from "./translate.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "site i18n test",
  GIT_AUTHOR_EMAIL: "maya@example.com",
  GIT_COMMITTER_NAME: "site i18n test",
  GIT_COMMITTER_EMAIL: "maya@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const italian = LANGUAGES.find((l) => l.dir === "it");

const catalogOf = (entries) =>
  Object.fromEntries(Object.entries(entries).map(([en, text]) => [messageId(en), text]));

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>Install Omnesis</title>
    <meta name="description" content="How to install." />
    <script>const tr = (s) => s; tr("Loading video");</script>
  </head>
  <body>
    <nav id="nav"><a class="nav-logo" href="/">MNESIS</a><div class="nav-right"></div></nav>
    <h2 id="run">Run it</h2>
    <p>
      Read <a class="x" href="setup#tls" title="Set it up">the <em>setup</em> page</a>, then run
      <code>omnesis status</code>.
    </p>
    <p>maya@example.com</p>
    <pre>omnesis status</pre>
    <div class="term"><div class="term-body"><p>Open this URL</p></div></div>
    <ul><li><span>Sources</span><span>Mail and notes</span></li></ul>
    <img src="demos/a.png" alt="A demo" />
    <a href="experimental#brain">Experimental</a>
  </body>
</html>`;

describe("segments", () => {
  it("keeps a sentence whole and leaves code, terminals and the logo out", () => {
    expect(pageMessages(PAGE)).toEqual([
      "How to install.",
      "Set it up",
      "A demo",
      "Install Omnesis",
      "Run it",
      "Read <a1>the <em2>setup</em2> page</a1>, then run <code3>omnesis status</code3>.",
      "Sources",
      "Mail and notes",
      "Experimental",
      "Loading video",
    ]);
  });

  it("refuses a translation that changes tags, code or placeholders", () => {
    const source = "Run <code1>omnesis status</code1> in {place} with <a2>Omnesis</a2>";
    const good = "Con <a2>Omnesis</a2>, in {place}, esegui <code1>omnesis status</code1>";
    expect(translationProblems(source, good)).toEqual([]);
    for (const bad of [
      good.replace("omnesis status<", "omnesis stato<"),
      good.replace("{place}", "{luogo}"),
      good.replace("<a2>Omnesis</a2>", "Omnesis"),
      good.replace("</a2>", ""),
      good.replace("Con ", 'Con <img src="x"> '),
      good.replace("<a2>Omnesis</a2>", "<a2></a2>"),
      "",
    ]) {
      expect(translationProblems(source, bad), bad).not.toEqual([]);
    }
  });
});

describe("segment ids", () => {
  it("refuses two segments with one id", () => {
    expect(() => assertUniqueIds(["Search", "Search"])).not.toThrow();
    expect(() => assertUniqueIds(["Search", "Install"], () => "s0")).toThrow(/share the id s0/);
  });
});

describe("localized pages", () => {
  const paths = new Set(["/", "/docs/", "/docs/install", "/docs/setup"]);
  const catalog = catalogOf({
    "Install Omnesis": "Installa Omnesis",
    "Set it up": 'Configura "tutto"',
    "Read <a1>the <em2>setup</em2> page</a1>, then run <code3>omnesis status</code3>.":
      "Esegui <code3>omnesis status</code3> dopo <a1>la pagina di <em2>configurazione</em2></a1> &amp; basta.",
    "Run it": "Avvia <b9>",
    "Loading video": "Carico il video",
  });
  const render = () =>
    localizePage(PAGE, {
      path: "/docs/install",
      language: italian,
      languages: [italian],
      paths,
      catalog,
    });

  it("translates what it can and keeps the English markup and the rest", () => {
    const page = render();
    expect(page).toContain('<html lang="it">');
    expect(page).toContain("<title>Installa Omnesis</title>");
    expect(page).toContain(
      'Esegui <code>omnesis status</code> dopo <a class="x" href="setup#tls" title="Configura &quot;tutto&quot;">la pagina di <em>configurazione</em></a> &amp; basta.',
    );
    // An invalid translation falls back to English.
    expect(page).toContain('<h2 id="run">Run it</h2>');
    expect(page).toContain("Mail and notes");
    expect(page).toContain('window.OMNESIS_HOME="/it/"');
    expect(page).toContain('"Loading video":"Carico il video"');
    expect(page).toContain('src="/docs/demos/a.png"');
    expect(page).toContain('href="/docs/experimental#brain"');
    expect(page).toContain('hreflang="en" href="https://omnesis.dev/docs/install"');
    expect(page).toContain('hreflang="it" href="https://omnesis.dev/it/docs/install"');
    expect(page).toContain('<details class="lang-switch">');
  });

  it("keeps links between translated pages in the language", () => {
    const from = (path) => (link) => localizeLink(link, { from: path, language: italian, paths });
    const docs = from("/docs/install");
    expect(docs("setup#tls")).toBe("setup#tls");
    expect(docs("./")).toBe("./");
    expect(docs("/")).toBe("/it/");
    expect(docs("/blog/")).toBe("/blog/");
    expect(docs("docs.css")).toBe("/docs/docs.css");
    expect(docs("https://example.com/x")).toBe("https://example.com/x");
    expect(docs("#top")).toBe("#top");
    const landing = from("/");
    expect(landing("/docs/install")).toBe("/it/docs/install");
    expect(landing("docs/install")).toBe("/it/docs/install");
    expect(landing("demos/a.mp4")).toBe("/demos/a.mp4");
  });
});

describe("the site build with catalogs", () => {
  let root;
  let repo;
  const git = (...args) => execFileSync("git", args, { cwd: repo, env: GIT_ENV, stdio: "pipe" });
  const write = (path, content) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  };
  const page = (title, body) =>
    `<!doctype html><html lang="en"><head><title>${title}</title></head><body>` +
    `<nav id="nav"><div class="nav-right"></div></nav>${body}<script src="docs.js"></script></body></html>`;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "site-i18n-"));
    repo = join(root, "repo");
    mkdirSync(repo);
    git("init", "-q", "-b", "main");
    write(
      "website/index.html",
      '<!doctype html><html lang="en"><head></head><body><p>Hello</p></body></html>',
    );
    write(
      "website/404.html",
      '<!doctype html><html lang="en"><head></head><body><a href="/docs/">Docs</a></body></html>',
    );
    write("website/sitemap.xml", '<?xml version="1.0"?><urlset>\n</urlset>\n');
    write("website/docs/docs.js", 'tr("On this page");');
    write("website/docs/docs.css", "");
    write(
      "website/docs/index.html",
      page("Overview", '<a href="experimental">Lab</a><p>Released words</p>'),
    );
    write("website/docs/experimental.html", page("Experimental", "<p>Lab</p>"));
    for (const name of ["install.sh", "install-prompt.md", "hardened-gateway.sh"])
      write(`website/${name}`, "\n");
    git("add", "-A");
    git("commit", "-q", "-m", "release");
    git("tag", "v1.0.0");
    write("website/docs/index.html", page("Overview", "<p>Newer words</p>"));
    git("commit", "-q", "-am", "edit");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const build = () => buildSite({ repo, out: "dist/site", tag: "v1.0.0", env: GIT_ENV });
  const built = (path) => readFileSync(join(repo, "dist/site", path), "utf8");

  it("publishes no language without a catalog", () => {
    build();
    expect(existsSync(join(repo, "dist/site/it"))).toBe(false);
    expect(built("docs/index.html")).not.toContain("hreflang");
  });

  it("generates the release docs in each language that has one", () => {
    write(
      `${CATALOG_DIR}/it.json`,
      JSON.stringify(catalogOf({ "Released words": "Parole pubblicate" })),
    );
    build();
    expect(built("it/docs/index.html")).toContain("Parole pubblicate");
    expect(built("it/docs/index.html")).toContain('href="/docs/experimental"');
    expect(built("it/docs/index.html")).toContain('src="/i18n/docs.js"');
    expect(existsSync(join(repo, "dist/site/it/docs/experimental.html"))).toBe(false);
    expect(existsSync(join(repo, "dist/site/it/404.html"))).toBe(true);
    expect(JSON.parse(built("it/docs/release.json")).release).toBe("1.0.0");
    expect(built("docs/index.html")).toContain('href="/it/docs/"');
    expect(built("docs-edge/index.html")).not.toContain("hreflang");
    expect(built("sitemap.xml")).toContain("<loc>https://omnesis.dev/it/docs/</loc>");
    expect(built("sitemap.xml")).not.toContain("404");
  });

  it("reports a broken link on a generated page", () => {
    write("dist/site/it/index.html", '<a href="/nowhere">x</a><!-- <a href="gone"> -->');
    expect(checkPageLinks(join(repo, "dist/site"), ["it/index.html"])).toEqual([
      'it/index.html: "/nowhere" has no target',
    ]);
  });

  it("extracts the released and current docs, then checks and assembles translations", () => {
    const chunks = join(root, "chunks");
    const files = extract({ repo, chunks, tag: "v1.0.0" });
    const english = Object.fromEntries(
      files.flatMap(({ file }) =>
        Object.entries(JSON.parse(readFileSync(join(chunks, "en", file), "utf8"))),
      ),
    );
    expect(Object.values(english)).toEqual(
      expect.arrayContaining(["Language", "On this page", "Released words", "Newer words"]),
    );
    expect(Object.values(english)).not.toContain("Experimental");
    mkdirSync(join(chunks, "it"));
    expect(checkChunks({ chunks, lang: "it" }).problems).not.toEqual([]);
    for (const { file } of files) {
      const source = JSON.parse(readFileSync(join(chunks, "en", file), "utf8"));
      writeFileSync(join(chunks, "it", file), JSON.stringify(source));
    }
    expect(assemble({ repo, chunks, lang: "it", tag: "v1.0.0" }).missing).toBe(0);
    expect(readCatalogs(repo).get("it")).toEqual(
      catalogOf(Object.fromEntries(Object.values(english).map((message) => [message, message]))),
    );
    expect(extract({ repo, chunks, tag: "v1.0.0" })).toEqual([]);
  });
});

describe("the committed website translations", () => {
  const catalogs = readCatalogs(REPO_ROOT);

  // Coverage is not required: a string without a translation shows in English.
  it("has a catalog for every language once it has any", () => {
    if (catalogs.size > 0) expect([...catalogs.keys()]).toEqual(LANGUAGES.map((l) => l.dir));
  });

  // Entries for segments only the release has are validated by the build.
  it("holds only translations that keep the English tags, code and placeholders", () => {
    const english = [...sourceMessages(REPO_ROOT, null).values()].flat();
    const problems = [...catalogs].flatMap(([lang, catalog]) =>
      english
        .filter((source) => Object.hasOwn(catalog, messageId(source)))
        .flatMap((source) =>
          translationProblems(source, catalog[messageId(source)]).map(
            (what) => `${lang}: ${source}: ${what}`,
          ),
        ),
    );
    expect(problems).toEqual([]);
  });

  it("extracts segments from every translated page of the checkout", () => {
    const groups = sourceMessages(REPO_ROOT, null);
    expect(groups.has("docs-experimental")).toBe(false);
    for (const group of ["chrome", "landing", "404", "docs-index", "docs-install"])
      expect(groups.get(group)?.length, group).toBeGreaterThan(0);
  });

  it("leaves alternates and the language switcher to the build", () => {
    for (const path of ["website/index.html", "website/docs/index.html", "website/sitemap.xml"]) {
      const source = readFileSync(join(REPO_ROOT, path), "utf8");
      expect(source, path).not.toMatch(/hreflang|omnesis\.dev\/it\//);
    }
  });
});
