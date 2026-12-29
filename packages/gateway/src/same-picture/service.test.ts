// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadPicturePixelReader, type PicturePixelReader } from "@omnesis/attachments";
import { DocumentPreviewStore } from "../previews/store.js";
import { openEncryptedSqlite } from "../sqlite-encryption.js";
import { drawScene, sentOn } from "../testing/drawn-pictures.js";
import { SamePictureIndex, type SamePictureLinks } from "./same-picture-index.js";
import { SamePictureService } from "./service.js";
import type Database from "better-sqlite3";
import type { SamePictureClient } from "./client.js";

let path: string;
let store: DocumentPreviewStore;
let db: Database.Database;
let decode: ReturnType<typeof vi.fn<PicturePixelReader>>;
let service: SamePictureService;
let on: boolean;
/** Each pair of linked documents, as the corpus holds them. */
let pairs: Set<string>;
let write: ReturnType<typeof vi.fn<(entries: readonly SamePictureLinks[]) => Promise<void>>>;
let rest: ReturnType<typeof vi.fn<() => Promise<void>>>;
let assertDiskSpace: ReturnType<typeof vi.fn<() => void>>;

const linked = (pictures: Record<string, boolean>) =>
  vi.waitFor(() => expect(Object.fromEntries([...pairs].map((p) => [p, true]))).toEqual(pictures));

function begin(): void {
  const index = new SamePictureIndex(db, async () => decode);
  service = new SamePictureService({
    store,
    client: { index, rest, close: async () => {} } as unknown as SamePictureClient,
    writeGate: { setSamePictureLinks: write },
    picturesAmong: async (ids) => ids,
    enabled: () => on,
    assertDiskSpace,
    settleMs: 1,
  });
  service.start();
}

beforeEach(async () => {
  path = join(process.env.OMNESIS_TEST_TMP ?? tmpdir(), `omnesis-same-${randomUUID()}.db`);
  store = DocumentPreviewStore.open(path, null);
  db = openEncryptedSqlite(path, { key: null });
  decode = vi.fn((await loadPicturePixelReader())!);
  on = true;
  pairs = new Set();
  write = vi.fn(async (entries) => {
    for (const { documentId, others } of entries) {
      for (const pair of [...pairs]) if (pair.split("+").includes(documentId)) pairs.delete(pair);
      for (const other of others) pairs.add([documentId, other].sort().join("+"));
    }
  });
  rest = vi.fn(async () => {});
  assertDiskSpace = vi.fn();
});
afterEach(async () => {
  vi.useRealTimers();
  await service.close();
  db.close();
  store.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

function put(documentId: string, bytes: Buffer): void {
  store.put({
    documentId,
    sourceId: "camera:one",
    contentType: "image/jpeg",
    width: 768,
    height: 576,
    capturedAt: "2026-05-01T10:00:00.000Z",
    bytes: new Uint8Array(bytes),
  });
}
const idle = () => vi.waitFor(() => expect(store.mayHaveSamePictureLinks()).toBe(true));

test("links pictures kept before it started and those that arrive later", async () => {
  const photo = await drawScene(1);
  put("photo", photo);
  put("chat", await sentOn(photo));
  begin();
  await linked({ "chat+photo": true });
  put("email", await sentOn(photo, 640, 70));
  await linked({ "chat+photo": true, "chat+email": true, "email+photo": true });
});

test("turned off, the links go; turned on again, they return without reading a picture", async () => {
  const photo = await drawScene(1);
  put("photo", photo);
  put("chat", await sentOn(photo));
  begin();
  await linked({ "chat+photo": true });
  on = false;
  service.configChanged();
  await linked({});
  await vi.waitFor(() => expect(store.mayHaveSamePictureLinks()).toBe(false));

  put("later", await sentOn(photo, 640, 70));
  await vi.waitFor(() => expect(rest).toHaveBeenCalled());
  expect(pairs.size).toBe(0);
  decode.mockClear();
  on = true;
  service.configChanged();
  await linked({ "chat+photo": true, "chat+later": true, "later+photo": true });
  // The one that arrived meanwhile, and the family's first picture it is compared with.
  expect(decode).toHaveBeenCalledTimes(2);
});

test("off from the start, it reads nothing and writes nothing", async () => {
  on = false;
  put("photo", await drawScene(1));
  begin();
  await vi.waitFor(() => expect(rest).toHaveBeenCalled());
  expect(decode).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

test("links left by a gateway that stopped before settling are removed when it starts off", async () => {
  const photo = await drawScene(1);
  put("photo", photo);
  put("chat", await sentOn(photo));
  await new SamePictureIndex(db, async () => decode).compare(["photo", "chat"], ["photo", "chat"]);
  pairs.add("chat+photo");
  on = false;
  begin();
  await linked({});
});

test("closed while links are being removed, it takes up the rest at the next start", async () => {
  const photo = await drawScene(1);
  put("photo", photo);
  put("chat", await sentOn(photo));
  begin();
  await linked({ "chat+photo": true });
  await idle();
  let closing: Promise<void> | undefined;
  write.mockImplementationOnce(async () => {
    closing = service.close();
  });
  on = false;
  service.configChanged();
  await vi.waitFor(() => expect(closing).toBeDefined());
  await closing;
  expect(pairs.size).toBe(1);
  expect(store.mayHaveSamePictureLinks()).toBe(true);
  begin();
  await linked({});
});

test("a failed write or a full disk is tried again later, and nothing is skipped", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const photo = await drawScene(1);
  put("photo", photo);
  put("chat", await sentOn(photo));
  assertDiskSpace.mockImplementationOnce(() => {
    throw new Error("disk is full");
  });
  write.mockRejectedValueOnce(new Error("writer is busy"));
  begin();
  await vi.advanceTimersByTimeAsync(10);
  await vi.waitFor(() => expect(assertDiskSpace).toHaveBeenCalledTimes(1));
  expect(write).not.toHaveBeenCalled();
  for (const attempts of [1, 2]) {
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(write.mock.calls.length).toBeGreaterThanOrEqual(attempts);
    });
  }
  await linked({ "chat+photo": true });
});
