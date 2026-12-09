// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, rm, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { withExtractionCache } from "./extraction-cache.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function options() {
  const configDir = await mkdtemp(join(tmpdir(), "extraction-cache-"));
  directories.push(configDir);
  return { configDir };
}

test("unchanged bytes reuse complete OCR across collector restarts and concurrent calls", async () => {
  const opts = await options();
  const read = vi.fn(async () => ({
    text: "Fictional exhibition catalogue",
    truncated: false,
    extra: { ocr: true },
  }));
  const extract = withExtractionCache(read, opts);
  const bytes = new Uint8Array([1, 2, 3]);
  const results = await Promise.all([extract(bytes, "image/png"), extract(bytes, "image/png")]);
  expect(read).toHaveBeenCalledTimes(1);
  results[0]!.text = "mutated";
  const paused = vi.fn(async () => null);
  expect(await withExtractionCache(paused, opts)(bytes, "image/png")).toMatchObject({
    text: "Fictional exhibition catalogue",
  });
  expect(paused).not.toHaveBeenCalled();
  await extract(new Uint8Array([1, 2, 4]), "image/png");
  await extract(bytes, "image/png", { maxTextLength: 100 });
  expect(read).toHaveBeenCalledTimes(3);
});

test("failed and partial reads do not poison a later complete extraction", async () => {
  const opts = await options();
  const read = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      text: "native only",
      truncated: false,
      extra: { ocrIncomplete: true },
    })
    .mockResolvedValue({ text: "complete", truncated: false });
  const extract = withExtractionCache(read, opts);
  const bytes = new Uint8Array([7]);
  await extract(bytes, "application/pdf");
  await extract(bytes, "application/pdf");
  expect(await extract(bytes, "application/pdf")).toMatchObject({ text: "complete" });
  expect(await extract(bytes, "application/pdf")).toMatchObject({ text: "complete" });
  expect(read).toHaveBeenCalledTimes(3);
});

test("the persistent cache stays within its disk budget", async () => {
  const opts = { ...(await options()), maxBytes: 2500 };
  const read = vi.fn(async () => ({ text: "invented text ".repeat(40), truncated: false }));
  const extract = withExtractionCache(read, opts);
  for (let value = 0; value < 12; value++) await extract(new Uint8Array([value]), "text/plain");
  const directory = join(opts.configDir, "cache", "extractions");
  const sizes = await Promise.all(
    (await readdir(directory)).map(async (name) => (await stat(join(directory, name))).size),
  );
  expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(opts.maxBytes);
  expect(sizes.length).toBeLessThan(12);
});

test("concurrent callers retain their unconfigured-result policy", async () => {
  const opts = await options();
  const extract = withExtractionCache(
    async (_bytes, _mime, request) =>
      request?.reportUnconfigured ? { text: "", truncated: false, noExtractor: true } : null,
    opts,
  );
  const bytes = new Uint8Array([9]);
  const [reported, ordinary] = await Promise.all([
    extract(bytes, "image/png", { reportUnconfigured: true }),
    extract(bytes, "image/png"),
  ]);
  expect(reported).toMatchObject({ noExtractor: true });
  expect(ordinary).toBeNull();
});

test("a smaller budget after restart evicts old entries before serving the cache", async () => {
  const opts = await options();
  const read = async () => ({ text: "fictional exhibition ".repeat(40), truncated: false });
  const extract = withExtractionCache(read, { ...opts, maxBytes: 10000 });
  for (let value = 0; value < 5; value++) await extract(new Uint8Array([value]), "text/plain");
  await withExtractionCache(read, { ...opts, maxBytes: 1500 })(new Uint8Array([4]), "text/plain");
  const directory = join(opts.configDir, "cache", "extractions");
  const sizes = await Promise.all(
    (await readdir(directory)).map(async (name) => (await stat(join(directory, name))).size),
  );
  expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1500);
});
