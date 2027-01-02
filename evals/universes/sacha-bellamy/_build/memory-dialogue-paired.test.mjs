// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmodSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { pairedDialogue, verifiedDialogue } from "../../../brain-life/dialogue-paired.mts";
import { originalEvidence } from "../../../brain-life/dialogue-evidence.mts";
import { prepareRegrade } from "../../../brain-life/dialogue-grade.mts";
import { assignment, dryGrade, gradeOnce } from "../../../brain-life/dialogue-judge.mts";
import { digest, journal, readPrivate, write } from "../../../brain-life/dialogue-run.mts";
import { score } from "../../../brain-life/dialogue-trace.mts";
import { backup, exclusive, sealResult } from "../../../brain-life/qualification-custody.mts";
import { verify } from "../../../brain-life/qualification-verify.mts";

function fixture(size = 1, absent = []) {
  const parent = mkdtempSync(join(realpathSync(tmpdir()), "dialogue-pair-"));
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
  const probes = Array.from({ length: size }, (_, i) => ({
    id: "q" + String(i + 1).padStart(3, "0"),
    kind: absent.includes(i + 1) ? "absent" : "history",
    question: "Private question " + i,
    gold: absent.includes(i + 1) ? [] : [{ id: "private-source", anchor: "Private anchor" }],
  }));
  const rows = [
    {
      id: "private-source",
      content: "Private anchor and another passage",
      title: "Receipt from a workshop",
      updated: "2026-04-12T09:00:00Z",
    },
  ];
  const references = new Map(probes.map(({ id }) => [id, "Private reference " + id]));
  const data = { probes, rows, references };
  function open(name, format = 5, mode = "live") {
    const root = join(parent, name);
    const log = journal(root, mode, rows, probes);
    if (format === 5) return { root, log, data };
    const path = join(root, "dialogue.json");
    const { protocol, capture, runId, format: current, ...legacy } = readPrivate(path);
    expect([protocol, !!capture, current]).toEqual(["owner-delivery-v1", true, 5]);
    expect(runId).toHaveLength(36);
    writeFileSync(
      path,
      JSON.stringify({
        format,
        ...(format === 3 ? { protocol: "cited-replies-v1" } : {}),
        ...legacy,
      }),
    );
    return { root, log: journal(root, "existing", rows, probes), data };
  }
  const compare = (a, b) => pairedDialogue([a.root, b.root], data);
  return { open, compare };
}

it.each([2, 3, 5])(
  "regrades a completed v%s chat separately with no legacy judgment or invented source date",
  async (format) => {
    const { open, compare } = fixture();
    const prior = open("prior", format);
    const other = open("independent", format);
    await capture(prior);
    await capture(other);
    const original = compare(prior, other);
    expect(original.before.judge.version).toBe("quotes-v1");
    const { data } = prior;
    const root = join(dirname(prior.root), "fresh");
    expect(prepareRegrade(prior.root, root, data)).toEqual({ split: "dev", chats: 1, failures: 0 });
    const clone = journal(root, "existing", data.rows, data.probes);
    expect(clone.identity).toBe(prior.log.identity);
    expect(clone.captured("q001")).toEqual(prior.log.captured("q001"));
    expect(readdirSync(root).every((name) => !name.includes("grade"))).toBe(true);
    const evidence = originalEvidence(clone, data);
    const item = assignment(clone, data.probes[0], data.references.get("q001"), evidence);
    expect(item.key.judge).toBe("originals-v2");
    expect(JSON.parse(item.input).citations).toEqual([
      { source: "S1", quote: "Private anchor", title: "Receipt from a workshop" },
    ]);
    expect(item.input).not.toMatch(/another passage|2026-04-12|private-source/);
    dryGrade(clone, item);
    expect(verifiedDialogue(root, clone, data).summary.judge.version).toBe("originals-v2");
    expect(() => compare(other, { root })).toThrow(/judge versions/);
    expect(() => prepareRegrade(prior.root, root, data)).toThrow();
    expect(() => prepareRegrade(root, root + "-next", data)).toThrow(/old judge/);
    expect(compare(prior, other)).toEqual(original);
  },
);

it("declines incomplete copies, different populations and citations outside the original receipt", async () => {
  const { open } = fixture(2);
  const { root, log, data } = open("pending");
  await capture({ log, data });
  expect(() => prepareRegrade(root, root + "-copy", data)).toThrow(/completed/);
  expect(() =>
    originalEvidence(log, {
      ...data,
      rows: [{ ...data.rows[0], title: "Later edition" }],
    }),
  ).toThrow(/population/);
  const quote = originalEvidence(log, data)("q001", {
    steps: [{ reads: [{ id: "private-source", body: "Private anchor" }] }],
  });
  expect(() => quote("private-source", "another passage")).toThrow(/original/);
  expect(() => quote("unread", "Private anchor")).toThrow(/original/);
  expect(() => quote("private-source", " ")).toThrow(/original/);
  const changed = originalEvidence(log, data)("q001", {
    steps: [{ reads: [{ id: "private-source", body: "Claimed text" }] }],
  });
  expect(() => changed("private-source", "Claimed")).toThrow(/original/);
});

const usage = { inputTokens: 10, cachedTokens: 4, outputTokens: 1 };
async function capture({ log, data }, n = 1, options = {}) {
  const {
    status,
    verdict = "correct",
    fused,
    chatMs = 20,
    navigation,
    miss,
    partialQuote,
    fullBatches,
  } = options;
  const probe = data.probes[n - 1];
  const { id, question, kind, gold } = probe;
  const base = { id, question, kind, mode: log.mode, elapsedMs: (chatMs ?? 50) + 30 };
  if (status === "interrupted") {
    log.reserve(id, 1);
    log.reserve(id, 2);
    return;
  }
  if (status === "failed" || status === "guard") {
    log.reserve(id, 1);
    const rounds = [{ number: 1, started: true, ms: 3 }];
    if (status === "guard") {
      rounds[0].usage = usage;
      rounds.push({ number: 2, started: false, guardExit: 80, guardMs: 1 });
    }
    log.finish({ ...base, rounds, failure: "Private failure" });
    return;
  }
  const cite = !miss && !!gold.length;
  const trace = {
    answer: "Private delivered answer " + n,
    steps: [
      {
        tool: "knowledge_recall",
        args: { query: "Private tool input" },
        ms: 2,
        hits: [],
        reads: cite ? [{ id: "private-source", body: data.rows[0].content }] : [],
        errors: [],
      },
    ],
    citations: [],
    navigation,
  };
  if (cite && fullBatches) {
    // One read, six batches within the 16-item cap, then the final reply.
    const citation = { id: data.rows[0].id, quote: data.rows[0].content };
    for (let i = 0; i < 6; i++) {
      trace.steps.push({
        tool: "annotate_many",
        args: { citationCount: 16 },
        ms: 1,
        hits: [],
        reads: [],
        errors: [],
        citations: 16,
      });
      trace.citations.push(...Array(16).fill(citation));
    }
  } else if (cite) {
    trace.steps.push({
      tool: "annotate_many",
      args: { citationCount: 1 },
      ms: 1,
      hits: [],
      reads: [],
      errors: [],
      citations: 1,
    });
    trace.citations.push({
      id: "private-source",
      quote: partialQuote ? "another passage" : "Private anchor",
    });
  }
  const tools = trace.steps.map((step) => step.tool);
  if (!fused) tools.push("answer");
  const rounds = tools.map((outcome, i) => ({
    number: i + 1,
    started: true,
    usage,
    ms: 3,
    guardMs: 1,
    guardExit: 0,
    outcome,
  }));
  if (fused) rounds.at(-1).citedAnswerHash = digest(trace.answer);
  for (const r of rounds) log.reserve(id, r.number);
  log.finish({ ...base, rounds, trace, score: score(trace, gold), chatMs: chatMs ?? undefined });
  if (status === "ungraded") return;
  const item = assignment(log, probe, data.references.get(id));
  dryGrade(log, item);
  if (status === "gradeInterrupted") return write(log.file(id, "grade-attempt"), item.key);
  const decision = {
    id,
    verdict,
    action: kind === "absent" ? "insufficient" : "answer",
    namesAlternatives: false,
    asksWhich: false,
    supported: true,
    reason: "Private reason",
  };
  const run = async () => {
    options.onGrade?.();
    return {
      ...usage,
      text: status === "gradeFailed" ? "{}" : JSON.stringify(decision),
    };
  };
  const result = await gradeOnce(log, item, run, async () => 0, new AbortController().signal);
  expect(result).toBe(status === "gradeFailed" ? "invalid-grade" : undefined);
}

it("keeps an oversized verified packet in the denominator and finishes the next judgment", async () => {
  const seed = fixture(2).open("seed");
  const root = join(dirname(seed.root), "fictional-qualification");
  await exclusive(root, true, async () => {
    const split = "holdout";
    const directory = join(root, split);
    const data = {
      ...seed.data,
      split,
      rows: seed.data.rows.map((row) => ({
        ...row,
        content: row.content.padEnd(1024, "x"),
      })),
    };
    const binding = "a".repeat(64);
    const log = journal(directory, "live", data.rows, data.probes, split, binding);
    const suite = { split, directory, log, data };
    const verifyRun = () => verify({ root, binding, suites: [suite] });
    const packet = (probe) =>
      assignment(log, probe, data.references.get(probe.id), originalEvidence(log, data));
    const [first, second] = data.probes;
    for (const [i, probe] of data.probes.entries()) {
      await capture(suite, i + 1, { status: "ungraded", fullBatches: i === 0 });
      for (const round of log.captured(probe.id).rounds) {
        const marker = log.file(probe.id, round.number === 1 ? "attempt" : "round-" + round.number);
        backup(root, split, basename(marker), marker);
      }
      sealResult(root, split, log.file(probe.id, "result"));
      expect(verifyRun().stage).toBe(i === 0 ? "capture" : "grade");
    }
    const oversized = packet(first);
    expect(oversized.input.length).toBeGreaterThan(100_000);
    expect(() => dryGrade(log, oversized)).toThrow(/Oversized/);
    expect(() => assignment(log, first, " ", originalEvidence(log, data))).toThrow(/Invalid/);
    expect(() => assignment(log, first, data.references.get(first.id))).toThrow(/Invalid/);
    const next = packet(second);
    dryGrade(log, next);
    await gradeOnce(
      log,
      next,
      async () => ({
        ...usage,
        text: JSON.stringify({
          id: second.id,
          verdict: "correct",
          action: "answer",
          namesAlternatives: false,
          asksWhich: false,
          supported: true,
          reason: "Precise.",
        }),
      }),
      async () => 0,
      new AbortController().signal,
    );
    const marker = log.file(second.id, "grade-attempt");
    backup(root, split, basename(marker), marker);
    sealResult(root, split, log.file(second.id, "grade-result"));
    const report = verifyRun();
    expect(report.stage).toBe("complete");
    expect(report.final.overall).toMatchObject({
      questions: 2,
      delivered: 2,
      graded: 1,
      correct: 1,
      completeRead: 2,
      failures: { oversizedGrade: 1 },
    });
    expect(report.final.usage[0].judge.calls).toBe(1);
    expect(verifyRun()).toEqual(report);
    // Even an otherwise matching grade key is invalid for a terminal skip.
    write(log.file(first.id, "grade-dry"), oversized.key);
    expect(verifyRun).toThrow(/Orphan judgment/);
  });
});

it("compares old and fused replies on the same roster, separates evidence from judgments and emits no text", async () => {
  const { open, compare } = fixture(4, [4]);
  const a = open("before", 2),
    b = open("after", 3);
  await capture(a, 1, { verdict: "unsupported", chatMs: 30 });
  await capture(a, 2, { verdict: "partial", chatMs: 50 });
  await capture(a, 3, { verdict: "contradicted", chatMs: 70, miss: true });
  await capture(a, 4);
  await capture(b, 1, { fused: true });
  await capture(b, 2, { fused: true, partialQuote: true, chatMs: 30 });
  await capture(b, 3, { fused: true, chatMs: 70, navigation: { hits: 2, reads: 1, citations: 1 } });
  await capture(b, 4, { chatMs: 10 });
  const beforeFiles = readdirSync(a.root);
  const report = compare(a, b);
  expect(compare(a, b)).toEqual(report);
  expect(readdirSync(a.root)).toEqual(beforeFiles);
  expect(JSON.stringify(report)).not.toMatch(/private-|private |another passage|dialogue-pair-/i);
  expect(report.before.protocol).toBe("separate-replies-v2");
  expect(report.after.protocol).toBe("cited-replies-v1");
  expect(report.after.chat).toMatchObject({
    fused: 3,
    calls: 8,
    navigationObserved: 1,
    navigationHits: 2,
  });
  expect(report.paired).toMatchObject({
    attempted: 4,
    delivered: 4,
    graded: 4,
    withEvidence: 3,
    correct: {
      n: 4,
      before: 1,
      after: 4,
      gained: 3,
      lost: 0,
      both: 1,
      deltaRate: 0.75,
      pTwoSided: 0.25,
    },
    grounded: { before: 1, after: 3 },
    strict: { before: 1, after: 3 },
    acceptedProof: { n: 3, before: 0, after: 1 },
    gradedOnly: {
      unsafe: { n: 4, before: 2, after: 0, lost: 2 },
      unsafeToCorrect: 2,
      correctToUnsafe: 0,
    },
    evidence: {
      completeRead: { n: 3, gained: 1 },
      completeQuotes: { n: 3, gained: 1, lost: 1 },
      anchors: {
        before: { required: 3, read: 2, quoted: 2 },
        after: { required: 3, read: 3, quoted: 2 },
      },
      navigationHit: { n: 4, gained: 1 },
      navigationCitation: { n: 4, gained: 1 },
      unprovenCitation: { n: 4, gained: 1 },
      fused: { n: 4, gained: 3 },
    },
    cost: {
      calls: { before: { sum: 10 }, after: { sum: 8 } },
      chatTokens: { before: { sum: 150 }, after: { sum: 120 } },
      deliveredUncachedInput: { before: { sum: 100 }, after: { sum: 80 } },
      deliveredCachedInput: { before: { sum: 40 }, after: { sum: 32 } },
      deliveredOutput: { before: { sum: 10 }, after: { sum: 8 } },
      judgeTokens: { before: { sum: 60 }, after: { sum: 60 } },
    },
    latency: {
      chatMs: {
        n: 4,
        before: { p50: 30, p95: 70 },
        after: { p50: 20, p95: 70 },
        difference: { p50: -10, p95: 0 },
        lower: 3,
        higher: 0,
        tied: 1,
        pTwoSided: 0.25,
      },
      overheadMs: { n: 4, tied: 4, pTwoSided: null },
    },
  });
  expect(report.changes[1].after).toMatchObject({
    id: "q002",
    strict: true,
    proof: false,
    quoted: false,
  });
  expect(report.changes[3].after).toMatchObject({
    correct: true,
    proof: null,
    read: null,
    quoted: null,
  });
});

it("keeps losses, failures, ungraded chats, unknown costs and active reservations in their respective denominators", async () => {
  const { open, compare } = fixture(9);
  const a = open("before"),
    b = open("after");
  await capture(a, 1);
  await capture(b, 1, { status: "interrupted" });
  await capture(a, 2, { status: "failed" });
  await capture(b, 2);
  await capture(a, 3, { status: "ungraded" });
  await capture(b, 3);
  await capture(a, 4, { status: "gradeInterrupted" });
  await capture(b, 4, { verdict: "unsupported" });
  await capture(a, 5, { status: "gradeFailed" });
  await capture(b, 5);
  await capture(a, 6);
  await capture(b, 6, { verdict: "contradicted" });
  await capture(a, 7);
  await capture(b, 8);
  const r = compare(a, b);
  expect(JSON.stringify(r)).not.toContain("Private failure");
  expect(r.roster).toEqual({ total: 9, both: 6, onlyBefore: 1, onlyAfter: 1, neither: 1 });
  expect(r.before.chat).toMatchObject({ attempted: 7, failures: 1, unknownUsage: 1, finished: 6 });
  expect(r.before.judge).toMatchObject({
    eligible: 6,
    calls: 5,
    graded: 3,
    ungraded: 3,
    interrupted: 1,
    failures: 1,
    unknownUsage: 1,
  });
  expect(r.after.chat).toMatchObject({
    attempted: 7,
    interrupted: 1,
    interruptedReservations: 2,
    unknownUsage: 2,
  });
  expect(r.paired).toMatchObject({
    attempted: 6,
    delivered: 4,
    graded: 1,
    missingChat: { n: 6, gained: 1, lost: 1 },
    missingGrade: { n: 6, gained: 1, lost: 4 },
    correct: { n: 6, gained: 3, lost: 2, both: 0, neither: 1 },
    acceptedProof: { n: 6, before: 2, after: 3 },
    gradedOnly: {
      correct: { n: 1, lost: 1 },
      unsafe: { n: 1, gained: 1, excluded: 5 },
      acceptedProof: { n: 1 },
      correctToUnsafe: 1,
    },
    cost: {
      calls: { n: 5 },
      chatTokens: { n: 4, excluded: 2 },
      judgeTokens: { n: 2, excluded: 4 },
    },
    latency: { chatMs: { n: 4 } },
  });
  expect(r.changes[0].after).toMatchObject({
    state: "interrupted",
    unknownUsage: 2,
    calls: null,
    tokens: null,
    unsafe: null,
  });
  expect(r.changes.slice(1, 5).map((c) => c.before.state)).toEqual([
    "failed",
    "ungraded",
    "gradeInterrupted",
    "gradeFailed",
  ]);
  expect(r.changes.at(-1).before.state).toBe("unattempted");
});

it("treats a denied follow-up guard as unstarted, and keeps legacy missing times unknown", async () => {
  const { open, compare } = fixture(2);
  // The two graders may take different amounts of time even when
  // the recorded answers and their scores agree exactly.
  let clock = 100;
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
  onTestFinished(() => now.mockRestore());
  const elapsed = (ms) => () => {
    clock += ms;
  };
  const a = open("same");
  await capture(a, 1, { status: "guard" });
  await capture(a, 2, { chatMs: null, onGrade: elapsed(4) });
  const b = open("equivalent");
  await capture(b, 1, { status: "guard" });
  await capture(b, 2, { chatMs: null, onGrade: elapsed(9) });
  expect(() => compare(a, a)).toThrow(/distinct/);
  const r = compare(a, b);
  expect(r.before.judge.ms).toBe(4);
  expect(r.after).toEqual({ ...r.before, judge: { ...r.before.judge, ms: 9 } });
  expect(r.before.capture).toMatch(/^[0-9a-f]{64}$/);
  expect(r.changes[0].before).toMatchObject({
    state: "failed",
    calls: 1,
    unknownUsage: 0,
    tokens: 15,
  });
  expect(r.paired.latency.chatMs).toMatchObject({
    n: 0,
    excluded: 1,
    before: { p50: null },
    pTwoSided: null,
  });
  expect(r.paired.correct).toMatchObject({ n: 2, gained: 0, lost: 0, pTwoSided: null });
  const empty = compare(a, open("empty"));
  expect(empty.roster).toMatchObject({ both: 0, onlyBefore: 2 });
  expect(empty.paired.correct).toMatchObject({ n: 0, deltaRate: null, pTwoSided: null });
});

it.each([
  "hash",
  "changedGrade",
  "cachedScore",
  "trace",
  "round",
  "orphan",
  "wrongMarker",
  "extra",
  "gradeDry",
  // Windows has no POSIX mode bits to widen.
  ...(process.platform === "win32" ? [] : ["private"]),
  "unsafeCount",
])("rejects %s without leaking a private path or payload", async (reason) => {
  const { open, compare } = fixture();
  const a = open("a"),
    b = open("private-directory");
  await capture(a);
  await capture(b, 1, reason === "unsafeCount" ? { status: "ungraded" } : {});
  const file = (key) => b.log.file("q001", key);
  const edit = (suffix, change) => {
    const path = file(suffix);
    const row = readPrivate(path);
    change(row);
    writeFileSync(path, JSON.stringify(row));
  };
  if (reason === "hash")
    edit("result", (r) => {
      r.trace.answer = "Private modified";
    });
  if (reason === "changedGrade")
    edit("grade-result", (r) => {
      r.assessment.grade.reason = "Private modified";
    });
  if (reason === "cachedScore")
    edit("grade-result", (r) => {
      delete r.hash;
      r.assessment.correct = false;
      r.hash = digest(r);
    });
  if (reason === "trace" || reason === "unsafeCount")
    edit("result", (r) => {
      delete r.hash;
      if (reason === "trace") r.score.found = 0;
      else r.rounds[0].usage.inputTokens = "Private count";
      r.hash = digest([readPrivate(join(b.root, "dialogue.json")), r]);
    });
  if (reason === "round") rmSync(file("round-2"));
  if (reason === "orphan") rmSync(file("grade-attempt"));
  if (reason === "wrongMarker")
    edit("attempt", (r) => {
      r.id = "Private wrong id";
    });
  if (reason === "extra") write(file("round-9"), {});
  if (reason === "gradeDry")
    edit("grade-dry", (r) => {
      r.fingerprint = "Private drift";
    });
  if (reason === "private") chmodSync(file("round-2"), 0o644);
  expect(() => compare(a, b)).toThrow();
  expect(() => compare(a, b)).not.toThrow(
    /private-directory|private (modified|count|wrong id|drift)|dialogue-pair-/i,
  );
});

it("refuses dry arms, another survey, another reference and absent directories", async () => {
  const { open, compare } = fixture();
  const a = open("a");
  await capture(a);
  expect(() => compare(a, open("rehearsal", 5, "dry"))).toThrow(/live development/);
  expect(() => compare(a, fixture(2).open("other"))).toThrow(/incompatible/);
  expect(() => compare(a, { root: join(a.root, "missing") })).toThrow(/incompatible/);
  a.data.references.set("q001", "Private changed reference");
  expect(() => compare(a, open("other-arm"))).toThrow(/Changed grade input/);
});

it("does not publish a comparison if a receipt changes mid-read", async () => {
  const { open, compare } = fixture();
  const a = open("a");
  await capture(a);
  const marker = a.log.file("q001", "attempt");
  const get = a.data.references.get.bind(a.data.references);
  let reads = 0;
  a.data.references.get = (key) => {
    // First read validates the survey. The next prepares a judgment.
    if (++reads === 2) writeFileSync(marker, JSON.stringify(readPrivate(marker)));
    return get(key);
  };
  expect(() => compare(a, open("other-arm"))).toThrow(/changed during comparison/);
});

it("rejects a different run's reservation for the same interrupted question", async () => {
  const { open, compare } = fixture();
  const a = open("a"),
    b = open("b");
  await capture(a, 1, { status: "interrupted" });
  await capture(b, 1, { status: "interrupted" });
  expect(() => compare(a, b)).not.toThrow();
  writeFileSync(
    b.log.file("q001", "round-2"),
    JSON.stringify(readPrivate(a.log.file("q001", "round-2"))),
  );
  expect(() => compare(a, b)).toThrow();
  expect(() => b.log.report()).toThrow(/reservation/);
});
