// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Picture descriptions over HTTP: beside the document's text, under the same access rule. */

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SCOPE_READ, SCOPE_WRITE_ALL } from "@omnesis/types";
import { setDocumentCaption } from "../../data/document-captions.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import {
  prepareDocumentsForWrite,
  upsertDocuments,
} from "../../data/repositories/DocumentRepository.js";
import { setLabFlag } from "../../lab/store.js";
import { createServer } from "../../server.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import type { DocumentInput, Scope } from "@omnesis/types";
import type Database from "better-sqlite3";

const CAPTION = {
  text: "A red kite over a harbour.",
  model: "vision-1",
  createdAt: "2026-03-05T10:00:00.000Z",
};

let path: string;
let db: Database.Database;
let app: ReturnType<typeof createServer>;

beforeEach(() => {
  path = join(tmpdir(), `omnesis-document-captions-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  setLabFlag(db, "imageUnderstanding", true);
  app = createServer(db, path);
  upsertDocuments(
    db,
    prepareDocumentsForWrite(
      ["kite", "plain"].map((name) => ({
        providerId: "files" as DocumentInput["providerId"],
        sourceId: "files:example" as DocumentInput["sourceId"],
        externalId: name,
        title: `${name}.png`,
        content: `${name}.png`,
        contentHash: `hash:${name}`,
        metadata: { documentType: "file" as const },
        sourceCreatedAt: "2026-03-04T09:00:00.000Z",
        sourceUpdatedAt: "2026-03-04T09:00:00.000Z",
      })),
    ),
  );
  setDocumentCaption(db, {
    documentId: id("kite"),
    text: CAPTION.text,
    model: CAPTION.model,
    createdAt: CAPTION.createdAt,
    pictureEtag: '"a"',
    promptVersion: 1,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

const id = (name: string) =>
  db.prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?").get(name)!
    .id;

function get(route: string, scopes: readonly Scope[], body?: unknown) {
  const device = createDevice(db, { name: `test-${randomUUID()}`, kind: "cli" });
  return app.request(route, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${createToken(db, device.id, scopes).token}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test("nothing carries a description while Image Understanding is off", async () => {
  setLabFlag(db, "imageUnderstanding", false);
  const one = await get(`/documents/${id("kite")}`, [SCOPE_READ]);
  const bulk = await get("/documents/bulk", [SCOPE_READ], { ids: [id("kite")] });
  for (const response of [one, bulk]) {
    expect(response.status).toBe(200);
    expect(await response.text()).not.toMatch(/caption|red kite/);
  }
});

test("a document carries its description, and one without has no such field", async () => {
  const kite = await (await get(`/documents/${id("kite")}`, [SCOPE_READ])).json();
  expect(kite).toMatchObject({ content: "kite.png", caption: CAPTION });
  const plain = await (await get(`/documents/${id("plain")}`, [SCOPE_READ])).json();
  expect(plain).not.toHaveProperty("caption");
});

test("a bulk read carries it with the text, and a summary carries neither", async () => {
  const ids = [id("kite"), id("plain")];
  const { docs } = (await (await get("/documents/bulk", [SCOPE_READ], { ids })).json()) as {
    docs: Record<string, Record<string, unknown>>;
  };
  expect(docs[ids[0]!]).toMatchObject({ caption: CAPTION });
  expect(docs[ids[1]!]).not.toHaveProperty("caption");
  const summary = (await (
    await get("/documents/bulk", [SCOPE_READ], { ids, summary: true })
  ).json()) as { docs: typeof docs };
  expect(summary.docs[ids[0]!]).not.toHaveProperty("caption");
});

test("who may not read the document does not get its description", async () => {
  const refused = await get(`/documents/${id("kite")}`, [SCOPE_WRITE_ALL]);
  expect(refused.status).toBe(403);
  expect(await refused.text()).not.toContain("kite over");
});
