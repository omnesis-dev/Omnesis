// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { HttpEmbedder } from "@omnesis/gateway/src/indexer/http-embedder.js";
import { getEmbedderPrefixes } from "@omnesis/gateway/src/indexer/embedder-prefixes.js";
import { modeLacks } from "../private-stat.mjs";
import { digest } from "./schema.mjs";
import type { Embedder } from "@omnesis/gateway/src/indexer/types.js";

// Keep these in sync with scripts/test-embedder.sh. An explicit run may
// populate an independent cache on loopback. Replay needs no network.
export const MODEL = "Qwen/Qwen3-Embedding-0.6B";
export const MODEL_FILE = "06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439";
export const DIM = 1024;
const prefixes = getEmbedderPrefixes("qwen");
type Role = "document" | "query";
export function endpoint(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !url.port ||
    url.pathname !== "/" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error("Only the dedicated local test embedder is supported");
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return url.origin;
}

export async function checkPinnedServer(base: string) {
  const response = await fetch(endpoint(base) + "/v1/models", {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const list = (await response.json()) as { data?: { id: string }[] };
  if (!response.ok || list.data?.length !== 1 || list.data[0]!.id !== MODEL)
    throw Error("Wrong test embedder");
}

function vectorBytes(vec: Float32Array) {
  if (vec.length !== DIM || !vec.every(Number.isFinite) || !vec.some((x) => x !== 0))
    throw Error("Invalid vector");
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}
export function cacheKey(text: string, role: Role) {
  return digest(JSON.stringify([MODEL, MODEL_FILE, DIM, prefixes, role, text]));
}
export function encode(key: string, vec: Float32Array) {
  const bytes = vectorBytes(vec);
  return Buffer.concat([
    Buffer.from(digest(Buffer.concat([Buffer.from(key), bytes])), "hex"),
    bytes,
  ]);
}
export function decode(key: string, packed: Buffer) {
  if (packed.length !== DIM * 4 + 32) throw Error("Incomplete vector");
  const data = packed.subarray(32);
  const vec = new Float32Array(
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
  );
  if (!packed.equals(encode(key, vec))) throw Error("Cache identity mismatch");
  return vec;
}

// Only complete immutable entries become visible, even if two local
// experiments happen to fill the same key at the same time.
function install(path: string, data: Buffer) {
  const temp = path + "." + randomUUID();
  writeFileSync(temp, data, { mode: 0o600, flag: "wx" });
  try {
    linkSync(temp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    unlinkSync(temp);
  }
}

export class VectorBank implements Embedder {
  private readonly items = new Map<string, Float32Array>();
  private readonly online?: HttpEmbedder;
  private readonly batchQueries?: HttpEmbedder;
  misses = 0;
  failed = false;
  constructor(
    private readonly root: string,
    server?: string,
  ) {
    if (!existsSync(root)) mkdirSync(root, { recursive: true, mode: 0o700 });
    const dir = lstatSync(root);
    if (!dir.isDirectory() || !modeLacks(dir, 0o077))
      throw Error("Use a private cache directory with mode 0700");
    if (server) {
      const opts = {
        baseUrl: endpoint(server),
        model: MODEL,
        batchSize: 8,
        maxBackgroundRequests: 1,
        timeoutMs: 120000,
        allowRemoteInference: false,
      };
      this.online = new HttpEmbedder({ ...opts, prefixes });
      // The production Qwen role changes only the prefix. Warm many
      // independent short queries with the same encoding in one batch.
      this.batchQueries = new HttpEmbedder({
        ...opts,
        prefixes: { ...prefixes, document: prefixes.query },
      });
    }
  }
  private path(key: string) {
    return join(this.root, key + ".v1");
  }
  private async supply(texts: string[], role: Role) {
    const keys = texts.map((t) => cacheKey(t, role));
    const missing = new Map<string, string>();
    for (const [i, key] of keys.entries()) {
      if (this.items.has(key)) continue;
      const p = this.path(key);
      if (!existsSync(p)) missing.set(key, texts[i]!);
      else this.items.set(key, decode(key, readFileSync(p)));
    }
    const entries = [...missing];
    if (entries.length && !this.online)
      throw Error("Incomplete embedding cache. Populate it explicitly first.");
    for (let offset = 0; offset < entries.length; offset += 32) {
      const batch = entries.slice(offset, offset + 32);
      const inputs = batch.map((x) => x[1]);
      const vectors =
        role === "query"
          ? inputs.length === 1
            ? [await this.online!.embedQuery(inputs[0]!)]
            : await this.batchQueries!.embed(inputs)
          : await this.online!.embed(inputs);
      if (vectors.length !== batch.length) throw Error("Incomplete embedding batch");
      this.misses += vectors.length;
      for (const [i, [key]] of batch.entries()) {
        const v = vectors[i]!;
        const bytes = encode(key, v);
        const p = this.path(key);
        install(p, bytes);
        // Concurrent lanes may have filled the same key. Both arms
        // always consume exactly the stored values.
        this.items.set(key, decode(key, readFileSync(p)));
      }
    }
    return keys.map((k) => new Float32Array(this.items.get(k)!));
  }
  warm(queries: string[]) {
    return this.supply(queries, "query");
  }
  embed(texts: string[]) {
    return this.supply(texts, "document");
  }
  async embedQuery(text: string) {
    try {
      return (await this.supply([text], "query"))[0]!;
    } catch (err) {
      this.failed = true;
      throw err;
    }
  }
  async dispose() {
    this.items.clear();
    await this.online?.dispose();
    await this.batchQueries?.dispose();
  }
}
