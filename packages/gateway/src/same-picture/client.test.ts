// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { DocumentPreviewStore } from "../previews/store.js";
import { drawScene, sentOn } from "../testing/drawn-pictures.js";
import { createSamePictureClient, type SamePictureClient } from "./client.js";

const path = join(tmpdir(), `omnesis-same-picture-client-${randomUUID()}.db`);
let store: DocumentPreviewStore | undefined;
let client: SamePictureClient | undefined;

afterEach(async () => {
  await client?.close();
  store?.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

it("compares the pictures of an encrypted store in its worker, and again after a rest", async () => {
  const key = randomBytes(32);
  store = DocumentPreviewStore.open(path, key);
  const put = (documentId: string, bytes: Buffer) =>
    store!.put({
      documentId,
      sourceId: "camera:one",
      contentType: "image/jpeg",
      width: 768,
      height: 576,
      capturedAt: "2026-05-01T10:00:00.000Z",
      bytes: new Uint8Array(bytes),
    });
  const photo = await drawScene(1);
  put("photo", photo);
  client = createSamePictureClient({ path, keyHex: key.toString("hex"), backgroundWorkerNice: 0 });
  const { index } = client;

  expect(await index.pending(5)).toEqual(["photo"]);
  await index.settle((await index.compare(["photo"], ["photo"])).compared);
  await client.rest();
  put("chat", await sentOn(photo));
  expect(await index.pending(5)).toEqual(["chat"]);
  expect((await index.compare(["chat"], ["chat"])).links).toEqual([
    { documentId: "chat", others: ["photo"] },
  ]);
  expect(await index.counts()).toEqual({ pictures: 2, copies: 2 });

  await client.close();
  await expect(index.counts()).rejects.toThrow(/closed/);
}, 60_000);
