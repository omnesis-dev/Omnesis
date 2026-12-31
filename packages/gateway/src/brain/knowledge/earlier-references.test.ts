// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, onTestFinished } from "vitest";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { upsertSourceDocumentProfiles } from "../../data/repositories/SourceDocumentProfileRepository.js";
import { cueKey, prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { KNOWLEDGE_DISCOVERY_POLICY, recordKnowledgeCoverage } from "./discovery.js";
import { listOrganizationAdmissions } from "./organization.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { replyTicketsCurrent } from "./reply-links.js";
import { directKnowledgeSelectionReads } from "./selection-reads.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import { saveKnowledgeNode } from "./storage.js";
import { ledgerScans, queryPlan, recordStatements } from "./test-utils.js";
import {
  selectLaterEvidence,
  laterEvidenceCurrent,
  comparisonParents,
  withLaterEvidence,
} from "./later-evidence.js";
import { matchWorldChanges } from "./world-routing.js";

const replyTitle = "Optics permit NX-0841";
function scene(
  opts: {
    title?: string;
    body?: string;
    at?: string;
    request?: string;
    question?: string;
    fact?: string;
    before?: { text: string; modality?: "question" | "observation" }[];
    parent?: string;
    letter?: boolean;
    draft?: boolean;
  } = {},
) {
  const db = createFreshTestMemoryDatabase();
  onTestFinished(() => {
    db.close();
  });
  const put = db.prepare(`INSERT INTO documents
    (id,provider_id,source_id,external_id,title,content,content_hash,metadata,
    source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES(?1,'fixture',?2,?1,?3,?4,?1,'{}',?5,?5,?5,?5)`);
  const version = (id: string) => readKnowledgeSourceRevision(db, id)!;
  const gate = (id: string, title: string, body: string, at = "2026-05-28") => {
    put.run({ 1: id, 2: "messages:test", 3: title, 4: body, 5: at });
    if (opts.parent || opts.letter)
      db.prepare("UPDATE documents SET metadata=? WHERE id=?").run(
        JSON.stringify({
          documentType: "letter",
          extra: { stamp: "letter1", parent: opts.parent, pending: opts.draft },
        }),
        id,
      );
    recordKnowledgeCoverage(
      db,
      {
        subjectId: id,
        inputRevision: version(id),
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "gated",
        reconsiderAt: 9000,
      },
      1,
    );
  };
  gate("status", opts.title ?? replyTitle, opts.body ?? "Confirmed.", opts.at);
  put.run({
    1: "request",
    2: "papers:test",
    3: opts.request ?? "Optics permit NX0841",
    4: opts.fact ?? "Please approve the application.",
    5: "2026-05-26",
  });
  function ask(expectedRevision = 0) {
    const entries = [
      ...(opts.before ?? []).map(({ text, modality }, i) => ({
        id: "initial" + i,
        text,
        modality: modality ?? ("question" as const),
      })),
      {
        id: "permit",
        text: opts.fact ?? opts.question ?? "Has the optics permit NX/0841 been granted?",
        modality: opts.fact ? ("observation" as const) : ("question" as const),
      },
    ];
    saveKnowledgeNode(
      db,
      {
        id: "optics",
        kind: "wiki",
        expectedRevision,
        title: "Optics permit",
        markdown: entries
          .map(({ id, text }) => `<claim id="${id}" refs="source:request">${text}</claim>`)
          .join("\n\n"),
        claims: entries.map(({ id, modality }) => ({
          id,
          modality,
          epistemicStatus: opts.fact && id === "permit" ? "asserted" : "unsupported",
          relations: { "source:request": opts.fact && id === "permit" ? "supports" : "context" },
        })),
        inputVersions: { "source:request": version("request") },
      },
      2,
    );
  }
  const status = () =>
    db
      .prepare(
        "SELECT status,reconsider_at AS due FROM knowledge_discovery_coverage WHERE subject_id='status'",
      )
      .get();
  const match = () =>
    matchWorldChanges(db, {
      id: "status",
      revision: version("status"),
      excluded: [],
      tasks: false,
    });
  return { db, gate, ask, status, match };
}

it("revisits a later answer screened before the wiki existed, leaving the question and evidence intact", () => {
  const { db, gate, ask, status, match } = scene();
  expect(match()).toEqual([]);
  for (let i = 0; i < 31; i++) gate("z" + i, "Routine", "Seen.");
  ask();
  const { statements, stop } = recordStatements(db);
  const updates = prepareKnowledgeCues(db);
  stop();
  const plan = [...statements]
    .filter(([sql]) => sql.includes("knowledge_coverage_organization"))
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plan).toContainEqual(
    expect.stringContaining(
      "USING INDEX knowledge_coverage_organization (phase=? AND policy_version=? AND status=?)",
    ),
  );
  expect(plan.some((s) => /TEMP B-TREE|SCAN d\b|SCAN knowledge_discovery_coverage/.test(s))).toBe(
    false,
  );
  expect(updates.flatMap((u) => u.replies ?? [])).toMatchObject([
    { id: "status", parent: "request", via: "reference" },
  ]);
  expect(JSON.stringify(updates)).not.toMatch(/optics permit|confirmed|NX-?0841/i);
  expect(status()).toEqual({ status: "gated", due: 9000 });
  publishKnowledgeCues(db, updates);
  expect(status()).toEqual({ status: "gated", due: 0 });
  expect(listOrganizationAdmissions(db, { now: 3, limit: 10, retryMs: 9000 })).toMatchObject([
    { kind: "coverage", id: "status" },
  ]);
  expect(match()).toMatchObject([{ nodeId: "optics", claimId: "permit", reason: "open_question" }]);
  expect(
    db
      .prepare("SELECT target_id,relation FROM knowledge_dependencies WHERE node_id='optics'")
      .all(),
  ).toEqual([{ target_id: "request", relation: "context" }]);
  expect(db.prepare("SELECT 1 FROM knowledge_discovery_targets").get()).toBeUndefined();
});

it("checks a specific second question on the same request and accepts a shortened subject", () => {
  const { db, ask, status } = scene({
    question: "Has the optics permit application NX0841 been granted?",
    request: "Optics permit application NX0841",
    before: [{ text: "Any news on this?" }],
  });
  ask();
  const updates = prepareKnowledgeCues(db);
  expect(updates.flatMap((u) => u.replies ?? [])).toMatchObject([
    { id: "status", parent: "request", via: "reference" },
  ]);
  publishKnowledgeCues(db, updates);
  expect(status()).toEqual({ status: "gated", due: 0 });
});

it("spends neither title lookup on generic questions", () => {
  const { db, ask, status, match } = scene({
    before: [
      { text: "Any news on this?" },
      { text: "Who should I ask about access?" },
      { text: "Is the optics permit NX0842 active?" },
    ],
  });
  ask();
  const updates = prepareKnowledgeCues(db);
  expect(updates.flatMap((u) => u.replies ?? [])).toMatchObject([
    { id: "status", parent: "request", via: "reference" },
  ]);
  publishKnowledgeCues(db, updates);
  expect(status()).toEqual({ status: "gated", due: 0 });
  expect(match()).toMatchObject([{ claimId: "permit", reason: "open_question" }]);
});

it("tries only two plausible references without reading the recent window for a third", () => {
  const { db, ask, status } = scene({
    before: [
      { text: "Is the optics permit NX0842 active?" },
      { text: "Is the optics permit NX0843 active?" },
    ],
  });
  ask();
  const { statements, stop } = recordStatements(db);
  const updates = prepareKnowledgeCues(db);
  stop();
  expect(
    [...statements.keys()].some((sql) =>
      sql.includes("INDEXED BY knowledge_coverage_organization"),
    ),
  ).toBe(false);
  expect(updates.flatMap((u) => u.replies ?? [])).toEqual([]);
  publishKnowledgeCues(db, updates);
  expect(status()).toEqual({ status: "gated", due: 9000 });
});

it("looks at open questions ahead of unsettled observations without reordering the cue index", () => {
  const { db, ask, status } = scene({
    before: Array.from({ length: 12 }, (_, i) => ({
      text: "Inspection checklist item " + i + " pending.",
      modality: "observation",
    })),
  });
  ask();
  const updates = prepareKnowledgeCues(db);
  expect(updates[0]?.keys.slice(0, 4)).toEqual(
    ["optics", "permit", "inspection", "nx0841"].map(cueKey),
  );
  publishKnowledgeCues(db, updates);
  expect(status()).toEqual({ status: "gated", due: 0 });
});

it("counts competing short titles even if they omit different words", () => {
  const { db, ask, status, gate } = scene({
    question: "Has the optics permit application NX0841 been granted?",
    request: "Optics permit application NX0841",
    title: "Optics permit application NX0841",
  });
  gate("other", "Permit application NX0841", "Declined.");
  ask();
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect(status()).toEqual({ status: "gated", due: 9000 });
});

it.each(["未確認。", "请确认。", "確認済！"])(
  "matches only complete one-word outcomes (%s)",
  (body) => {
    const { db, ask, status } = scene({ body });
    ask();
    publishKnowledgeCues(db, prepareKnowledgeCues(db));
    expect(status()).toEqual({ status: "gated", due: body === "確認済！" ? 0 : 9000 });
  },
);

it.each(["before", "after"] as const)(
  "keeps an unresolved profile parent when its declaration arrives %s selection",
  (when) => {
    const { db, ask, status } = scene({ parent: "different" });
    const publish = () =>
      upsertSourceDocumentProfiles(
        db,
        [
          {
            sourceType: "messages",
            profile: {
              documentTypes: ["letter"],
              personRoles: [],
              metadataFields: [],
              messageReply: {
                documentType: "letter",
                messageIdPath: "extra.stamp",
                inReplyToPath: "extra.parent",
              },
            },
          },
        ],
        3,
      );
    ask();
    if (when === "before") publish();
    const updates = prepareKnowledgeCues(db);
    expect(updates.flatMap((u) => u.replies ?? [])).toHaveLength(when === "before" ? 0 : 1);
    if (when === "after") publish();
    publishKnowledgeCues(db, updates);
    expect(status()).toEqual({ status: "gated", due: 9000 });
  },
);

it.each([
  { title: "Optics permit NX0841A" },
  { title: "Optics permit NX0841 and NX768" },
  { title: "Ceramics permit NX0841" },
  { request: "Optics permit NX084" },
  { question: "Has the optics permit been granted?" },
  { body: "Confirmed?" },
  { body: "Last year this was confirmed." },
  { body: "Received." },
  { at: "2026-05-24" },
  { at: "2026-05-26" },
  { at: "undated" },
  {
    title: "Optics permit NX2026",
    request: "Optics permit NX2026",
    question: "Has the optics permit NX2026 been granted?",
  },
])("leaves an ambiguous or unrelated answer on its ordinary schedule (%j)", (opts) => {
  const { db, ask, status } = scene(opts);
  ask();
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect(status()).toEqual({ status: "gated", due: 9000 });
});

it.each(["two answers", "outside window", "explicit link", "existing target"] as const)(
  "prefers bounded, unambiguous new work (%s)",
  (mode) => {
    const { db, ask, status, gate } = scene();
    if (mode === "two answers") gate("other", replyTitle, "Cancelled.");
    if (mode === "outside window") for (let i = 0; i < 32; i++) gate("z" + i, "Routine", "Seen.");
    if (mode === "explicit link") {
      gate("direct", "Consent", "Yes.");
      db.exec(`INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,created_at)
      VALUES('direct','replies-to','request','request','request','2026-05-28')`);
    }
    ask();
    if (mode === "existing target")
      db.exec("INSERT INTO knowledge_discovery_targets VALUES('status','status','optics',1)");
    const updates = prepareKnowledgeCues(db);
    const picked = updates.flatMap((u) => u.replies ?? []);
    if (mode === "explicit link") expect(picked).toMatchObject([{ id: "direct", via: "graph" }]);
    else expect(picked).toEqual([]);
    publishKnowledgeCues(db, updates);
    expect(status()).toEqual({ status: "gated", due: 9000 });
  },
);

it.each([
  "status",
  "request",
  "page",
  "suppression",
  "explicit parent",
  "rescheduled",
  "excluded input",
  "excluded request",
] as const)("rechecks the selected revisions and eligibility at publication (%s)", (mode) => {
  const { db, ask, status } = scene();
  ask();
  const selected = prepareKnowledgeCues(db);
  expect(selected.flatMap((u) => u.replies ?? [])).toHaveLength(1);
  const excluded =
    mode === "excluded input" ? ["messages"] : mode === "excluded request" ? ["papers:test"] : [];
  if (excluded.length)
    expect(prepareKnowledgeCues(db, excluded).some((u) => u.replies)).toBe(false);
  if (mode === "page") ask(1);
  if (mode === "status" || mode === "request")
    db.prepare("UPDATE documents SET title='Other' WHERE id=?").run(mode);
  if (mode === "explicit parent") {
    db.exec(`INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,created_at)
      VALUES('status','replies-to','other','other','2026-05-28')`);
    expect(prepareKnowledgeCues(db).some((u) => u.replies)).toBe(false);
  }
  if (mode === "suppression")
    db.exec(`INSERT INTO removed_documents(provider_id,source_id,external_id,removed_at)
      VALUES('fixture','messages:test','status',2)`);
  if (mode === "rescheduled") db.exec("UPDATE knowledge_discovery_coverage SET reconsider_at=5000");
  publishKnowledgeCues(db, selected, excluded);
  expect(status()).toEqual({ status: "gated", due: mode === "rescheduled" ? 5000 : 9000 });
});

const fee = "The optics permit NX0841 costs €46.";

it("catches a literal correction screened before publication without changing the assertion", () => {
  const { db, ask, status, match } = scene({ fact: fee, body: "€51 instead of €46." });
  expect(match()).toEqual([]);
  ask();
  const batch = prepareKnowledgeCues(db);
  expect(batch.flatMap((row) => row.replies ?? [])).toMatchObject([
    { id: "status", parent: "request", via: "reference" },
  ]);
  expect(JSON.stringify(batch)).not.toMatch(/46 instead|€|optics permit|NX0841/i);
  expect(status()).toEqual({ status: "gated", due: 9000 });
  publishKnowledgeCues(db, batch);
  expect(status()).toEqual({ status: "gated", due: 0 });
  expect(listOrganizationAdmissions(db, { now: 3, limit: 10, retryMs: 9000 })).toMatchObject([
    { kind: "coverage", id: "status" },
  ]);
  expect(match()).toMatchObject([
    { nodeId: "optics", claimId: "permit", reason: "subject_update" },
  ]);
  expect(db.prepare("SELECT text FROM knowledge_claims WHERE node_id='optics'").pluck().get()).toBe(
    fee,
  );
  expect(db.prepare("SELECT 1 FROM knowledge_discovery_targets").get()).toBeUndefined();
});

it.each([
  { body: "46 EUR." },
  { body: "€58?" },
  { body: "€57 instead of €45." },
  { body: "€60 or €48." },
  { body: "USD 125." },
  { body: "Approved." },
  { body: "15:30." },
  { body: "> €51." },
  { body: "“€51 instead of €46.”" },
  { body: "NX8499: €51 instead of €46." },
  { body: "> €51 instead of €46." },
  { body: "€51.\n> €46." },
  { body: "€51.", title: "Optics training NX0841" },
  { body: "€51.", request: "Optics permit NX1234" },
  { body: "€51.", fact: "An optics permit costs €46." },
  { body: "€51.", at: "2026-05-25" },
])("leaves unrelated or ambiguous offers on the original schedule, case %#", (opts) => {
  const { db, ask, status } = scene({ fact: fee, ...opts });
  ask();
  const batch = prepareKnowledgeCues(db);
  expect(batch.some((u) => u.replies)).toBe(false);
  publishKnowledgeCues(db, batch);
  expect(status()).toEqual({ status: "gated", due: 9000 });
});

it.each(["exclude", "rewrite", "link", "supersede", "competing"] as const)(
  "checks the replacement again at publication, %s",
  (what) => {
    const { db, gate, ask, status } = scene({ fact: fee, body: "€52." });
    if (what === "competing") gate("another", replyTitle, "€70.");
    ask();
    const batch = prepareKnowledgeCues(db);
    expect(batch.flatMap((u) => u.replies ?? [])).toHaveLength(what === "competing" ? 0 : 1);
    if (what === "rewrite")
      db.prepare("UPDATE documents SET content_hash='different' WHERE id='status'").run();
    if (what === "link")
      db.exec(`INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,created_at)
  VALUES('status','replies-to','different','different','2026-05-28')`);
    if (what === "supersede") ask(1);
    publishKnowledgeCues(db, batch, what === "exclude" ? ["messages:test"] : []);
    expect(status()).toEqual({ status: "gated", due: 9000 });
  },
);

it.each([
  ["1 500 euros", "€500.", true],
  ["€1 500", "€500.", true],
  ["€1 500", "€1500.", false],
  ["1 500 euros", "€1500.", false],
  ["Duration 3 h 30 min", "08:15.", false],
  ["Start:08:15", "09:00.", true],
] as const)(
  "keeps the original field intact on a delayed comparison, case %#",
  (field, body, change) => {
    const { db, ask, status } = scene({ fact: "Optics permit NX0841. " + field + ".", body });
    ask();
    publishKnowledgeCues(db, prepareKnowledgeCues(db));
    expect(status()).toEqual({ status: "gated", due: change ? 0 : 9000 });
  },
);

const changedTerms = {
  fact: "The optics permit NX-0841 covers all lectures.",
  body: "The terms now cover invited lectures only.",
};
// Profiles describe a document family. The same body can be stored
// alone or following a title and labeled Markdown fields.
function framed(title: string, text: string, gap = "") {
  return [
    "# " + title,
    "**From:** Dispatch <dispatch@example.org>",
    "**To:** Workshop <team@example.org>",
    "**Date:** 2026-05-28T09:30:00Z",
    "---",
    text,
  ]
    .map((line, index) => ([0, 3, 4].includes(index) ? line + gap : line))
    .join("\n");
}

function declare(db: ReturnType<typeof scene>["db"]) {
  upsertSourceDocumentProfiles(
    db,
    [
      {
        sourceType: "messages",
        profile: {
          documentTypes: ["letter"],
          personRoles: [],
          metadataFields: [],
          messageReply: {
            documentType: "letter",
            messageIdPath: "extra.stamp",
            inReplyToPath: "extra.parent",
            draftPath: "extra.pending",
          },
        },
      },
    ],
    3,
  );
}

function renderedFee() {
  const { db, ask } = scene({ letter: true, fact: fee, body: framed(replyTitle, "€51.") });
  ask();
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const revision = readKnowledgeSourceRevision(db, "status")!;
  const read = () =>
    directKnowledgeSelectionReads(db).knowledgeMatchChanges({
      id: "status",
      revision,
      excluded: [],
      tasks: false,
    });
  return { db, read, revision };
}

it("rechecks a negative standalone match when the message declaration arrives during scoring", async () => {
  const { db, read, revision } = renderedFee();
  const before = await read();
  expect(before.matches).toEqual([]);
  const tickets = before.replyTicket ? new Map([["status", before.replyTicket]]) : undefined;
  expect(replyTicketsCurrent(db, ["status"], tickets)).toBe(true);
  declare(db);
  expect(readKnowledgeSourceRevision(db, "status")).toBe(revision);
  expect((await read()).matches).toMatchObject([{ claimId: "permit", reason: "subject_update" }]);
  expect(replyTicketsCurrent(db, ["status"], tickets)).toBe(false);
});

it("commits a stable rendered correction using only indexed metadata and version checks", async () => {
  const { db, read, revision } = renderedFee();
  declare(db);
  const { matches, replyTicket } = structuredClone(await read());
  expect(JSON.stringify({ matches, replyTicket })).not.toMatch(/€|dispatch@example|NX-0841/);
  const { statements, stop } = recordStatements(db);
  expect(replyTicketsCurrent(db, ["status"], new Map([["status", replyTicket!]]))).toBe(true);
  recordKnowledgeDiscoveryTargets(
    db,
    { sourceId: "status", sourceRevision: revision, nodeIds: ["optics"], routes: matches },
    5,
  );
  stop();
  expect(db.prepare("SELECT claim_id FROM knowledge_routing_hints").pluck().all()).toEqual([
    "permit",
  ]);
  expect(
    [...statements.keys()].some((sql) => /\b(?:content|markdown|plain_text)\b/.test(sql)),
  ).toBe(false);
  expect(ledgerScans(db, statements)).toEqual([]);
});

it.each([
  "DELETE FROM source_document_profiles",
  "UPDATE documents SET metadata=json_set(metadata,'$.extra.pending',1) WHERE id='status'",
  "INSERT INTO document_continuations(document_id,provider_id,source_id,stream_id,base_external_id,part,parts) VALUES('status','fixture','messages:test','','status',1,2)",
])(
  "rejects a rendered correction that became ineligible before commit (case %#)",
  async (change) => {
    const { db, read, revision } = renderedFee();
    declare(db);
    const { matches, replyTicket } = await read();
    expect(matches).toMatchObject([{ claimId: "permit", reason: "subject_update" }]);
    const tickets = new Map([["status", replyTicket!]]);
    expect(replyTicketsCurrent(db, ["status"], tickets)).toBe(true);
    db.exec(change);
    expect(readKnowledgeSourceRevision(db, "status")).toBe(revision);
    expect((await read()).matches).toEqual([]);
    expect(() =>
      recordKnowledgeDiscoveryTargets(
        db,
        { sourceId: "status", sourceRevision: revision, nodeIds: ["optics"], routes: matches },
        5,
      ),
    ).toThrow("message declaration");
    expect(replyTicketsCurrent(db, ["status"], tickets)).toBe(false);
    expect(db.prepare("SELECT 1 FROM knowledge_discovery_targets").get()).toBeUndefined();
  },
);

for (const gap of ["", "\n"]) {
  it.each([
    [undefined, "Confirmed."],
    [fee, "€51 instead of €46."],
    ["The optics permit NX0841 opens at 11:45.", "12:15."],
    ["The optics permit NX0841 limits cargo to 8 kg.", "6 kg."],
  ] as const)(
    "reopens and locates a short answer after the saved heading, gap " + gap.length + " case %#",
    (fact, answer) => {
      const body = framed(replyTitle, answer, gap);
      const { db, ask, status, match } = scene({ fact, body, letter: true });
      declare(db);
      ask();
      const updates = prepareKnowledgeCues(db);
      publishKnowledgeCues(db, updates);
      expect(status()).toEqual({ status: "gated", due: 0 });
      expect(match()).toMatchObject([{ nodeId: "optics", claimId: "permit" }]);
      expect(db.prepare("SELECT content FROM documents WHERE id='status'").pluck().get()).toBe(
        body,
      );
      expect(JSON.stringify(updates)).not.toContain("dispatch@example.org");
    },
  );
  it("offers the two originals for a framed qualification, gap " + gap.length, () => {
    const { db, status } = scene({
      ...changedTerms,
      body: framed(replyTitle, changedTerms.body, gap),
      letter: true,
    });
    declare(db);
    expect(seek(db)).toMatchObject({ id: "status", parent: "request" });
    expect(seek(db, ["messages"])).toBeUndefined();
    expect(status()).toEqual({ status: "gated", due: 9000 });
  });
}

it.each([
  "plain document",
  "without profile",
  "draft",
  "declared reply",
  "continued",
  "quoted",
  "qualifier",
  "second rule",
  "oversize body",
  "oversize header",
  "different title",
] as const)("keeps a framed record out of standalone review (%s)", (reason) => {
  const reply =
    reason === "quoted"
      ? "> Confirmed."
      : reason === "qualifier"
        ? "Confirmed.\nOnly after inspection."
        : reason === "second rule"
          ? "Confirmed.\n---\nPending."
          : reason === "oversize body"
            ? "Confirmed." + " ".repeat(128)
            : "Confirmed.";
  const title = reason === "different title" ? "Another request" : replyTitle;
  const simple = framed(title, reply);
  const body = reason === "oversize header" ? simple.replace("Workshop", "x".repeat(2049)) : simple;
  const { db, ask, status } = scene({
    body,
    letter: reason !== "plain document",
    draft: reason === "draft",
    parent: reason === "declared reply" ? "other" : undefined,
  });
  if (reason !== "without profile") declare(db);
  if (reason === "continued")
    db.exec(`INSERT INTO document_continuations(document_id,provider_id,source_id,stream_id,base_external_id,part,parts)
    VALUES('status','fixture','messages:test','','status',1,2)`);
  ask();
  const batch = prepareKnowledgeCues(db);
  expect(batch.flatMap((x) => x.replies ?? [])).toHaveLength(0);
  publishKnowledgeCues(db, batch);
  expect(status()).toEqual({ status: "gated", due: 9000 });
});

it("withdraws a rendered shortcut after the source drops its declaration", () => {
  const { db, ask, status } = scene({ body: framed(replyTitle, "Agreed."), letter: true });
  declare(db);
  ask();
  const batch = prepareKnowledgeCues(db);
  expect(batch.flatMap((x) => x.replies ?? [])).toMatchObject([{ rendered: true }]);
  db.exec("DELETE FROM source_document_profiles");
  publishKnowledgeCues(db, batch);
  expect(status()).toEqual({ status: "gated", due: 9000 });
});

function seek(db: ReturnType<typeof scene>["db"], excluded: string[] = []) {
  return selectLaterEvidence(db, {
    excluded,
    tasks: false,
    originals: [{ id: "request", revision: readKnowledgeSourceRevision(db, "request")! }],
  });
}
it("can offer both originals to an existing reader without declaring the answer stale", () => {
  const { db, ask, status, match } = scene(changedTerms);
  const before = status();
  expect(seek(db)).toEqual({
    parent: "request",
    id: "status",
    revision: readKnowledgeSourceRevision(db, "status"),
    parentRevision: readKnowledgeSourceRevision(db, "request"),
  });
  expect(status()).toEqual(before);
  expect(seek(db, ["messages"])).toBeUndefined();
  expect(seek(db, ["papers:test"])).toBeUndefined();
  ask();
  expect(match()).toEqual([]);
  expect(prepareKnowledgeCues(db).some((u) => u.replies)).toBe(false);
  expect(status()).toEqual(before);
});
it.each([
  { title: "Optics permit NX-0842" },
  { title: "Optics permit NX-0841 audit ZR-0892" },
  { title: "Optics receipt NX-0841" },
  { request: "Optics permit NX-0841 ZR-0892" },
  { at: "2026-05-25" },
  { at: "unknown" },
  { body: "" },
  { body: "Closed." },
  { body: "18:20." },
  { body: "18 kg." },
  { body: "The terms apply to permit NX-1389 instead." },
  { body: "“The terms now cover invited lectures only.”" },
  { body: "The terms now cover\ninvited lectures." },
  { body: "New terms apply " + "x".repeat(125) },
])("avoids offering ambiguous, quoted, older or literal messages, case %#", (opts) => {
  const { db } = scene({ ...changedTerms, ...opts });
  expect(seek(db)).toBeUndefined();
});
it("defers an advisory on competing records, standalone replies or stale input", () => {
  const { db, gate } = scene(changedTerms);
  const pair = seek(db)!;
  expect(pair).toBeDefined();
  expect(
    selectLaterEvidence(db, {
      excluded: [],
      tasks: false,
      originals: [{ id: "request", revision: "wrong" }],
    }),
  ).toBeUndefined();
  gate("contemporary", replyTitle, "The permit still applies to all lectures.");
  expect(seek(db)).toBeUndefined();
  db.prepare("UPDATE documents SET content_hash='next' WHERE id='status'").run();
  expect(laterEvidenceCurrent(db, pair, [], false)).toBe(false);
});
it("checks only the same recent window and never reads an unbounded list", () => {
  const { db, gate } = scene(changedTerms);
  for (let i = 0; i < 32; i++) gate("z" + i, "Another letter", "Other terms.");
  expect(seek(db)).toBeUndefined();
});

it("fits one reference request after other instructions and gives no read or write credit", () => {
  const { db } = scene(changedTerms);
  const pair = seek(db)!;
  const source = {
    id: "request",
    title: "Optics permit NX0841",
    content: changedTerms.fact,
    contentHash: "one",
    sourceRevision: pair.parentRevision,
    sourceCreatedAt: null,
    sourceUpdatedAt: null,
  };
  const item = {
    source,
    id: "source:request",
    pendingClaimIds: [],
    inputVersions: { "source:request": pair.parentRevision },
    inputFingerprint: "test",
    depth: 0,
  };
  const packet = { batchId: "a", done: false, items: [item], nextAction: "Read the original." };
  const bytes = (data: unknown) =>
    JSON.stringify({ kind: "structured", resultType: "knowledge_next_frontier", data }).length;
  const shown = withLaterEvidence(packet, pair, 10000);
  expect(shown).toMatchObject({
    nextAction: packet.nextAction,
    items: [
      {
        ...item,
        possibleUpdate: { ref: ["source:request", "source:status"] },
      },
    ],
  });
  expect(bytes(shown) - bytes(packet)).toBeLessThan(320);
  expect(withLaterEvidence(packet, pair, bytes(shown) - 1)).toBe(packet);
  expect(withLaterEvidence(packet, pair, bytes(shown))).toEqual(shown);
  expect(withLaterEvidence(packet, { ...pair, parentRevision: "older" }, 10000)).toBe(packet);
  const together = { ...packet, items: [item, { ...item, source: { ...source, id: "status" } }] };
  expect(withLaterEvidence(together, pair, 10000)).toBe(together);
  expect(
    comparisonParents([source, { ...source, id: "other", title: "Optics permit NX-0841" }]),
  ).toEqual([]);
  expect(comparisonParents([source, { ...source, id: "other", title: "Hello" }])).toEqual([
    { id: "request", revision: pair.parentRevision },
  ]);
});

it.each(["reply", "due", "regraded"] as const)(
  "does not disclose a stale suggestion when the message changes state (%s)",
  (mode) => {
    const { db } = scene(changedTerms);
    const pair = seek(db)!;
    expect(pair).toBeDefined();
    if (mode === "reply")
      db.exec(`INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,created_at)
  VALUES('status','replies-to','different','different','2026-05-28')`);
    else if (mode === "due")
      db.exec("UPDATE knowledge_discovery_coverage SET reconsider_at=0 WHERE subject_id='status'");
    else
      db.exec(
        "UPDATE knowledge_discovery_coverage SET policy_version='old' WHERE subject_id='status'",
      );
    expect(laterEvidenceCurrent(db, pair, [], false)).toBe(false);
  },
);
