// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { orientationSourceBudget } from "./orientation-claims.js";
import { orientationWindow } from "./orientation-clock.js";
import { ownerLifeOverview } from "./orientation-root.js";
import { wikiCandidates } from "./orientation-wiki.js";
import { readQualifiedKnowledgeSupport } from "./qualified-support.js";
import { originalSnapshot } from "./related-originals.js";
import { saveKnowledgeNode } from "./storage.js";
import {
  knowledgeEvidenceAvailability,
  prepareKnowledgeEvidenceRevision,
} from "./storage-source-fence.js";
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

function page(
  id: string,
  refs: string[],
  state: Omit<KnowledgeClaimState, "id"> = {},
  kind: "wiki" | "root" = "wiki",
) {
  const { node } = saveKnowledgeNode(
    db,
    {
      id,
      kind,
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

it("reserves the proof budget for pages the agent can actually open", () => {
  for (let n = 0; n < 6; n++) {
    const id = "notice" + n;
    original(id, recent, statement + ".".repeat(n === 5 ? 20_000 : 102_400));
    const evidence = registerKnowledgeEvidence(
      db,
      { documentId: id, contentHash: "body", quote: statement },
      now,
    );
    page(id, ["source:" + id + "#evidence:" + evidence.id]);
  }
  const rows = db.transaction(() =>
    wikiCandidates(
      db,
      window,
      () => {},
      (ref) => ref === "wiki:notice5",
    ),
  )();
  expect(rows).toMatchObject([{ refs: ["wiki:notice5", "source:notice5"] }]);
});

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

it("checks the original's stream before serving a wiki update or its proof through the overview", () => {
  original("notice", recent);
  page("directory", ["source:notice"]);
  page("overview", ["wiki:directory#claim:move"], {}, "root");
  const overview = () => ownerLifeOverview(db, now, 8000, () => {}).text;
  const suppress = db.prepare(`INSERT INTO removed_documents
    (provider_id,source_id,external_id,stream_id,removed_at)
    VALUES ('fixture','fixture:notice','notice',?,1)`);
  const revision = prepareKnowledgeEvidenceRevision(db);
  suppress.run("sibling");
  expect(revision("notice")).toBeTruthy();
  expect(knowledgeEvidenceAvailability(db, "notice")).toBe("readable");
  expect(originalSnapshot(db, ["notice"])).toBeTruthy();
  expect(read()).toMatchObject([{ refs: ["wiki:directory", "source:notice"] }]);
  expect(overview()).toContain(statement);

  suppress.run("");
  const recording = recordStatements(db);
  try {
    expect(originalSnapshot(db, ["notice"])).toBeNull();
    expect(revision("notice")).toBeNull();
    expect(knowledgeEvidenceAvailability(db, "notice")).toBe("unavailable");
    expect(read()).toEqual([]);
    expect(overview()).not.toContain(statement);
  } finally {
    recording.stop();
  }
  const reads = [...recording.statements.keys()].join(" ");
  expect(reads).toContain("octet_length(content)");
  expect(reads).not.toMatch(/SELECT content,content_hash/);
  expect(ledgerScans(db, recording.statements, ["removed_documents"])).toEqual([]);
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
  original("removed", recent);
  original("tiny", recent);
  db.exec(`INSERT INTO removed_documents(provider_id,source_id,external_id,removed_at)
    VALUES ('fixture','fixture:removed','removed',1)`);
  db.prepare("UPDATE documents SET title=? WHERE id='big_title'").run("x".repeat(128 * 1024));
  db.prepare("UPDATE documents SET metadata=? WHERE id='big_meta'").run(
    JSON.stringify({ note: "x".repeat(128 * 1024) }),
  );
  const admit = orientationSourceBudget(db, () => {});
  expect(admit("big_title")).toBe(false);
  expect(admit("big_meta")).toBe(false);
  expect(admit("removed")).toBe(false);
  expect(admit("missing")).toBe(false);
  for (let i = 0; i < 64; i++) expect(admit("tiny")).toBe(true);
  expect(admit("tiny")).toBe(false);
  expect(orientationSourceBudget(db, () => {})("tiny")).toBe(true);
});

function buryPage() {
  original("old", "2026-05-08T09:00:00Z", statement);
  for (let n = 0; n < 18; n++) page("earlier_" + n, ["source:old"]);
}

it("can follow a fresh supporting record beyond both the page and claim windows without scanning", () => {
  original("bulletin", recent);
  original("obsolete", "2026-01-02T00:00:00Z", "The east wing was repainted.");
  const id = "west_notice";
  const { node } = saveKnowledgeNode(
    db,
    {
      id,
      kind: "wiki",
      title: "Relocation news",
      expectedRevision: 0,
      markdown: [
        ...Array.from(
          { length: 20 },
          (_, n) =>
            `<claim id="a_${n}" refs="source:obsolete">The east wing was repainted.</claim>`,
        ),
        `<claim id="west" refs="source:bulletin">${statement}</claim>`,
      ].join("\n"),
      inputVersions: { "source:obsolete": "body", "source:bulletin": "body" },
    },
    now - 1,
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    id,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  buryPage();
  const recording = recordStatements(db);
  try {
    expect(read()).toMatchObject([
      { text: statement, refs: ["wiki:west_notice", "source:bulletin"] },
    ]);
  } finally {
    recording.stop();
  }
  expect(
    ledgerScans(db, recording.statements, [
      "documents",
      "knowledge_dependencies",
      "knowledge_claims",
    ]),
  ).toEqual([]);
  expect(read(["fixture:bulletin"])).toEqual([]);
  db.prepare("UPDATE documents SET content_hash='v2' WHERE id='bulletin'").run();
  expect(read()).toEqual([]);
});

it("uses a distinctive query to reach a current page missed by both chronological windows", () => {
  const phrase = "The ceramic turntable now uses a graphite bearing.";
  original("parts", earlier, phrase);
  const { node } = saveKnowledgeNode(
    db,
    {
      id: "workshop",
      kind: "wiki",
      title: "Wheel maintenance",
      expectedRevision: 0,
      markdown: `<claim id="drive" refs="source:parts">${phrase}</claim>`,
      inputVersions: { "source:parts": "body" },
    },
    now - 1,
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    node.id,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  buryPage();
  for (let i = 0; i < 200; i++) original("noise" + i, recent);
  for (let i = 0; i < 200; i++) original("prior" + i, "2026-07-08T14:20:17Z");
  const cue = () =>
    db.transaction(() =>
      wikiCandidates(
        db,
        { ...window, query: "Which bearing for the ceramic turntable?" },
        () => {},
      ),
    )();
  expect(read()).toEqual([]);
  expect(cue()).toEqual([]);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect(cue()).toMatchObject([{ text: phrase, refs: ["wiki:workshop", "source:parts"] }]);
  db.prepare("UPDATE knowledge_nodes SET title='New title' WHERE id=?").run(node.id);
  expect(cue()).toEqual([]);
});

it("does not flatten a temporarily valid observation into an enduring fact", () => {
  original("note", recent);
  page("temporary", ["source:note"], {
    validFrom: now - 60000,
    validUntil: now + 60000,
    attribution: "Workshop steward",
  });
  expect(read()[0]?.status).toContain(
    "Workshop steward · valid from 2026-07-09T15:59:00.000Z · valid before 2026-07-09T16:01:00.000Z",
  );
});

it("keeps a standalone sibling without repeating an expired child through its verified parent", () => {
  original(
    "notice",
    recent,
    "Access to the workshop requires a pass. The studio moved to the west wing.",
  );
  const { node } = saveKnowledgeNode(
    db,
    {
      id: "access",
      kind: "wiki",
      title: "Workshop updates",
      expectedRevision: 0,
      markdown:
        '<claim id="access" refs="source:notice">Access to the workshop <claim id="rule" refs="source:notice">requires a pass.</claim></claim>\n\n' +
        `<claim id="move" refs="source:notice">${statement}</claim>`,
      claims: [{ id: "rule", validUntil: now }],
      inputVersions: { "source:notice": "body" },
    },
    now,
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    node.id,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  expect(
    readQualifiedKnowledgeSupport(db, node.id, { now }).verifiedSupport.map((r) => r.ref),
  ).toContain("wiki:access#claim:access");
  expect(read().map((row) => row.text)).toEqual([statement]);
});

it("gives early-week evidence a route even when today's active pages exhaust the ordinary window", () => {
  original("week", earlier);
  page("week", ["source:week"]);
  for (let n = 0; n < 18; n++) {
    original("now_" + n, recent);
    page("today_" + n, ["source:now_" + n]);
  }
  const selected = read();
  expect(selected.map((e) => e.refs[0])).toContain("wiki:week");
  expect(selected.some((e) => e.refs[0]?.startsWith("wiki:today_"))).toBe(true);
  expect(selected.length).toBeLessThanOrEqual(16);
});
