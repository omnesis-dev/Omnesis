// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { isEntryScript } from "../lib/is-entry-script.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { loopbackUrl, requestJson } from "./wire-process.mjs";

const fixtureType = "upgrade-wire";
const fixtureAccount = "fixture";
export const fixtureSource = `${fixtureType}:${fixtureAccount}`;

async function load(checkout, path) {
  return import(pathToFileURL(join(checkout, path)).href);
}

async function until(check, message, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(message);
}

async function sync(checkout, input) {
  const [{ GatewayWsClient, HttpGatewayClient }, { SyncEngine }, fixtures, sdk, core] =
    await Promise.all([
      load(checkout, "packages/gateway-client/src/index.ts"),
      load(checkout, "packages/collector/src/sync-engine.ts"),
      load(checkout, "packages/collector/src/e2e/mock-source.ts"),
      load(checkout, "packages/source-sdk/src/index.ts"),
      load(checkout, "packages/core/src/index.ts"),
    ]);
  const account = input.accountId ?? fixtureAccount;
  const hostname = input.hostname ?? "upgrade-collector.example.org";
  const sourceId = `${fixtureType}:${account}`;
  const source = new fixtures.MockSource({
    sourceType: fixtureType,
    providerType: fixtureType,
    accountId: account,
  });
  const descriptor = fixtures.createMockDescriptor(fixtureType, fixtureType);
  let receivedCursor;
  source.setSyncFn(async (cursor) => {
    receivedCursor = cursor;
    if (input.expectedBookmark !== undefined)
      assert.equal(
        cursor?.bookmark,
        input.expectedBookmark,
        "Historical cursor must reach the source unchanged",
      );
    return {
      documents: input.externalIds.map((externalId) => ({
        providerId: sourceId,
        sourceId,
        externalId,
        title: `Upgrade compatibility ${externalId}`,
        content: `${input.content ?? "Invented upgrade compatibility content"} ${externalId}.`,
        contentHash: `wire-${externalId}`,
        metadata: {},
        sourceCreatedAt: "2026-01-01T00:00:00Z",
        sourceUpdatedAt: "2026-01-01T00:00:00Z",
      })),
      deletedExternalIds: [],
      cursor: { bookmark: input.bookmark },
      hasMore: false,
    };
  });
  const gateway = new HttpGatewayClient(input.gatewayUrl, input.token);
  const engine = new SyncEngine(gateway);
  engine.registerProvider(fixtures.createMockProvider(fixtureType, account, [source]));
  const ws = new GatewayWsClient(input.gatewayUrl, input.token, {
    capabilities: {
      hostname,
      platform: "linux",
      version: input.clientVersion,
      hostableSourceTypes: [fixtureType],
      sourceContract: core.SOURCE_CONTRACT_WIRE_RANGE,
    },
  });
  ws.onCommand((command) => {
    if (command.type === "source.descriptors")
      return Promise.resolve({
        descriptors: [sdk.serializeDescriptor(descriptor)],
        hostname,
      });
    if (command.type === "sources.snapshot") return Promise.resolve({ ok: true, applied: true });
    // A changed setting reaches the source's collector as its updated record.
    if (command.type === "source.updated") return Promise.resolve({ ok: true, applied: true });
    if (command.type === "source.sync")
      return Promise.resolve({ ok: true, triggered: 0, skipped: 0, disabled: 0 });
    return Promise.reject(new Error(`Unexpected wire probe collector command: ${command.type}`));
  });
  try {
    ws.connect();
    await until(() => ws.isAuthenticated(), "Historical/current collector WS did not authenticate");
    const registration = await gateway.bulkUpsertSources([
      { type: fixtureType, accountId: account, enabled: true },
    ]);
    assert.equal(
      registration.errors.length,
      0,
      "Source registration must succeed through its version's real HTTP client",
    );
    await engine.startSyncLoop(
      { sources: { [sourceId]: { enabled: true } }, defaultSyncInterval: "999999s" },
      { skipInitialSync: true },
    );
    await engine.pushLinkDeclarations([]);
    let completed;
    const completion = new Promise((resolve, reject) => {
      completed = setTimeout(
        () => reject(new Error("Historical/current SyncEngine did not finish its sync")),
        60_000,
      );
      engine.onStatusChange((change) => {
        ws.emitEvent("sync.status", {
          sourceId: change.sourceId,
          state:
            change.event === "sync.completed"
              ? "completed"
              : change.event === "sync.error"
                ? "error"
                : "syncing",
          ...(change.status.progress ? { progress: change.status.progress } : {}),
        });
        if (change.event === "sync.error")
          reject(new Error("Historical/current SyncEngine reported a sync error"));
        if (change.event === "sync.completed") resolve();
      });
    });
    try {
      const triggered = engine.triggerSync(sourceId);
      assert.ok(!triggered.error, "Sync dispatch must accept the registered source");
      await completion;
    } finally {
      clearTimeout(completed);
    }
    const state = await gateway.getSyncState(sourceId);
    assert.equal(state?.cursor?.bookmark, input.bookmark, "Gateway must persist the source cursor");
    if (input.lifecyclePath) {
      const signal = async (phase) =>
        writeFile(`${input.lifecyclePath}.${phase}`, "ready", { mode: 0o600 });
      const signalled = async (phase) => {
        try {
          await readFile(`${input.lifecyclePath}.${phase}`);
          return true;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          return false;
        }
      };
      await signal("ready");
      await until(
        () => signalled("gateway-stopped"),
        "Gateway replacement was not started",
        180_000,
      );
      await until(
        () => !ws.isAuthenticated(),
        "Running old collector did not observe gateway shutdown",
        180_000,
      );
      await signal("disconnected");
      await until(
        () => ws.isAuthenticated(),
        "Running old collector did not reconnect to upgraded gateway",
        120_000,
      );
      const who = await requestJson(input.gatewayUrl, input.token, "/whoami");
      assert.ok(
        JSON.stringify(who).includes(input.deviceId),
        "Reconnected collector lost its original identity",
      );
      const previousBookmark = input.bookmark;
      input.expectedBookmark = previousBookmark;
      input.bookmark += 1;
      const resumed = engine.triggerSync(sourceId);
      assert.ok(
        !resumed.error,
        "Running historical collector must resume its source after reconnect",
      );
      await until(
        async () => {
          const resumedState = await gateway.getSyncState(sourceId);
          return resumedState?.cursor?.bookmark === input.bookmark;
        },
        "Running historical collector did not commit its next incremental cursor",
        60_000,
      );
      assert.equal(
        receivedCursor?.bookmark,
        previousBookmark,
        "Running collector lost its pre-upgrade cursor",
      );
      await signal("reconnected");
      await until(
        () => signalled("finish"),
        "Persistent collector lifecycle was not completed",
        180_000,
      );
      assert.equal(
        ws.isAuthenticated(),
        true,
        "Historical collector must remain connected beside upgraded peers",
      );
    }
    return {
      sourceId,
      bookmark: input.bookmark,
      receivedCursor: receivedCursor ?? null,
      wsAuthenticated: true,
    };
  } finally {
    try {
      await engine.stopSyncLoopAndDrain(5_000);
    } finally {
      ws.disconnect();
    }
  }
}

async function mcp(checkout, input) {
  const helper = await load(checkout, "packages/collector/src/e2e/mcp-oauth-helper.ts");
  let authorized;
  if (input.mode === "mcp-seed") {
    authorized = await helper.authorizeMcpClient(
      { gatewayUrl: input.gatewayUrl, apiKey: input.adminToken },
      {
        principalName: "Upgrade fixture reader",
        grantName: "Upgrade fixture direct access",
        credentialLabel: "Upgrade fixture credential",
        capabilities: ["direct"],
        rules: [
          { capability: "direct", sources: { mode: "allowlist", sourceIds: [fixtureSource] } },
        ],
      },
    );
    await writeFile(
      input.credentialsFile,
      JSON.stringify({
        tokens: authorized.provider.savedTokens,
        client: authorized.provider.savedClientInformation,
        principalId: authorized.principalId,
        grantId: authorized.grantId,
        credentialId: authorized.credentialId,
      }),
      { mode: 0o600 },
    );
  } else {
    const saved = JSON.parse(await readFile(input.credentialsFile, "utf8"));
    if (input.refresh) {
      const refreshed = await fetch(`${input.gatewayUrl}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: saved.tokens.refresh_token,
          client_id: saved.client.client_id,
          resource: `${input.gatewayUrl}/mcp`,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      assert.equal(
        refreshed.status,
        200,
        "A refresh token issued by the historical gateway must remain usable after upgrade",
      );
      saved.tokens = await refreshed.json();
      assert.ok(
        saved.tokens.access_token && saved.tokens.refresh_token,
        "Refresh must retain a usable OAuth token pair",
      );
      await writeFile(input.credentialsFile, JSON.stringify(saved), { mode: 0o600 });
    }
    const provider = new helper.InMemoryOAuthClientProvider();
    provider.saveClientInformation(saved.client);
    provider.saveTokens(saved.tokens);
    const client = helper.clientFor("upgrade-historical-oauth-client");
    const transport = helper.transportFor(input.gatewayUrl, provider);
    await client.connect(transport);
    authorized = { client, transport, provider };
  }
  try {
    const tools = await authorized.client.listTools();
    assert.ok(
      tools.tools.some((tool) => tool.name === "fetch_many"),
      "Existing direct grant must still advertise its read tools",
    );
    assert.ok(
      !tools.tools.some((tool) => tool.name === "add_note"),
      "Direct-only grant must not acquire Notes",
    );
    const fetched = await authorized.client.callTool({
      name: "fetch_many",
      arguments: { documents: [{ documentId: input.allowedDocumentId }] },
    });
    assert.notEqual(fetched.isError, true, "Existing direct grant must retain its allowed read");
    assert.ok(
      JSON.stringify(fetched).includes(input.allowedDocumentId),
      "Allowed document must survive the real MCP fetch",
    );
    const denied = await authorized.client.callTool({
      name: "fetch_many",
      arguments: { documents: [{ documentId: input.deniedDocumentId }] },
    });
    assert.equal(
      denied.structuredContent?.items?.[0]?.kind,
      "error",
      "Existing source allowlist must refuse another source document",
    );
    assert.ok(
      !JSON.stringify(denied).includes("Secret fixture excluded from direct grant"),
      "Existing source allowlist must not disclose another source's document",
    );
    let notesRefused = false;
    try {
      const forbidden = await authorized.client.callTool({
        name: "add_note",
        arguments: {
          id: "5df9e7a2-9965-4340-b7a0-01181ec98726",
          text: "Invented forbidden fixture note",
        },
      });
      notesRefused = forbidden.isError === true;
    } catch (error) {
      notesRefused =
        error.code === -32602 ||
        /tool.*(?:not found|unknown)|unknown.*tool|not.*available/i.test(error.message);
    }
    assert.ok(notesRefused, "Direct-only credential must still refuse Notes writes");
    const saved = JSON.parse(await readFile(input.credentialsFile, "utf8"));
    const who = await requestJson(input.gatewayUrl, input.adminToken, "/admin/access");
    const principal = who.principals.find((entry) => entry.id === saved.principalId);
    const grant = principal?.grants.find((entry) => entry.id === saved.grantId);
    assert.ok(
      grant?.credentials.some((entry) => entry.id === saved.credentialId && !entry.revokedAt),
      "Credential, grant and principal identities must survive the gateway upgrade",
    );
    return { allowedRead: true, deniedSource: true, deniedNotes: true, originalGrant: true };
  } finally {
    await Promise.allSettled([authorized.client.close(), authorized.transport.close()]);
  }
}

export async function runActor(checkout, input) {
  loopbackUrl(input.gatewayUrl);
  return input.mode === "sync" ? sync(checkout, input) : mcp(checkout, input);
}

if (isEntryScript(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 3 || !args.every(isAbsolute))
    throw new Error("Wire actor requires absolute checkout, input and output paths");
  const [checkout, inputPath, outputPath] = args;
  const input = JSON.parse(await readFile(inputPath, "utf8"));
  const result = await runActor(checkout, input);
  await writeFile(outputPath, JSON.stringify(result), { mode: 0o600 });
}
