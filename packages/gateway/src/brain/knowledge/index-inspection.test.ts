// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { setLabFlag } from "../../lab/store.js";
import { createOpenLoop } from "../storage/open-loops.js";
import { advanceKnowledgeOwnerSync } from "./owner-sync.js";
import { convertKnowledgeOwner } from "./owner-adapters.js";
import { cueKey, prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { KnowledgeQueryService } from "./query-service.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { getKnowledgeNode, saveKnowledgeNode } from "./storage.js";
import { ledgerScans, recordStatements } from "./test-utils.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import type { IndexInspectionOptions } from "./index-inspection.js";
import type { KnowledgeClaimState, SaveKnowledgeNodeInput } from "./types.js";

let db: ReturnType<typeof createFreshTestMemoryDatabase>;
const reservation = '<claim id="wheel" refs="source:booking">The studio wheel is reserved.</claim>';
const question = '<claim id="cool" refs="source:booking">Has kiln QZ-417 cooled?</claim>';
const open: KnowledgeClaimState = {
  id: "cool",
  modality: "question",
  epistemicStatus: "unsupported",
};

function original(id: string, source: string, title: string) {
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,
       source_created_at,source_updated_at,ingested_at,updated_at)
     VALUES(?,'fixture',?,?,?,'Original body','v1','{}','2026-01-01','2026-01-01','2026-01-01','2026-01-01')`,
  ).run(id, source, id, title);
}
beforeEach(() => {
  db = createFreshTestMemoryDatabase();
  original("booking", "plans:one", "Studio schedule");
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});

function page(id: string, overrides: Partial<SaveKnowledgeNodeInput> = {}, at = 10) {
  const { node } = saveKnowledgeNode(
    db,
    {
      id,
      kind: "wiki",
      title: "Glaze workshop",
      markdown: reservation,
      inputVersions: { "source:booking": readKnowledgeSourceRevision(db, "booking")! },
      expectedRevision: 0,
      ...overrides,
    },
    at,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
}

function route(sourceId: string, at: number) {
  recordKnowledgeDiscoveryTargets(
    db,
    {
      sourceId,
      sourceRevision: readKnowledgeSourceRevision(db, sourceId)!,
      nodeIds: ["pottery"],
      routes: [
        {
          nodeId: "pottery",
          kind: "wiki",
          claimId: "wheel",
          revision: 1,
          reason: "linked_evidence",
        },
      ],
    },
    at,
  );
}

const inspect = (options: IndexInspectionOptions = {}, excluded: string[] = []) =>
  new KnowledgeQueryService(db).questionIndex(options, excluded);

it("explains only actual postings, separates questions and withholds superseded cues", async () => {
  const both = { markdown: reservation + "\n" + question, claims: [open] };
  page("pottery", both);
  const q = "QZ417";
  expect((await inspect({ view: "pending" })).items).toMatchObject([
    { id: "pottery", state: "pending", cueCount: null, cues: [] },
  ]);
  expect((await inspect({ q })).items).toHaveLength(0);
  const work = prepareKnowledgeCues(db);
  publishKnowledgeCues(db, work);
  const result = await inspect({ q, view: "questions" });
  expect(result.terms).toEqual(["qz417"]);
  expect(result.items).toMatchObject([
    {
      id: "pottery",
      state: "indexed",
      cueCount: work[0]!.keys.length,
      matched: ["qz417"],
      questions: [{ claimId: "cool", cues: expect.arrayContaining(["qz417"]) }],
      assertions: [{ claimId: "wheel", text: "The studio wheel is reserved." }],
    },
  ]);
  expect(result.items[0]!.cues.map(cueKey).sort()).toEqual([...work[0]!.keys].sort());
  expect(JSON.stringify(result)).not.toContain(cueKey("qz417"));
  db.prepare("DELETE FROM knowledge_cues WHERE term=unhex(?)").run(cueKey("qz417"));
  expect((await inspect({ q })).items).toHaveLength(0);
  expect((await inspect()).items[0]?.questions[0]?.cues).not.toContain("qz417");
  page("pottery", { ...both, title: "Stoneware studio", expectedRevision: 1 }, 20);
  expect((await inspect({ id: "pottery" })).items[0]).toMatchObject({
    state: "pending",
    revision: 2,
    cues: [],
    questions: [{ claimId: "cool", cues: [] }],
  });
  expect((await inspect({ q: "glaze" })).items).toHaveLength(0);
});

it("distinguishes explicit questions from a routed pending statement", async () => {
  page("pottery", { markdown: reservation.replace("is reserved", "is pending") });
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const result = await inspect({ view: "questions" });
  expect(result.items).toMatchObject([
    {
      questions: [],
      assertions: [
        {
          claimId: "wheel",
          followUp: true,
          wording: "pending",
          cues: expect.arrayContaining(["pending"]),
        },
      ],
    },
  ]);
  page("pottery", { expectedRevision: 1 }, 12);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect((await inspect({ view: "questions" })).items).toEqual([]);
});

it("seeks across all indexed kinds, preserving task and owner source visibility", async () => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  setLabFlag(db, "tasks", true);
  page("pottery");
  createOpenLoop(
    db,
    {
      id: "clay",
      title: "Prepare clay",
      origin: "user",
      createdByRun: "run",
      docs: ["booking"],
      confidence: 1,
      importance: 0.5,
    },
    1,
  );
  for (const kind of ["doc_annotation", "person_annotation"] as const) {
    const table = kind === "doc_annotation" ? "doc_annotations" : "person_annotations";
    const subject = kind === "doc_annotation" ? "doc_id" : "person_id";
    db.prepare(
      `INSERT INTO ${table}(id,${subject},claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at)
        VALUES(?,'booking','schedule','Wheel confirmed for Saturday.','booking','Wheel confirmed for Saturday.',0.8,'run',1)`,
    ).run(kind);
    convertKnowledgeOwner(db, kind, kind, 2);
  }
  advanceKnowledgeOwnerSync(db, 10, 3);
  for (const id of ["clay", "doc_annotation", "person_annotation"]) {
    upsertDocuments(db, [buildKnowledgeDocumentInput(getKnowledgeNode(db, id)!)]);
  }
  expect((await inspect({ view: "pending", kind: "loop" })).items).toMatchObject([
    { id: "clay", state: "pending" },
  ]);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const first = await inspect({ limit: 2 });
  expect(first.items.map((r) => r.kind)).toEqual(["wiki", "loop"]);
  const next = await inspect({ cursor: first.nextCursor!, limit: 2 });
  expect(next.items.map((r) => r.kind)).toEqual(["doc_annotation", "person_annotation"]);
  expect(next.nextCursor).toBeNull();
  await expect(inspect({ cursor: first.nextCursor!, kind: "loop" })).rejects.toThrow(
    "Invalid pagination cursor",
  );
  expect((await inspect({ q: "wheel", kind: "doc_annotation" })).items).toMatchObject([
    { kind: "doc_annotation" },
  ]);
  expect((await inspect({ q: "clay" })).items).toMatchObject([{ id: "clay", kind: "loop" }]);
  expect((await inspect({}, ["plans"])).items).toEqual([]);
  setLabFlag(db, "tasks", false);
  for (const options of [{ q: "clay" }, { id: "clay" }, { kind: "loop" as const }]) {
    expect((await inspect(options)).items).toEqual([]);
  }
});

it("sorts live leads and shows reviewed outcomes without stale, hidden or excluded sources", async () => {
  page("pottery");
  original("later", "events:one", "Evening workshop");
  original("first", "updates:two", "Morning workshop");
  route("first", 20);
  route("later", 30);
  page("pottery", { expectedRevision: 1, markdown: reservation + "\nBring tools." }, 40);
  db.exec(`UPDATE knowledge_routing_hints SET disposition='defer',basis='insufficient_evidence',
    result_revision=2 WHERE source_id='first'`);
  db.exec(`WITH RECURSIVE old(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM old WHERE n<200)
    INSERT INTO knowledge_discovery_targets SELECT 'first','obsolete-'||n,'pottery',n FROM old`);
  const recorder = recordStatements(db);
  const { items } = await inspect({ view: "leads" }).finally(recorder.stop);
  expect(
    ledgerScans(db, recorder.statements, [
      "knowledge_routing_hints",
      "knowledge_discovery_targets",
      "knowledge_revisions",
      "knowledge_cues",
    ]),
  ).toEqual([]);
  expect(items[0]?.leads).toMatchObject([
    {
      claimId: "wheel",
      sourceId: "later",
      sourceTitle: "Evening workshop",
      reason: "linked_evidence",
      disposition: null,
      reviewedAt: null,
      routedAt: 30,
    },
    {
      sourceId: "first",
      disposition: "defer",
      basis: "insufficient_evidence",
      resultRevision: 2,
      reviewedAt: 40,
      routedAt: 20,
    },
  ]);
  expect(items[0]?.leadsTruncated).toBe(false);
  expect(JSON.stringify(items)).not.toContain("Original body");
  const scoped = await inspect({ id: "pottery" }, ["events"]);
  expect(scoped.items[0]?.leads).toHaveLength(1);
  expect(JSON.stringify(scoped)).not.toMatch(/later|Evening/);
  db.exec("UPDATE documents SET content_hash='new' WHERE id='first'");
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES ('events:one',51)");
  expect((await inspect({ view: "leads" })).items).toEqual([]);
  expect((await inspect()).items[0]?.leads).toEqual([]);
});

it("only links originals with readable headers, even when a short title prefix would fit", async () => {
  page("pottery");
  original("long", "studio", "é".repeat(2049));
  original("large", "studio", "Private update");
  original("fits", "studio", "A".repeat(4096));
  db.prepare("UPDATE documents SET metadata=? WHERE id='large'").run(
    JSON.stringify({ description: "x".repeat(16_384) }),
  );
  for (const id of ["long", "large", "fits"]) route(id, 20);
  for (const options of [{ view: "leads" as const }, { id: "pottery" }]) {
    const result = await inspect(options);
    expect(result.items[0]?.leads).toMatchObject([
      { sourceId: "fits", sourceTitle: "A".repeat(180) },
    ]);
  }
  // The same gate applies to current inputs before showing the page's own text.
  db.prepare("UPDATE documents SET title=? WHERE id='booking'").run("x".repeat(4097));
  page("pottery", { expectedRevision: 1 }, 30);
  expect((await inspect({ id: "pottery" })).items).toEqual([]);
});

it("keeps a renamed statement's pending source and disconnects a reused claim identifier", async () => {
  page("pottery");
  original("follow", "inbox", "Wheel delayed");
  route("follow", 11);
  page("pottery", { expectedRevision: 1, title: "Glazes and bowls" }, 12);
  expect((await inspect({ id: "pottery" })).items[0]?.leads).toMatchObject([
    { claimId: "wheel", sourceId: "follow", nodeRevision: 1 },
  ]);
  page(
    "pottery",
    { expectedRevision: 2, markdown: reservation.replace("wheel is reserved", "kiln is cooling") },
    13,
  );
  expect((await inspect({ id: "pottery" })).items[0]?.leads).toEqual([]);
  db.prepare(
    "UPDATE knowledge_routing_hints SET disposition='retire',basis='claim_removed',result_revision=2",
  ).run();
  expect((await inspect({ id: "pottery" })).items[0]?.leads).toMatchObject([
    { claimId: null, sourceId: "follow", disposition: "retire" },
  ]);
});

it("continues across hidden source windows without exposing their IDs or losing the first visible lead", async () => {
  page("pottery");
  for (let i = 0; i < 64; i++) {
    const id = "filtered-" + i;
    original(id, "restricted", "Filtered");
    route(id, 20 + i);
  }
  original("visible", "studio", "Collection time");
  route("visible", 100);
  const excluded = ["restricted"];
  expect((await inspect({ view: "leads" }, excluded)).items).toMatchObject([
    { leads: [], leadsTruncated: true },
  ]);
  const first = (await inspect({ id: "pottery" }, excluded)).items[0]!;
  expect(first.leads).toEqual([]);
  const cursor = first.nextLeadCursor!;
  expect(Buffer.from(cursor, "base64url").toString()).not.toContain("filtered-");
  const second = (await inspect({ id: "pottery", cursor }, excluded)).items[0]!;
  expect(second.leads).toMatchObject([{ sourceId: "visible" }]);
  expect(second.nextLeadCursor).toBeUndefined();
  await expect(inspect({ id: "other", cursor }, excluded)).rejects.toThrow(
    "Invalid pagination cursor",
  );
  page("pottery", { expectedRevision: 1, title: "Updated title" }, 121);
  await expect(inspect({ id: "pottery", cursor }, excluded)).rejects.toMatchObject({
    code: "STALE_PAGE_CURSOR",
  });
});

it("resumes inside a multi-claim source without omitting or repeating claims", async () => {
  const ids = Array.from({ length: 19 }, (_, i) => "wheel" + i);
  page("pottery", {
    markdown: ["ahead", ...ids]
      .map((id) => reservation.replace('id="wheel"', 'id="' + id + '"'))
      .join("\n"),
  });
  original("letter", "studio", "New schedule");
  const add = (claimId: string) =>
    recordKnowledgeDiscoveryTargets(
      db,
      {
        sourceId: "letter",
        sourceRevision: readKnowledgeSourceRevision(db, "letter")!,
        nodeIds: ["pottery"],
        routes: [
          { nodeId: "pottery", kind: "wiki", claimId, revision: 1, reason: "linked_evidence" },
        ],
      },
      12,
    );
  for (const id of ids) add(id);
  const first = (await inspect({ id: "pottery" })).items[0]!;
  expect(first.leads).toHaveLength(16);
  expect(Buffer.from(first.nextLeadCursor!, "base64url").toString()).not.toMatch(/wheel|letter/);
  const last = (await inspect({ id: "pottery", cursor: first.nextLeadCursor! })).items[0]!;
  expect([...first.leads, ...last.leads].map((r) => r.claimId).sort()).toEqual(ids.sort());
  expect(last.leadsTruncated).toBe(false);
  add("ahead");
  await expect(inspect({ id: "pottery", cursor: first.nextLeadCursor! })).rejects.toMatchObject({
    code: "STALE_PAGE_CURSOR",
  });
});

it.each(["context", "supports"] as const)(
  "hides a page while a nested %s source awaits removal",
  async (relation) => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "tasks", true);
    page("pottery");
    original("notice", "updates:two", "Studio access");
    const ref = "wiki:pottery#claim:wheel";
    page("studio", {
      markdown: `<claim id="visit" refs="source:notice ${ref}">The studio opens at ten.</claim>`,
      inputVersions: { "source:notice": readKnowledgeSourceRevision(db, "notice")!, [ref]: 1 },
      claims: [{ id: "visit", relations: { [ref]: relation } }],
    });
    const options = { id: "studio" };
    expect((await inspect(options)).items).toHaveLength(1);
    expect((await inspect(options, ["plans"])).items).toEqual([]);
    db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('plans:one',50)");
    expect((await inspect(options)).items).toEqual([]);
    db.exec("DELETE FROM removed_sources WHERE id='plans:one'");
    expect((await inspect(options)).items).toHaveLength(1);
    db.exec(`INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at)
    VALUES('purge','source','booking','deleted',51)`);
    expect((await inspect(options)).items).toEqual([]);
  },
);

it("respects current projection identity, source fences, stale pages and withdrawals", async () => {
  page("pottery");
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect((await inspect({}, ["plans"])).items).toEqual([]);
  expect((await inspect({}, ["brain-knowledge"])).items).toEqual([]);
  expect((await inspect({ q: "glaze" }, ["plans:two"])).items).toHaveLength(1);
  db.exec("UPDATE knowledge_nodes SET validity='stale'");
  expect((await inspect()).items).toEqual([]);
  upsertDocuments(db, [buildKnowledgeDocumentInput(getKnowledgeNode(db, "pottery")!)]);
  expect((await inspect()).items).toMatchObject([
    { id: "pottery", validity: "stale", title: "", cues: [], assertions: [], leads: [] },
  ]);
  expect((await inspect({ q: "glaze" })).items).toEqual([]);
  db.exec("UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}'");
  expect((await inspect({ id: "pottery" })).items).toEqual([]);
});

it("seeks across tied page edits and validates the filter and cursor anchor", async () => {
  for (const id of ["south", "north", "east"]) page(id);
  page("west", {}, 9);
  const first = await inspect({ limit: 2 });
  expect(first.items.map((row) => row.id)).toEqual(["east", "north"]);
  const cursor = first.nextCursor!;
  const next = await inspect({ cursor, limit: 2 });
  expect(next.items.map((row) => row.id)).toEqual(["south", "west"]);
  expect(next.nextCursor).toBeNull();
  await expect(inspect({ cursor, view: "questions" })).rejects.toThrow("Invalid pagination cursor");
  await expect(inspect({ cursor, q: "glaze" })).rejects.toThrow("Invalid pagination cursor");
  db.exec("UPDATE knowledge_nodes SET updated_at=11 WHERE id='north'");
  await expect(inspect({ cursor })).rejects.toMatchObject({ code: "STALE_PAGE_CURSOR" });
});

it("continues past an empty window without embedding a filtered page identity", async () => {
  for (let i = 0; i < 24; i++) page(`draft-${i}`);
  page("studio", { markdown: question, claims: [open] }, 8);
  const first = await inspect({ view: "questions" });
  expect(first).toMatchObject({ items: [], truncated: true });
  const cursor = first.nextCursor!;
  expect(Buffer.from(cursor, "base64url").toString()).not.toContain("draft-");
  const next = await inspect({ view: "questions", cursor });
  expect(next.items.map((row) => row.id)).toEqual(["studio"]);
  expect(next.nextCursor).toBeNull();
});

it("retries the first entry that needs a fresh dependency budget without looping on a large page", async () => {
  const sources = Array.from({ length: 256 }, (_, i) => {
    const id = "slot-" + i;
    original(id, "studio", "Workshop schedule");
    return ["source:" + id, readKnowledgeSourceRevision(db, id)!] as const;
  });
  function schedule(count: number, ask = false) {
    const claims: string[] = [];
    for (let i = 0; i < count; i += 64) {
      const refs = sources.slice(i, Math.min(count, i + 64)).map(([ref]) => ref);
      claims.push(
        `<claim id="set-${i}" refs="${refs.join(" ")}">Workshop slots are booked.</claim>`,
      );
    }
    if (ask) claims.push(question);
    return {
      markdown: claims.join("\n"),
      inputVersions: {
        ...Object.fromEntries(sources.slice(0, count)),
        ...(ask && { "source:booking": readKnowledgeSourceRevision(db, "booking")! }),
      },
      claims: ask ? [open] : [],
    };
  }
  // The first page has 257 inputs. Its own cap rules it out even on a
  // fresh read. The following three leave just one of 1,024 slots free.
  page("oversized", schedule(256, true), 50);
  page("one", schedule(256), 40);
  page("two", schedule(256), 30);
  page("three", schedule(255), 20);
  page("last", schedule(1, true), 10);
  for (const view of ["questions", "pending"] as const) {
    const first = await inspect({ view });
    expect(first.items.map(({ id }) => id)).toEqual(
      view === "questions" ? [] : ["one", "two", "three"],
    );
    expect(first.truncated).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    const next = await inspect({ view, cursor: first.nextCursor! });
    expect(next.items.map(({ id }) => id)).toEqual(["last"]);
    expect(next.nextCursor).toBeNull();
    expect(next.truncated).toBe(false);
  }
});

it("skips common keys at the router's real cutoff and reports query clipping", async () => {
  for (let i = 0; i < 33; i++) page(`pot-${i}`);
  for (let i = 0; i < 3; i++) publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect(await inspect({ q: "glaze" })).toMatchObject({ commonTerms: ["glaze"], items: [] });
  expect((await inspect({ q: "glaze ".repeat(180) })).truncated).toBe(true);
});

it("shows a matching assertion on the card and the larger priority set on focus", async () => {
  const rows = Array.from({ length: 5 }, (_, i) =>
    reservation.replace('id="wheel"', `id="wheel${i}"`),
  );
  rows.push('<claim id="parcel" refs="source:booking">Collect parcel RT511.</claim>');
  page("pottery", { markdown: rows.join("\n") });
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const card = (await inspect({ q: "RT-511" })).items[0]!;
  expect(card.claimsTruncated).toBe(true);
  expect(card.assertions[0]?.claimId).toBe("parcel");
  const detail = (await inspect({ id: "pottery" })).items[0]!;
  expect(detail.assertions).toHaveLength(6);
  expect(detail.assertions.at(-1)?.claimId).toBe("parcel");
  expect(detail.claimsTruncated).toBe(false);
});
