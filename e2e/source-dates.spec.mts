// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the Sources page says about devices that fell silent, in a real browser
 * against a real gateway (`source-dates-stage.ts`): a computer that stopped with a
 * watch waiting on it, and a phone that sent nothing for weeks, which the owner
 * goes on waiting for, or sets aside and waits for again.
 */

import { expect, test, type Page } from "@playwright/test";
import { MultiCollectorHarness } from "../packages/collector/src/e2e/multi-collector-harness.js";
import { stageSourceDates } from "../packages/collector/src/e2e/source-dates-stage.js";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

test.describe.configure({ mode: "serial" });

let harness: MultiCollectorHarness;

const row = (page: Page, sourceId: string) =>
  page.locator("tr.source-row-v2", { hasText: sourceId });

/** What the gateway itself says of the source's devices. */
async function kinds(sourceId: string): Promise<string[]> {
  const answer = await fetch(
    `${harness.gatewayUrl}/admin/sync/status/${encodeURIComponent(sourceId)}`,
    { headers: { authorization: `Bearer ${harness.bootstrapToken}` } },
  );
  const { members } = (await answer.json()) as {
    members: Array<{ notices: Array<{ kind: string }> }>;
  };
  return members.flatMap(({ notices }) => notices.map(({ kind }) => kind));
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  harness = new MultiCollectorHarness({ extraGatewayEnv: { OMNESIS_EXPERIMENTAL: "1" } });
  await harness.start();
  await stageSourceDates({
    url: harness.gatewayUrl,
    token: harness.bootstrapToken,
    dbPath: harness.getDbPath(),
  });
});

test.afterAll(async () => {
  await harness?.destroy();
});

test.beforeEach(async ({ page }) => {
  await page.goto(
    `${harness.gatewayUrl}/portal/?token=${encodeURIComponent(harness.bootstrapToken)}`,
  );
  await expect(page.locator("nav.sidebar-nav")).toBeAttached();
  await page.goto(`${harness.gatewayUrl}/portal/sources`);
});

test("a source that stopped says so, what it holds up and through when it is complete", async ({
  page,
}) => {
  const mail = row(page, "example-mail:local");
  await expect(mail).toContainText("Everything through");
  await expect(mail).toContainText(/may be behind/i);
  await mail.getByRole("button", { name: "2 warnings for office computer" }).click();
  const notices = page.getByRole("dialog");
  await expect(notices).toContainText("It has stopped reporting");
  await expect(notices).toContainText("Holding up 1 watch");
  await expect(notices).toContainText("“Tell me if Jamie has not confirmed” has passed a deadline");
});

test("a quiet phone is waited for when the owner says so", async ({ page }) => {
  const id = "android-call-log:local";
  await row(page, id).getByRole("button", { name: "1 warning for old phone" }).click();
  const notices = page.getByRole("dialog");
  await expect(notices).toContainText("Is this device still in use?");
  await notices.getByRole("button", { name: "Keep waiting" }).click();
  await expect(notices).toContainText("It has stopped reporting");
  await expect(notices.getByRole("button")).toHaveCount(0);
  expect(await kinds(id)).toEqual(["stopped"]);
});

test("a quiet phone is set aside, says so under its source, and is waited for again", async ({
  page,
}) => {
  const id = "android-app-usage:local";
  await row(page, id).getByRole("button", { name: "1 warning for old phone" }).click();
  const notices = page.getByRole("dialog");
  await notices.getByRole("button", { name: "Stop waiting" }).click();
  await expect(notices).toContainText("Not waiting for this device");
  await expect(row(page, id)).not.toContainText(/may be behind/i);
  expect(await kinds(id)).toEqual(["set-aside"]);

  await notices.getByRole("button", { name: "Wait for it again" }).click();
  await expect(notices).toContainText("It has stopped reporting");
  expect(await kinds(id)).toEqual(["stopped"]);
  await page.keyboard.press("Escape");

  await row(page, id).getByRole("button", { name: "Actions" }).click();
  await page.locator(".source-action-item", { hasText: "Debug" }).click();
  const drawer = page.getByRole("dialog", { name: "Source diagnostics" });
  await expect(drawer).toContainText("old phone");
  await expect(drawer).toContainText("Last looked");
});
