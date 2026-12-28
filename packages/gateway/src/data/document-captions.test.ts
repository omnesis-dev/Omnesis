// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CAPTION_LABEL } from "@omnesis/types";
import { setLabFlag } from "../lab/store.js";
import { withCaptions } from "./caption-view.js";
import {
  createDocumentCaptionsTable,
  hideReplacedCaptions,
  listCaptionChanges,
  readDocumentCaption,
  readLabelledDescriptions,
  readStoredCaptions,
  setDocumentCaption,
} from "./document-captions.js";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";
import { prepareDocumentsForWrite, upsertDocuments } from "./repositories/DocumentRepository.js";
import { upsertSourceDocumentProfiles } from "./repositories/SourceDocumentProfileRepository.js";
import { runSchemaSetup } from "./schema.js";
import type { DocumentInput } from "@omnesis/types";

const DEVICE_LINE = "Phone says: a boat";
const BODY = `Photo\nTaken in spring\n${DEVICE_LINE}`;

let db: Database.Database;

beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  runSchemaSetup(db);
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  setLabFlag(db, "imageUnderstanding", true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
});

function put(externalId: string, over: Partial<DocumentInput> = {}): string {
  upsertDocuments(
    db,
    prepareDocumentsForWrite([
      {
        providerId: "camera" as DocumentInput["providerId"],
        sourceId: "camera:local" as DocumentInput["sourceId"],
        externalId,
        title: "Photo",
        content: BODY,
        contentHash: `hash:${externalId}`,
        metadata: { documentType: "photo" },
        sourceCreatedAt: "2026-03-04T09:00:00.000Z",
        sourceUpdatedAt: "2026-03-04T09:00:00.000Z",
        ...over,
      },
    ]),
  );
  return db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
    .get(externalId)!.id;
}

function describePicture(documentId: string, text = "A red kite.", pictureEtag = '"a"'): boolean {
  return setDocumentCaption(db, {
    documentId,
    text,
    pictureEtag,
    model: "vision-1",
    promptVersion: 1,
    createdAt: "2026-03-05T10:00:00.000Z",
  });
}

const row = (id: string) => db.prepare("SELECT * FROM documents WHERE id = ?").get(id);

function view(id: string) {
  return withCaptions(db, [
    db
      .prepare<[string], { id: string; sourceId: string; title: string; content: string }>(
        "SELECT id, source_id AS sourceId, title, content FROM documents WHERE id = ?",
      )
      .get(id)!,
  ])[0]!;
}

describe("the description table", () => {
  test("is added by one keyed migration that leaves source cursors alone and can run again", () => {
    const found = KEYED_MIGRATIONS.filter((m) => m.key === "2026-12-26-document-captions");
    expect(found).toHaveLength(1);
    expect(found[0]!.invalidatesSourceCursors).toBe(false);
    const id = put("kite");
    describePicture(id);
    createDocumentCaptionsTable(db);
    expect(readDocumentCaption(db, id)?.text).toBe("A red kite.");
  });

  test("keeps a description without touching the document", () => {
    const id = put("kite");
    const before = row(id);
    expect(describePicture(id)).toBe(true);
    expect(row(id)).toEqual(before);
    expect(readDocumentCaption(db, id)).toEqual({
      text: "A red kite.",
      model: "vision-1",
      createdAt: "2026-03-05T10:00:00.000Z",
    });
  });

  test("keeps the description when the source sends the document again, changed or not", () => {
    const id = put("kite");
    describePicture(id);
    put("kite");
    put("kite", { content: "Photo\nTaken in summer", contentHash: "hash:other" });
    expect(readDocumentCaption(db, id)?.text).toBe("A red kite.");
  });

  test("goes with its document, and a document that has gone takes none", () => {
    const id = put("kite");
    describePicture(id);
    db.prepare("DELETE FROM documents WHERE id = ?").run(id);
    expect(readStoredCaptions(db, [id]).size).toBe(0);
    expect(describePicture(id)).toBe(false);
  });

  test("hides the description of a replaced picture only", () => {
    const kite = put("kite");
    const boat = put("boat");
    describePicture(kite);
    describePicture(boat);
    hideReplacedCaptions(db, [
      { documentId: kite, etag: '"b"' },
      { documentId: boat, etag: '"a"' },
    ]);
    expect(readDocumentCaption(db, kite)).toBeUndefined();
    expect(readStoredCaptions(db, [kite]).get(kite)?.pictureEtag).toBe('"a"');
    expect(readDocumentCaption(db, boat)?.text).toBe("A red kite.");
  });

  test("lists every change once and in order, even within one millisecond", () => {
    const ids = [put("one"), put("two"), put("three")];
    for (const id of ids) describePicture(id);
    const all = listCaptionChanges(db, null, 10);
    expect(all.map((change) => change.documentId)).toEqual(ids);
    expect(listCaptionChanges(db, all[1]!, 10)).toEqual([all[2]]);
    hideReplacedCaptions(db, [{ documentId: ids[0]!, etag: '"b"' }]);
    expect(listCaptionChanges(db, all[2]!, 10).map((c) => c.documentId)).toEqual([ids[0]]);
  });
});

describe("the device's own description", () => {
  const declare = () =>
    upsertSourceDocumentProfiles(
      db,
      [
        { sourceType: "camera", profile: { deviceCaption: { linePrefix: "Phone says: " } } },
      ] as unknown as Parameters<typeof upsertSourceDocumentProfiles>[1],
      0,
    );

  test("gives way while the gateway has one, and is back when that is hidden", () => {
    declare();
    const id = put("boat");
    expect(view(id).content).toBe(BODY);
    describePicture(id);
    expect(view(id)).toMatchObject({
      content: "Photo\nTaken in spring",
      caption: { text: "A red kite." },
    });
    hideReplacedCaptions(db, [{ documentId: id, etag: '"b"' }]);
    expect(view(id).content).toBe(BODY);
    expect(view(id).caption).toBeUndefined();
  });

  test("stays when the source never declared how it marks one", () => {
    const id = put("boat");
    describePicture(id);
    expect(view(id).content).toBe(BODY);
  });

  test("leaves the title when nothing else was said", () => {
    declare();
    const id = put("boat", { content: DEVICE_LINE });
    describePicture(id);
    expect(view(id).content).toBe("Photo");
  });

  test("is recognised from what a phone announces for a source it hosts", () => {
    db.prepare(
      `INSERT INTO devices (id, name, kind, capabilities, paired_at) VALUES ('phone', 'Phone', 'ios', ?, 0)`,
    ).run(JSON.stringify({ deviceCaptions: { camera: { linePrefix: "Phone says: " } } }));
    const id = put("boat");
    describePicture(id);
    expect(view(id).content).toBe("Photo\nTaken in spring");
  });
});

test("a description cut short ends on a whole word, or a whole character without spaces", () => {
  const start = (text: string) => {
    const id = put("boat");
    describePicture(id, text);
    return readLabelledDescriptions(db, [id], "start").get(id);
  };
  expect(start("A red\n kite.")).toBe(`${CAPTION_LABEL} A red kite.`);
  expect(start("harbour ".repeat(40))).toBe(`${CAPTION_LABEL} ${"harbour ".repeat(18).trim()}…`);
  expect(start(`a${"\u{1F6B2}".repeat(100)}`)).toBe(`${CAPTION_LABEL} a${"\u{1F6B2}".repeat(74)}…`);
});
