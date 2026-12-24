// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The request shapes model servers take pictures in for embedding.
 *
 * There is no one agreed API: vLLM reads a chat-style `messages` list on
 * `/embeddings`, Jina-compatible services read objects in `input`, and Voyage
 * has its own route. A dialect turns a picture or a query into one request and
 * the reply into one vector; {@link detectDialect} asks a backend which it
 * speaks by embedding a tiny generated picture.
 */

import { deflateSync, crc32 } from "node:zlib";
import type { EmbeddableImage } from "@omnesis/core";

export type EmbeddingInput = { image: EmbeddableImage } | { query: string };

export interface ImageEmbeddingDialect {
  readonly id: string;
  /** Route below the backend's API path prefix. */
  readonly path: string;
  body(model: string, input: EmbeddingInput): Record<string, unknown>;
}

function dataUrl(image: EmbeddableImage): string {
  return `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString("base64")}`;
}

/** vLLM: one chat message per request; the server applies the model's own template. */
const chatMessages: ImageEmbeddingDialect = {
  id: "messages",
  path: "/embeddings",
  body: (model, input) => ({
    model,
    encoding_format: "float",
    messages: [
      {
        role: "user",
        content: [
          "image" in input
            ? { type: "image_url", image_url: { url: dataUrl(input.image) } }
            : { type: "text", text: input.query },
        ],
      },
    ],
  }),
};

/** Jina and servers compatible with it: typed objects in `input`. */
const inputObjects: ImageEmbeddingDialect = {
  id: "input-objects",
  path: "/embeddings",
  body: (model, input) => ({
    model,
    input: ["image" in input ? { image: dataUrl(input.image) } : { text: input.query }],
  }),
};

/** Voyage's multimodal route. */
const multimodalInputs: ImageEmbeddingDialect = {
  id: "multimodal-inputs",
  path: "/multimodalembeddings",
  body: (model, input) => ({
    model,
    input_type: "image" in input ? "document" : "query",
    inputs: [
      {
        content: [
          "image" in input
            ? { type: "image_base64", image_base64: dataUrl(input.image) }
            : { type: "text", text: input.query },
        ],
      },
    ],
  }),
};

const IMAGE_EMBEDDING_DIALECTS: readonly ImageEmbeddingDialect[] = [
  chatMessages,
  inputObjects,
  multimodalInputs,
];

/** The vector in an embeddings reply, or null when it holds none. */
export function vectorOf(reply: unknown): number[] | null {
  const vector = (reply as { data?: Array<{ embedding?: unknown }> } | null)?.data?.[0]?.embedding;
  return Array.isArray(vector) &&
    vector.length > 0 &&
    vector.every((value) => typeof value === "number" && Number.isFinite(value))
    ? vector
    : null;
}

export type DialectPost = (path: string, body: Record<string, unknown>) => Promise<Response>;

export type DialectVerdict =
  { dialect: ImageEmbeddingDialect; dims: number } | { dialect: null; status: number };

/** HTTP answers that say nothing about the request's shape: key, quota, or a server not ready. */
export function isBackendFault(status: number): boolean {
  return (
    status === 401 ||
    status === 402 ||
    status === 403 ||
    status === 408 ||
    status === 429 ||
    status >= 502
  );
}

/**
 * The first dialect in which the backend embeds a picture, and also a query
 * into a vector of the same length. A fault of the backend itself ends the
 * search at once, since no other shape would be answered differently.
 */
export async function detectDialect(model: string, post: DialectPost): Promise<DialectVerdict> {
  let status = 0;
  for (const dialect of IMAGE_EMBEDDING_DIALECTS) {
    const ask = async (input: EmbeddingInput): Promise<number[] | null> => {
      const response = await post(dialect.path, dialect.body(model, input));
      if (!response.ok) {
        status = response.status;
        await response.body?.cancel().catch(() => {});
        return null;
      }
      return vectorOf(await response.json().catch(() => null));
    };
    const picture = await ask({ image: probeImage() });
    if (!picture) {
      if (isBackendFault(status)) break;
      continue;
    }
    const words = await ask({ query: "a plain grey square" });
    if (words?.length === picture.length) return { dialect, dims: picture.length };
    if (isBackendFault(status)) break;
  }
  return { dialect: null, status };
}

/** A 64 by 64 grey PNG: large enough for every vision model's smallest patch grid. */
export function probeImage(): EmbeddableImage {
  const side = 64;
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + side * 3, 0x80);
  row[0] = 0;
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array<Buffer>(side).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return { bytes, mimeType: "image/png" };
}
