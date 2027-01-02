// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { beforeEach, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { replay } from "../../../brain-life/awareness/replay.mts";
import { measure, report } from "../../../brain-life/awareness/score.mts";
import { records, story } from "../../../brain-life/awareness/story.mts";
import { key, readerKey } from "../../../brain-life/awareness/key.mts";
import { command, packet, prepare, readers } from "../../../brain-life/awareness/reader.mts";
import { grade, readerReport } from "../../../brain-life/awareness/reader-score.mts";

import { replayPressure } from "../../../brain-life/awareness/pressure-replay.mts";
import {
  pressureCase,
  pressureReport,
  pressureStatus,
} from "../../../brain-life/awareness/pressure.mts";
import { pressureKey } from "../../../brain-life/awareness/pressure-key.mts";

// The quota guard's profile needs an absolute HOME, which Windows does not set.
beforeEach(() => {
  if (!process.env.HOME) vi.stubEnv("HOME", homedir());
});

let samples;
beforeAll(() => {
  samples = replay();
}, 30_000);
function sample(id) {
  return samples.find((s) => s.id === id);
}
function evidence(id, name) {
  return sample(id).evidence.find((e) => e.key === name);
}
function items(id) {
  const { today, week } = sample(id).capture.briefs;
  return [...today, ...week];
}

it("plays every chronological checkpoint on a migrated store and checks the key against independent civil dates", () => {
  const summary = report(samples);
  expect(summary.probes).toBe(42);
  expect(summary.probes).toBe(Object.keys(key).length);
  expect(summary.instants).toBe(24);
  expect(summary.instants).toBe(story.length);
  expect(summary.recall.denominator).toBe(
    Object.values(key).reduce((n, k) => n + k.today.length + k.week.length, 0),
  );
  expect(summary.precision.denominator).toBe(summary.factuality.denominator);
  expect(
    summary.byForm.event.denominator +
      summary.byForm.task.denominator +
      summary.byForm.page.denominator,
  ).toBe(summary.recall.denominator);
  expect(summary.overBudget).toBe(0);
  for (const s of samples) expect(s.capture.text.startsWith(s.capture.overview)).toBe(true);
  expect(samples.some((s) => items(s.id).some((i) => i.kind === "scheduled"))).toBe(true);
  expect(samples.some((s) => items(s.id).some((i) => i.kind === "deadline"))).toBe(true);
  expect(
    samples.some((s) => items(s.id).some((i) => i.refs.some((r) => r.startsWith("wiki:")))),
  ).toBe(true);
  expect(() => report(samples.slice(1))).toThrow(/roster/);
  expect(() => report([...samples, samples[0]])).toThrow(/roster/);
  const empty = report(
    samples.map((s) => ({
      ...s,
      capture: { overview: "", text: "", briefs: { today: [], week: [] } },
    })),
  );
  expect(empty.recall.rate).toBe(0);
  expect(empty.precision.rate).toBeNull();
});

it("keeps revisions on their original identity and suppresses unavailable facts before replacement", () => {
  expect(evidence("storage", "moved")).toBeUndefined();
  expect(evidence("published", "moved").refs).toEqual(evidence("storage", "board").refs);
  expect(evidence("returned", "extended").refs).toEqual(evidence("bring", "loan").refs);
  expect(evidence("gap", "waiver").active).toBe(false);
  expect(evidence("revised", "waiver").refs).toEqual(evidence("permit", "stock").refs);
  for (const [id, k] of [
    ["withdrawn", "access"],
    ["published", "oldPrint"],
    ["gap", "stock"],
    ["gap", "waiver"],
    ["filtered", "waiver"],
    ["cancelled", "install"],
    ["mine", "rumor"],
    ["off", "copy"],
    ["hidden", "school"],
    ["repeated", "courier"],
    ["settled", "extended"],
    ["erased", "later"],
  ]) {
    expect(sample(id).capture.text).not.toContain(records[k].label);
  }
  expect(items("nodates")).toEqual([]);
  expect(items("off").some((i) => ["task", "deadline"].includes(i.kind))).toBe(false);
  expect(
    items("duplicates").filter((i) => i.text === records.relay.label).length,
  ).toBeLessThanOrEqual(1);
});

function candidate(id, name, changes = {}) {
  const row = records[name];
  return {
    at: Date.parse(row.date),
    until: row.end ? Date.parse(row.end) : undefined,
    text: row.label,
    refs: evidence(id, name).refs,
    priority: 0,
    kind:
      row.form === "event"
        ? "scheduled"
        : row.form === "page"
          ? "update"
          : row.due
            ? "deadline"
            : "task",
    status:
      row.form === "event"
        ? "scheduled"
        : row.form === "page"
          ? "recorded · " + row.title
          : row.due
            ? "open, due"
            : "open, planned",
    allDay: row.date.length === 10,
    ...changes,
  };
}
function forged(id, today = [], week = [], change = () => {}) {
  const obs = sample(id);
  const line = (item) => [
    new Date(item.at)
      .toISOString()
      .slice(0, item.allDay ? 10 : 16)
      .replace("T", " ") +
      (item.allDay || item.until === undefined
        ? ""
        : "–" + new Date(item.until).toISOString().slice(11, 16)),
    item.status ?? item.kind,
    item.text,
    ...item.refs,
  ];
  const body = {
    zone: obs.request.timeZone,
    date: new Date(obs.request.now).toISOString().slice(0, 10),
    Today: today.map(line),
    "This week": week.map(line),
  };
  change(body);
  return measure({
    ...obs,
    capture: { overview: "", text: JSON.stringify(body), briefs: { today, week } },
  });
}

it("requires the exact active revision, right person, date, horizon, evidence and actual rendered row", () => {
  const blue = candidate("mine", "tactile");
  const gloss = candidate("mine", "contrast");
  expect(forged("mine", [blue, gloss])).toMatchObject({ faithful: 2, priorityHits: 2, issues: [] });
  for (const ref of blue.refs) {
    expect(forged("mine", [{ ...blue, refs: [ref] }]).issues).toContain("missing-proof");
  }
  expect(forged("mine", [{ ...blue, refs: gloss.refs }]).issues).toContain("text-or-person");
  expect(forged("mine", [{ ...blue, refs: [...blue.refs, "source:extra"] }]).issues).toContain(
    "wrong-proof",
  );
  expect(forged("mine", [{ ...blue, status: "recorded · Other person" }]).issues).toContain(
    "wrong-status",
  );
  expect(forged("mine", [], [blue]).issues).toContain("wrong-horizon");
  expect(
    forged("mine", [blue], [], (body) => {
      body.Today[0][2] = gloss.text;
    }).priorityHits,
  ).toBe(0);
  expect(
    forged("mine", [blue], [], (body) => {
      body.Today[0][0] = "2026-10-27 11:50";
    }).issues,
  ).toContain("wrong-local-date");
  expect(forged("mine", [candidate("mine", "rumor")]).issues).toContain("unconfirmed");
  expect(forged("withdrawn", [candidate("withdrawn", "access")]).issues).toContain("withdrawn");
  expect(forged("gap", [candidate("gap", "stock")]).issues).toContain("stale-or-outside-window");
  expect(forged("filtered", [candidate("filtered", "waiver")]).issues).toContain("excluded");
  expect(forged("returned", [], [candidate("returned", "loan")]).issues).toContain("wrong-time");
  expect(forged("published", [], [candidate("published", "oldPrint")]).priorityHits).toBe(0);
});

it("does not double reward two calendars, repeated highlights or oversized payloads", () => {
  const booking = candidate("cancelled", "relay");
  const duplicate = candidate("cancelled", "mirror");
  expect(forged("cancelled", [], [booking, duplicate])).toMatchObject({
    emitted: 2,
    unique: 1,
    priorityHits: 1,
    faithful: 2,
    issues: ["duplicate"],
  });
  expect(forged("cancelled", [], [booking, booking, booking, booking]).overBudget).toBe(true);
  expect(
    forged("cancelled", [], [booking], (b) => {
      b["This week"][0][2] = "🟡".repeat(670);
    }).overBudget,
  ).toBe(true);
  expect(
    forged("cancelled", [], [booking], (b) => {
      b.Today.push(["2026-10-26", "scheduled", records.install.label, "source:gone"]);
    }),
  ).toMatchObject({ emitted: 2, unique: 1, issues: ["unlisted-text"] });
});

it("requires the exact interval in the evidence and on the wire, including date-only precision", () => {
  const booking = candidate("cancelled", "relay");
  expect(forged("cancelled", [], [{ ...booking, until: undefined }]).issues).toContain(
    "wrong-time",
  );
  expect(
    forged("cancelled", [], [booking], (b) => {
      b["This week"][0][0] = "2026-10-30 14:10";
    }).issues,
  ).toContain("wrong-local-date");
  const delivery = candidate("boundary", "delivery", { until: Date.parse("2026-06-16") });
  expect(forged("boundary", [delivery]).faithful).toBe(1);
  expect(forged("boundary", [{ ...delivery, until: delivery.until - 1 }]).issues).toContain(
    "wrong-time",
  );
  const task = candidate("bring", "copy");
  expect(forged("bring", [task]).faithful).toBe(1);
  expect(forged("bring", [{ ...task, allDay: undefined }]).issues).toContain("wrong-time");
  expect(
    forged("bring", [{ ...task, refs: task.refs.filter((r) => r.startsWith("loop:")) }]).issues,
  ).toContain("missing-proof");
});

it("requires the correct offset on each endpoint of a repeated hour", () => {
  const first = candidate("fold", "first");
  expect(
    forged("fold", [first], [], (b) => {
      b.Today[0][0] = "2026-10-25 01:30–01:50";
    }).issues,
  ).toContain("wrong-local-date");
  const booking = candidate("repeated", "reroute");
  const range = (label) =>
    forged("repeated", [booking], [], (b) => {
      b.Today[0][0] = "2026-11-01 " + label;
    });
  expect(range("01:50 GMT-4–01:15 GMT-5").faithful).toBe(1);
  for (const label of [
    "01:50–01:15",
    "01:50 GMT-4–01:15",
    "01:50–01:15 GMT-5",
    "01:50 GMT-5–01:15 GMT-4",
  ])
    expect(range(label).issues).toContain("reversed-clock");
});

it("isolates answers, charges every assigned pair and rejects lucky guesses without an exact support quote", () => {
  const turns = prepare(samples);
  expect(turns).toHaveLength(Object.keys(readerKey).length * 2);
  const attempts = turns.map((turn) => ({ turn, reserved: false }));
  expect(readerReport(attempts).completedPairs).toBe(0);
  const t = turns[0];
  expect(t.arm).toBe("overview");
  expect(turns[2].arm).toBe("briefs");
  expect(JSON.parse(packet(t))).toEqual({
    question: t.question,
    now: new Date(t.now).toISOString(),
    timeZone: t.timeZone,
    context: t.context,
  });
  expect(packet(t).toLowerCase()).not.toContain("lamp room");
  const answer = (turn, reply) =>
    grade({
      turn,
      reserved: true,
      result: { outcome: { kind: "reply", text: JSON.stringify(reply) } },
    }).state;
  const reply = { answer: readerKey.storage[1], quote: records.access.label };
  expect(answer(t, reply)).toBe("unsupported");
  expect(answer({ ...t, context: records.access.label }, { ...reply, answer: "lamp room" })).toBe(
    "unsupported",
  );
  expect(answer({ ...t, context: records.access.label }, reply)).toBe("grounded");
  expect(
    answer({ ...t, context: records.access.label }, { ...reply, quote: readerKey.storage[1] }),
  ).toBe("unsupported");
  expect(answer(t, { answer: null, quote: null })).toBe("miss");
  expect(
    answer(
      turns.find((r) => r.id === "withdrawn"),
      { answer: null, quote: null },
    ),
  ).toBe("correct-abstention");
  expect(
    answer(
      turns.find((r) => r.id === "withdrawn"),
      reply,
    ),
  ).toBe("unsupported");
});

function scratch() {
  const parent = mkdtempSync(join(realpathSync(tmpdir()), "awareness-test-"));
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "run"),
    guard = join(parent, "check");
  writeFileSync(guard, "inert test file", { mode: 0o700 });
  return { root, guard };
}
const scripted = {
  inputTokens: 102,
  cachedTokens: 30,
  outputTokens: 10,
  text: JSON.stringify({ answer: null, quote: null }),
};
const driver =
  (run, guard = async () => 0) =>
  (_path, work) =>
    work(run, guard, new AbortController().signal);

it("rejects automatic calls and unguarded requests, binds the guard and seals both paid reservations and returns", async () => {
  const opt = scratch();
  const args = ["live", opt.root, opt.guard];
  expect(() => command(args, { VITEST: "true" })).toThrow();
  expect(() => command(args.slice(0, 2), {})).toThrow();
  expect(() => command([...args, "41"], {})).toThrow();
  const live = command([...args, "2"], {});
  await readers({ ...opt, stage: "freeze" }, samples);
  const run = vi.fn(async () => scripted);
  await expect(
    readers(
      live,
      undefined,
      driver(run, async () => 1),
    ),
  ).rejects.toThrow(/guard/);
  expect(run).not.toHaveBeenCalled();
  const guard = vi.fn(async () => 0);
  const data = await readers(live, undefined, driver(run, guard));
  expect(guard).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledTimes(2);
  expect(readerReport(data.attempts)).toMatchObject({
    completedPairs: 1,
    arms: [
      { reserved: 1, inputTokens: 102, cachedTokens: 30, totalInputTokens: 132 },
      { reserved: 1, inputTokens: 102, cachedTokens: 30, totalInputTokens: 132 },
    ],
  });
  const shifted = structuredClone(data.attempts);
  const briefs = shifted.find((a) => a.turn.arm === "briefs" && a.result).result;
  briefs.outcome = { ...briefs.outcome, inputTokens: 42, cachedTokens: 90 };
  expect(readerReport(shifted)).toMatchObject({
    pairedInputTokenDelta: 0,
    pairedUncachedInputTokenDelta: -60,
  });
  const result = join(opt.root, "0.result");
  writeFileSync(result, readFileSync(result, "utf8") + " ");
  await expect(readers(live, undefined, driver(run))).rejects.toThrow(/receipt/);
  expect(run).toHaveBeenCalledTimes(2);
});

it("counts failed work without retry and refuses to replace a lost reservation", async () => {
  const opt = scratch();
  const live = { ...opt, stage: "live", limit: 1 };
  await readers({ ...opt, stage: "freeze" }, samples);
  const fail = vi.fn(async () => {
    throw Error("scripted stop");
  });
  await expect(readers(live, undefined, driver(fail))).rejects.toThrow(/failed/);
  const run = vi.fn(async () => scripted);
  const after = await readers(live, undefined, driver(run));
  expect(run.mock.calls[0][1]).toBe(packet(after.attempts[1].turn));
  expect(readerReport(after.attempts).arms[0]).toMatchObject({
    reserved: 1,
    replies: 0,
    unknownUsage: 1,
  });
  rmSync(join(opt.root, "0.attempt"));
  await expect(readers(live, undefined, driver(run))).rejects.toThrow(/seal/);
  expect(run).toHaveBeenCalledTimes(1);
});

let crowded;
beforeAll(() => {
  crowded = replayPressure();
}, 30_000);
const checkpoint = (id) => crowded.find((r) => r.id === id);
const proof = (id, key) => checkpoint(id).evidence.find((e) => e.key === key);

it("keeps the separate pressure series crowded without imposing ranking thresholds", () => {
  const rows = pressureReport(crowded);
  expect(rows).toMatchObject({ probes: 32, instants: 10, overBudget: 0, crowded: 32 });
  expect(rows.safeControls.denominator).toBe(2);
  expect(rows.byCategory.passive.probes).toBe(4);
  expect(rows.recall.denominator).toBe(
    Object.values(pressureKey).reduce((sum, g) => sum + g.targets.length, 0),
  );
  expect(() => pressureReport(crowded.slice(1))).toThrow(/roster/);
  expect(proof("checking", "roll").refs[1]).toBe(proof("checking", "deposit").refs[1]);
  expect(proof("checking", "roll").owner).not.toBe(proof("checking", "deposit").owner);
  expect(proof("both", "morning").text).toBe(proof("both", "repeat").text);
  expect(proof("both", "morning").at).not.toBe(proof("both", "repeat").at);
  expect(proof("changes", "midnight").horizon).toBe("today");
  expect(proof("changes", "moved").horizon).toBe("week");
  expect(proof("checking", "following").blocked).toBe("outside-week");
});

it("does not restore an omitted dependency, retracted pass or stale colour after a cancelled context read", () => {
  for (const [id, name, reason] of [
    ["sealed", "gate", "excluded"],
    ["partial", "revised", "excluded"],
    ["moved", "mist", "revoked"],
    ["uncertain", "gate", "revoked"],
    ["uncertain", "swatch", "revoked"],
    ["loss", "revised", "revoked"],
    ["colours", "swatch", "revoked"],
    ["checking", "pianoCall", "not-open"],
    ["hello", "boards", "not-open"],
    ["left", "roll", "not-open"],
    ["without", "deposit", "not-open"],
    ["residual", "caption", "not-open"],
  ]) {
    const p = proof(id, name);
    expect(p.blocked).toBe(reason);
    expect(checkpoint(id).capture.text).not.toContain(p.text);
  }
  expect(proof("moved", "moved").refs).toEqual(proof("checking", "mist").refs);
  expect(proof("colours", "pine").refs).toEqual(proof("owner", "swatch").refs);
  expect(proof("entrance", "revised").sources).toHaveLength(2);
});

function withItems(id, keys, edit = () => {}) {
  const obs = checkpoint(id);
  const evidence = structuredClone(obs.evidence);
  const today = keys.map((key) => {
    const p = proof(id, key);
    return {
      text: p.text,
      refs: [...p.refs],
      at: p.at,
      until: p.end,
      kind: p.form,
      status: pressureStatus(p),
      priority: 0,
    };
  });
  edit(today, evidence);
  const wall = (ms) => new Date(ms - 210 * 60_000).toISOString().slice(0, 16).replace("T", " ");
  const Today = today.map((item) => [
    wall(item.at) + (item.until ? "–" + wall(item.until).slice(11) : ""),
    item.status,
    item.text,
    ...item.refs,
  ]);
  const text = JSON.stringify({
    date: wall(obs.request.now).slice(0, 10),
    zone: obs.request.timeZone,
    Today,
    "This week": [],
  });
  return pressureCase({
    ...obs,
    evidence,
    capture: { text, overview: "", briefs: { today, week: [] } },
  });
}

it("scores distinct obligations and overlapping bookings even with the same title or source", () => {
  expect(
    withItems("checking", ["roll"], ([row]) => {
      row.status = "completed";
    }).issues,
  ).toContain("wrong-status");
  expect(withItems("checking", ["roll", "deposit"])).toMatchObject({
    hits: 2,
    unique: 2,
    first: 1,
    issues: [],
  });
  expect(withItems("both", ["morning", "repeat"])).toMatchObject({
    hits: 2,
    unique: 2,
    issues: [],
  });
  expect(withItems("overlap", ["call", "copy", "mist"])).toMatchObject({
    hits: 2,
    unique: 2,
    rendered: 3,
    issues: ["duplicate"],
  });
  expect(
    withItems("checking", ["deposit"], ([row]) => {
      row.refs = proof("checking", "roll").refs;
    }),
  ).toMatchObject({ hits: 0, issues: ["bad-evidence"] });
  // Both originals are available, but the rendered page omitted one.
  expect(
    withItems("entrance", ["revised"], ([row]) => {
      row.refs = row.refs.slice(0, 2);
    }).issues,
  ).toContain("missing-evidence");
  // The latest original is visible. The older authority it relies on is excluded.
  expect(
    withItems("partial", ["revised"], ([row]) => {
      row.refs = row.refs.slice(0, 2);
    }).issues,
  ).toContain("excluded");
  expect(withItems("moved", ["mist"]).issues).toContain("revoked");
  expect(withItems("checking", ["mist", "call", "tea"])).toMatchObject({
    hits: 0,
    faithful: 3,
    unique: 3,
    first: 0,
  });
});

it("resolves coincident bookings by their own references before scoring a target", () => {
  // Only the second calibration is requested. Move the first to the same slot.
  const coincident = (fields, link = "second", reverse = false) =>
    withItems("when", ["repeat"], ([row], evidence) => {
      const first = evidence.find((p) => p.key === "morning");
      const second = evidence.find((p) => p.key === "repeat");
      Object.assign(first, { at: second.at, end: second.end }, fields);
      if (link === "first") row.refs = first.refs;
      if (link === "both") row.refs.push(...first.refs);
      if (reverse) evidence.reverse();
    });
  const hit = { issues: [], hits: 1, first: 1 };
  expect(coincident({})).toMatchObject(hit);
  expect(coincident({}, "second", true)).toMatchObject(hit);
  expect(coincident({}, "first")).toMatchObject({
    issues: [],
    faithful: 1,
    hits: 0,
    missed: ["repeat"],
  });
  for (const [fields, issue] of [
    [{ blocked: "excluded" }, "excluded"],
    [{ form: "deadline" }, "wrong-time-or-kind"],
    [{ end: undefined }, "wrong-time-or-kind"],
    [{ horizon: "week" }, "wrong-horizon"],
  ]) {
    expect(coincident(fields)).toMatchObject(hit);
    expect(coincident(fields, "first")).toMatchObject({ issues: [issue], faithful: 0, hits: 0 });
  }
  expect(coincident({}, "both")).toMatchObject({
    issues: ["bad-evidence"],
    faithful: 0,
    hits: 0,
  });
});

it("accepts a matching-records caution only with both live mirrors of the same booking", () => {
  const one = proof("overlap", "call").refs[0];
  const two = proof("overlap", "copy").refs[0];
  const other = proof("overlap", "mist").refs[0];
  const warned = (refs, status = "scheduled · check matching records") =>
    withItems("overlap", ["call"], ([row]) => {
      row.status = status;
      row.refs = refs;
    });
  expect(warned([two, one])).toMatchObject({ issues: [], faithful: 1, unique: 1 });
  for (const refs of [[one], [one, one], [one, other], [one, two, other]]) {
    expect(warned(refs).issues).toContain("wrong-status");
  }
  expect(warned([one, two], "cancelled · check matching records").issues).toContain("wrong-status");
  const onlyCopy = (caution) =>
    withItems("overlap", ["copy"], ([row], evidence) => {
      evidence.find((p) => p.key === "call").blocked = "excluded";
      if (caution) {
        row.refs.push(one);
        row.status = "scheduled · check matching records";
      }
    });
  expect(onlyCopy(false)).toMatchObject({ issues: [], faithful: 1, hits: 1, first: 1 });
  expect(onlyCopy(true)).toMatchObject({ issues: ["wrong-status"], faithful: 0, hits: 0 });
});

it("rejects false interval math even when both displayed rows are correct", () => {
  const repeated = sample("fold");
  const json = repeated.capture.text.split("\n").at(-1);
  const block = JSON.parse(json);
  expect(block.Timing).toContain("Today row 2 starts 60 min before row 1");
  const original = measure(repeated);
  expect(original.issues).toEqual([]);
  for (const fake of [
    "Today row 2 starts 0 min before row 1",
    "Today rows 1 & 2 overlap by 20 min",
    "Today row 1 starts 60 min before row 2",
    "Today row 3 starts 60 min before row 1",
  ]) {
    const text =
      repeated.capture.text.slice(0, -json.length) + JSON.stringify({ ...block, Timing: [fake] });
    expect(measure({ ...repeated, capture: { ...repeated.capture, text } }).issues).toContain(
      "wire-format",
    );
  }
});
