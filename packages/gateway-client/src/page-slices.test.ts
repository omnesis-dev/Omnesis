// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
import { SOURCE_CONTRACT_WIRE_RANGE } from "@omnesis/core";
import { encodedJsonBytes } from "@omnesis/source-sdk";
import { ProviderId, SourceId, continuationExternalId, type DocumentInput } from "@omnesis/types";
import { HttpGatewayClient, pageDocumentSlices } from "./http-gateway-client.js";
import { requireGatewaySourceContract } from "./source-contract.js";

const url = "https://gateway.example.com";
const provider = ProviderId("synth-mail");
const sourceId = SourceId("synth-mail:inbox");
const OLD = { status: "ok", capabilities: { sourceContract: SOURCE_CONTRACT_WIRE_RANGE } };
const NEW = {
  status: "ok",
  capabilities: { sourceContract: SOURCE_CONTRACT_WIRE_RANGE, documentItems: { min: 1, max: 1 } },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A document whose encoded size is about `chars` bytes. */
function doc(externalId: string, chars = 400, extra: Partial<DocumentInput> = {}): DocumentInput {
  return {
    providerId: provider,
    sourceId,
    externalId,
    title: externalId,
    content: "x".repeat(chars),
    contentHash: `hash:${externalId}`,
    metadata: { documentType: "email" },
    sourceCreatedAt: "2026-04-02T09:00:00.000Z",
    sourceUpdatedAt: "2026-04-02T09:00:00.000Z",
    ...extra,
  };
}

function split(base: string, parts: number, chars = 400): DocumentInput[] {
  return Array.from({ length: parts }, (_, index) =>
    doc(continuationExternalId(base, index + 1), chars, {
      continuation: { of: base, part: index + 1, parts },
    }),
  );
}

const ids = (slices: DocumentInput[][]) => slices.map((slice) => slice.map((d) => d.externalId));
const size = (document: DocumentInput) => encodedJsonBytes(document) + 1;

describe("pageDocumentSlices", () => {
  test("a page that fits is one slice, and an empty page one empty slice", () => {
    expect(ids(pageDocumentSlices([doc("a"), doc("b")], 1_000_000))).toEqual([["a", "b"]]);
    expect(pageDocumentSlices([], 100)).toEqual([[]]);
  });

  test("fills each slice up to the budget, in page order", () => {
    const page = [doc("a"), doc("b"), doc("c"), doc("d"), doc("e")];
    const budget = size(page[0]!) * 2;
    expect(ids(pageDocumentSlices(page, budget))).toEqual([["a", "b"], ["c", "d"], ["e"]]);
  });

  test("moves a whole to the next slice rather than parting it from its parts", () => {
    const page = [doc("a"), ...split("day", 2)];
    // The whole fits a slice exactly, and not beside "a".
    const budget = size(page[1]!) + size(page[2]!);
    expect(ids(pageDocumentSlices(page, budget))).toEqual([["a"], ["day", "day#part-2"]]);
  });

  test("cuts a whole between its parts only when it alone outgrows a slice", () => {
    const page = [doc("a"), ...split("day", 3)];
    const budget = size(page[2]!) + size(page[3]!);
    expect(ids(pageDocumentSlices(page, budget))).toEqual([
      ["a", "day"],
      ["day#part-2", "day#part-3"],
    ]);
  });

  test("a document larger than the budget travels alone", () => {
    const page = [doc("a"), doc("huge", 5_000), doc("b")];
    expect(ids(pageDocumentSlices(page, size(page[0]!) * 2))).toEqual([["a"], ["huge"], ["b"]]);
  });
});

describe("HttpGatewayClient.writeLeadingPageDocuments", () => {
  function gateway(health: unknown, refuseRequest?: number) {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, options?: RequestInit) => {
        if (path.endsWith("/health")) return Response.json(health);
        bodies.push(JSON.parse(options!.body as string) as Record<string, unknown>);
        if (bodies.length === refuseRequest)
          return Response.json({
            ingested: 0,
            reconciledDeleted: 0,
            indexCleanedRows: 0,
            rejected: true,
            reason: "lease",
            holder: "other-device",
          });
        return Response.json({ ingested: 1, reconciledDeleted: 0, indexCleanedRows: 0 });
      }),
    );
    const page = [doc("a"), doc("b"), doc("c"), doc("d"), doc("e")];
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
      pageDocumentBytes: size(page[0]!) * 2,
    });
    const write = (documents = page) =>
      client.writeLeadingPageDocuments({
        providerId: provider,
        sourceId,
        documents,
        initialInventory: {
          id: "11111111-1111-4111-8111-111111111111",
          startedAt: "2026-04-02T09:00:00.000Z",
        },
        wipeEpoch: 7,
        sourceVersion: 3,
      });
    return { bodies, page, write };
  }

  test("sends every slice but the last without a cursor, and leaves the last to the commit", async () => {
    const { bodies, page, write } = gateway(NEW);
    const { remaining, refused } = await write();
    expect(refused).toBeUndefined();
    expect(remaining).toEqual(page.slice(4));
    expect(
      bodies.map((body) => (body.documents as DocumentInput[]).map((d) => d.externalId)),
    ).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    for (const body of bodies) {
      expect(Object.keys(body).sort()).toEqual([
        "documents",
        "hasMore",
        "initialInventory",
        "providerId",
        "sourceId",
        "sourceVersion",
        "wipeEpoch",
      ]);
      expect(body.hasMore).toBe(true);
    }
  });

  test("a page that fits one request sends nothing", async () => {
    const { bodies, page, write } = gateway(NEW);
    const { remaining } = await write(page.slice(0, 2));
    expect(remaining).toEqual(page.slice(0, 2));
    expect(bodies).toEqual([]);
  });

  test("a gateway that does not store parts is never sent a slice", async () => {
    const { bodies, page, write } = gateway(OLD);
    const { remaining } = await write();
    expect(remaining).toEqual(page);
    expect(bodies).toEqual([]);
  });

  test("a refused slice stops the page and returns the refusal", async () => {
    const { bodies, page, write } = gateway(NEW, 2);
    const { remaining, refused } = await write();
    expect(bodies).toHaveLength(2);
    expect(refused).toMatchObject({ rejected: true, reason: "lease", holder: "other-device" });
    expect(remaining).toEqual(page.slice(2));
  });
});
