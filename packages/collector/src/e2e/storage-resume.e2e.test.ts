// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What happens to a source refused while the gateway protects its storage: the
 * real Maildir source behind a real collector whose own interval never comes
 * round, and a pseudo-collector that reports the refusal the way one that
 * sends no error code does. Once the pause ends, both are asked to sync
 * without anyone triggering it, also when the pause ended while the gateway
 * or the collector was away.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { STORAGE_REFUSED_MESSAGE } from "@omnesis/core";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import maildirDefinition from "@omnesis/provider-maildir";
import { createMailbox, deliverMessage } from "@omnesis/provider-maildir/testing";
import { SourceType } from "@omnesis/types";
import { createAttachmentExtractor } from "@omnesis/attachments";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { toSyncStatusPayload } from "../sync-status-payload.js";
import { createCommandDispatch } from "../ws-command-dispatch.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import type { CollectorInternalConfig } from "../internal-config.js";
import type { PairedCollector } from "./multi-collector-harness.js";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 90_000 });

const DESCRIPTORS = extractDescriptors(maildirDefinition);
const CAPABILITIES = {
  hostname: "mail-host.example.com",
  platform: "linux",
  hostableSourceTypes: [SourceType("maildir")],
  memberScopedParams: Object.fromEntries(
    DESCRIPTORS.map((d) => [d.id, d.memberScopedParamNames ?? []]),
  ),
};
const NOTES = "notes-synth:storage-resume";
const QUOTED_REFUSAL =
  'Gateway error 507: {"error":"Storage limit reached.","code":"INSUFFICIENT_STORAGE"}';

interface Status {
  state: string;
  errorMessage?: string;
}

describe("sources refused while the gateway protects its storage", () => {
  let harness: MultiCollectorHarness;
  let scratch: string;
  let inbox: string;
  let engine: SyncEngine;
  let ws: GatewayWsClient;
  let mailId: string;
  let older: PairedCollector;

  const admin = <T>(path: string, body?: unknown, method = "POST") =>
    harness.json<T>(path, body === undefined ? undefined : { method, body: JSON.stringify(body) });
  const setLimit = (maxBytes: number | null) =>
    admin("/admin/storage/policy", { maxBytes }, "PATCH");
  const statusOf = (id: string) => admin<Status>(`/admin/sync/status/${encodeURIComponent(id)}`);
  const waitForStatus = (id: string, state: string, timeoutMs = 30_000) =>
    waitForCondition(
      async () => (await statusOf(id)).state === state,
      timeoutMs,
      `${id} reads as ${state}`,
    );
  const deliver = (n: number) =>
    deliverMessage(inbox, `177244380${n}.${n}.host`, {
      messageId: `message-${n}@example.org`,
      from: { address: "sender@example.org" },
      to: [{ address: "owner@example.com" }],
      subject: `Fictional message ${n}`,
      date: "2026-03-02T09:30:00Z",
      text: "Invented content for the storage suite.",
    });
  const syncRequests = () =>
    older.receivedCommands.filter((command) => command.type === "source.sync").length;
  const reportQuotedRefusal = () =>
    older.ws.emitEvent("sync.status", {
      sourceId: NOTES,
      state: "error",
      errorMessage: QUOTED_REFUSAL,
    });

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-storage-resume-"));
    const root = join(scratch, "Mail");
    inbox = join(root, "INBOX");
    createMailbox(inbox);
    deliver(1);
    harness = new MultiCollectorHarness();
    await harness.start();

    older = await harness.addCollector({
      name: "older-host",
      hostableSourceTypes: ["notes-synth"],
    });
    const registered = await fetch(`${harness.gatewayUrl}/devices/sources/bulk-upsert`, {
      method: "POST",
      headers: { Authorization: `Bearer ${older.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        sources: [{ type: "notes-synth", accountId: "storage-resume", enabled: true }],
      }),
    });
    expect(registered.ok).toBe(true);

    const paired = await admin<{ device: { id: string }; token: string }>("/admin/devices", {
      name: "mail-host",
      kind: "collector",
      scopes: ["read", "write:*", "admin"],
      capabilities: CAPABILITIES,
    });
    const gateway = new HttpGatewayClient(harness.gatewayUrl, paired.token);
    engine = new SyncEngine(gateway);
    const manager = new SourceManager(
      engine,
      gateway,
      { sources: {}, defaultSyncInterval: "999999s" } satisfies CollectorInternalConfig,
      {
        definitions: [maildirDefinition],
        descriptors: DESCRIPTORS,
        configDir: join(scratch, "collector-config"),
        extractAttachment: createAttachmentExtractor(),
      },
    );
    ws = new GatewayWsClient(harness.gatewayUrl, paired.token, { capabilities: CAPABILITIES });
    engine.onStatusChange((change) => ws.emitEvent("sync.status", toSyncStatusPayload(change)));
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
    commands.register("source.added", async ({ source }) => {
      if (source) await manager.applySourcesSnapshot([source], { merge: true });
      return { ok: true, applied: Boolean(source) };
    });
    commands.register("source.sync", ({ sourceId }) => {
      const result = engine.triggerSync(sourceId);
      return {
        ok: !result.error,
        triggered: result.triggered.length,
        skipped: result.skipped.length,
        disabled: result.disabled.length,
      };
    });
    ws.onCommand(async (command) => sourceHandlers.handle(command) ?? commands.handle(command));
    ws.connect();
    await waitForCondition(
      () => Promise.resolve(ws.isAuthenticated()),
      10_000,
      "collector connected",
    );

    const deviceId = paired.device.id;
    const params = { path: root };
    const { accountId } = await admin<{ accountId: string }>("/admin/sources/resolve-account", {
      deviceId,
      descriptorId: "maildir",
      params,
    });
    await admin("/admin/sources/add", {
      deviceId,
      descriptorId: "maildir",
      accountIds: [accountId],
      params,
    });
    mailId = `maildir:${accountId}`;
    await waitForStatus(mailId, "synced");
  }, gatewayBootBudgetMs() + 90_000);

  afterAll(async () => {
    ws?.disconnect();
    await engine?.stopSyncLoopAndDrain();
    await harness?.destroy();
    rmSync(scratch, { recursive: true, force: true });
  }, 30_000);

  test("the end of a pause syncs them without waiting for their interval", async () => {
    await setLimit(1);
    deliver(2);
    engine.triggerSync(mailId);
    reportQuotedRefusal();
    await waitForStatus(mailId, "error");
    await waitForStatus(NOTES, "error");
    expect((await statusOf(mailId)).errorMessage).toBe(STORAGE_REFUSED_MESSAGE);
    expect((await statusOf(NOTES)).errorMessage).toBe(STORAGE_REFUSED_MESSAGE);
    expect(syncRequests()).toBe(0);

    await setLimit(null);
    await waitForStatus(mailId, "synced");
    await waitForCondition(
      () => Promise.resolve(syncRequests() === 1),
      30_000,
      "the older collector was asked to sync",
    );
    const { documents } = await admin<{ documents: Array<{ title: string }> }>(
      `/documents/recent/${encodeURIComponent(mailId)}?limit=10`,
    );
    expect(documents.map((d) => d.title)).toContain("Fictional message 2");
    expect(harness.getGatewayOutput()).toMatch(/Storage growth paused \(quota\)/);
  });

  test("a pause that ended while the gateway was away is caught up when the collector returns", async () => {
    await setLimit(1);
    deliver(3);
    engine.triggerSync(mailId);
    reportQuotedRefusal();
    await waitForStatus(mailId, "error");
    await waitForStatus(NOTES, "error");
    await harness.restartGateway();
    await waitForStatus(NOTES, "error");
    await waitForCondition(
      () => Promise.resolve(ws.isAuthenticated()),
      30_000,
      "mail collector connected again",
    );
    const before = syncRequests();
    await harness.disconnectCollector(older);
    await setLimit(null);
    // Nothing but the pass over refused sources syncs the mail, so that pass has run.
    await waitForStatus(mailId, "synced");
    expect(syncRequests()).toBe(before);
    await harness.reconnectCollector(older);
    await waitForCondition(
      () => Promise.resolve(syncRequests() === before + 1),
      30_000,
      "the returning collector was asked to sync",
    );
  });
});
