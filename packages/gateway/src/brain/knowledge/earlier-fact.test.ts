// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2027 Adrien Conrath

import { afterEach, beforeEach, expect, it } from "vitest";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { upsertSourceDocumentProfiles } from "../../data/repositories/SourceDocumentProfileRepository.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { KNOWLEDGE_SOURCE_ID } from "./source-meta.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { comparisonOriginals, selectEarlierFact, withEarlierFact } from "./earlier-fact.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { directKnowledgeSelectionReads } from "./selection-reads.js";
import { saveKnowledgeNode } from "./storage.js";
import type { KnowledgeFrontierView } from "./engine.js";
import type Database from "better-sqlite3";

const now = Date.parse("2026-05-02T18:00:00Z");
const title = "Glider assembly";
const fact = "The rudder for glider GL-542 uses birch veneer.";
const detail = "The canopy is translucent.";
let db: Database.Database;
beforeEach(() => {
  db = createFreshTestMemoryDatabase();
});
afterEach(() => db.close());

function document(id: string, body: string, when: number, subject = title, shared = false) {
  const at = new Date(when).toISOString();
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,
    source_created_at,source_updated_at,ingested_at,updated_at,metadata)
    VALUES(@id,'fixture',@source,@id,@subject,@body,'one',@at,@at,@at,@at,'{}')`,
  ).run({
    id,
    source: id === "new" || shared ? "fixture:post" : "fixture:bench",
    subject,
    body,
    at,
  });
  return {
    id,
    title: subject,
    content: body,
    contentHash: "one",
    sourceRevision: "one",
    sourceCreatedAt: at,
    sourceUpdatedAt: at,
  };
}
function reply(parent: string) {
  db.prepare(
    `INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,created_at)
    VALUES('new','replies-to',?,?,?,?)`,
  ).run(parent, parent, parent, new Date(now).toISOString());
}

function scene({
  body = "GL-542 rudder stock is cedar.",
  subject = "Materials",
  direct = false,
  second = detail,
} = {}) {
  document("first", fact, now - 5000, title, direct);
  document("other", second, now - 6000);
  const { node } = saveKnowledgeNode(
    db,
    {
      id: "design",
      kind: "wiki",
      title,
      expectedRevision: 0,
      markdown: `<claim id="rudder" refs="source:first">${fact}</claim>\n\n<claim id="canopy" refs="source:other">${second}</claim>`,
      inputVersions: { "source:first": "one", "source:other": "one" },
    },
    now - 3000,
  );
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='design'",
  ).run(CONTEXTUAL_VERIFIER);
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const source = document("new", body, now - 1000, subject);
  if (direct) reply("first");
  const item = {
    id: "source:new",
    source,
    inputFingerprint: "stamp",
    inputVersions: { "source:new": "one" },
    depth: 0,
    pendingClaimIds: [],
  };
  const packet: KnowledgeFrontierView = { batchId: "review", done: false, items: [item] };
  const args = { originals: comparisonOriginals(packet), excluded: [], tasks: false, now };
  const pick = () => selectEarlierFact(db, args);
  const lead = pick();
  const show = (limit = 5000, excluded: string[] = []) =>
    lead ? withEarlierFact(db, packet, lead, excluded, false, now, limit) : packet;
  return { args, pick, lead, show, packet, item };
}

it.each([
  { subject: "Materials", body: "GL-542 rudder stock is cedar." },
  { subject: "Glider assembly", body: "Cut the rudder from cedar." },
  { subject: "Stock", body: "Use cedar.", direct: true },
])(
  "offers the exact earlier statement without an editorial decision for $body",
  async (options) => {
    const { args, lead, packet, show } = scene(options);
    const changes = db.prepare("SELECT total_changes()").pluck();
    const before = changes.get();
    const selection = (
      await directKnowledgeSelectionReads(db).knowledgeFrontierComparison({ ...args, parents: [] })
    )?.lead;
    expect(selection).toEqual(lead);
    expect(selection).toMatchObject({ page: "design", revision: 1, claim: "rudder" });
    expect(JSON.stringify(selection)).not.toContain(fact);
    const data = show();
    const { compareEarlier, ...original } = data.items[0]!;
    expect(compareEarlier).toMatchObject({
      ref: "wiki:design#claim:rudder",
      topic: title,
      statement: fact,
    });
    expect(original).toEqual(packet.items[0]);
    expect(packet.items[0]).not.toHaveProperty("compareEarlier");
    const wire = JSON.stringify({
      kind: "structured",
      resultType: "knowledge_next_frontier",
      data,
    }).length;
    expect(JSON.stringify(data).length - JSON.stringify(packet).length).toBeLessThanOrEqual(720);
    expect(show(wire)).toEqual(data);
    expect(show(wire - 1)).toBe(packet);
    expect(changes.get()).toEqual(before);
  },
);

it.each([
  { body: "GL-659 rudder stock is cedar.", subject: title },
  { body: "Thread the winch cable through the pulley." },
  { body: fact },
  { body: "Use cedar.", subject: title },
  { subject: title + " GL542", body: "Use cedar for the rudder on GL710." },
  {
    subject:
      title +
      " GL542 " +
      Array.from({ length: 30 }, (_, i) => "word" + String.fromCodePoint(97 + i)).join(" "),
    body: "GL710 uses cherry.",
  },
  { subject: "Materials", body: "# Materials\n\n**Sender:** Desk\n\n---\n\nGL542 uses cedar." },
  {
    body: "GL-542 rudder stock is cedar.",
    second: "The rudder for glider GL-542 uses pine veneer.",
  },
  { body: "GL-542 " + "cedar ".repeat(210) },
  { body: "# Body\n\nGL-542 rudder stock is cedar." },
])("abstains on conflicts, ties, echoes and missing evidence %#", (options) => {
  expect(scene(options).lead).toBeUndefined();
});

it("only considers complete originals without a more precise comparison", () => {
  const { packet, item } = scene();
  for (const patch of [{ done: true }, { interrupted: true }, { heldUntil: now }])
    expect(comparisonOriginals({ ...packet, ...patch })).toEqual([]);
  for (const patch of [
    { inputVersionsOmitted: true },
    { id: "source:other" },
    { inputVersions: { "source:new": "earlier" } },
    { possibleReplies: [{ nodeId: "design", claimId: "rudder" }] },
    { source: { ...item.source, contentTruncated: true } },
    { source: { ...item.source, sourceCreatedAt: null } },
  ])
    expect(comparisonOriginals({ ...packet, items: [{ ...item, ...patch }] })).toEqual([]);
  expect(comparisonOriginals({ ...packet, items: [item, item, item] })).toHaveLength(2);
});

it.each(["lowSignal", "automatedSender", "bulkMail", "rollingAggregate"])(
  "drops %s at both stages",
  (marker) => {
    const { pick, show, packet, lead } = scene();
    expect(lead).toBeDefined();
    db.prepare("UPDATE documents SET metadata=? WHERE id='new'").run(
      JSON.stringify({ [marker]: true }),
    );
    expect(pick()).toBeUndefined();
    expect(show()).toBe(packet);
  },
);

it.each([
  "UPDATE knowledge_nodes SET revision=revision+1 WHERE id='design'",
  "UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}' WHERE id='design'",
  "UPDATE knowledge_claims SET verification='unverified' WHERE id='rudder'",
  "UPDATE documents SET content_hash='two' WHERE id='first'",
  "UPDATE documents SET source_created_at='2025-04-01' WHERE id='new'",
  "UPDATE documents SET source_updated_at='2026-05-02T17:59:59Z' WHERE id='first'",
  "UPDATE documents SET source_created_at='invalid' WHERE id='first'",
  "UPDATE documents SET content='Shorter' WHERE id='new'",
  "UPDATE knowledge_claims SET parent_id='rudder' WHERE id='canopy'",
  "UPDATE knowledge_claims SET valid_from=1 WHERE id='rudder'",
  "UPDATE documents SET title='Other' WHERE id='new'",
  "INSERT INTO knowledge_discovery_targets VALUES('new','one','design',1)",
])("rechecks delivery when state changed between selection and presentation %#", (sql) => {
  const { lead, show, packet } = scene();
  expect(lead).toBeDefined();
  db.exec(sql);
  expect(show()).toBe(packet);
});

it("omits an excluded input and a candidate no longer in the packet", () => {
  const { lead, show, packet } = scene();
  expect(lead).toBeDefined();
  for (const key of ["fixture:post", "fixture:bench", KNOWLEDGE_SOURCE_ID])
    expect(show(5000, [key])).toBe(packet);
  packet.items = [];
  expect(show()).toBe(packet);
});

it("does not fall through from a changed or ambiguous reply to a topic guess", () => {
  const { lead, pick, show, packet } = scene({ direct: true, body: "Use cedar." });
  expect(lead?.parent).toBe("first");
  reply("other");
  expect(pick()).toBeUndefined();
  expect(show()).toBe(packet);
  db.exec("DELETE FROM document_links");
  expect(show()).toBe(packet);
});

it("never selects a page in a disabled library or a parent with nested evidence", () => {
  const { pick, lead, args, show, packet, item } = scene();
  expect(lead).toBeDefined();
  expect(selectEarlierFact(db, { ...args, excluded: [KNOWLEDGE_SOURCE_ID] })).toBeUndefined();
  item.inputVersions["source:new"] = "unrelated";
  expect(show()).toBe(packet);
  db.prepare("UPDATE knowledge_claims SET parent_id='rudder' WHERE id='canopy'").run();
  expect(pick()).toBeUndefined();
});

it("respects excluded task dependencies even when the task setting is on", () => {
  const { packet, lead } = scene();
  expect(lead).toBeDefined();
  db.exec(`INSERT INTO knowledge_nodes
   SELECT 'checklist','loop','checklist',title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at
   FROM knowledge_nodes WHERE id='design';
 INSERT INTO knowledge_dependencies VALUES ('design','canopy','loop:checklist','checklist','node','context','1');`);
  expect(withEarlierFact(db, packet, lead!, [], true, now, 5000)).not.toBe(packet);
  expect(withEarlierFact(db, packet, lead!, [OPEN_LOOP_SOURCE_ID], true, now, 5000)).toBe(packet);
});

it.each([{ pending: true }, { parent: "missing" }])(
  "does not turn a draft or unresolved declaration into a standalone note %#",
  (extra) => {
    const { pick, lead, packet, show } = scene();
    expect(lead).toBeDefined();
    upsertSourceDocumentProfiles(
      db,
      [
        {
          sourceType: "fixture",
          profile: {
            documentTypes: ["message"],
            personRoles: [],
            metadataFields: [],
            messageReply: {
              documentType: "message",
              messageIdPath: "extra.stamp",
              inReplyToPath: "extra.parent",
              draftPath: "extra.pending",
            },
          },
        },
      ],
      1,
    );
    db.prepare("UPDATE documents SET metadata=? WHERE id='new'").run(
      JSON.stringify({ documentType: "message", extra: { stamp: "current", ...extra } }),
    );
    expect(pick()).toBeUndefined();
    expect(show()).toBe(packet);
  },
);

it.each(["provider_id", "stream_id"])("requires both endpoints to share %s", (field) => {
  const { pick, lead, packet, show } = scene({ direct: true });
  expect(lead?.parent).toBe("first");
  db.exec(`UPDATE documents SET ${field}='different' WHERE id='first'`);
  expect(pick()).toBeUndefined();
  expect(show()).toBe(packet);
});
