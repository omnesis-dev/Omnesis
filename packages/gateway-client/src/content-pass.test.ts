// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { HttpGatewayClient } from "./http-gateway-client.js";

const sourceId = SourceId("mail-synth:inbox");
const pass = { content: "pictures" as const, requestedAt: "2026-03-02T08:00:00.000Z" };

afterEach(() => vi.unstubAllGlobals());

function client(answer: (path: string, body: Record<string, unknown>) => unknown) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body?: string }) => {
      const path = new URL(url).pathname;
      const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
      calls.push({ path, body });
      return new Response(JSON.stringify(answer(path, body)), {
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return {
    calls,
    gateway: new HttpGatewayClient("http://gateway.example.com", "fictional-token", {
      pageDocumentBytes: 400,
    }),
  };
}

const picture = (n: number) =>
  ({
    providerId: "mail-synth",
    sourceId,
    externalId: `picture-${n}`,
    title: `Picture ${n}`,
    content: "x".repeat(300),
  }) as unknown as DocumentInput;

const write = (gateway: HttpGatewayClient, documents: DocumentInput[]) =>
  gateway.writeContentPassDocuments({
    providerId: ProviderId("mail-synth"),
    sourceId,
    documents,
    contentPass: pass,
    wipeEpoch: 4,
  });

test("documents of a pass go out without a cursor, and the answers' ids add up", async () => {
  const { calls, gateway } = client((_path, body) => ({
    written: (body.documents as DocumentInput[]).map((document) => document.externalId),
  }));
  expect(await write(gateway, [picture(1), picture(2)])).toEqual({
    written: ["picture-1", "picture-2"],
  });
  for (const { path, body } of calls) {
    expect(path).toBe("/documents/with-cursor");
    expect(body).toMatchObject({ contentPass: pass, hasMore: true, wipeEpoch: 4 });
    expect(body).not.toHaveProperty("cursor");
  }
  expect(await write(gateway, [])).toEqual({ written: [] });
});

test("a refused request ends the page, and a commit says whether the pass is still wanted", async () => {
  const { calls, gateway } = client((path) =>
    path === "/documents/with-cursor"
      ? { rejected: true, reason: "content-pass" }
      : { live: false },
  );
  expect((await write(gateway, [picture(1), picture(2)])).refused?.reason).toBe("content-pass");
  expect(calls).toHaveLength(1);
  const progress = { ...pass, outcome: "done" as const, cursor: {}, seen: 1, added: 0, failed: 0 };
  expect(await gateway.commitContentPass(sourceId, "pictures", progress)).toBe(false);
  expect(calls[1]!.path).toBe("/sync-state/mail-synth%3Ainbox/content-passes/pictures");
});
