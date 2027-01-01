// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFetchDocumentTool, serializeToolResultForModel } from "@omnesis/agent";
import { toolResultSchema } from "@omnesis/core";
import { createGatewayDocumentPort } from "../../agent/ports.js";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { parseClaimMarkup } from "./claims.js";
import { resolveKnowledgeDocumentAlias } from "./document-context.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { revalidateFocusedAuthorities } from "./qualified-support.js";
import { KnowledgeReferenceReader } from "./reference-reader.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { saveKnowledgeNode } from "./storage.js";
import { ledgerScans, recordStatements } from "./test-utils.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import type { KnowledgeClaimState } from "./types.js";

let db: ReturnType<typeof createFreshTestMemoryDatabase>;
beforeEach(() => {
  db = createFreshTestMemoryDatabase();
  document("estimate", "The barrel holds 60 litres.");
  document("tag", "Sixty litres according to the maker.");
});
afterEach(() => {
  db.close();
});

function document(id: string, text: string, source = "workshop") {
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,
    source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES(?,'fixture',?,?,?,?, 'v1','{}','2026-01-01','2026-01-01','2026-01-01','2026-01-01')`,
  ).run(id, source, id, id, text);
}

function wiki(id: string, markdown: string, claims?: KnowledgeClaimState[], expectedRevision = 0) {
  const refs = parseClaimMarkup(markdown).claims.flatMap((claim) =>
    claim.refs.map((ref) => ref.raw),
  );
  const node = saveKnowledgeNode(
    db,
    {
      id,
      title: id,
      kind: "wiki",
      expectedRevision,
      markdown,
      claims,
      inputVersions: Object.fromEntries(
        refs.map((ref) => [
          ref,
          ref.startsWith("source:") ? readKnowledgeSourceRevision(db, ref.slice(7))! : 1,
        ]),
      ),
    },
    10 + 20 * expectedRevision,
  ).node;
  // Persisted verifier state. All subsequent answer reads use production gates.
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    id,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  return resolveKnowledgeDocumentAlias(db, "wiki:" + id)!;
}

function challenge(nodeId: string, claimId = "capacity", sourceId = "later-note") {
  document(sourceId, "Recheck the barrel size before filling it.", "updates");
  recordKnowledgeDiscoveryTargets(
    db,
    {
      sourceId,
      sourceRevision: readKnowledgeSourceRevision(db, sourceId)!,
      nodeIds: [nodeId],
      routes: [{ nodeId, kind: "wiki", claimId, revision: 1, reason: "linked_evidence" }],
    },
    20,
  );
}

const capacity = '<claim id="capacity" refs="source:estimate">The barrel holds 60 litres.</claim>';
const plan =
  '<claim id="vats" refs="wiki:volume#claim:capacity">The barrel fills two vats.</claim>';
const goal = '<claim id="jugs" refs="wiki:mix#claim:vats">Set out two jugs for the glaze.</claim>';
function chain(window?: KnowledgeClaimState) {
  const leaf = wiki("volume", capacity, window ? [window] : undefined);
  const middle = wiki("mix", plan);
  wiki("packing", goal);
  return { leaf, middle };
}
function read(question = "glaze", id = "packing") {
  return createGatewayDocumentPort(db).fetch("wiki:" + id, { knowledgeFocus: { question } });
}

it("loads each page's claims once in a focused fetch and renews the proof on the next fetch", async () => {
  const end = Date.UTC(2038, 1, 1);
  chain({ id: "capacity", validUntil: end });
  const port = createGatewayDocumentPort(db);
  const fetch = () => port.fetch("wiki:packing", { knowledgeFocus: { question: "glaze" } });
  const clock = vi.spyOn(Date, "now").mockReturnValue(end - 1);
  try {
    const plain = await port.fetch("wiki:packing");
    const claims: string[] = [];
    const dependencies: string[] = [];
    const recorder = recordStatements(db, (rows) => {
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        if (row.node_id && row.witness_refs_json) claims.push(row.node_id);
        if (row.node_id && row.input_version_json) dependencies.push(row.node_id);
      }
    });
    const first = await fetch().finally(recorder.stop);
    expect(claims.sort()).toEqual(["mix", "packing", "volume"]);
    expect(dependencies.sort()).toEqual(claims);
    expect(first?.readSnapshot?.version).toBe(plain?.readSnapshot?.version);
    expect(first?.readSnapshot?.fullPageAuthorityVersion).toBeDefined();
    expect(first?.readSnapshot?.fullPageAuthorityVersion).toBe(
      plain?.readSnapshot?.fullPageAuthorityVersion,
    );
    expect(first?.readSnapshot?.focusedAuthorities?.size).toBe(1);
    expect(first?.readSnapshot?.focusedAuthorities).toEqual(
      revalidateFocusedAuthorities(db, "packing", ["wiki:packing#claim:jugs"]),
    );
    clock.mockReturnValue(end);
    const expired = await fetch();
    expect(expired?.readSnapshot?.focusedAuthorities).toBeUndefined();
    expect(expired?.document).toHaveProperty("knowledgeContext.rechecks.0.action", "check_dates");
  } finally {
    clock.mockRestore();
  }
});

it("checks later matches outside the page budget in span order and drops changed support", async () => {
  wiki(
    "packing",
    [
      '<claim id="z" refs="source:estimate">Prepare the glaze.</claim>',
      ...Array.from(
        { length: 15 },
        (_, i) => `<claim id="pot-${i}" refs="source:estimate">Dry pot ${i}.</claim>`,
      ),
      '<claim id="a" refs="source:tag">Apply the glaze.</claim>',
    ].join("\n\n"),
  );
  const first = await read();
  const refs = ["wiki:packing#claim:z", "wiki:packing#claim:a"];
  expect(first?.document).toMatchObject({
    knowledgeContext: {
      supportCoverage: { truncated: true },
      provenance: { claims: [{ id: "a" }, { id: "z" }] },
      verifiedSupport: refs.map((ref) => ({ ref })),
    },
  });
  expect([...first!.readSnapshot!.focusedAuthorities!.keys()]).toEqual(refs);
  expect(first?.readSnapshot?.focusedAuthorities).toEqual(
    revalidateFocusedAuthorities(db, "packing", refs),
  );
  db.exec("UPDATE documents SET content_hash='v2' WHERE id='tag'");
  const changed = await read();
  expect(changed?.readSnapshot?.focusedAuthorities).toBeUndefined();
  expect(changed?.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "source_checks" },
      verifiedSupport: [{ ref: refs[0] }],
    },
  });
});

it.each([{ question: "glaze" }, { question: "", claimId: "jugs" }])(
  "points at a live prerequisite through model serialization, without revealing the new record or changing maintenance proofs (%j)",
  async (knowledgeFocus) => {
    const { leaf } = chain();
    expect((await read())?.readSnapshot?.focusedAuthorities?.size).toBe(1);
    challenge("volume");
    const count = () => db.prepare("SELECT total_changes()").pluck().get();
    const before = count();
    const result = await createFetchDocumentTool({ port: createGatewayDocumentPort(db) }).invoke(
      { documentId: "wiki:packing" },
      {
        sessionId: "packing",
        messageId: "turn",
        abortSignal: new AbortController().signal,
        knowledgeFocus,
      },
    );
    const serialized = serializeToolResultForModel(toolResultSchema.parse(result));
    expect(JSON.parse(serialized)).toMatchObject({
      document: {
        knowledgeContext: {
          answerPolicy: { mode: "source_checks" },
          verifiedSupport: [],
          rechecks: [
            { documentId: leaf, claimId: "capacity", action: "check_updates", affects: ["jugs"] },
          ],
          provenance: { claims: [{ id: "jugs", verification: "unverified" }] },
          chronology: { timeline: [{ claimId: "jugs", reason: "check_updates" }] },
        },
      },
    });
    expect(serialized).not.toMatch(/later-note|Recheck the barrel|linked_evidence|witnessRefs/);
    expect((await read())?.readSnapshot?.focusedAuthorities).toBeUndefined();
    expect(new KnowledgeReferenceReader(db).reference("wiki:packing#claim:jugs").verified).toBe(
      true,
    );
    expect(count()).toBe(before);
    db.exec("UPDATE knowledge_routing_hints SET disposition='preserve',basis='earlier_state'");
    const restored = await read();
    expect(restored?.readSnapshot?.focusedAuthorities?.size).toBe(1);
    expect(JSON.stringify(restored?.document)).not.toContain("rechecks");
    db.exec(
      "UPDATE knowledge_routing_hints SET disposition='defer',basis='unattributed_change',result_revision=1",
    );
    expect(JSON.stringify((await read())?.document)).toContain("check_updates");
    db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('updates',21)");
    expect((await read())?.readSnapshot?.focusedAuthorities?.size).toBe(1);
  },
);

it("deduplicates a diamond, ranks shared dependencies, and leaves an unchosen alternative and a context link alone", async () => {
  const volume = wiki("volume", capacity);
  const certified = wiki(
    "certified",
    '<claim id="size" refs="source:tag">Maker capacity is 60 litres.</claim>',
  );
  wiki("mix", plan);
  wiki(
    "packing",
    [
      goal,
      '<claim id="tins" refs="wiki:mix#claim:vats wiki:volume#claim:capacity">Divide glaze into tins.</claim>',
      '<claim id="backup" refs="wiki:volume#claim:capacity wiki:certified#claim:size">Use 60 litres of glaze.</claim>',
      '<claim id="label" refs="source:tag wiki:volume#claim:capacity">Keep the glaze label.</claim>',
    ].join("\n\n"),
    [
      { id: "backup", supportLogic: "any" },
      { id: "label", relations: { "wiki:volume#claim:capacity": "context" } },
    ],
  );
  db.prepare("UPDATE knowledge_claims SET witness_refs_json=? WHERE id='backup'").run(
    JSON.stringify(["wiki:certified#claim:size"]),
  );
  challenge("volume");
  const first = await read();
  expect(first?.document).toMatchObject({
    knowledgeContext: {
      rechecks: [{ documentId: volume, affects: expect.arrayContaining(["jugs", "tins"]) }],
      verifiedSupport: [{ ref: "wiki:packing#claim:backup" }, { ref: "wiki:packing#claim:label" }],
    },
  });
  challenge("certified", "size", "check-tag");
  const second = await read();
  expect(second?.document).toHaveProperty("knowledgeContext.rechecks.0.affects.length", 2);
  expect(second?.document).toMatchObject({
    knowledgeContext: {
      rechecks: [
        { documentId: volume, affects: expect.arrayContaining(["jugs", "tins"]) },
        { documentId: certified, affects: ["backup"] },
      ],
      verifiedSupport: [{ ref: "wiki:packing#claim:label" }],
    },
  });
});

it("follows enclosing qualifications and keeps a direct check on the page already open", async () => {
  wiki(
    "packing",
    '<claim id="assembly" refs="source:tag">At the kiln. <claim id="inner" refs="source:estimate">Use a barrel of glaze.</claim></claim>',
  );
  challenge("packing", "assembly");
  const result = await read("kiln glaze");
  expect(result?.document).toMatchObject({
    knowledgeContext: {
      rechecks: [
        {
          claimId: "assembly",
          action: "check_updates",
          affects: expect.arrayContaining(["assembly", "inner"]),
        },
      ],
      verifiedSupport: [],
    },
  });
  expect(result?.document).not.toHaveProperty("knowledgeContext.rechecks.0.documentId");
});

it.each([{ validFrom: Date.UTC(2200, 0, 1) }, { validUntil: Date.UTC(2020, 0, 1) }])(
  "distinguishes an out-of-window premise (%j) from an update",
  async (bounds) => {
    const { leaf } = chain({ id: "capacity", ...bounds });
    const linked = await createGatewayDocumentPort(db).fetch("wiki:packing", {
      knowledgeFocus: { question: "", claimId: "jugs" },
    });
    expect(linked?.readSnapshot?.focusedAuthorities).toBeUndefined();
    expect(linked?.document).toMatchObject({
      knowledgeContext: {
        answerPolicy: { mode: "source_checks" },
        verifiedSupport: [],
        provenance: { claims: [{ id: "jugs", verification: "unverified" }] },
        rechecks: [
          { documentId: leaf, claimId: "capacity", action: "check_dates", affects: ["jugs"] },
        ],
      },
    });
    const result = await read();
    expect(result?.document).toMatchObject({
      knowledgeContext: {
        rechecks: [
          { documentId: leaf, claimId: "capacity", action: "check_dates", affects: ["jugs"] },
        ],
        chronology: { timeline: [{ claimId: "jugs", reason: "check_dates" }] },
      },
    });
    expect(result?.readSnapshot?.focusedAuthorities).toBeUndefined();
  },
);

it.each(["missing", "stale", "withdrawn"])(
  "never shortcuts through a %s intermediate page",
  async (state) => {
    const { leaf, middle } = chain();
    wiki("agenda", '<claim id="start" refs="wiki:packing#claim:jugs">Prepare glaze pots.</claim>');
    challenge("volume");
    expect(JSON.stringify((await read("glaze", "agenda"))?.document)).toContain(leaf);
    if (state === "missing") db.prepare("DELETE FROM documents WHERE id=?").run(middle);
    if (state === "stale") db.prepare("UPDATE documents SET metadata='{}' WHERE id=?").run(middle);
    if (state === "withdrawn")
      db.prepare("UPDATE knowledge_nodes SET fields_json=? WHERE id='mix'").run(
        JSON.stringify({ withdrawn: true }),
      );
    const result = await read("glaze", "agenda");
    expect(result?.readSnapshot?.focusedAuthorities).toBeUndefined();
    expect(result?.document).toMatchObject({
      knowledgeContext: { answerPolicy: { mode: "source_checks" } },
    });
    expect(JSON.stringify(result?.document)).not.toContain(leaf);
    expect(JSON.stringify(result?.document)).not.toContain("check_updates");
  },
);

it("adds no new pointer on a historical, unfocused or source-only read", async () => {
  const { leaf } = chain();
  challenge("volume");
  const port = createGatewayDocumentPort(db);
  const limited = createGatewayDocumentPort(db, undefined, { allowVerifiedAnswers: false });
  for (const hit of [
    await port.fetch("wiki:packing"),
    await port.fetch("wiki:packing", { knowledgeFocus: { question: "glaze", asOf: 30 } }),
    await limited.fetch("wiki:packing", { knowledgeFocus: { question: "glaze" } }),
  ]) {
    expect(hit?.document).toBeDefined();
    expect(hit?.document).not.toHaveProperty("knowledgeContext.rechecks");
    expect(JSON.stringify(hit?.document)).not.toContain(leaf);
  }
});

it("never mistakes a route-probe ceiling for a confirmed challenge", async () => {
  chain();
  for (let i = 0; i < 65; i++) challenge("volume", "capacity", "hint-" + i);
  const result = await read();
  expect(result?.readSnapshot?.focusedAuthorities).toBeUndefined();
  expect(result?.document).toMatchObject({
    knowledgeContext: {
      verifiedSupport: [],
      provenance: { claims: [{ verification: "unverified" }] },
    },
  });
  expect(JSON.stringify(result?.document)).not.toContain("check_updates");
});

it("can still explain a challenge after unrelated claims exhausted the ordinary page's route budget", async () => {
  wiki(
    "packing",
    [
      '<claim id="size" refs="source:estimate">Measure the barrel.</claim>',
      '<claim id="label" refs="source:tag">Keep the label.</claim>',
      '<claim id="batch" refs="source:estimate">Prepare the glaze.</claim>',
    ].join("\n\n"),
  );
  for (const claim of ["size", "label"])
    for (let i = 0; i < 65; i++) challenge("packing", claim, `hint-${claim}-${i}`);
  challenge("packing", "batch");
  const result = await read();
  expect(result?.readSnapshot?.focusedAuthorities).toBeUndefined();
  expect(result?.document).toHaveProperty("knowledgeContext.rechecks", [
    { claimId: "batch", action: "check_updates", affects: ["batch"] },
  ]);
});

it("bounds rechecks even for a wide joint proof and uses indexed lookups throughout", async () => {
  const claims = Array.from({ length: 18 }, (_, i) => ({
    id: "barrel-" + i,
    claim: "volume-" + String(i).padStart(120, "0"),
  }));
  for (const { id, claim } of claims)
    wiki(id, capacity.replace('id="capacity"', 'id="' + claim + '"'));
  const refs = claims.map(({ id, claim }) => "wiki:" + id + "#claim:" + claim);
  const id = "loads".padEnd(128, "x");
  wiki("packing", '<claim id="' + id + '" refs="' + refs.join(" ") + '">Pack the glaze.</claim>');
  for (const { id, claim } of claims) challenge(id, claim, "reconsider-" + id);
  const recorder = recordStatements(db);
  const result = await read().finally(recorder.stop);
  expect(result?.readSnapshot?.focusedAuthorities).toBeUndefined();
  expect(result?.document).toHaveProperty("knowledgeContext.rechecks.0.affects", [id]);
  const rechecks = (result!.document as { knowledgeContext: { rechecks: unknown[] } })
    .knowledgeContext.rechecks;
  expect(rechecks.length).toBeLessThan(8);
  expect(Buffer.byteLength(JSON.stringify(rechecks))).toBeLessThanOrEqual(2048);
  expect(
    ledgerScans(db, recorder.statements, [
      "knowledge_claims",
      "knowledge_dependencies",
      "knowledge_routing_hints",
      "documents",
    ]),
  ).toEqual([]);
});

it("keeps the route through a heading change and releases a genuinely replaced claim", async () => {
  wiki("packing", capacity);
  challenge("packing");
  wiki("packing", "# Trial readings\n\n" + capacity, undefined, 1);
  expect(
    db
      .prepare("SELECT meaning_revision FROM knowledge_claims WHERE node_id='packing'")
      .pluck()
      .get(),
  ).toBe(2);
  expect((await read("barrel"))?.document).toHaveProperty(
    "knowledgeContext.rechecks.0.action",
    "check_updates",
  );
  wiki(
    "packing",
    '<claim id="capacity" refs="source:tag">The maker lists a 60 litre barrel.</claim>',
    undefined,
    2,
  );
  const replaced = await read("barrel");
  expect(replaced?.document).not.toHaveProperty("knowledgeContext.rechecks");
  expect(replaced?.readSnapshot?.focusedAuthorities?.size).toBe(1);
});

it("keeps a nested report available but requires a source read for the combined paragraph", async () => {
  wiki(
    "shipment",
    '<claim id="dispatch" refs="source:estimate">Shipment WT492: <claim id="size" refs="source:tag">The barrel holds sixty litres.</claim></claim>',
    [{ id: "size", modality: "reported", attribution: "Workshop" }],
  );
  const outer = await read("WT492", "shipment");
  expect(outer?.document).toMatchObject({
    knowledgeContext: { answerPolicy: { mode: "source_checks" }, verifiedSupport: [] },
  });
  expect(outer?.readSnapshot?.focusedAuthorities).toBeUndefined();
  const inner = await read("barrel", "shipment");
  expect(inner?.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "source_checks" },
      verifiedSupport: [
        { ref: "wiki:shipment#claim:size", text: expect.stringContaining("Workshop") },
      ],
    },
  });
  expect(inner?.readSnapshot?.focusedAuthorities).toBeUndefined();
});
