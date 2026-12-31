// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, describe, expect, it } from "vitest";
import { PushClient, clearPushQueue } from "./client.js";
import { FRONTIER_INTERVAL_MS, FRONTIER_STATE_KEY } from "./frontier.js";
import { FakeFetch, jsonResponse, MemoryStore, type ResponseScript } from "./test-fakes.js";
import type { DrainResult, PageVisit } from "./types.js";

const MINUTE = 60_000;
const START = Date.parse("2026-03-01T10:00:00.000Z");
const iso = (at: number): string => new Date(at).toISOString();

const HEALTH = { status: "ok", capabilities: { sourceFrontiers: { min: 1, max: 1 } } };

function visit(at: number): PageVisit {
  return {
    url: "https://news.example.org/story",
    domain: "news.example.org",
    title: "Trail conditions",
    visited_at: iso(at),
    dwell_ms: 6_000,
  };
}

let clock: number;
let store: MemoryStore;
let fake: FakeFetch;
let client: PushClient;
/** What the gateway answers, by path; a test replaces the one it is about. */
let answers: Record<"health" | "frontier" | "ingest", ResponseScript>;

function open(): PushClient {
  return new PushClient({
    gatewayUrl: "https://gateway.example.com",
    token: "omn_browser_example",
    fetch: fake.fetch,
    store,
    now: () => clock,
  });
}

/** One wake of the worker: a pass, and its report when it has one. */
async function wake(): Promise<DrainResult> {
  const result = await client.drain();
  if (result.frontier) await client.reportFrontier(result.frontier);
  return result;
}

const sent = (path: string) => fake.requests.filter((request) => request.url.includes(path));
const reports = () => sent("/sync-state/web/frontier");

beforeEach(() => {
  clock = START;
  store = new MemoryStore();
  answers = {
    health: () => jsonResponse(200, HEALTH),
    frontier: () => jsonResponse(200, { ok: true }),
    ingest: () => jsonResponse(200, { ingested: 1, deleted: 0 }),
  };
  fake = new FakeFetch((request) => {
    if (request.url.endsWith("/health")) return answers.health(request);
    if (request.url.includes("/frontier")) return answers.frontier(request);
    return answers.ingest(request);
  });
  client = open();
});

describe("how current the browser leaves the web source", () => {
  it("reports an empty queue as read when the pass began", async () => {
    await wake();
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer omn_browser_example" },
      body: { readStartedAt: iso(START), sentAt: iso(START), normalDelayMs: 86_400_000 },
    });
    expect(reports()[0].body).not.toHaveProperty("queued");
    expect(reports()[0].body).not.toHaveProperty("vouchedThrough");
  });

  it("dates a delivery by the start of the pass that emptied the queue", async () => {
    await wake();
    clock += MINUTE;
    await client.enqueueVisit(visit(clock));
    const began = clock;
    answers.ingest = () => {
      clock += 2_000;
      return jsonResponse(200, { ingested: 1, deleted: 0 });
    };
    await wake();
    expect(reports()).toHaveLength(2);
    expect(reports()[1].body).toMatchObject({
      readStartedAt: iso(began),
      sentAt: iso(began + 2_000),
    });
  });

  it("says nothing between the passes of one healthy backlog", async () => {
    client = new PushClient({
      gatewayUrl: "https://gateway.example.com",
      token: "omn_browser_example",
      fetch: fake.fetch,
      store,
      now: () => clock,
      batchSize: 1,
    });
    await client.enqueueVisit(visit(START - 2));
    await client.enqueueVisit(visit(START - 1));
    expect((await wake()).frontier).toBeNull();
    expect((await wake()).frontier).toEqual({ readStartedAt: START });
    expect(reports()).toHaveLength(1);
  });

  it("reports a backlog once when it appears and at once when it clears", async () => {
    await wake();
    await client.enqueueVisit(visit(START));
    answers.ingest = () => jsonResponse(503, { error: "busy" });
    await wake();
    expect(reports()).toHaveLength(2);
    expect(reports()[1].body).toMatchObject({ queued: { count: 1, oldestAt: iso(START) } });

    clock += 5 * MINUTE;
    await wake();
    expect(reports()).toHaveLength(2);

    answers.ingest = () => jsonResponse(200, { ingested: 1, deleted: 0 });
    clock += 5 * MINUTE;
    await wake();
    expect(reports()).toHaveLength(3);
    expect(reports()[2].body).not.toHaveProperty("queued");
  });

  it("does not count a waiting screenshot as undelivered data", async () => {
    await client.enqueuePreview({
      providerId: "web",
      sourceId: "web",
      externalId: "page-1",
      contentHash: "hash-1",
      contentType: "image/webp",
      width: 1280,
      height: 720,
      capturedAt: iso(START),
      image: "AAAA",
    });
    answers.ingest = () => jsonResponse(500, { error: "preview store failed" });
    expect((await wake()).retained).toBe(1);
    expect(reports()[0].body).not.toHaveProperty("queued");
  });

  it("repeats itself once an hour while nothing changes, across worker restarts", async () => {
    await wake();
    for (let minute = 1; minute < 60; minute += 1) {
      clock = START + minute * MINUTE;
      client = open();
      await wake();
    }
    expect(reports()).toHaveLength(1);
    clock = START + FRONTIER_INTERVAL_MS;
    await wake();
    expect(reports()).toHaveLength(2);
    expect(sent("/health")).toHaveLength(1);
  });

  it("never reports to a gateway that does not offer it, and asks again hourly", async () => {
    answers.health = () => jsonResponse(200, { status: "ok", capabilities: {} });
    await wake();
    await client.enqueueVisit(visit(clock));
    expect(await wake()).toMatchObject({ delivered: 1 });
    expect(sent("/health")).toHaveLength(1);
    expect(reports()).toHaveLength(0);

    answers.health = () => jsonResponse(200, HEALTH);
    clock += FRONTIER_INTERVAL_MS;
    await wake();
    expect(reports()).toHaveLength(1);
  });

  it("stops at the first refusal of a gateway that went back to an older version", async () => {
    await wake();
    answers.frontier = () => jsonResponse(404, { error: "Not found" });
    answers.health = () => jsonResponse(200, { status: "ok" });
    for (let i = 1; i <= 3; i += 1) {
      await client.enqueueVisit(visit(START + i));
      await wake();
    }
    expect(reports()).toHaveLength(2);
  });

  it.each<[string, () => void]>([
    ["an unreachable gateway", () => (answers.health = () => "network-error")],
    ["a failing health check", () => (answers.health = () => jsonResponse(503, {}))],
    ["a lost report", () => (answers.frontier = () => "network-error")],
    ["a failing report", () => (answers.frontier = () => jsonResponse(500, {}))],
  ])("%s costs one attempt and leaves delivery alone", async (_name, breakIt) => {
    breakIt();
    await wake();
    const attempts = sent("/health").length + reports().length;
    clock += MINUTE;
    await wake();
    expect(sent("/health").length + reports().length).toBe(attempts);

    await client.enqueueVisit(visit(clock));
    expect(await wake()).toMatchObject({ delivered: 1, retained: 0 });
    expect(await client.getHealth()).toBeNull();
    expect(await client.getRetry()).toBeNull();
  });

  it("starts afresh with the next gateway", async () => {
    await wake();
    await clearPushQueue(store);
    expect(await store.get(FRONTIER_STATE_KEY)).toBe("");
    await wake();
    expect(sent("/health")).toHaveLength(2);
    expect(reports()).toHaveLength(2);
  });

  it("names pages the gateway refused for good in one report, then not again", async () => {
    answers.ingest = () => jsonResponse(400, { error: "bad request" });
    answers.health = () => {
      throw new Error("offline");
    };
    await client.enqueueVisit(visit(clock));
    expect((await wake()).dropped).toBe(1);
    expect(reports()).toHaveLength(0);

    // Kept until a report reaches the gateway.
    answers.health = () => jsonResponse(200, HEALTH);
    clock += FRONTIER_INTERVAL_MS;
    client = open();
    await wake();
    expect(reports()).toHaveLength(1);
    expect(reports()[0]!.body).toMatchObject({ gaps: ["Pages the gateway refused"] });

    clock += FRONTIER_INTERVAL_MS;
    await wake();
    expect(reports()).toHaveLength(2);
    expect(reports()[1]!.body).not.toHaveProperty("gaps");
  });
});
