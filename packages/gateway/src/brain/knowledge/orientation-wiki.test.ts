// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import Database from "better-sqlite3";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { PreemptBuffer } from "../../scheduler/preempt.js";
import { prepareTurnContext, type TurnContextReads } from "../../agent/turn-context.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { orientationSourceBudget } from "./orientation-claims.js";
import { orientationWindow } from "./orientation-clock.js";
import { KNOWLEDGE_CONTEXT_READS } from "./context-reads.js";
import { captureOwnerOrientation } from "./owner-orientation.js";
import { ownerLifeOverview } from "./orientation-root.js";
import { wikiCandidates as candidatesForBrief } from "./orientation-wiki.js";
import { readQualifiedKnowledgeSupport } from "./qualified-support.js";
import { originalSnapshot } from "./related-originals.js";
import { saveKnowledgeNode } from "./storage.js";
import {
  knowledgeEvidenceAvailability,
  prepareKnowledgeEvidenceRevision,
} from "./storage-source-fence.js";
import { registerKnowledgeEvidence } from "./storage-evidence.js";
import { ledgerScans, queryPlan, recordStatements } from "./test-utils.js";
import type { KnowledgeClaimState } from "./types.js";

let db: Database.Database;
const now = Date.parse("2026-07-09T16:00:00Z");
const recent = "2026-07-09T09:00:00Z";
const earlier = "2026-07-07T15:45:00Z";
const statement = "The studio moved to the west wing.";
const opening = {
  now,
  timeZone: "UTC",
  tasks: false,
  query: "",
  excludedSources: [],
  rootMaxChars: 8000,
};
const window = orientationWindow(opening);

beforeEach(() => {
  db = createFreshTestMemoryDatabase();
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
  text = statement,
) {
  const { node } = saveKnowledgeNode(
    db,
    {
      id,
      kind,
      title: "Studio directory",
      expectedRevision: 0,
      markdown: `## Relocation\n<claim id="move" refs="${refs.join(" ")}">${text}</claim>`,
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
  return node;
}

function wikiCandidates(...args: Parameters<typeof candidatesForBrief>) {
  const { current, earlier } = candidatesForBrief(...args);
  return [...current, ...(earlier?.() ?? [])];
}

const read = (excludedSources: string[] = []) =>
  db.transaction(() => wikiCandidates(db, { ...window, excludedSources }, () => {}))();

function activeProject(id: string) {
  db.prepare(
    "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.activity','active') WHERE id=?",
  ).run(id);
}

it("uses spare room for one complete recent observation with all its qualifications", () => {
  const notice =
    "The studio may relocate to the west wing for the summer sessions. Its two north rooms remain available for the evening class. The committee still needs a signed inspection report before any equipment can be moved.";
  expect(notice.length).toBeGreaterThan(180);
  original("permit", earlier, notice);
  original("plan", recent, notice);
  page(
    "rooms",
    ["source:permit", "source:plan"],
    { attribution: "Studio committee", validUntil: now + 60000 },
    "wiki",
    notice,
  );
  activeProject("rooms");
  const view = (excludedSources: string[] = []) =>
    captureOwnerOrientation(db, { ...window, rootMaxChars: 8000, preview: true, excludedSources });
  const shown = view();
  expect(shown.briefs.today).toMatchObject([
    {
      text: notice,
      refs: ["wiki:rooms", "source:permit", "source:plan"],
      at: Date.parse(recent),
    },
  ]);
  expect(shown.text).toContain("Studio committee");
  expect(shown.excerpts?.preview?.today[0]?.text).toBe(notice);
  expect(shown.excerpts?.validUntil).toBe(now + 60000);
  expect(shown.overview).not.toContain("wiki:rooms");
  expect(view(["fixture:permit"]).text).not.toContain(notice);
  expect(
    captureOwnerOrientation(db, { ...window, now: now + 60000, rootMaxChars: 8000 }).text,
  ).not.toContain(notice);
  db.exec("UPDATE documents SET content_hash='replaced' WHERE id='plan'");
  expect(view().text).not.toContain(notice);
});

it("does not spend spare proof reads on a full day while a different horizon is empty", () => {
  for (let i = 0; i < 7; i++) {
    const id = "press_" + i;
    const value =
      i < 3
        ? "Press " + i + " was serviced."
        : "The supplier is awaiting the final diagram to install station " +
          i +
          ". " +
          "A technician from the installer has yet to confirm enough space for ventilation. Please keep the adjacent storage cabinet empty until then.";
    original(id, recent, value);
    page(id, ["source:" + id], {}, "wiki", value);
  }
  const week =
    "A new notice proposes Saturday openings for the practice room, conditional on two staff members being available. The trial starts only once the committee approves the schedule and its hiring budget.";
  original("roster", earlier, week);
  page("staffing", ["source:roster"], {}, "wiki", week);
  activeProject("staffing");
  for (let i = 0; i < 7; i++) activeProject("press_" + i);
  const result = captureOwnerOrientation(db, opening);
  expect(result.briefs.today).toHaveLength(3);
  expect(result.briefs.week).toMatchObject([{ text: week }]);
});

it("checks a fresh long claim by its direct support link past older long passages", () => {
  const text =
    "The recording booth is now available for the evening ensemble. The audio feed still needs calibration by the studio engineer. Reservations remain provisional until the sound check passes.";
  const old = "Acoustic panels are ordered pending a check on the upper walkway. ".repeat(3);
  const id = "booth";
  original("booth_plan", recent, text);
  original("panels", "2025-12-05T14:00:00Z", old);
  const { node } = saveKnowledgeNode(
    db,
    {
      id,
      kind: "wiki",
      title: "Audio facilities",
      expectedRevision: 0,
      markdown: [
        ...Array.from(
          { length: 6 },
          (_, i) => `<claim id="a${i}" refs="source:panels">${old}</claim>`,
        ),
        `<claim id="z" refs="source:booth_plan">${text}</claim>`,
      ].join("\n"),
      inputVersions: { "source:booth_plan": "body", "source:panels": "body" },
    },
    now - 1,
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    id,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  activeProject(id);
  expect(text.length).toBeGreaterThan(180);
  const recording = recordStatements(db);
  try {
    const result = db.transaction(() =>
      candidatesForBrief(db, window, () => {}).spareUpdates?.(() => true),
    )();
    expect(result).toMatchObject([{ text }]);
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
});

it("prefers a current project to a newer quiet one and still answers a direct question", () => {
  const projects = [
    [
      "panel",
      "active",
      earlier,
      "The workshop accepted the blue panel for the entrance mural. Maintenance will first need to check the reinforced rail before the panel can hang safely in the upper gallery for the summer exhibition.",
    ],
    [
      "other",
      "quiet",
      recent,
      "Another department has new rules for borrowing the engraving tools. A volunteer showed how to calibrate the cutter. First-time users still need to pass the introductory class to use it outside staffed hours.",
    ],
  ] as const;
  for (const [id, activity, date, content] of projects) {
    original(id, date, content);
    page(id, ["source:" + id], {}, "wiki", content);
    db.prepare(
      "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.activity',?) WHERE id=?",
    ).run(activity, id);
  }
  const view = captureOwnerOrientation(db, opening);
  expect(view.briefs.today).toEqual([]);
  expect(view.briefs.week).toMatchObject([{ text: projects[0][3] }]);
  expect(
    captureOwnerOrientation(db, { ...opening, query: "What about borrowing engraving tools?" })
      .briefs.today,
  ).toMatchObject([{ text: projects[1][3] }]);
  expect(
    captureOwnerOrientation(db, { ...opening, excludedSources: ["fixture:panel"] }).briefs,
  ).toEqual({ today: [], week: [] });
});

it("retains a quiet page's label when an unrelated claim puts the page under review", () => {
  const value =
    "The afternoon demonstration shows how to trim a glazed edge. The instructor will supply the tools and has requested a separate tray for wheel trimmings to keep the shared sinks clear of grit.";
  original("trim", recent, value);
  const node = page("wheel", ["source:trim"], {}, "wiki", value);
  db.prepare(
    "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.activity','quiet'), validity='stale' WHERE id='wheel'",
  ).run();
  upsertDocuments(db, [buildKnowledgeDocumentInput({ ...node, validity: "stale" })]);
  expect(captureOwnerOrientation(db, opening).briefs.today).toEqual([]);
  expect(
    captureOwnerOrientation(db, { ...opening, query: "How do I trim a glazed edge?" }).briefs.today,
  ).toMatchObject([{ text: value }]);
});

it("keeps a longer report for orientation and its own subject, leaving unrelated questions alone", () => {
  const report =
    "The studio reopened its small animation room following the wiring inspection. The director will lend out the camera kits on request. Only instructors may operate the stage lights while the ventilation is under repair.";
  original("stage", recent, report);
  page("venue", ["source:stage"], {}, "wiki", report);
  activeProject("venue");
  const view = (query: string) => captureOwnerOrientation(db, { ...opening, query }).briefs.today;
  for (const query of [
    "What is new with my projects?",
    "Catch me up.",
    "Can I have an overview?",
    "Tell me about my life, my week, and my priorities.",
    "Sans chercher, résume mes projets en cours.",
    "Wie steht es um meine Projekte?",
    "最近のプロジェクトは？",
    "Did the studio reopen?",
    "Can I borrow any camera kits?",
  ]) {
    expect(view(query), query).toMatchObject([{ text: report }]);
  }
  for (const query of [
    "Where are the spare bicycle wheels?",
    "Give me a telescope overview.",
    "Catch me up on the bicycle workshop.",
    "Who renewed my life insurance?",
    "What's new with my weekly paper delivery?",
    "Do you know about meeting rooms?",
    "What changed on my plate order?",
    "Did anyone order a new repair manual?",
    "Are the camera straps waterproof?",
    "¿Dónde está el pedido de papel?",
    "Read ticket QM1228 about camera kits.",
  ]) {
    expect(view(query), query).toEqual([]);
  }
});

it("prefers a report on its own page subject over a newer incidental mention", () => {
  const name =
    "Studio members will receive reusable keys this quarter. The welcome desk will still be staffed until the last lesson finishes. Please wait for an individual confirmation before returning a paper pass.";
  const other =
    "The noticeboard lists a collection of postcards at the railway museum, along with the dates of six special talks. A volunteer will open the archive on Thursdays during the school holidays.";
  original("entry", earlier, name);
  original("news", recent, other);
  page("news", ["source:news"], {}, "wiki", other);
  page("entry", ["source:entry"], {}, "wiki", name);
  activeProject("entry");
  activeProject("news");
  expect(captureOwnerOrientation(db, opening).briefs.week).toMatchObject([{ text: name }]);
});

it("keeps an unlabelled report out of a general update until it has an importance signal", () => {
  const report =
    "The school orchestra has a new home for rehearsals. The council will open the hall for the autumn term. Before that date, only the librarian can collect the instrument cases from the old hall.";
  original("winds", recent, report);
  page("hall", ["source:winds"], {}, "wiki", report);
  const updates = (query: string) =>
    captureOwnerOrientation(db, { ...opening, query }).briefs.today;
  expect(updates("")).toEqual([]);
  expect(updates("What is going on in my life?")).toEqual([]);
  expect(updates("Will the school orchestra have a place for rehearsals?")).toMatchObject([
    { text: report },
  ]);
  db.exec(
    "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.importance',0.85) WHERE id='hall'",
  );
  expect(updates("")).toMatchObject([{ text: report }]);
  expect(updates("What is going on with the weather forecast?")).toEqual([]);
});

it("recognizes a ticket followed by a particle and rejects different compound tickets", () => {
  const notice =
    "The tailor has approved the dye lot for the incoming uniforms, batch WN4027. The workshop will make the first twelve samples next month. A further order is conditional on the fabric passing a wash test.";
  original("dye", recent, notice);
  page("cloth", ["source:dye"], {}, "wiki", notice);
  const view = (query: string) => captureOwnerOrientation(db, { ...opening, query }).briefs.today;
  expect(view("WN4027の状況は？")).toMatchObject([{ text: notice }]);
  expect(view("WN4028の状況は？")).toEqual([]);
  expect(view("What is new with the dye lot in WN4027-A?")).toEqual([]);
  expect(view("Compare WN4027 with WN4028.")).toEqual([]);
});

it("does not match an unrelated question on common particles or auxiliary verbs", () => {
  const reports = [
    [
      "Meine letzte Chorprobe habe ich zusammen mit den Solisten im Museum abgehalten. Für meinen neuen Auftritt darf ich erst dann Karten ausgeben, wenn der Abenddienst die Sitzplätze für den zweiten Durchgang freigibt.",
      "Habe ich meinen Regenschirm im Zug vergessen?",
      "Kann ich Karten für die Solisten im Museum bekommen?",
    ],
    [
      "春祭りの期間中、小さな広場の仮設舞台では町の演劇クラブが手作りの人形を使って秋の物語を上演する予定です。照明の準備がまだ終わっていないので、午後の公演だけが決まっています。客席の後ろには立ち見の場所を作って、車いすを使っている人には入口の近くに席を取ってあります。整理券の受け取りには前日に配るお知らせと申込用紙の両方が必要なので、当日までなくさないように注意してください。",
      "どの電車に乗って店に行けばいいの？",
      "人形を使った舞台の照明はどうなった？",
    ],
  ] as const;
  for (const [i, [value, unrelated, direct]] of reports.entries()) {
    const id = "show" + i;
    expect(value.length).toBeGreaterThan(180);
    original(id, recent, value);
    page(id, ["source:" + id], {}, "wiki", value);
    activeProject(id);
    const pick = (query: string) => captureOwnerOrientation(db, { ...opening, query }).briefs.today;
    expect(pick(unrelated)).toEqual([]);
    expect(pick(direct)).toMatchObject([{ text: value }]);
  }
});

it("uses the displayed overview to break ties without repeating its evidence", () => {
  const focus =
    "A cabinet for the stained glass collection was approved after the first humidity test. The collection will stay in the west storeroom while the conservator inspects the lining and checks the final lock.";
  const alternative =
    "The pottery society published its updated schedule for the winter season. A visiting teacher will demonstrate hand building on alternate weekends, though the first date still needs enough registrations.";
  original("glass", earlier, focus);
  original("clay", recent, alternative);
  page("cabinet", ["source:glass"], {}, "wiki", focus);
  page("pottery", ["source:clay"], {}, "wiki", alternative);
  activeProject("pottery");
  const capture = () => captureOwnerOrientation(db, opening);
  expect(capture().briefs.today).toMatchObject([{ text: alternative }]);
  page(
    "life",
    ["wiki:cabinet#claim:move"],
    {},
    "root",
    "A cabinet for the stained glass collection was approved.",
  );
  const linked = capture();
  expect(linked.overview).toContain("wiki:cabinet");
  expect(linked.briefs.week).toMatchObject([{ text: focus }]);
  expect(
    captureOwnerOrientation(db, { ...opening, query: "Which pottery teacher is visiting?" }).briefs
      .today,
  ).toMatchObject([{ text: alternative }]);
  expect(
    captureOwnerOrientation(db, { ...opening, excludedSources: ["fixture:glass"] }).text,
  ).not.toContain(focus);
});

it("does not spend extra room restating a complete observation in the overview", () => {
  const text =
    "The committee has approved a portable loom for the craft room. The cabinet will hold the frame overnight, and a volunteer will check the brackets after the final session each day throughout the workshop.";
  original("frame", recent, text);
  page("weaving", ["source:frame"], {}, "wiki", text);
  activeProject("weaving");
  page("life", ["wiki:weaving#claim:move"], {}, "root", text);
  const view = captureOwnerOrientation(db, opening);
  expect(view.overview).toContain(text);
  expect(view.briefs).toEqual({ today: [], week: [] });
});

it("never clips a longer qualification, revives old proof or treats a mention as an update", () => {
  const text = "Weigh a sample after the first firing. ".repeat(6);
  original("old", "2026-03-08T10:50:00Z", text);
  original("question", recent, "Could we revisit the procedure?");
  page(
    "dry",
    ["source:old", "source:question"],
    { relations: { "source:question": "context" } },
    "wiki",
    text,
  );
  original("whole", recent, text + text);
  page("whole", ["source:whole"], {}, "wiki", text + text);
  activeProject("dry");
  activeProject("whole");
  const view = captureOwnerOrientation(db, { ...window, rootMaxChars: 8000 });
  expect(view.briefs).toEqual({ today: [], week: [] });
  expect(view.text).not.toContain("first firing");
});

it("omits the empty bootstrap overview until it can orient the reader", () => {
  const root = {
    id: "overview",
    kind: "root",
    title: "Current context",
    markdown: "",
    expectedRevision: 0,
    inputVersions: {},
  } as const;
  saveKnowledgeNode(db, root, now);
  const overview = () => ownerLifeOverview(db, now, 8000, () => {}).text;
  expect(overview()).toBe("");
  saveKnowledgeNode(
    db,
    { ...root, expectedRevision: 1, markdown: "A new ceramics studio." },
    now + 1,
  );
  expect(overview()).toContain("A new ceramics studio.");
  expect(overview()).toContain('"unchecked":true');
});

it("omits a duplicate directory entry only while a highlight shows its title and handle", () => {
  original("bulletin", recent);
  page("studio", ["source:bulletin"]);
  const focus = (retainedOnly: boolean) =>
    captureOwnerOrientation(db, { ...window, retainedOnly, rootMaxChars: 8000 });
  const active = focus(false);
  expect(active.briefs.today[0]?.status).toContain("Studio directory");
  expect(active.overview).toBe("");
  expect(active.text.match(/wiki:studio/g)).toHaveLength(1);
  expect(focus(true).overview).toContain("wiki:studio");
  db.prepare("UPDATE knowledge_claims SET valid_until=? WHERE node_id='studio'").run(now);
  expect(focus(false).overview).toContain("wiki:studio");
});

it("keeps a historical page available to deliberate search but out of automatic context", () => {
  original("meeting", recent);
  page("old_studio", ["source:meeting"]);
  expect(read().map((item) => item.text)).toEqual([statement]);
  db.prepare(
    "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.activity','historical') WHERE id='old_studio'",
  ).run();
  expect(read()).toEqual([]);
  expect(db.prepare("SELECT validity FROM knowledge_nodes WHERE id='old_studio'").get()).toEqual({
    validity: "current",
  });
  db.prepare(
    "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.activity','active') WHERE id='old_studio'",
  ).run();
  expect(read().map((item) => item.text)).toEqual([statement]);
});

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

it("shares page inputs between the overview and highlights but checks original evidence in each and starts over after a correction", () => {
  original("notice", recent);
  page("directory", ["source:notice"]);
  page("overview", ["wiki:directory#claim:move"], {}, "root");
  const sql: string[] = [];
  const store = new Database(db.serialize(), { verbose: (text) => sql.push(String(text)) });
  try {
    const read = () =>
      captureOwnerOrientation(store, {
        now,
        timeZone: "UTC",
        tasks: false,
        query: "studio",
        excludedSources: [],
        rootMaxChars: 8000,
      });
    const current = read();
    expect(current.overview).toContain(statement);
    expect(current.briefs.today).toMatchObject([{ refs: ["wiki:directory", "source:notice"] }]);
    const pageReads = sql.filter((text) =>
      text.startsWith("SELECT * FROM knowledge_nodes WHERE id='directory'"),
    );
    expect(
      sql.filter(
        (text) =>
          text.startsWith("SELECT content,content_hash,") && text.endsWith("WHERE id='notice'"),
      ),
    ).toHaveLength(2);
    expect(pageReads).toHaveLength(1);
    expect(
      sql.filter(
        (s) => s.includes("FROM sqlite_master") && s.includes("'observation_related_loops'"),
      ),
    ).toHaveLength(1);
    expect(sql.filter((s) => s.startsWith("PRAGMA table_info(removed_documents)"))).toHaveLength(1);
    store.exec("UPDATE documents SET content_hash='newer' WHERE id='notice'");
    expect(read().text).not.toContain(statement);
  } finally {
    store.close();
  }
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
  expect(reads).toContain("octet_length(d.content)");
  expect(reads).not.toMatch(/SELECT (?:d\.)?content,(?:d\.)?content_hash/u);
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
  expect(queries).toContain("octet_length(d.content)");
  expect(queries).not.toMatch(/SELECT (?:d\.)?content,(?:d\.)?content_hash/u);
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

it.each(["removed_sources", "removed_documents"])(
  "declines reads without the keys needed to check %s",
  (table) => {
    const store = new Database(":memory:");
    try {
      store.exec(`CREATE TABLE documents(id TEXT PRIMARY KEY, content TEXT);
      INSERT INTO documents VALUES ('tiny','Ready');
      CREATE TABLE ${table}(id TEXT PRIMARY KEY);`);
      expect(orientationSourceBudget(store, () => {})("tiny")).toBe(false);
    } finally {
      store.close();
    }
  },
);

it("counts titles and metadata and limits the number of tiny reads independently of byte size", () => {
  original("big_title", recent);
  original("big_meta", recent);
  original("removed", recent);
  original("pending", recent);
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES ('fixture:pending',1)");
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
  expect(admit("pending")).toBe(false);
  expect(admit("missing")).toBe(false);
  for (let i = 0; i < 64; i++) expect(admit("tiny")).toBe(true);
  expect(admit("tiny")).toBe(false);
  expect(orientationSourceBudget(db, () => {})("tiny")).toBe(true);
});

function buryPage() {
  original("old", "2026-05-08T09:00:00Z", statement);
  for (let n = 0; n < 18; n++) page("earlier_" + n, ["source:old"]);
}

function archivePages(count: number) {
  const mark = db.prepare(
    "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.activity','historical') WHERE id=?",
  );
  for (let n = 0; n < count; n++) {
    const id = "archive_" + n;
    original(id, "2026-07-08T14:20:17Z");
    page(id, ["source:" + id]);
    mark.run(id);
  }
}

it("does not spend the week's evidence slots on historical pages", () => {
  original("bulletin", earlier);
  page("west_notice", ["source:bulletin"]);
  archivePages(16);
  buryPage();
  expect(read().map((item) => item.refs)).toEqual([["wiki:west_notice", "source:bulletin"]]);
  expect(read(["fixture:bulletin"])).toEqual([]);
});

it("finds a current note when an archive import fills both the edit and timestamp windows", () => {
  original("bulletin", recent);
  page("west_notice", ["source:bulletin"]);
  // These mirrors were created today, later than the original notice.
  archivePages(42);
  const recording = recordStatements(db);
  try {
    expect(read().map((item) => item.refs)).toEqual([["wiki:west_notice", "source:bulletin"]]);
  } finally {
    recording.stop();
  }
  const lookup = [...recording.statements].find(([sql]) => sql.includes("knowledge_brief_pages"));
  expect(lookup?.[0]).toMatch(/LIMIT 16\b/);
  const plan = queryPlan(db, ...lookup!);
  expect(plan).toContainEqual(expect.stringContaining("INDEX knowledge_brief_pages"));
  expect(plan.join(" ")).not.toContain("TEMP B-TREE");
  db.prepare(
    "UPDATE knowledge_nodes SET fields_json=json_set(fields_json,'$.withdrawn',1) WHERE id='west_notice'",
  ).run();
  expect(read()).toEqual([]);
});

it("reserves the four cue slots for eligible pages when the dated windows miss", () => {
  original("bulletin", earlier);
  page("west_notice", ["source:bulletin"]);
  archivePages(4);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  buryPage();
  for (let i = 0; i < 40; i++) original("noise" + i, "2026-07-08T15:45:00Z");
  expect(read()).toEqual([]);
  const query = "Did the studio move to the west wing?";
  const rows = db.transaction(() => wikiCandidates(db, { ...window, query }, () => {}))();
  expect(rows.map((item) => item.refs)).toEqual([["wiki:west_notice", "source:bulletin"]]);
});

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

it("keeps an exact reference ahead of ordinary matches on a crowded page", () => {
  const id = "workshop";
  const current = "Pickup ZX-421.";
  const claims = [
    ...Array.from({ length: 9 }, (_, n) => ({
      key: "a" + n,
      text: "Previous kiln workshop booking ZX-" + (510 + n) + ".",
    })),
    { key: "pickup", text: current },
  ];
  for (const { key, text } of claims)
    original(key, key === "pickup" ? earlier : "2026-01-02T10:00:00Z", text);
  const { node } = saveKnowledgeNode(
    db,
    {
      id,
      kind: "wiki",
      title: "Kiln workshop",
      expectedRevision: 0,
      markdown: claims
        .map(({ key, text }) => `<claim id="${key}" refs="source:${key}">${text}</claim>`)
        .join("\n"),
      inputVersions: Object.fromEntries(claims.map(({ key }) => ["source:" + key, "body"])),
    },
    now - 1,
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    id,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  // Move the support beyond the bounded date window and the page beyond
  // recent edits. Only a live cue can now bring this observation back.
  buryPage();
  for (let n = 0; n < 41; n++) original("prior" + n, "2026-07-08T14:20:17Z");
  const lookup = (excludedSources: string[] = []) =>
    db.transaction(() =>
      wikiCandidates(
        db,
        {
          ...window,
          query: "When is the kiln workshop ZX421?",
          excludedSources,
        },
        () => {},
      ).filter((c) => c.kind === "update"),
    )();
  expect(lookup()).toEqual([]);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect(lookup()).toMatchObject([{ text: current, refs: ["wiki:workshop", "source:pickup"] }]);
  expect(lookup(["fixture:pickup"])).toEqual([]);
  db.prepare("UPDATE documents SET content_hash='v2' WHERE id='pickup'").run();
  expect(lookup()).toEqual([]);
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
  // The parent gives context only. The bounded child can speak for itself
  // until its own deadline. The independent move remains available.
  const qualified = (at: number) =>
    readQualifiedKnowledgeSupport(db, node.id, { now: at }).verifiedSupport.map((r) => r.ref);
  expect(qualified(now - 1)).toEqual(["wiki:access#claim:rule", "wiki:access#claim:move"]);
  expect(qualified(now)).toEqual(["wiki:access#claim:move"]);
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

it("revalidates both ends of an older connection and keeps it out of the calendar horizons", () => {
  const then = "2026-04-17T10:15:00Z";
  const prior = "The marine volunteers use the amber forge.";
  const current = "The amber forge requires a kiln booking.";
  original("register", then, prior);
  original("schedule", recent, current);
  const { node } = saveKnowledgeNode(
    db,
    {
      kind: "wiki",
      id: "ceramics",
      title: "Ceramics workshop",
      expectedRevision: 0,
      markdown: [
        `<claim id="club" refs="source:register">${prior}</claim>`,
        `<claim id="rule" refs="source:schedule">${current}</claim>`,
      ].join("\n"),
      inputVersions: { "source:register": "body", "source:schedule": "body" },
    },
    now,
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    node.id,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  const question = "Marine volunteer kiln booking";
  const focus = (excludedSources: string[] = [], query = question) =>
    captureOwnerOrientation(db, {
      ...window,
      rootMaxChars: 8000,
      excludedSources,
      query,
      proposeExcerpts: true,
    });
  expect(focus().excerpts?.candidates.map((c) => c.documentId)).toEqual(["schedule", "register"]);
  expect(focus().text).toContain('"Earlier":[["2026-04-17 10:15"');
  expect(focus().briefs.today.map((e) => e.text)).toEqual([current]);
  expect(focus().briefs.week).toEqual([]);
  expect(
    focus()
      .excerpts?.candidates.map((c) => c.documentId)
      .sort(),
  ).toEqual(["register", "schedule"]);
  for (const absent of [focus([], ""), focus(["fixture:register"]), focus(["fixture:schedule"])]) {
    expect(absent.text).not.toContain(prior);
    expect(absent.excerpts?.candidates.some((c) => c.documentId === "register")).toBeFalsy();
  }
  db.prepare("UPDATE knowledge_claims SET valid_until=? WHERE node_id=? AND id='club'").run(
    now,
    node.id,
  );
  expect(focus().text).not.toContain(prior);
  db.prepare("UPDATE knowledge_claims SET valid_until=NULL WHERE node_id=? AND id='club'").run(
    node.id,
  );
  expect(focus().text).toContain(prior);
  db.prepare("UPDATE documents SET content_hash='changed' WHERE id='register'").run();
  expect(focus().text).not.toContain(prior);
  // The projected page still says current. Until it catches up there is
  // no usable page route, even for the unaffected observation.
  expect(focus().text).not.toContain(current);
  upsertDocuments(db, [buildKnowledgeDocumentInput({ ...node, validity: "stale" })]);
  expect(focus().text).toContain(current);
  expect(focus().text).not.toContain(prior);
});

function venuePage(id: string, documents: Record<string, string>) {
  const { node } = saveKnowledgeNode(
    db,
    {
      kind: "wiki",
      id,
      title: "Venue access",
      expectedRevision: 0,
      markdown: Object.entries(documents)
        .map(([key, text]) => `<claim id="${key}" refs="source:${key}">${text}</claim>`)
        .join("\n"),
      inputVersions: Object.fromEntries(
        Object.keys(documents).map((key) => ["source:" + key, "body"]),
      ),
    },
    now,
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    node.id,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
}

const festival = "Heritage festival pottery demo at Willow Landing.";
const question = "When is the pottery demo at the heritage festival?";
const venueRule = "Willow Landing is the designated spot with ramp access.";

it("gives direct historical cues the first of four lookups even after four indirect matches", () => {
  original("schedule", recent, festival);
  for (let i = 0; i < 5; i++) {
    const text = i === 4 ? "The pottery workshop has ramp access." : venueRule;
    const key = "guide" + i;
    original(key, "2026-04-17T10:15:00Z", text);
    venuePage("venue_" + i, { [key]: text, schedule: festival });
  }
  const candidates = db.transaction(() =>
    wikiCandidates(db, { ...window, query: question }, () => {}),
  )();
  const older = candidates.filter((item) => item.kind === "fact");
  expect(older).toHaveLength(4);
  expect(older[0]?.refs).toEqual(["wiki:venue_4", "source:guide4"]);
});

it.each(["wiki", "calendar"])(
  "connects an older venue rule through the current %s entry alone and revokes either end",
  (kind) => {
    const sourceId = SourceId("fixture:schedule");
    const calendar = (title: string) =>
      upsertDocuments(
        db,
        [
          {
            providerId: ProviderId("fixture"),
            sourceId,
            externalId: "schedule",
            title,
            content: title,
            contentHash: title,
            metadata: { scheduledAt: "2026-07-09T17:00:00Z" },
            sourceCreatedAt: recent,
            sourceUpdatedAt: recent,
          },
        ],
        {
          documentTemporalProjection: {
            sourceId,
            specs: [{ slot: "show", start: "scheduledAt", kind: "event", modality: "scheduled" }],
          },
        },
      );
    original("guide", "2026-04-17T10:15:00Z", venueRule);
    if (kind === "wiki") {
      original("schedule", recent, festival);
      venuePage("venues", { guide: venueRule, schedule: festival });
    } else {
      calendar(festival);
      venuePage("venues", { guide: venueRule });
    }
    const focus = (excludedSources: string[] = [], query = question) =>
      captureOwnerOrientation(db, {
        ...window,
        rootMaxChars: 8000,
        query,
        excludedSources,
        proposeExcerpts: true,
      });
    const view = focus();
    expect(view.briefs.today.map((e) => e.text)).toEqual([festival]);
    expect(view.excerpts?.earlier?.[2]).toBe(venueRule);
    const current = view.excerpts!.candidates[0]!.documentId;
    expect(view.excerpts!.candidates).toMatchObject([
      { scheduled: kind === "calendar" },
      { documentId: "guide", companionId: current },
    ]);
    // Adding a direct cue must not lose a place connected by the schedule
    // while the wiki cue index is still waiting for the new page.
    expect(focus([], "Does the heritage festival pottery demo have ramp access?").text).toContain(
      venueRule,
    );
    for (const blocked of [
      focus(["fixture:guide"]),
      focus(["fixture:schedule"]),
      focus([], "When does the hillside market close?"),
    ]) {
      expect(blocked.text).not.toContain(venueRule);
      expect(blocked.excerpts?.candidates.some((c) => c.documentId === "guide")).toBeFalsy();
    }
    if (kind === "calendar") {
      calendar("Heritage festival pottery demo at Willow Square.");
      expect(focus().text).not.toContain(venueRule);
      calendar(festival);
      expect(focus().text).toContain(venueRule);
    }
    db.exec("UPDATE documents SET content_hash='revised' WHERE id='guide'");
    expect(focus().text).not.toContain(venueRule);
  },
);

it("can consider an older topic via the cue index but cannot display it on its own", () => {
  original("lease", "2026-05-02T13:00:00Z");
  page("address", ["source:lease"]);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const query = "Which wing was the studio moved to after the west entrance closed?";
  const request = { ...window, query, rootMaxChars: 8000, proposeExcerpts: true };
  const candidates = () => db.transaction(() => wikiCandidates(db, request, () => {}))();
  expect(candidates()).toMatchObject([{ kind: "fact", text: statement }]);
  const recording = recordStatements(db);
  const view = captureOwnerOrientation(db, request);
  recording.stop();
  expect([...recording.statements.keys()].join(" ")).not.toMatch(/SELECT content,content_hash/u);
  expect(view.briefs).toEqual({ today: [], week: [] });
  expect(view.text).not.toContain(statement);
  expect(view.excerpts).toBeUndefined();
  db.prepare("UPDATE knowledge_nodes SET title='Moved elsewhere' WHERE id='address'").run();
  expect(candidates()).toEqual([]);
});

it.each(["brief", "overview", "dependency"] as const)(
  "the %s expires in the dispatched prompt without a proposal or database write",
  async (kind) => {
    const end = now + 12000;
    original("notice", recent);
    const premise = ["source:notice"];
    if (kind !== "overview") page("directory", premise, { validUntil: end });
    if (kind === "overview") page("overview", premise, { validUntil: end }, "root");
    if (kind === "dependency") page("overview", ["wiki:directory#claim:move"], {}, "root");
    const flag = new PreemptBuffer().share();
    const ownerRead = KNOWLEDGE_CONTEXT_READS.knowledgeOwnerOrientation;
    let clock = now;
    const reads: TurnContextReads = {
      ownerClock: () => clock,
      contextErasureGeneration: () => 0,
      ownerOrientation: {
        read: async (request) => ownerRead(db, request, flag),
        retained: async (request) => ownerRead(db, { ...request, retainedOnly: true }, flag),
        dataVersion: () => 1,
        settings: () => ({ excludedSources: [], rootMaxChars: 8000 }),
      },
    };
    const enabled = (feature: string) => feature === "brain" && kind === "brief";
    const context = await prepareTurnContext(reads, { kind: "operator" }, "Hello", enabled, "UTC")!(
      new AbortController().signal,
    );
    const allowed = context.guardStart!();
    expect(context.systemPromptSection).toContain(statement);
    expect(allowed()).toBe(true);
    clock = end - 1;
    expect(context.systemPromptSection).toContain(statement);
    clock = end;
    expect(context.systemPromptSection).not.toContain(statement);
    expect(allowed()).toBe(false);
    await context.refresh!();
    clock = now;
    expect(context.systemPromptSection).not.toContain(statement);
  },
);

it.each([
  "joint",
  "whole",
  "partial",
  "weak",
  "disputed",
  "excluded",
  "different reference",
  "four",
  "expired",
] as const)(
  "considers a complete, strongly identified group of current whole originals for opening (%s)",
  (kind) => {
    original("notice", "2026-04-02T08:00:00Z", statement + " A note on the second topic.");
    original("approval", recent);
    const refs = ["source:approval", "source:notice"];
    if (kind === "partial") {
      const passage = registerKnowledgeEvidence(
        db,
        { documentId: "notice", contentHash: "body", quote: statement },
        now,
      );
      refs[1] += "#evidence:" + passage.id;
    }
    if (kind === "four") {
      for (const id of ["floor", "door"]) {
        original(id, recent, statement + " Final plan.");
        refs.push("source:" + id);
      }
    }
    page("joint", refs, kind === "expired" ? { validUntil: now } : {});
    if (kind === "disputed") {
      original("other", recent);
      page("other", ["source:approval", "source:other"]);
    }
    const view = captureOwnerOrientation(db, {
      ...window,
      query:
        kind === "weak"
          ? "Who visited the studio?"
          : kind === "different reference"
            ? "Did the studio HP930 move to the west wing?"
            : "Did the studio move to the west wing?",
      rootMaxChars: 2400,
      proposeExcerpts: kind !== "whole",
      excludedSources: kind === "excluded" ? ["fixture:notice"] : [],
    });
    if (kind === "joint") {
      expect(view.excerpts?.candidates.map((r) => [r.documentId, r.joint])).toEqual([
        ["approval", true],
        ["notice", true],
      ]);
      expect(view.briefs.today[0]?.text).toBe(statement);
    } else expect(view.excerpts?.candidates ?? []).toEqual([]);
  },
);

it.each([false, true])(
  "checks exclusions through wiki links before reading an overview source (retained=%s)",
  (retainedOnly) => {
    original("notice", recent);
    page("directory", ["source:notice"]);
    page("overview", ["wiki:directory#claim:move"], {}, "root");
    const sql: string[] = [];
    const store = new Database(db.serialize(), { verbose: (text) => sql.push(String(text)) });
    try {
      const capture = (...excludedSources: string[]) =>
        captureOwnerOrientation(store, {
          ...window,
          query: "studio",
          rootMaxChars: 8000,
          retainedOnly,
          excludedSources,
        });
      expect(capture("fixture:noticeboard").overview).toContain(statement);
      sql.length = 0;
      for (const entry of ["fixture:notice", "fixture"]) {
        const view = capture(entry);
        expect(view.briefs.today).toEqual([]);
        expect(view.overview).not.toContain(statement);
        expect(view.text).not.toContain(statement);
      }
      expect(
        sql.some(
          (text) =>
            text.startsWith("SELECT content,content_hash,") && text.endsWith("WHERE id='notice'"),
        ),
      ).toBe(false);
      expect(capture().overview).toContain(statement);
    } finally {
      store.close();
    }
  },
);

it("keeps exclusions on overview-only reads without erasing the stored claim or charging an original read", () => {
  original("notice", recent);
  original("public", recent);
  page("overview", ["source:notice"], {}, "root");
  const { knowledgeRootContext } = KNOWLEDGE_CONTEXT_READS;
  expect(knowledgeRootContext(db, 8000, now, ["fixture:notice"])).not.toContain(statement);
  expect(knowledgeRootContext(db, 8000, now, [])).toContain(statement);
  const admit = orientationSourceBudget(db, () => {}, ["fixture:notice"]);
  for (let i = 0; i < 64; i++) {
    expect(admit("notice")).toBe(false);
    expect(admit("public")).toBe(true);
  }
  expect(admit("public")).toBe(false);
});
