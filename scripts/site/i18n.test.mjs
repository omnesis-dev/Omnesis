// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..", "..");

function readSiteFile(relPath) {
  const full = resolve(repoRoot, "website", relPath);
  expect(existsSync(full), `Missing website/${relPath}`).toBe(true);
  return readFileSync(full, "utf8");
}

describe("website i18n", () => {
  it("serves Italian landing and docs pages with lang=it and hreflang alternates", () => {
    const pairs = [
      {
        en: "index.html",
        it: "it/index.html",
        enUrl: "https://omnesis.dev/",
        itUrl: "https://omnesis.dev/it/",
      },
      {
        en: "docs/index.html",
        it: "it/docs/index.html",
        enUrl: "https://omnesis.dev/docs/",
        itUrl: "https://omnesis.dev/it/docs/",
      },
    ];

    for (const pair of pairs) {
      const enHtml = readSiteFile(pair.en);
      const itHtml = readSiteFile(pair.it);

      expect(enHtml).toContain(`hreflang="it"`);
      expect(enHtml).toContain(`href="${pair.itUrl}"`);
      expect(itHtml).toContain(`<html lang="it"`);
      expect(itHtml).toContain(`hreflang="en"`);
      expect(itHtml).toContain(`href="${pair.enUrl}"`);
      expect(itHtml).toContain(`hreflang="it"`);
      expect(itHtml).toContain(`href="${pair.itUrl}"`);
    }
  });

  it("lists Italian pages in sitemap.xml", () => {
    const sitemap = readSiteFile("sitemap.xml");
    expect(sitemap).toContain("https://omnesis.dev/it/");
    expect(sitemap).toContain("https://omnesis.dev/it/docs/");
  });
});
