// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { backfillOnePerson } from "../../domain/PeopleResolutionService.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { saveKnowledgeNode } from "./storage.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import { matchWorldChanges } from "./world-routing.js";
import type Database from "better-sqlite3";

let dir: string;
let db: Database.Database;
const title = "Granite mosaic";
function put(id: string, counterpart: string, incoming = false) {
  const people = [
    { role: incoming ? "sender" : "recipient", emails: [counterpart + "@example.org"] },
    { role: incoming ? "recipient" : "sender", isSelf: true },
  ];
  const date = incoming ? "2026-02-07" : "2026-02-03";
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES (?1,'test',?2,?1,?3,?4,?1,?5,?6,?6,?6,?6)`,
  ).run({
    1: id,
    2: "fixtures:" + id,
    3: title,
    4: incoming ? "Confirmed." : "Can you supply the sample?",
    5: JSON.stringify({ people }),
    6: date,
  });
  expect(backfillOnePerson(db)).toMatchObject({ resolved: 2 });
}
function request(id: string, code: string) {
  put(id, id);
  saveKnowledgeNode(
    db,
    {
      id: "request-" + id,
      kind: "wiki",
      title,
      expectedRevision: 0,
      markdown:
        '<claim id="ask" refs="source:' + id + '">Granite mosaic: ' + code + " pending.</claim>",
      inputVersions: { ["source:" + id]: readKnowledgeSourceRevision(db, id)! },
    },
    1,
  );
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-reply-routing-"));
  db = createFreshTestDatabase(join(dir, "test.db"));
  db.exec(`INSERT INTO people(id,canonical_name,source,is_self,first_seen,last_seen,created_at,updated_at)
    VALUES('local','Fixture owner','test',1,'2026','2026','2026','2026')`);
  request("east", "GM850");
  request("west", "GM851");
  put("reply", "west", true);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function match(excluded: string[] = []) {
  return matchWorldChanges(db, {
    id: "reply",
    revision: readKnowledgeSourceRevision(db, "reply")!,
    tasks: true,
    excluded,
  });
}
it("uses the sole reverse correspondence only to choose a tied advisory, with bounded seeks", () => {
  const changes = () => db.prepare("SELECT total_changes()").pluck().get();
  const before = changes();
  const { statements, stop } = recordStatements(db);
  const hints = match();
  stop();
  expect(hints).toEqual([
    { nodeId: "request-west", claimId: "ask", kind: "wiki", revision: 1, reason: "possible_reply" },
  ]);
  expect(changes()).toBe(before);
  const plans = [...statements]
    .filter(
      ([sql]) =>
        sql.includes("CROSS JOIN document_people") ||
        sql.includes("k.input_version_json=json_quote"),
    )
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  for (const name of ["p", "dp", "d", "k"])
    expect(
      plans.some((line) => line.startsWith("SEARCH " + name + " ")),
      plans.join("\n"),
    ).toBe(true);
  expect(plans.some((line) => /SCAN |TEMP B-TREE/.test(line))).toBe(false);
  db.exec("UPDATE documents SET content='A different topic.' WHERE id='reply'");
  expect(match()).toEqual([]);
  db.exec(
    "UPDATE documents SET title='Granite mosaic GM850',content='Confirmed.' WHERE id='reply'",
  );
  expect(match()).toMatchObject([{ nodeId: "request-east", reason: "open_question" }]);
});

it.each([
  [
    "same recipient",
    "UPDATE document_people SET person_id=(SELECT person_id FROM document_people WHERE document_id='west' AND role='recipient') WHERE document_id='east' AND role='recipient'",
  ],
  [
    "owner as sender",
    "UPDATE document_people SET person_id='local' WHERE document_id='reply' AND role='sender'",
  ],
  [
    "unsupported role",
    "UPDATE document_people SET role='mentioned' WHERE document_id='west' AND role='recipient'",
  ],
  ["unsettled reply", "UPDATE documents SET people_resolved_at=NULL WHERE id='reply'"],
  ["unsettled original", "UPDATE documents SET people_resolved_at=NULL WHERE id='west'"],
  [
    "changed source generation",
    "UPDATE knowledge_source_revisions SET generation=generation+1 WHERE document_id='west'",
  ],
  [
    "unsupported evidence role",
    "UPDATE knowledge_dependencies SET relation='context' WHERE node_id='request-west'",
  ],
  ["changed original", "UPDATE documents SET content_hash='new' WHERE id='west'"],
  ["ambiguous merge", "UPDATE people SET merged_into='local' WHERE is_self=0"],
  ["stale source", "UPDATE document_people SET source_id='elsewhere' WHERE document_id='reply'"],
  ["out of order", "UPDATE documents SET source_created_at='2025-12-12' WHERE id='reply'"],
  ["past both windows", "UPDATE knowledge_claims SET valid_until=1"],
  [
    "unresolved addressee",
    "UPDATE documents SET metadata=json_insert(metadata,'$.people[#]',json_object('role','recipient')) WHERE id='reply'",
  ],
  [
    "additional resolved recipient",
    "INSERT INTO document_people SELECT 'reply',person_id,'recipient','fixtures:reply' FROM document_people WHERE document_id='east' AND role='recipient'",
  ],
])("abstains on %s", (_case, sql) => {
  db.exec(sql);
  expect(match()).toEqual([]);
});

it.each([65_535, 65_536, 65_537])(
  "limits the participant check to 64 KiB including multibyte metadata (%i bytes)",
  (size) => {
    const read = db.prepare<[], { metadata: string }>(
      "SELECT metadata FROM documents WHERE id='reply'",
    );
    const fields = { ...JSON.parse(read.get()!.metadata), note: "" };
    const extra = size - Buffer.byteLength(JSON.stringify(fields));
    fields.note = "é".repeat(Math.floor(extra / 2)) + "x".repeat(extra % 2);
    const body = JSON.stringify(fields);
    expect(Buffer.byteLength(body)).toBe(size);
    db.prepare("UPDATE documents SET metadata=? WHERE id='reply'").run(body);
    expect(match().map((hint) => hint.nodeId)).toEqual(size <= 65_536 ? ["request-west"] : []);
  },
);

it("does not use a sender shared with a large copied audience", () => {
  const people = Array.from({ length: 50 }, (_, i) => ({
    role: "recipient",
    emails: ["extra" + i + "@example.org"],
  }));
  db.prepare(
    "UPDATE documents SET metadata=json_set(metadata,'$.people',json(?)), people_resolved_at=NULL WHERE id='reply'",
  ).run(
    JSON.stringify([
      { role: "sender", emails: ["west@example.org"] },
      { role: "recipient", isSelf: true },
      ...people,
    ]),
  );
  expect(backfillOnePerson(db)).toMatchObject({ resolved: 52 });
  expect(match()).toEqual([]);
});

it("never restores a tie with an unavailable or excluded original", () => {
  expect(match(["fixtures:reply"])).toEqual([]);
  expect(match(["fixtures:west"])).toMatchObject([
    { nodeId: "request-east", reason: "possible_reply" },
  ]);
  db.exec("DELETE FROM documents WHERE id='west'");
  expect(match().some((m) => m.nodeId === "request-west")).toBe(false);
});

it("abstains before reading participants on an oversized tie", () => {
  for (const id of ["north", "south", "centre"]) request(id, "GM90" + id.length);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const { statements, stop } = recordStatements(db);
  expect(match()).toEqual([]);
  stop();
  expect([...statements.keys()].some((sql) => sql.includes("CROSS JOIN document_people"))).toBe(
    false,
  );
});
