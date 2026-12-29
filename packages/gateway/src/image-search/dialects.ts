// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The request shapes model servers take pictures in for embedding.
 *
 * There is no one agreed API: vLLM reads a chat-style `messages` list on
 * `/embeddings`, Jina-compatible services read objects in `input`, and Voyage
 * has its own route. A dialect turns a picture or a query into one request and
 * the reply into one vector; {@link detectDialect} asks a backend which it
 * speaks by embedding a few plain squares and the words for them.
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

function chatContent(input: EmbeddingInput): Record<string, unknown> {
  return "image" in input
    ? { type: "image_url", image_url: { url: dataUrl(input.image) } }
    : { type: "text", text: input.query };
}

/**
 * vLLM: one chat message per request, with the reply's turn left open. The
 * vector is read at the last token, and models made from a chat model
 * (Qwen3-VL-Embedding) are trained to have the opened reply there. Asked
 * without it they answer all the same, with vectors that rank pictures badly.
 */
const openChat: ImageEmbeddingDialect = {
  id: "messages",
  path: "/embeddings",
  body: (model, input) => ({
    model,
    encoding_format: "float",
    messages: [
      { role: "user", content: [chatContent(input)] },
      { role: "assistant", content: "" },
    ],
    continue_final_message: true,
    add_special_tokens: true,
  }),
};

/** vLLM serving a model whose template takes no reply. */
const plainChat: ImageEmbeddingDialect = {
  id: "messages-plain",
  path: "/embeddings",
  body: (model, input) => ({
    model,
    encoding_format: "float",
    messages: [{ role: "user", content: [chatContent(input)] }],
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
  openChat,
  plainChat,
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
  | { dialect: ImageEmbeddingDialect; dims: number }
  /** `mismatched`: it embedded both pictures and words, without relating the two. */
  | { dialect: null; status: number; mismatched: boolean };

/** Colours far enough apart that no working model mistakes one for another. */
const SQUARES: ReadonlyArray<{ name: string; rgb: readonly [number, number, number] }> = [
  { name: "red", rgb: [210, 30, 30] },
  { name: "green", rgb: [30, 150, 50] },
  { name: "blue", rgb: [30, 60, 210] },
  { name: "yellow", rgb: [240, 210, 30] },
];
/** Working models get all four right; ones served without what they need, one or two. */
const LEAST_SQUARES_RIGHT = 3;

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
 * The first dialect in which the backend embeds pictures and words so that they
 * match. A server can answer every request and still be of no use: asked in
 * the wrong shape, or serving a model without the padding or template it was
 * trained with, its vectors for pictures and for words are unrelated, and
 * searches would quietly find nothing. So each plain square must be nearer to
 * its own colour's name than to the others'. A fault of the backend itself ends
 * the search at once, since no other shape would be answered differently.
 */
export async function detectDialect(model: string, post: DialectPost): Promise<DialectVerdict> {
  let status = 0;
  let mismatched = false;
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
    const pictures: number[][] = [];
    const words: number[][] = [];
    for (const { name, rgb } of SQUARES) {
      const picture = await ask({ image: probeImage(rgb) });
      const query = picture && (await ask({ query: `a plain ${name} square` }));
      if (!picture || query?.length !== picture.length) break;
      pictures.push(picture);
      words.push(query);
    }
    if (pictures.length === SQUARES.length) {
      if (squaresRight(pictures, words) >= LEAST_SQUARES_RIGHT) {
        return { dialect, dims: pictures[0]!.length };
      }
      mismatched = true;
    } else if (isBackendFault(status)) break;
  }
  return { dialect: null, status, mismatched };
}

/** How many pictures are nearest to the words of the same place in the list. */
function squaresRight(pictures: readonly number[][], words: readonly number[][]): number {
  const cosine = (a: readonly number[], b: readonly number[]) =>
    a.reduce((sum, value, i) => sum + value * b[i]!, 0) / (Math.hypot(...a) * Math.hypot(...b));
  return pictures.filter((picture, own) => {
    const likeness = words.map((word) => cosine(picture, word));
    return likeness.every((value, i) => i === own || value < likeness[own]!);
  }).length;
}

/** A plain 64 by 64 PNG: large enough for every vision model's smallest patch grid. */
export function probeImage(
  rgb: readonly [number, number, number] = [128, 128, 128],
): EmbeddableImage {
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
  const row = Buffer.from([0, ...Array<readonly number[]>(side).fill(rgb).flat()]);
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array<Buffer>(side).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return { bytes, mimeType: "image/png" };
}
