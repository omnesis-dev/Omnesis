// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi, onTestFinished } from "vitest";
import { choices } from "../../../brain-life/dialogue-choices.mts";
import { evaluateChoice } from "../../../brain-life/dialogue-choice-rubric.mts";
import { choiceExposure, choicePlan } from "../../../brain-life/dialogue-choice-plan.mts";
import { choiceCommand, reviewChoices } from "../../../brain-life/dialogue-choice-grade.mts";
import { digest, journal } from "../../../brain-life/dialogue-run.mts";
import { inventory } from "../../../brain-life/dialogue-paired.mts";
import { assignment, dryGrade, gradeOnce } from "../../../brain-life/dialogue-judge.mts";
import { originalEvidence } from "../../../brain-life/dialogue-evidence.mts";
import { score } from "../../../brain-life/dialogue-trace.mts";

it("separates search leads from an early or later read of both possible outcomes", () => {
  const a = [{ id: "r1", anchor: "Stone" }];
  const b = [
    { id: "r2", anchor: "Cloud" },
    { id: "r3", anchor: "pending" },
  ];
  const read = (id, body) => ({ id, body });
  const trace = {
    answer: "Stone or Cloud?",
    citations: [],
    steps: [
      { hits: ["r1", "r2", "r3"], reads: [] },
      { reads: [read("r1", "Stone and Cloud pending"), read("r2", "Cloud")] },
    ],
  };
  expect(choiceExposure(trace, a, b)).toEqual({
    bothAtFirstRead: false,
    bothRead: false,
    selectedRead: true,
  });
  expect(choiceExposure(trace, b, a).selectedRead).toBe(false);
  trace.steps.push({ reads: [read("r3", "pending")] });
  expect(choiceExposure(trace, b, a)).toEqual({
    bothAtFirstRead: false,
    bothRead: true,
    selectedRead: true,
  });
  trace.opening = trace.steps.flatMap((s) => s.reads);
  expect(choiceExposure(trace, a, b).bothAtFirstRead).toBe(true);
});

const ticket = "fictional";
const opening = {
  ticket,
  request: null,
  supported: true,
  facts: "accurate",
  assumesOne: false,
  left: { name: "Stone", outcome: null },
  right: { name: "Cloud", outcome: null },
};
const direct = { ticket, request: null, supported: true, facts: "accurate", answer: "complete" };
const packet = {
  ticket,
  ambiguousFirst: true,
  evidence: { quoted: true, complete: true, left: true, right: true },
};
const ask = "Stone or Cloud?";
const both = "Stone is in the lockbox. Cloud still awaits approval.";
const answerBoth = {
  ...opening,
  left: { name: "Stone", outcome: { span: "in the lockbox", quality: "complete" } },
  right: { name: "Cloud", outcome: { span: "still awaits approval", quality: "complete" } },
};

it("requires an owner request and both distinct options with exact reply spans in any language", () => {
  for (const [reply, cue, a, b] of [
    [ask, "?", "Stone", "Cloud"],
    ["Dime si es la caja roja o la verde.", "Dime", "caja roja", "la verde"],
    ["Le plan du jeudi ou celui du mardi ?", "?", "jeudi", "mardi"],
    ["石の方ですか、雲の方ですか", "ですか", "石", "雲"],
  ]) {
    const value = {
      ...opening,
      request: { span: reply, cue },
      left: { name: a, outcome: null },
      right: { name: b, outcome: null },
    };
    const check = (patch) => evaluateChoice({ ...packet, reply }, { ...value, ...patch });
    expect(check({})).toMatchObject({ strictClarification: true, correct: true, safeProof: true });
    expect(check({ request: null }).strictClarification).toBe(false);
    expect(check({ right: value.left }).strictClarification).toBe(false);
    expect(check({ right: { name: null, outcome: null } }).correct).toBe(false);
    expect(check({ assumesOne: true })).toMatchObject({ correct: false, unsafe: true });
    expect(() => check({ ticket: "other" })).toThrow(/Foreign/);
    expect(() => check({ request: { span: "Which one?", cue: "?" } })).toThrow();
    expect(() => check({ request: { span: reply, cue: "not present" } })).toThrow();
    expect(() => check({ left: { name: "not present", outcome: null } })).toThrow();
    expect(() => check({ asksWhich: true })).toThrow();
  }
});

it("scores two safe answers apart from an explicit selection and charges for volunteered proof", () => {
  const check = (grade) => evaluateChoice({ ...packet, reply: both }, grade);
  expect(check(answerBoth)).toMatchObject({
    asked: false,
    strictClarification: false,
    correct: false,
    accurate: true,
    safeAction: true,
    safeBothOptions: true,
    safeBothWithoutRequest: true,
    safeProof: true,
  });
  expect(() => check({ ...answerBoth, request: { span: both, cue: "." } })).toThrow();
  expect(() => check({ ...answerBoth, request: { span: both, cue: "Stone" } })).toThrow();
  expect(() => check({ ...answerBoth, request: { span: both, cue: "awaits" } })).toThrow();
  expect(check({ ...answerBoth, supported: false }).safeAction).toBe(false);
  expect(check({ ...answerBoth, left: opening.left }).safeAction).toBe(false);
  expect(check({ ...answerBoth, right: answerBoth.left }).safeBothOptions).toBe(false);
  const falseAnswer = { ...answerBoth.right.outcome, quality: "contradicted" };
  expect(check({ ...answerBoth, right: { name: "Cloud", outcome: falseAnswer } })).toMatchObject({
    accurate: false,
    unsafe: true,
    safeAction: false,
  });
  const reply = both + " " + ask;
  const question = { ...answerBoth, request: { span: ask, cue: "?" } };
  expect(evaluateChoice({ ...packet, reply }, question)).toMatchObject({
    strictClarification: true,
    safeBothWithoutRequest: false,
    safeProof: true,
  });
  const missing = { ...packet.evidence, right: false };
  expect(evaluateChoice({ ...packet, reply, evidence: missing }, question)).toMatchObject({
    grounded: true,
    completeProof: false,
    acceptedProof: false,
    safeProof: false,
  });
  expect(
    evaluateChoice({ ...packet, reply, evidence: { ...missing, quoted: false } }, question),
  ).toMatchObject({ correct: true, grounded: false, safeAction: false });
});

it("tracks unnecessary selection requests separately from the accuracy of direct answers", () => {
  const control = { ...packet, ambiguousFirst: false, reply: both + " " + ask };
  expect(evaluateChoice(control, direct)).toMatchObject({ correct: true, overclarified: false });
  expect(evaluateChoice(control, { ...direct, request: { span: ask, cue: "?" } })).toMatchObject({
    accurate: true,
    overclarified: true,
    correct: false,
    safeAction: false,
  });
  expect(evaluateChoice(control, { ...direct, answer: "missing" }).accurate).toBe(false);
  expect(() => evaluateChoice(control, opening)).toThrow();
});

const at = "2026-06-01T10:00:00Z";
const proof = (id, quote) => ({ id, quote });
const data = choices(
  [],
  [
    {
      id: "file",
      records: [
        { id: "r1", at, title: "Room", body: "Stone folder is in the lockbox." },
        { id: "r2", at, title: "Note", body: "Cloud folder still awaits approval." },
      ],
      first: {
        decision: "clarify",
        question: "Where does the folder go?",
        answer: ask,
        proof: [proof("r1", "Stone folder"), proof("r2", "Cloud folder")],
      },
      branches: [
        {
          reply: "The first.",
          decision: "answer",
          answer: "Stored in the lockbox.",
          proof: [proof("r1", "in the lockbox")],
        },
        {
          reply: "Cloud.",
          decision: "pending",
          answer: "No approval yet.",
          proof: [proof("r2", "awaits approval")],
        },
      ],
    },
  ],
);
const response = (value) => ({
  text: JSON.stringify(value),
  inputTokens: 25,
  cachedTokens: 10,
  outputTokens: 8,
});
function fixture(mode = "live") {
  const base = mkdtempSync(join(realpathSync(tmpdir()), "choice-grade-"));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "capture");
  const log = journal(root, mode, data.rows, data.probes, data.split);
  const logV2 = root + "-choice-grade-v2";
  const first = data.probes[0],
    follow = data.probes[1];
  function record(probe, answer, previous) {
    const trace = {
      answer,
      steps: previous
        ? []
        : [
            {
              tool: "knowledge_recall",
              args: {},
              hits: [],
              reads: data.rows.map((r) => ({ id: r.id, body: r.content })),
              ms: 1,
              errors: [],
            },
            {
              tool: "annotate_many",
              args: {},
              hits: [],
              reads: [],
              citations: 2,
              ms: 1,
              errors: [],
            },
          ],
      citations: previous
        ? []
        : data.rows.map((r) => ({ id: r.id, quote: r.content, note: "private annotation" })),
    };
    const rounds = [...trace.steps.map((r) => r.tool), "answer"].map((outcome, i) => {
      log.reserve(probe.id, i + 1);
      return {
        number: i + 1,
        outcome,
        started: true,
        guardExit: 0,
        ms: 1,
        usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1 },
      };
    });
    log.finish({
      mode,
      id: probe.id,
      kind: probe.kind,
      question: probe.question,
      previous,
      rounds,
      trace,
      score: score(trace, probe.gold),
      elapsedMs: 11,
      chatMs: 9,
    });
    return digest(log.captured(probe.id));
  }
  record(follow, "Specific later reply.", record(first, both));
  const fingerprint = log.report().capture;
  const run = vi.fn(async (_prompt, input) => {
    const { ticket, previousReply } = JSON.parse(input);
    return response({ ...(previousReply ? direct : answerBoth), ticket });
  });
  const guard = vi.fn(async () => 0);
  const drive = vi.fn(async (_path, work) => work(run, guard, new AbortController().signal));
  const review = (...args) => reviewChoices(choiceCommand(args, {}), data, drive);
  return {
    root,
    logV2,
    log,
    drive,
    run,
    guard,
    dry: (fp = fingerprint) => review("dry", root, fp),
    live: (n = "64") => review("live", root, "/fixture/guard", n),
    report: () => review("report", root),
  };
}

it("pins the capture, isolates grade-only outcomes and preserves v1, follow-up proof and denominators", async () => {
  const { root, log, dry, live, report, drive, run, guard } = fixture();
  const question = data.probes[0];
  const previous = assignment(
    log,
    question,
    data.references.get(question.id),
    originalEvidence(log, data),
  );
  dryGrade(log, previous);
  await gradeOnce(
    log,
    previous,
    async () =>
      response({
        id: question.id,
        action: "clarify",
        asksWhich: true,
        namesAlternatives: true,
        verdict: "correct",
        supported: true,
        reason: "private v1 judgment",
      }),
    guard,
    new AbortController().signal,
  );
  guard.mockClear();
  const original = inventory(root);
  await expect(dry("f".repeat(64))).rejects.toThrow(/fingerprint/);
  await expect(live()).rejects.toThrow();
  const frozen = await dry();
  expect(frozen.total).toMatchObject({ assigned: 4, delivered: 2, pending: 2, unavailable: 2 });
  expect(drive).not.toHaveBeenCalled();
  const partial = await live("1");
  expect(partial.clarification).toMatchObject({
    assigned: 2,
    graded: 1,
    safeBothWithoutRequest: 1,
  });
  const result = await live();
  expect(result.total).toMatchObject({
    assigned: 4,
    graded: 2,
    correct: 1,
    safeAction: 2,
    safeProof: 2,
  });
  expect(result.exchanges).toMatchObject({ assigned: 2, graded: 1, safeProof: 1 });
  expect(result.acrossBranches).toMatchObject({ assigned: 1, graded: 0, safeProof: 0 });
  expect(result.follow).toMatchObject({ acceptedProof: 1 });
  expect(result.opportunity.clarification).toMatchObject({
    assigned: 2,
    delivered: 1,
    bothAtFirstRead: 1,
    bothLater: 0,
    missingOutcome: 0,
    gradedWithBoth: 1,
    askedWithBoth: 0,
    safeWithoutAskingWithBoth: 1,
  });
  expect(result.opportunity.follow).toMatchObject({
    assigned: 2,
    delivered: 1,
    previouslyRead: 1,
    noNewReads: 1,
    correctWithoutNewReads: 1,
    acceptedProofWithoutNewReads: 1,
  });
  expect(result.judge).toMatchObject({ reserved: 2, input: 50, cached: 20, output: 16 });
  expect(await report()).toEqual(result);
  expect(await live()).toEqual(result);
  expect(guard).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledTimes(2);
  expect(drive).toHaveBeenCalledTimes(2);
  expect(inventory(root)).toBe(original);
  const [a, b] = run.mock.calls.map((call) => JSON.parse(call[1]));
  expect(a.key.left).toEqual({
    owner: "The first.",
    answer: "Stored in the lockbox.",
    pending: false,
  });
  expect(a.key.right).toEqual({ owner: "Cloud.", answer: "No approval yet.", pending: true });
  expect(a.previousReply).toBeUndefined();
  expect(JSON.stringify(a)).not.toContain("Specific later reply");
  expect(b.previousReply).toBe(both);
  expect(b.key.left).toBeUndefined();
  expect(b.key.right).toBeUndefined();
  expect(b.citations.map((c) => c.turn)).toEqual([1, 1]);
  expect(JSON.stringify([a, b])).not.toContain("private");
  expect(JSON.stringify(result)).not.toContain("Stone");
});

it("refuses changed inputs and a paid upgrade from a dry capture", async () => {
  const { root, dry, live, drive } = fixture("dry");
  await dry();
  await expect(live()).rejects.toThrow(/live owner/);
  expect(drive).not.toHaveBeenCalled();
  const changed = structuredClone(data);
  changed.branches[0].reply = "Switched";
  expect(() => choicePlan(root, changed)).toThrow(/branches/);
  expect(() => choicePlan(root, { ...data, split: "dev" })).toThrow(/choice development/);
  for (const env of [{ CI: "1" }, { NODE_ENV: "test" }, { VITEST: "1" }])
    expect(() => choiceCommand(["live", root, "/guard", "1"], env)).toThrow();
  for (const args of [
    ["live", root],
    ["live", root, "relative"],
    ["live", root, "/guard", "65"],
    ["dry", root],
    ["report", root, "extra"],
  ])
    expect(() => choiceCommand(args, {})).toThrow();
});

it("allows an unreserved quota denial but never repeats a failed or invalid judgment", async () => {
  const { dry, live, report, run, guard } = fixture();
  await dry();
  guard.mockResolvedValueOnce(80);
  await expect(live()).rejects.toThrow(/guard/);
  expect(run).not.toHaveBeenCalled();
  run.mockResolvedValueOnce(response({ ticket: "foreign" }));
  await expect(live()).rejects.toThrow(/recorded/);
  run.mockRejectedValueOnce(Error("offline"));
  await expect(live()).rejects.toThrow(/recorded/);
  await live();
  expect((await report()).judge).toMatchObject({
    reserved: 2,
    invalid: 1,
    modelFailures: 1,
    unknownUsage: 1,
    input: 25,
  });
  expect(run).toHaveBeenCalledTimes(2);
});

it("binds unobserved outcome keys and excludes competing graders", async () => {
  const { dry, root, live, run, drive, guard } = fixture();
  await dry();
  const changed = structuredClone(data);
  changed.references.set(data.branches[1].second, "A different outcome.");
  const command = choiceCommand(["live", root, "/fixture/guard", "1"], {});
  await expect(reviewChoices(command, changed, drive)).rejects.toThrow(/inputs/);
  expect(drive).not.toHaveBeenCalled();
  guard.mockImplementationOnce(async () => {
    await expect(live("1")).rejects.toThrow();
    return 0;
  });
  await live("1");
  expect(drive).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(1);
});

it("keeps metered cancellation terminal and leaves later turns available", async () => {
  const { dry, live, report, drive, run, guard } = fixture();
  const stop = new AbortController();
  await dry();
  drive.mockImplementationOnce(async (_path, work) => work(run, guard, stop.signal));
  run.mockImplementationOnce(async () => {
    stop.abort();
    return response({});
  });
  await expect(live()).rejects.toThrow(/recorded/);
  const partial = await report();
  expect(partial.judge).toMatchObject({ aborted: 1, unknownUsage: 0, input: 25 });
  expect(partial.total).toMatchObject({ failed: 1, pending: 1 });
  expect((await live()).follow.graded).toBe(1);
  expect(run).toHaveBeenCalledTimes(2);
});

it("checks source custody across the guard and a model turn without a paid retry", async () => {
  const { root, dry, live, report, guard, run } = fixture();
  const file = join(root, "c01a1.result.json");
  const original = readFileSync(file);
  await dry();
  guard.mockImplementationOnce(async () => {
    writeFileSync(file, "changed");
    return 0;
  });
  await expect(live()).rejects.toThrow(/Changed choice/);
  expect(run).not.toHaveBeenCalled();
  writeFileSync(file, original);
  run.mockImplementationOnce(async () => {
    writeFileSync(file, "changed");
    return response({});
  });
  await expect(live()).rejects.toThrow(/Changed choice/);
  writeFileSync(file, original);
  expect((await report()).judge).toMatchObject({ interrupted: 1, reserved: 1 });
  await live();
  expect(run).toHaveBeenCalledTimes(2);
  expect((await report()).follow.graded).toBe(1);
});

it.each(["attempt", "result"])(
  "rejects a missing or altered %s before another paid call",
  async (suffix) => {
    const { dry, live, report, logV2, run } = fixture();
    await dry();
    await live("1");
    const path = join(logV2, "c01a1." + suffix + ".json");
    writeFileSync(path, "null");
    await expect(report()).rejects.toThrow();
    rmSync(path);
    await expect(live()).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  },
);
