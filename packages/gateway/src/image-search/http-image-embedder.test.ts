// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { crc32, inflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { ImageUnreadableError } from "@omnesis/core";
import { detectDialect, probeImage, type ImageEmbeddingDialect } from "./dialects.js";
import { HttpImageEmbedder } from "./http-image-embedder.js";

const PICTURE = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 1]), mimeType: "image/jpeg" };

type Request = { path: string; body: Record<string, unknown> };

/** A server that embeds only requests `accepts` recognises. */
function server(
  accepts: (request: Request) => number[] | null,
  refusal = 400,
): { fetchFn: typeof fetch; requests: Request[] } {
  const requests: Request[] = [];
  const fetchFn = (async (url: string | URL, init: RequestInit) => {
    const request = {
      path: new URL(String(url)).pathname,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    };
    requests.push(request);
    const embedding = accepts(request);
    return embedding
      ? Response.json({ data: [{ embedding }] })
      : new Response("private words", { status: refusal });
  }) as unknown as typeof fetch;
  return { fetchFn, requests };
}

const embedder = (fetchFn: typeof fetch) =>
  new HttpImageEmbedder({ url: "http://127.0.0.1:9", model: "pictures", fetchFn });

describe("HttpImageEmbedder", () => {
  it.each([
    ["messages", (r: Request) => "messages" in r.body],
    [
      "typed input objects",
      (r: Request) => Array.isArray(r.body.input) && typeof r.body.input[0] === "object",
    ],
    ["the multimodal route", (r: Request) => r.path === "/v1/multimodalembeddings"],
  ])("finds that a server speaks %s, once", async (_name, speaks) => {
    const { fetchFn, requests } = server((r) => (speaks(r) ? [3, 4] : null));
    const model = embedder(fetchFn);
    expect([...(await model.embedQuery("a red kite"))]).toEqual([
      expect.closeTo(0.6),
      expect.closeTo(0.8),
    ]);
    const afterFirst = requests.length;
    await model.embedImage(PICTURE);
    expect(requests).toHaveLength(afterFirst + 1);
    expect(JSON.stringify(requests.at(-1)!.body)).toContain("data:image/jpeg;base64,/9j/AQ==");
  });

  it("refuses a text-only server, and asks again on the next call", async () => {
    const { fetchFn, requests } = server((r) => (typeof r.body.input === "string" ? [1] : null));
    const model = embedder(fetchFn);
    await expect(model.embedQuery("kite")).rejects.toThrow(/cannot read pictures here/);
    const first = requests.length;
    await expect(model.embedQuery("kite")).rejects.toThrow(/cannot read pictures here/);
    expect(requests.length).toBe(first * 2);
  });

  it("tells a picture the model cannot read from a server in trouble, without its words", async () => {
    let refuse = 0;
    const fetchFn = vi.fn(async () =>
      refuse
        ? new Response("private words", { status: refuse })
        : Response.json({ data: [{ embedding: [1, 0] }] }),
    ) as unknown as typeof fetch;
    const model = embedder(fetchFn);
    await model.embedImage(PICTURE);
    refuse = 422;
    const unreadable = await model.embedImage(PICTURE).catch((e: unknown) => e as Error);
    expect(unreadable).toBeInstanceOf(ImageUnreadableError);
    expect((unreadable as Error).message).not.toContain("private words");
    refuse = 404;
    const gone = await model.embedImage(PICTURE).catch((e: unknown) => e as Error);
    expect(gone).not.toBeInstanceOf(ImageUnreadableError);
    refuse = 503;
    const down = await model.embedImage(PICTURE).catch((e: unknown) => e as Error);
    expect(down).not.toBeInstanceOf(ImageUnreadableError);
  });

  it("gives up on an endless reply", async () => {
    let endless = false;
    const flood = () =>
      new Response(new ReadableStream({ pull: (out) => out.enqueue(new Uint8Array(1024 * 1024)) }));
    const model = embedder((async () =>
      endless ? flood() : Response.json({ data: [{ embedding: [1, 0] }] })) as typeof fetch);
    await model.embedQuery("kite");
    endless = true;
    await expect(model.embedQuery("kite")).rejects.toThrow(/too much data/);
  });

  it("does not send a picture off this machine without the owner's consent", async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    const model = new HttpImageEmbedder({
      url: "https://203.0.113.9",
      model: "pictures",
      fetchFn,
    });
    await expect(model.embedImage(PICTURE)).rejects.toThrow();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("detectDialect", () => {
  it("stops at a key or quota refusal instead of trying every shape", async () => {
    const post = vi.fn(async () => new Response("", { status: 401 }));
    expect(await detectDialect("m", post)).toEqual({ dialect: null, status: 401 });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("refuses a server whose picture and word vectors differ in length", async () => {
    const post = async (_path: string, body: Record<string, unknown>) =>
      Response.json({
        data: [{ embedding: JSON.stringify(body).includes("base64") ? [1, 2] : [1] }],
      });
    const verdict: { dialect: ImageEmbeddingDialect | null } = await detectDialect("m", post);
    expect(verdict.dialect).toBeNull();
  });

  it("probes with a well-formed picture", () => {
    const { bytes } = probeImage();
    const png = Buffer.from(bytes);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    const idat = png.indexOf("IDAT");
    const length = png.readUInt32BE(idat - 4);
    const data = png.subarray(idat + 4, idat + 4 + length);
    expect(inflateSync(data)).toHaveLength(64 * (1 + 64 * 3));
    expect(png.readUInt32BE(idat + 4 + length)).toBe(crc32(png.subarray(idat, idat + 4 + length)));
  });
});
