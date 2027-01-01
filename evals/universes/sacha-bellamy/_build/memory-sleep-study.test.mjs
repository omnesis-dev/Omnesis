// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { hash } from "../../../brain-life/packet-study.mts";
import { prepareSemanticCache, readSemanticVectors } from "../../../brain-life/semantic.mts";
import { author, indexLeads } from "../../../brain-life/sleep/author.mts";
import { families, nights, mornings, version } from "../../../brain-life/sleep/chronicle.mts";
import { request, text } from "../../../brain-life/sleep/catalog.mts";
import { nightPlan } from "../../../brain-life/sleep/writer.mts";
import { morningPlan, dayPlan } from "../../../brain-life/sleep/study.mts";
import { score } from "../../../brain-life/sleep/score.mts";
import { reader } from "../../../brain-life/sleep/reader.mts";
import { rank, deliver, openingSize } from "../../../brain-life/sleep/rank.mts";
import { reference } from "../../../brain-life/sleep-world/gold.mts";
import { submission } from "../../../brain-life/sleep/evidence.mts";
import { run } from "../../../brain-life/sleep-run.mts";

const jan = "2030-01-03T10:00:00Z",
  feb = "2030-02-03T11:00:00Z",
  mar = "2030-03-07T12:00:00Z";
const row = (id, content, updated = jan) => ({
  id,
  title: "Survey",
  created: updated,
  updated,
  content,
});
const scene = (at, upserts, removes = []) => ({ at, upserts, removes });
const source = row("r", "I'm keeping the amber ticket.");
const alternate = row("r", "I'm keeping the blue ticket.");
const sibling = row("s", "The pin is in the envelope.");
const offer = row("o", "Future offer: hills or rivers?", mar);
const plot = (id, item = source, change = scene(feb, [])) => ({
  id,
  stages: [scene(jan, [item, sibling]), change, scene(mar, [offer])],
});
const lead = {
  row: 1,
  anchor: "ticket",
  trigger: "Hint A",
  alternative: "Hint B",
  exception: "Hint C",
};
function logged(batches) {
  return batches.map(({ id }) => ({ id, reserved: true, output: { leads: [lead] } }));
}

it("shares identical nights without disclosing a later removal, competing timeline or the offer", () => {
  const x = plot("first"),
    y = plot("next", source, scene(feb, [], ["s"]));
  const batches = nights([x, y]);
  expect(batches).toHaveLength(1);
  const packet = author(batches[0]);
  expect(packet.input).not.toMatch(/first|next|Future offer|2030-02/);
  expect(packet.validate({ leads: [lead] }).leads).toHaveLength(1);
  for (const entries of [
    [lead, lead],
    [{ ...lead, row: 2 }],
    [{ ...lead, anchor: " " }],
    [{ ...lead, row: 3 }],
  ])
    expect(() => packet.validate({ leads: entries })).toThrow();
  const lookup = indexLeads(batches, logged(batches));
  const [a, b] = mornings([x, y]);
  expect(a.catalog.size).toBe(2);
  expect(b.current.map((r) => r.id)).toEqual(["o", "r"]);
  expect(b.catalog.size).toBe(0);
  expect(lookup(batches[0].id, source, jan)).toBeUndefined();
  expect(lookup(batches[0].id, alternate, mar)).toBeUndefined();
  const decorated = request(a, "Which?", "Which? cite", lookup);
  expect(decorated.history.find((h) => h.row.id === "r").lead).toEqual(lead);
  const packet2 = reader(
    "case",
    decorated.reader,
    decorated.history.map((c) => c.row),
    decorated.at,
  );
  expect(packet2.input).not.toMatch(/Hint [ABC]|trigger|lead|anchor/);
  expect(packet2.input).toContain("amber ticket");
  expect(request(b, "Which?", "Which? cite", lookup).history[0].lead).toBeUndefined();
});

it("separates twins and does not keep sibling cues after an edit", () => {
  const a = plot("1"),
    b = plot("2", alternate);
  const batches = nights([a, b]);
  expect(batches).toHaveLength(2);
  const [left, right] = mornings([a, b]);
  expect(left.catalog.get(version(sibling))).not.toEqual(right.catalog.get(version(sibling)));
  const edited = plot("3", source, scene(feb, [{ ...source, content: "Loaned.", updated: feb }]));
  const view = mornings([a, edited])[1];
  expect(view.catalog.has(version(source))).toBe(false);
  expect(view.catalog.has(version(sibling))).toBe(false);
  expect(view.current.find((r) => r.id === "r").content).toBe("Loaned.");
  expect(() => families([a])).toThrow();
  expect(() => families([a, b, edited])).toThrow();
  expect(() => indexLeads(batches, logged(batches).reverse())).toThrow();
  expect(() =>
    indexLeads(batches, [...logged(batches).slice(0, 1), { id: batches[1].id, reserved: false }]),
  ).toThrow();
  expect(() => nights([{ id: "x", stages: [scene(jan, [offer]), scene(mar, [offer])] }])).toThrow();
});

it("uses normalized local vectors and rejects missing, duplicated or conflicting entries", async () => {
  const root = mkdtempSync(join(tmpdir(), "sleep-query-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const docs = [{ id: "d", title: "", channel: "timeline", body: "sleeve" }];
  const encode = async (s) => s.map(() => Array.from({ length: 1024 }, (_, i) => (i ? 0 : 9)));
  await prepareSemanticCache(root, docs, ["box"], encode);
  const { docs: map, requests, stamp } = readSemanticVectors(root, docs, ["box"]);
  expect(map.get("d")[0]).toBe(1);
  expect(requests.get("box")[0]).toBe(1);
  expect(readSemanticVectors(root, docs, ["box"]).stamp).toEqual(stamp);
  expect(() => readSemanticVectors(root, docs, ["other"])).toThrow();
  expect(() => readSemanticVectors(root, [...docs, ...docs], [])).toThrow();
});

it("exercises a mixed fictional life with scripted notes, local scores, final packets and missed attempts", () => {
  const write = nightPlan("dev");
  const data = morningPlan(
    "dev",
    write.packets.map(({ id }) => ({ id, reserved: true, output: { leads: [] } })),
  );
  const { docs, queries } = data.entries;
  const unit = () => new Float32Array([1]);
  const vectors = {
    docs: new Map(docs.map((d) => [d.id, unit()])),
    requests: new Map(queries.map((q) => [q, unit()])),
    stamp: "scripted",
  };
  const day = dayPlan(data, vectors, "prior");
  const n = data.requests.length;
  expect(n).toBeGreaterThanOrEqual(24);
  expect(day.plan.packets.length).toBeLessThan(n * 3);
  expect(new Set(day.plan.packets.map((p) => hash(p.input))).size).toBe(day.plan.packets.length);
  expect(() => score("holdout", data, day)).toThrow();
  const answers = day.plan.packets.map((p) => ({
    id: p.id,
    reserved: true,
    failure: "interrupted",
  }));
  expect(() => score("dev", data, day, answers.slice(1))).toThrow();
  const result = score("dev", data, day, answers);
  expect(result.evidence[3].all).toMatchObject({ complete: n, both: n / 2 });
  expect(result.evidence[3].hybrid.opened).toBeLessThanOrEqual(n * 5);
  expect(result.zeroLookup).toMatchObject({ found: 32, needed: 116, complete: 0, both: 0 });
  expect(result.capacity[3]).toEqual({ complete: 30, both: 15 });
  expect(result.capacity[openingSize]).toEqual({ complete: n, both: n / 2 });
  expect(result.evidence[openingSize].all.history).toMatchObject({
    found: 84,
    needed: 84,
    recall: 1,
  });
  expect(result.historyRequirements).toMatchObject({
    needed: 84,
    withLead: 0,
    lostToWithdrawal: 10,
  });
  expect(result.evidence[openingSize].contrast.history.opened).toBe(n * openingSize);
  expect(result.sharing).toMatchObject({
    actual: answers.length,
    logical: 3 * n,
    identicalInputs: n,
    bothObserved: 0,
  });
  expect(result.outcomes.contrast).toMatchObject({
    completed: 0,
    missing: n,
    assigned: n,
    strict: 0,
  });
  expect(result.spend.unmetered).toBe(answers.length);
  vectors.docs.clear();
  expect(() => dayPlan(data, vectors, "prior")).toThrow();
});

it("rejects live and encoding commands from CI or tests", async () => {
  for (const args of [
    ["encode", "report", "dev", "/run", "/cache"],
    ["write", "live", "dev", "/run", "/guard"],
  ]) {
    for (const env of [{ VITEST: "true" }, { CI: "true" }, { NODE_ENV: "test" }])
      await expect(run(args, env)).rejects.toThrow();
  }
});

it("indexes a past offer normally while barring its own, same-day and future cues", () => {
  const earlier = "2030-03-07T09:00:00Z",
    later = "2030-04-11T17:40:00Z";
  const previous = (id) => ({
    id,
    stages: [
      scene(jan, [row("box", "An old ticket from the fair.")]),
      scene(feb, [row("auction", "Select a ticket colour.", feb)]),
    ],
  });
  const peer = (id) => ({
    id,
    stages: [
      scene(jan, [
        row("other", "I keep my ticket."),
        row("spare", "I loaned a ticket."),
        row("link", "A ticket label."),
      ]),
      scene(
        earlier,
        [
          { ...row("other", "I put my ticket back.", earlier), created: jan },
          row("same", "A same-day ticket.", earlier),
        ],
        ["spare"],
      ),
      scene(later, [row("new", "A later ticket.", later)]),
    ],
  });
  const streams = [plot("a"), plot("b"), previous("c"), previous("d"), peer("e"), peer("f")];
  const batches = nights(streams);
  const snapshots = mornings(streams);
  const [current, , prior, , , future] = snapshots;
  const get = (clock, id) => clock.current.find((r) => r.id === id);
  const past = get(current, "auction");
  expect(current.catalog.has(version(past))).toBe(true);
  expect(prior.catalog.has(version(past))).toBe(false);
  expect(current.catalog.has(version(offer))).toBe(false);
  expect(future.catalog.has(version(offer))).toBe(true);
  expect(nights(streams, mar).every((n) => n.at.slice(0, 10) < mar.slice(0, 10))).toBe(true);
  for (const id of ["other", "same", "new", "spare"]) expect(get(current, id)).toBeUndefined();
  expect(get(current, "link")).toBeDefined();
  expect(current.withdrawn.has(version(get(current, "link")))).toBe(true);
  const onDay = batches.find((n) => n.at === earlier);
  const logs = batches.map((n) => ({
    id: n.id,
    reserved: true,
    output: {
      leads: n.rows.some((r) => r.id === "same")
        ? [{ ...lead, row: n.rows.findIndex((r) => r.id === "same") + 1 }]
        : [],
    },
  }));
  const lookup = indexLeads(batches, logs);
  const same = get(future, "same");
  expect(lookup(onDay.id, same, mar)).toBeUndefined();
  expect(lookup(onDay.id, same, later)).toMatchObject({ anchor: "ticket" });
  expect(batches.some((n) => n.at === later)).toBe(false);
});

it("binds a lead for an unchanged sibling to its actual co-arrivals", () => {
  const inputs = [plot("first"), plot("second", alternate)];
  const batches = nights(inputs);
  const lookup = indexLeads(
    batches,
    batches.map((batch) => ({
      id: batch.id,
      reserved: true,
      output: { leads: [{ ...lead, row: 2, anchor: "pin", trigger: batch.rows[0].content }] },
    })),
  );
  const [left, right] = mornings(inputs).map((m) => request(m, "Ask", "Read", lookup));
  const siblingHint = (r) => r.history.find((h) => h.row.id === "s").lead.trigger;
  expect(siblingHint(left)).toBe(source.content);
  expect(siblingHint(right)).toBe(alternate.content);
  const raw = reader(left.id, left.reader, [...left.slate, sibling], left.at);
  expect(raw.input).not.toContain(source.content);
  expect(JSON.parse(raw.input).asOf).toBe(mar);
  expect(() => reader("id", "Ask", [offer], feb)).toThrow(/choice pool/);
});

it("uses paired exceptions only in the contrast score and keeps vectors from unrelated queries out", () => {
  const rows = ["a", "b", "c"].map((id) => row(id, "A paper kite."));
  const history = rows.map((r, i) => ({ row: r, lead: { ...lead, exception: "case " + i } }));
  const req = {
    id: "trial",
    at: mar,
    question: "Choice?",
    context: "Choice? Dinner",
    slate: [offer],
    history,
  };
  const high = new Float32Array([1, 0]),
    mid = new Float32Array([0, 1]),
    low = new Float32Array([-1, 0]);
  const vectors = {
    requests: new Map([
      [req.question, high],
      [req.context, high],
    ]),
    docs: new Map([
      [hash(text(rows[0])), mid],
      [hash(lead.trigger), high],
      [hash(lead.alternative), high],
      [hash("case 0"), high],
      [hash("case 1"), low],
      [hash("case 2"), mid],
    ]),
  };
  const result = rank(req, vectors);
  expect(result.hybrid).toEqual(rows);
  expect(result.positive).toEqual(rows);
  expect(result.contrast[0]).toBe(rows[1]);
  expect(result.rotated[0]).toBe(rows[0]);
  vectors.docs.set(hash("future"), high);
  vectors.requests.set("Other request", low);
  expect(rank(req, vectors)).toEqual(result);
  const plain = rank({ ...req, history: rows.map((row) => ({ row })) }, vectors);
  expect(plain.contrast).toEqual(plain.hybrid);
  expect(() => deliver(req, result, "hybrid", 0)).toThrow(/opening size/);
  expect(() => deliver(req, result, "all", 0)).toThrow(/opening size/);
  expect(() => deliver(req, result, "contrast", 9)).toThrow(/opening size/);
});

it("checks the receipt mapping even when a distractor was delivered but not cited", () => {
  const own = new Set(["r", "o"]);
  const rows = [source, sibling, offer];
  const answer = {
    answer: "UNKNOWN",
    citations: [
      { record: 2, quote: "pin" },
      { record: 8, quote: "missing" },
    ],
  };
  expect(submission(rows, own, answer)).toEqual({
    answer: "UNKNOWN",
    reads: [source, offer],
    citations: [
      { id: "s", quote: "pin" },
      { id: "outside", quote: "missing" },
    ],
  });
});

it("reconstructs blinded record numbers, keeps actual spend distinct and rejects contaminated deliveries", () => {
  const write = nightPlan("dev");
  const data = morningPlan(
    "dev",
    write.packets.map(({ id }) => ({ id, reserved: true, output: { leads: [] } })),
  );
  const unit = new Float32Array([1]);
  const day = dayPlan(
    data,
    {
      docs: new Map(data.entries.docs.map((d) => [d.id, unit])),
      requests: new Map(data.entries.queries.map((q) => [q, unit])),
      stamp: "fixed",
    },
    "fixed",
  );
  const responses = new Map();
  for (const [i, req] of data.requests.entries()) {
    const rows = deliver(req, day.orders[i], "all");
    const { answer, citations } = reference("dev", req.id);
    const key = day.ids[i].get("all");
    const packet = day.plan.packets.find((p) => p.id === key);
    const input = JSON.parse(packet.input);
    expect(input.asOf).toBe(req.at);
    expect(input.records.map((r) => r.body)).toEqual(rows.map((r) => r.content));
    responses.set(key, {
      answer,
      citations: citations.map(({ id }) => {
        const j = rows.findIndex((r) => r.id === id);
        return { record: j + 1, quote: input.records[j].body };
      }),
    });
  }
  const replies = day.plan.packets.map(({ id }) => ({
    id,
    reserved: true,
    output: responses.get(id) ?? { answer: "UNKNOWN", citations: [] },
    usage: { inputTokens: 7, cachedTokens: 2, outputTokens: 3 },
    ms: 4,
  }));
  const result = score("dev", data, day, replies);
  expect(result.outcomes.all).toMatchObject({
    strict: 32,
    bothStrict: 16,
    justifiedAbstentions: 8,
  });
  expect(result.outcomes.hybrid).toMatchObject({ strict: 0, grounded: 0 });
  expect(result.outcomes.contrast).toEqual(result.outcomes.hybrid);
  expect(result.effect.strict).toMatchObject({ gain: 0, loss: 0, pairGain: 0, pairLoss: 0 });
  expect(result.outcomes.hybrid.cost.input).toBe(32 * 9);
  expect(result.spend.input).toBe(replies.length * 9);
  expect(result.sharing.actual).toBeLessThan(result.sharing.logical);
  expect(result.evidence[openingSize].all.bytes).toBe(
    day.ids.reduce(
      (n, byMethod) =>
        n + Buffer.byteLength(day.plan.packets.find((p) => p.id === byMethod.get("all")).input),
      0,
    ),
  );
  const order = day.orders[0].contrast;
  const i = order.findIndex((row) => !data.timeline[0].own.has(row.id));
  const before = order[i];
  order[i] = { ...before, content: "Superseded edition" };
  expect(() => score("dev", data, day, replies)).toThrow(/candidate/);
  order[i] = before;
  day.ids[0].set("hybrid", day.ids[0].get("all"));
  expect(() => score("dev", data, day, replies)).toThrow(/delivery/);
});
