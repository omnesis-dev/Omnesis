// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
import { SOURCE_CONTRACT_WIRE_RANGE } from "@omnesis/core";
import { ProviderId, SourceId, continuationExternalId, type DocumentInput } from "@omnesis/types";
import { HttpGatewayClient } from "./http-gateway-client.js";
import { legacyDocuments, type WithheldDocumentParts } from "./legacy-documents.js";
import { requireGatewaySourceContract } from "./source-contract.js";

const url = "https://gateway.example.com";
const provider = ProviderId("synth-chat");
const sourceId = SourceId("synth-chat:team");
const OLD = { status: "ok", capabilities: { sourceContract: SOURCE_CONTRACT_WIRE_RANGE } };
const NEW = {
  status: "ok",
  capabilities: { sourceContract: SOURCE_CONTRACT_WIRE_RANGE, documentItems: { min: 1, max: 1 } },
};
const ITEMS = { version: 1 as const, items: [] };

afterEach(() => {
  vi.unstubAllGlobals();
});

function doc(externalId: string, extra: Partial<DocumentInput> = {}): DocumentInput {
  return {
    providerId: provider,
    sourceId,
    externalId,
    title: externalId,
    content: `body of ${externalId}`,
    contentHash: `hash:${externalId}`,
    metadata: { documentType: "conversation" },
    sourceCreatedAt: "2026-03-02T08:00:00.000Z",
    sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
    ...extra,
  };
}

function split(base: string, parts: number): DocumentInput[] {
  return Array.from({ length: parts }, (_, index) =>
    doc(continuationExternalId(base, index + 1), {
      items: ITEMS,
      continuation: { of: base, part: index + 1, parts },
    }),
  );
}

class MemoryWithheld implements WithheldDocumentParts {
  readonly bySource = new Map<string, Set<string>>();
  record(source: string, ids: readonly string[]): void {
    const set = this.bySource.get(source) ?? new Set();
    for (const id of ids) set.add(id);
    this.bySource.set(source, set);
  }
  ids(source: string): ReadonlySet<string> {
    return this.bySource.get(source) ?? new Set();
  }
}

describe("legacyDocuments", () => {
  test("keeps each whole's first part, without items or continuation, and names the rest", () => {
    const whole = doc("note", { continuation: { of: "note", part: 1, parts: 1 }, items: ITEMS });
    const { documents, withheld } = legacyDocuments([...split("day", 3), whole, doc("plain")]);
    expect(documents.map((document) => document.externalId)).toEqual(["day", "note", "plain"]);
    for (const document of documents) {
      expect(document).not.toHaveProperty("continuation");
      expect(document).not.toHaveProperty("items");
    }
    expect([...withheld]).toEqual([[sourceId, ["day#part-2", "day#part-3"]]]);
  });

  test("goes by the declared continuation, never by the shape of an id", () => {
    // An id that looks like a later part but declares nothing is a document.
    const lookalike = doc("report#part-2");
    // A declaration that cannot belong to its document is no declaration.
    const unsound = doc("other", { continuation: { of: "day", part: 2, parts: 2 } });
    const { documents, withheld } = legacyDocuments([lookalike, unsound]);
    expect(documents.map((document) => document.externalId)).toEqual(["report#part-2", "other"]);
    expect(documents[1]).not.toHaveProperty("continuation");
    expect(withheld.size).toBe(0);
  });
});

describe("a collector writing to a gateway without document items", () => {
  function gateway() {
    let health: unknown = OLD;
    const bodies: Array<{ path: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, options?: RequestInit) => {
        if (path.endsWith("/health")) return Response.json(health);
        bodies.push({
          path: path.slice(url.length),
          body: JSON.parse(options!.body as string) as Record<string, unknown>,
        });
        return Response.json({ ingested: 1, reconciledDeleted: 0, indexCleanedRows: 0 });
      }),
    );
    const withheld = new MemoryWithheld();
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
      withheldParts: withheld,
    });
    return {
      client,
      bodies,
      withheld,
      upgrade: () => {
        health = NEW;
      },
    };
  }

  const page = (documents: DocumentInput[], extra: Record<string, unknown> = {}) => ({
    providerId: provider,
    sourceId,
    documents,
    hasMore: false,
    cursor: { position: 1 },
    ...extra,
  });

  test("sends a sync page's first parts only and names only base ids", async () => {
    const { client, bodies, withheld } = gateway();
    await client.upsertWithCursor(
      page([...split("day", 3), doc("note")], {
        presentExternalIds: ["day", "day#part-2", "day#part-3", "note"],
        deletedExternalIds: ["gone", "day#part-4"],
      }),
    );
    const sent = bodies[0]!.body;
    expect((sent.documents as DocumentInput[]).map((document) => document.externalId)).toEqual([
      "day",
      "note",
    ]);
    expect(sent.documents).toEqual([
      expect.not.objectContaining({ continuation: expect.anything() }),
      expect.anything(),
    ]);
    expect(sent.presentExternalIds).toEqual(["day", "note"]);
    // A part never sent is not named in a deletion either; one this page
    // did not withhold is passed on as the source named it.
    expect(sent.deletedExternalIds).toEqual(["gone", "day#part-4"]);
    expect([...withheld.ids(sourceId)]).toEqual(["day#part-2", "day#part-3"]);
  });

  test("leaves withheld parts out of a later snapshot and deletion", async () => {
    const { client, bodies } = gateway();
    await client.upsertDocuments(split("day", 2));
    await client.reconcileSnapshot(provider, sourceId, ["day", "day#part-2"]);
    await client.deleteDocuments(provider, sourceId, ["day", "day#part-2"]);
    expect(bodies.map((entry) => entry.path)).toEqual([
      "/documents",
      "/documents/reconcile",
      "/documents/delete",
    ]);
    expect((bodies[0]!.body.documents as DocumentInput[]).map((d) => d.externalId)).toEqual([
      "day",
    ]);
    expect(bodies[1]!.body.presentExternalIds).toEqual(["day"]);
    expect(bodies[2]!.body.externalIds).toEqual(["day"]);
  });

  test("stores a structured page the way it will be committed", async () => {
    const { client, bodies } = gateway();
    await client.prepareStructuredPage(sourceId, {
      id: "page-1",
      writeEpoch: 1,
      result: {
        documents: split("day", 2),
        presentExternalIds: ["day", "day#part-2"],
        cursor: { position: 1 },
        hasMore: false,
      },
    });
    const result = bodies[0]!.body.result as Record<string, unknown>;
    expect((result.documents as DocumentInput[]).map((d) => d.externalId)).toEqual(["day"]);
    expect(result.presentExternalIds).toEqual(["day"]);
  });

  test("sends every part, as declared, once the gateway advertises document items", async () => {
    const { client, bodies, upgrade } = gateway();
    upgrade();
    const documents = split("day", 2);
    await client.upsertWithCursor(page(documents, { presentExternalIds: ["day", "day#part-2"] }));
    expect(bodies[0]!.body.documents).toEqual(documents);
    expect(bodies[0]!.body.presentExternalIds).toEqual(["day", "day#part-2"]);
  });

  test("decides by the check made right before the request", async () => {
    const { client, bodies, upgrade } = gateway();
    await client.upsertDocuments(split("day", 2));
    upgrade();
    await client.upsertDocuments(split("day", 2));
    expect(bodies.map((entry) => (entry.body.documents as unknown[]).length)).toEqual([1, 2]);
  });
});
