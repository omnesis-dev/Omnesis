// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { orientationSourceBudget } from "./orientation-claims.js";
import { orientationWindow } from "./orientation-clock.js";
import { wikiCandidates } from "./orientation-wiki.js";
import { readQualifiedKnowledgeSupport } from "./qualified-support.js";
import { saveKnowledgeNode } from "./storage.js";
import { registerKnowledgeEvidence } from "./storage-evidence.js";
import { ledgerScans, recordStatements } from "./test-utils.js";
import type { KnowledgeClaimState } from "./types.js";

let db: Database.Database;
const now = Date.parse("2026-07-09T16:00:00Z");
const recent = "2026-07-09T09:00:00Z";
const earlier = "2026-07-07T15:45:00Z";
const statement = "The studio moved to the west wing.";
const window = orientationWindow({
  now,
  timeZone: "UTC",
  tasks: false,
  query: "",
  excludedSources: [],
  rootMaxChars: 8000,
});

beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  runSchemaSetup(db);
});
afterEach(() => db.close());

function original(id: string, at: string, content = statement) {
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,
    source_created_at,source_updated_at,ingested_at,updated_at) VALUES(?,'fixture',?,?,?,?,'body',?,?,?,?)`,
  ).run(id, "fixture:" + id, id, "Studio notice", content, at, at, at, at);
}

function page(id: string, refs: string[], state: Omit<KnowledgeClaimState, "id"> = {}) {
  const { node } = saveKnowledgeNode(
    db,
    {
      id,
      kind: "wiki",
      title: "Studio directory",
      expectedRevision: 0,
      markdown: `## Relocation\n<claim id="move" refs="${refs.join(" ")}">${statement}</claim>`,
      inputVersions: Object.fromEntries(
        refs.map((ref) => [ref, ref.startsWith("wiki:") ? 1 : "body"]),
      ),
      claims: [{ id: "move", ...state }],
    },
    now,
  );
  // Start from an existing contextual verdict. The read still checks the
  // same live source versions, permissions and validity interval.
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    id,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
}

const read = (excludedSources: string[] = []) =>
  db.transaction(() => wikiCandidates(db, { ...window, excludedSources }, () => {}))();

it("dates and links only the supporting originals while checking visibility of the entire claim", () => {
  original("announcement", earlier);
  original("archive", "2026-06-21T12:00:00Z");
  original("mention", recent, "Which wing is the studio in?");
  const state = { relations: { "source:mention": "context" } } as const;
  page("current", ["source:announcement", "source:mention"], state);
  page("old", ["source:archive", "source:mention"], state);
  expect(read()).toMatchObject([
    {
      at: Date.parse(earlier),
      text: statement,
      status: "recorded · Studio directory / Relocation",
      refs: ["wiki:current", "source:announcement"],
    },
  ]);
  expect(read(["fixture:mention"])).toEqual([]);
  expect(read(["fixture:announcement"])).toEqual([]);
});

it("keeps every joint witness, suppresses expired observations and follows current proof", () => {
  original("notice", earlier);
  original("approval", recent);
  page("joint", ["source:approval", "source:notice"]);
  page("expired", ["source:notice"], { validUntil: now });
  expect(read()).toMatchObject([
    {
      at: Date.parse(recent),
      refs: ["wiki:joint", "source:approval", "source:notice"],
    },
  ]);
  db.exec("UPDATE documents SET content_hash='revised' WHERE id='notice'");
  expect(read()).toEqual([]);
});

it("preflights large selected quotes before reading a body, including through a second page", () => {
  original("large", recent, statement + "界".repeat(45000));
  const { id } = registerKnowledgeEvidence(
    db,
    { documentId: "large", contentHash: "body", quote: statement },
    now,
  );
  page("child", ["source:large#evidence:" + id]);
  page("parent", ["wiki:child#claim:move"]);
  const recording = recordStatements(db);
  try {
    expect(read()).toEqual([]);
    expect(
      readQualifiedKnowledgeSupport(db, "parent", {
        now,
        allowSourceRead: orientationSourceBudget(db, () => {}),
      }).verifiedSupport,
    ).toEqual([]);
  } finally {
    recording.stop();
  }
  const queries = [...recording.statements.keys()].join(" ");
  expect(queries).toContain("octet_length(content)");
  expect(queries).not.toMatch(/SELECT content,content_hash/);
  expect(ledgerScans(db, recording.statements, ["documents", "knowledge_dependencies"])).toEqual(
    [],
  );
  expect(readQualifiedKnowledgeSupport(db, "parent", { now }).verifiedSupport).toHaveLength(1);
});

it("shares the byte budget across pages but leaves room for a small independent observation", () => {
  original("long", recent, statement + "x".repeat(100 * 1024));
  original("short", recent);
  for (let i = 0; i < 7; i++) page("page_" + i, ["source:long"]);
  page("short", ["source:short"]);
  const first = read();
  expect(first.map((row) => row.refs[0])).toEqual([
    "wiki:page_0",
    "wiki:page_1",
    "wiki:page_2",
    "wiki:page_3",
    "wiki:page_4",
    "wiki:short",
  ]);
  expect(read()).toEqual(first);
});

it("counts titles and metadata and limits the number of tiny reads independently of byte size", () => {
  original("big_title", recent);
  original("big_meta", recent);
  original("tiny", recent);
  db.prepare("UPDATE documents SET title=? WHERE id='big_title'").run("x".repeat(128 * 1024));
  db.prepare("UPDATE documents SET metadata=? WHERE id='big_meta'").run(
    JSON.stringify({ note: "x".repeat(128 * 1024) }),
  );
  const admit = orientationSourceBudget(db, () => {});
  expect(admit("big_title")).toBe(false);
  expect(admit("big_meta")).toBe(false);
  expect(admit("missing")).toBe(false);
  for (let i = 0; i < 64; i++) expect(admit("tiny")).toBe(true);
  expect(admit("tiny")).toBe(false);
  expect(orientationSourceBudget(db, () => {})("tiny")).toBe(true);
});
