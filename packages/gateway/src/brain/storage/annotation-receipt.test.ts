// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { KEYED_MIGRATIONS } from "../../data/keyed-migrations.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { captureAnnotationCheck } from "./annotation-check.js";
import {
  createDocAnnotation,
  getDocAnnotation,
  invalidateAnnotationsForDoc,
  listRecentLiveAnnotations,
  updateDocAnnotation,
} from "./annotations.js";
import {
  createPersonAnnotation,
  findUnchangedPersonAnnotation,
  getPersonAnnotation,
  invalidatePersonAnnotationsForDoc,
  listLivePersonAnnotationsForPerson,
  listRecentLivePersonAnnotations,
  revisePersonAnnotation,
} from "./person-annotations.js";
import type Database from "better-sqlite3";

let db: Database.Database;
let path: string;
const now = 1000;
const proposal = {
  claimType: "craft",
  claimText: "Makes porcelain lanterns sold in pairs.",
  claimBasis: "synthesized" as const,
  confidence: 0.5,
  evidenceDocId: "listing",
  evidenceQuote: "Makes porcelain lanterns.",
  additionalEvidence: [{ docId: "quantity", quote: "Sold in pairs." }],
  createdByRun: "test",
};
const personProposal = { ...proposal, id: "person-note", personId: "person" };
const stamp = { verificationState: "verified" as const, lastVerifiedAt: now };
const window = { sinceMs: 0, limit: 10 };
const profile = () => listLivePersonAnnotationsForPerson(db, "person", { profileAt: now });
const reuse = () =>
  findUnchangedPersonAnnotation(db, personProposal.id, personProposal, {
    maxCharacters: 500,
    maxFacts: 10,
  });

beforeEach(() => {
  path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
  db.prepare(
    "INSERT INTO people(id,canonical_name,source,first_seen,last_seen,created_at,updated_at) VALUES('person','Maya','test',?,?,?,?)",
  ).run(now, now, now, now);
  for (const [id, words] of [
    ["piece", "Lanterns"],
    ["listing", proposal.evidenceQuote],
    ["quantity", "Sold in pairs. First edition."],
  ]) {
    db.prepare(
      "INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at) VALUES(?,'test','test',?,?,?,?,?,?,?,?)",
    ).run(id, id, id, words, `version-${id}`, now, now, now, now);
  }
  createDocAnnotation(
    db,
    {
      ...proposal,
      ...stamp,
      id: "note",
      docId: "piece",
      check: captureAnnotationCheck(db, ["piece", "listing", "quantity"]),
    },
    now,
  );
  createPersonAnnotation(
    db,
    { ...personProposal, ...stamp, check: captureAnnotationCheck(db, ["listing", "quantity"]) },
    now,
  );
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

function expectCurrent() {
  expect(getDocAnnotation(db, "note")?.verificationState).toBe("verified");
  expect(listRecentLiveAnnotations(db, window)).toHaveLength(1);
  expect(listRecentLivePersonAnnotations(db, window)).toHaveLength(1);
  expect(profile()).toHaveLength(1);
  expect(reuse()?.id).toBe(personProposal.id);
}
function expectWithheld() {
  expect(listRecentLiveAnnotations(db, window)).toHaveLength(0);
  expect(listRecentLivePersonAnnotations(db, window)).toHaveLength(0);
  expect(profile()).toHaveLength(0);
  expect(reuse()).toBeNull();
  expect(getDocAnnotation(db, "note")?.verificationState).toBe("unverified");
  expect(getPersonAnnotation(db, personProposal.id)?.verificationState).toBe("unverified");
  expect(listLivePersonAnnotationsForPerson(db, "person")).toHaveLength(1);
}

it.each([
  ["title only", "UPDATE documents SET title='Samples only' WHERE id='quantity'"],
  [
    "same evidence text, new authority",
    "UPDATE documents SET metadata=json_object('evidenceAuthority','example') WHERE id='listing'",
  ],
  [
    "second source replacement",
    "UPDATE documents SET content_hash='new', content='Sample only. Sold in pairs.' WHERE id='quantity'",
  ],
  [
    "secondary source hidden",
    "INSERT OR REPLACE INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES('quantity','version-quantity',1,1)",
  ],
  [
    "lost second citation",
    "UPDATE doc_annotation_evidence SET broken_at=1 WHERE position=1; UPDATE person_annotation_evidence SET broken_at=1 WHERE position=1",
  ],
  [
    "same source, different passage",
    "UPDATE doc_annotation_evidence SET evidence_quote='First edition.' WHERE position=1; UPDATE person_annotation_evidence SET evidence_quote='First edition.' WHERE position=1",
  ],
  [
    "same tick, new wording",
    "UPDATE doc_annotations SET claim_text='Does not sell them'; UPDATE person_annotations SET claim_text='Does not sell them'",
  ],
] as const)("withholds the old positive before any cascade for %s", (_, sql) => {
  expectCurrent();
  db.exec(sql);
  expectWithheld();
});

it("binds document subject separately and keeps unrelated approvals", () => {
  db.exec("UPDATE documents SET title='Not for sale' WHERE id='piece'");
  expect(listRecentLiveAnnotations(db, window)).toHaveLength(0);
  expect(profile()).toHaveLength(1);
  expect(reuse()?.id).toBe(personProposal.id);
});

it("an idempotent upgrade keeps old notes, never retroactively certifies them, and a fresh recheck restores eligibility", () => {
  const migration = KEYED_MIGRATIONS.find((m) => m.key === "2026-12-30-annotation-receipts")!;
  expect(migration?.invalidatesSourceCursors).toBe(false);
  for (const table of ["doc_annotations", "person_annotations"])
    db.exec(`ALTER TABLE ${table} DROP COLUMN verification_receipt`);
  migration.up(db);
  migration.up(db);
  expectWithheld();
  updateDocAnnotation(db, "note", { lastVerifiedAt: now + 1 }, now + 1);
  revisePersonAnnotation(db, personProposal.id, { lastVerifiedAt: now + 1 }, now + 1);
  expectWithheld();
  updateDocAnnotation(
    db,
    "note",
    {
      ...stamp,
      check: captureAnnotationCheck(db, ["piece", "listing", "quantity"], {
        kind: "doc",
        id: "note",
      }),
    },
    now + 2,
  );
  revisePersonAnnotation(
    db,
    personProposal.id,
    {
      ...stamp,
      check: captureAnnotationCheck(db, ["listing", "quantity"], {
        kind: "person",
        id: personProposal.id,
      }),
    },
    now + 2,
  );
  expectCurrent();
});

it("keeps verifier-free hints distinct from a deferred verification", () => {
  db.exec("UPDATE person_annotations SET verification_state='unverified'");
  expect(profile()).toHaveLength(0);
  db.exec("UPDATE person_annotations SET verification_state=NULL");
  expect(profile()).toHaveLength(1);
  expect(reuse()).toBeNull();
});

it("old approvals cannot crowd eligible facts out of the first page", () => {
  const stale = { ...proposal, ...stamp, claimType: "earlier" };
  // A historical import lacks a current receipt.
  createDocAnnotation(db, { ...stale, id: "previous", docId: "piece" }, now + 1);
  createPersonAnnotation(db, { ...stale, id: "from-history", personId: "person" }, now + 1);
  const first = { sinceMs: 0, limit: 1 };
  expect(listRecentLiveAnnotations(db, first).map((r) => r.id)).toEqual(["note"]);
  expect(listRecentLivePersonAnnotations(db, first).map((r) => r.id)).toEqual(["person-note"]);
  expect(
    listLivePersonAnnotationsForPerson(db, "person", { limit: 1, profileAt: now + 2 }).map(
      (r) => r.id,
    ),
  ).toEqual(["person-note"]);
  expect(getDocAnnotation(db, "previous")?.verificationState).toBe("unverified");
});

it.each([-1, 0, 1])(
  "delayed change notification leaves only current approvals intact (clock gap %i)",
  (gap) => {
    const change = now + 1;
    const reviewed = change + gap;
    db.exec(
      "UPDATE documents SET content_hash='second-edition',content='Sold in pairs. Second edition.' WHERE id='quantity'",
    );
    expectWithheld();
    const positive = { verificationState: "verified" as const, lastVerifiedAt: reviewed };
    updateDocAnnotation(
      db,
      "note",
      {
        ...positive,
        check: captureAnnotationCheck(db, ["piece", "listing", "quantity"], {
          kind: "doc",
          id: "note",
        }),
      },
      reviewed,
    );
    revisePersonAnnotation(
      db,
      personProposal.id,
      {
        ...positive,
        check: captureAnnotationCheck(db, ["listing", "quantity"], {
          kind: "person",
          id: personProposal.id,
        }),
      },
      reviewed,
    );
    expectCurrent();
    expect(invalidateAnnotationsForDoc(db, "quantity", change).flaggedUnverified).toBe(0);
    expect(invalidatePersonAnnotationsForDoc(db, "quantity", change).flaggedUnverified).toBe(0);
    expectCurrent();
    // Another rewrite in that same tick must not hide behind the timestamp.
    db.exec(
      "UPDATE documents SET content_hash='third-edition',content='Sold in pairs. Third edition.' WHERE id='quantity'",
    );
    expect(invalidateAnnotationsForDoc(db, "quantity", change).flaggedUnverified).toBe(1);
    expect(invalidatePersonAnnotationsForDoc(db, "quantity", change).flaggedUnverified).toBe(1);
    expectWithheld();
  },
);

it("refills a prime and profile page when newer receipts point at an earlier title", () => {
  db.exec(`INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at)
   VALUES('later','test','test','later','Bookings','A visit is planned.','version',1,1,1,1)`);
  const item = {
    ...stamp,
    claimType: "visit",
    claimText: "A visit is planned.",
    evidenceDocId: "later",
    evidenceQuote: "A visit is planned.",
    claimBasis: "quoted" as const,
    confidence: 0.5,
    createdByRun: "seed",
  };
  createDocAnnotation(
    db,
    { ...item, id: "visit", docId: "piece", check: captureAnnotationCheck(db, ["piece", "later"]) },
    now + 1,
  );
  createPersonAnnotation(
    db,
    {
      ...item,
      id: "person-visit",
      personId: "person",
      check: captureAnnotationCheck(db, ["later"]),
    },
    now + 1,
  );
  const first = { sinceMs: 0, limit: 1 };
  const check = (ids: string[]) => {
    for (const [i, rows] of [
      listRecentLiveAnnotations(db, first),
      listRecentLivePersonAnnotations(db, first),
      listLivePersonAnnotationsForPerson(db, "person", { limit: 1, profileAt: now + 2 }),
    ].entries())
      expect(rows.map((r) => r.id)).toEqual([ids[i]]);
  };
  check(["visit", "person-visit", "person-visit"]);
  db.exec("UPDATE documents SET title='Draft only' WHERE id='later'");
  check(["note", "person-note", "person-note"]);
  expect(listLivePersonAnnotationsForPerson(db, "person", 1)[0]?.id).toBe("person-visit");
  expect(listRecentLiveAnnotations(db, { ...first, limit: 0 })).toEqual([]);
});

it("confidence changes cannot promote an earlier approval to a different basis", () => {
  db.exec(
    "UPDATE doc_annotations SET claim_basis='quoted', confidence=0.9;UPDATE person_annotations SET claim_basis='quoted', confidence=0.9",
  );
  expectWithheld();
});
