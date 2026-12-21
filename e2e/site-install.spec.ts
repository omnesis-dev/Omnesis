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
} as const;

for (const { width, packages } of [
  { width: 390, packages: "npm,apt,brew" },
  { width: 390, packages: "" },
  { width: 1280, packages: "npm,apt,brew" },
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
    await expect(select.locator("option")).toHaveCount(packages ? 5 : 2);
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

for (const [ua, preferred, fallback] of [
  ["Macintosh; Intel Mac OS X", "brew", "npm"],
  ["Macintosh; ARM Mac OS X", "brew", "npm"],
  ["X11; Ubuntu; Linux x86_64", "apt", "npm"],
  ["X11; Debian; Linux aarch64", "apt", "npm"],
  ["X11; Linux x86_64", "npm", "apt"],
  ["X11; Fedora; Linux x86_64", "npm", "apt"],
] as const) {
  test(`manual install on ${ua}`, async ({ page }) => {
    await page.route("**/*", (route) => route.abort());
    await page.evaluate((ua) => Object.defineProperty(navigator, "userAgent", { value: ua }), ua);
    await page.setContent(landing.replace('data-packages=""', 'data-packages="apt,brew,npm"'), {
      waitUntil: "domcontentloaded",
    });
    await page.getByRole("tab", { name: "Manual" }).click();
    const select = page.locator("#install-method");
    await expect(select).toHaveValue(preferred);
    await expect(select.locator("option").first()).toHaveAttribute("value", preferred);
    await expect(select.locator("option[value=brew]")).toHaveText("Homebrew");
    await expect(page.locator("#install-pane-manual .install-text")).toHaveText(
      commands[preferred][0],
    );
    await expect(
      select.locator('optgroup[label="Other ways to install"] option[value=' + fallback + "]"),
    ).toHaveCount(1);
    await page
      .getByRole("link", { name: fallback === "apt" ? "Install with APT" : "Install with npm" })
      .click();
    await expect(select).toHaveValue(fallback);
    await expect(page.locator("#install-guide")).toHaveAttribute("href", commands[fallback][1]);
  });
}

for (const automatic of [false, true]) {
  test(`package setup follows the served installer (automatic: ${automatic})`, async ({ page }) => {
    await page.route("**/*", (route) => route.abort());
    await page.setViewportSize({ width: 390, height: 840 });
    await page.setContent(
      landing.replace(
        'data-packages=""',
        `data-packages="apt,brew,npm" ${automatic ? "data-source-flag" : ""} data-package-setup="${automatic ? "automatic" : "manual"}"`,
      ),
      { waitUntil: "domcontentloaded" },
    );
    await page.getByRole("tab", { name: "Manual" }).click();
    const steps = page.locator("#install-prerequisite");
    for (const key of ["apt", "brew", "npm", "source", "docker"] as const) {
      await page.locator("#install-method").selectOption(key);
      if (!automatic && key === "apt") {
        await expect(steps).toBeVisible();
        await expect(steps.getByRole("link")).toHaveAttribute("href", "/docs/install#apt");
        await expect(steps).toContainText("sudo apt update");
      } else await expect(steps).toBeHidden();
      const expected =
        automatic && key === "source"
          ? source + " -s -- --source"
          : automatic && key !== "docker"
            ? source + " -s -- --method " + key
            : commands[key][0];
      await expect(page.locator("#install-pane-manual .install-text")).toHaveText(expected);
    }
  });
}
