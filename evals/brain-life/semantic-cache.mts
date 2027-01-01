// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manual only: tsx evals/brain-life/semantic-cache.mts /private/cache 1000|all
//   [/absolute/direct.json /absolute/recall.json /absolute/plan.json ...]
// Use only fictional run packets and plans. Rerun with new lookup packets
// to fill dynamic search misses. Cache hits never start an embedding call.
import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { timelineExtension } from "./stream-replay.mjs";
import { localEmbedder, MODEL } from "./gateway.mjs";
import { prepareSemanticCache, searchRequests, semanticDocuments } from "./semantic.mjs";

const [root, size, ...files] = process.argv.slice(2);
if (!root || !isAbsolute(root) || !size || !/^(all|[1-9]\d*)$/u.test(size))
  throw Error("Pass /absolute/private/cache 1000|all and optional absolute packet or plan files");
const started = performance.now();
const split = files[0]?.startsWith("stream-") ? files.shift()! : "";
const documents = semanticDocuments(
  size === "all" ? undefined : Number(size),
  timelineExtension(split),
);
const queries = files.flatMap((file) => {
  if (!isAbsolute(file) || !file.endsWith(".json") || statSync(file).size > 32 * 1024 * 1024)
    throw Error("Expected absolute synthetic packet or plan JSON paths under 32 MiB");
  try {
    return searchRequests(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    throw Error("Unrecognized synthetic packet or plan");
  }
});
let base: string | undefined;
const response = z.object({
  data: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        embedding: z.array(z.number()).length(1024),
      }),
    )
    .max(16),
});
let next = 0;
const summary = await prepareSemanticCache(
  root,
  documents,
  queries,
  async (input) => {
    base ??= await localEmbedder();
    if (!/^http:\/\/127\.0\.0\.1:\d{4,5}$/u.test(base))
      throw Error("Expected isolated loopback embedder");
    // A single in-flight request. A slow CPU making progress can run for
    // hours. Three minutes without completing one small batch is a failure.
    const result = await fetch(base + "/v1/embeddings", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(180_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: MODEL, input }),
    });
    if (!result.ok) throw Error("Local test embedding failed with HTTP " + result.status);
    const parsed = response.safeParse(await result.json().catch(() => null));
    if (!parsed.success) throw Error("Malformed local embedding response");
    const rows = parsed.data.data.sort((a, b) => a.index - b.index);
    if (rows.length !== input.length || rows.some((row, i) => row.index !== i))
      throw Error("Incomplete or duplicate embedding indices");
    return rows.map((row) => row.embedding);
  },
  (role, done, total) => {
    const now = performance.now();
    if (now >= next || done === total) {
      process.stderr.write(
        `[semantic-cache] ${role} ${done}/${total} elapsed=${Math.round((now - started) / 1000)}s\n`,
      );
      next = done === total ? 0 : now + 15_000;
    }
  },
);
process.stdout.write(JSON.stringify({ ...summary, wallMs: performance.now() - started }) + "\n");
