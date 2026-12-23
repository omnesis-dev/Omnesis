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

test("phone routes fan out to both agents and stay connected across layout changes", async ({
  page,
}) => {
  const diagram = page.locator("#agent-access .journeys");
  for (const width of [320, 390, 768, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const vertical = width < 941;
    await expect
      .poll(() =>
        diagram.evaluate((el) => {
          const mail = el.querySelector(".mail")!.getBoundingClientRect();
          const chats = el.querySelector(".chats")!.getBoundingClientRect();
          const wires = el.querySelector(".routes")!.getBoundingClientRect();
          const paths = [...el.querySelectorAll<SVGPathElement>(".routes path")];
          const targets = [...el.querySelectorAll(".filters .marks div")];
          const connected = targets.every((target) => {
            const box = target.getBoundingClientRect();
            return paths.some((path) => {
              if (path.dataset.record !== target.getAttribute("data-record")) return false;
              const tip = path.getPointAtLength(path.getTotalLength() - Math.hypot(5, 3));
              const x = tip.x + wires.left,
                y = tip.y + wires.top;
              return (
                (Math.abs(x - box.left + 4) < 1 && y > box.top && y < box.bottom) ||
                (Math.abs(y - box.top + 4) < 1 && x > box.left && x < box.right)
              );
            });
          });
          return [
            mail.top === chats.top,
            paths.length,
            targets.length,
            connected,
            document.documentElement.scrollWidth <= window.innerWidth,
          ];
        }),
      )
      .toEqual([vertical, 26, 12, true, true]);
  }
});
