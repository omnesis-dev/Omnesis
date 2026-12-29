// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { packetId } from "../../../brain-life/sleep/reader.mts";
import { associate } from "../../../brain-life/associative/walk.mts";
import { hash } from "../../../brain-life/packet-study.mts";
import { text } from "../../../brain-life/sleep/catalog.mts";
import { nightPlan } from "../../../brain-life/sleep/writer.mts";
import { morningPlan, dayPlan } from "../../../brain-life/sleep/study.mts";
import { planStudy } from "../../../brain-life/associative/study.mts";
import { report } from "../../../brain-life/associative/report.mts";

const vector = (x) => new Float32Array([x, Math.sqrt(1 - x * x)]);
const archive = (labels, signals) => {
  const history = labels.map((content, i) => ({
    row: { id: "item" + i, title: "", updated: "2031-11-01", created: "2031-11-01", content },
  }));
  const request = { history, context: "activity" };
  const docs = new Map(history.map(({ row }, i) => [hash(text(row)), vector(signals[i])]));
  const requests = new Map([[request.context, vector(1)]]);
  return { request, vectors: { docs, requests } };
};

it("recovers a distant original via a two-hop chain and loses it when the bridge is removed", () => {
  const labels = [
    "cobalt azure",
    "cobalt bramble",
    "Bramble",
    "Aster",
    "Thyme",
    "Lilac",
    "Rosemary",
    "Basil",
  ];
  const scores = [1, 0.68, 0.2, 0.44, 0.42, 0.3, -0.3, -0.5];
  const pick = (names) => {
    const { request, vectors } = archive(names, scores);
    return associate(request, vectors).orders;
  };
  const first = (rows) => rows.slice(0, 4).map((r) => r.content);
  const orders = pick(labels);
  expect(first(orders.pooled)).not.toContain("Bramble");
  expect(first(orders.one)).not.toContain("Bramble");
  expect(first(orders.two)).toContain("Bramble");
  expect(first(orders.walk)).toContain("Bramble");
  labels[1] = "Cobalt";
  expect(first(pick(labels).walk)).not.toContain("Bramble");
});

it("uses a bound cue only for routing, reports the compact payload and rejects missing inputs", () => {
  const { request, vectors } = archive(["Indigo", "Vervain"], [0, 0.3]);
  const cue = {
    row: 1,
    anchor: "Indigo",
    trigger: "Cue",
    alternative: "Hint",
    exception: "Caution",
  };
  request.history[0].lead = cue;
  for (const s of [cue.trigger, cue.alternative, cue.exception])
    vectors.docs.set(hash(s), vector(1));
  const { orders, bytes } = associate(request, vectors);
  expect(orders.scene[0].content).toBe("Vervain");
  expect(orders.pooled[0]).toEqual(request.history[0].row);
  expect(orders.walk).toEqual(orders.pooled);
  expect(bytes).toEqual({ original: 40, pooled: 12, graph: 80 });
  expect(() =>
    associate({ ...request, history: [...request.history, request.history[0]] }, vectors),
  ).toThrow(/Duplicate/);
  vectors.docs.delete(hash("Cue"));
  expect(() => associate(request, vectors)).toThrow(/vector/);
  request.history[0].row.content = "Replacement";
  expect(() => associate(request, vectors)).toThrow(/Detached/);
});

it("ignores popularity without a scene signal and permits an empty prefix", () => {
  const { request, vectors } = archive(["Coriander", "Oak", "oak fir", "Fir"], [0, 0, 0, 0]);
  const ranked = associate(request, vectors);
  expect(ranked.orders.walk).toEqual(request.history.map((h) => h.row));
  expect(associate({ ...request, history: [] }, vectors).orders.walk).toEqual([]);
});

it("plans the whole development day before grading, reuses identical packets and counts missing receipts", () => {
  const notes = nightPlan("dev").packets.map((p) => ({
    id: p.id,
    output: { leads: [] },
    reserved: true,
  }));
  const data = morningPlan("dev", notes);
  const vectors = {
    docs: new Map(
      data.entries.docs.map((d) => [d.id, vector(parseInt(d.id.slice(0, 2), 16) / 128 - 1)]),
    ),
    requests: new Map(data.entries.queries.map((q) => [q, vector(1)])),
    stamp: "script",
  };
  const day = dayPlan(data, vectors, "scripted");
  const study = planStudy(data, day, vectors);
  const empty = ({ id }) => ({
    id,
    reserved: true,
    output: { answer: "UNKNOWN", citations: [] },
    usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 },
  });
  const prior = day.plan.packets.map(empty);
  const fresh = study.plan.packets.map(empty);
  const roster = [...day.plan.packets, ...study.plan.packets];
  expect(new Set(roster.map(packetId)).size).toBe(roster.length);
  expect(study.plan.packets.length).toBeGreaterThan(0);
  for (const packet of study.plan.packets) {
    expect(packetId(packet)).toBe(packet.id);
    const body = JSON.parse(packet.input);
    expect(Object.keys(body)).toEqual(["asOf", "question", "records"]);
    expect(body.records.length).toBeLessThanOrEqual(6);
  }
  expect(study.cases.every((c) => roster.some((p) => p.id === c.id))).toBe(true);
  const result = report(data, day, study, { prior, fresh });
  expect(result.availability.walk.shown).toBe(result.availability.contrast.shown);
  expect(result.outcomes.walk.strict).toBe(0);
  expect(result.outcomes.walk.cost.assigned).toBe(data.requests.length);
  const interrupted = fresh.map(({ id }) => ({ id, reserved: true, failure: "interrupted" }));
  const after = report(data, day, study, { prior, fresh: interrupted });
  expect(after.outcomes.walk.missing).toBe(study.sharing.assigned - study.sharing.prior);
  expect(after.additional.unmetered).toBe(interrupted.length);
  expect(() => report(data, day, study, { prior, fresh: fresh.slice(1) })).toThrow(/Unreserved/);
  day.plan.packets[0].input += " ";
  expect(() => planStudy(data, day, vectors)).toThrow(/roster/);
});
