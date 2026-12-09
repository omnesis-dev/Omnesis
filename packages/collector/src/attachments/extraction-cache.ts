// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  createLogger,
  readSecretJsonFile,
  writeSecretJsonFile,
  ResourceBudget,
  type AttachmentExtractFn,
} from "@omnesis/core";

const log = createLogger("collector:attachments:cache");
const resultSchema = z.object({
  text: z.string(),
  pages: z.number().optional(),
  truncated: z.boolean(),
  noText: z.literal(true).optional(),
  noExtractor: z.literal(true).optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

/** Cache only complete reads; a failed or partial backend result must remain retryable. */
export function withExtractionCache(
  extract: AttachmentExtractFn,
  options: { configDir: string; maxBytes?: number },
): AttachmentExtractFn {
  const directory = join(options.configDir, "cache", "extractions");
  const maxBytes = options.maxBytes ?? 256 * 1024 * 1024;
  if (maxBytes === 0) return extract;
  const sizes = new Map<string, number>();
  const maintenance = new ResourceBudget(1);
  const reads = new ResourceBudget(16);
  const pending = new Map<string, ReturnType<AttachmentExtractFn>>();
  let total = 0;
  const evict = async (): Promise<void> => {
    while (total > maxBytes && sizes.size > 0) {
      const [oldName, oldSize] = sizes.entries().next().value!;
      await unlink(join(directory, oldName));
      sizes.delete(oldName);
      total -= oldSize;
    }
  };
  const initialized = (async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const entries = await readdir(directory);
    const files = await Promise.all(
      entries
        .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
        .map((name) =>
          reads.run(async () => ({
            name,
            info: await stat(join(directory, name)).catch(() => null),
          })),
        ),
    );
    for (const { name, info } of files.sort(
      (a, b) => (a.info?.mtimeMs ?? 0) - (b.info?.mtimeMs ?? 0),
    )) {
      if (!info?.isFile()) continue;
      sizes.set(name, info.size);
      total += info.size;
    }
    await evict();
  })();
  // A cache is optional. Observe initialization immediately even if no source reads attachments.
  const ready = initialized.catch((error: unknown) => {
    log.warn(
      `Extraction cache unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  return async (bytes, mime, opts) => {
    const key = createHash("sha256")
      .update(JSON.stringify([1, mime.toLowerCase(), opts?.maxTextLength ?? null]))
      .update(bytes)
      .digest("hex");
    const pendingKey = `${key}:${opts?.reportUnconfigured === true}`;
    const existing = pending.get(pendingKey);
    if (existing) return structuredClone(await existing);
    const operation = (async () => {
      await ready;
      const name = `${key}.json`;
      const path = join(directory, name);
      try {
        const stored = resultSchema.safeParse(
          await readSecretJsonFile(path, { configDir: options.configDir }),
        );
        if (stored.success && !stored.data.noExtractor && !stored.data.extra?.ocrIncomplete) {
          const size = sizes.get(name);
          if (size !== undefined) {
            sizes.delete(name);
            sizes.set(name, size);
          }
          return stored.data;
        }
      } catch {
        /* A missing, corrupt or unreadable cache never substitutes for extraction. */
      }
      const result = await extract(bytes, mime, opts);
      if (result && !result.noExtractor && !result.extra?.ocrIncomplete) {
        await maintenance.run(async () => {
          try {
            const serializedSize = Buffer.byteLength(JSON.stringify(result));
            if (serializedSize > maxBytes) return;
            await writeSecretJsonFile(path, result, { configDir: options.configDir });
            const size = (await stat(path)).size;
            total += size - (sizes.get(name) ?? 0);
            sizes.delete(name);
            sizes.set(name, size);
            await evict();
          } catch (error) {
            log.warn(
              `Extraction cache write failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        });
      }
      return result;
    })();
    pending.set(pendingKey, operation);
    try {
      return structuredClone(await operation);
    } finally {
      pending.delete(pendingKey);
    }
  };
}
