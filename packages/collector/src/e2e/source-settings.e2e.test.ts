// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A source's settings, end to end: a real gateway, a real collector (source
 * manager, sync engine and command channel) hosting the real Maildir source,
 * and beside it a pseudo-collector that models one built before the settings
 * contract.
 *
 * On the current collector, settings chosen while adding the source apply
 * before its first sync and are what the gateway's view reports; a change
 * saved against the view's revision reaches the collector, so the next sync
 * reads with it, and one the collector refused is sent again while it stays
 * connected; a stale revision, a setting that defines the source and a folder
 * its device says is not there are each refused and save nothing; a
 * device's own folder is changed for that device; and a resync is started
 * only when asked for. Each of Omnesis's own settings changes what the
 * collector does: a new sync interval reschedules the source, a narrower age
 * window leaves older mail out until it is widened and the source resynced,
 * and the attachment settings decide which attachments a resync keeps. The
 * older collector keeps adding sources as before, is refused settings it
 * could not apply rather than dropping them, and its source's settings are
 * listed without saying what changing them does. Every saved setting survives
 * a gateway restart.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import maildirDefinition from "@omnesis/provider-maildir";
import {
  createMailbox,
  deliverMessage,
  type FixtureMessage,
} from "@omnesis/provider-maildir/testing";
import { SourceType } from "@omnesis/types";
import { createAttachmentExtractor } from "@omnesis/attachments";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createGatewayCommandHandler } from "../gateway-command-handler.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { createCommandDispatch } from "../ws-command-dispatch.js";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import type { CollectorInternalConfig } from "../internal-config.js";
import type { SourceSettingsChangeResult, SourceSettingsView } from "@omnesis/source-sdk";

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

const SELF = { address: "owner@example.com" };
const SENDER = { address: "sender@example.org" };

function mail(id: string, subject: string): FixtureMessage {
  return {
    messageId: `${id}@example.org`,
    from: SENDER,
    to: [SELF],
    subject,
    date: "2026-03-02T09:30:00Z",
    text: `${subject}. Fictional test content for the settings suite.`,
  };
}

/** Maildir's description as a collector built before the settings contract sends it. */
function legacyDescriptors(): Array<Record<string, unknown>> {
  return DESCRIPTORS.map((descriptor) => {
    const { settings: _settings, ...rest } = descriptor as unknown as Record<string, unknown>;
    return {
      ...rest,
      params: ((rest.params as Array<Record<string, unknown>>) ?? []).map(
        ({ change: _change, ...param }) => param,
      ),
    };
  });
}

class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly body: { code?: string; error?: string },
  ) {
    super(`HTTP ${status}: ${JSON.stringify(body)}`);
  }
}

describe("a source's settings across the add flow, the editor and collector versions", () => {
  let harness: MultiCollectorHarness;
  let scratch: string;
  let root: string;
  let otherRoot: string;
  let deviceId: string;
  let sourceId: string;
  let engine: SyncEngine;
  let manager: SourceManager;
  let ws: GatewayWsClient;
  /** While true the collector cannot check the gateway, and so refuses its commands. */
  let contractCheckFails = false;
  let refusedCommands = 0;

  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${harness.gatewayUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${harness.bootstrapToken}`,
        "content-type": "application/json",
      },
    });
    const body = (await res.json().catch(() => ({}))) as T & { code?: string; error?: string };
    if (!res.ok) throw new GatewayError(res.status, body);
    return body;
  };
  const refusal = async (promise: Promise<unknown>): Promise<GatewayError> => {
    try {
      await promise;
    } catch (err) {
      if (err instanceof GatewayError) return err;
      throw err;
    }
    throw new Error("expected the gateway to refuse");
  };
  const settingsPath = () => `/admin/sources/${encodeURIComponent(sourceId)}/settings`;
  const view = () => call<SourceSettingsView>(settingsPath());
  const change = (body: Record<string, unknown>) =>
    call<SourceSettingsChangeResult>(settingsPath(), {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  const configFile = () =>
    JSON.parse(readFileSync(join(harness.gatewayConfigDir, "omnesis.json"), "utf8")) as {
      sources?: Record<string, { syncInterval?: string; maxAge?: string; params?: unknown }>;
    };
  const titles = (): string[] => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return db
        .prepare<[string], { title: string }>(
          "SELECT title FROM documents WHERE source_id = ? ORDER BY title",
        )
        .all(sourceId)
        .map((row) => row.title);
    } finally {
      db.close();
    }
  };
  const lastSynced = (): string | null => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return (
        db
          .prepare<[string], { last_synced_at: string | null }>(
            "SELECT last_synced_at FROM sync_state WHERE source_id = ? AND device_id = ''",
          )
          .get(sourceId)?.last_synced_at ?? null
      );
    } finally {
      db.close();
    }
  };
  const idle = () => engine.getStatuses().find((s) => s.sourceId === sourceId)?.state === "idle";
  const waitForSync = async (before: string | null): Promise<void> => {
    await waitForCondition(
      () => Promise.resolve(lastSynced() !== null && lastSynced() !== before && idle()),
      30_000,
      "a sync committed",
    );
    expect(engine.getStatuses().find((s) => s.sourceId === sourceId)?.lastError).toBeUndefined();
  };
  const runAbsenceSweep = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (let phase = 0; phase < 2; phase++) {
      await call("/admin/background/run/absence.sweep", { method: "POST" });
    }
  };
  const sync = async (): Promise<void> => {
    await waitForCondition(() => Promise.resolve(idle()), 30_000, "the source is idle");
    const before = lastSynced();
    expect(engine.triggerSync(sourceId).error).toBeUndefined();
    await waitForSync(before);
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-settings-e2e-"));
    root = join(scratch, "Mail", "example");
    otherRoot = join(scratch, "Mail", "moved");
    harness = new MultiCollectorHarness({
      // Synthetic mode exposes the route that runs the absence sweep on
      // demand, and the sweep acts on the first snapshot that omits an item,
      // so a resync's removals land within the test; the source is the real one.
      extraGatewayEnv: { OMNESIS_SYNTHETIC: "1" },
      gatewayConfig: {
        gateway: { snapshotAbsence: { minObservations: 1, minAge: "1ms", deletionGrace: "1ms" } },
      },
    });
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
    deviceId = paired.device.id;

    createMailbox(join(root, "INBOX"));
    createMailbox(join(root, "Archive"));
    createMailbox(join(otherRoot, "INBOX"));
    deliverMessage(
      join(root, "INBOX"),
      "1772443800.1.host",
      mail("agenda", "Board meeting agenda"),
      {
        flags: "S",
      },
    );
    deliverMessage(join(root, "Archive"), "1772443800.2.host", mail("old", "Archived invoice"), {
      flags: "S",
    });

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
        extractAttachment: createAttachmentExtractor(),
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
    ws.onCommand(
      createGatewayCommandHandler(async () => {
        if (!contractCheckFails) return;
        refusedCommands++;
        throw new Error("Fictional contract check failure");
      }, [sourceHandlers, commands]),
    );
    ws.connect();
    await waitForCondition(() => Promise.resolve(ws.isAuthenticated()), 10_000, "connected");
  }, 120_000);

  afterAll(async () => {
    ws?.disconnect();
    await engine?.stopSyncLoopAndDrain();
    await harness?.destroy();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }, 30_000);

  test("the description declares every setting's change, and Omnesis's own settings beside it", async () => {
    const listing = await call<{
      items: Array<{
        id: string;
        settings?: Array<{ name: string; change?: string }>;
        frameworkSettings?: Array<{ name: string }>;
      }>;
    }>("/admin/source-descriptors");
    const maildir = listing.items.find((item) => item.id === SOURCE_TYPE);
    expect(maildir?.settings?.map((s) => [s.name, s.change])).toEqual([
      ["path", "next-sync"],
      ["exclude", "next-sync"],
    ]);
    expect(maildir?.frameworkSettings?.map((s) => s.name)).toContain("syncInterval");
  });

  test("settings chosen while adding apply before the first sync and are what the view reports", async () => {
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
        params: { path: root, exclude: "Archive" },
        settings: { syncInterval: "2h" },
      }),
    });
    await waitForCondition(
      () => Promise.resolve(engine.getSourcesById(sourceId).length === 1),
      15_000,
      "the collector registered the Maildir source",
    );
    await sync();
    expect(titles()).toEqual(["Board meeting agenda"]);

    await waitForCondition(
      async () => (await view()).shared.syncInterval?.origin === "source",
      15_000,
      "the add-time sync interval reached the gateway's configuration",
    );
    const current = await view();
    expect(current.providerSettings).toBe("declared");
    expect(current.shared.syncInterval).toEqual({ value: "2h", origin: "source" });
    expect(current.shared.exclude).toEqual({ value: ["Archive"], origin: "source" });
    expect(current.members).toEqual([
      expect.objectContaining({
        deviceId,
        online: true,
        values: { path: { value: root, origin: "device" } },
      }),
    ]);
    const fields = new Map(current.fields.map((field) => [field.name, field]));
    expect(fields.get("path")).toMatchObject({ owner: "source", scope: "member" });
    expect(fields.get("exclude")).toMatchObject({ owner: "source", change: "next-sync" });
    expect(fields.get("maxAge")).toMatchObject({ owner: "omnesis", change: "resync" });
  }, 60_000);

  test("a change saved against the view's revision reaches the collector's next sync", async () => {
    const before = await view();
    const saved = await change({ revision: before.revision, set: { exclude: "" } });
    expect(saved.resyncStarted).toBe(false);
    expect(saved.settings.shared.exclude?.origin).not.toBe("source");
    expect(saved.settings.revision).not.toBe(before.revision);

    deliverMessage(join(root, "Archive"), "1772443800.3.host", mail("new", "Archived receipt"), {
      flags: "S",
    });
    await waitForCondition(
      async () => {
        await sync();
        return titles().includes("Archived receipt");
      },
      30_000,
      "the next sync reads the folder no longer excluded",
    );

    const stale = await refusal(change({ revision: before.revision, set: { syncInterval: "3h" } }));
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("SETTINGS_CHANGED");
    expect(configFile().sources?.[sourceId]?.syncInterval).toBe("2h");
  }, 90_000);

  test("a setting that changes what a read produces suggests a resync, and starts one only when asked", async () => {
    // A shared change reaches the collector, which takes the source up again
    // with it and reads it once; each step waits for that read, so the
    // resync asked for below is the only read in flight.
    let before = lastSynced();
    const suggested = await change({ set: { maxAge: "5y" } });
    expect(suggested.resyncSuggested).toEqual(["maxAge"]);
    expect(suggested.resyncStarted).toBe(false);
    expect(configFile().sources?.[sourceId]?.maxAge).toBe("5y");
    await waitForSync(before);

    before = lastSynced();
    const cleared = await change({ unset: ["maxAge"] });
    expect(cleared.settings.shared.maxAge?.origin).not.toBe("source");
    await waitForSync(before);

    before = lastSynced();
    const resynced = await change({ resync: true });
    expect(resynced.resyncStarted).toBe(true);
    await waitForSync(before);
  }, 60_000);

  test("a change the collector refused reaches it while it stays connected", async () => {
    const interval = () => manager.getConfig().sources?.[sourceId]?.syncInterval;
    contractCheckFails = true;
    try {
      await change({ set: { syncInterval: "50m" } });
      await waitForCondition(
        () => Promise.resolve(refusedCommands > 0),
        15_000,
        "the collector refuses the change",
      );
      expect(interval()).toBe("2h");
    } finally {
      contractCheckFails = false;
    }
    await waitForCondition(
      () => Promise.resolve(interval() === "50m"),
      30_000,
      "the gateway sends the change again",
    );
  }, 60_000);

  test("a changed sync interval reaches the collector's schedule", async () => {
    const saved = await change({ set: { syncInterval: "45m" } });
    expect(saved.settings.shared.syncInterval).toEqual({ value: "45m", origin: "source" });
    await waitForCondition(
      () =>
        Promise.resolve(
          manager.getConfig().sources?.[sourceId]?.syncInterval === "45m" &&
            engine.getStatuses().find((s) => s.sourceId === sourceId)?.syncIntervalMs ===
              45 * 60_000,
        ),
      15_000,
      "the collector schedules the source every 45 minutes",
    );
  }, 30_000);

  test("a narrower age window leaves older mail out, and widening it with a resync reads it", async () => {
    let before = lastSynced();
    await change({ set: { maxAge: "1y" } });
    await waitForSync(before);
    deliverMessage(
      join(root, "INBOX"),
      "1772443800.4.host",
      { ...mail("ancient", "Field notes from long ago"), date: "2019-05-01T08:00:00Z" },
      { flags: "S" },
    );
    await sync();
    expect(titles()).not.toContain("Field notes from long ago");
    expect(titles()).toContain("Board meeting agenda");

    before = lastSynced();
    const widened = await change({ unset: ["maxAge"], resync: true });
    expect(widened.resyncStarted).toBe(true);
    await waitForSync(before);
    await waitForCondition(
      async () => {
        if (titles().includes("Field notes from long ago")) return true;
        await sync();
        return titles().includes("Field notes from long ago");
      },
      60_000,
      "the resync reads the mail the narrower window left out",
    );
  }, 120_000);

  test("the attachment settings decide which attachments are read", async () => {
    const fields = new Map((await view()).fields.map((field) => [field.name, field]));
    for (const name of ["extractAttachments", "attachmentTypes"]) {
      expect(fields.get(name)).toMatchObject({ owner: "omnesis", change: "resync" });
    }
    deliverMessage(
      join(root, "INBOX"),
      "1772443800.5.host",
      {
        ...mail("survey", "Heron survey results"),
        attachments: [
          { filename: "tally.txt", mimeType: "text/plain", content: "Heron count: forty-two" },
        ],
      },
      { flags: "S" },
    );
    await sync();
    expect(titles()).toContain("tally.txt");

    let before = lastSynced();
    const off = await change({ set: { extractAttachments: false }, resync: true });
    expect(off.resyncStarted).toBe(true);
    expect(off.settings.shared.extractAttachments).toEqual({ value: false, origin: "source" });
    await waitForSync(before);
    await waitForCondition(
      async () => {
        await runAbsenceSweep();
        if (!titles().includes("tally.txt")) return true;
        await sync();
        return false;
      },
      60_000,
      "the resync drops the attachment no longer read",
    );
    expect(titles()).toContain("Heron survey results");

    before = lastSynced();
    await change({
      set: { extractAttachments: true, attachmentTypes: "application/pdf" },
      resync: true,
    });
    await waitForSync(before);
    await sync();
    await runAbsenceSweep();
    expect(titles()).not.toContain("tally.txt");

    before = lastSynced();
    await change({ unset: ["extractAttachments", "attachmentTypes"], resync: true });
    await waitForSync(before);
    await waitForCondition(
      async () => {
        if (titles().includes("tally.txt")) return true;
        await sync();
        return titles().includes("tally.txt");
      },
      60_000,
      "the resync reads the attachment once its type is allowed again",
    );
  }, 180_000);

  test("a device's own folder is changed for that device, and checked on it first", async () => {
    const missing = await refusal(
      change({ deviceId, set: { path: join(scratch, "Mail", "nowhere") } }),
    );
    expect(missing.status).toBe(400);
    expect((await view()).members[0]?.values.path?.value).toBe(root);

    const moved = await change({ deviceId, set: { path: otherRoot } });
    expect(moved.settings.members[0]?.values.path).toEqual({ value: otherRoot, origin: "device" });
    expect(moved.settings.shared.path).toBeUndefined();
  }, 30_000);

  test("a collector built before the contract adds as before, refuses settings, and its settings are listed without a change", async () => {
    const legacy = await harness.addCollector({
      name: "older-host",
      hostableSourceTypes: [SOURCE_TYPE],
      memberScopedParams: CAPABILITIES.memberScopedParams,
      descriptors: legacyDescriptors(),
    });
    const add = (settings?: Record<string, unknown>) =>
      call("/admin/sources/add", {
        method: "POST",
        body: JSON.stringify({
          deviceId: legacy.deviceId,
          descriptorId: SOURCE_TYPE,
          accountIds: ["older-mail"],
          params: { path: "/srv/mail" },
          ...(settings ? { settings } : {}),
        }),
      });

    const refused = await refusal(add({ syncInterval: "2h" }));
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("COLLECTOR_SETTINGS_UNSUPPORTED");
    const sources = await call<{ items: Array<{ id: string }> }>("/admin/sources");
    expect(sources.items.map((s) => s.id)).not.toContain(`${SOURCE_TYPE}:older-mail`);

    await add();
    const legacyView = await call<SourceSettingsView>(
      `/admin/sources/${encodeURIComponent(`${SOURCE_TYPE}:older-mail`)}/settings`,
    );
    expect(legacyView.providerSettings).toBe("legacy");
    const own = legacyView.fields.filter((field) => field.owner === "source");
    // Such a collector describes only the settings its add form asks for;
    // its advanced ones never reach the gateway, so they cannot be listed.
    expect(own.map((field) => field.name)).toEqual(["path"]);
    for (const field of own) expect(field.change).toBeUndefined();
    expect(legacyView.fields.find((field) => field.name === "syncInterval")?.change).toBe(
      "next-sync",
    );
  }, 60_000);

  test("saved settings survive a gateway restart, and the collector keeps them", async () => {
    const before = await view();
    await harness.restartGateway();
    await waitForCondition(
      async () => {
        try {
          return (await view()).members[0]?.online === true;
        } catch {
          return false;
        }
      },
      60_000,
      "the collector is connected to the restarted gateway",
    );
    const after = await view();
    expect(after.revision).toBe(before.revision);
    expect(after.shared).toEqual(before.shared);
    expect(after.members[0]?.values).toEqual(before.members[0]?.values);
    expect(manager.getConfig().sources?.[sourceId]?.syncInterval).toBe("45m");
    await sync();
  }, 120_000);
});
