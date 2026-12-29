// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A resync limited to pictures, end to end: a real gateway, a real collector
 * (source manager, sync engine and command channel) and the real Maildir
 * source over a mail folder.
 *
 * The folder is read while the source's settings keep no small copies, so its
 * pictures have a document and no copy. The gateway is then put back to the
 * state it had before content passes existed, and offers one when it opens
 * again. The pass is asked for while the collector is away and runs when it
 * returns: the pictures gain their copy and nothing else moves. A collector
 * that announces no content of its own reads the whole source again instead,
 * and the answer says so.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import maildirDefinition from "@omnesis/provider-maildir";
import {
  createMailbox,
  deliverMessage,
  type FixtureMessage,
} from "@omnesis/provider-maildir/testing";
import { SourceType, type ContentPassStatus, type ResyncContentSupport } from "@omnesis/types";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { createCommandDispatch } from "../ws-command-dispatch.js";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import type { CollectorInternalConfig } from "../internal-config.js";
import type { AttachmentExtractFn } from "@omnesis/core";

const SOURCE_TYPE = "maildir";
/** What creates the passes' table, and what adds to it. */
const MIGRATIONS = ["2026-12-26-source-content-passes", "2026-12-29-content-pass-gone"];

const descriptors = extractDescriptors(maildirDefinition);
/** What a collector announced before it could read a content alone. */
const OLDER_CAPABILITIES = {
  hostname: "mail-host.example.com",
  platform: "linux",
  hostableSourceTypes: [SourceType(SOURCE_TYPE)],
  sourceSettings: true as const,
  memberScopedParams: Object.fromEntries(
    descriptors.map((d) => [d.id, d.memberScopedParamNames ?? []]),
  ),
};
const CAPABILITIES = {
  ...OLDER_CAPABILITIES,
  resyncContents: Object.fromEntries(
    descriptors.map((d) => [d.id, [...(d.resyncContents ?? [])]] as const),
  ),
};

interface Collector {
  engine: SyncEngine;
  stop: () => Promise<void>;
}

interface StoredRow {
  id: string;
  external_id: string;
  title: string;
  content: string;
  content_hash: string;
  metadata: string;
}

interface Listed {
  id: string;
  resyncContents?: ResyncContentSupport[];
  contentPasses?: ContentPassStatus[];
}

function mail(
  id: string,
  subject: string,
  attachments: FixtureMessage["attachments"] = [],
): FixtureMessage {
  return {
    messageId: `${id}@example.org`,
    from: { name: "Example Sender", address: "sender@example.org" },
    to: [{ name: "Example Owner", address: "owner@example.com" }],
    subject,
    date: "2026-03-02T09:30:00Z",
    text: `${subject}. Fictional test content for the content pass suite.`,
    attachments,
  };
}

/** Noise: a flat colour would compress to the size of an icon, which is not kept. */
const photo = (background: string): Promise<Buffer> =>
  sharp({
    create: {
      width: 1600,
      height: 1200,
      channels: 3,
      background,
      noise: { type: "gaussian", mean: 128, sigma: 40 },
    },
  })
    .jpeg({ quality: 90 })
    .toBuffer();

describe("a resync limited to pictures", () => {
  let harness: MultiCollectorHarness;
  let scratch: string;
  let root: string;
  let deviceToken: string;
  let deviceId: string;
  let sourceId: string;
  let collector: Collector | undefined;
  /** The type of every file whose text was read, in order. */
  const extracted: string[] = [];

  const extractAttachment: AttachmentExtractFn = (data, mimeType) => {
    extracted.push(mimeType);
    return Promise.resolve({
      text: `Invented words on a file of ${data.byteLength} bytes`,
      truncated: false,
    });
  };

  const admin = async <T>(path: string, init?: RequestInit): Promise<T> => {
    try {
      return await harness.json<T>(path, init);
    } catch (err) {
      const body = (err as { body?: unknown }).body;
      throw new Error(`${(err as Error).message}: ${JSON.stringify(body)}`, { cause: err });
    }
  };
  const readDb = <T>(read: (db: Database.Database) => T): T => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  };
  const rows = (): StoredRow[] =>
    readDb((db) =>
      db
        .prepare<[string], StoredRow>(
          `SELECT id, external_id, title, content, content_hash, metadata
             FROM documents WHERE source_id = ? ORDER BY title`,
        )
        .all(sourceId),
    );
  const cursor = () =>
    readDb(
      (db) =>
        db
          .prepare<[string], { cursor: string }>(
            "SELECT cursor FROM sync_state WHERE source_id = ?",
          )
          .get(sourceId)?.cursor,
    );
  const listed = async (): Promise<Listed> =>
    (await admin<{ items: Listed[] }>("/admin/sources")).items.find((s) => s.id === sourceId)!;
  const pass = async () =>
    (await listed()).contentPasses?.find((entry) => entry.content === "pictures");
  /** The titles of the documents that have a small copy. */
  const withCopy = async (): Promise<string[]> => {
    const { docs } = await admin<{ docs: Record<string, { title: string; preview?: unknown }> }>(
      "/documents/bulk",
      { method: "POST", body: JSON.stringify({ ids: rows().map((r) => r.id), summary: true }) },
    );
    return Object.values(docs)
      .filter((doc) => doc.preview !== undefined)
      .map((doc) => doc.title)
      .sort();
  };
  const resync = (body: Record<string, unknown>) =>
    admin<Record<string, unknown>>(`/admin/sources/${encodeURIComponent(sourceId)}/resync`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  const status = () => collector?.engine.getStatuses().find((s) => s.sourceId === sourceId);
  const waitFor = (condition: () => boolean | Promise<boolean>, what: string) =>
    waitForCondition(async () => condition(), 30_000, what);
  const sync = async (): Promise<void> => {
    await waitFor(() => status()?.state === "idle", "the source is idle");
    const lastSynced = () =>
      readDb(
        (db) =>
          db
            .prepare<[string], { at: string | null }>(
              "SELECT last_synced_at AS at FROM sync_state WHERE source_id = ?",
            )
            .get(sourceId)?.at,
      );
    const before = lastSynced();
    expect(collector!.engine.triggerSync(sourceId).error).toBeUndefined();
    await waitFor(
      () => lastSynced() !== before && status()?.state === "idle",
      "a sync committed and the source went idle",
    );
    expect(status()?.lastError).toBeUndefined();
  };

  const startCollector = async (capabilities: typeof OLDER_CAPABILITIES): Promise<Collector> => {
    const gateway = new HttpGatewayClient(harness.gatewayUrl, deviceToken);
    const engine = new SyncEngine(gateway);
    const manager = new SourceManager(
      engine,
      gateway,
      { sources: {}, defaultSyncInterval: "999999s" } satisfies CollectorInternalConfig,
      {
        definitions: [maildirDefinition],
        descriptors,
        configDir: join(scratch, "collector-config"),
        extractAttachment,
      },
    );
    const ws = new GatewayWsClient(harness.gatewayUrl, deviceToken, { capabilities });
    const sourceHandlers = createSourceWsHandlers({
      sourceManager: manager,
      gateway,
      emitEvent: (type, payload) => ws.emitEvent(type, payload),
    });
    const commands = createCommandDispatch();
    commands.register("sources.snapshot", async ({ sources, lab }) => {
      await manager.setImageUnderstanding(lab?.imageUnderstanding === true);
      await manager.applySourcesSnapshot(sources);
      return { ok: true, applied: sources.length };
    });
    commands.register("source.added", async ({ source }) => {
      if (source) await manager.applySourcesSnapshot([source], { merge: true });
      return { ok: true, applied: Boolean(source) };
    });
    commands.register("source.updated", async ({ source }) => {
      if (source) await manager.applySourcesSnapshot([source], { merge: true });
      return { ok: true, applied: Boolean(source) };
    });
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
    ws.onCommand(async (command) => {
      const handled = sourceHandlers.handle(command) ?? commands.handle(command);
      if (handled === undefined) throw new Error(`Unhandled collector command ${command.type}`);
      return handled;
    });
    ws.connect();
    await waitFor(() => ws.isAuthenticated(), "the collector connected");
    return {
      engine,
      stop: async () => {
        ws.disconnect();
        const drain = await engine.stopSyncLoopAndDrain();
        if (drain.timedOut) throw new Error("the collector's sync did not stop");
        for (const { source } of engine.registeredSources()) await source.instance.dispose?.();
      },
    };
  };
  const stopCollector = async (): Promise<void> => {
    await collector?.stop();
    collector = undefined;
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-content-pass-e2e-"));
    root = join(scratch, "Mail", "example");
    harness = new MultiCollectorHarness({ labFeatures: ["imageUnderstanding"] });
    await harness.start();
    const paired = await admin<{ device: { id: string }; token: string }>("/admin/devices", {
      method: "POST",
      body: JSON.stringify({
        name: "mail-host",
        kind: "collector",
        scopes: ["read", "write:*", "admin"],
        capabilities: CAPABILITIES,
      }),
    });
    deviceToken = paired.token;
    deviceId = paired.device.id;

    const inbox = join(root, "INBOX");
    createMailbox(inbox);
    const jpeg = async (filename: string, background: string) => ({
      filename,
      mimeType: "image/jpeg",
      content: await photo(background),
    });
    const messages = [
      mail("harbour", "Weekend by the harbour", [
        await jpeg("harbour.jpg", "#7aa0c4"),
        { filename: "lease.pdf", mimeType: "application/pdf", content: Buffer.from("%PDF-1.4 x") },
      ]),
      mail("garden", "Garden plot", [await jpeg("garden.jpg", "#5c8a4e")]),
      mail("agenda", "Board meeting agenda"),
    ];
    for (const [i, message] of messages.entries())
      deliverMessage(inbox, `1772443800.${i}.host`, message, { flags: "S" });

    collector = await startCollector(CAPABILITIES);
    const resolved = await admin<{ accountId: string }>("/admin/sources/resolve-account", {
      method: "POST",
      body: JSON.stringify({ deviceId, descriptorId: SOURCE_TYPE, params: { path: root } }),
    });
    sourceId = `${SOURCE_TYPE}:${resolved.accountId}`;
    await admin("/admin/sources/add", {
      method: "POST",
      body: JSON.stringify({
        deviceId,
        descriptorId: SOURCE_TYPE,
        accountIds: [resolved.accountId],
        params: { path: root },
        settings: { documentPreviews: false },
      }),
    });
    await waitFor(
      () => collector!.engine.getSourcesById(sourceId).length === 1,
      "the collector registered the Maildir source",
    );
    await sync();
  }, 180_000);

  afterAll(async () => {
    try {
      await stopCollector();
    } finally {
      await harness?.destroy();
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  });

  test("a source whose settings keep no copies offers its PDFs alone", async () => {
    expect(rows().map((row) => row.title)).toEqual([
      "Board meeting agenda",
      "Garden plot",
      "Weekend by the harbour",
      "garden.jpg",
      "harbour.jpg",
      "lease.pdf",
    ]);
    expect(await withCopy()).toEqual([]);
    const source = await listed();
    expect(source.resyncContents).toEqual([{ content: "pdfs", narrow: true }]);
    expect(source.contentPasses).toBeUndefined();
    await expect(resync({ mode: "in-place", content: "pictures" })).rejects.toThrow(
      "RESYNC_CONTENT_NOT_OFFERED",
    );
  });

  test("a gateway from before content passes offers the pictures once it is updated", async () => {
    const view = await admin<{ revision: string }>(
      `/admin/sources/${encodeURIComponent(sourceId)}/settings`,
    );
    await admin(`/admin/sources/${encodeURIComponent(sourceId)}/settings`, {
      method: "PATCH",
      body: JSON.stringify({ expectedRevision: view.revision, set: { documentPreviews: true } }),
    });
    // Everything after this happens with the collector away.
    await stopCollector();
    await harness.restartGateway({
      whileStopped: async () => {
        const db = new Database(harness.getDbPath());
        try {
          db.exec("DROP TABLE source_content_passes");
          const forget = db.prepare("DELETE FROM applied_migrations WHERE key = ?");
          for (const key of MIGRATIONS) expect(forget.run(key).changes).toBe(1);
        } finally {
          db.close();
        }
      },
    });
    expect(await pass()).toEqual({
      content: "pictures",
      state: "offered",
      seen: 0,
      added: 0,
      failed: 0,
    });
  }, 120_000);

  test("a pass asked for while the collector is away runs when it returns, and only adds copies", async () => {
    // The owner removed one picture for good before asking.
    const removed = rows().find((row) => row.title === "garden.jpg")!;
    await admin(`/documents/${removed.id}`, { method: "DELETE" });
    const stored = rows();
    const position = cursor();
    extracted.length = 0;

    expect(await resync({ mode: "in-place", content: "pictures" })).toMatchObject({
      ok: true,
      mode: "in-place",
      scope: "source",
      content: "pictures",
      narrow: true,
      deviceIds: [],
    });
    expect((await pass())?.state).toBe("waiting");
    expect(cursor()).toBe(position);

    collector = await startCollector(CAPABILITIES);
    await waitFor(async () => (await pass())?.state === "done", "the pictures pass finished");
    await waitFor(async () => (await withCopy()).length > 0, "a small copy arrived");

    expect(await withCopy()).toEqual(["harbour.jpg"]);
    expect(rows()).toEqual(stored);
    expect(extracted).toEqual([]);

    // Ordinary syncs and their snapshots leave it all where it is.
    await sync();
    await sync();
    expect(rows()).toEqual(stored);
    expect(await withCopy()).toEqual(["harbour.jpg"]);
  }, 120_000);

  test("a collector that reads no content alone reads the whole source again, and the answer says so", async () => {
    await waitFor(() => status()?.state === "idle", "the source is idle");
    await stopCollector();
    collector = await startCollector(OLDER_CAPABILITIES);
    await waitFor(
      async () => (await listed()).resyncContents?.every((entry) => !entry.narrow) === true,
      "the listing says the whole source is read",
    );
    expect((await listed()).resyncContents).toEqual([
      { content: "pictures", narrow: false, note: "whole-source" },
      { content: "pdfs", narrow: false, note: "whole-source" },
    ]);
    await sync();
    const ids = rows().map((row) => [row.id, row.title]);
    extracted.length = 0;

    const answer = await resync({ mode: "in-place", content: "pdfs" });
    expect(answer).toMatchObject({ mode: "in-place", content: "pdfs", narrow: false });
    await waitFor(
      () => extracted.includes("application/pdf") && status()?.state === "idle",
      "the whole source was read again",
    );
    // Pictures too: nothing was read alone.
    expect(extracted).toContain("image/jpeg");
    await waitFor(
      async () =>
        (await listed()).contentPasses?.find((entry) => entry.content === "pdfs")?.state === "done",
      "the PDFs count as read",
    );
    expect(rows().map((row) => [row.id, row.title])).toEqual(ids);
  }, 120_000);
});
