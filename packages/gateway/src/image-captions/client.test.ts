// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { DocumentPreviewStore } from "../previews/store.js";
import { createCaptionStateClient, type CaptionStateClient } from "./client.js";

const path = join(tmpdir(), `omnesis-caption-client-${randomUUID()}.db`);
let store: DocumentPreviewStore | undefined;
let client: CaptionStateClient | undefined;

afterEach(async () => {
  await client?.close();
  store?.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

it("lists the pictures of an encrypted store in its worker, and again after a rest", async () => {
  const key = randomBytes(32);
  store = DocumentPreviewStore.open(path, key);
  const etag = (documentId: string) =>
    store!.put({
      documentId,
      sourceId: "camera:one",
      contentType: "image/jpeg",
      width: 4,
      height: 4,
      capturedAt: "2026-05-01T10:00:00.000Z",
      bytes: new Uint8Array(randomBytes(64)),
    }).etag;
  const first = etag("a");
  const second = etag("b");
  store.captionState().sort([{ documentId: "a", etag: first, state: "described" }]);
  client = createCaptionStateClient({ path, keyHex: key.toString("hex"), backgroundWorkerNice: 0 });

  expect(await client.index.pictures("", 1)).toEqual([
    { documentId: "a", etag: first, state: "described" },
  ]);
  await client.rest();
  expect(await client.index.pictures("a", 5)).toEqual([
    { documentId: "b", etag: second, state: "unsorted" },
  ]);
}, 60_000);
