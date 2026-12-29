// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadPicturePixelReader, type PicturePixelReader } from "@omnesis/attachments";
import { DocumentPreviewStore } from "../previews/store.js";
import { openEncryptedSqlite } from "../sqlite-encryption.js";
import { drawScene, sentOn } from "../testing/drawn-pictures.js";
import { MAX_LINKED_COPIES, SamePictureIndex } from "./same-picture-index.js";
import type Database from "better-sqlite3";

let path: string;
let store: DocumentPreviewStore;
let db: Database.Database;
let index: SamePictureIndex;
let decode: ReturnType<typeof vi.fn<PicturePixelReader>>;

const open = () => {
  store = DocumentPreviewStore.open(path, null);
  db = openEncryptedSqlite(path, { key: null });
  index = new SamePictureIndex(db, async () => decode);
};
const shut = () => {
  db.close();
  store.close();
};

beforeEach(async () => {
  path = join(process.env.OMNESIS_TEST_TMP ?? tmpdir(), `omnesis-same-${randomUUID()}.db`);
  decode = vi.fn((await loadPicturePixelReader())!);
  open();
});
afterEach(() => {
  shut();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

let minute = 0;
function put(documentId: string, bytes: Buffer): void {
  store.put({
    documentId,
    sourceId: "camera:one",
    contentType: "image/jpeg",
    width: 768,
    height: 576,
    capturedAt: new Date(Date.UTC(2026, 4, 1, 10, minute++)).toISOString(),
    bytes: new Uint8Array(bytes),
  });
}

/** Work out the links of everything waiting, as the service does. */
async function compareAll(pictures?: string[]): Promise<Record<string, string[]>> {
  const links: Record<string, string[]> = {};
  for (;;) {
    const waiting = (await index.pending(5))!;
    if (waiting.length === 0) return links;
    const found = await index.compare(waiting, pictures ?? waiting);
    for (const { documentId, others } of found.links) links[documentId] = others.sort();
    index.settle(found.compared);
  }
}

test("a resized copy is linked to its picture, and an unrelated one to nothing", async () => {
  const photo = await drawScene(1);
  put("photo", photo);
  put("other", await drawScene(2));
  expect(await compareAll()).toEqual({ photo: [], other: [] });

  put("chat", await sentOn(photo));
  expect(await compareAll()).toEqual({ chat: ["photo"] });
  put("email", await sentOn(photo, 640, 70));
  expect(await compareAll()).toEqual({ email: ["chat", "photo"] });
  expect(index.counts()).toEqual({ pictures: 4, copies: 3 });
});

test("the same bytes are read once, and nothing is read again after a restart", async () => {
  const photo = await drawScene(1);
  put("photo", photo);
  await compareAll();
  decode.mockClear();
  put("twin", photo);
  expect(await compareAll()).toEqual({ twin: ["photo"] });
  expect(decode).not.toHaveBeenCalled();

  shut();
  open();
  expect(await index.pending(5)).toEqual([]);
  put("chat", await sentOn(photo));
  expect(await compareAll()).toEqual({ chat: ["photo", "twin"] });
});

test("only pictures are compared, not the preview of a page or a video", async () => {
  const photo = await drawScene(1);
  put("photo", photo);
  put("page", photo);
  expect(await compareAll(["photo"])).toEqual({ photo: [], page: [] });
  expect(index.counts()).toEqual({ pictures: 1, copies: 0 });
});

test("a deleted picture is forgotten, and the ones left still recognise a copy", async () => {
  const photo = await drawScene(1);
  put("photo", photo);
  put("chat", await sentOn(photo));
  await compareAll();
  await store.deleteForDocuments(["photo"]);
  put("email", await sentOn(photo, 640, 70));
  expect(await compareAll()).toEqual({ email: ["chat"] });
});

test("a replaced picture is compared afresh", async () => {
  const photo = await drawScene(1);
  put("photo", photo);
  put("edited", await sentOn(photo));
  await compareAll();
  put("edited", await drawScene(3));
  expect(await compareAll()).toEqual({ edited: [] });
});

test("a picture replaced while it was being compared stays waiting", async () => {
  put("photo", await drawScene(1));
  const found = await index.compare(["photo"], ["photo"]);
  put("photo", await drawScene(2));
  index.settle(found.compared);
  expect(await index.pending(5)).toEqual(["photo"]);
});

test("a picture kept in very many places is a logo, and links nothing", async () => {
  const logo = await drawScene(4);
  const places = Array.from({ length: MAX_LINKED_COPIES }, (_, i) => `mail-${10 + i}`);
  for (const place of places) put(place, logo);
  const first = await compareAll();
  expect(Math.max(...Object.values(first).map((others) => others.length))).toBe(
    MAX_LINKED_COPIES - 1,
  );

  put("one-more", logo);
  const all = await compareAll();
  expect(Object.keys(all).sort()).toEqual([...places, "one-more"].sort());
  expect(Object.values(all).flat()).toEqual([]);
  put("another", logo);
  expect(await compareAll()).toEqual({ another: [] });
});

test("a series of shots, each like the one before, does not become one picture", async () => {
  // The camera turns a little further to the side in each.
  const wide = await drawScene(5);
  for (let i = 0; i < 12; i++) {
    const shot = sharp(wide).extract({ left: i * 3, top: 0, width: 720, height: 576 });
    put(`shot-${10 + i}`, await shot.jpeg().toBuffer());
  }
  const linked = await compareAll();
  expect(Object.values(linked).flat().length).toBeGreaterThan(0);
  expect(linked["shot-21"] ?? []).not.toContain("shot-10");
  expect(linked["shot-10"] ?? []).not.toContain("shot-21");
});

test("bytes that are no picture are looked at once and linked to nothing", async () => {
  put("broken", Buffer.from([0xff, 0xd8, 0xff, 1]));
  put("cut-off", Buffer.from([0xff, 0xd8, 0xff, 2]));
  expect(await compareAll()).toEqual({ broken: [], "cut-off": [] });
  expect(await index.pending(5)).toEqual([]);
});

test("without a decoder there is nothing to do", async () => {
  put("photo", await drawScene(1));
  expect(await new SamePictureIndex(db, async () => null).pending(5)).toBeNull();
});

test("links are removed for whatever may have them, even if writing them was cut short", async () => {
  expect(store.mayHaveSamePictureLinks()).toBe(false);
  const photo = await drawScene(1);
  put("photo", photo);
  put("chat", await sentOn(photo));
  // Compared and perhaps linked, but never settled.
  await index.compare(["photo", "chat"], ["photo", "chat"]);
  expect(store.mayHaveSamePictureLinks()).toBe(true);
  expect(index.linkedDocuments("")).toEqual(["chat", "photo"]);
  expect(index.linkedDocuments("chat")).toEqual(["photo"]);

  index.unsettle();
  expect(store.mayHaveSamePictureLinks()).toBe(false);
  decode.mockClear();
  expect(await compareAll()).toEqual({ photo: ["chat"], chat: ["photo"] });
  expect(decode).not.toHaveBeenCalled();
});

test("fingerprints of another version are made again", async () => {
  put("photo", await drawScene(1));
  await compareAll();
  db.prepare("UPDATE picture_fingerprints SET version = version + 1").run();
  shut();
  open();
  expect(await index.pending(5)).toEqual(["photo"]);
});

test("a store from before fingerprints gains them without a new schema version", () => {
  const version = db.pragma("user_version", { simple: true });
  db.exec("DROP TABLE picture_fingerprints");
  shut();
  open();
  expect(db.prepare("SELECT COUNT(*) AS n FROM picture_fingerprints").get()).toEqual({ n: 0 });
  expect(db.pragma("user_version", { simple: true })).toBe(version);
});
