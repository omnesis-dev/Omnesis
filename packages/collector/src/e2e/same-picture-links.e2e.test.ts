// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A photo from an album and the smaller, compressed copy of it sent in a chat,
 * on a real gateway with no model of any kind: the two are linked, a search
 * shows the picture once, and the links follow the picture experiment being
 * switched off and on, a restart and a deletion.
 */

import Database from "better-sqlite3";
import sharp from "sharp";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { MultiCollectorHarness, type PairedCollector } from "./multi-collector-harness.js";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 60_000 });

const WAIT = { timeout: 30_000, interval: 100 };
const ACCOUNT = "maya@example.com";
const ALBUM = `album-synth:${ACCOUNT}`;
const CHAT = `chat-synth:${ACCOUNT}`;
/** In the text of every picture here, so that one search finds them all. */
const WORD = "weathervane";

let harness: MultiCollectorHarness;
let computer: PairedCollector;

const descriptor = (id: string) => ({
  id,
  name: id,
  description: "synthetic pictures",
  provider: { id: `${id}-provider`, name: `${id}-provider` },
  params: [],
  hasAuthFlow: false,
  hasDiscover: false,
  authType: "local",
  pushBased: true,
  singleInstance: false,
  documentPreviews: true,
});

/** An invented scene: a barn under a sun of the given colour. */
function scene(sun: string, barn: number): Promise<Buffer> {
  const planks = Array.from(
    { length: 9 },
    (_, i) => `<rect x="${barn + i * 34}" y="290" width="${10 + ((i * 7) % 19)}" height="190"/>`,
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="768" height="576">
    <rect width="768" height="576" fill="#9ec7e8"/><rect y="430" width="768" height="146" fill="#4d7a3a"/>
    <circle cx="${730 - barn}" cy="120" r="64" fill="${sun}"/>
    <rect x="${barn}" y="280" width="310" height="210" fill="#a8432f"/>
    <g fill="#5d2015">${planks.join("")}</g></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

async function add(sourceId: string, externalId: string, picture: Buffer): Promise<void> {
  await harness.pushDocuments(computer, [
    {
      sourceId,
      externalId,
      title: externalId,
      content: `${WORD} ${externalId}`,
      metadata: { documentType: "photo" },
    },
  ]);
  const { width, height } = await sharp(picture).metadata();
  const uploaded = await harness.uploadPreview(computer, {
    sourceId,
    externalId,
    contentType: "image/jpeg",
    width,
    height,
    capturedAt: "2026-03-04T08:13:00.000Z",
    bytes: new Uint8Array(picture),
  });
  expect(uploaded).toMatchObject({ outcome: "stored" });
}

const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const response = await fetch(`${harness.gatewayUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${harness.bootstrapToken}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
};

const found = async () =>
  (
    await request<{ results: Array<{ title: string }> }>("POST", "/search", {
      text: WORD,
      limit: 10,
    })
  ).results
    .map((hit) => hit.title)
    .sort();

/** Every `same-picture` link, as the titles of its two ends. */
function links(): string[] {
  const db = new Database(harness.getDbPath(), { readonly: true });
  try {
    return db
      .prepare<[], { pair: string }>(
        `SELECT min(a.title, b.title) || ' = ' || max(a.title, b.title) AS pair
           FROM document_links l JOIN documents a ON a.id = l.source_doc_id
           LEFT JOIN documents b ON b.id = l.target_doc_id
          WHERE l.link_type = 'same-picture' ORDER BY pair`,
      )
      .all()
      .map((row) => row.pair);
  } finally {
    db.close();
  }
}
const linksBecome = (expected: string[]) =>
  vi.waitFor(() => expect(links()).toEqual(expected), WAIT);

beforeAll(async () => {
  harness = new MultiCollectorHarness({ labFeatures: ["imageUnderstanding"] });
  await harness.start();
  computer = await harness.addCollector({
    name: "computer",
    hostableSourceTypes: ["album-synth", "chat-synth"],
    descriptors: ["album-synth", "chat-synth"].map(descriptor),
  });
  const response = await fetch(`${computer.gatewayBase}/devices/sources/bulk-upsert`, {
    method: "POST",
    headers: { Authorization: `Bearer ${computer.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      sources: ["album-synth", "chat-synth"].map((type) => ({
        type,
        accountId: ACCOUNT,
        enabled: true,
      })),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);

  const photo = await scene("#f6d44b", 90);
  await add(ALBUM, "album-photo", photo);
  await add(ALBUM, "album-other", await scene("#e2703a", 340));
  await add(CHAT, "chat-copy", await sharp(photo).resize(480).jpeg({ quality: 50 }).toBuffer());
}, gatewayBootBudgetMs() + 60_000);

afterAll(async () => {
  await harness?.destroy();
});

test("a photo and its copy in a chat are linked, and a search shows the picture once", async () => {
  await linksBecome(["album-photo = chat-copy"]);
  await vi.waitFor(async () => {
    const titles = await found();
    expect(titles).toHaveLength(2);
    expect(titles).toContain("album-other");
  }, WAIT);
});

test("the graph of the photo leads to the copy", async () => {
  const id = (() => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return db
        .prepare<[], { id: string }>("SELECT id FROM documents WHERE title = 'album-photo'")
        .get()!.id;
    } finally {
      db.close();
    }
  })();
  const graph = await request<{ vertices: Array<{ title?: string }>; edges: Array<object> }>(
    "GET",
    `/documents/${id}/graph?depth=1`,
  );
  expect(graph.vertices.map((vertex) => vertex.title)).toContain("chat-copy");
  expect(graph.edges).toContainEqual(expect.objectContaining({ type: "same-picture" }));
});

test("with the experiment off both are results again, and on again they are one", async () => {
  await harness.setLabFeature("imageUnderstanding", false);
  await linksBecome([]);
  expect(await found()).toEqual(["album-other", "album-photo", "chat-copy"]);
  await harness.setLabFeature("imageUnderstanding", true);
  await linksBecome(["album-photo = chat-copy"]);
});

test("a copy that arrives after a restart is linked to both, and leaves with its document", async () => {
  await harness.restartGateway();
  await harness.reconnectCollector(computer);
  const smaller = await sharp(await scene("#f6d44b", 90))
    .resize(360)
    .jpeg({ quality: 60 })
    .toBuffer();
  await add(CHAT, "chat-again", smaller);
  await linksBecome([
    "album-photo = chat-again",
    "album-photo = chat-copy",
    "chat-again = chat-copy",
  ]);
  const db = new Database(harness.getDbPath(), { readonly: true });
  const { id } = db
    .prepare<[], { id: string }>("SELECT id FROM documents WHERE title = 'album-photo'")
    .get()!;
  db.close();
  const response = await fetch(`${harness.gatewayUrl}/documents/${id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${harness.bootstrapToken}` },
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  await vi.waitFor(
    () => expect(links().filter((pair) => pair !== null)).toEqual(["chat-again = chat-copy"]),
    WAIT,
  );
});
