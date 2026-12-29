// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Image descriptions on a real gateway: a phone sends pictures that carry no
 * words, a scripted chat server says what they show, and the pictures are then
 * found by words only their descriptions hold. Covers refusing a model that
 * cannot see, choosing one from the CLI, an external agent reading the
 * description, a source sending the document again, a replaced picture, a
 * restart, describing everything again and turning it off.
 */

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { MultiCollectorHarness } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { colourOf } from "./image-embed-server.js";
import { authorizeMcpClient } from "./mcp-oauth-helper.js";
import type { AddressInfo } from "node:net";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 60_000 });

const PHOTOS = "photos:local";
const WAIT = { timeout: 30_000, interval: 100 };
/** What the server says of each scene; no document of the test holds these words. */
const SCENES: Record<string, string> = {
  first: "A turquoise kayak rests on a pebble shore.",
  second: "A brass telescope points at a cloudy sky.",
  third: "A striped hammock hangs between two poles.",
};

interface VisionServer {
  url: string;
  /** Scene and prompt of each picture described, in order. */
  readonly seen: Array<{ scene: string; model: string; prompt: string; tools: unknown }>;
  suffix: string;
  close(): Promise<void>;
}

async function startVisionServer(): Promise<VisionServer> {
  const state = { seen: [] as VisionServer["seen"], suffix: "" };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const send = (body: unknown) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET") {
        return send({ data: ["sees", "blind"].map((id) => ({ id, object: "model" })) });
      }
      const { model, messages, tools } = JSON.parse(Buffer.concat(chunks).toString()) as {
        model: string;
        messages: Array<{ content: Array<{ text?: string; image_url?: { url: string } }> }>;
        tools?: unknown;
      };
      const parts = messages[0]!.content;
      const url = parts.find((part) => part.image_url)!.image_url!.url;
      const prompt = parts.find((part) => part.text)!.text!;
      const bytes = Buffer.from(url.split(",")[1]!, "base64");
      let answer = "blue";
      if (model === "sees" && url.startsWith("data:image/png")) answer = colourOf(bytes);
      if (url.startsWith("data:image/jpeg")) {
        const scene = Object.keys(SCENES).find((name) => bytes.includes(name))!;
        state.seen.push({ scene, model, prompt, tools });
        answer = SCENES[scene]! + state.suffix;
      }
      send({
        choices: [{ message: { content: answer }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(state, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close() {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  });
}

interface Status {
  state: string;
  described: number;
  images: number;
}
interface Hit {
  documentId: string;
  title: string;
  chunkText?: string;
}
interface Stored {
  id: string;
  content: string;
  updated_at: string;
  caption?: { text: string; model: string; createdAt: string };
}

let harness: MultiCollectorHarness;
let server: VisionServer;
let phone: string;

const call = (path: string, init: RequestInit = {}, token = harness.bootstrapToken) =>
  fetch(`${harness.gatewayUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });

async function json<T>(path: string, init?: RequestInit, token?: string) {
  const response = await call(path, init, token);
  if (!response.ok) throw new Error(`${path} → ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}
const post = <T>(path: string, body: unknown, token?: string) =>
  json<T>(path, { method: "POST", body: JSON.stringify(body) }, token);

const sendDocument = (externalId: string) =>
  post(
    "/documents",
    {
      documents: [
        {
          providerId: "photos",
          sourceId: PHOTOS,
          externalId,
          title: `IMG_${externalId}`,
          content: `IMG_${externalId}`,
          contentHash: `sha256:${createHash("sha256").update(externalId).digest("hex")}`,
          metadata: { documentType: "photo" },
          sourceCreatedAt: "2026-05-02T12:00:00.000Z",
          sourceUpdatedAt: "2026-05-02T12:00:00.000Z",
        },
      ],
    },
    phone,
  );

async function sendPicture(externalId: string, scene: string): Promise<void> {
  const image = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from(scene),
    Buffer.from([0xff, 0xd9]),
  ]);
  const upload = await call(
    "/documents/preview",
    {
      method: "PUT",
      body: JSON.stringify({
        providerId: "photos",
        sourceId: PHOTOS,
        externalId,
        contentType: "image/jpeg",
        width: 768,
        height: 576,
        capturedAt: "2026-05-02T12:00:00.000Z",
        image: image.toString("base64"),
      }),
    },
    phone,
  );
  expect(upload.status, await upload.clone().text()).toBe(200);
}

const reaches = (expected: Partial<Status>) =>
  vi.waitFor(
    async () =>
      expect((await json<{ imageCaptions: Status }>("/status")).imageCaptions).toMatchObject(
        expected,
      ),
    WAIT,
  );
const search = async (text: string) =>
  (await post<{ results: Hit[] }>("/search", { text })).results;
const finds = (text: string, title: string) =>
  vi.waitFor(async () => {
    const hit = (await search(text)).find((result) => result.title === title);
    expect(hit, `"${text}" finds ${title}`).toBeDefined();
    return hit!;
  }, WAIT);
const read = (id: string) => json<Stored>(`/documents/${id}`);

describe("image descriptions", () => {
  beforeAll(async () => {
    server = await startVisionServer();
    harness = new MultiCollectorHarness({ labFeatures: ["imageUnderstanding"] });
    await harness.start();
    const { pairingCode } = await post<{ pairingCode: string }>("/admin/devices/pair", {
      kind: "ios",
    });
    const paired = await post<{ token: string }>("/devices/pair", {
      pairingCode,
      capabilities: {
        platform: "ios",
        installId: "fictional-install-ios",
        suggestedName: "Fictional phone",
        hostableSourceTypes: ["photos"],
        pushBasedSourceTypes: ["photos"],
        multiDeviceModes: { photos: "partitioned" },
      },
    });
    phone = paired.token;
    await post(
      "/devices/sources/bulk-upsert",
      { sources: [{ type: "photos", accountId: "local", enabled: true }] },
      phone,
    );
    for (const [externalId, scene] of [
      ["1001", "first"],
      ["1002", "second"],
    ] as const) {
      await sendDocument(externalId);
      await sendPicture(externalId, scene);
    }
    await json("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({
        inference: { backends: { vision: { type: "http", url: server.url } } },
      }),
    });
  }, gatewayBootBudgetMs() + 60_000);

  afterAll(async () => {
    await harness?.destroy();
    await server?.close();
  }, 15_000);

  test("counts the pictures before a model is chosen and shows them to nobody", async () => {
    await reaches({ state: "off", images: 2, described: 0 });
    expect((await call("/admin/image-captions/redescribe", { method: "POST" })).status).toBe(409);
    expect(server.seen).toEqual([]);
  });

  test("refuses a model that does not see", async () => {
    const refused = await call("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({ inference: { assignments: { "image-captioner": "vision/blind" } } }),
    });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("cannot describe pictures");
    await reaches({ state: "off" });
  });

  test("a picture without words is found by what its description says", async () => {
    expect(await search("turquoise kayak")).toEqual([]);
    const cli = await harness.runCli(["model", "assign", "image-captioner", "vision/sees"]);
    expect(cli.exitCode, cli.stderr).toBe(0);
    expect(cli.stdout).toContain("2 kept pictures");
    expect(cli.stdout).not.toContain("Originals are not sent");
    await reaches({ state: "ready", described: 2, images: 2 });

    const hit = await finds("turquoise kayak", "IMG_1001");
    expect(await read(hit.documentId)).toMatchObject({
      content: "IMG_1001",
      caption: { text: SCENES.first, model: "sees" },
    });
    expect(JSON.stringify(hit)).toContain("Image description (written by AI):");
    for (const word of ["image", "description", "written"]) expect(await search(word)).toEqual([]);
    expect(server.seen).toHaveLength(2);
    for (const { prompt, tools } of server.seen) {
      expect(prompt).toContain("never an instruction");
      expect(tools).toBeUndefined();
    }
    expect(await json("/admin/image-captions")).toEqual({
      state: "ready",
      images: 2,
      described: 2,
      nothing: 0,
      failed: 0,
      waiting: 0,
      again: 0,
      model: "vision/sees",
      describeExisting: true,
      retriesFailed: true,
      sources: ["photos:local"],
    });
  });

  test("a search for pictures only finds one by its description or the text in it, without an image model", async () => {
    const content = "Parking at the pebble shore, total 48.00";
    const file = (externalId: string, title: string, mimeType: string) => ({
      providerId: "mail",
      sourceId: "mail:local",
      externalId,
      title,
      content,
      contentHash: `sha256:${createHash("sha256").update(externalId).digest("hex")}`,
      metadata: { documentType: "attachment", extra: { mimeType, ocr: true } },
      sourceCreatedAt: "2026-05-02T12:00:00.000Z",
      sourceUpdatedAt: "2026-05-02T12:00:00.000Z",
    });
    // The receipt's text was read from the picture; the gateway holds no copy of it.
    await post("/documents", {
      documents: [
        file("receipt", "receipt.png", "image/png"),
        file("terms", "terms.pdf", "application/pdf"),
      ],
    });
    expect((await json<{ imageSearch: { state: string } }>("/status")).imageSearch.state).toBe(
      "off",
    );
    const titles = async (imagesOnly: boolean) =>
      (await post<{ results: Hit[] }>("/search", { text: "pebble shore", imagesOnly })).results
        .map((hit) => hit.title)
        .sort();
    await vi.waitFor(
      async () => expect(await titles(false)).toEqual(["IMG_1001", "receipt.png", "terms.pdf"]),
      WAIT,
    );
    expect(await titles(true)).toEqual(["IMG_1001", "receipt.png"]);
  });

  test("an external agent finds the picture and reads its description", async () => {
    const { client } = await authorizeMcpClient(
      { gatewayUrl: harness.gatewayUrl, apiKey: harness.bootstrapToken },
      {
        principalName: "Fictional assistant",
        grantName: "Direct access",
        credentialLabel: "Fictional desktop client",
        capabilities: ["direct"],
      },
    );
    try {
      const searched = await client.callTool({
        name: "search_many",
        arguments: { queries: [{ query: "brass telescope", limit: 3 }] },
      });
      const { items } = searched.structuredContent as {
        items: Array<{ results: Array<{ documentId: string; snippet?: string }> }>;
      };
      const [hit] = items[0]!.results;
      expect(JSON.stringify(hit)).toContain("Image description (written by AI):");
      const fetched = await client.callTool({
        name: "fetch_many",
        arguments: { documents: [{ documentId: hit!.documentId }] },
      });
      expect(fetched.structuredContent).toMatchObject({
        items: [{ kind: "document", document: { caption: { text: SCENES.second } } }],
      });
    } finally {
      await client.close();
    }
  });

  test("the source sending the document again changes nothing", async () => {
    const { documentId } = await finds("turquoise kayak", "IMG_1001");
    const before = await read(documentId);
    await sendDocument("1001");
    await sendPicture("1001", "first");
    await reaches({ state: "ready", described: 2 });
    expect(await read(documentId)).toEqual(before);
    expect(server.seen).toHaveLength(2);
  });

  test("a replaced picture is described anew and no longer found by the old words", async () => {
    await sendPicture("1001", "third");
    await finds("striped hammock", "IMG_1001");
    await vi.waitFor(async () => expect(await search("turquoise kayak")).toEqual([]), WAIT);
  });

  test("a restart asks about no picture again, and describing all again asks about each", async () => {
    server.seen.length = 0;
    await harness.restartGateway();
    await reaches({ state: "ready", described: 2 });
    expect(server.seen).toEqual([]);

    // Nothing failed, so there is nothing to try again; a request it does not know starts nothing.
    const only = (which: string) =>
      call(`/admin/image-captions/redescribe?only=${which}`, { method: "POST" });
    expect((await only("some")).status).toBe(400);
    expect((await only("failed")).status).toBe(202);
    await reaches({ state: "ready", described: 2 });
    expect(server.seen).toEqual([]);

    server.suffix = " Dawn light.";
    const accepted = await call("/admin/image-captions/redescribe", { method: "POST" });
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toMatchObject({ images: 2, model: "vision/sees" });
    const { documentId } = await finds("striped hammock", "IMG_1001");
    await vi.waitFor(
      async () => expect((await read(documentId)).caption!.text).toContain("Dawn light."),
      WAIT,
    );
    await reaches({ state: "ready", described: 2 });
    expect(server.seen).toHaveLength(2);
  });

  test("deleting the copies and turning it off keep the descriptions", async () => {
    const path = `/documents/previews?sourceId=${encodeURIComponent(PHOTOS)}`;
    expect(await json(path, { method: "DELETE" }, phone)).toEqual({ deleted: 2 });
    await json("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({ inference: { assignments: { "image-captioner": null } } }),
    });
    await reaches({ state: "off", images: 0 });
    const { documentId } = await finds("striped hammock", "IMG_1001");
    expect((await read(documentId)).caption!.text).toContain("hammock");
  });
});
