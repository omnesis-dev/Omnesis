// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The real Enable Banking, Lunch Flow and Plaid sources end to end: a real
 * gateway, a real collector (source manager, sync engine and command channel),
 * and the real clients talking HTTP to stand-ins for the three APIs.
 *
 * Each bridge is driven through what banks do that a single clean sync never
 * shows: identifiers that change, an account that stops answering, pages that
 * are invalidated halfway. What is asserted is what the owner would see — the
 * rows, the documents and the warnings the gateway holds afterwards.
 */

import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { ensureInstallRootKey, writeProviderCredentials } from "@omnesis/core";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import enableBankingDefinition from "@omnesis/provider-enable-banking";
import lunchflowDefinition from "@omnesis/provider-lunchflow";
import plaidDefinition, { saveItemCredential } from "@omnesis/provider-plaid";
import { parseFieldsAnswer } from "@omnesis/source-sdk";
import { fakeProviderHost } from "@omnesis/source-sdk/testing";
import { SourceType } from "@omnesis/types";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { toSyncStatusPayload } from "../sync-status-payload.js";
import { createCommandDispatch } from "../ws-command-dispatch.js";
import { BankBridges, ebError, lfError, plaidError } from "./bank-bridges-fixture.js";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import type { AuthResult, AuthSession } from "@omnesis/source-sdk";
import type { EbRow } from "./bank-bridges-fixture.js";

const DEFINITIONS = [enableBankingDefinition, lunchflowDefinition, plaidDefinition];
const DESCRIPTORS = DEFINITIONS.flatMap((definition) => extractDescriptors(definition));

const CAPABILITIES = {
  hostname: "bank-host.example.com",
  platform: "linux",
  hostableSourceTypes: DESCRIPTORS.map((d) => SourceType(d.id)),
  memberScopedParams: Object.fromEntries(
    DESCRIPTORS.map((d) => [d.id, d.memberScopedParamNames ?? []]),
  ),
};

/** The UTC day `daysAgo` days back. */
const day = (daysAgo: number): string =>
  new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);

describe("real bank sources through a real collector", () => {
  const bridges = new BankBridges();
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  let harness: MultiCollectorHarness;
  let configDir: string;
  let engine: SyncEngine;
  let ws: GatewayWsClient;
  let deviceId: string;

  const readDb = <T>(read: (db: Database.Database) => T): T => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  };
  const documents = (sourceId: string): string[] =>
    readDb((db) =>
      db
        .prepare<[string], { external_id: string }>(
          "SELECT external_id FROM documents WHERE source_id = ? ORDER BY external_id",
        )
        .all(sourceId)
        .map((row) => row.external_id),
    );
  /** The warnings the owner sees beside the source. */
  const warnings = (sourceId: string): { code?: string; subject?: string }[] =>
    readDb((db) =>
      db
        .prepare<[string], { issues_json: string }>(
          "SELECT issues_json FROM source_sync_issues WHERE source_id = ?",
        )
        .all(sourceId)
        .flatMap((row) => JSON.parse(row.issues_json) as { code?: string; subject?: string }[])
        .map(({ code, subject }) => ({ code, subject })),
    );
  /** A sync's warnings follow its pages in their own event. */
  const expectWarnings = (
    sourceId: string,
    expected: { code?: string; subject?: string }[],
  ): Promise<void> =>
    vi.waitFor(() => expect(warnings(sourceId)).toEqual(expected), {
      timeout: 10_000,
      interval: 50,
    });
  const sql = async (query: string): Promise<unknown[][]> =>
    (
      await harness.json<{ rows: unknown[][] }>("/analytics/sql", {
        method: "POST",
        body: JSON.stringify({ sql: query }),
      })
    ).rows;

  const stateOf = (sourceId: string) =>
    engine.getStatuses().find((status) => status.sourceId === sourceId);
  const lastSynced = (sourceId: string): string | null =>
    readDb(
      (db) =>
        db
          .prepare<[string], { last_synced_at: string | null }>(
            "SELECT last_synced_at FROM sync_state WHERE source_id = ?",
          )
          .get(sourceId)?.last_synced_at ?? null,
    );
  /** Run one whole sync and wait for its last page to commit. */
  const sync = async (sourceId: string): Promise<void> => {
    await waitForCondition(
      () => Promise.resolve(stateOf(sourceId)?.state === "idle"),
      30_000,
      `${sourceId} is idle`,
    );
    const before = lastSynced(sourceId);
    expect(engine.triggerSync(sourceId, {}).error).toBeUndefined();
    await waitForCondition(
      () =>
        Promise.resolve(lastSynced(sourceId) !== before && stateOf(sourceId)?.state !== "syncing"),
      30_000,
      `${sourceId} synced`,
    );
    expect(stateOf(sourceId)?.lastError).toBeUndefined();
  };
  const addSource = async (descriptorId: string, accountId: string): Promise<string> => {
    await harness.json("/admin/sources/add", {
      method: "POST",
      body: JSON.stringify({ deviceId, descriptorId, accountIds: [accountId], params: {} }),
    });
    const sourceId = `${descriptorId}:${accountId}`;
    await waitForCondition(
      () => Promise.resolve(engine.getSourcesById(sourceId).length === 1),
      15_000,
      `${sourceId} registered`,
    );
    engine.stopSyncLoop();
    return sourceId;
  };
  /** The provider's own sign-in, answered as the owner would answer it. */
  const signIn = (
    definition: { authenticate?: (session: AuthSession) => Promise<AuthResult> },
    answers: Record<string, string>,
  ): Promise<AuthResult> =>
    definition.authenticate!({
      reason: "connect",
      flowId: "flow",
      supplied: {},
      host: { ...fakeProviderHost({ now: () => new Date() }), configDir },
      canShow: () => true,
      show: () => {},
      ask: (challenge) => {
        if (challenge.kind !== "fields") return Promise.resolve({ code: "approved" }) as never;
        const parsed = parseFieldsAnswer(challenge, answers);
        if (!parsed.ok) return Promise.reject(new Error(parsed.issues.join("; "))) as never;
        return Promise.resolve(parsed.value) as never;
      },
    });

  beforeAll(async () => {
    vi.stubEnv("OMNESIS_SECRET_STORE", "file");
    configDir = mkdtempSync(join(tmpdir(), "omnesis-bank-e2e-"));
    await ensureInstallRootKey({ configDir, backend: "file" });
    await bridges.start(publicKey);
    harness = new MultiCollectorHarness({ labFeatures: [] });
    await harness.start();
    const paired = await harness.json<{ device: { id: string }; token: string }>("/admin/devices", {
      method: "POST",
      body: JSON.stringify({
        name: "bank-host",
        kind: "collector",
        scopes: ["read", "write:*", "admin"],
        capabilities: CAPABILITIES,
      }),
    });
    deviceId = paired.device.id;
    const gateway = new HttpGatewayClient(harness.gatewayUrl, paired.token);
    engine = new SyncEngine(gateway);
    const manager = new SourceManager(
      engine,
      gateway,
      { sources: {}, defaultSyncInterval: "999999s" },
      { definitions: DEFINITIONS, descriptors: DESCRIPTORS, configDir },
    );
    ws = new GatewayWsClient(harness.gatewayUrl, paired.token, { capabilities: CAPABILITIES });
    const sources = createSourceWsHandlers({
      sourceManager: manager,
      gateway,
      emitEvent: (type, payload) => ws.emitEvent(type, payload),
    });
    const commands = createCommandDispatch();
    commands.register("sources.snapshot", async (payload) => {
      await manager.applySourcesSnapshot(payload.sources);
      return { ok: true, applied: payload.sources.length };
    });
    for (const command of ["source.added", "source.updated"] as const) {
      commands.register(command, async ({ source }) => {
        if (source) await manager.applySourcesSnapshot([source], { merge: true });
        return { ok: true, applied: Boolean(source) };
      });
    }
    ws.onCommand(async (command) => {
      const handled = sources.handle(command) ?? commands.handle(command);
      if (handled === undefined) throw new Error(`Unhandled collector command ${command.type}`);
      return handled;
    });
    engine.onStatusChange((change) => ws.emitEvent("sync.status", toSyncStatusPayload(change)));
    ws.connect();
    await waitForCondition(
      () => Promise.resolve(ws.isAuthenticated()),
      10_000,
      "collector connected",
    );
  }, 120_000);

  afterAll(async () => {
    ws?.disconnect();
    await engine?.stopSyncLoopAndDrain();
    await harness?.destroy();
    await bridges.stop();
    vi.unstubAllEnvs();
    if (configDir) rmSync(configDir, { recursive: true, force: true });
  }, 30_000);

  describe("Enable Banking", () => {
    let sourceId: string;
    const bank = bridges.enableBanking;
    const purchase = (daysAgo: number, amount: string, overrides: Partial<EbRow> = {}): EbRow => ({
      entry_reference: `ref-${daysAgo}-${amount}`,
      booking_date: day(daysAgo),
      value_date: day(daysAgo),
      transaction_amount: { currency: "EUR", amount },
      credit_debit_indicator: "DBIT",
      status: "BOOK",
      creditor: { name: "Northstar Hardware" },
      remittance_information: ["Shelf brackets"],
      ...overrides,
    });
    const rows = () =>
      sql(
        "SELECT account_key, CAST(amount AS VARCHAR) FROM bank_transactions ORDER BY account_key, amount",
      );

    test("connects a bank whose currency accounts share one identity and reads its full history", async () => {
      bank.accounts = [
        { uid: "uid-eur", identification_hash: "hash-1", currency: "EUR", name: "Everyday" },
        { uid: "uid-usd", identification_hash: "hash-1", currency: "USD", name: "Travel" },
        // Blocked: the API leaves the uid out.
        { identification_hash: "hash-2", currency: "EUR", name: "Old savings" },
      ];
      bank.transactions.set("uid-eur", [
        purchase(2, "10.00"),
        purchase(3, "20.00"),
        purchase(400, "30.00"),
      ]);
      bank.transactions.set("uid-usd", [
        purchase(4, "40.00", { transaction_amount: { currency: "USD", amount: "40.00" } }),
      ]);
      bank.balances.set("uid-eur", [
        { balance_type: "CLBD", balance_amount: { currency: "EUR", amount: "100.00" } },
      ]);
      bank.balances.set("uid-usd", [
        { balance_type: "CLBD", balance_amount: { currency: "USD", amount: "50.00" } },
      ]);

      await writeProviderCredentials(
        "enable-banking",
        {
          application_id: bank.applicationId,
          private_key: privateKey,
          redirect_url: "https://gateway.example.com/oauth/callback",
        },
        configDir,
      );
      const result = await signIn(enableBankingDefinition, {
        country: "DE",
        bank: "Northstar Bank",
      });
      expect(result.notices?.map((n) => n.title)).toEqual(["One account cannot be read"]);

      sourceId = await addSource("enable-banking-accounts", result.accounts[0].accountId);
      await sync(sourceId);
      expect(await rows()).toEqual([
        ["hash-1", "-30.0000"],
        ["hash-1", "-20.0000"],
        ["hash-1", "-10.0000"],
        ["hash-1:USD", "-40.0000"],
      ]);
      expect(
        await sql(
          "SELECT account_key, CAST(amount AS VARCHAR) FROM bank_balances ORDER BY account_key",
        ),
      ).toEqual([
        ["hash-1", "100.0000"],
        ["hash-1:USD", "50.0000"],
      ]);
    }, 60_000);

    test("identifiers the bank re-issues replace their rows instead of doubling them", async () => {
      const noReference = (id: string) =>
        purchase(1, "5.00", { entry_reference: null, transaction_id: id });
      bank.transactions.set("uid-eur", [
        noReference("t-1"),
        purchase(2, "10.00"),
        purchase(3, "20.00"),
      ]);
      await sync(sourceId);
      const before = await rows();

      bank.transactions.set("uid-eur", [
        noReference("t-2"),
        // Another reference, and booked a day later; the value date is the same.
        purchase(2, "10.00", { entry_reference: "re-issued", booking_date: day(1) }),
        purchase(3, "20.00"),
      ]);
      await sync(sourceId);
      expect(await rows()).toEqual(before);
      expect(documents(sourceId)).toHaveLength(before.length);
      expect(documents(sourceId)).toContain("hash-1:re-issued");
      expect(documents(sourceId)).not.toContain("hash-1:ref-2-10.00");
    }, 60_000);

    test("an account the bank cannot serve is a warning, and the others still sync", async () => {
      bank.failures.set("uid-eur", ebError(400, "ASPSP_ERROR"));
      bank.transactions
        .get("uid-usd")!
        .unshift(purchase(1, "7.00", { transaction_amount: { currency: "USD", amount: "7.00" } }));
      await sync(sourceId);
      expect(await rows()).toContainEqual(["hash-1:USD", "-7.0000"]);
      await expectWarnings(sourceId, [
        { code: "transactions-unavailable", subject: "account …hash-1" },
      ]);

      bank.failures.clear();
      await sync(sourceId);
      await expectWarnings(sourceId, []);
    }, 60_000);
  });

  describe("Lunch Flow", () => {
    test("an account that fails is a warning, the others sync, and it clears on recovery", async () => {
      const lunch = bridges.lunchFlow;
      const account = (id: number, name: string) => ({
        id,
        name,
        institution_name: "Northstar Bank",
        institution_logo: null,
        provider: "gocardless",
        status: "ACTIVE",
      });
      lunch.accounts = [account(1, "Everyday"), account(2, "Savings"), account(3, "Joint")];
      for (const id of ["1", "2", "3"]) {
        lunch.transactions.set(id, [
          {
            id: `t-${id}`,
            accountId: Number(id),
            amount: -Number(id),
            currency: "GBP",
            date: day(2),
            merchant: "Riverside Grocers",
            description: "Groceries",
            isPending: false,
          },
        ]);
        lunch.balances.set(id, { amount: 100, currency: "GBP" });
      }
      lunch.failures.set("1/transactions", lfError(400, "reconnection_required"));
      lunch.failures.set("1/balance", lfError(400, "reconnection_required"));
      lunch.failures.set("2/balance", lfError(503, "balance_unavailable"));

      const result = await signIn(lunchflowDefinition, { api_key: lunch.apiKey });
      const sourceId = await addSource("lunchflow-accounts", result.accounts[0].accountId);
      const synced = () =>
        sql("SELECT account_id FROM lunchflow_transactions ORDER BY account_id").then((rows) =>
          rows.map((row) => String(row[0])),
        );
      await sync(sourceId);
      expect(await synced()).toEqual(["2", "3"]);
      expect(await sql("SELECT account_id FROM lunchflow_balances")).toHaveLength(1);
      await expectWarnings(sourceId, [{ code: "lunchflow-account-unread", subject: "Everyday" }]);

      lunch.failures.clear();
      await sync(sourceId);
      expect(await synced()).toEqual(["1", "2", "3"]);
      await expectWarnings(sourceId, []);
    }, 60_000);
  });

  describe("Plaid", () => {
    const plaid = bridges.plaid;
    let sourceId: string;
    const row = (id: string, overrides: Record<string, unknown> = {}) => ({
      transaction_id: id,
      account_id: "acct-1",
      amount: 12.34,
      iso_currency_code: "USD",
      date: day(2),
      name: "Stellar Sound",
      merchant_name: "Stellar Sound",
      pending: false,
      pending_transaction_id: null,
      ...overrides,
    });
    const ids = () =>
      sql("SELECT transaction_id FROM plaid_transactions ORDER BY transaction_id").then((rows) =>
        rows.map((r) => String(r[0])),
      );

    test("a first sync interrupted by a change starts over and leaves no stale pending row", async () => {
      plaid.accounts = [
        {
          account_id: "acct-1",
          name: "Everyday Checking",
          type: "depository",
          subtype: "checking",
          balances: { available: 90, current: 100, limit: null, iso_currency_code: "USD" },
        },
      ];
      plaid.add(row("pending-1", { pending: true }));
      plaid.add(row("a"));
      plaid.add(row("b"));
      let interrupted = false;
      plaid.onContinuation = () => {
        if (interrupted) return;
        interrupted = true;
        plaid.remove("pending-1");
        plaid.add(row("posted-1", { pending_transaction_id: "pending-1" }));
      };
      await writeProviderCredentials(
        "plaid",
        {
          client_id: plaid.clientId,
          secret: plaid.secret,
          environment: "sandbox",
          countries: "US",
        },
        configDir,
      );
      saveItemCredential(
        {
          item_id: plaid.itemId,
          access_token: plaid.accessToken,
          institution_name: "Northstar Bank",
        },
        configDir,
      );
      sourceId = await addSource("plaid", plaid.itemId);

      // The source holds for twenty seconds before it starts a run over.
      const realSetTimeout = globalThis.setTimeout;
      const timers = vi
        .spyOn(globalThis, "setTimeout")
        .mockImplementation(((run: () => void, ms?: number) =>
          realSetTimeout(run, ms === 20_000 ? 0 : ms)) as typeof setTimeout);
      try {
        await sync(sourceId);
      } finally {
        timers.mockRestore();
      }
      expect(interrupted).toBe(true);
      // The start, the page that failed, and the start again.
      expect(plaid.syncCursors[0]).toBeUndefined();
      expect(plaid.syncCursors[2]).toBeUndefined();
      expect(await ids()).toEqual(["a", "b", "posted-1"]);
      expect(documents(sourceId)).toEqual(
        ["a", "b", "posted-1"].map((id) => `${plaid.itemId}:${id}`),
      );
    }, 60_000);

    test("a balance outage does not lose a removal that happens meanwhile", async () => {
      // Move to another day, so the next sync takes a balance snapshot.
      const tomorrow = Date.now() + 86_400_000;
      vi.useFakeTimers({ toFake: ["Date"], now: tomorrow });
      try {
        plaid.failures.set("/accounts/get", plaidError("INSTITUTION_ERROR", "INSTITUTION_DOWN"));
        await sync(sourceId);
        plaid.failures.clear();
        plaid.remove("a");
        await sync(sourceId);
      } finally {
        vi.useRealTimers();
      }
      expect(await ids()).toEqual(["b", "posted-1"]);
      expect(await sql("SELECT DISTINCT snapshot_date FROM plaid_balances")).toHaveLength(2);
    }, 60_000);
  });
});
