// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { desktopRedirects } from "./desktop-downloads.mjs";

function release(version, preview = false) {
  const tag = (preview ? "desktop-preview-" : "v") + version;
  return {
    tag_name: tag,
    draft: false,
    prerelease: preview,
    assets: ["arm64", "x64"].map((arch) => {
      const name = `Omnesis-${version}-macos-${arch}.dmg`;
      return {
        name,
        state: "uploaded",
        size: 128,
        digest: "sha256:" + "b".repeat(64),
        browser_download_url: `https://github.com/omnesis-dev/Omnesis/releases/download/${tag}/${name}`,
      };
    }),
  };
}

test("unlisted Mac URLs start on a preview then advance together by numeric release version", () => {
  const preview = release("0.9.0", true);
  expect(desktopRedirects([])).toEqual([]);
  expect(desktopRedirects([preview])).toEqual([
    "/download/mac/arm64.dmg " + preview.assets[0].browser_download_url + " 302",
    "/download/mac/x64.dmg " + preview.assets[1].browser_download_url + " 302",
  ]);
  expect(desktopRedirects([release("0.10.0"), release("0.10.1", true)])).toEqual([]);
  expect(desktopRedirects([release("0.10.2")])).toEqual([]);
  const stable = release("0.11.0");
  for (const releases of [
    [stable, preview, release("0.9.1")],
    [preview, stable],
    [release("0.11.0", true), stable],
    [stable, release("0.11.0", true)],
  ])
    expect(desktopRedirects(releases)).toEqual(desktopRedirects([stable]));
  expect(desktopRedirects([stable])[0]).toContain("/v0.11.0/");
});

test("a draft, noncanonical tag, missing or unverified upload never displaces a complete pair", () => {
  const previous = release("0.9.0", true);
  for (const mutate of [
    (r) => (r.draft = true),
    (r) => (r.prerelease = true),
    (r) => (r.tag_name = "v1.0.0-beta"),
    (r) => r.assets.pop(),
    (r) => r.assets.push(r.assets[0]),
    (r) => (r.assets[0].state = "new"),
    (r) => (r.assets[1].digest = null),
    (r) => (r.assets[0].size = 0),
    (r) => (r.assets[0].browser_download_url = "https://example.com/app.dmg"),
  ]) {
    const candidate = release("1.0.0");
    mutate(candidate);
    expect(desktopRedirects([previous, candidate])).toEqual(desktopRedirects([previous]));
  }
});

test("the site refreshes from main after publication, with no triggering artifacts", () => {
  const site = parse(
    readFileSync(new URL("../../.github/workflows/site.yml", import.meta.url), "utf8"),
  );
  expect(site.on.workflow_run).toEqual({ workflows: ["release"], types: ["completed"] });
  const deploy = site.jobs.deploy;
  expect(deploy.if).toContain("workflow_run.conclusion == 'success'");
  expect(deploy.steps[0].with.ref).toBe("refs/heads/main");
  const install = deploy.steps.findIndex((s) =>
    s.run?.includes("npm ci --prefix scripts/site --ignore-scripts"),
  );
  const build = deploy.steps.findIndex((s) => s.run?.includes("node scripts/site/build.mjs"));
  expect(install).toBeGreaterThan(0);
  expect(build).toBeGreaterThan(install);
  expect(deploy.steps.some((s) => s.uses?.includes("download-artifact"))).toBe(false);
  expect(deploy.steps.at(-2).run).toContain("node scripts/site/desktop-downloads.mjs");
});
