// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { DocumentPreviewStore } from "../previews/store.js";
import { createImageIndexClient, type ImageIndexClient } from "./image-index-client.js";

const MODEL = "local/pictures";
const REFERENCE = [
  [0.1, 0],
  [-0.1, 0],
  [0, 0.1],
  [0, -0.1],
].map((v) => Float32Array.from(v));

const path = join(tmpdir(), `omnesis-image-client-${randomUUID()}.db`);
let store: DocumentPreviewStore | undefined;
let client: ImageIndexClient | undefined;

afterEach(async () => {
  await client?.close();
  store?.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

it("reads and searches an encrypted store from its worker, and again after a rest", async () => {
  const key = randomBytes(32);
  const keyHex = key.toString("hex");
  store = DocumentPreviewStore.open(path, key);
  const { etag } = store.put({
    documentId: "kite",
    sourceId: "camera:one",
    contentType: "image/jpeg",
    width: 4,
    height: 4,
    capturedAt: "2026-05-01T10:00:00.000Z",
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 1]),
  });
  client = createImageIndexClient({ path, keyHex, backgroundWorkerNice: 0 });

  const [picture] = await client.index.pending(MODEL, 5);
  expect(picture).toMatchObject({ documentId: "kite", etag, contentType: "image/jpeg" });
  expect([...picture!.bytes]).toEqual([0xff, 0xd8, 0xff, 1]);
  await client.index.store(MODEL, "kite", etag, Float32Array.of(1, 0));

  const search = () => client!.index.search(MODEL, Float32Array.of(1, 0), REFERENCE, 10);
  expect((await search()).matches.map((match) => match.documentId)).toEqual(["kite"]);
  await client.rest();
  expect((await search()).matches.map((match) => match.documentId)).toEqual(["kite"]);

  await client.close();
  await expect(client.index.counts(MODEL)).rejects.toThrow(/closed/);
}, 60_000);
