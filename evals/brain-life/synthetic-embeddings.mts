// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manual, fictional benchmark inputs only. Share the isolated local
// embedder and response checks across cache writers.
import { z } from "zod";
import { localEmbedder, MODEL } from "./gateway.mjs";

export function syntheticEmbeddings() {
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
  return async (input: string[]) => {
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
  };
}
