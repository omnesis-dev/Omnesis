// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The collector and the substrate it feeds are drawn on both the landing page
 * and the Brain page, from one template in render-arch-substrate.mjs. Editing
 * the template without re-rendering would leave the two pages disagreeing
 * about the same diagram, which is exactly the drift the generator exists to
 * prevent — so the pages are asserted to match what it would emit today:
 *
 *   node scripts/render-arch-substrate.mjs
 */

import { expect, test } from "vitest";
import { SOURCE_ICONS, TARGETS, renderFile, renderPillIcons } from "./render-arch-substrate.mjs";

const EXPECTED_SOURCE_ICONS = [
  ["gmail", "gmail"],
  ["outlook email", "outlook email"],
  ["imap email", "imap email"],
  ["maildir", "maildir"],
  ["whatsapp", "whatsapp"],
  ["apple imessage", "apple imessage"],
  ["telegram", "telegram"],
  ["slack", "slack"],
  ["discord", "discord"],
  ["quo", "quo"],
  ["beeper", "beeper"],
  ["instagram", "instagram"],
  ["messenger", "messenger"],
  ["linkedin", "linkedin"],
  ["x", "x"],
  ["apple notes", "apple notes"],
  ["apple reminders", "apple reminders"],
  ["notion", "notion"],
  ["obsidian", "obsidian"],
  ["things 3", "things 3"],
  ["granola", "granola"],
  ["plaud", "plaud"],
  ["pi sessions", "pi sessions"],
  ["claude code sessions", "claude code sessions"],
  ["codex sessions", "codex sessions"],
  ["antigravity sessions", "antigravity sessions"],
  ["github", "github"],
  ["google calendar", "google calendar"],
  ["outlook calendar", "outlook calendar"],
  ["apple calendar", "apple calendar"],
  ["google contacts", "google contacts"],
  ["apple contacts", "apple contacts"],
  ["google drive", "google drive"],
  ["onedrive", "onedrive"],
  ["local files", "local files"],
  ["paperless-ngx", "paperless-ngx"],
  ["chrome bookmarks", "chrome bookmarks"],
  ["browser history", "browser history"],
  ["web pages", "web pages"],
  ["apple health", "apple health"],
  ["health connect", "health connect"],
  ["photos & screenshots", "photos & screenshots"],
  ["immich", "immich"],
  ["activity segments", "activity segments"],
  ["location visits", "location visits"],
  ["app usage", "app usage"],
  ["call log", "call log"],
  ["apple voicemail", "apple voicemail"],
  ["screen time", "screen time"],
  ["strava", "strava"],
  ["coinbase", "coinbase"],
  ["enable banking", "enable banking"],
  ["lunch flow", "lunch flow"],
  ["plaid", "plaid"],
  ["omnesis chat", "omnesis chat"],
  ["openclaw", "openclaw (via plugin)"],
  ["hermes", "hermes (via plugin)"],
];

test.each(TARGETS)("%s carries a freshly rendered arch-substrate block", async (target) => {
  const { before, after } = await renderFile(target);
  expect(before).toBe(after);
});

test("both pages label the shared substrate box for their own audience", async () => {
  const labels = await Promise.all(
    TARGETS.map(async (target) => {
      const { before } = await renderFile(target);
      return before.match(/<!-- arch-substrate:start (.+?) -->/)[1];
    }),
  );
  // The landing page names the component, the Brain page names what it holds.
  expect(labels).toEqual(["Gateway", "Context substrate"]);
});

test("the collector grid renders every source family with an accessible native tooltip", async () => {
  const actualCatalog = SOURCE_ICONS.map(({ label, tooltip = label }) => [
    label.toLowerCase(),
    tooltip.toLowerCase(),
  ]);
  expect(actualCatalog).toEqual(EXPECTED_SOURCE_ICONS);
  expect(new Set(SOURCE_ICONS.map(({ label }) => label)).size).toBe(SOURCE_ICONS.length);
  const expectedTooltips = EXPECTED_SOURCE_ICONS.map(([, tooltip]) => tooltip);

  for (const target of TARGETS) {
    const { before } = await renderFile(target);
    const grid = before.match(/<div class="src-grid">([\s\S]*?)<\/div>/)?.[1];
    expect(grid).toBeDefined();

    const titles = [...grid.matchAll(/ title="([^"]+)"/g)].map((match) => match[1]);
    const altLabels = [...grid.matchAll(/ alt="([^"]+)"/g)].map((match) => match[1]);
    expect(titles.map((title) => title.toLowerCase())).toEqual(
      expectedTooltips.map((tooltip) => tooltip.replaceAll("&", "&amp;")),
    );
    expect(altLabels).toEqual(titles);
  }
});

test("every source pill on the landing page shows an icon", async () => {
  const { before } = await renderFile("website/index.html");
  const pills = [...before.matchAll(/<span class="data-tag[^"]*"[^>]*>([\s\S]*?)<\/span\s*>/g)];
  expect(pills.length).toBeGreaterThan(50);
  const bare = pills.filter(([html]) => !html.includes("data-icon=")).map(([, text]) => text);
  expect(bare).toEqual(["+ more networks", "+ everything above"]);
});

test("filling pill icons is repeatable and rejects an unknown source", () => {
  const pill = '<span class="data-tag" data-icon="Gmail|Slack">Mail</span>';
  const once = renderPillIcons(pill, "page.html");
  expect(once.match(/<img /g)).toHaveLength(2);
  expect(renderPillIcons(once, "page.html")).toBe(once);
  // Prettier breaks the tags of a long line apart.
  const wrapped = once.replaceAll("picture>", "picture\n  >");
  expect(renderPillIcons(wrapped, "page.html")).toBe(once);
  expect(() => renderPillIcons(pill.replace("Slack", "Nope"), "page.html")).toThrow(
    'page.html: no icon named "Nope"',
  );
});
