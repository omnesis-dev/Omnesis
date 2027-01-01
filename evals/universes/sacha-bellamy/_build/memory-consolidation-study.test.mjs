// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { hash } from "../../../brain-life/packet-study.mts";
import { events } from "../../../brain-life/sleep/chronicle.mts";
import { nightPlan } from "../../../brain-life/sleep/writer.mts";
import { morningPlan, dayPlan } from "../../../brain-life/sleep/study.mts";
import { deliver } from "../../../brain-life/sleep/rank.mts";
import { packetId } from "../../../brain-life/sleep/reader.mts";
import { reference } from "../../../brain-life/sleep-world/gold.mts";
import { history } from "../../../brain-life/consolidation/timeline.mts";
import { inventory } from "../../../brain-life/consolidation/pairing.mts";
import { proposal, bind, preview } from "../../../brain-life/consolidation/proposal.mts";
import {
  answerPlan,
  readers,
  responses,
  evaluated,
} from "../../../brain-life/consolidation/reading.mts";
import { diagnose, evaluate } from "../../../brain-life/consolidation/score.mts";

const unit = () => new Float32Array([1]);
const vectors = (docs, queries = []) => ({
  docs: new Map(docs.map((d) => [d.id, unit()])),
  requests: new Map(queries.map((q) => [q, unit()])),
  stamp: "dummy",
});
const usage = { inputTokens: 10, outputTokens: 2, cachedTokens: 1 };
const logged = (id, output) => ({ id, output, reserved: true, usage });
const reply = (id) => logged(id, { answer: "UNKNOWN", citations: [] });
const origin = "fixture";
function fixture() {
  const notes = nightPlan("dev").packets.map((p) => logged(p.id, { leads: [] }));
  const prior = history(events("dev"), notes);
  const pool = inventory(prior);
  const writing = proposal(prior, vectors(pool), origin);
  const inputs = morningPlan("dev", notes);
  const v = vectors(inputs.entries.docs, inputs.entries.queries);
  const day = dayPlan(inputs, v, origin);
  const build = (bound) => readers(inputs, day, bound, v.requests, vectors(bound.docs), "new");
  return { notes, writing, inputs, day, build };
}
function scripted(packet) {
  const { pairs } = JSON.parse(packet.input);
  const links = pairs.flatMap(({ pair, earlier, later }) => {
    const a = earlier.body.slice(0, 520),
      b = later.body.slice(0, 520);
    if (a.trim().length < 12 || b.trim().length < 12) return [];
    return [
      {
        pair,
        earlier: a,
        later: b,
        kind: "combine",
        use: "Internal cue only",
        exception: "Internal exclusion only",
      },
    ];
  });
  return logged(packet.id, { links });
}

function oracle(inputs, day, i) {
  const r = inputs.requests[i];
  const rows = deliver(r, day.orders[i], "all");
  const perfect = reference("dev", r.id);
  const citations = perfect.citations.map(({ id, quote }) => ({
    record: rows.findIndex((row) => row.id === id) + 1,
    quote,
  }));
  return { answer: perfect.answer, citations };
}

it("reconstructs every development packet, deduplicates without outcomes and scores only original evidence", () => {
  const { notes, writing, inputs, day, build } = fixture();
  const links = writing.plan.packets.map(scripted);
  const study = build(bind(writing, links));
  const assignment = answerPlan(day, study, "ledger");
  expect(writing.plan.source()).toHaveLength(64);
  expect(assignment.source()).not.toEqual(answerPlan(day, study, "changed").source());
  const n = inputs.requests.length;
  const { sharing } = study;
  expect(sharing.assigned).toBe(n * evaluated.length);
  expect(sharing.fromPrior).toBeGreaterThan(0);
  expect(sharing.sharedNew + sharing.newPackets + sharing.fromPrior).toBe(sharing.assigned);
  const roster = [...day.plan.packets, ...study.packets];
  expect(new Set(roster.map(packetId)).size).toBe(roster.length);
  for (const packet of roster) {
    expect(packet.id).toBe(packetId(packet));
    expect(packet.input).not.toMatch(/Internal (cue|exclusion) only|shuffled|hypothesisIndex/);
    expect(Object.keys(JSON.parse(packet.input))).toEqual(["asOf", "question", "records"]);
  }
  const answers = new Map();
  for (const i of inputs.requests.keys())
    answers.set(day.ids[i].get("all"), oracle(inputs, day, i));
  const prior = day.plan.packets.map((p) =>
    answers.has(p.id) ? logged(p.id, answers.get(p.id)) : reply(p.id),
  );
  const fresh = study.packets.map((p) => reply(p.id));
  expect(() => responses(day, study, prior.slice(1), fresh)).toThrow();
  expect(() => responses(day, study, prior.slice().reverse(), fresh)).toThrow();
  const total = evaluate("dev", inputs, day, study, writing, notes, links, prior, fresh);
  expect(total.outcomes.all).toMatchObject({
    assigned: n,
    strict: n,
    bothStrict: n / 2,
    justifiedAbstentions: 8,
  });
  expect(total.outcomes.linked).toMatchObject({
    strict: 0,
    grounded: 0,
    correct: 8,
    unnecessaryAbstentions: n - 8,
  });
  expect(total.evidence.free).toMatchObject({ needed: 116, found: 32, complete: 0 });
  expect(total.evidence.swapped).toBeGreaterThan(0);
  expect(total.evidence.linked.total).toBe(total.evidence.shuffled.total);
  expect(total.evidence.linked).toEqual(total.evidence.eligible);
  expect(total.evidence.paired.total).toBeGreaterThanOrEqual(total.evidence.eligible.total);
  expect(total.evidence.onePairOpportunity.linked).toEqual(
    total.evidence.onePairOpportunity.eligible,
  );
  expect(total.evidence.byKind.combine).toBe(total.evidence.linked.total);
  expect(total.evidence.accepted - total.evidence.retired).toBe(total.evidence.linked.total);
  expect(total.evidence.quoted.twoWitness).toBeLessThanOrEqual(total.evidence.linked.twoWitness);
  for (const name of [
    "terms",
    "context",
    "naive",
    "sparse",
    "paired",
    "filtered",
    "linked",
    "shuffled",
    "contrast",
    "hybrid",
  ]) {
    expect(total.evidence.widths[4][name].prior.opened).toBe(n * 4);
  }
  expect(total.effects.linkedOverAll.strict.loss).toBe(n);
  expect(total.effects.linkedOverAll.strict.pairLoss).toBe(n / 2);
  expect(total.costs.pooled.extra.assigned).toBe(writing.plan.packets.length);
  expect(total.costs.logical.extra.assigned).toBeGreaterThan(writing.plan.packets.length);
  expect(JSON.stringify(total)).not.toContain(inputs.requests[0].question);
  const original = study.cases[0].ids.get("linked");
  study.cases[0].ids.set("linked", hash("unrecognized"));
  expect(() => evaluate("dev", inputs, day, study, writing, notes, links, prior, fresh)).toThrow(
    /Different decision/,
  );
  study.cases[0].ids.set("linked", original);
});

it("a veto or interruption keeps the baseline and its previously failed calls, with no retry", () => {
  const { notes, writing, inputs, day, build } = fixture();
  const links = writing.plan.packets.map((p, i) =>
    i % 2 === 0
      ? logged(p.id, { links: [] })
      : { id: p.id, reserved: true, failure: "interrupted" },
  );
  const study = build(bind(writing, links));
  expect(
    study.cases.every(
      (c) =>
        c.ids.get("linked") === c.ids.get("contrast") &&
        c.ids.get("shuffled") === c.ids.get("contrast"),
    ),
  ).toBe(true);
  const oldId = day.ids[0].get("contrast");
  expect(study.packets.some((p) => p.id === oldId)).toBe(false);
  const prior = day.plan.packets.map(({ id }) =>
    id === oldId ? { id, reserved: true, failure: "interrupted" } : reply(id),
  );
  const idx = inputs.requests.findIndex((c) => reference("dev", c.id).answer !== "UNKNOWN");
  const stopped = prior.find((r) => r.id === day.ids[idx].get("all"));
  stopped.output.citations = oracle(inputs, day, idx).citations;
  const second = (idx + 1) % inputs.requests.length;
  const other = prior.find((r) => r.id === day.ids[second].get("all"));
  const rows = deliver(inputs.requests[second], day.orders[second], "all");
  const unrelated = rows.findIndex((r) => !inputs.timeline[second].own.has(r.id));
  other.output.citations = [
    { record: unrelated + 1, quote: rows[unrelated].content },
    { record: 2, quote: "This sentence is absent from the originals." },
    { record: rows.length + 1, quote: "Outside the supplied ledger." },
  ];
  const fresh = study.packets.map(({ id }) => reply(id));
  const result = evaluate("dev", inputs, day, study, writing, notes, links, prior, fresh);
  expect(result.outcomes.linked).toEqual(result.outcomes.contrast);
  expect(result.outcomes.linked.missing).toBeGreaterThan(0);
  expect(result.outcomes.all).toMatchObject({
    falseUnknownWithProof: 1,
    falseUnknownWithCleanProof: 1,
    wrongNameWithProof: 0,
    invalid: 1,
    citationErrors: { outside: 1, nonverbatim: 1, otherStream: 1 },
  });
  expect(result.effects.linkedOverContrast.changed).toBe(0);
  expect(result.costs.breakEven.linkedVsAll.status).toBe("incomplete");
  const draft = build(preview(writing));
  expect(diagnose("dev", inputs, day, draft, true).paired).toEqual(result.evidence.paired);
  expect(() => diagnose("holdout", inputs, day, draft)).toThrow(/development/);
  day.plan.packets[0].input += " ";
  expect(() => build(bind(writing, links))).toThrow(/Changed reader/);
});
