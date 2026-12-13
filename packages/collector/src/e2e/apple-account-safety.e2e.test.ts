// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Account verification around the real Apple call-log reader and collector
 * page writer. The only substituted boundaries are the operating system's
 * account answer and the provider's local database paths; the source factory,
 * account guard, cursor envelope, SyncEngine and gateway remain real.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import appleDefinition, {
  AppleAccountResolver,
  AppleProvider,
  resolveHostAppleAccount,
  type AppleAccountsRead,
} from "@omnesis/provider-apple";
import { AccountId, SourceType } from "@omnesis/types";
import { extractDescriptors } from "../source-descriptors.js";
import { buildSourceToProviderMap } from "../source-config-reconciler.js";
import { setupSources } from "../source-instantiator.js";
import { SyncEngine } from "../sync-engine.js";
import { MultiCollectorHarness } from "./multi-collector-harness.js";

const ACCOUNT = "owner@example.com";
const SOURCE_TYPE = "apple-call-log";
const SOURCE_ID = `${SOURCE_TYPE}:${ACCOUNT}`;

interface StoredDocument {
  id: string;
  external_id: string;
  content: string;
}

describe("Apple account loss preserves indexed data and cursor", () => {
  let harness: MultiCollectorHarness;
  let scratch: string;
  let calls: Database.Database;
  let provider: AppleProvider;
  let engine: SyncEngine;
  let database: AppleAccountsRead;

  const signedIn = (): AppleAccountsRead => ({
    kind: "ok",
    path: "/fixture/Accounts4.sqlite",
    accounts: [
      {
        accountId: ACCOUNT,
        uuid: "0A1B2C3D-0000-4000-8000-00000000AAAA",
        active: true,
        authenticated: true,
        topLevel: true,
      },
    ],
  });
  const readGateway = <T>(read: (db: Database.Database) => T): T => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  };
  const documents = (): StoredDocument[] =>
    readGateway((db) =>
      db
        .prepare<[string], StoredDocument>(
          "SELECT id, external_id, content FROM documents WHERE source_id = ? ORDER BY external_id",
        )
        .all(SOURCE_ID),
    );
  const cursor = () =>
    readGateway(
      (db) =>
        db
          .prepare<[string], { cursor: string }>(
            "SELECT cursor FROM sync_state WHERE source_id = ? AND device_id = ''",
          )
          .get(SOURCE_ID)?.cursor,
    );
  const absences = () =>
    readGateway(
      (db) =>
        db
          .prepare<[string], { count: number }>(
            "SELECT COUNT(*) AS count FROM document_absences WHERE source_id = ?",
          )
          .get(SOURCE_ID)!.count,
    );
  const sync = async (): Promise<void> => {
    const source = engine.getSourcesById(SOURCE_ID)[0];
    if (!source) throw new Error("The configured Apple source was not registered");
    await engine.syncSource(source);
  };
  const insertCall = (name: string): void => {
    calls
      .prepare(
        `INSERT INTO ZCALLRECORD VALUES
         (1, 'fixture-call', '+15550100142', ?, 805453920, 60, 1, 0, NULL, 'com.apple.Telephony', 1, 0)`,
      )
      .run(name);
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-apple-account-safety-"));
    const callLogDbPath = join(scratch, "CallHistory.storedata");
    calls = new Database(callLogDbPath);
    calls.exec(`
      CREATE TABLE ZCALLRECORD (
        Z_PK INTEGER PRIMARY KEY, ZUNIQUE_ID TEXT, ZADDRESS TEXT, ZNAME TEXT,
        ZDATE REAL, ZDURATION REAL, ZORIGINATED INTEGER, ZANSWERED INTEGER,
        ZDISCONNECTED_CAUSE INTEGER, ZSERVICE_PROVIDER TEXT, ZCALLTYPE INTEGER,
        ZCALL_CATEGORY INTEGER
      );
    `);
    insertCall("Fictional caller");
    database = signedIn();
    vi.spyOn(AppleAccountResolver.prototype, "resolveMobileMeAccounts").mockReturnValue(new Map());
    vi.spyOn(AppleAccountResolver.prototype, "readAccountsDatabase").mockImplementation(
      () => database,
    );
    provider = new AppleProvider({
      accountId: ACCOUNT,
      callLogDbPath,
      notesDbPath: join(scratch, "no-notes"),
      remindersDirPath: join(scratch, "no-reminders"),
      imessageDbPath: join(scratch, "no-messages"),
      contactsDirPath: join(scratch, "no-contacts"),
      calendarDbPath: join(scratch, "no-calendar"),
      voicemailDbPath: join(scratch, "no-voicemail"),
    });
    await provider.initialize();
    await provider.authenticate();
    harness = new MultiCollectorHarness({
      extraGatewayEnv: { OMNESIS_SYNTHETIC: "1" },
      gatewayConfig: {
        gateway: { snapshotAbsence: { minObservations: 2, minAge: "1ms", deletionGrace: "1ms" } },
      },
    });
    await harness.start();
    const collector = await harness.addCollector({
      name: "apple-fixture",
      hostableSourceTypes: [SOURCE_TYPE],
    });
    const gateway = new HttpGatewayClient(harness.gatewayUrl, collector.token);
    expect(
      (
        await gateway.bulkUpsertSources([
          { type: SourceType(SOURCE_TYPE), accountId: AccountId(ACCOUNT), enabled: true },
        ])
      ).errors,
    ).toEqual([]);
    engine = new SyncEngine(gateway);
    const definition = {
      ...appleDefinition,
      supportedPlatforms: undefined,
      discover: async () => [resolveHostAppleAccount(new AppleAccountResolver())],
      createContext: async () => ({ provider, dataCutoff: undefined, phoneRegion: undefined }),
    };
    const descriptors = extractDescriptors(definition);
    const configDir = join(scratch, "collector");
    // A previous configuration must never become evidence of current ownership.
    mkdirSync(join(configDir, "apple", ACCOUNT), { recursive: true });
    expect(
      await setupSources(
        {
          definitions: [definition],
          descriptors,
          sourceToProvider: buildSourceToProviderMap(descriptors),
          config: { sources: {}, defaultSyncInterval: "999999s" },
          gateway,
          engine,
          configDir,
        },
        { [SOURCE_ID]: { enabled: true } },
      ),
    ).toEqual([]);
    await sync();
    expect(documents()).toHaveLength(1);
    expect(documents()[0].content).toContain("Fictional caller");
    expect(cursor()).toBeDefined();
  }, 120_000);

  afterAll(async () => {
    await engine?.stopSyncLoopAndDrain();
    await provider?.disconnect();
    calls?.close();
    vi.restoreAllMocks();
    await harness?.destroy();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }, 30_000);

  test("sign-out and denied reads cannot overwrite records or send absence snapshots; recovery keeps identity", async () => {
    const retained = documents();
    const bookmark = cursor();
    calls.prepare("UPDATE ZCALLRECORD SET ZNAME = 'Different fictional caller'").run();

    for (const unavailable of [
      { kind: "ok", path: "/fixture/Accounts4.sqlite", accounts: [] },
      { kind: "denied", message: "Operation not permitted" },
    ] satisfies AppleAccountsRead[]) {
      database = unavailable;
      await sync();
      expect(
        engine.getStatuses().find((status) => status.sourceId === SOURCE_ID)?.lastError,
      ).toBeTruthy();
      expect(documents()).toEqual(retained);
      expect(cursor()).toBe(bookmark);

      calls.prepare("DELETE FROM ZCALLRECORD").run();
      // More failed cycles than the gateway needs for corroborated deletion.
      for (let cycle = 0; cycle < 3; cycle++) await sync();
      expect(absences()).toBe(0);
      expect(cursor()).toBe(bookmark);
      await harness.json("/admin/background/run/absence.sweep", { method: "POST" });
      expect(documents()).toEqual(retained);
      insertCall("Different fictional caller");
    }

    database = signedIn();
    await sync();
    expect(
      engine.getStatuses().find((status) => status.sourceId === SOURCE_ID)?.lastError,
    ).toBeUndefined();
    expect(documents()).toHaveLength(1);
    expect(documents()[0].id).toBe(retained[0].id);
    expect(documents()[0].content).toContain("Different fictional caller");
    expect(documents()[0].content).not.toBe(retained[0].content);
    expect(cursor()).not.toBe(bookmark);
  }, 60_000);
});
