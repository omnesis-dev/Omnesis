// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const landing = readFileSync("website/index.html", "utf8").replace(
  /<link rel="preconnect"[^>]+>/gu,
  "",
);
const source = "curl -fsSL https://omnesis.dev/install.sh | sh";
const commands = {
  source: [source, "/docs/install"],
  docker: [source + " -s -- --docker", "/docs/install#docker"],
  npm: ["npm install -g @omnesis/omnesis && omnesis setup", "/docs/install#packages"],
  apt: ["sudo apt install omnesis && omnesis setup", "/docs/install#apt"],
  brew: [
    "brew install --formula omnesis-dev/tap/omnesis && omnesis setup",
    "/docs/install#packages",
  ],
  cask: ["brew install --cask omnesis-dev/tap/omnesis", "/docs/apps#mac"],
} as const;

for (const { width, packages } of [
  { width: 390, packages: "npm,apt,brew,cask" },
  { width: 390, packages: "" },
  { width: 1280, packages: "npm,apt,brew,cask" },
  { width: 1280, packages: "" },
]) {
  test(`installation choices and clipboard follow published packages (${packages || "none"}) at ${width}px`, async ({
    page,
  }) => {
    await page.route("**/*", (route) => route.abort());
    await page.setViewportSize({ width, height: 840 });
    await page.setContent(landing.replace('data-packages=""', `data-packages="${packages}"`), {
      waitUntil: "domcontentloaded",
    });
    await page.evaluate(() => {
      // Capture exactly what the click would send to the clipboard without
      // requiring browser permissions or changing the host clipboard.
      Object.defineProperty(window, "isSecureContext", { value: true });
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: (text: string) => {
            document.documentElement.dataset.copied = text;
            return Promise.resolve();
          },
        },
      });
    });
    await page.getByRole("tab", { name: "Manual" }).click();
    const select = page.getByRole("combobox", { name: "Install with" });
    await expect(select.locator("option")).toHaveCount(packages ? 6 : 2);
    for (const [method, [command, guide]] of Object.entries(commands)) {
      if (!packages && method !== "source" && method !== "docker") continue;
      await select.selectOption(method);
      await expect(page.locator("#install-pane-manual .install-text")).toHaveText(command);
      await expect(page.locator("#install-guide")).toHaveAttribute("href", guide);
      await page.getByRole("button", { name: "Copy the install command" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-copied", command);
      expect(
        await page.locator("#install").evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
  });
}
