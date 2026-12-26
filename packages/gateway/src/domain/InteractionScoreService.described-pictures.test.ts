// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A picture without text has a document of its own, so an album is many
// documents about one message. These hold the documents the sources build
// against the real scoring: the pictures add nothing to anybody's score, and
// the person who sent them is still found by `from:`.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  computeContentHash,
  ProviderId,
  SourceId,
} from "@omnesis/core";
import { computeInteractionScores, resolveDocumentPeople } from "../people.js";
import { resolvePersonDocIds } from "../search/person-filter.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import type { DocumentInput, PersonMention } from "@omnesis/types";

const SENT_AT = "2026-03-04T08:12:00.000Z";
const ME: Omit<PersonMention, "role"> = { emails: ["sarah@example.com"] };
const MAYA: Omit<PersonMention, "role"> = { name: "Maya", emails: ["maya@example.com"] };

let dir: string;
let db: ReturnType<typeof createFreshTestDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-interaction-pictures-"));
  db = createFreshTestDatabase(join(dir, "omnesis.db"));
  db.prepare(
    `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
     VALUES ('me', 'Me', 'contacts', TRUE, ?, ?, ?, ?)`,
  ).run(SENT_AT, SENT_AT, SENT_AT, SENT_AT);
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at)
     VALUES ('me-email', 'me', 'sarah@example.com', 'email', ?)`,
  ).run(SENT_AT);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function parent(id: string, documentType: string, people: PersonMention[]): DocumentInput {
  return {
    providerId: ProviderId("acme:sarah@example.com"),
    sourceId: SourceId("acme:sarah@example.com"),
    externalId: id,
    title: "Garden photos",
    content: `the text of ${id}`,
    contentHash: computeContentHash(id),
    metadata: { documentType, people },
    sourceCreatedAt: SENT_AT,
    sourceUpdatedAt: SENT_AT,
  };
}

function album(of: DocumentInput, count = 10): DocumentInput[] {
  return Array.from({ length: count }, (_, i) =>
    buildMediaAttachmentDocument(of, `IMG_${i}.jpg`, {
      mimeType: "image/jpeg",
      sizeBytes: 400_000 + i,
      description: `Picture attached to "${of.title}"`,
    }),
  );
}

function store(docs: DocumentInput[]): void {
  for (const doc of docs) {
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
         metadata, source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      doc.externalId,
      doc.providerId,
      doc.sourceId,
      doc.externalId,
      doc.title,
      doc.content,
      doc.contentHash,
      JSON.stringify(doc.metadata),
      SENT_AT,
      SENT_AT,
      SENT_AT,
      SENT_AT,
    );
    resolveDocumentPeople(db, doc.externalId, doc.metadata.people ?? [], doc.sourceId, SENT_AT);
  }
}

const maya = () =>
  (
    db
      .prepare("SELECT person_id AS id FROM person_aliases WHERE alias = 'maya@example.com'")
      .get() as {
      id: string;
    }
  ).id;
const countsOf = (personId: string) => {
  const row = computeInteractionScores(db).rows.find((one) => one.personId === personId);
  return { inbound: row?.inboundCount, outbound: row?.outboundCount };
};

describe("pictures without text and interaction scores", () => {
  test.each([
    ["received", { ...MAYA, role: "sender" }, { ...ME, role: "recipient" }],
    ["sent", { ...ME, role: "sender" }, { ...MAYA, role: "recipient" }],
  ] as const)("an album %s by mail counts as its one message", (_name, from, to) => {
    const mail = parent("mail-1", "email", [from, to]);
    store([mail]);
    const before = countsOf(maya());
    expect((before.inbound ?? 0) + (before.outbound ?? 0)).toBeGreaterThan(0);
    store(album(mail));
    expect(countsOf(maya())).toEqual(before);
  });

  test("an album in a chat counts as its one day", () => {
    const day = parent("chat:2026-03-04", "conversation", [
      { ...ME, role: "participant" },
      { ...MAYA, role: "participant" },
    ]);
    store([day]);
    const before = countsOf(maya());
    store(album(day));
    expect(countsOf(maya())).toEqual(before);
  });

  test("a file whose text was read still counts", () => {
    const mail = parent("mail-1", "email", [
      { ...MAYA, role: "sender" },
      { ...ME, role: "recipient" },
    ]);
    store([mail]);
    const before = countsOf(maya());
    const meta = { mimeType: "application/pdf", sizeBytes: 4_000 };
    store(
      buildAttachmentDocuments(
        mail,
        "plan.pdf",
        { text: "The planting plan", truncated: false },
        meta,
      ),
    );
    expect(countsOf(maya()).inbound).toBeGreaterThan(before.inbound!);
  });

  test("the sender of a picture is found by who sent it, a recipient only by name", () => {
    const mail = parent("mail-1", "email", [
      { ...MAYA, role: "sender" },
      { ...ME, role: "recipient" },
    ]);
    const photos = album(mail, 2);
    store([mail, ...photos]);
    const ids = photos.map((photo) => photo.externalId);
    const from = ["sender", "author", "owner"];
    expect(resolvePersonDocIds(db, [maya()], from)).toEqual(expect.arrayContaining(ids));
    expect(resolvePersonDocIds(db, ["me"], from)).toEqual([]);
    expect(resolvePersonDocIds(db, ["me"])).toEqual(expect.arrayContaining(ids));
  });
});
