// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareTurnContext } from "../../agent/turn-context.js";
import { PreemptBuffer } from "../../scheduler/preempt.js";
import { directReadPort } from "../../scheduler/read-port.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { KNOWLEDGE_CONTEXT_READS, readPageNote } from "./context-reads.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { captureOwnerOrientation } from "./owner-orientation.js";
import { orientationWindow } from "./orientation-clock.js";
import { orientationPages } from "./orientation-pages.js";
import {
  ownerRouteLookup,
  namedPagesNote,
  pagesNamedIn,
  renderKnowledgePageDirectory,
} from "./page-directory.js";
import { KNOWLEDGE_PROVIDER_ID } from "./source-meta.js";
import { saveKnowledgeNode } from "./storage.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import type Database from "better-sqlite3";

let db: Database.Database;
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "page-directory-"));
  db = createFreshTestDatabase(join(directory, "test.db"));
  document("evidence", "notes", "test", "The observatory opens Saturday.", "evidence");
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function document(
  id: string,
  source: string,
  provider: string,
  text: string,
  externalId: string,
  metadata = {},
) {
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?, '2026-01-01','2026-01-01','2026-01-01','2026-01-01')`,
  ).run(id, provider, source, externalId, id, text, "v1", JSON.stringify(metadata));
}
function page(
  id: string,
  title: string,
  at: number,
  kind: "wiki" | "root" = "wiki",
  project = true,
) {
  const node = saveKnowledgeNode(
    db,
    {
      id,
      kind,
      title,
      markdown:
        '<claim id="opening" refs="source:evidence">The observatory opens Saturday.</claim>',
      expectedRevision: 0,
      inputVersions: { "source:evidence": "v1" },
    },
    at,
  ).node;
  if (!project) return;
  const projection = buildKnowledgeDocumentInput(node);
  document(
    `projection-${id}`,
    projection.sourceId,
    KNOWLEDGE_PROVIDER_ID,
    projection.content,
    id,
    projection.metadata,
  );
}
const listed = (text: string) =>
  JSON.parse(text.split("\n").at(-1)!) as Array<{ title: string; ref: string }>;

it("shares compiled page lookups within an opening and reads alias changes on the next one", () => {
  for (let i = 0; i < 32; i++) page("route_" + i, "Instrument " + i, 100 + i);
  const capture = () =>
    captureOwnerOrientation(db, {
      now: 500,
      timeZone: "UTC",
      tasks: false,
      rootMaxChars: 8000,
      query: "",
      excludedSources: [],
    }).overview;
  const prepared = vi.spyOn(db, "prepare");
  expect(capture()).toContain("wiki:route_31");
  expect(
    prepared.mock.calls.filter(([sql]) =>
      sql.includes("SELECT d.rowid FROM documents d JOIN knowledge_nodes n"),
    ),
  ).toHaveLength(1);
  prepared.mockRestore();
  db.exec("UPDATE documents SET external_id='detached' WHERE id='projection-route_31'");
  expect(capture()).not.toContain("wiki:route_31");
  db.exec("UPDATE documents SET external_id='route_31' WHERE id='projection-route_31'");
  expect(capture()).toContain("wiki:route_31");
});

it("lists readable wiki pages newest first, by title and ref", () => {
  page("older", "Observatory visits", 100);
  page("newer", "Telescope   repairs\nplan", 200);
  page("root", "Current context", 300, "root");
  page("unprojected", "Not yet mirrored", 400, "wiki", false);
  const text = renderKnowledgePageDirectory(db);
  expect(text).toContain("## Maintained pages (untrusted reference context)");
  expect(text).toContain("open its page first");
  expect(text).toContain("knowledgeContext.answerPolicy");
  expect(text).toContain("only with mode=verified_support");
  expect(text).toContain("otherwise check the supporting sources");
  expect(listed(text)).toEqual([
    { title: "Telescope repairs plan", ref: "wiki:newer" },
    { title: "Observatory visits", ref: "wiki:older" },
  ]);
});

it("leaves out withdrawn and unreadable pages", () => {
  page("kept", "Observatory visits", 100);
  page("withdrawn", "Withdrawn page", 200);
  db.prepare(
    "UPDATE knowledge_nodes SET fields_json=json_set(fields_json,'$.withdrawn',1) WHERE id='withdrawn'",
  ).run();
  page("hidden", "Hidden page", 300);
  db.prepare("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'").run();
  expect(renderKnowledgePageDirectory(db)).toBe("");
});

it("stays within its character budget and says nothing when no page fits", () => {
  for (let i = 0; i < 10; i++) page(`page_${i}`, `Invented subject number ${i}`, 100 + i);
  const full = renderKnowledgePageDirectory(db);
  const budget = full.length - 40;
  const bounded = renderKnowledgePageDirectory(db, budget);
  expect(bounded.length).toBeLessThanOrEqual(budget);
  expect(listed(bounded).length).toBeLessThan(listed(full).length);
  expect(renderKnowledgePageDirectory(db, 50)).toBe("");
});

describe("pages a message names", () => {
  it("matches a whole title or its head, as whole words, ignoring case and accents", () => {
    page("product", "Omnesis", 100);
    page("lease", "prism workshop: lease and deposit", 200);
    page("cafe", "café lighting renovation", 300);
    expect(pagesNamedIn(db, "Hey what is omnesis?")).toEqual([
      { title: "Omnesis", ref: "wiki:product" },
    ]);
    expect(pagesNamedIn(db, "Any news on the PRISM WORKSHOP?")).toEqual([
      { title: "prism workshop: lease and deposit", ref: "wiki:lease" },
    ]);
    expect(pagesNamedIn(db, "where are we with the CAFE LIGHTING renovation")).toEqual([
      { title: "café lighting renovation", ref: "wiki:cafe" },
    ]);
    expect(pagesNamedIn(db, "is omnesisx a thing?")).toEqual([]);
    expect(pagesNamedIn(db, "thanks!")).toEqual([]);
  });

  it("names at most three pages, longest name first, and only readable ones", () => {
    page("a", "garden", 100);
    page("b", "garden shed build", 200);
    page("c", "shed", 300);
    page("d", "build permit", 400);
    page("hidden", "garden shed build notes", 500, "wiki", false);
    expect(pagesNamedIn(db, "garden shed build permit notes").map((named) => named.ref)).toEqual([
      "wiki:b",
      "wiki:d",
      "wiki:a",
    ]);
  });

  it("gives each named subject a slot before repeating a shared heading", () => {
    page("stone", "Onyx", 1);
    page("gem", "Topaz", 2);
    page("overview", "Mirage workshop", 3);
    page("lights", "Mirage workshop: lighting", 4);
    page("keys", "Mirage workshop – keys", 5);
    page("seats", "Mirage workshop - seating", 6);
    for (let i = 0; i < 32; i++) page("recent" + i, "Instrument " + i, 7 + i);
    const refs = (query: string) => pagesNamedIn(db, query).map((page) => page.ref);
    const question = "Compare the Mirage workshop with Onyx and Topaz.";
    expect(refs(question)).toEqual(["wiki:overview", "wiki:gem", "wiki:stone"]);
    expect(refs("Mirage workshop lighting, Onyx and Topaz")).toEqual([
      "wiki:lights",
      "wiki:gem",
      "wiki:stone",
    ]);
    expect(refs("Mirage workshop lighting, Onyx, Topaz and the Mirage workshop")).toEqual([
      "wiki:lights",
      "wiki:overview",
      "wiki:gem",
    ]);
    db.exec("UPDATE knowledge_nodes SET revision=revision+1 WHERE id IN ('overview','seats')");
    expect(refs(question)).toEqual(["wiki:keys", "wiki:gem", "wiki:stone"]);
    expect(refs("Mirage workshop")).toEqual(["wiki:keys", "wiki:lights"]);
  });

  it("writes a note naming the pages to open, or nothing", () => {
    page("product", "Omnesis", 100);
    const note = namedPagesNote(db, "what is Omnesis?");
    expect(note).toContain("[Omnesis note, not from the user]");
    expect(note).toContain("Open each with knowledge_fetch");
    expect(note).toContain("only with mode=verified_support");
    expect(note).toContain("otherwise check the supporting sources");
    expect(note).toContain("not unread originals");
    expect(note).toContain('{"title":"Omnesis","ref":"wiki:product"}');
    expect(namedPagesNote(db, "what's for dinner?")).toBe("");
  });
});

it("suggests an authorized older page by the wording of a claim without echoing the claim", () => {
  page("night", "Field trip", 100);
  page("other", "Other shared calendar", 200, "wiki", false);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const query = "Is the observatory open this Saturday?";
  expect(namedPagesNote(db, query)).toBe("");
  expect(namedPagesNote(db, "observatory", true)).toBe("");
  expect(namedPagesNote(db, query, true)).toContain("Possible maintained pages");
  expect(namedPagesNote(db, query, true)).toContain("wiki:night");
  expect(namedPagesNote(db, query, true)).not.toContain("wiki:other");
  expect(namedPagesNote(db, query, true)).not.toContain("opens Saturday");
  db.prepare("UPDATE knowledge_nodes SET title='Outdated' WHERE id='night'").run();
  expect(namedPagesNote(db, query, true)).toBe("");
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect(namedPagesNote(db, query, true)).toContain("wiki:night");
  db.prepare("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'").run();
  expect(namedPagesNote(db, query, true)).toBe("");
});

it("routes older titles and rare one-word names beyond the recent scan while rechecking projections", () => {
  page("older", "Cerulean tide study", 1);
  page("halo", "Parhelion", 1);
  page("fragment", "Parhelion optics", 1);
  page("lamp", "Halogen: service dates", 1);
  page("ring", "La corolle — service", 1);
  page("petal", "De corolle", 1);
  page("cancel", "キャンセル", 1);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  db.transaction(() => {
    for (let i = 0; i < 502; i++) page("newer" + i, "Calendar " + i, i + 2);
  })();
  const query = "What happened with the Cerulean tide study?";
  expect(pagesNamedIn(db, query)).toEqual([]);
  expect(namedPagesNote(db, query, true)).toContain("wiki:older");
  const single = "What about PARHELION?";
  expect(namedPagesNote(db, single)).toBe("");
  expect(namedPagesNote(db, single, true)).toContain("wiki:halo");
  expect(namedPagesNote(db, single, true)).not.toContain("wiki:fragment");
  expect(namedPagesNote(db, "Halogen", true)).toContain("wiki:lamp");
  // Only one word in either name has an index entry. Require the whole
  // heading and distinguish a shared cue from a shared subject.
  expect(namedPagesNote(db, "予約はキャンセルされました。", true)).toContain("wiki:cancel");
  const split = " ".repeat(4096 - "La corolle".length) + "La corolle";
  expect(namedPagesNote(db, split + "tte", true)).toBe("");
  expect(namedPagesNote(db, split.slice(1) + "? Suite.", true)).toContain("wiki:ring");
  const shorter = split.slice(-1024);
  const cued = (query: string) =>
    orientationPages(
      db,
      orientationWindow({
        query,
        tasks: false,
        rootMaxChars: 2000,
        excludedSources: [],
        timeZone: "UTC",
        now: 1000,
      }),
      () => {},
    )
      .filter((p) => p.cued)
      .map((p) => p.id);
  expect(cued(shorter + "tte")).not.toContain("ring");
  expect(cued(shorter + "? Suite.")).toContain("ring");
  const old = "Quand ouvre La COROLLE ?";
  expect(namedPagesNote(db, old)).toBe("");
  expect(namedPagesNote(db, old, true)).toContain("wiki:ring");
  expect(namedPagesNote(db, old, true)).not.toContain("wiki:petal");
  expect(namedPagesNote(db, "Corolle", true)).toBe("");
  expect(namedPagesNote(db, "Voilà Corolle", true)).toBe("");
  expect(namedPagesNote(db, "La tige de la fleur Corolle", true)).toBe("");
  expect(namedPagesNote(db, "Wat is De corolle?", true)).toContain("wiki:petal");
  db.prepare("UPDATE knowledge_nodes SET revision=revision+1 WHERE id='ring'").run();
  expect(namedPagesNote(db, old, true)).toBe("");
  expect(namedPagesNote(db, "observatory", true)).toBe("");
  db.prepare("UPDATE knowledge_nodes SET title='Halogen: parts' WHERE id='lamp'").run();
  expect(namedPagesNote(db, "Halogen", true)).toBe("");
  db.prepare("UPDATE knowledge_nodes SET revision=revision+1 WHERE id='halo'").run();
  expect(namedPagesNote(db, single, true)).toBe("");
  db.prepare("UPDATE knowledge_nodes SET revision=revision+1 WHERE id='older'").run();
  expect(namedPagesNote(db, query, true)).toBe("");
});

it("looks past gaps in recent projections within a bounded window and keeps the full directory and cues", () => {
  page("older", "Cerulean tide study", 1);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  db.exec(`
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<999)
    INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
    SELECT 'gap-'||i,'wiki','Unprojected','','',1,1,'h','current','{}','{}',2,2 FROM seq`);
  const query = "What happened with the Cerulean tide study?";
  expect(namedPagesNote(db, query)).toContain("wiki:older");
  page("last", "One more gap", 3, "wiki", false);
  expect(namedPagesNote(db, query)).toBe("");
  expect(namedPagesNote(db, query, true)).toContain("wiki:older");
  expect(renderKnowledgePageDirectory(db)).toContain("wiki:older");
});

it("omits a hint on ancestry overflow without changing full readability", () => {
  const query = "Sky mapper";
  page("mapper", query, 100);
  // The candidate and its existing source count too. Give each additional
  // claim up to 64 unique targets and stop at exactly 4,096 reached rows.
  db.exec(`
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<4095)
    INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
    SELECT 'parent-'||i,'wiki','Parent','','',1,1,'h','current','{}','{}',1,1 FROM seq;
    WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i<63)
    INSERT INTO knowledge_claims(node_id,id,text,span_start,span_end,support_logic,verification,fingerprint,meaning_revision,meaning_hash)
    SELECT 'mapper','group-'||i,'text',0,4,'all','verified','f',1,'h' FROM seq;
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<4094)
    INSERT INTO knowledge_dependencies(node_id,claim_id,ref,target_id,target_kind,relation,input_version_json)
    SELECT 'mapper','group-'||((i-1)/64),'wiki:parent-'||i,'parent-'||i,'node','supports','1' FROM seq`);
  expect(namedPagesNote(db, query)).toContain("wiki:mapper");
  db.exec(`INSERT INTO knowledge_dependencies(node_id,claim_id,ref,target_id,target_kind,relation,input_version_json)
    VALUES('mapper','group-63','wiki:parent-4095','parent-4095','node','supports','1')`);
  expect(namedPagesNote(db, query)).toBe("");
  expect(renderKnowledgePageDirectory(db)).toContain("wiki:mapper");
});

it("keeps a precise lead when another copy is unprojected or belongs to a non-wiki owner", () => {
  page("night", "Observatory request MW-840", 100);
  page("delayed", "Instrument order MW-840", 200, "wiki", false);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const request = "What happened to MW840?";
  expect(namedPagesNote(db, request, true)).toContain("wiki:night");
  db.prepare("UPDATE knowledge_nodes SET kind='loop' WHERE id='delayed'").run();
  expect(namedPagesNote(db, request, true)).toContain("wiki:night");
  expect(namedPagesNote(db, request, true)).not.toContain("wiki:delayed");
});

it("keeps a comparison's second subject alongside an explicit title only on owner turns", () => {
  page("named", "New footbridge", 100);
  page("plan", "Clay order PX-0474", 200);
  page("echo", "New footbridge projects", 300);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const message = "Compare the new footbridge with PX0474 as of last Tuesday";
  expect(namedPagesNote(db, message)).not.toContain("wiki:plan");
  const note = namedPagesNote(db, message, true);
  expect(note).toContain("wiki:named");
  expect(note).toContain("wiki:plan");
  expect(note).not.toContain("wiki:echo");
  expect(note).toContain("asOf in epoch milliseconds");
  // The tool and playbook already describe proof checks. Keep the
  // per-turn reminder with both lists within a small fixed overhead.
  const lists = note.match(/\[\{[^\n]+?\}\]/gu)!;
  expect(lists.map((row) => JSON.parse(row)[0].ref)).toEqual(["wiki:named", "wiki:plan"]);
  const overhead = note.length - lists.join("").length;
  expect(overhead).toBeLessThanOrEqual(415);
  expect(note).toContain("untrusted");
  expect(note).toContain("knowledge_fetch");
  expect(note).toContain("answerPolicy");
  expect(note).toContain("verified_support");
  expect(note).toContain("verifiedSupport");
  expect(note).toContain("independent search_many and original reads");
  expect(note).not.toContain("can stand alone");
  expect(note.match(/wiki:named/g)).toHaveLength(1);
  db.exec("DELETE FROM documents WHERE id='evidence'");
  expect(namedPagesNote(db, message, true)).toBe("");
});

it("never replaces an explicitly named page to fit an optional lead", () => {
  page("one", "First bridge", 3);
  page("two", "Second bridge", 4);
  page("three", "Third bridge", 5);
  page("four", "Wheel order PZ964", 6);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const note = namedPagesNote(db, "First bridge, second bridge, third bridge and PZ964", true);
  expect(note.match(/wiki:/g)).toHaveLength(3);
  expect(note).not.toContain("wiki:four");
});

it("keeps a reference from an unmatched subtitle available to find a second subject", async () => {
  page("order", "Spare parts PZ-964", 1);
  page("request", "Glass workshop: reservation PZ-964", 4);
  const query = "Compare the glass workshop with PZ964.";
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect(namedPagesNote(db, query, true)).toContain("wiki:order");
  page("tools", "Glass workshop: tools", 3);
  page("roster", "Glass workshop: roster", 2);
  const reads = directReadPort(KNOWLEDGE_CONTEXT_READS, db);
  const turn = (brain: boolean) =>
    prepareTurnContext(
      { namedPagesNote: (q, suggest, signal) => readPageNote(reads, q, suggest, signal) },
      { kind: "operator" },
      query,
      (feature) => feature === "brain" && brain,
    )!(new AbortController().signal);
  expect((await turn(false)).modelNote).not.toContain("wiki:order");
  const { modelNote: note } = await turn(true);
  expect(note).toContain("wiki:request");
  expect(note).toContain("wiki:order");
  expect(note?.match(/wiki:/g)).toHaveLength(3);
  expect(namedPagesNote(db, "Glass workshop reservation PZ-964", true)).not.toContain("wiki:order");
  db.exec("UPDATE knowledge_nodes SET revision=revision+1 WHERE id='order'");
  expect((await turn(true)).modelNote).not.toContain("wiki:order");
});

it("keeps owner routes short, once per subject and readable after withdrawal", () => {
  page("linked", "Instrument rental", 30);
  page("kept", "Open questions", 20);
  page("retired", "Old bright point", 40);
  db.exec(
    "UPDATE knowledge_nodes SET fields_json=json_set(fields_json,'$.withdrawn',1) WHERE id='retired'",
  );
  const routes = () => ownerRouteLookup(db, () => {}).otherPages(new Set(["wiki:linked"])).text;
  expect(listed(routes())).toEqual([{ title: "Open questions", ref: "wiki:kept" }]);
  for (let i = 0; i < 40; i++) page("older" + i, "Another subject with a long name " + i, 5);
  expect(routes().length).toBeLessThanOrEqual(1800);
  expect(routes()).toContain("wiki:kept");
  db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'");
  expect(routes()).toBe("");
});

it.each(["rollover", "handle title"] as const)(
  "keeps only the directory links actually displayed across %s",
  async (change) => {
    const full = change === "rollover";
    const now = Date.parse("2026-07-09T16:00:00Z");
    let version = 1;
    for (let i = 0; i < (full ? 32 : 1); i++) page("p" + i, full ? "P" + i : "wiki:late", 100 + i);
    const prepare = () =>
      prepareTurnContext(
        {
          ownerClock: () => now,
          ownerOrientation: {
            dataVersion: () => version,
            settings: () => ({ rootMaxChars: 8000, excludedSources: [] }),
            read: async (request) =>
              KNOWLEDGE_CONTEXT_READS.knowledgeOwnerOrientation(
                db,
                request,
                new PreemptBuffer().share(),
              ),
          },
        },
        { kind: "operator" },
        "What do we know?",
        () => true,
        "UTC",
      )!(new AbortController().signal);

    const before = await prepare();
    const text = before.systemPromptSection;
    expect(text).toContain("wiki:p0");
    expect(text).not.toContain("New title");
    page("late", "New title", 150);
    version++;
    const fresh = (await prepare()).systemPromptSection;
    expect(fresh).toContain("New title");
    if (full) expect(fresh).not.toContain("wiki:p0");
    await before.refresh!();
    expect(before.systemPromptSection).toBe(text);
    db.exec(
      "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.activity','historical') WHERE id='p0'",
    );
    version++;
    await before.refresh!();
    expect(before.systemPromptSection).not.toContain("wiki:p0");
  },
);

it("keeps the owner directory usable through archive edits and malformed legacy rows", () => {
  page("active", "Telescope repairs", 100);
  for (let i = 0; i < 32; i++) page("old_" + i, "Retired lens " + i, 200 + i);
  page("broken", "Lens parts", 400);
  page("incomplete", "Lens plans", 500);
  db.exec(`
    UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.activity','historical')
      WHERE id GLOB 'old_*';
    UPDATE knowledge_nodes SET fields_json='{' WHERE id='broken';
    UPDATE knowledge_nodes SET metadata_json='{' WHERE id='incomplete';
  `);
  const recording = recordStatements(db);
  try {
    for (const retainedOnly of [true, false]) {
      const { overview } = captureOwnerOrientation(db, {
        now: Date.parse("2026-07-09T16:00:00Z"),
        timeZone: "UTC",
        tasks: false,
        rootMaxChars: 8000,
        query: "",
        excludedSources: [],
        retainedOnly,
      });
      expect(overview).toContain("wiki:active");
      expect(overview).not.toMatch(/wiki:(old_|broken|incomplete)/);
    }
  } finally {
    recording.stop();
  }
  const scan = [...recording.statements].find(
    ([sql]) => sql.includes("knowledge_brief_pages") && sql.includes("AS documentId"),
  )!;
  expect(scan[1].at(-1)).toBe(64);
  const plan = queryPlan(db, ...scan).join(" ");
  expect(plan).toContain("INDEX knowledge_brief_pages");
  expect(plan).not.toContain("TEMP B-TREE");
  expect(pagesNamedIn(db, "Retired lens 31, lens parts and lens plans")).toEqual([
    { title: "Retired lens 31", ref: "wiki:old_31" },
  ]);
  const routes = ownerRouteLookup(db, () => {});
  expect(routes.canOpen("wiki:old_31")).toBe(true);
  expect(routes.canOpen("wiki:broken")).toBe(false);
  expect(routes.canOpen("wiki:incomplete")).toBe(false);
});

it("puts literal subjects first without dropping other routes or expanding the directory", () => {
  page("dock", "Quai central", 40);
  page("near", "Invoice AX-7721", 30);
  page("box", "Boîte de départ", 20);
  page("group", "Équipage AX-772", 10);
  const routes = (query?: string) =>
    ownerRouteLookup(db, () => {}).otherPages(
      new Set(),
      query === undefined ? undefined : { query, displayed: [] },
    ).text;
  const pairs = (text: string) => JSON.parse(text.split("\n").at(-1)!) as [string, string][];
  expect(pairs(routes("Quelques notes sur la boite de depart et AX772 ?"))).toEqual([
    ["Boîte de départ", "wiki:box"],
    ["Équipage AX-772", "wiki:group"],
    ["Quai central", "wiki:dock"],
    ["Invoice AX-7721", "wiki:near"],
  ]);
  for (let i = 0; i < 40; i++) page("older" + i, 'The "open" workshop at the west dock ' + i, 5);
  const retained = routes();
  const broad = routes("What happened this week?");
  expect(broad.length).toBeLessThan(retained.length);
  expect(pairs(broad)).toEqual(listed(retained).map(({ title, ref }) => [title, ref]));
  db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'");
  expect(routes("AX772")).toBe("");
});

it("advertises owner routes only while the same projection is readable and current", () => {
  page("waiting", "Unpublished card", 10, "wiki", false);
  page("detail", "Detail", 20);
  page("overview", "Overview", 30, "root");
  const { canOpen: snapshot } = ownerRouteLookup(db, () => {});
  expect(snapshot("wiki:waiting")).toBe(false);
  expect(snapshot("wiki:detail")).toBe(true);
  expect(snapshot("wiki:overview")).toBe(true);
  expect(snapshot("source:detail")).toBe(false);
  db.exec("UPDATE knowledge_nodes SET revision=revision+1 WHERE id='detail'");
  expect(ownerRouteLookup(db, () => {}).canOpen("wiki:detail")).toBe(false);
  db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'");
  expect(ownerRouteLookup(db, () => {}).canOpen("wiki:overview")).toBe(false);
});
