// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { buildAttachmentDocuments, buildMediaAttachmentDocument } from "@omnesis/core";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { admitContentPassDocuments } from "./content-pass-admission.js";
import { upsertDocuments } from "./repositories/DocumentRepository.js";
import type { DocumentInput } from "@omnesis/types";
import type { Db } from "./types.js";

const FILE = { mimeType: "application/pdf", sizeBytes: 4_096 };
const PARENT = {
  providerId: "synth-mail",
  sourceId: "synth-mail:inbox",
  externalId: "message-1",
  title: "Quarterly plan",
  content: "The whole message.",
  contentHash: "message",
  metadata: { documentType: "email" },
  sourceCreatedAt: "2026-03-02T08:00:00.000Z",
  sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
} as unknown as DocumentInput;

let db: Db;
let dbPath: string;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  upsertDocuments(db, [PARENT]);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
});

const read = (text: string) =>
  buildAttachmentDocuments(PARENT, "plan.pdf", { text, truncated: false }, FILE);
const described = () =>
  buildMediaAttachmentDocument(PARENT, "plan.pdf", { ...FILE, description: "A file." });
const admitted = (documents: DocumentInput[]) =>
  admitContentPassDocuments(db, documents, "").map((document) => document.externalId);
const ids = (documents: DocumentInput[]) => documents.map((document) => document.externalId);

test("a file is taken when none is stored, or when only a description is", () => {
  const full = read("Budget for the third quarter, 4200.");
  expect(admitted(full)).toEqual(ids(full));
  upsertDocuments(db, [described()]);
  expect(admitted(full)).toEqual(ids(full));
});

test("a stored text is left alone, whatever the new one says", () => {
  upsertDocuments(db, read("Budget for the third quarter, 4200."));
  expect(admitted(read("Budget for the third quarter, 4300, revised."))).toEqual([]);
  expect(admitted([described()])).toEqual([]);
});

test("the parts of a long text go together, over several requests too", () => {
  const parts = read("A line of the plan with 42 words.\n".repeat(40_000));
  expect(parts.length).toBeGreaterThan(1);
  expect(admitted(parts)).toEqual(ids(parts));
  // The first request stored the first part; the rest complete it.
  upsertDocuments(db, parts.slice(0, 1));
  expect(admitted(parts.slice(1))).toEqual(ids(parts.slice(1)));
  // Once whole, nothing of another reading is mixed in.
  upsertDocuments(db, parts.slice(1));
  expect(admitted(parts)).toEqual([]);
  expect(admitted(parts.slice(1))).toEqual([]);
});

test("a page sent again after its first part alone was stored completes that text", () => {
  const parts = read("A line of the plan with 42 words.\n".repeat(40_000));
  expect(parts.length).toBeGreaterThan(2);
  upsertDocuments(db, parts.slice(0, 1));
  expect(admitted(parts)).toEqual(ids(parts.slice(1)));
  upsertDocuments(db, parts.slice(1, 2));
  expect(admitted(parts)).toEqual(ids(parts.slice(2)));
  upsertDocuments(db, parts.slice(2));
  expect(admitted(parts)).toEqual([]);
});

test("a page sent again adds no part of another reading to a text stored in part", () => {
  const parts = read("A line of the plan with 42 words.\n".repeat(40_000));
  const other = read("A line of the plan with 43 words.\n".repeat(40_000));
  expect(other.length).toBe(parts.length);
  upsertDocuments(db, parts.slice(0, 1));
  expect(admitted(other)).toEqual([]);
});

test("a full reading sent over several requests replaces every part of a partial one", () => {
  const long = (words: string) => `A line of the plan with ${words}.\n`.repeat(40_000);
  const partial = buildAttachmentDocuments(
    PARENT,
    "plan.pdf",
    { text: long("41 words"), truncated: false, extra: { ocrIncomplete: true } },
    FILE,
  );
  const full = read(long("42 words"));
  expect(partial.length).toBe(full.length);
  upsertDocuments(db, partial);
  // A later part alone says nothing until the first part of its reading is stored.
  expect(admitted(full.slice(1))).toEqual([]);
  upsertDocuments(db, full.slice(0, 1));
  expect(admitted(full.slice(1))).toEqual(ids(full.slice(1)));
  expect(admitted(full)).toEqual(ids(full.slice(1)));
  upsertDocuments(db, full.slice(1));
  expect(admitted(full)).toEqual([]);
  expect(admitted(partial)).toEqual([]);
});
