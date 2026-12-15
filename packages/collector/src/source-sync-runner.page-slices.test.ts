// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A sync page too large for one request, committed through the real HTTP
 * client against an in-memory stand-in for `POST /documents/with-cursor`:
 * leading slices write documents without a cursor, and only the last request
 * commits the page's cursor and its end-of-page fields.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { SOURCE_CONTRACT_WIRE_RANGE, sourceParamsFingerprint } from "@omnesis/core";
import { HttpGatewayClient, requireGatewaySourceContract } from "@omnesis/gateway-client";
import { encodedJsonBytes } from "@omnesis/source-sdk";
import { SourceSyncRunner } from "./source-sync-runner.js";
import { SourceRegistry } from "./source-registry.js";
import { SyncScheduler } from "./sync-scheduler.js";
import { FileWatcherManager } from "./file-watcher-manager.js";
import type { DocumentInput, ProviderId, SourceId } from "@omnesis/types";
import type {
  GatewayClient,
  PendingStructuredPage,
  PrepareStructuredPage,
  StructuredSyncResult,
  SyncCursor,
  SyncResult,
} from "@omnesis/source-sdk";
import type { RegisteredSource } from "./sync-engine-types.js";

const URL_BASE = "https://gateway.example.com";
const HEALTH = {
  status: "ok",
  capabilities: { sourceContract: SOURCE_CONTRACT_WIRE_RANGE, documentItems: { min: 1, max: 1 } },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function message(sourceId: string, externalId: string): DocumentInput {
  return {
    providerId: sourceId as ProviderId,
    sourceId: sourceId as SourceId,
    externalId,
    title: `Message ${externalId}`,
    content: "y".repeat(600),
    contentHash: `hash-${externalId}`,
    metadata: { documentType: "email" },
    sourceCreatedAt: "2026-04-02T09:00:00Z",
    sourceUpdatedAt: "2026-04-02T09:00:00Z",
  };
}

/** A request budget that holds two of a source's messages. */
const twoMessages = (sourceId: string) => (encodedJsonBytes(message(sourceId, "m1")) + 1) * 2;

/**
 * What the with-cursor route does with a page, reduced to what this suite
 * observes: documents land on every accepted request; the cursor moves only
 * when the request carries one.
 */
class InMemoryGateway {
  documents = new Map<string, DocumentInput>();
  /** How many times each document was written. */
  writes = new Map<string, number>();
  cursor: SyncCursor | null = null;
  epoch = 0;
  requests: Array<Record<string, unknown>> = [];
  /** The 1-based with-cursor request to fail, once. */
  failRequest?: number;

  constructor(readonly sourceId: string) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, options?: RequestInit) => {
        if (path.endsWith("/health")) return Response.json(HEALTH);
        if (!path.endsWith("/documents/with-cursor")) throw new Error(`unexpected ${path}`);
        const body = JSON.parse(options!.body as string) as Record<string, unknown>;
        this.requests.push(body);
        if (this.requests.length === this.failRequest) {
          this.failRequest = undefined;
          return Response.json({ error: "connection reset by the test" }, { status: 400 });
        }
        if (body.wipeEpoch !== this.epoch)
          return Response.json({
            ingested: 0,
            reconciledDeleted: 0,
            indexCleanedRows: 0,
            rejected: true,
          });
        for (const document of (body.documents as DocumentInput[] | undefined) ?? []) {
          this.documents.set(document.externalId, document);
          this.writes.set(document.externalId, (this.writes.get(document.externalId) ?? 0) + 1);
        }
        if (body.cursor !== undefined) this.cursor = body.cursor as SyncCursor;
        return Response.json({
          ingested: (body.documents as unknown[] | undefined)?.length ?? 0,
          reconciledDeleted: 0,
          indexCleanedRows: 0,
        });
      }),
    );
  }

  client(): GatewayClient {
    const http = new HttpGatewayClient(URL_BASE, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(URL_BASE),
      pageDocumentBytes: twoMessages(this.sourceId),
    });
    const gateway = {
      getSyncState: async () =>
        this.cursor === null
          ? null
          : { sourceId: this.sourceId, cursor: this.cursor, lastSyncedAt: "2026-04-02T09:00:00Z" },
      getWipeEpoch: async () => this.epoch,
      beginSyncAttempt: async () => ++this.epoch,
      revokeSyncAttempt: async () => true,
      upsertWithCursor: (args: Parameters<GatewayClient["upsertWithCursor"]>[0]) =>
        http.upsertWithCursor(args),
      writeLeadingPageDocuments: (
        args: Parameters<NonNullable<GatewayClient["writeLeadingPageDocuments"]>>[0],
      ) => http.writeLeadingPageDocuments(args),
    };
    return gateway as unknown as GatewayClient;
  }

  cursorlessRequests(): Array<Record<string, unknown>> {
    return this.requests.filter((request) => request.cursor === undefined);
  }
}

function registryFor(source: RegisteredSource): SourceRegistry {
  const registry = new SourceRegistry(new SyncScheduler(), new FileWatcherManager(() => {}));
  registry.registerProvider({
    id: source.providerId,
    name: source.providerId,
    credentialState: () => Promise.resolve({ status: "connected" as const }),
    renewableCredential: true,
    sources: [source],
  });
  return registry;
}

function documentSource(
  id: string,
  sync: (cursor: SyncCursor | null) => Promise<SyncResult>,
): RegisteredSource {
  return {
    id: id as SourceId,
    name: id,
    providerId: id as ProviderId,
    family: { name: id },
    instance: { sync },
    factoryParamsFingerprint: sourceParamsFingerprint({}),
  };
}

const ids = (documents: unknown) => (documents as DocumentInput[]).map((d) => d.externalId);

describe("a sync page larger than one request", () => {
  const SOURCE = "synth-mail:inbox";
  const page = (cursor: SyncCursor | null): SyncResult => ({
    documents: ["m1", "m2", "m3", "m4", "m5"].map((id) => message(SOURCE, id)),
    deletedExternalIds: ["old-message"],
    presentExternalIds: ["m1", "m2", "m3", "m4", "m5"],
    cursor: { after: cursor === null ? 1 : 2 },
    hasMore: false,
    fullReadComplete: true,
  });

  test("is committed in several requests, and only the last moves the cursor", async () => {
    const gateway = new InMemoryGateway(SOURCE);
    gateway.cursor = { after: 1 };
    const source = documentSource(SOURCE, async (cursor) => page(cursor));
    await new SourceSyncRunner(gateway.client(), registryFor(source), 60_000).runOne(source);

    expect(gateway.requests.map((request) => ids(request.documents))).toEqual([
      ["m1", "m2"],
      ["m3", "m4"],
      ["m5"],
    ]);
    const [first, second, last] = gateway.requests;
    for (const slice of [first!, second!]) {
      expect(slice.cursor).toBeUndefined();
      expect(slice.hasMore).toBe(true);
      for (const field of [
        "deletedExternalIds",
        "presentExternalIds",
        "observationId",
        "watermark",
        "meta",
        "fullReadComplete",
      ])
        expect(slice).not.toHaveProperty(field);
    }
    expect(last).toMatchObject({
      cursor: { after: 2 },
      hasMore: false,
      deletedExternalIds: ["old-message"],
      presentExternalIds: ["m1", "m2", "m3", "m4", "m5"],
      fullReadComplete: true,
      watermark: { guarantee: "observation" },
    });
    expect(gateway.cursor).toEqual({ after: 2 });
    expect([...gateway.documents.keys()].sort()).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    expect(registryFor(source).getStatus(source.id)).toBeDefined();
  });

  test("a failure between requests leaves the cursor, and the next run writes the page again", async () => {
    const gateway = new InMemoryGateway(SOURCE);
    gateway.cursor = { after: 1 };
    gateway.failRequest = 2;
    const sync = vi.fn(async (cursor: SyncCursor | null) => page(cursor));
    const source = documentSource(SOURCE, sync);
    const registry = registryFor(source);
    const runner = new SourceSyncRunner(gateway.client(), registry, 60_000);

    await runner.runOne(source);
    expect(registry.getStatus(source.id)?.state).toBe("error");
    expect(gateway.cursor).toEqual({ after: 1 });
    expect([...gateway.documents.keys()].sort()).toEqual(["m1", "m2"]);

    await runner.runOne(source);
    expect(sync.mock.calls.map(([cursor]) => cursor)).toEqual([{ after: 1 }, { after: 1 }]);
    expect(gateway.cursor).toEqual({ after: 2 });
    expect([...gateway.documents.keys()].sort()).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    // The first slice was written twice, with the same content; nothing else was.
    expect(Object.fromEntries(gateway.writes)).toEqual({ m1: 2, m2: 2, m3: 1, m4: 1, m5: 1 });
  });

  test("on a source's first page the slices leave it with no cursor until the commit", async () => {
    const gateway = new InMemoryGateway(SOURCE);
    gateway.failRequest = 3;
    const sync = vi.fn(async (cursor: SyncCursor | null) => page(cursor));
    const source = documentSource(SOURCE, sync);
    const runner = new SourceSyncRunner(gateway.client(), registryFor(source), 60_000);

    await runner.runOne(source);
    expect(gateway.cursorlessRequests()).toHaveLength(2);
    expect(gateway.cursor).toBeNull();

    await runner.runOne(source);
    expect(sync.mock.calls.map(([cursor]) => cursor)).toEqual([null, null]);
    expect(gateway.cursor).toEqual({ after: 1 });
  });

  test("a page that fits one request is committed in exactly one", async () => {
    const gateway = new InMemoryGateway(SOURCE);
    const source = documentSource(SOURCE, async () => ({
      documents: [message(SOURCE, "m1"), message(SOURCE, "m2")],
      deletedExternalIds: [],
      cursor: { after: 1 },
      hasMore: false,
    }));
    await new SourceSyncRunner(gateway.client(), registryFor(source), 60_000).runOne(source);
    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]).toMatchObject({ cursor: { after: 1 }, hasMore: false });
  });
});

describe("a durable structured page larger than one request", () => {
  const SOURCE = "synth-calendar:work";

  function structuredSource(
    sync: (cursor: SyncCursor | null) => Promise<StructuredSyncResult>,
  ): RegisteredSource {
    return {
      id: SOURCE as SourceId,
      name: SOURCE,
      providerId: SOURCE as ProviderId,
      family: { name: SOURCE },
      factoryParamsFingerprint: sourceParamsFingerprint({}),
      instance: {
        sync: async () => {
          throw new Error("a structured source is read with syncStructured");
        },
        syncStructured: sync,
        analyticsSchemas: [],
      },
    };
  }

  function withJournal(gateway: InMemoryGateway) {
    let pending: PendingStructuredPage | null = null;
    const client = gateway.client() as GatewayClient & Record<string, unknown>;
    const upsert = client.upsertWithCursor;
    Object.assign(client, {
      getPendingStructuredPage: vi.fn(async () => structuredClone(pending)),
      prepareStructuredPage: vi.fn(async (_sourceId: SourceId, page: PrepareStructuredPage) => {
        const { writeEpoch: _epoch, ...stored } = page;
        pending = structuredClone({ ...stored, cursorCommitted: false });
        return structuredClone(pending);
      }),
      abandonStructuredPage: vi.fn(async () => {
        pending = null;
        return { abandoned: true };
      }),
      acknowledgeStructuredPage: vi.fn(async () => {
        pending = null;
        return { acknowledged: true };
      }),
      upsertWithCursor: async (args: Parameters<GatewayClient["upsertWithCursor"]>[0]) => {
        const response = await upsert(args);
        if (pending && !response.rejected) pending.cursorCommitted = true;
        return response;
      },
    });
    return { client, pending: () => pending };
  }

  test("stores only what its commit carries, after writing the rest, and replays without them", async () => {
    const gateway = new InMemoryGateway(SOURCE);
    gateway.failRequest = 3;
    const sync = vi.fn(async () => ({
      documents: ["e1", "e2", "e3", "e4", "e5"].map((id) => message(SOURCE, id)),
      cursor: { after: 1 },
      hasMore: false,
    }));
    const source = structuredSource(sync);
    const { client, pending } = withJournal(gateway);
    const runner = new SourceSyncRunner(client, registryFor(source), 60_000);

    await runner.runOne(source);
    expect(gateway.requests.slice(0, 2).map((request) => ids(request.documents))).toEqual([
      ["e1", "e2"],
      ["e3", "e4"],
    ]);
    expect(ids(pending()?.result.documents)).toEqual(["e5"]);
    expect(pending()?.cursorCommitted).toBe(false);
    expect(gateway.cursor).toBeNull();

    await runner.runOne(source);
    expect(sync).toHaveBeenCalledTimes(1);
    const commit = gateway.requests.at(-1)!;
    expect(ids(commit.documents)).toEqual(["e5"]);
    expect(commit.pendingPageId).toEqual(expect.any(String));
    expect(gateway.cursorlessRequests()).toHaveLength(2);
    expect(gateway.cursor).toEqual({ after: 1 });
    expect([...gateway.documents.keys()].sort()).toEqual(["e1", "e2", "e3", "e4", "e5"]);
    expect(pending()).toBeNull();
  });
});
