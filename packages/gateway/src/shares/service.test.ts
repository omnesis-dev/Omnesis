// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { directWriteGate } from "../write-gate.js";
import { getNoteEntry, deleteNoteEntry } from "../sources/omnesis-notes/storage.js";
import { shareMetadata } from "../http/schemas/notes.js";
import { resolveFfmpegPath } from "../transcribe/audio-decode.js";
import { processLauncher } from "../process-launcher/index.js";
import { ShareService, type ShareDeps } from "./service.js";
import { readItems } from "./storage.js";
import { readFrames } from "./video.js";
import type { DocumentInput } from "@omnesis/types";

let cacheDir: string;
let db: ReturnType<typeof createFreshTestDatabase>;
let service: ShareService;
let docs: Map<string, DocumentInput>;
let id: string;
function start(options: Partial<ShareDeps> = {}) {
  service = new ShareService({
    cacheDir,
    db,
    writer: directWriteGate(db),
    project: vi.fn(),
    ingest: async (rows) => {
      for (const doc of rows) docs.set(doc.externalId, doc);
    },
    remove: async (ids) => {
      for (const key of ids) docs.delete(key);
    },
    ...options,
  });
}
function note(items: unknown[], extra: Record<string, unknown> = {}) {
  return shareMetadata.parse({
    id,
    capturedAt: "2026-02-03T15:00:00Z",
    surface: "ios-share",
    items,
    ...extra,
  });
}
const photo = { kind: "file", name: "board.png", mimeType: "image/png" };
const link = { kind: "url", url: "https://example.org/manual", enrich: "full" };
const text = { kind: "text", text: "A selected passage" };
const data = () => new Map([[0, new File(["temporary pixels"], "board.png")]]);
beforeEach(async () => {
  id = randomUUID();
  cacheDir = await mkdtemp(join(tmpdir(), "omnesis-test-"));
  db = createFreshTestDatabase(join(cacheDir, "test.db"));
  docs = new Map();
});
afterEach(async () => {
  await service?.dispose();
  db.close();
  await rm(cacheDir, { force: true, recursive: true });
});

test("the encrypted spool resumes after interrupted OCR and no pixels or keys remain after extraction", async () => {
  const hold = Promise.withResolvers<void>();
  const ocr = vi.fn(async () => {
    await hold.promise;
    return { text: "first" };
  });
  start({ ocr });
  await service.accept(note([photo]), data(), null);
  await vi.waitFor(() => expect(ocr).toHaveBeenCalledOnce());
  const dir = join(cacheDir, "incoming");
  const row = readItems(db, id)[0]!;
  expect(row.hasOriginal).toBe(false);
  expect(await readFile(join(dir, row.key), "utf8")).not.toContain("temporary pixels");
  const stopping = service.dispose();
  hold.resolve();
  await stopping;
  expect(docs.size).toBe(0);
  await writeFile(join(dir, randomUUID()), "orphan");
  start({
    ocr: async (bytes) => ({
      text: new TextDecoder().decode(bytes) === "temporary pixels" ? "Studio layout" : "wrong",
    }),
  });
  await service.idle();
  expect(service.receipt(id).items[0]?.text).toBe("Studio layout");
  expect(readItems(db, id)[0]?.secret).toBeNull();
  expect(await readdir(dir)).toEqual([]);
  expect(docs.size).toBe(1);
});
test.each(["no-text", "unavailable", "failed"] as const)(
  "discards pixels for %s and preserves siblings",
  async (status) => {
    start({ ocr: async () => (status === "no-text" ? { text: "" } : null) });
    const files = data();
    if (status === "failed") {
      const hold = Promise.withResolvers<void>();
      await service.dispose();
      start({
        enrich: async () => {
          await hold.promise;
          return { text: "", status: "unavailable" };
        },
      });
      await service.accept(note([link, photo, text]), new Map([[1, files.get(0)!]]), null);
      await writeFile(join(cacheDir, "incoming", readItems(db, id)[1]!.key), "corrupt");
      hold.resolve();
    } else await service.accept(note([photo, text]), files, null);
    await service.idle();
    const receipt = service.receipt(id);
    expect(receipt.status).toBe("partial");
    expect(receipt.items.at(-2)?.status).toBe(status);
    expect(receipt.items.at(-1)?.text).toBe(text.text);
    expect(await readdir(join(cacheDir, "incoming"))).toEqual([]);
  },
);
test("opt-out does no network work, preserves time marker, explicit refresh retains prior good snapshot on failure", async () => {
  const enrich = vi
    .fn<NonNullable<ShareDeps["enrich"]>>()
    .mockResolvedValueOnce({ status: "ok", title: "Field guide", text: "Ink types" })
    .mockResolvedValue({ status: "unavailable", text: "" });
  start({ enrich });
  await service.accept(note([{ ...link, enrich: "off", offsetSeconds: 96 }]), new Map(), null);
  await service.idle();
  expect(enrich).not.toHaveBeenCalled();
  expect(service.receipt(id).items[0]?.text).toContain("1:36");
  await service.refresh(id, 0, "full");
  await service.idle();
  expect(service.receipt(id).items[0]?.text).toContain("Ink types");
  await service.refresh(id, 0, "metadata");
  await service.idle();
  expect(service.receipt(id).items[0]).toMatchObject({
    status: "partial",
    text: expect.stringContaining("Ink types"),
  });
  expect(docs.size).toBe(1);
});
test("deletion aborts enrichment and delayed results or mobile retries never resurrect it", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const hold = Promise.withResolvers<void>();
  start({
    enrich: async (_, options) => {
      started.resolve(options.signal!);
      await hold.promise;
      return { status: "ok", text: "late" };
    },
  });
  const meta = note([link]);
  await service.accept(meta, new Map(), null);
  const signal = await started.promise;
  deleteNoteEntry(db, id);
  service.deleted(id);
  hold.resolve();
  await service.idle();
  expect(signal.aborted).toBe(true);
  expect(docs.size).toBe(0);
  expect(readItems(db, id)).toEqual([]);
  await expect(service.accept(meta, new Map(), null)).rejects.toMatchObject({ status: 409 });
  expect(getNoteEntry(db, id)).toBeNull();
});
test("append is atomic, ordered and idempotent across capture days, with an overall item limit", async () => {
  start();
  await service.accept(note([text], { text: "Before" }), new Map(), null);
  const append = note([text, text], {
    text: "After",
    appendTo: id,
    id: randomUUID(),
    capturedAt: "2026-05-01T13:00:00Z",
  });
  await Promise.all(
    [1, 2].map(async () => expect((await service.accept(append, new Map(), null)).id).toBe(id)),
  );
  await service.idle();
  expect(getNoteEntry(db, id)?.text).toBe("Before\n\nAfter");
  expect(readItems(db, id).map((r) => r.position)).toEqual([0, 1, 2]);
  expect(new Set(readItems(db, id).map((r) => r.day)).size).toBe(1);
  expect(docs.size).toBe(3);
  await expect(
    service.accept(note(Array(14).fill(text), { id: randomUUID(), appendTo: id }), new Map(), null),
  ).rejects.toMatchObject({ status: 409 });
  expect(readItems(db, id)).toHaveLength(3);
});
test("direct link files go through OCR and contact photos and notes are excluded", async () => {
  const ocr = vi.fn(async () => ({ text: "Room 15" }));
  start({
    ocr,
    enrich: async () => ({
      status: "ok",
      text: "",
      file: { name: "sign.png", mimeType: "image/png", bytes: Buffer.from("sign") },
    }),
  });
  const contact = new File(
    ["BEGIN:VCARD\nFN:Example\nPHOTO:private\nNOTE:hidden\nEND:VCARD"],
    "name.vcf",
  );
  await service.accept(
    note([link, { kind: "file", mimeType: "text/vcard", name: "name.vcf" }]),
    new Map([[1, contact]]),
    null,
  );
  await service.idle();
  expect(service.receipt(id).items.map((i) => i.text)).toEqual([
    expect.stringContaining("Room 15"),
    "FN:Example",
  ]);
  expect(ocr).toHaveBeenCalledOnce();
});
test("samples frames from an actual synthetic clip, with no duplicate transcript lines", async () => {
  start();
  const ffmpeg = await resolveFfmpegPath();
  if (!ffmpeg) return;
  const clip = await processLauncher().run(
    ffmpeg,
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:s=160x120:r=1:d=12",
      "-c:v",
      "mpeg4",
      "-f",
      "matroska",
      "pipe:1",
    ],
    { timeoutMs: 15000 },
  );
  expect(clip.exitCode).toBe(0);
  const ocr = vi.fn(async () => ({ text: "Schedule board" }));
  const r = await readFrames(clip.stdout, ocr, new AbortController().signal);
  expect(r.text).toBe("[00:00] Schedule board");
  expect(ocr).toHaveBeenCalledTimes(2);
});
test("a rejected projection cannot starve siblings, and the pending projection survives a restart", async () => {
  const ingest = vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValue(undefined);
  start({ ingest });
  await service.accept(note([text, { ...link, enrich: "off" }]), new Map(), null);
  await service.idle();
  expect(ingest).toHaveBeenCalledTimes(2);
  expect(ingest.mock.calls[1]?.[0][0].metadata.extra.retainedLinkUrls).toEqual([link.url]);
  await service.dispose();
  start();
  await service.idle();
  expect([...docs.values()].map((doc) => doc.content)).toEqual([text.text]);
});
test("adding the first annotation replaces the placeholder and preserves the original receipt", async () => {
  start();
  await service.accept(note([text]), new Map(), null);
  await service.accept(
    note([text], { id: randomUUID(), appendTo: id, text: "Keep this" }),
    new Map(),
    null,
  );
  await service.idle();
  expect(getNoteEntry(db, id)?.text).toBe("Keep this");
  expect(service.receipt(id).items).toHaveLength(2);
});
