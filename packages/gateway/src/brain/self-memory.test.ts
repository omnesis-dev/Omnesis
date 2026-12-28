// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Wiring test for `resolveSelfMemory` — the DB→prompt path both agents use:
 * the feature gate, self-person resolution, the merge-expanding annotation
 * query, and the rendered injection block. Fixture data is invented.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { upsertDocuments } from "../db.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { createPersonAnnotation } from "./storage/person-annotations.js";
import { saveKnowledgeNode } from "./knowledge/storage.js";
import { readKnowledgeSourceRevision } from "./knowledge/source-revision.js";
import { resolveSelfMemory } from "./self-memory.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
const NOW = Date.parse("2026-07-02T10:00:00.000Z");

function testDbPath(): string {
  return fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
}
function cleanupDb(path: string): void {
  for (const s of ["", "-wal", "-shm", "-journal"]) if (existsSync(path + s)) unlinkSync(path + s);
}
function insertDoc(db: Db, externalId: string, content: string): string {
  const doc: DocumentInput = {
    providerId: ProviderId("google"),
    sourceId: SourceId("gmail-test"),
    externalId,
    title: `Message ${externalId}`,
    content,
    contentHash: `hash-${externalId}-${content.length}`,
    metadata: {},
    sourceCreatedAt: "2026-01-01T10:00:00.000Z",
    sourceUpdatedAt: "2026-01-01T10:00:00.000Z",
  };
  upsertDocuments(db, [doc]);
  return db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
    .get(externalId)!.id;
}
function insertPerson(db: Db, id: string, name: string, isSelf: number): void {
  db.prepare(
    `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
     VALUES (?, ?, 'test', ?, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
  ).run(id, name, isSelf);
}
function selfFact(
  db: Db,
  id: string,
  claimType: string,
  claimText: string,
  evidenceDocId: string,
  now: number,
): void {
  createPersonAnnotation(
    db,
    {
      id,
      personId: "per_self",
      claimType,
      claimText,
      evidenceDocId,
      evidenceQuote: "a verbatim grounding quote",
      confidence: 0.8,
      claimBasis: "quoted",
      createdByRun: "r",
    },
    now,
  );
}

describe("resolveSelfMemory", () => {
  let path: string;
  let db: Db;
  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });

  test("returns empty (and never touches the store) when the feature is off", () => {
    insertPerson(db, "per_self", "TestSelf", 1);
    const docId = insertDoc(db, "d1", "the user founded Acme");
    selfFact(db, "pa1", "role", "Founder of Acme", docId, NOW);
    expect(resolveSelfMemory(db, false)).toEqual({
      selfPersonId: null,
      selfMemory: "",
      annotationIds: [],
    });
  });

  test("returns empty when self is not yet identified (no is_self person)", () => {
    insertPerson(db, "per_other", "TestOther", 0);
    expect(resolveSelfMemory(db, true)).toEqual({
      selfPersonId: null,
      selfMemory: "",
      annotationIds: [],
    });
  });

  test("resolves the self id but an empty block when self has no annotations", () => {
    insertPerson(db, "per_self", "TestSelf", 1);
    const res = resolveSelfMemory(db, true);
    expect(res.selfPersonId).toBe("per_self");
    expect(res.selfMemory).toBe("");
  });

  test("selects topical priors first, within the evidence and presentation budgets", () => {
    insertPerson(db, "per_self", "TestSelf", 1);
    const doc = insertDoc(db, "older", "astronomy");
    const other = insertDoc(db, "newer", "pottery");
    selfFact(db, "pa1", "interest", "Builds telescopes", doc, NOW);
    selfFact(db, "pa2", "interest", "Glazes ceramics", other, NOW + 1);
    const budget = { maxFacts: 1, maxCharacters: 500 };
    const read = (query: string) => resolveSelfMemory(db, true, undefined, { query, budget });
    expect(read("Which telescopes?").annotationIds).toEqual(["pa1"]);
    expect(read("ceramics").annotationIds).toEqual(["pa2"]);
    expect(
      resolveSelfMemory(db, true, undefined, { budget, documentIds: [doc] }).annotationIds,
    ).toEqual(["pa1"]);
    expect(
      resolveSelfMemory(db, true, undefined, { budget: { ...budget, maxCharacters: 12 } })
        .annotationIds,
    ).toEqual([]);
    expect(
      resolveSelfMemory(db, true, undefined, { excludedSources: ["gmail-test"] }).annotationIds,
    ).toEqual([]);
    db.prepare("UPDATE person_annotations SET invalidated_at=? WHERE id='pa1'").run(NOW + 2);
    expect(read("telescopes").selfMemory).not.toContain("telescopes");
  });

  test("the active profile excludes expired, future and disputed claims without erasing history", () => {
    insertPerson(db, "per_self", "TestSelf", 1);
    const doc = insertDoc(db, "evidence", "workspace");
    selfFact(db, "pa_window", "role", "Studio steward", doc, NOW);
    db.prepare(
      `INSERT INTO knowledge_nodes(id,kind,owner_id,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
      VALUES ('pa_window','person_annotation','pa_window','role','','',1,1,'h','current','{}','{}',?,?)`,
    ).run(NOW, NOW);
    db.prepare(
      `INSERT INTO knowledge_claims(node_id,id,text,span_start,span_end,support_logic,verification,fingerprint,meaning_revision,meaning_hash,valid_from,valid_until)
      VALUES ('pa_window','claim','role',0,4,'all','verified','f',1,'h',?,?)`,
    ).run(NOW, NOW + 2);
    const active = (now: number) => resolveSelfMemory(db, true, undefined, { now }).annotationIds;
    // The manually seeded mirror is unavailable while its owner update is pending.
    expect(active(NOW)).toEqual([]);
    db.prepare("DELETE FROM knowledge_owner_changes WHERE owner_id='pa_window'").run();
    expect(active(NOW - 1)).toEqual([]);
    expect(active(NOW)).toEqual(["pa_window"]);
    expect(active(NOW + 2)).toEqual([]);
    db.prepare(
      "UPDATE knowledge_claims SET epistemic_status='disputed' WHERE node_id='pa_window'",
    ).run();
    expect(active(NOW + 1)).toEqual([]);
  });

  test("withdraws a changed evidence binding before the queued cascade and restores it after review", () => {
    insertPerson(db, "per_self", "TestSelf", 1);
    const doc = insertDoc(db, "clay", "I prefer dark clay.");
    selfFact(db, "pa_clay", "preference", "Prefers dark clay.", doc, NOW);
    const other = insertDoc(db, "ink", "Use ink.");
    selfFact(db, "pa_ink", "interest", "Uses ink.", other, NOW + 1);
    const active = (query?: string) =>
      resolveSelfMemory(db, true, undefined, { query, now: NOW + 10 }).annotationIds;
    const save = (revision: number) => {
      saveKnowledgeNode(
        db,
        {
          id: "pa_clay",
          ownerId: "pa_clay",
          kind: "person_annotation",
          title: "Material",
          expectedRevision: revision,
          markdown: `<claim id="clay" refs="source:${doc}">Prefers dark clay.</claim>`,
          inputVersions: { [`source:${doc}`]: readKnowledgeSourceRevision(db, doc)! },
        },
        NOW + 2 + revision,
      );
      db.prepare("DELETE FROM knowledge_owner_changes WHERE owner_id='pa_clay'").run();
    };
    save(0);
    expect(active()).toEqual(["pa_ink", "pa_clay"]);
    // Same words of support, different context. A newer generation must be
    // reviewed even if the original quotation still occurs.
    expect(insertDoc(db, "clay", "For tiles only. I prefer dark clay.")).toBe(doc);
    expect(active()).toEqual(["pa_ink"]);
    expect(active("clay")).not.toContain("pa_clay");
    save(1);
    expect(active("clay")).toContain("pa_clay");
  });

  test("renders the self person's live annotations into the injected block", () => {
    insertPerson(db, "per_self", "TestSelf", 1);
    const docId = insertDoc(db, "d1", "the user founded Acme and prefers mornings");
    selfFact(db, "pa1", "role", "Founder of Acme", docId, NOW);
    selfFact(db, "pa2", "preference", "Prefers morning workouts", docId, NOW + 1000);
    const res = resolveSelfMemory(db, true);
    expect(res.selfPersonId).toBe("per_self");
    expect(res.selfMemory).toContain("(role, conf");
    expect(res.selfMemory).toContain("Founder of Acme");
    expect(res.selfMemory).toContain("Prefers morning workouts");
    // Every injected line carries the reground pointer to its evidence doc.
    expect(res.selfMemory).toContain("[annotation person:pa1; reground: doc ");
  });
});
