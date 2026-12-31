// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentPreviewStore } from "../previews/store.js";
import { openEncryptedSqlite, type EncryptedSqliteDatabase } from "../sqlite-encryption.js";
import { probeImage } from "./dialects.js";
import { ImageIndex } from "./image-index.js";
import { ImageSearchService, type ImageSearchDeps } from "./service.js";
import type { ResolvedAssignment } from "@omnesis/core";
import type { ImageIndexClient } from "./image-index-client.js";

const SUBJECTS = ["kite", "harbour", "lemon"];

/** The squares a model is checked with: the colour's name and the picture. */
const SQUARES = (
  [
    ["red", [210, 30, 30]],
    ["green", [30, 150, 50]],
    ["blue", [30, 60, 210]],
    ["yellow", [240, 210, 30]],
  ] as const
).map(([name, rgb]) => [name, Buffer.from(probeImage(rgb).bytes).toString("base64")] as const);

/**
 * A model that knows three subjects. A picture's last byte names its subject;
 * words naming none land near each other and far from every picture.
 */
class FakeModelServer {
  down = false;
  /** Holds picture requests until released, so a test can look mid-way. */
  gate: Promise<void> = Promise.resolve();
  /** Accepts requests and never answers them. */
  silent = false;
  refusesAll = 0;
  extraDimension = false;
  /** Every request, by the host it reached. */
  readonly hosts: string[] = [];
  readonly unreadable = new Set<number>();
  readonly crashesOn = new Set<number>();
  readonly pictures: Array<{ model: string; last: number }> = [];

  readonly fetchFn = (async (url: string | URL, init: RequestInit) => {
    this.hosts.push(new URL(String(url)).hostname);
    if (this.silent)
      return new Promise<Response>((_, reject) =>
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason as Error)),
      );
    if (this.refusesAll) return new Response("", { status: this.refusesAll });
    if (this.down) throw new TypeError("fetch failed");
    const { model, messages } = JSON.parse(String(init.body)) as {
      model: string;
      messages: Array<{ content: Array<{ text?: string; image_url?: { url: string } }> }>;
    };
    const { text, image_url } = messages[0]!.content[0]!;
    const reply = (vector: number[]) =>
      Response.json({ data: [{ embedding: this.extraDimension ? [...vector, 0] : vector }] });
    if (text !== undefined) return reply(wordVector(text));
    const data = image_url!.url;
    if (data.startsWith("data:image/png")) {
      const square = SQUARES.findIndex(([, png]) => data.endsWith(png));
      return reply([...SUBJECTS.map(() => 0), 1, ...SQUARES.map((_, i) => (i === square ? 1 : 0))]);
    }
    const last = Buffer.from(data.split(",")[1]!, "base64").at(-1)!;
    await this.gate;
    this.pictures.push({ model, last });
    if (this.unreadable.has(last)) return new Response("", { status: 400 });
    if (this.crashesOn.has(last)) return new Response("", { status: 500 });
    return reply(SUBJECTS.map((_, i) => (i === last % 10 ? 1 : 0)).concat(0, 0, 0, 0, 0));
  }) as unknown as typeof fetch;
}

function wordVector(text: string): number[] {
  const wobble = (i: number) => (((text.length * (i + 3)) % 7) - 3) / 60;
  return SUBJECTS.map((subject, i) => (text.includes(subject) ? 1 : wobble(i))).concat(
    1,
    SQUARES.map(([name]) => (text === `a plain ${name} square` ? 1 : 0)),
  );
}

function http(model: string): ResolvedAssignment {
  return {
    role: "image-embedder",
    kind: "http",
    backendKey: "local",
    url: "http://127.0.0.1:9",
    model,
    available: true,
  } as ResolvedAssignment;
}
const remote = (model: string, allowRemoteInference = true) =>
  ({
    ...http(model),
    backendKey: "far",
    url: "https://203.0.113.9",
    allowRemoteInference,
  }) as ResolvedAssignment;
const OFF = { role: "image-embedder", kind: "disabled" } as ResolvedAssignment;

let path: string;
let store: DocumentPreviewStore;
let db: EncryptedSqliteDatabase;
let server: FakeModelServer;
let assigned: ResolvedAssignment;
let service: ImageSearchService;

function keep(documentId: string, last: number) {
  return store.put({
    documentId,
    sourceId: "camera:one",
    contentType: "image/jpeg",
    width: 4,
    height: 4,
    capturedAt: "2026-05-01T10:00:00.000Z",
    bytes: new Uint8Array([0xff, 0xd8, 0xff, last]),
  });
}

/** The index in this thread, behind the same asynchronous face as the worker. */
function inProcessClient(index: ImageIndex): ImageIndexClient {
  const call = (operation: string, args: unknown[]) =>
    (index as unknown as Record<string, (...a: unknown[]) => unknown>)[operation]!(...args);
  return {
    index: new Proxy({} as ImageIndexClient["index"], {
      get:
        (_target, operation: string) =>
        async (...args: unknown[]) =>
          call(operation, args),
    }),
    notify: (operation, ...args) => void call(operation, args),
    rest: async () => {},
    close: async () => {},
  };
}

function begin(overrides: Partial<ImageSearchDeps> = {}): ImageSearchService {
  service = new ImageSearchService({
    client: inProcessClient(new ImageIndex(db)),
    store,
    resolveAssigned: () => assigned,
    resolveValue: (value) => http(value.split("/")[1]!),
    fetchFn: server.fetchFn,
    ...overrides,
  });
  service.start();
  return service;
}

const reaches = (state: string) =>
  vi.waitFor(() => expect(service.status().state).toBe(state), { timeout: 5_000 });
/** Under fake timers: run the loop's pauses until the service says `state`. */
const settle = async (state: string) => {
  for (let i = 0; i < 200 && service.status().state !== state; i++) {
    await vi.advanceTimersByTimeAsync(1_000);
  }
  expect(service.status().state).toBe(state);
};
const fakePauses = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
const found = async (query: string) =>
  (await service.search(query, 50))?.matches.map((match) => match.documentId) ?? null;

beforeEach(() => {
  path = join(tmpdir(), `omnesis-image-search-${randomUUID()}.db`);
  store = DocumentPreviewStore.open(path, null);
  db = openEncryptedSqlite(path);
  server = new FakeModelServer();
  assigned = http("one");
});
afterEach(async () => {
  vi.useRealTimers();
  await service.close();
  db.close();
  store.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

describe("ImageSearchService", () => {
  it("reads kept and newly arrived pictures and finds them by what they show", async () => {
    keep("p-kite", 0);
    keep("p-harbour", 1);
    begin();
    await reaches("ready");
    expect(await found("a kite over the beach")).toEqual(["p-kite"]);
    expect(await found("reset my password please")).toEqual([]);

    keep("p-lemon", 2);
    await vi.waitFor(async () => expect(await found("lemon")).toEqual(["p-lemon"]));
  });

  it("is off, asks the model nothing and answers nothing until a model is chosen", async () => {
    assigned = OFF;
    keep("p-kite", 0);
    begin();
    expect(service.status()).toMatchObject({ state: "off", model: null, images: 1, embedded: 0 });
    expect(await service.search("kite", 50)).toBeNull();
    expect(server.pictures).toEqual([]);

    assigned = http("one");
    service.configChanged();
    await reaches("ready");
    assigned = OFF;
    service.configChanged();
    expect(await service.search("kite", 50)).toBeNull();
    assigned = http("one");
    service.configChanged();
    await reaches("ready");
    expect(await found("kite")).toEqual(["p-kite"]);
    expect(server.pictures).toHaveLength(1);
  });

  it("says why the chosen model cannot be used, with the code clients put in words", async () => {
    assigned = {
      role: "image-embedder",
      kind: "unresolved",
      reason: 'Unknown backend "acme" in assignment "acme/acme-large"',
      reasonCode: "service_removed",
    };
    begin();
    expect(service.status()).toMatchObject({
      state: "unavailable",
      reason: assigned.reason,
      reasonCode: "service_removed",
    });
  });

  it("keeps answering with the previous model until the new one has read every picture", async () => {
    keep("p-kite", 0);
    keep("p-lemon", 2);
    begin();
    await reaches("ready");

    let release!: () => void;
    server.gate = new Promise((resolve) => (release = resolve));
    assigned = http("two");
    service.configChanged();
    await vi.waitFor(() =>
      expect(service.status()).toMatchObject({
        state: "indexing",
        model: "local/two",
        embedded: 0,
        servingPrevious: true,
      }),
    );
    expect(await found("kite")).toEqual(["p-kite"]);
    release();
    await reaches("ready");
    expect(service.status().servingPrevious).toBeUndefined();
    expect(await found("kite")).toEqual(["p-kite"]);
    await vi.waitFor(() =>
      expect(db.prepare("SELECT DISTINCT model FROM image_vectors").all()).toEqual([
        { model: "local/two" },
      ]),
    );
  });

  it("moves to the new model at once when the previous one can no longer embed a query", async () => {
    keep("p-kite", 0);
    const gone = {
      role: "image-embedder",
      kind: "unresolved",
      reason: "No such backend",
    } as unknown as ResolvedAssignment;
    begin({ resolveValue: () => gone });
    await reaches("ready");
    assigned = http("two");
    service.configChanged();
    await vi.waitFor(async () => expect(await found("kite")).toEqual(["p-kite"]));
    expect(service.status().servingPrevious).toBeUndefined();
  });

  it("reads every picture again on request", async () => {
    keep("p-kite", 0);
    begin();
    await reaches("ready");
    service.reembed();
    expect(service.status()).toMatchObject({ state: "indexing", embedded: 0 });
    await vi.waitFor(() => expect(server.pictures).toHaveLength(2));
    await reaches("ready");
    expect(await found("kite")).toEqual(["p-kite"]);
  });

  it("sets aside a picture the model refuses or crashes on, and reads the rest", async () => {
    keep("p-refused", 11);
    keep("p-crash", 21);
    keep("p-kite", 0);
    server.unreadable.add(11);
    server.crashesOn.add(21);
    begin();
    await reaches("ready");
    expect(service.status()).toMatchObject({ images: 3, embedded: 1, failed: 2 });
  });

  it("blames an outage on the server, not the pictures, and recovers by itself", async () => {
    fakePauses();
    server.down = true;
    keep("p-kite", 0);
    begin();
    await settle("unavailable");
    expect(service.status()).toMatchObject({ failed: 0, images: 1 });
    expect(service.status().reason).toMatch(/not answering/);
    expect(await service.search("kite", 50)).toBeNull();
    server.down = false;
    await settle("ready");
    expect(service.status().reason).toBeUndefined();
  });

  it("leaves a model that failed alone although more pictures arrive", async () => {
    fakePauses();
    server.down = true;
    keep("p-kite", 0);
    begin();
    await settle("unavailable");
    const asked = server.hosts.length;
    for (const [i, id] of ["p-second", "p-third", "p-fourth"].entries()) {
      keep(id, i);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(server.hosts).toHaveLength(asked);
    server.down = false;
    await settle("ready");
    expect(service.status()).toMatchObject({ embedded: 4, failed: 0 });
  });

  it("sends no further picture once consent is withdrawn", async () => {
    fakePauses();
    for (let i = 0; i < 60; i++) keep(`p-${i}`, i);
    assigned = remote("one");
    begin({
      fetchFn: (async (url: string | URL, init: RequestInit) => {
        const answer = await server.fetchFn(url, init);
        if (server.pictures.length === 20) {
          assigned = remote("one", false);
          service.configChanged();
        }
        return answer;
      }) as typeof fetch,
    });
    await settle("unavailable");
    expect(service.status().reason).toMatch(/does not allow that/);
    expect(server.pictures.length).toBeGreaterThanOrEqual(20);
    // At most the requests that were already under way.
    expect(server.pictures.length).toBeLessThanOrEqual(24);
  });

  it("tells a service the owner left nothing more, not even what is searched", async () => {
    keep("p-kite", 0);
    assigned = remote("one");
    begin({ resolveValue: () => remote("one") });
    await reaches("ready");
    expect(service.status()).toMatchObject({ remote: true, recipient: "203.0.113.9" });

    let release!: () => void;
    server.gate = new Promise((resolve) => (release = resolve));
    server.hosts.length = 0;
    assigned = http("two");
    service.configChanged();
    expect(service.status()).toMatchObject({ state: "indexing", remote: false, embedded: 0 });
    await vi.waitFor(async () => expect(await service.search("kite", 50)).not.toBeNull());
    expect(server.hosts).not.toContain("203.0.113.9");
    release();
  });

  it("ends a search at its limit and closes at once while the server never answers", async () => {
    server.silent = true;
    keep("p-kite", 0);
    begin();
    await expect(service.search("kite", 50, AbortSignal.timeout(50))).rejects.toThrow();
    // Both would otherwise outlast the test's own limit.
    await service.close();
  });

  it.each([404, 422])("blames no picture when the server refuses them all (%i)", async (status) => {
    fakePauses();
    keep("p-kite", 0);
    begin();
    await settle("ready");
    server.refusesAll = status;
    keep("p-lemon", 2);
    await settle("unavailable");
    expect(service.status().failed).toBe(0);
    server.refusesAll = 0;
    await settle("ready");
    expect(await found("lemon")).toEqual(["p-lemon"]);
  });

  it("asks to read every picture again when the model changed its vectors, and then works", async () => {
    fakePauses();
    keep("p-kite", 0);
    begin();
    await settle("ready");
    server.extraDimension = true;
    keep("p-lemon", 2);
    await settle("unavailable");
    expect(service.status()).toMatchObject({ failed: 0 });
    expect(service.status().reason).toMatch(/Read all pictures again/);
    service.reembed();
    await settle("ready");
    expect(await found("lemon")).toEqual(["p-lemon"]);
  });

  it("notices from searches that the model went down after every picture was read", async () => {
    fakePauses();
    keep("p-kite", 0);
    begin();
    for (let i = 0; i < 50 && service.status().state !== "ready"; i++) {
      await vi.advanceTimersByTimeAsync(10);
    }
    server.down = true;
    await expect(service.search("kite", 50)).rejects.toThrow();
    await expect(service.search("kite", 50)).rejects.toThrow();
    expect(await service.search("kite", 50)).toBeNull();
    expect(service.status().state).toBe("unavailable");
    server.down = false;
    for (let i = 0; i < 200 && service.status().state !== "ready"; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(await found("kite")).toEqual(["p-kite"]);
  });

  it("waits while the gateway is short of disk, and still finds what it has read", async () => {
    fakePauses();
    let full = false;
    keep("p-kite", 0);
    begin({
      assertDiskSpace: () => {
        if (full) throw new Error("The disk is almost full");
      },
    });
    await settle("ready");
    full = true;
    keep("p-later", 1);
    await settle("unavailable");
    expect(service.status()).toMatchObject({ embedded: 1 });
    expect(service.status().reason).toMatch(/low on storage/);
    expect(await service.search("kite", 50)).not.toBeNull();
  });
});
