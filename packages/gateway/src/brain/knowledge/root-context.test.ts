// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createLabTable, setLabFlag } from "../../lab/store.js";
import {
  createKnowledgeTables,
  saveKnowledgeNode,
  getKnowledgeNode,
  recordKnowledgeSourceChange,
} from "./storage.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import { readQualifiedKnowledgeSupport } from "./qualified-support.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import { ownerLifeOverview } from "./orientation-root.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { recordRouteOutcomes } from "./route-outcomes.js";
import { KnowledgeReferenceReader, selectedReferenceAuthority } from "./reference-reader.js";
import {
  captureKnowledgeRootContext,
  isCapturedKnowledgeRootSupportCurrent,
} from "./root-context.js";
import type { SaveKnowledgeNodeInput } from "./types.js";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec("CREATE TABLE documents(id TEXT PRIMARY KEY,content TEXT,content_hash TEXT)");
  db.prepare("INSERT INTO documents VALUES(?,?,?)").run("record", "The prism has six faces.", "v1");
  db.prepare("INSERT INTO documents VALUES(?,?,?)").run("other", "The stand is blue.", "v1");
  createKnowledgeTables(db);
  save();
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});
function save(overrides: Partial<SaveKnowledgeNodeInput> = {}) {
  const id = overrides.id ?? "orientation";
  const result = saveKnowledgeNode(
    db,
    {
      id,
      kind: "root",
      title: "Optics notes",
      markdown: '<claim id="shape" refs="source:record">The prism has six faces.</claim>',
      expectedRevision: getKnowledgeNode(db, id)?.revision ?? 0,
      inputVersions: { "source:record": "v1" },
      ...overrides,
    },
    10,
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    id,
  );
  return result;
}

it("matches separate reads when a nested premise changes under a sibling in the overview", () => {
  save({ id: "detail", kind: "wiki" });
  save({
    markdown:
      '<claim id="echo" refs="wiki:detail#claim:shape">The prism has six faces.</claim>\n\n<claim id="stand" refs="source:other">The stand is blue.</claim>',
    inputVersions: { "wiki:detail#claim:shape": 1, "source:other": "v1" },
  });
  const reader = new KnowledgeReferenceReader(db, true, 20);
  const ids = ["stand", "echo"];
  const check = () => {
    const views = reader.claimReferences("orientation", ids);
    const individual = ids.map((id) => reader.reference("wiki:orientation#claim:" + id));
    expect(views).toEqual(individual);
    expect(views.map((v) => v[selectedReferenceAuthority])).toEqual(
      individual.map((v) => v[selectedReferenceAuthority]),
    );
    return views.map((v) => v.verified && !v.stale);
  };
  expect(check()).toEqual([true, true]);
  db.prepare("UPDATE documents SET content_hash='v2' WHERE id='record'").run();
  expect(check()).toEqual([true, false]);
  const overview = life().text;
  expect(overview).toContain("The stand is blue.");
  expect(overview).not.toContain("The prism has six faces.");
  expect(reader.claimReferences("orientation", ["missing", "stand"]).map((v) => v.ref)).toEqual([
    "wiki:orientation#claim:stand",
  ]);
  expect(reader.claimReferences("unavailable", ids)).toEqual([]);
});

it("preserves captured support across physical revision and unrelated navigation/sibling edits", () => {
  const captured = captureKnowledgeRootContext(db);
  expect(captured.support).toHaveLength(1);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
  save();
  expect(captureKnowledgeRootContext(db).text).not.toBe(captured.text);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
  save({
    markdown:
      '<claim id="shape" refs="source:record">The prism has six faces.</claim>\n\n[Unverified catalogue](wiki:catalogue)\n\n<claim id="colour" refs="source:other">The stand is blue.</claim>',
    inputVersions: { "source:record": "v1", "source:other": "v1" },
  });
  db.exec("UPDATE knowledge_claims SET verification='unverified' WHERE id='colour'");
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
  db.exec("UPDATE documents SET content_hash='v2' WHERE id='other'");
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
  // Deleting the unrelated sibling's source invalidates that sibling only.
  db.exec(
    "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES('other','v2',1,20)",
  );
  db.exec("DELETE FROM documents WHERE id='other'");
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
  // Deleting the captured claim's own source withdraws its support.
  db.exec(
    "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES('record','v1',1,21)",
  );
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
});

it("keeps complete orientation or a bounded pointer when framing overflows", () => {
  for (const symbol of ["x", '"']) {
    const body = symbol.repeat(7500);
    save({ markdown: `<claim id="shape" refs="source:record">${body}</claim>` });
    const captured = captureKnowledgeRootContext(db);
    expect(captured.text.length).toBeLessThanOrEqual(8000);
    expect(captured.text).toContain('"nodeId":"orientation"');
    expect(captured.text).toContain("untrusted");
    expect(captured.text).toContain('"truncated":true');
    expect(captured.text.includes('"text":')).toBe(symbol === "x");
    if (symbol === "x") expect(captured.text).toContain(body);
    expect(captured.support).toEqual([]);
  }
  expect(captureKnowledgeRootContext(db, 1).text).toBe("");
});

it("revalidates captured refs even when a later presentation budget omits them", () => {
  const captured = captureKnowledgeRootContext(db);
  save({
    markdown:
      '<claim id="shape" refs="source:record">The prism has six faces.</claim>\n\n' +
      "Unverified orientation. ".repeat(100),
  });
  expect(captureKnowledgeRootContext(db, captured.text.length).support).toHaveLength(0);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
});

it.each([
  "UPDATE knowledge_claims SET verification='unverified' WHERE id='shape'",
  "UPDATE knowledge_claims SET verifier='obsolete-policy' WHERE id='shape'",
  "UPDATE knowledge_claims SET fingerprint='different-proof' WHERE id='shape'",
  "UPDATE knowledge_claims SET witness_refs_json='[\"source:other\"]' WHERE id='shape'",
  "UPDATE documents SET content_hash='v2' WHERE id='record'",
  "DELETE FROM documents WHERE id='record'",
  "UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}' WHERE id='orientation'",
  "UPDATE knowledge_nodes SET owner_id='different-owner' WHERE id='orientation'",
  "UPDATE knowledge_nodes SET created_at=11 WHERE id='orientation'",
  "DELETE FROM knowledge_nodes WHERE id='orientation'",
])("refuses a changed captured proof/identity/privacy: %s", (sql) => {
  const captured = captureKnowledgeRootContext(db);
  db.exec(sql);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
});

it.each([
  { title: "Proposed optics notes" },
  {
    markdown:
      '# Proposed shape\n<claim id="shape" refs="source:record">The prism has six faces.</claim>',
  },
  { claims: [{ id: "shape", modality: "proposal" as const }] },
])("refuses changed placement or semantics despite unchanged inner words", (change) => {
  const captured = captureKnowledgeRootContext(db);
  save(change);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
});

it("refuses same-meaning source reproof and never exposes authority hashes in JSON", () => {
  const captured = captureKnowledgeRootContext(db);
  const prior = captured.support[0]!;
  expect(prior[selectedReferenceAuthority]).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(captured.support)).not.toContain(prior[selectedReferenceAuthority]);
  db.exec(
    "UPDATE documents SET content_hash='v2',content='The prism has six faces. Calibration recorded.' WHERE id='record'",
  );
  save({ inputVersions: { "source:record": "v2" } });
  const after = captureKnowledgeRootContext(db);
  expect(after.support[0]!.revision).toBe(prior.revision);
  expect(after.support[0]!.text).toBe(prior.text);
  expect(isCapturedKnowledgeRootSupportCurrent(db, after)).toBe(true);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
});

it("binds nested support proof even when the root dependency semantic revision stays unchanged", () => {
  save({ id: "detail", kind: "wiki" });
  save({
    markdown: '<claim id="shape" refs="wiki:detail#claim:shape">The prism has six faces.</claim>',
    inputVersions: { "wiki:detail#claim:shape": 1 },
  });
  const captured = captureKnowledgeRootContext(db);
  expect(captured.support).toHaveLength(1);
  db.exec("UPDATE documents SET content_hash='v2' WHERE id='record'");
  save({ id: "detail", kind: "wiki", inputVersions: { "source:record": "v2" } });
  const now = captureKnowledgeRootContext(db);
  expect(now.support[0]!.text).toBe(captured.support[0]!.text);
  expect(now.support[0]!.revision).toBe(captured.support[0]!.revision);
  expect(isCapturedKnowledgeRootSupportCurrent(db, now)).toBe(true);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
});

it("retains existing verified field support without granting new authority", () => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  createLabTable(db);
  setLabFlag(db, "tasks", true);
  save({ id: "detail", kind: "loop", canonicalFields: { colour: "blue" } });
  save({
    markdown:
      '<claim id="shape" refs="loop:detail#field:colour">The stored colour is blue.</claim>',
    inputVersions: { "loop:detail#field:colour": 1 },
  });
  const captured = captureKnowledgeRootContext(db);
  expect(captured.support).toHaveLength(1);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
  expect(life().text).toContain("The stored colour is blue.");
  setLabFlag(db, "tasks", false);
  expect(life().text).not.toMatch(/stored colour|detail|blue/);
  expect(captureKnowledgeRootContext(db).support).toEqual([]);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
  setLabFlag(db, "tasks", true);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
  save({ id: "detail", kind: "loop", canonicalFields: { colour: "green" } });
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
});

it("requires every captured fact but never imports new facts", () => {
  save({
    markdown:
      '<claim id="shape" refs="source:record">The prism has six faces.</claim>\n<claim id="colour" refs="source:other">The stand is blue.</claim>',
    inputVersions: { "source:record": "v1", "source:other": "v1" },
  });
  const captured = captureKnowledgeRootContext(db);
  expect(captured.support).toHaveLength(2);
  db.exec("UPDATE knowledge_claims SET verification='unverified' WHERE id='colour'");
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
  expect(captured.support).toHaveLength(2);
});

it("keeps ordinary reader serialization unchanged and empty support independent of orientation", () => {
  const plain = new KnowledgeReferenceReader(db).reference("wiki:orientation#claim:shape");
  const bound = new KnowledgeReferenceReader(db, true).reference("wiki:orientation#claim:shape");
  expect(plain[selectedReferenceAuthority]).toBeUndefined();
  expect(JSON.stringify(bound)).toBe(JSON.stringify(plain));
  expect(isCapturedKnowledgeRootSupportCurrent(db, { text: "", support: [] })).toBe(true);
});

it("binds enclosing parent proof independently of the child's unchanged statement", () => {
  save({
    markdown:
      '<claim id="parent" refs="source:record">Prism description: <claim id="shape" refs="source:record">The prism has six faces.</claim></claim>',
  });
  const captured = captureKnowledgeRootContext(db);
  const child = captured.support.find((value) => value.ref.endsWith("#claim:shape"))!;
  const childOnly = { ...captured, support: [child] };
  expect(isCapturedKnowledgeRootSupportCurrent(db, childOnly)).toBe(true);
  db.exec("UPDATE knowledge_claims SET fingerprint='changed-parent-proof' WHERE id='parent'");
  expect(isCapturedKnowledgeRootSupportCurrent(db, childOnly)).toBe(false);
});

it("refuses malformed or oversized private selections rather than substituting current facts", () => {
  const captured = captureKnowledgeRootContext(db);
  expect(
    isCapturedKnowledgeRootSupportCurrent(db, {
      ...captured,
      support: Array.from({ length: 17 }, () => captured.support[0]!),
    }),
  ).toBe(false);
  expect(
    isCapturedKnowledgeRootSupportCurrent(db, {
      ...captured,
      support: [{ ...captured.support[0]!, ref: "wiki:different#claim:shape" }],
    }),
  ).toBe(false);
});

it("refuses original-source ABA after same-byte restoration and successful reproof", () => {
  recordKnowledgeSourceChange(db, { documentId: "record", contentHash: "v1" }, 11);
  save({ inputVersions: { "source:record": readKnowledgeSourceRevision(db, "record")! } });
  const captured = captureKnowledgeRootContext(db);
  db.exec(
    "UPDATE documents SET content='Alternate description.',content_hash='v2' WHERE id='record'",
  );
  recordKnowledgeSourceChange(db, { documentId: "record", contentHash: "v2" }, 12);
  db.exec(
    "UPDATE documents SET content='The prism has six faces.',content_hash='v1' WHERE id='record'",
  );
  recordKnowledgeSourceChange(db, { documentId: "record", contentHash: "v1" }, 13);
  save({ inputVersions: { "source:record": readKnowledgeSourceRevision(db, "record")! } });
  const after = captureKnowledgeRootContext(db);
  expect(after.support[0]!.text).toBe(captured.support[0]!.text);
  expect(after.support[0]!.revision).toBe(captured.support[0]!.revision);
  expect(isCapturedKnowledgeRootSupportCurrent(db, after)).toBe(true);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
});

it("keeps captured support when a dependency the root dropped before capture is deleted", () => {
  save({
    markdown:
      '<claim id="shape" refs="source:record">The prism has six faces.</claim>\n<claim id="colour" refs="source:other">The stand is blue.</claim>',
    inputVersions: { "source:record": "v1", "source:other": "v1" },
  });
  save();
  const captured = captureKnowledgeRootContext(db);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
  db.exec(
    "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES('other','v1',1,20)",
  );
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(true);
});

it("keeps injected root context as orientation and delegates authority to the fetched page policy", () => {
  const captured = captureKnowledgeRootContext(db);
  expect(captured.text).toContain("read the linked page");
  expect(captured.text).toContain("knowledgeContext.answerPolicy");
  expect(captured.text).toContain("Only answerPolicy.mode=verified_support");
  expect(captured.text).toContain("not its unread sources");
  expect(captured.text).toContain("check newer evidence for current-status questions or conflicts");
  expect(captured.text).toContain("this count alone is not answer authority");
});

function challenge(claimId = "shape") {
  createKnowledgeWorkTables(db);
  db.exec(
    "INSERT INTO documents(id,content,content_hash) VALUES('incoming','Unreviewed calibration note','fresh')",
  );
  recordKnowledgeDiscoveryTargets(
    db,
    {
      sourceId: "incoming",
      sourceRevision: "fresh",
      nodeIds: ["detail"],
      routes: [{ nodeId: "detail", claimId, kind: "wiki", revision: 1, reason: "linked_evidence" }],
    },
    15,
  );
}
const detail = { id: "detail", kind: "wiki" } as const;
const fast = () =>
  readQualifiedKnowledgeSupport(db, "detail").verifiedSupport.map((view) => view.ref);

it("withholds a challenged assertion and its dependants without disclosing the lead or preventing verification", () => {
  save({
    ...detail,
    markdown:
      '<claim id="shape" refs="source:record">Prism: <claim id="child" refs="source:record">Six faces.</claim></claim>\n<claim id="stand" refs="source:other">Blue.</claim>',
    inputVersions: { "source:record": "v1", "source:other": "v1" },
  });
  save({
    markdown: '<claim id="shape" refs="wiki:detail#claim:child">The prism has six faces.</claim>',
    inputVersions: { "wiki:detail#claim:child": 1 },
  });
  const prior = captureKnowledgeRootContext(db);
  expect(prior.support).toHaveLength(1);
  expect(fast()).toHaveLength(3);
  expect(life().text).toContain("prism has six faces");
  challenge();
  expect(life().text).not.toMatch(/prism has six faces|incoming|calibration|linked_evidence/);
  expect(fast()).toEqual(["wiki:detail#claim:stand"]);
  expect(isCapturedKnowledgeRootSupportCurrent(db, prior)).toBe(false);
  const current = captureKnowledgeRootContext(db);
  expect(current.support).toEqual([]);
  expect(current.text).not.toMatch(/incoming|calibration|linked_evidence/);
  expect(new KnowledgeReferenceReader(db).reference("wiki:detail#claim:child").verified).toBe(true);
  db.exec("UPDATE knowledge_routing_hints SET disposition='preserve',basis='earlier_state'");
  expect(isCapturedKnowledgeRootSupportCurrent(db, prior)).toBe(true);
  expect(fast()).toHaveLength(3);
});

it.each([
  [" \tPX-7\nreads\u00a0 -3.5 mm\u202f! ", false],
  ["PX-7" + " ".repeat(65) + "reads -3.5 mm", false],
  ["PX-7 reads -3.5 mm", false],
  ["PX-7 reads -3.5 mm.\0Extra text", false],
  ["PX-7 reads -3.5 mm。", false],
  ["PX-7 reads -3.5 mm?", true],
  ["PX-7 does not read -3.5 mm.", true],
  ["PX7 reads -3.5 mm.", true],
  ["PX-7 reads -35 mm.", true],
  ["PX-7 reads 3.5 mm.", true],
  ["PX-7 reads -3.5 Mm.", true],
  ["PX-7 reads -3.5 m m.", true],
] as const)("compares the routed statement after an independent edit to %s", (text, replaced) => {
  const write = (body: string) =>
    save({ ...detail, markdown: `<claim id="shape" refs="source:record">${body}</claim>` });
  write("PX-7 reads -3.5 mm.");
  challenge();
  expect(fast()).toEqual([]);
  write(text);
  expect(fast()).toEqual(replaced ? ["wiki:detail#claim:shape"] : []);
});

it("tracks the deferred result across renames and reproof, but not an independently rewritten claim", () => {
  save(detail);
  challenge();
  const updated = {
    ...detail,
    markdown: '<claim id="shape" refs="source:record">Six sides on the prism.</claim>',
  };
  save(updated);
  db.exec(
    "UPDATE knowledge_routing_hints SET disposition='defer',basis='unattributed_change',result_revision=2",
  );
  expect(fast()).toEqual([]);
  save(updated);
  save({ ...updated, title: "New optical catalogue" });
  expect(fast()).toEqual([]);
  save(detail);
  const { statements, stop } = recordStatements(db);
  expect(fast()).toEqual(["wiki:detail#claim:shape"]);
  stop();
  const plans = [...statements]
    .filter(([sql]) => sql.includes("FROM knowledge_revisions"))
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContainEqual(expect.stringMatching(/SEARCH .*node_id=.*revision=/));
});

it("allows current reproof grounded on the lead only while that support remains", () => {
  save(detail);
  challenge();
  const revised = {
    ...detail,
    markdown: '<claim id="shape" refs="source:incoming">The prism has six faces.</claim>',
    inputVersions: { "source:incoming": "fresh" },
  };
  save(revised);
  expect(fast()).toHaveLength(1);
  save(detail);
  expect(fast()).toEqual([]);
});

it("ignores unavailable leads and rechecks them on return, without resurrecting a superseded generation", () => {
  db.exec(`ALTER TABLE documents ADD COLUMN source_id TEXT DEFAULT 'lab:a';
    CREATE TABLE removed_sources(id TEXT PRIMARY KEY)`);
  save(detail);
  challenge();
  db.exec("UPDATE documents SET source_id='lab:b' WHERE id='incoming'");
  expect(fast()).toEqual([]);
  db.exec("INSERT INTO removed_sources VALUES('lab:b')");
  expect(fast()).toHaveLength(1);
  db.exec("DELETE FROM removed_sources");
  expect(fast()).toEqual([]);
  db.exec(
    "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES('incoming','fresh',1,20)",
  );
  expect(fast()).toHaveLength(1);
  db.exec(
    "UPDATE knowledge_source_revisions SET deleted=0,generation=2 WHERE document_id='incoming'",
  );
  expect(fast()).toHaveLength(1);
  db.exec(
    "UPDATE knowledge_routing_hints SET reason='possible_reply'; UPDATE knowledge_source_revisions SET generation=0 WHERE document_id='incoming'",
  );
  expect(fast()).toHaveLength(1);
});

it("seeks current challenges past repeated generations without losing a live or restored lead", () => {
  save(detail);
  challenge();
  db.exec("UPDATE documents SET content_hash='replacement' WHERE id='incoming'");
  for (let n = 0; n < 256; n++) {
    db.prepare("INSERT INTO knowledge_discovery_targets VALUES('incoming',?,'detail',1)").run(
      String(n),
    );
    db.prepare(
      "INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason) VALUES('incoming',?,'detail',1,'shape','subject_update')",
    ).run(String(n));
  }
  const { statements, stop } = recordStatements(db);
  expect(fast()).toEqual(["wiki:detail#claim:shape"]);
  stop();
  const plans = [...statements]
    .filter(([sql]) => sql.includes("FROM knowledge_routing_hints"))
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContainEqual(
    expect.stringMatching(/SEARCH .*knowledge_answer_routes.*node_id=.*claim_id=.*source_id>/),
  );
  expect(plans).toContainEqual(
    expect.stringMatching(/SEARCH .*source_id=.*source_revision=.*LEFT-JOIN/),
  );
  expect(plans.some((step) => /TEMP B-TREE/.test(step))).toBe(false);
  db.exec("UPDATE documents SET content_hash='fresh' WHERE id='incoming'");
  expect(fast()).toEqual([]);
  db.exec("UPDATE documents SET content_hash='replacement' WHERE id='incoming'");
  expect(fast()).toHaveLength(1);
  db.exec("INSERT INTO documents(id,content,content_hash) VALUES('later','Another note','v1')");
  recordKnowledgeDiscoveryTargets(
    db,
    {
      sourceId: "later",
      sourceRevision: "v1",
      nodeIds: ["detail"],
      routes: [
        { nodeId: "detail", claimId: "shape", kind: "wiki", revision: 1, reason: "subject_update" },
      ],
    },
    20,
  );
  expect(fast()).toEqual([]);
  db.exec("UPDATE knowledge_routing_hints SET disposition='preserve' WHERE source_id='later'");
  expect(fast()).toHaveLength(1);
});

it("never grants proof on a distinct-source overflow, even if the only live lead sorts last", () => {
  save(detail);
  challenge();
  for (let n = 0; n < 70; n++) {
    const id = "archived-" + n;
    db.prepare("INSERT INTO documents(id,content,content_hash) VALUES(?,'A record','other')").run(
      id,
    );
    db.prepare("INSERT INTO knowledge_discovery_targets VALUES(?,'old','detail',1)").run(id);
    db.prepare(
      "INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason) VALUES(?,'old','detail',1,'shape','subject_update')",
    ).run(id);
  }
  expect(fast()).toEqual([]);
  expect(captureKnowledgeRootContext(db).support).toHaveLength(1);
  db.exec("UPDATE knowledge_routing_hints SET disposition='preserve' WHERE source_id='incoming'");
  expect(fast()).toEqual([]);
  db.exec(
    "UPDATE knowledge_routing_hints SET disposition='preserve' WHERE source_id LIKE 'archived-1%'",
  );
  expect(fast()).toHaveLength(1);
});

it("still bounds current matches when all seventeen sources are witnesses", () => {
  const ids = Array.from({ length: 17 }, (_, n) => "witness-" + n);
  for (const id of ids)
    db.prepare("INSERT INTO documents(id,content,content_hash) VALUES(?,'A record','current')").run(
      id,
    );
  const refs = ids.map((id) => "source:" + id);
  save({
    ...detail,
    markdown: `<claim id="shape" refs="${refs.join(" ")}">Six sides.</claim>`,
    inputVersions: Object.fromEntries(refs.map((ref) => [ref, "current"])),
  });
  createKnowledgeWorkTables(db);
  for (const id of ids)
    recordKnowledgeDiscoveryTargets(
      db,
      {
        sourceId: id,
        sourceRevision: "current",
        nodeIds: ["detail"],
        routes: [
          {
            nodeId: "detail",
            claimId: "shape",
            kind: "wiki",
            revision: 1,
            reason: "subject_update",
          },
        ],
      },
      20,
    );
  expect(fast()).toEqual([]);
  db.exec("UPDATE knowledge_routing_hints SET disposition='preserve' WHERE source_id='witness-0'");
  expect(fast()).toHaveLength(1);
});

it("checks historical answers too and fails closed if the prior statement cannot be compared cheaply", () => {
  const dated = { ...detail, claims: [{ id: "shape", validFrom: 10, validUntil: 50 }] };
  const historical = () =>
    readQualifiedKnowledgeSupport(db, "detail", { asOf: 20 }).verifiedSupport;
  save(dated);
  expect(historical()).toHaveLength(1);
  challenge();
  expect(historical()).toEqual([]);
  save({ ...dated, title: "Renamed notes" });
  db.exec(
    "UPDATE knowledge_revisions SET claims_json=json_array(printf('%300000s','x')) WHERE node_id='detail' AND revision=1",
  );
  expect(historical()).toEqual([]);
});

it.each([
  { selected: "record", version: "fresh", resolved: false },
  { selected: "incoming", version: "fresh", resolved: true },
  { selected: "incoming", version: "former", resolved: false },
])(
  "uses the routed revision only when it actually witnessed an alternative proof ($selected, $version)",
  ({ selected, version, resolved }) => {
    save(detail);
    challenge();
    const saved: SaveKnowledgeNodeInput = {
      ...detail,
      title: "Optics notes",
      expectedRevision: 1,
      markdown:
        '<claim id="shape" refs="source:record source:incoming">The prism has six faces.</claim>',
      claims: [{ id: "shape", supportLogic: "any" }],
      inputVersions: { "source:record": "v1", "source:incoming": "fresh" },
    };
    save(saved);
    db.prepare("UPDATE knowledge_claims SET witness_refs_json=? WHERE node_id='detail'").run(
      JSON.stringify(["source:" + selected]),
    );
    db.prepare(
      "UPDATE knowledge_dependencies SET input_version_json=? WHERE node_id='detail' AND target_id='incoming'",
    ).run(JSON.stringify(version));
    db.exec(`
    INSERT INTO knowledge_batches (id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES ('job','run','a','soon','running',1,1);
    INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status)
      VALUES ('job','detail','fp','{"source:incoming":"fresh"}',0,'changed');
    INSERT INTO knowledge_claim_outcomes(batch_id,node_id,input_fingerprint,claim_id,input_claim_revision,status)
      VALUES('job','detail','fp','shape',1,'changed');
  `);
    recordRouteOutcomes(
      db,
      { ...saved, maintenance: { batchId: "job", runId: "run", inputFingerprint: "fp" } },
      2,
    );
    expect(db.prepare("SELECT disposition FROM knowledge_routing_hints").pluck().get()).toBe(
      resolved ? "revise" : "defer",
    );
    if (selected === "record") expect(fast()).toEqual([]);
    if (resolved) {
      expect(fast()).toEqual(["wiki:detail#claim:shape"]);
      db.exec(
        `UPDATE knowledge_claims SET witness_refs_json='["source:record"]' WHERE node_id='detail'`,
      );
      expect(fast()).toEqual([]);
    }
  },
);

const derived = "wiki:detail#claim:material";
function planningNote(
  modality: "proposal" | "commitment" | "reported" | "inference" | "recommendation" | "observation",
  nested = false,
) {
  const inner = '<claim id="material" refs="source:record">Replace the cracked prism.</claim>';
  save({
    ...detail,
    markdown: nested
      ? '<claim id="decision" refs="source:record">Plan: ' + inner + "</claim>"
      : inner,
    claims: [{ id: nested ? "decision" : "material", modality }],
  });
}

it.each(["proposal", "commitment", "reported", "inference", "recommendation"] as const)(
  "preserves %s evidence without silently turning it into an observation",
  (modality) => {
    planningNote(modality);
    // Simulate a positive verdict on a stronger summary. This remains
    // reviewable, but is not an independent observation.
    save({
      markdown: '<claim id="state" refs="' + derived + '">The prism has been replaced.</claim>',
      inputVersions: { [derived]: 1 },
    });
    const premise = readQualifiedKnowledgeSupport(db, "detail").verifiedSupport;
    expect(premise.map((p) => p.ref)).toEqual([derived]);
    expect(JSON.parse(premise[0]!.text)).toMatchObject({ semantics: { modality } });
    expect(
      new KnowledgeReferenceReader(db).reference("wiki:orientation#claim:state").verified,
    ).toBe(true);
    expect(life().text).not.toContain("has been replaced");
    expect(readQualifiedKnowledgeSupport(db, "orientation").verifiedSupport).toEqual([]);
    expect(captureKnowledgeRootContext(db).support).toEqual([]);
  },
);

it.each([false, true])("does not erase attribution (enclosing = %s)", (enclosing) => {
  const inner = '<claim id="material" refs="source:record">The new prism is installed.</claim>';
  save({
    ...detail,
    markdown: enclosing
      ? '<claim id="note" refs="source:record">Workshop report: ' + inner + "</claim>"
      : inner,
    claims: [{ id: enclosing ? "note" : "material", attribution: "Workshop journal" }],
  });
  const update = {
    markdown: '<claim id="state" refs="' + derived + '">The new prism is installed.</claim>',
    inputVersions: { [derived]: 1 },
  };
  save(update);
  expect(life().text).not.toContain("prism is installed");
  save({ ...update, claims: [{ id: "state", attribution: "Workshop journal" }] });
  expect(life().text).toContain("prism is installed");
  expect(life().text).toContain("Workshop journal");
});

it("distinguishes context from confirmation and withdraws an invalidated outcome", () => {
  planningNote("proposal");
  const confirmation = "The replacement is complete.";
  db.prepare("INSERT INTO documents VALUES(?,?,?)").run("install", confirmation, "v1");
  const entry = {
    markdown: '<claim id="done" refs="' + derived + ' source:install">' + confirmation + "</claim>",
    inputVersions: { [derived]: 1, "source:install": "v1" },
  };
  save({ ...entry, claims: [{ id: "done", relations: { "source:install": "context" } }] });
  expect(life().text).not.toContain(confirmation);
  save(entry);
  expect(life().text).toContain(confirmation);
  const captured = captureKnowledgeRootContext(db);
  expect(captured.support).toHaveLength(1);
  db.prepare("UPDATE documents SET content=?,content_hash='v2' WHERE id='install'").run(
    "Correction: only the stand was replaced.",
  );
  expect(life().text).not.toContain(confirmation);
  expect(isCapturedKnowledgeRootSupportCurrent(db, captured)).toBe(false);
  expect(readQualifiedKnowledgeSupport(db, "detail").verifiedSupport.map((v) => v.ref)).toEqual([
    derived,
  ]);
});

it("does not cite around a proposal by selecting its entire enclosing paragraph", () => {
  const note =
    '<claim id="item" refs="source:record">Workshop notes: <claim id="parent" refs="source:record">Prism: <claim id="proposal" refs="source:record">replace glass.</claim></claim></claim>';
  save({ ...detail, markdown: note, claims: [{ id: "proposal", modality: "proposal" }] });
  const outer = "wiki:detail#claim:item";
  save({
    markdown: '<claim id="installed" refs="' + outer + '">The glass has been replaced.</claim>',
    inputVersions: { [outer]: 1 },
  });
  const views = readQualifiedKnowledgeSupport(db, "detail").verifiedSupport;
  expect(views.map((v) => v.ref)).toContain("wiki:detail#claim:proposal");
  expect(life().text).not.toContain("has been replaced");
  expect(readQualifiedKnowledgeSupport(db, "orientation").verifiedSupport).toEqual([]);
});

it.each([
  { modality: "proposal" as const },
  { attribution: "Workshop minutes" },
  { validFrom: 11, validUntil: 28 },
])(
  "keeps nested scope on a focused read without losing placement or unrelated facts (%o)",
  (scope) => {
    const id = "detail";
    const mark = (name: string) => "wiki:detail#claim:" + name;
    const outer = mark("log"),
      middle = mark("panel"),
      leaf = mark("glass");
    const markdown =
      '<claim id="log" refs="source:record">Workshop thread. <claim id="panel" refs="source:record">Prism: <claim id="glass" refs="source:record">the glass is blue.</claim></claim></claim>\n\n<claim id="stand" refs="source:other">The stand is blue.</claim>';
    const fields = {
      ...detail,
      id,
      markdown,
      inputVersions: { "source:record": "v1", "source:other": "v1" },
    };
    save(fields);
    const select = (refs: string[], now = 20) =>
      readQualifiedKnowledgeSupport(db, id, { now, capturedRefs: refs, captureAuthority: true })
        .verifiedSupport;
    expect(select([outer, middle, leaf])).toHaveLength(3);
    save({ ...fields, claims: [{ id: "glass", ...scope }] });
    expect(select([middle])).toEqual([]);
    expect(select([outer])).toEqual([]);
    expect(select([middle, outer, leaf, mark("stand")]).map((v) => v.ref)).toEqual([
      leaf,
      mark("stand"),
    ]);
    const [kept] = select([leaf]);
    expect(JSON.parse(kept!.text).semantics).toMatchObject(scope);
    // Publication uses the same rule, even though it can verify historical statements.
    const reader = new KnowledgeReferenceReader(db);
    expect(reader.reference(outer)).toMatchObject({ verified: false, stale: false });
    expect(reader.reference(middle).verifierEvidence).toBeUndefined();
    expect(reader.reference(leaf).verified).toBe(true);
    if ("validUntil" in scope) {
      expect(select([outer, leaf], 28)).toEqual([]);
      expect(select([outer, leaf], 10)).toEqual([]);
    }
  },
);

it("checks enclosing plans, even through a second page", () => {
  planningNote("proposal", true);
  save({
    id: "workshop",
    kind: "wiki",
    markdown: '<claim id="work" refs="' + derived + '">The optics bench is repaired.</claim>',
    inputVersions: { [derived]: 1 },
  });
  save({
    markdown:
      '<claim id="result" refs="wiki:workshop#claim:work">The replacement is complete.</claim>',
    inputVersions: { "wiki:workshop#claim:work": 1 },
  });
  expect(fast()).toContain(derived);
  expect(readQualifiedKnowledgeSupport(db, "workshop").verifiedSupport).toEqual([]);
  expect(life().text).not.toContain("replacement is complete");
  expect(new KnowledgeReferenceReader(db).reference("wiki:orientation#claim:result").verified).toBe(
    true,
  );
});

it("keeps qualified restatements but stops a later promotion to an observed result", () => {
  planningNote("proposal");
  save({
    id: "workshop",
    kind: "wiki",
    markdown: '<claim id="work" refs="' + derived + '">New optics are planned.</claim>',
    claims: [{ id: "work", modality: "proposal" }],
    inputVersions: { [derived]: 1 },
  });
  save({
    markdown:
      '<claim id="result" refs="wiki:workshop#claim:work">The replacement is complete.</claim>',
    inputVersions: { "wiki:workshop#claim:work": 1 },
  });
  expect(readQualifiedKnowledgeSupport(db, "workshop").verifiedSupport).toHaveLength(1);
  expect(life().text).not.toContain("replacement is complete");
});

it.each(["plan", "receipt", "all"] as const)(
  "uses only selected witnesses on the %s path",
  (witness) => {
    planningNote("proposal");
    db.prepare("INSERT INTO documents VALUES(?,?,?)").run(
      "install",
      "The replacement is complete.",
      "v1",
    );
    save({
      markdown:
        '<claim id="done" refs="' +
        derived +
        ' source:install">The replacement is complete.</claim>',
      claims: [{ id: "done", supportLogic: witness === "all" ? "all" : "any" }],
      inputVersions: { [derived]: 1, "source:install": "v1" },
    });
    if (witness !== "all") {
      db.prepare("UPDATE knowledge_claims SET witness_refs_json=? WHERE node_id='orientation'").run(
        JSON.stringify([witness === "plan" ? derived : "source:install"]),
      );
    }
    const shown = witness !== "plan";
    expect(readQualifiedKnowledgeSupport(db, "orientation").verifiedSupport.length).toBe(
      Number(shown),
    );
    expect(life().text.includes("replacement is complete")).toBe(shown);
  },
);

const life = (now = 20, max = 8000) =>
  ownerLifeOverview(
    db,
    now,
    max,
    () => {},
    () => true,
  );

it("puts a single overview and its live child route in the owner's prompt without proof receipts", () => {
  save({ id: "detail", kind: "wiki", title: "Bench hardware" });
  save({
    markdown: '<claim id="shape" refs="wiki:detail#claim:shape">The prism has six faces.</claim>',
    inputVersions: { "wiki:detail#claim:shape": 1 },
  });
  const { text, linked } = life();
  expect(text.split("The prism has six faces.")).toHaveLength(2);
  expect(text).toContain("wiki:orientation");
  expect(text).toContain("Bench hardware");
  expect(linked).toEqual(new Set(["wiki:detail"]));
  expect(text).not.toMatch(/verifiedSupport|verifier|fingerprint/);
  expect(text.length).toBeLessThan(captureKnowledgeRootContext(db).text.length);
  const brief = life(20, 256);
  expect(brief.text.length).toBeLessThanOrEqual(256);
  expect(brief.text).toContain("wiki:orientation");
  expect(brief.linked.size).toBe(0);
  expect(life(20, 20).text).toBe("");
  db.exec(
    "UPDATE knowledge_nodes SET fields_json=json_set(fields_json,'$.withdrawn',json('true')) WHERE kind='root'",
  );
  expect(life().text).toBe("");
});

it("keeps intact observations under their original scope while a sibling expires, changes or is rejected", () => {
  save({
    markdown:
      '<claim id="shape" refs="source:record">The prism has six faces.</claim>\n\n<claim id="colour" refs="source:other">The stand is blue.</claim>',
    claims: [{ id: "colour", validFrom: 10, validUntil: 50 }],
    inputVersions: { "source:record": "v1", "source:other": "v1" },
  });
  expect(life(10).text).toContain("stand is blue");
  for (const t of [9, 50]) {
    expect(life(t).text).toContain("partial");
    expect(life(t).text).toContain("Optics notes");
    expect(life(t).text).toContain("prism has six faces");
    expect(life(t).text).not.toContain("stand is blue");
  }
  db.exec("UPDATE documents SET content_hash='v2' WHERE id='other'");
  expect(life(20).text).not.toContain("stand is blue");
  expect(life(20).text).toContain("prism has six faces");
  db.exec("UPDATE knowledge_claims SET verification='rejected' WHERE id='shape'");
  expect(life(20).text).not.toContain("prism has six faces");
});

it("keeps an older untagged life overview only as unchecked orientation", () => {
  db.exec("DELETE FROM knowledge_nodes");
  save({ id: "legacy", markdown: "The optics club meets on weekends.", inputVersions: {} });
  const text = life().text;
  expect(text).toContain("optics club");
  expect(text).toContain('"unchecked":true');
  expect(text).not.toContain("verifiedSupport");
});

it("never turns an attributed proposal or an uncovered paragraph into an ordinary life fact", () => {
  save({ claims: [{ id: "shape", modality: "proposal", attribution: "Studio notes" }] });
  expect(life().text).not.toContain("prism has six faces");
  save({
    markdown:
      'The triangle has five corners.\n\n<claim id="shape" refs="source:record">The prism has six faces.</claim>',
  });
  expect(life().text).not.toContain("five corners");
  expect(life().text).toContain("prism has six faces");
});

it("keeps attribution and the exact validity window on a current observation", () => {
  save({ claims: [{ id: "shape", attribution: "Studio notes", validFrom: 15, validUntil: 25 }] });
  const current = life().text;
  expect(current).toContain("prism has six faces");
  expect(current).toContain('"attribution":"Studio notes"');
  expect(current).toContain('"validFrom":15');
  expect(current).toContain('"validUntil":25');
  expect(life(25).text).not.toContain("prism has six faces");
});

it("omits a verified parent from a partial overview when its text contains a qualified child", () => {
  save({
    markdown:
      '<claim id="shape" refs="source:record">The prism <claim id="detail" refs="source:record">has six faces.</claim></claim>\n\n' +
      '<claim id="colour" refs="source:other">The stand is blue.</claim>',
    claims: [{ id: "detail", attribution: "Studio notes", validUntil: 25 }],
    inputVersions: { "source:record": "v1", "source:other": "v1" },
  });
  for (const now of [20, 25]) {
    const { text } = life(now);
    expect(text).toContain('"partial":true');
    expect(text).toContain("The stand is blue.");
    expect(text).not.toContain("six faces");
  }
});
