// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium, type BrowserContext } from "playwright";

const require = createRequire(import.meta.url);
// scripts/test-manifest.mjs sits one directory below the extension root.
const extensionRoot = dirname(dirname(require.resolve("@omnesis/extension/scripts/test-manifest")));

/**
 * Whether the Playwright Chromium the extension suites drive is installed. It
 * is required in CI, where the e2e job installs it, so its absence throws there.
 */
export function extensionBrowserAvailable(suite: string): boolean {
  if (existsSync(chromium.executablePath())) return true;
  if (process.env.CI) {
    throw new Error(
      `${suite}: the Playwright chromium browser is missing; the e2e job must run \`npx playwright install chromium\``,
    );
  }
  console.warn(`${suite}: the Playwright chromium browser is not installed — skipping.`);
  return false;
}

export interface ExtensionBrowser {
  context: BrowserContext;
  /** Stop the extension's service worker the way Chrome does when it idles out. */
  stopWorker(): Promise<void>;
  close(): Promise<void>;
}

/** Build the extension with the test manifest and load it into a headless Chromium. */
export async function launchExtension(
  options: { args?: string[] } = {},
): Promise<ExtensionBrowser> {
  const dist = await mkdtemp(join(tmpdir(), "omnesis-extension-e2e-dist-"));
  const profile = await mkdtemp(join(tmpdir(), "omnesis-extension-e2e-profile-"));
  const removeFiles = async () => {
    for (const dir of [dist, profile]) await rm(dir, { recursive: true, force: true });
  };
  try {
    execFileSync(process.execPath, [join(extensionRoot, "scripts", "build.mjs")], {
      cwd: extensionRoot,
      env: {
        ...process.env,
        OMNESIS_EXTENSION_TEST_BUILD: "1",
        OMNESIS_EXTENSION_DIST_DIR: dist,
      },
      // A failed build must show esbuild's diagnostics, not just "Command failed".
      stdio: ["ignore", "pipe", "inherit"],
    });
    const context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      ignoreHTTPSErrors: true,
      args: [
        `--disable-extensions-except=${dist}`,
        `--load-extension=${dist}`,
        "--ignore-certificate-errors",
        ...(options.args ?? []),
      ],
    });
    return {
      context,
      async stopWorker() {
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send("ServiceWorker.enable");
        await cdp.send("ServiceWorker.stopAllWorkers");
        await cdp.detach();
        await page.close();
      },
      async close() {
        await context.close().catch(() => undefined);
        await removeFiles();
      },
    };
  } catch (error) {
    await removeFiles();
    throw error;
  }
}
