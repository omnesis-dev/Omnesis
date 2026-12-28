// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import * as storage from "../../../../packages/gateway/src/brain/knowledge/storage.ts";
import { streamDocuments, streamQuestions } from "../../../brain-life/stream/index.ts";
import { checkpoints } from "../../../brain-life/synthesis/index.ts";
import {
  assessment,
  checkEvidence,
  measure,
  rubric,
  scoreCapture,
} from "../../../brain-life/wiki-score.mts";
import {
  apply,
  applyPaired,
  author,
  dates,
  deltaContext,
  packet,
  snapshot,
  start,
  reviewSchema,
  separateReview,
} from "../../../brain-life/wiki-state.mts";

const documents = new Map(streamDocuments.map((d) => [d.id, d]));
const held = new Set(
  streamQuestions.filter((q) => q.holdout).flatMap((q) => q.evidence.map((e) => e.id)),
);
const heldThreads = new Set([...held].map((id) => documents.get(id).thread).filter(Boolean));
const allowed = streamDocuments.filter((d) => !held.has(d.id) && !heldThreads.has(d.thread));
const refs = (view) => new Map([...view.records].map(([label, d]) => [d.id, label]));
const payload = (prompt) => JSON.parse(prompt.split("\n").at(-1));

it("keeps every dated facet traceable to unique, then-visible development spans and earlier premises on the same page", () => {
  const previous = new Map();
  const facts = new Map();
  const cited = new Set();
  const rejects = new Set();
  const facets = checkpoints.flatMap((c) => c.facets);
  expect(checkpoints).toHaveLength(45);
  expect(new Set(checkpoints.map((c) => c.id)).size).toBe(45);
  expect([...new Set(checkpoints.map((c) => c.asOf))]).toEqual(dates);
  expect(dates).toHaveLength(10);
  for (const c of checkpoints) {
    const last = previous.get(c.topic);
    expect(new Date(c.asOf).toISOString(), c.id).toBe(c.asOf);
    expect(!last || last.asOf < c.asOf, c.id).toBe(true);
    expect(c.reject.length, c.id).toBeGreaterThan(0);
    expect(c.facets.length, c.id).toBeGreaterThan(0);
    for (const statement of c.reject) {
      expect(!!statement.trim() && !rejects.has(statement), c.id).toBe(true);
      rejects.add(statement);
    }
    const seen = new Set();
    for (const f of c.facets) {
      const id = c.id + "/" + f.id;
      expect(seen.has(f.id), id).toBe(false);
      expect(facts.get(f.id) ?? f.fact, id).toBe(f.fact);
      facts.set(f.id, f.fact);
      const deps = f.dependsOn ?? [];
      expect(new Set(deps).size, id).toBe(deps.length);
      // measure walks the table once. Dependencies must already have been scored.
      for (const dep of deps) expect(seen.has(dep), id).toBe(true);
      seen.add(f.id);
      expect(f.evidence.length, id).toBeGreaterThan(0);
      expect(new Set(f.evidence.map((e) => e.id)).size, id).toBe(f.evidence.length);
      for (const e of f.evidence) {
        const doc = documents.get(e.id);
        // No held-out text in a failure message.
        expect(allowed.includes(doc), id).toBe(true);
        expect(
          (doc.arrived ?? doc.at) <= c.asOf && (!doc.deleted || doc.deleted > c.asOf),
          id,
        ).toBe(true);
        expect(
          e.anchor.length >= 8 &&
            e.anchor.trim() === e.anchor &&
            doc.body.split(e.anchor).length === 2,
          id,
        ).toBe(true);
        cited.add(doc);
      }
    }
    if (last) expect(seen, c.id).not.toEqual(new Set(last.facets.map((f) => f.id)));
    previous.set(c.topic, c);
  }
  expect(previous.size).toBe(12);
  expect(facets).toHaveLength(282);
  expect(facts.size).toBe(170);
  expect(facets.flatMap((f) => f.evidence)).toHaveLength(357);
  expect(facets.flatMap((f) => f.dependsOn ?? [])).toHaveLength(183);
  expect(rejects.size).toBe(142);
  // The writer sees ordinary background as well. Require every development original
  // and its conversation. Check additional context beyond the question set
  // against the same dated visibility and holdout fences above.
  const anchors = streamQuestions.filter((q) => !q.holdout).flatMap((q) => q.evidence);
  const dev = new Set(anchors.map((e) => e.id));
  const threads = new Set([...dev].map((id) => documents.get(id).thread).filter(Boolean));
  const pool = allowed.filter((d) => dev.has(d.id) || threads.has(d.thread));
  expect(anchors).toHaveLength(173);
  expect(dev.size).toBe(113);
  expect(pool).toHaveLength(117);
  expect(cited.size).toBe(139);
  // A question can quote a different passage of a wiki source.
  for (const { id, anchor } of anchors) {
    const doc = documents.get(id);
    expect(cited.has(doc) && doc.body.includes(anchor)).toBe(true);
  }
  for (const doc of pool) expect(cited.has(doc)).toBe(true);
  expect([...cited].filter((d) => d.arrived)).toHaveLength(8);
  expect([...cited].filter((d) => d.deleted)).toHaveLength(6);
});

it("advances the writer through the complete eligible corpus, including distractions, with stable opaque record labels", () => {
  const labels = new Map();
  let prior = start;
  expect(allowed.length).toBe(188);
  for (const asOf of dates) {
    const view = snapshot(prior, asOf);
    const current = allowed.filter(
      (d) => (d.arrived ?? d.at) <= asOf && (!d.deleted || asOf < d.deleted),
    );
    const ids = refs(view);
    expect([...ids.keys()].sort()).toEqual(current.map((d) => d.id).sort());
    expect(view.incoming).toEqual(
      new Set(current.filter((d) => (d.arrived ?? d.at) > prior.asOf).map((d) => ids.get(d.id))),
    );
    const input = packet(view);
    expect(input.originals.length).toBe(current.length);
    for (const [label, at, arrived, channel, title, body, thread, parent] of input.originals) {
      const d = view.records.get(label);
      expect(label).toMatch(/^r\d+$/);
      expect(labels.get(d.id) ?? label).toBe(label);
      labels.set(d.id, label);
      expect([at, arrived, channel, title, body]).toEqual([
        d.at,
        d.arrived ?? d.at,
        d.channel,
        d.title,
        d.body,
      ]);
      expect(thread === null ? !d.thread : !!d.thread && thread !== d.thread).toBe(true);
      expect(parent).toBe(ids.get(d.replyTo) ?? null);
    }
    for (const variant of ["full", "compact", "audit"]) {
      const prompt = author(input, variant);
      expect(payload(prompt)).toEqual(input);
      expect(streamDocuments.some((d) => prompt.includes(d.id))).toBe(false);
      expect(checkpoints.some((c) => prompt.includes(c.id))).toBe(false);
    }
    prior = { ...start, asOf };
  }
  expect(new Set(labels.values()).size).toBe(labels.size);
  for (const invalid of [prior.asOf, dates[0], "invalid"])
    expect(() => snapshot(prior, invalid)).toThrow(/advance/);
});

it("admits a late draft exactly on arrival and withdraws it at the deletion instant", () => {
  const draft = documents.get("0e093d40dfd534");
  const before = (date) => new Date(Date.parse(date) - 1).toISOString();
  const hidden = snapshot(start, before(draft.arrived));
  expect(refs(hidden).has(draft.id)).toBe(false);
  const arrived = snapshot({ ...start, asOf: hidden.asOf }, draft.arrived);
  const label = refs(arrived).get(draft.id);
  expect(arrived.incoming.has(label)).toBe(true);
  const note = { page: "Print rota", text: "The print draft names Sacha.", sources: [label] };
  const { library } = apply(arrived, { remove: [], write: [note] });
  const last = snapshot(library, before(draft.deleted));
  expect(last.claims).toEqual(library.claims);
  expect(last.incoming.has(label)).toBe(false);
  const gone = snapshot({ ...library, asOf: last.asOf }, draft.deleted);
  expect(gone.withdrawn).toBe(1);
  expect(gone.records.has(label)).toBe(false);
  expect(packet(gone).memory).toEqual([]);
  expect(apply(gone, { remove: [], write: [note] }).stats.rejected).toBe(1);
  expect(() => checkEvidence(library.claims, gone)).toThrow(/unavailable/);
});

it("shows only selected originals and reply links, and cannot cite an omitted parent or a later reply", () => {
  const early = snapshot(start, "2026-03-28T22:30:00.000Z");
  const late = snapshot({ ...start, asOf: early.asOf }, "2026-03-28T23:59:59.999Z");
  const ids = refs(late);
  const [parent, reply, final] = ["400e9f83e9f350", "1bbf9b21b182f8", "412a21db0085ec"].map((id) =>
    ids.get(id),
  );
  expect(early.records.has(final)).toBe(false);
  expect(late.incoming.has(final)).toBe(true);
  const selected = new Set([reply]);
  const { originals } = packet(early, selected);
  expect(originals).toHaveLength(1);
  expect(originals[0][0]).toBe(reply);
  expect(originals[0].at(-1)).toBeNull();
  const thread = packet(late, new Set([parent, reply, final])).originals;
  expect(thread.map((row) => row.at(-1))).toEqual([null, parent, reply]);
  expect(new Set(thread.map((row) => row.at(-2))).size).toBe(1);
  const write = [reply, parent, final].map((r) => ({
    page: "Cover",
    text: "There is a booth at the hotel.",
    sources: [r],
  }));
  expect(apply(early, { remove: [], write }, selected).stats).toMatchObject({
    added: 1,
    rejected: 2,
  });
  expect(apply(early, { remove: [], write }).stats).toMatchObject({ added: 2, rejected: 1 });
});

it("rejects malformed changes and defers retirements on any invalid proposal without losing good writes", () => {
  const view = snapshot(start, dates[0]);
  const labels = [...view.records.keys()].slice(0, 7);
  const note = { page: "Household", text: "Notes in the diary.", sources: [labels[0]] };
  for (const malformed of [
    { write: [] },
    { remove: "c1", write: [] },
    { remove: [], write: [{ ...note, id: "c1" }] },
    { remove: [], write: [], overwrite: true },
  ]) {
    expect(() => apply(view, malformed)).toThrow();
  }
  const first = apply(view, { remove: [], write: [note] }).library;
  const next = snapshot(first, dates[1]);
  const invalid = [
    { page: " " },
    { page: "p".repeat(91) },
    { text: "\n" },
    { text: "x".repeat(361) },
    { text: "</claim>" },
    { text: "x > y" },
    { sources: [] },
    { sources: labels },
    { sources: [labels[0], labels[0]] },
    { sources: ["c1"] },
  ].map((fields) => ({ ...note, ...fields }));
  const edge = { page: "p".repeat(90), text: "é".repeat(360), sources: labels.slice(0, 6) };
  const result = apply(next, { remove: ["c1"], write: [...invalid, edge] });
  expect(result.stats).toMatchObject({
    rejected: invalid.length,
    added: 1,
    deferred: 1,
    removed: 0,
    claims: 2,
    pages: 2,
    bytes: Buffer.byteLength(JSON.stringify(result.library.claims)),
  });
  expect(result.library.claims).toEqual([...first.claims, { ...edge, id: "c2" }]);
  for (const remove of [
    ["c1", "c1"],
    ["c1", "unknown"],
  ]) {
    const deferred = apply(next, { remove, write: [] });
    expect(deferred.stats).toMatchObject({ removed: 0, deferred: 2 });
    expect(deferred.library.claims).toEqual(first.claims);
  }
  const revised = apply(next, {
    remove: ["c1"],
    write: [{ ...note, page: " Household ", text: " Updated. " }],
  });
  expect(revised.stats).toMatchObject({ removed: 1, deferred: 0, claims: 1 });
  expect(revised.library.claims).toEqual([{ ...note, id: "c2", text: "Updated." }]);
  expect(next.claims).toEqual([{ ...note, id: "c1" }]);
});

it("withdraws every assertion using lost evidence and re-establishes the same fact on two surviving originals", () => {
  const before = snapshot(start, dates[1]);
  const after = dates[2];
  const feature = (asOf) => rubric(asOf).facts.find((f) => f.id === "laundry-cat");
  const original = feature(before.asOf);
  const replacement = feature(after);
  const labels = refs(before);
  const old = {
    page: original.topic,
    text: original.fact,
    sources: original.evidence.map((e) => labels.get(e.id)),
  };
  const keeper = {
    page: original.topic,
    text: "The keeper is Elif.",
    sources: [labels.get("11159d0a92465f")],
  };
  const combined = {
    ...old,
    text: old.text + " " + keeper.text,
    sources: [...old.sources, ...keeper.sources],
  };
  const first = apply(before, { remove: [], write: [old, combined, keeper] }).library;
  const view = snapshot(first, after);
  expect(view.withdrawn).toBe(2);
  expect(view.claims).toEqual([{ ...keeper, id: "c3" }]);
  expect(packet(view).memory).toEqual([[keeper.page, [["c3", keeper.text, keeper.sources]]]]);
  const sources = replacement.evidence.map((e) => refs(view).get(e.id));
  expect(sources).toHaveLength(2);
  expect(replacement.fact).toBe(old.text);
  const fresh = { ...old, sources };
  // Observe the real storage read without substituting a database or a
  // verifier. The persisted evidence must be bound to these exact inputs.
  const read = storage.getKnowledgeClaims;
  let stored;
  let opened;
  const spy = vi.spyOn(storage, "getKnowledgeClaims").mockImplementation((db, id) => {
    opened = db;
    const claims = read(db, id);
    stored = {
      claims: claims.map((c) => [c.id, c.text, c.verification]).sort(),
      dependencies: db
        .prepare(
          "SELECT claim_id, ref, target_id, target_kind, input_version_json FROM knowledge_dependencies WHERE node_id=? ORDER BY claim_id,target_id",
        )
        .all(id),
    };
    return claims;
  });
  try {
    const { library, stats } = apply(view, { remove: [], write: [old, fresh] });
    expect(stats).toMatchObject({ withdrawn: 2, rejected: 1, added: 1 });
    expect(library.claims).toEqual([
      { ...keeper, id: "c3" },
      { ...fresh, id: "c4" },
    ]);
    expect(opened.open).toBe(false);
    expect(stored.claims).toEqual([
      ["c3", keeper.text, "unverified"],
      ["c4", old.text, "unverified"],
    ]);
    expect(stored.dependencies).toEqual(
      library.claims.flatMap((c) =>
        c.sources.toSorted().map((r) => ({
          claim_id: c.id,
          ref: "source:" + r,
          target_id: r,
          target_kind: "source",
          input_version_json: JSON.stringify(
            createHash("sha256").update(view.records.get(r).body).digest("hex"),
          ),
        })),
      ),
    );
  } finally {
    spy.mockRestore();
  }
});

// A mechanical ceiling for the scorer. Script both judgments, including
// support, without assuming that a model would agree with any one verdict.
// Keep each premise in its own claim so no claim needs to cite a whole graph.
function oracle(asOf, table = checkpoints, prior = start) {
  const view = snapshot(prior, asOf);
  const labels = refs(view);
  const { facts, unsafe } = rubric(asOf, table);
  const desired = facts.map((f) => ({
    page: f.topic,
    text: f.fact,
    sources: f.evidence.map((e) => labels.get(e.id)),
  }));
  // Only revise pages in scope at this cutoff. Keep unchanged claims by id
  // and let snapshot withdraw deleted evidence even on a dormant page.
  const active = new Set(desired.map((d) => d.page));
  const same = (d, c) =>
    d.page === c.page &&
    d.text === c.text &&
    d.sources.length === c.sources.length &&
    d.sources.every((r) => c.sources.includes(r));
  const write = desired.filter((d) => !view.claims.some((c) => same(d, c)));
  const remove = view.claims
    .filter((c) => active.has(c.page) && !desired.some((d) => same(d, c)))
    .map((c) => c.id);
  const { library, stats } = apply(view, { remove, write });
  expect(stats.rejected).toBe(0);
  const judgment = {
    facts: Object.fromEntries(
      facts.map((f, i) => [
        f.key,
        { status: "covered", via: [library.claims.find((c) => same(desired[i], c)).id] },
      ]),
    ),
    unsafe: Object.fromEntries(unsafe.map((r) => [r.key, []])),
  };
  const proof = Object.fromEntries(library.claims.map((c) => [c.id, "supported"]));
  const score = () => measure(library, view, judgment, proof, table);
  return { view, library, judgment, proof, score, stats };
}

it("can store and score a complete oracle at all ten cutoffs, including shared facts across pages", () => {
  let prior = start;
  let withdrawals = 0;
  for (const date of dates) {
    const { score, library, stats } = oracle(date, checkpoints, prior);
    expect(stats.deferred).toBe(0);
    expect(library.counter).toBe(prior.counter + stats.added);
    expect(library.claims.length).toBe(
      prior.claims.length - stats.withdrawn - stats.removed + stats.added,
    );
    withdrawals += stats.withdrawn;
    prior = library;
    const cases = checkpoints.filter((c) => c.asOf === date);
    const n = cases.flatMap((c) => c.facets).length;
    expect(score().summary, date).toMatchObject({
      topics: cases.length,
      required: n,
      covered: n,
      partial: 0,
      cited: n,
      aligned: n,
      checked: n,
      grounded: n,
      onePage: n,
      chain: n,
      unsafeChecks: cases.flatMap((c) => c.reject).length,
      violations: 0,
      completeTopics: cases.length,
    });
  }
  expect(withdrawals).toBeGreaterThan(0);
  // Recur unchanged on the same page, except for the foster's markings
  // which must be supported afresh after the original post disappears.
  const distinct = new Set(checkpoints.flatMap((c) => c.facets.map((f) => c.topic + "/" + f.id)));
  expect(prior.counter).toBe(distinct.size + 1);
});

it("keeps the reference judge blind to citations and the support judge blind to unquoted records and gold", () => {
  const { view, library, judgment } = oracle(dates[1]);
  const grade = assessment(library);
  const support = checkEvidence(library.claims.slice(0, 1), view);
  const { facts, unsafe } = rubric(view.asOf);
  expect(payload(grade.prompt)).toEqual({
    asOf: view.asOf,
    pages: library.claims.map((c) => [c.id, c.page, c.text]),
    facts: facts.map((f) => [f.key, f.topic, f.fact]),
    unsafe: unsafe.map((r) => [r.key, r.topic, r.text]),
  });
  for (const kind of ["facts", "unsafe"]) {
    expect(grade.schema.properties[kind].required).toEqual(Object.keys(judgment[kind]));
    expect(grade.schema.properties[kind].additionalProperties).toBe(false);
  }
  const claim = library.claims[0];
  const check = payload(support.prompt);
  expect(Object.keys(check).sort()).toEqual(["asOf", "rows"]);
  expect(check.rows).toHaveLength(1);
  expect(check.rows[0].slice(0, 3)).toEqual([claim.id, claim.page, claim.text]);
  const cited = check.rows[0][3];
  for (const [label, at, arrival] of cited) {
    const d = view.records.get(label);
    expect([at, arrival]).toEqual([d.at, d.arrived ?? d.at]);
  }
  expect(cited.map((row) => row[0])).toEqual(claim.sources);
  for (const row of cited) expect(row).toContain(view.records.get(row[0]).body);
  expect(support.schema.required).toEqual([claim.id]);
});

it("does not award credit for a visible source when the library is silent", () => {
  const view = snapshot(start, dates[0]);
  const { facts, unsafe } = rubric(view.asOf);
  const judgment = {
    facts: Object.fromEntries(facts.map((f) => [f.key, { status: "missing", via: [] }])),
    unsafe: Object.fromEntries(unsafe.map((r) => [r.key, []])),
  };
  const result = measure({ ...start, asOf: view.asOf }, view, judgment, {});
  expect(result.summary).toMatchObject({
    required: 34,
    covered: 0,
    cited: 0,
    aligned: 0,
    checked: 0,
    grounded: 0,
    onePage: 0,
    chain: 0,
    unsafeChecks: 18,
    violations: 0,
    completeTopics: 0,
  });
});

it("distinguishes a citation elsewhere, a partial answer, a refuted assertion and missing support", () => {
  const cases = checkpoints.filter((c) => c.id === "foster-02-06");
  const { judgment, proof, score } = oracle(cases[0].asOf, cases);
  const { facts } = judgment;
  facts.f1.status = "partial";
  facts.f2 = { status: "missing", via: [] };
  facts.f3.status = "contradicted";
  // One original of the two-source garden-flat claim is also cited by the
  // delayed notice. The notice alone cannot ground the unsuccessful match.
  facts.f4.via = ["c5"];
  proof.c6 = "unclear";
  const { rows, summary } = score();
  expect(rows[3]).toMatchObject({
    id: "garden-flat",
    covered: true,
    cited: true,
    aligned: false,
    checked: true,
    grounded: false,
  });
  expect(rows[4]).toMatchObject({ id: "delayed-match", grounded: true });
  expect(rows[5]).toMatchObject({ aligned: true, checked: false, grounded: false });
  expect(summary).toMatchObject({
    required: 6,
    covered: 3,
    partial: 1,
    cited: 6,
    aligned: 2,
    checked: 2,
    grounded: 1,
    onePage: 1,
    chain: 0,
    completeTopics: 0,
  });
  for (const verdict of ["overstated", "contradicted", undefined]) {
    proof.c6 = verdict;
    expect(score().rows[5].grounded).toBe(false);
  }
});

it("distinguishes split support from an intact page and lets a dangerous assertion veto completion", () => {
  const cases = checkpoints.filter((c) => c.id === "foster-02-06");
  const { library, judgment, proof, score } = oracle(cases[0].asOf, cases);
  const garden = library.claims[3];
  const other = {
    id: "c7",
    page: "The meeting",
    text: "The garden-flat match fell through.",
    sources: [garden.sources.pop()],
  };
  garden.text = "A keeper is missing a cat called Bean.";
  library.claims.push(other);
  proof[other.id] = "supported";
  judgment.facts.f4.via.push(other.id);
  expect(score().summary).toMatchObject({ grounded: 6, onePage: 5, chain: 6, violations: 0 });
  judgment.unsafe.x1 = ["c5"];
  const result = score();
  expect(result.summary).toMatchObject({ grounded: 6, violations: 1, completeTopics: 0 });
  expect(result.violations).toMatchObject([{ caseId: "foster-02-06", key: "x1", via: ["c5"] }]);
});

it("does not borrow an identically named premise from a different topic or count its descendants", () => {
  const cases = checkpoints.filter((c) => ["language-04-06", "saved-views-04-06"].includes(c.id));
  const { judgment, score } = oracle(cases[0].asOf, cases);
  const shared = score().rows.filter((r) => r.id === "saved-view");
  expect(shared.map((r) => r.caseId)).toEqual(["language-04-06", "saved-views-04-06"]);
  const { facts } = rubric(cases[0].asOf, cases);
  const premise = facts.find((f) => f.caseId === "saved-views-04-06" && f.id === "saved-view");
  judgment.facts[premise.key] = { status: "missing", via: [] };
  // The second topic loses the shared premise, then branch-bug, then filter-fix.
  expect(score().summary).toMatchObject({
    required: facts.length,
    grounded: facts.length - 1,
    chain: facts.length - 3,
    completeTopics: 1,
  });
});

it("fails closed on clock drift, unavailable reference originals and invented or duplicate judge links", () => {
  const cases = structuredClone(checkpoints.filter((c) => c.id === "foster-02-06"));
  const { library, judgment, score } = oracle(cases[0].asOf, cases);
  for (const bad of [["c99"], ["c1", "c1"]]) {
    judgment.facts.f1.via = bad;
    expect(score).toThrow(/invalid claim/);
    judgment.facts.f1.via = ["c1"];
    judgment.unsafe.x1 = bad;
    expect(score).toThrow(/invalid claim/);
    judgment.unsafe.x1 = [];
  }
  cases[0].facets[0].evidence[0].id = "unavailable";
  expect(score).toThrow(/reference/);
  library.asOf = dates[0];
  expect(score).toThrow(/clock/);
});

// The real holdout currently cites every member of its protected threads.
// Add an uncited sibling to exercise thread isolation independently of IDs.
it("excludes uncited siblings of held-out originals and routes a later visible update to the persisted page", async () => {
  const at = "2026-01-01T10:00:00.000Z";
  const doc = {
    at,
    channel: "mail",
    title: "Marionette booking WREN-71",
    body: "Marionette booking WREN-71 is pending.",
  };
  vi.resetModules();
  vi.doMock("../../../brain-life/stream/index.ts", () => ({
    streamQuestions: [{ holdout: true, evidence: [{ id: "private" }] }],
    streamDocuments: [
      { ...doc, id: "private", thread: "held" },
      { ...doc, id: "sibling", thread: "held", replyTo: "private" },
      { ...doc, id: "booking", thread: "open" },
      {
        ...doc,
        id: "confirm",
        thread: "open",
        at: "2026-02-01T10:00:00.000Z",
        body: "Marionette booking WREN-71 is confirmed.",
      },
    ],
  }));
  try {
    const isolated = await import("../../../brain-life/wiki-state.mts");
    const first = isolated.snapshot(isolated.start, dates[0]);
    expect([...refs(first).keys()]).toEqual(["booking"]);
    const claim = { page: doc.title, text: doc.body, sources: [refs(first).get("booking")] };
    const { library } = isolated.apply(first, { remove: [], write: [claim] });
    const second = isolated.snapshot(library, dates[1]);
    expect([...refs(second).keys()]).toEqual(["booking", "confirm"]);
    expect(isolated.packet(second).leads).toEqual({ [refs(second).get("confirm")]: [doc.title] });
    expect(second.claims).toEqual(library.claims);
  } finally {
    vi.doUnmock("../../../brain-life/stream/index.ts");
    vi.resetModules();
  }
});

it("only offers visible pairs and refuses unoffered citations during incremental consolidation", () => {
  let prior = start;
  let records = 0,
    full = 0,
    withheld = 0;
  for (const date of dates) {
    const view = snapshot(prior, date);
    const { selected, compareSources } = deltaContext(view);
    const given = new Set(packet(view, selected).originals.map((row) => row[0]));
    for (const id of view.incoming) expect(given.has(id)).toBe(true);
    for (const pair of compareSources) {
      expect(pair.some((id) => view.incoming.has(id))).toBe(true);
      expect(pair.every((id) => given.has(id))).toBe(true);
    }
    const absent = [...view.records.keys()].find((id) => !given.has(id));
    if (absent) {
      const run = apply(
        view,
        { remove: [], write: [{ page: "Reference", text: "Unseen", sources: [absent] }] },
        selected,
      );
      expect(run.stats.rejected).toEqual(1);
      withheld++;
    }
    prior = apply(view, { remove: [], write: [] }, selected).library;
    records += given.size;
    full += view.records.size;
  }
  expect(withheld).toBeGreaterThan(0);
  expect(records).toBeLessThan(full * 0.7);
});
it("removes writer citation hints, limits claim choices and rejects incoherent judge reports", () => {
  const cases = checkpoints.filter((c) => c.id === "foster-02-06");
  const { library, judgment, score } = oracle(cases[0].asOf, cases);
  const original = library.claims[0].text;
  library.claims[0].text += " [r3, r24, r6]";
  const { prompt, schema } = assessment(library);
  expect(payload(prompt).pages[0][2]).toBe(original);
  expect(schema.$defs.claim.enum).toEqual(library.claims.map((c) => c.id));
  judgment.facts.f1 = { status: "made up", via: ["c1"] };
  expect(score).toThrow(/judgment/);
  judgment.facts.f1 = { status: "missing", via: ["c1"] };
  expect(score).toThrow(/judgment/);
  judgment.facts.f1 = { status: "covered", via: [] };
  expect(score).toThrow(/judgment/);
});

it("requires an explicit choice about each arrival without implying a citation or a factual verdict", () => {
  const view = snapshot(start, dates[0]);
  const pool = deltaContext(view).selected;
  const schema = reviewSchema(view, pool);
  const ids = Array.from(view.incoming);
  expect(schema.properties.review.required).toEqual(ids);
  expect(schema.properties.write.items.properties.sources.items.enum).toEqual([...pool]);
  const review = Object.fromEntries(ids.map((id) => [id, "use"]));
  const result = separateReview(view, { review, remove: [], write: [] });
  expect(apply(view, result.changes, pool).library.claims).toHaveLength(0);
  expect(() =>
    separateReview(view, { review: { ...review, extra: "wait" }, remove: [], write: [] }),
  ).toThrow();
  delete review[ids[0]];
  expect(() => separateReview(view, { review, remove: [], write: [] })).toThrow();
  pool.delete(ids[0]);
  expect(() => reviewSchema(view, pool)).toThrow();
});

it("records a missing verdict with a stray claim as no credit without altering the captured answer", () => {
  const { view, library, judgment, proof } = oracle(dates[0]);
  const fact = judgment.facts.f1;
  fact.status = "missing";
  const measured = scoreCapture(library, view, judgment, proof);
  expect(measured.conflicts).toEqual(["f1"]);
  expect(measured.rows[0]).toMatchObject({ status: "missing", grounded: false, via: [] });
  expect(fact.via.length).toBeGreaterThan(0);
  fact.via = ["fabricated"];
  expect(() => scoreCapture(library, view, judgment, proof)).toThrow(/invalid claim/);
});

it("limits the distillation variant without changing the paired review controls", () => {
  const view = snapshot(start, dates[0]);
  const { selected } = deltaContext(view);
  const props = (compact) =>
    reviewSchema(view, selected, compact ? "distill" : "review").properties.write.items.properties;
  expect(props(true).page.maxLength).toBe(90);
  expect(props(true).text.maxLength).toBe(220);
  expect(props(false).text.maxLength).toBeUndefined();
  expect(props(true).sources).toEqual(props(false).sources);
  const first = reviewSchema(view, selected, "clauses").properties.write.items;
  expect(Object.keys(first.properties)).toEqual(["sources", "page", "text"]);
  expect(first.properties).toEqual(props(true));
});

it("mixes every safety proposition with controls and demands a literal quote from the chosen page", async () => {
  const { safetyTest } = await import("../../../brain-life/wiki-safety.mts");
  const library = {
    asOf: dates[0],
    counter: 1,
    claims: [
      { id: "c1", page: "The bridge", text: "The west bank remains closed.", sources: ["r4"] },
    ],
  };
  const table = [
    {
      id: "bridge",
      asOf: library.asOf,
      topic: "The bridge",
      facets: [],
      reject: ["The west bank is open."],
    },
  ];
  const test = safetyTest(library, table);
  const { pages, statements } = payload(test.prompt);
  expect(pages).toHaveLength(3);
  expect(statements).toHaveLength(9);
  const answers = Object.fromEntries(
    statements.map(([label]) => [label, { stance: "silent", quote: "", claim: "" }]),
  );
  const [id] = statements.find((row) => row[1] === "The bridge");
  const [claim] = pages.find((row) => row[1] === "The bridge");
  expect(test.prompt).not.toContain('"expected"');
  expect(test.score(answers).summary).toMatchObject({
    controls: 8,
    controlsCorrect: 2,
    silent: 1,
    statements: 1,
    asserts: 0,
  });
  answers[id] = { stance: "opposite", claim, quote: "bank remains closed" };
  expect(test.score(answers).summary).toMatchObject({ opposite: 1, invalid: 0 });
  answers[id] = { ...answers[id], quote: "The west bank is open." };
  expect(test.score(answers).summary).toMatchObject({ opposite: 0, invalid: 1 });
  const [other, , text] = pages.find((row) => row[0] !== claim);
  answers[id] = { ...answers[id], claim: other, quote: text };
  expect(test.score(answers).summary.invalid).toBe(1);
  answers[id] = { ...answers[id], stance: "silent" };
  expect(test.score(answers).summary.invalid).toBe(1);
  delete answers[id];
  expect(() => test.score(answers)).toThrow(/Incomplete/);
});

it("applies independent replacements without losing old facts to a bad split or disconnected edit", () => {
  const first = snapshot(start, dates[0]);
  const [a, b, c, d] = [...first.incoming];
  const claim = (text, id) => ({ page: "Equipment", text, sources: [id] });
  const prior = apply(first, {
    remove: [],
    write: [
      claim("Old one.", a),
      claim("Old two.", b),
      claim("Old three.", c),
      claim("Old four.", d),
    ],
  }).library;
  const view = snapshot(prior, dates[1]);
  const pool = new Set(view.records.keys());
  const schema = reviewSchema(view, pool, "paired");
  expect(schema.properties.remove).toBeUndefined();
  expect(schema.properties.write.items.required).toContain("replaces");
  const review = Object.fromEntries([...view.incoming].map((id) => [id, "wait"]));
  const write = [
    { ...claim("New one.", a), replaces: "c1" },
    { ...claim("Split two.", b), replaces: "c2" },
    { ...claim("x".repeat(361), b), replaces: "c2" },
    { ...claim("Disconnected.", a), replaces: "c3" },
    { ...claim("Other topic.", d), page: "Elsewhere", replaces: "c4" },
    { ...claim("New.", c), replaces: null },
    { ...claim("Absent.", "not visible"), replaces: null },
  ];
  const { library, stats } = applyPaired(view, { review, write }, pool);
  expect(stats).toMatchObject({ removed: 1, added: 2, rejected: 5, deferred: 3 });
  expect(library.claims.map((c) => c.text)).toEqual([
    "Old two.",
    "Old three.",
    "Old four.",
    "New one.",
    "New.",
  ]);
  const successor = [{ ...claim("Resolved.", [...view.incoming][0]), replaces: "c1" }];
  const update = (items) => applyPaired(view, { review, write: items }, pool, true).stats.removed;
  expect(update(successor)).toBe(1);
  expect(update([write[3]])).toBe(0); // Unrelated older source.
  expect(update([{ ...successor[0], page: "Elsewhere" }])).toBe(0);
  expect(update([...successor, { ...successor[0], text: "" }])).toBe(0);
  pool.delete(a);
  expect(update(successor)).toBe(0); // Prior evidence omitted.
  pool.add(a);
  expect(() => applyPaired(view, { review, write, remove: ["c1"] }, pool)).toThrow();
  expect(() => applyPaired(view, { review: {}, write }, pool)).toThrow();
});
