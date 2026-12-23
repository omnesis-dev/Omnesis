// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { waitForAgentSearchReady } from "./agent-turn-helpers.js";
import type { AddressInfo } from "node:net";
import type { SyntheticE2EHarness } from "./synth-harness.js";

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

/** A stand-in gateway whose index never answers the query, with chosen readiness and stats. */
async function stubGateway(routes: Record<string, { status: number; body: unknown }>) {
  server = createServer((req, res) => {
    const route = routes[`${req.method} ${req.url}`];
    res.writeHead(route?.status ?? 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify(route?.body ?? { error: "not found" }));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    gatewayUrl: `http://127.0.0.1:${port}`,
    apiKey: "test-token",
    refreshSearchSnapshot: async () => {},
  } as unknown as SyntheticE2EHarness;
}

const emptySearch = { status: 200, body: { results: [] } };

describe("waitForAgentSearchReady", () => {
  it("names the indexer's readiness and indexing progress when search never answers", async () => {
    const harness = await stubGateway({
      "POST /search": emptySearch,
      "GET /search/readiness": {
        status: 200,
        body: {
          indexer: {
            status: "spawning",
            message: "Waiting for HTTP embedder after probe attempt 3; retrying in 30000ms.",
          },
        },
      },
      "GET /index/stats": {
        status: 200,
        body: {
          state: "spawning",
          totalGatewayDocs: 0,
          totalIndexed: 0,
          totalChunks: 0,
          bySource: { ignored: true },
        },
      },
    });

    const error = await waitForAgentSearchReady(harness, "marathon training", 50).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain("search did not become ready for marathon training");
    expect(message).toContain("Waiting for HTTP embedder after probe attempt 3");
    expect(message).toContain('"state":"spawning"');
    expect(message).toContain('"totalChunks":0');
    expect(message).not.toContain("bySource");
  });

  it("still reports the search failure when the diagnostic reads fail", async () => {
    const harness = await stubGateway({
      "POST /search": emptySearch,
      "GET /search/readiness": { status: 503, body: { error: "down" } },
    });

    const error = await waitForAgentSearchReady(harness, "marathon training", 50).catch(
      (e: unknown) => e,
    );
    const message = (error as Error).message;
    expect(message).toContain("search did not become ready for marathon training");
    expect(message).toContain("indexer readiness: unavailable (/search/readiness failed: 503");
    expect(message).toContain("index stats: unavailable (/index/stats failed: 404");
  });

  it("returns once search answers", async () => {
    const harness = await stubGateway({
      "POST /search": { status: 200, body: { results: [{ id: "doc" }] } },
    });
    await expect(waitForAgentSearchReady(harness, "marathon training", 5_000)).resolves.toBe(
      undefined,
    );
  });
});
