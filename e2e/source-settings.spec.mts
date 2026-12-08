// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A source's settings in a real browser, against a real gateway and a real
 * collector (source manager, sync engine and command channel) hosting the
 * real Maildir source on a fictional mail folder.
 *
 * The settings dialog saves a change, shows it as the source's own after the
 * dialog is opened again, and resets it to the inherited value; a change that
 * only reaches existing items through a resync offers to save with one, and
 * discarding it saves nothing; a value the gateway refuses is reported and
 * saves nothing. The Add page offers the same settings, and one chosen there
 * is the new source's from its first sync.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import maildirDefinition from "@omnesis/provider-maildir";
import { createMailbox, deliverMessage } from "@omnesis/provider-maildir/testing";
import { SourceType } from "@omnesis/types";
import {
  MultiCollectorHarness,
  waitForCondition,
} from "../packages/collector/src/e2e/multi-collector-harness.js";
import { extractDescriptors } from "../packages/collector/src/source-descriptors.js";
import { SourceManager } from "../packages/collector/src/source-manager.js";
import { createSourceWsHandlers } from "../packages/collector/src/source-ws-handlers.js";
import { SyncEngine } from "../packages/collector/src/sync-engine.js";
import { createCommandDispatch } from "../packages/collector/src/ws-command-dispatch.js";
import type { SourceSettingsView } from "@omnesis/source-sdk";
import type { CollectorInternalConfig } from "../packages/collector/src/internal-config.js";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const SOURCE_TYPE = "maildir";
const DESCRIPTORS = extractDescriptors(maildirDefinition);
const CAPABILITIES = {
  hostname: "mail-host.example.com",
  platform: "linux",
  hostableSourceTypes: [SourceType(SOURCE_TYPE)],
  memberScopedParams: Object.fromEntries(
    DESCRIPTORS.map((d) => [d.id, d.memberScopedParamNames ?? []]),
  ),
  sourceSettings: true as const,
};

test.describe.configure({ mode: "serial" });

let harness: MultiCollectorHarness;
let scratch: string;
let engine: SyncEngine;
let manager: SourceManager;
let ws: GatewayWsClient;
let sourceId: string;
let otherRoot: string;

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${harness.gatewayUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${harness.bootstrapToken}`,
      "content-type": "application/json",
    },
  });
  const body = (await res.json().catch(() => ({}))) as T;
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body;
}

const view = (id = sourceId) =>
  call<SourceSettingsView>(`/admin/sources/${encodeURIComponent(id)}/settings`);

async function signIn(page: Page): Promise<void> {
  await page.goto(
    `${harness.gatewayUrl}/portal/?token=${encodeURIComponent(harness.bootstrapToken)}`,
  );
  await expect(page.locator("nav.sidebar-nav")).toBeVisible();
}

async function openSettings(page: Page) {
  await page.goto(`${harness.gatewayUrl}/portal/sources`);
  const row = page.locator("tr.source-row-v2", { hasText: "Maildir" }).first();
  await row.locator(".source-action-trigger").click();
  await page.locator(".source-action-item", { hasText: "Settings" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Omnesis settings" })).toBeVisible();
  return dialog;
}

const row = (dialog: ReturnType<Page["getByRole"]>, label: string) =>
  dialog.locator(".setting-row", { has: dialog.page().getByText(label, { exact: true }) });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  scratch = mkdtempSync(join(tmpdir(), "omnesis-settings-pw-"));
  const root = join(scratch, "Mail", "example");
  otherRoot = join(scratch, "Mail", "second");
  for (const folder of [join(root, "INBOX"), join(otherRoot, "INBOX")]) createMailbox(folder);
  deliverMessage(
    join(root, "INBOX"),
    "1772443800.1.host",
    {
      messageId: "agenda@example.org",
      from: { address: "sender@example.org" },
      to: [{ address: "owner@example.com" }],
      subject: "Board meeting agenda",
      date: "2026-03-02T09:30:00Z",
      text: "Fictional test content for the settings browser suite.",
    },
    { flags: "S" },
  );

  harness = new MultiCollectorHarness();
  await harness.start();
  const paired = await call<{ device: { id: string }; token: string }>("/admin/devices", {
    method: "POST",
    body: JSON.stringify({
      name: "mail-host",
      kind: "collector",
      scopes: ["read", "write:*", "admin"],
      capabilities: CAPABILITIES,
    }),
  });
  const deviceId = paired.device.id;

  const gateway = new HttpGatewayClient(harness.gatewayUrl, paired.token);
  engine = new SyncEngine(gateway);
  manager = new SourceManager(
    engine,
    gateway,
    { sources: {}, defaultSyncInterval: "999999s" } satisfies CollectorInternalConfig,
    {
      definitions: [maildirDefinition],
      descriptors: DESCRIPTORS,
      configDir: join(scratch, "collector-config"),
    },
  );
  const sourceHandlers = createSourceWsHandlers({
    sourceManager: manager,
    gateway,
    emitEvent: (type, payload) => ws.emitEvent(type, payload),
  });
  const commands = createCommandDispatch();
  commands.register("sources.snapshot", async ({ sources }) => {
    await manager.applySourcesSnapshot(sources);
    return { ok: true, applied: sources.length };
  });
  for (const type of ["source.added", "source.updated"] as const) {
    commands.register(type, async ({ source }) => {
      if (source) await manager.applySourcesSnapshot([source], { merge: true });
      return { ok: true, applied: Boolean(source) };
    });
  }
  commands.register("source.sync", ({ sourceId: target, restart }) => {
    const result = engine.triggerSync(target, { restart: restart === true });
    return {
      ok: !result.error,
      triggered: result.triggered.length,
      skipped: result.skipped.length,
      disabled: result.disabled.length,
      restarting: result.restarting.length,
    };
  });
  ws = new GatewayWsClient(harness.gatewayUrl, paired.token, { capabilities: CAPABILITIES });
  ws.onCommand((command) => {
    const handled = sourceHandlers.handle(command);
    if (handled !== undefined) return handled;
    const byEngine = commands.handle(command);
    if (byEngine !== undefined) return byEngine;
    throw new Error(`Unhandled collector command ${command.type}`);
  });
  ws.connect();
  await waitForCondition(() => Promise.resolve(ws.isAuthenticated()), 10_000, "connected");

  const resolved = await call<{ accountId: string }>("/admin/sources/resolve-account", {
    method: "POST",
    body: JSON.stringify({ deviceId, descriptorId: SOURCE_TYPE, params: { path: root } }),
  });
  sourceId = `${SOURCE_TYPE}:${resolved.accountId}`;
  await call("/admin/sources/add", {
    method: "POST",
    body: JSON.stringify({
      deviceId,
      descriptorId: SOURCE_TYPE,
      accountIds: [resolved.accountId],
      params: { path: root },
    }),
  });
  await waitForCondition(
    () => Promise.resolve(engine.getSourcesById(sourceId).length === 1),
    15_000,
    "the collector registered the Maildir source",
  );
  engine.stopSyncLoop();
});

test.afterAll(async () => {
  ws?.disconnect();
  await engine?.stopSyncLoopAndDrain();
  for (const id of new Set([sourceId, ...(engine?.getStatuses().map((s) => s.sourceId) ?? [])]))
    for (const registered of engine?.getSourcesById(id) ?? [])
      await registered.instance.dispose?.();
  await harness?.destroy();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test("a change is saved, shown as the source's own, and reset to the inherited value", async ({
  page,
}) => {
  await signIn(page);
  let dialog = await openSettings(page);
  const interval = dialog.getByLabel("Sync every", { exact: true });
  await interval.fill("45m");
  await expect(row(dialog, "Sync every")).toContainText("Not saved yet");
  const savebar = dialog.locator(".settings-savebar");
  await expect(savebar).toBeVisible();
  await expect(savebar.getByRole("button", { name: "Save and resync" })).toHaveCount(0);
  await savebar.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("Saved.");
  await expect(savebar).toHaveCount(0);
  expect((await view()).shared.syncInterval).toEqual({ value: "45m", origin: "source" });
  await waitForCondition(
    () => Promise.resolve(manager.getConfiguredSources()[sourceId]?.syncInterval === "45m"),
    15_000,
    "the saved interval reached the collector",
  );

  dialog = await openSettings(page);
  await expect(dialog.getByLabel("Sync every", { exact: true })).toHaveValue("45m");
  const own = row(dialog, "Sync every");
  await expect(own).toContainText("Set for this source");
  await own.getByRole("button", { name: "Reset" }).click();
  await expect(own).toContainText("Will use the inherited value");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("Saved.");
  expect((await view()).shared.syncInterval?.origin).not.toBe("source");
  await expect(row(dialog, "Sync every")).not.toContainText("Set for this source");
});

test("a change that needs a resync offers one, and discarding it saves nothing", async ({
  page,
}) => {
  await signIn(page);
  const before = await view();
  const dialog = await openSettings(page);
  const keep = dialog.getByLabel("Keep items from the last", { exact: true });
  const shown = await keep.inputValue();
  await keep.fill("6M");
  const savebar = dialog.locator(".settings-savebar");
  await expect(savebar.getByRole("button", { name: "Save and resync" })).toBeVisible();
  await expect(savebar).toContainText("Save and resync reads it again in place");
  await savebar.getByRole("button", { name: "Discard changes" }).click();
  await expect(savebar).toHaveCount(0);
  await expect(keep).toHaveValue(shown);
  expect((await view()).revision).toBe(before.revision);
});

test("a value its declaration refuses is marked as typed and cannot be saved", async ({ page }) => {
  await signIn(page);
  const before = await view();
  const dialog = await openSettings(page);
  await dialog.getByLabel("Sync every", { exact: true }).fill("often");
  await expect(row(dialog, "Sync every")).toContainText(
    'Use a duration with a unit, such as "30m"',
  );
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Sync every", { exact: true }).fill("45m");
  await expect(save).toBeEnabled();
  await dialog.getByRole("button", { name: "Discard changes" }).click();
  const after = await view();
  expect(after.revision).toBe(before.revision);
  expect(after.shared.syncInterval).toEqual(before.shared.syncInterval);
});

test("a value only its device can check is refused there, reported, and kept to correct", async ({
  page,
}) => {
  await signIn(page);
  const before = await view();
  const dialog = await openSettings(page);
  const folder = join(scratch, "Mail", "nowhere");
  await dialog.getByLabel("Maildir folder", { exact: true }).fill(folder);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(row(dialog, "Maildir folder")).toContainText("Not saved yet");
  await expect(dialog.getByLabel("Maildir folder", { exact: true })).toHaveValue(folder);
  const after = await view();
  expect(after.revision).toBe(before.revision);
  expect(after.members[0]?.values).toEqual(before.members[0]?.values);
});

test("a setting chosen on the Add page is the new source's own from the start", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`${harness.gatewayUrl}/portal/sources/add/${SOURCE_TYPE}`);
  await page.getByLabel("Maildir folder").fill(otherRoot);
  const more = page.locator(".add-source-settings");
  await expect(more.locator("summary")).toContainText("More settings (optional)");
  await more.locator("summary").click();
  await expect(more.getByText("Read attachments", { exact: true })).toBeVisible();
  await more.getByLabel("Sync every", { exact: true }).fill("3h");
  await page.getByRole("button", { name: "Continue" }).click();

  let added = "";
  await waitForCondition(
    async () => {
      const { items } = await call<{ items: Array<{ id: string; type: string }> }>(
        "/admin/sources",
      );
      added = items.find((s) => s.type === SOURCE_TYPE && s.id !== sourceId)?.id ?? "";
      return added !== "";
    },
    30_000,
    "the browser added the second Maildir source",
  );
  await waitForCondition(
    async () => (await view(added)).shared.syncInterval?.origin === "source",
    15_000,
    "the add-time interval reached the gateway's configuration",
  );
  expect((await view(added)).shared.syncInterval).toEqual({ value: "3h", origin: "source" });
  await waitForCondition(
    () => Promise.resolve(manager.getConfiguredSources()[added]?.syncInterval === "3h"),
    15_000,
    "the collector scheduled the new source with the interval chosen on the Add page",
  );
});
