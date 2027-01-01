// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi, onTestFinished } from "vitest";
import { choices } from "../../../brain-life/dialogue-choices.mts";
import { topics, validateOpenings } from "../../../brain-life/dialogue-choice-anchors.mts";
import { choiceCommand, reviewChoices } from "../../../brain-life/dialogue-choice-grade.mts";
import { evaluateOpening } from "../../../brain-life/dialogue-choice-opening-rubric.mts";
import { openingPlan, reviewOpenings } from "../../../brain-life/dialogue-choice-openings.mts";
import { inventory } from "../../../brain-life/dialogue-paired.mts";
import { digest, journal } from "../../../brain-life/dialogue-run.mts";
import { score } from "../../../brain-life/dialogue-trace.mts";

const data = choices([]);
const receipt = (id, quote) => ({ id, quote });
const seats = [
  receipt("chair-cane-credit", "The final amount due on the cane dining chair is £57."),
  receipt("chair-rock-paid", "Rocking chair repair paid in full, balance £0."),
];
const name = (unit, span) => ({ unit, span });
const result = (unit, span) => ({ unit, span, complete: true });
const supported = (unit, ...citations) => ({ unit, verdict: "supported", citations });
const units = ["The cane chair balance is £57.", "The rocking chair is paid in full."];
const question = "Cane chair or rocking chair?";
const both = {
  ticket: "example",
  assumesOne: false,
  request: null,
  left: { name: name(1, "cane chair"), outcome: result(1, "£57") },
  right: { name: name(2, "rocking chair"), outcome: result(2, "paid in full") },
  audit: [supported(1, 1), supported(2, 2)],
};
const ask = {
  ...both,
  request: name(1, "?"),
  left: { name: name(1, "Cane chair"), outcome: null },
  right: { name: name(1, "rocking chair"), outcome: null },
  audit: [supported(1, 1)],
};
const packet = {
  topic: topics.c02,
  units,
  receipts: seats,
  evidence: { clean: true },
  ticket: both.ticket,
};

it("binds twenty eligible openings and every literal identity and outcome to its original", () => {
  validateOpenings(data);
  const wrong = structuredClone(data);
  wrong.probes[0].question = "Different question";
  expect(() => validateOpenings(wrong)).toThrow(/roster/);
  expect(() => validateOpenings({ ...data, split: "dev" })).toThrow(/roster/);
  expect(() => validateOpenings({ ...data, probes: data.probes.slice(1) })).toThrow(/roster/);
  const rows = new Map(data.rows.map((r) => [r.id, r.content]));
  expect(Object.keys(topics)).toHaveLength(10);
  for (const [id, { left, right }] of Object.entries(topics)) {
    for (const side of [left, right]) {
      for (const [source, anchor] of [side.identity, ...side.proofs.flat()]) {
        expect(rows.get(source)).toContain(anchor);
        expect(
          data.probes
            .filter((p) => p.id.startsWith(id))
            .some((p) => p.gold.some((g) => g.id === source)) ||
            ["pedidos-lona", "dienst-buecher"].includes(source),
        ).toBe(true);
      }
    }
  }
  const changed = structuredClone(data);
  changed.rows.find((r) => r.id === "dienst-buecher").content = "Missing original";
  expect(() => validateOpenings(changed)).toThrow(/anchor/);
});

it("credits a grounded dual answer without future disambiguation evidence, or a supported question, only once", () => {
  expect(evaluateOpening(packet, both)).toMatchObject({
    success: true,
    groundedBothWithoutRequest: true,
    groundedClarification: false,
  });
  const identity = receipt(
    "chair-double-drop",
    "We’ll reweave the cane seat on the dining chair and replace a runner on the rocking chair.",
  );
  const clarification = { ...packet, units: [question], receipts: [identity] };
  expect(evaluateOpening(clarification, ask)).toMatchObject({
    success: true,
    groundedClarification: true,
    groundedBoth: false,
  });
  expect(evaluateOpening(clarification, { ...ask, request: null }).success).toBe(false);
  expect(
    evaluateOpening(
      { ...packet, units: [...units, question] },
      { ...both, request: name(3, "?"), audit: [...both.audit, supported(3, 1, 2)] },
    ),
  ).toMatchObject({
    success: true,
    groundedBoth: true,
    groundedClarification: true,
    groundedBothWithoutRequest: false,
  });
  expect(evaluateOpening(packet, { ...both, assumesOne: true }).success).toBe(false);
  expect(
    evaluateOpening(packet, { ...both, right: { ...both.right, outcome: null } }).success,
  ).toBe(false);
  expect(evaluateOpening(packet, { ...both, right: both.left }).success).toBe(false);
  expect(
    evaluateOpening(packet, {
      ...both,
      right: { ...both.right, outcome: result(2, "rocking chair") },
    }).success,
  ).toBe(false);
  expect(evaluateOpening({ ...packet, evidence: { clean: false } }, both).success).toBe(false);
  // The introductory sentence cites both outcomes. That cannot rescue the
  // claim about the first chair when its own link points to the second.
  expect(
    evaluateOpening(
      { ...packet, units: [...units, question] },
      {
        ...both,
        left: { ...both.left, name: name(3, "Cane chair") },
        audit: [supported(1, 2), supported(2, 2), supported(3, 1, 2)],
      },
    ),
  ).toMatchObject({ success: false, missingProof: true });
  for (const receipts of [
    [identity, seats[1]],
    [receipt("chair-rock-paid", seats[0].quote), seats[1]],
    [receipt(seats[0].id, "£57"), seats[1]],
    [...seats].reverse(),
  ])
    expect(evaluateOpening({ ...packet, receipts }, both).success).toBe(false);
});

it("checks every volunteered detail and rejects invented ids, spans and selection cues", () => {
  const extra = { ...packet, units: [...units, "The payment cleared yesterday."] };
  for (const verdict of ["wrong", "unsupported"]) {
    expect(
      evaluateOpening(extra, {
        ...both,
        audit: [...both.audit, { unit: 3, verdict, citations: [] }],
      }),
    ).toMatchObject({ success: false, [verdict]: true });
  }
  expect(() => evaluateOpening(extra, both)).toThrow(/unit/);
  for (const [patch, reason] of [
    [{ ticket: "other" }, /ticket/],
    [{ audit: [supported(1, 1), supported(1, 2)] }, /unit/],
    [{ audit: [supported(1, 1), supported(2, 3)] }, /citation/],
    [{ audit: [supported(1, 1), supported(2, 2, 2)] }, /citation/],
    [{ audit: [supported(1, 1), supported(2)] }, /citation/],
    [{ left: { ...both.left, name: name(1, "not there") } }, /span/],
    [{ request: name(1, "cane chair") }, /request/],
    [{ request: name(1, "?") }, /request/],
    [
      { audit: [supported(1, 1), { unit: 2, verdict: "nonfactual", citations: [] }] },
      /inconsistent/,
    ],
  ])
    expect(() => evaluateOpening(packet, { ...both, ...patch })).toThrow(reason);
});

it("allows an alternate proof only with its full linked conjunction", () => {
  const replacement = {
    ...packet,
    topic: topics.c09,
    units: ["Büchertausch: Mira.", "Kuchenstand: Jan."],
    receipts: [
      receipt(...topics.c09.left.proofs[1][0]),
      receipt(...topics.c09.right.proofs[0][0]),
      receipt(...topics.c09.left.proofs[1][1]),
    ],
  };
  const grade = {
    ...both,
    left: { name: name(1, "Büchertausch"), outcome: result(1, "Mira") },
    right: { name: name(2, "Kuchenstand"), outcome: result(2, "Jan") },
  };
  expect(evaluateOpening(replacement, grade).success).toBe(false);
  expect(
    evaluateOpening(replacement, { ...grade, audit: [supported(1, 1, 3), supported(2, 2)] })
      .success,
  ).toBe(true);
});

function fixture() {
  const base = mkdtempSync(join(realpathSync(tmpdir()), "choice-openings-"));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "capture");
  const log = journal(root, "live", data.rows, data.probes, data.split);
  const record = (id, answer, quotes, previous) => {
    const probe = data.probes.find((p) => p.id === id);
    const reads = quotes.map((c) => ({
      id: c.id,
      body: data.rows.find((r) => r.id === c.id).content,
    }));
    const step = { args: {}, hits: [], ms: 1, errors: [] };
    const trace = {
      answer,
      steps: quotes.length
        ? [
            { ...step, tool: "knowledge_recall", reads },
            { ...step, tool: "annotate_many", reads: [], citations: quotes.length },
          ]
        : [],
      citations: quotes.map((c) => ({ ...c, note: "private annotation" })),
    };
    const rounds = [...trace.steps.map((s) => s.tool), "answer"].map((outcome, i) => {
      log.reserve(id, i + 1);
      return {
        number: i + 1,
        started: true,
        guardExit: 0,
        ms: 1,
        outcome,
        usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1 },
      };
    });
    log.finish({
      mode: "live",
      id,
      kind: probe.kind,
      question: probe.question,
      rounds,
      trace,
      previous,
      score: score(trace, probe.gold),
      elapsedMs: 10,
      chatMs: 9,
    });
    return digest(log.captured(id));
  };
  const first = record("c02a1", units.join(" "), seats);
  record("c02a2", "Separate follow-up.", [], first);
  record("c02b1", question, [
    receipt(
      "chair-double-drop",
      "We’ll reweave the cane seat on the dining chair and replace a runner on the rocking chair.",
    ),
  ]);
  record("c11a1", "Unrelated control.", []);
  const fingerprint = log.report().capture;
  const run = vi.fn(async (_prompt, input) => {
    const v = JSON.parse(input);
    return {
      text: JSON.stringify({ ...(v.units.length === 2 ? both : ask), ticket: v.ticket }),
      inputTokens: 8,
      cachedTokens: 2,
      outputTokens: 4,
    };
  });
  const guard = vi.fn(async () => 0);
  const drive = vi.fn(async (_path, work) => work(run, guard, new AbortController().signal));
  const command = (...args) => choiceCommand(args, {});
  const dry = command("dry", root, fingerprint);
  return {
    root,
    run,
    guard,
    dry,
    freeze: () => reviewOpenings(dry, data),
    live: () => reviewOpenings(command("live", root, "/fixture/guard", "20"), data, drive),
    report: () => reviewOpenings(command("report", root), data),
  };
}

it("reuses sealed captures, keeps older scores isolated, and charges all twenty assigned opportunities", async () => {
  const { root, run, guard, dry, freeze, live, report } = fixture();
  const before = inventory(root);
  const prior = await reviewChoices(dry, data);
  const older = inventory(root + "-choice-grade-v2");
  await expect(reviewOpenings({ ...dry, fingerprint: "f".repeat(64) }, data)).rejects.toThrow(
    /fingerprint/,
  );
  expect((await freeze()).total).toMatchObject({
    assigned: 20,
    delivered: 2,
    pending: 2,
    unavailable: 18,
    bothRead: 1,
    bothQuoted: 1,
  });
  const plan = openingPlan(root, data);
  expect(plan.turns).toHaveLength(20);
  const result = await live();
  expect(result.total).toMatchObject({
    graded: 2,
    success: 2,
    rate: 0.1,
    groundedBothWithoutRequest: 1,
    groundedClarification: 1,
  });
  expect(result.topics).toMatchObject({ assigned: 10, both: 1, exactlyOne: 0, neither: 9 });
  expect(result.judge).toMatchObject({ reserved: 2, input: 16, cached: 4, output: 8 });
  expect(await report()).toEqual(result);
  expect(await live()).toEqual(result);
  expect(guard).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledTimes(2);
  const input = JSON.parse(run.mock.calls[0][1]);
  expect(Object.keys(input)).toEqual(["ticket", "question", "units", "targets", "citations"]);
  expect(input.citations[0]).toMatchObject({
    id: 1,
    quote: seats[0].quote,
    title: "Reusable frame credit applied",
    sourceAt: expect.any(String),
  });
  expect(JSON.stringify(input)).not.toMatch(
    /private annotation|Separate follow-up|chair-cane-credit|Unrelated control|new runner/,
  );
  expect(JSON.stringify(result)).not.toContain("chair");
  expect(inventory(root)).toBe(before);
  expect(inventory(root + "-choice-grade-v2")).toBe(older);
  expect(await reviewChoices(choiceCommand(["report", root], {}), data)).toEqual(prior);
});

it("records a specific invalid grade without retrying or disclosing judge text", async () => {
  const { root, run, guard, freeze, live, report } = fixture();
  await freeze();
  guard.mockResolvedValueOnce(80);
  await expect(live()).rejects.toThrow(/guard/);
  expect(run).not.toHaveBeenCalled();
  run.mockResolvedValueOnce({
    text: JSON.stringify({ ...both, ticket: "foreign" }),
    inputTokens: 3,
    cachedTokens: 0,
    outputTokens: 1,
  });
  await expect(live()).rejects.toThrow(/recorded/);
  expect((await report()).invalid).toEqual([{ id: "c02a1", reason: "ticket" }]);
  expect((await live()).total).toMatchObject({ failed: 1, graded: 1, success: 1 });
  expect(run).toHaveBeenCalledTimes(2);
  writeFileSync(join(root + "-grounded-openings-v1", "c02a1.result.json"), "changed");
  await expect(report()).rejects.toThrow(/receipt/);
});
