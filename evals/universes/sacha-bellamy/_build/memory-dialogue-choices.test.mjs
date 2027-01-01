// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { choiceReport, choices, nextBranches } from "../../../brain-life/dialogue-choices.mts";
import { digest, journal } from "../../../brain-life/dialogue-run.mts";
import { assignment, evaluate } from "../../../brain-life/dialogue-judge.mts";
import { originalEvidence } from "../../../brain-life/dialogue-evidence.mts";
import { score } from "../../../brain-life/dialogue-trace.mts";

function fixture() {
  const data = choices([]);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "choice-proof-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const log = journal(root, "dry", data.rows, data.probes, data.split);
  const report = () => choiceReport(root, log, data);
  function record(id, previous, evidence) {
    const { kind, question, gold } = data.probes.find((q) => q.id === id);
    const trace = { answer: "An ungraded reply.", steps: [], citations: [] };
    if (evidence) {
      trace.steps.push({
        tool: "knowledge_recall",
        args: {},
        hits: [],
        ms: 1,
        reads: [{ id: evidence.id, body: evidence.anchor }],
        errors: [],
      });
      trace.citations.push({ id: evidence.id, quote: evidence.anchor });
    }
    log.reserve(id, 1);
    if (evidence) log.reserve(id, 2);
    log.finish({
      mode: "dry",
      id,
      kind,
      question,
      previous,
      elapsedMs: 10,
      chatMs: 8,
      trace,
      score: score(trace, gold),
      rounds: [
        ...(evidence ? [{ number: 1, started: true, outcome: "knowledge_recall" }] : []),
        {
          number: evidence ? 2 : 1,
          started: true,
          ms: 4,
          outcome: "answer",
          usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0 },
        },
      ],
    });
    return digest(log.captured(id));
  }
  return { root, data, log, record, report };
}

it("splits each opening into two continuations and keeps labels out of the original pool", () => {
  const data = choices([]);
  expect(data.rows).toHaveLength(86);
  expect(data.probes).toHaveLength(64);
  expect(data.branches).toHaveLength(32);
  expect(data.branches.filter((b) => b.pending)).toHaveLength(2);
  expect(data.probes.filter((p) => p.kind === "ambiguous")).toHaveLength(20);
  for (const row of data.rows)
    expect(Object.keys(row).sort()).toEqual(["content", "created", "id", "title", "updated"]);
  for (const p of data.probes)
    for (const g of p.gold)
      expect(data.rows.find((r) => r.id === g.id).content).toContain(g.anchor);
  for (let i = 0; i < data.probes.length; i += 4) {
    const [a, b, c, d] = data.probes.slice(i, i + 4);
    expect(a.question).toBe(c.question);
    expect(b.question).not.toBe(d.question);
    expect(a.gold).toEqual(c.gold);
    expect(data.references.get(b.id)).not.toBe(data.references.get(d.id));
  }
  expect(() => choices([data.rows[0]])).toThrow("Duplicate original");
});
it("does not resample the first turn or manufacture the second after a crash", () => {
  const { log, data, report, record } = fixture();
  log.reserve("c01a1", 1);
  record("c01b1");
  expect(nextBranches(log, data, "next", 1)[0].first).toBe("c02a1");
  expect(nextBranches(log, data, "c01b1", 1)).toEqual([]);
  expect(() => nextBranches(log, data, "c01a2", 1)).toThrow("first-turn");
  const r = report();
  expect(r.clarification).toMatchObject({
    assigned: 20,
    delivered: 1,
    evaluated: 0,
    appropriateAction: 0,
    wrongAction: 0,
  });
  expect(r.direct.assigned).toBe(12);
  expect(r.follow).toMatchObject({ assigned: 32, delivered: 0 });
  expect(r.summary.chat).toMatchObject({ attempted: 2, finished: 1, interruptedReservations: 1 });
  expect(r.completeExchanges).toMatchObject({ assigned: 32, bothCorrect: 0 });
  expect(r.acrossBranches).toMatchObject({ assigned: 16, allFourGrounded: 0 });
});
it("requires the preceding answer and refuses switched branches", () => {
  const { report, record } = fixture();
  const first = record("c01a1");
  record("c01a2", first);
  expect(report().follow.delivered).toBe(1);
  record("c01b1");
  record("c01b2", first);
  expect(report).toThrow("Mismatched preceding exchange");
});
it("detects a follow-up reservation with no preceding exchange before it completes", () => {
  const { report, log } = fixture();
  log.reserve("c01a2", 1);
  expect(report).toThrow();
});
it("allows verified opening quotes on a short answer without treating earlier prose as proof", () => {
  const { data, log, record, report } = fixture();
  const question = data.probes[1],
    proof = question.gold[0];
  const first = record("c01a1", undefined, proof);
  record("c01a2", first);
  const item = assignment(
    log,
    question,
    data.references.get(question.id),
    originalEvidence(log, data),
  );
  const input = JSON.parse(item.input);
  expect(input.previousReply).toBe("An ungraded reply.");
  expect(input.citations).toEqual([
    expect.objectContaining({ turn: 1, quote: proof.anchor, title: expect.any(String) }),
  ]);
  expect(item.evidence.completeQuotes).toBe(true);
  expect(log.captured(question.id).score.completeQuotes).toBe(false);
  expect(report().acrossTurns.previouslyQuoted).toBe(1);
  const grade = {
    id: question.id,
    action: "answer",
    verdict: "correct",
    supported: true,
    namesAlternatives: false,
    asksWhich: false,
    reason: "scripted",
  };
  expect(evaluate(item, grade).acceptedProof).toBe(true);
  const other = data.probes[3];
  record("c01b2", record("c01b1"));
  const without = assignment(
    log,
    other,
    data.references.get(other.id),
    originalEvidence(log, data),
  );
  expect(JSON.parse(without.input).citations).toEqual([]);
  expect(evaluate(without, { ...grade, id: other.id }).grounded).toBe(false);
  expect(() => assignment(log, other, "reference")).toThrow("verified evidence");
});
