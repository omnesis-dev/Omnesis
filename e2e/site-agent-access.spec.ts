// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  const landing = readFileSync("website/index.html", "utf8").replace(
    /<link rel="preconnect"[^>]+>/gu,
    "",
  );
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://site.invalid") return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: landing });
    if (["/agent-access.css", "/agent-access.js"].includes(url.pathname))
      return route.fulfill({ path: "website" + url.pathname });
    return route.abort();
  });
  await page.goto("https://site.invalid/#agent-access", { waitUntil: "domcontentloaded" });
});

test("an email stops at different gates and hovering never pins a route", async ({ page }) => {
  const section = page.locator("#agent-access");
  const email = section.getByText("Blood test results");
  await email.hover();
  await expect(section.getByRole("status")).toHaveText(
    "ChatGPT · Blocked by policy / Claude · Excluded by source filters",
  );
  await expect(section.locator(".routes .traced")).toHaveCount(3);
  await expect(section.locator(".endpoint.faded")).toHaveCount(2);
  await email.click();
  await page.mouse.move(0, 0);
  await expect(section.locator(".traced")).toHaveCount(0);
  await section.getByText("Flight confirmation").hover();
  await expect(section.locator(".routes .traced")).toHaveCount(6);
  await expect(section.locator(".endpoint.faded")).toHaveCount(0);
});

test.describe("small touch screens", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("a chat awaiting approval stops at the bell and clears on release", async ({ page }) => {
    const section = page.locator("#agent-access");
    const chat = section.getByText("I booked Studio 12");
    await chat.scrollIntoViewIfNeeded();
    await chat.dispatchEvent("pointerdown", { pointerType: "touch" });
    await expect(section.getByRole("status")).toBeInViewport();
    await expect(section.getByRole("status")).toContainText("Claude · Approval needed");
    await expect(section.locator(".traced .ask")).toHaveCount(1);
    await expect(section.locator(".endpoint.faded")).toHaveCount(2);
    await chat.dispatchEvent("pointerup", { pointerType: "touch" });
    await expect(section.locator(".traced")).toHaveCount(0);
    expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
});
