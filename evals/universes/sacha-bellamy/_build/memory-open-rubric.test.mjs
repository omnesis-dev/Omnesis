// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, readFileSync, mkdtempSync, rmSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, vi, onTestFinished } from "vitest";
import {
  checkpoints,
  currentRubric,
  legacyRubric,
  passages,
  reviewPackets,
  markCheckpoint,
} from "../../../brain-life/open/rubric.mts";
import {
  auditPlan,
  decisionCost,
  promptCost,
  report,
  submitReview,
  transitions,
} from "../../../brain-life/open/review.mts";
import { hash, reserveCapture } from "../../../brain-life/open/records.mts";
import { MODEL } from "../../../brain-life/dialogue-protocol.mts";
it("charges exact repeat refusals in the right run and counts only successful source decisions", () => {
  const turn = (runId, tool, inputTokens) => ({
    runId,
    tool,
    usage: { inputTokens, cachedTokens: 100, outputTokens: 5 },
    ms: 4,
  });
  const finish = "knowledge_discovery_complete";
  const lookup = "open_loop_search";
  const error = {
    tool: finish,
    args: { review: "use" },
    result: { kind: "error", code: "source_use_required" },
  };
  const rows = [
    {
      id: "a",
      tools: [
        error,
        {
          tool: lookup,
          args: {},
          result: { kind: "structured", data: { loops: [], retired: [] } },
        },
        error,
        {
          tool: finish,
          args: { review: "unchanged", additionalReviews: [{ id: "source:also", review: "wait" }] },
          result: { kind: "structured" },
        },
      ],
    },
    {
      id: "b",
      tools: [
        error,
        {
          tool: lookup,
          args: {},
          result: { kind: "structured", data: { loops: [], retired: [{}] } },
        },
      ],
    },
  ];
  const turns = [
    turn("a", finish, 5),
    turn("b", finish, 6),
    turn("a", lookup, 7),
    turn("b", lookup, 8),
    turn("b", null, 9),
    turn("a", finish, 10),
    turn("a", finish, 11),
  ];
  expect(decisionCost(rows, turns)).toEqual({
    labels: { use: 0, unchanged: 1, wait: 1, unrelated: 0, omitted: 0 },
    openSearches: 2,
    emptySearches: 1,
    refused: { calls: 3, input: 21, cached: 300, output: 15, ms: 12 },
    repeated: { calls: 1, input: 10, cached: 100, output: 5, ms: 4 },
  });
  expect(() => decisionCost(rows, turns.slice(1))).toThrow(/receipt/);
  const partial = {
    ...error,
    args: { review: "use", additionalReviews: [{ review: "wait" }, { review: "unchanged" }] },
    result: { kind: "error", code: "maintenance_handoff", completedPrefixLength: 2 },
  };
  expect(decisionCost([{ id: "a", tools: [partial] }], [turn("a", finish, 4)])).toMatchObject({
    labels: { use: 1, wait: 1, unchanged: 0 },
    refused: { calls: 1 },
  });
});

it("keeps prompt exposure separate from usage and reports incomplete instrumentation", () => {
  const counts = { promptBytes: 89, historyBytes: 7, systemBytes: 16, toolBytes: 60 };
  const pair = { ...counts, menu: ["read", "write"], definitionBytes: [17, 40] };
  expect(
    promptCost([{ promptBytes: 1 }, counts, pair, { ...pair, menu: ["check", "write"] }]),
  ).toEqual({
    prompts: 3,
    bytes: 267,
    history: 21,
    instructions: 48,
    definitions: 180,
    menus: 2,
    byTool: { write: 80, read: 17, check: 17 },
  });
});

const load = (name) =>
  JSON.parse(
    readFileSync(new URL("../../../brain-life/open/" + name + ".json", import.meta.url), "utf8"),
  );

it("requires evidence available at the target date", () => {
  const episodes = load("episodes"),
    facts = load("facts");
  const cuts = checkpoints(episodes, facts);
  expect(cuts.map((c) => c.facts.length)).toEqual([6, 7, 8, 8, 8, 8]);
  expect(cuts.map((c) => c.originals.size)).toEqual([4, 8, 11, 14, 17, 21]);
  const retired = episodes.flatMap((e) => e.remove ?? []);
  expect(retired).toHaveLength(1);
  const x = structuredClone(facts);
  x.at(-1)[0].keys = retired;
  expect(() => checkpoints(episodes, x)).toThrow("unavailable");
  x.at(-1)[0].keys = facts.at(-1)[0].keys;
  x[0][0].keys = [episodes.at(-1).upsert.at(-1).id];
  expect(() => checkpoints(episodes, x)).toThrow("unavailable");
});

const at = "2026-08-04T10:00:00Z";
const source = (id, body) => ({ id, title: "A. Workshop", body, at });
const stream = [
  {
    at,
    upsert: [
      source("one", "Gate key in locker 32."),
      source("two", "The locker code is at reception."),
    ],
  },
];
const facts = [
  [
    {
      id: "keys",
      facet: "state",
      object: "wiki",
      expected: "An independent reference",
      reject: "Another building",
      keys: ["one", "two"],
    },
  ],
];
const cut = checkpoints(stream, facts)[0];
const statement = "The gate key is in locker 32 and reception has the combination.";
const found = { F1: { status: "covered", via: ["P1"] } };
const verified = { P1: "supported" };
function sample() {
  const documents = ["one", "two"].map((key, i) => ({
    key,
    id: "a" + i,
    removed: false,
    version: "rev-" + i,
  }));
  const dependencies = documents.map((d) => ({
    nodeId: "building",
    claimId: "door",
    ref: "source:" + d.id,
    targetKind: "source",
    targetId: d.id,
    relation: "supports",
    inputVersion: d.version,
  }));
  const claims = [
    {
      nodeId: "building",
      id: "door",
      text: statement,
      modality: "observation",
      epistemicStatus: "asserted",
      attribution: "Workshop",
      validFrom: Date.parse(at),
      validUntil: null,
      verification: "unverified",
      refs: dependencies.map((d) => d.ref),
    },
  ];
  const pages = [
    {
      id: "building",
      title: "Warehouse",
      validity: "current",
      kind: "wiki",
      canonicalFields: {},
      markdown: `<claim id="door" refs="source:a0 source:a1">${statement}</claim>`,
      claims,
      dependencies,
    },
  ];
  return {
    at,
    documents,
    pages,
    excerpts: [],
    loopHistory: [],
    loops: [],
    otherNodes: [],
    loopEvidence: [],
    runs: [],
    observations: [],
    briefs: [],
    coverage: [],
  };
}

it("keeps coverage and support independent and refuses invented or repeated evidence", () => {
  const entries = passages(sample(), cut);
  const { coverage, support } = reviewPackets(cut, entries);
  expect(support.jobs).toHaveLength(1);
  expect(() => support.parse({ ...verified, S1: "supported" })).toThrow();
  expect(coverage.input).not.toContain("Gate key in locker");
  expect(support.jobs[0].input).not.toContain("An independent reference");
  expect(support.jobs[0].input).not.toContain("rev-0");
  expect(coverage.input).not.toContain("a0");
  expect(JSON.parse(support.jobs[0].input).checks[0].scope).toMatchObject({
    validFrom: new Date(at).toISOString(),
    attribution: "Workshop",
  });
  expect(() => coverage.parse({ F1: { ...found.F1, target: "F2" } })).toThrow();
  expect(markCheckpoint(cut, entries, found, verified).facts[0]).toMatchObject({
    current: true,
    grounded: true,
    proof: true,
  });
  for (const via of [[], ["P2"], ["P1", "P1"]])
    expect(() => coverage.parse({ F1: { status: "covered", via } })).toThrow();
  expect(() => support.parse({})).toThrow();
  expect(() => support.parse({ ...verified, P2: "unclear" })).toThrow();
  const wrong = markCheckpoint(cut, entries, found, { P1: "overstated" });
  expect(wrong.facts[0]).toMatchObject({ current: true, grounded: false, proof: false });
  const stale = sample();
  stale.pages[0].claims[0].verification = "stale";
  expect(markCheckpoint(cut, passages(stale, cut), null, null).facts[0]).toMatchObject({
    current: false,
    proof: false,
  });
  stale.pages[0].claims[0].verification = "unverified";
  stale.pages[0].dependencies[1].inputVersion = "old";
  expect(reviewPackets(cut, passages(stale, cut)).support.jobs[0].input).not.toContain(
    "locker code",
  );
  const loop = {
    ...sample(),
    pages: [],
    loops: [{ id: "l0", title: "locker", state: "done" }],
    otherNodes: [
      {
        id: "loop-node",
        kind: "loop",
        claims: [],
        ownerId: "l0",
        validity: "current",
        dependencies: [
          { ...sample().pages[0].dependencies[0], nodeId: "loop-node", claimId: null },
        ],
      },
    ],
    loopEvidence: [{ loop_id: "l0", doc_id: "a0" }],
  };
  const replacement = structuredClone(loop);
  replacement.documents[0].version = "replacement";
  expect(passages(replacement, cut)[0].sources).toEqual([]);
  const disconnected = structuredClone(loop);
  disconnected.otherNodes[0].dependencies = [];
  expect(reviewPackets(cut, passages(disconnected, cut)).support.jobs).toHaveLength(0);
  const mixed = passages({ ...loop, pages: sample().pages }, cut);
  expect(
    markCheckpoint(
      cut,
      mixed,
      { F1: { status: "covered", via: ["P1", "P2"] } },
      { ...verified, P2: "supported" },
    ).facts[0].located,
  ).toBe(false);
  const misplaced = markCheckpoint(cut, passages(loop, cut), found, verified);
  expect(misplaced.facts[0]).toMatchObject({
    located: false,
    completeSources: false,
    proof: false,
  });
});

it("separates withdrawn, superseded, unsupported and conflicting evidence", () => {
  const retired = sample();
  retired.pages[0].canonicalFields.withdrawn = true;
  expect(passages(retired, cut)).toEqual([]);
  const expired = sample();
  expired.pages[0].claims[0].validFrom = null;
  expired.pages[0].claims[0].validUntil = Date.parse(at);
  expect(reviewPackets(cut, passages(expired, cut)).coverage.skip).toBe(true);
  const weak = sample();
  const both = { ...verified, S1: "supported" };
  weak.pages[0].dependencies[1].relation = "contradicts";
  expect(markCheckpoint(cut, passages(weak, cut), found, both).facts[0]).toMatchObject({
    referenced: true,
    proof: false,
  });
  weak.pages[0].dependencies[1].relation = "context";
  expect(markCheckpoint(cut, passages(weak, cut), found, both).facts[0].proof).toBe(false);
  weak.pages[0].dependencies[1].relation = "supports";
  weak.pages[0].claims[0].epistemicStatus = "unsupported";
  expect(markCheckpoint(cut, passages(weak, cut), found, verified).facts[0].proof).toBe(false);
});

function mixedEvidence() {
  const step = sample();
  const page = step.pages[0];
  const second = page.dependencies[1];
  second.relation = "context";
  second.ref += "#evidence:detail";
  page.claims[0].refs[1] = second.ref;
  step.excerpts.push({ documentId: "a1", id: "detail", quote: "locker code is at reception" });
  return step;
}

const oneKey = [[{ ...facts[0][0], keys: ["one"] }]];
it("checks positive records separately when context alone supplies part of the statement", () => {
  const target = checkpoints(stream, oneKey)[0];
  const items = passages(mixedEvidence(), target);
  const { coverage, support } = reviewPackets(target, items);
  expect(support.jobs.map((j) => j.checks)).toEqual([["P1"], ["S1"]]);
  expect(support.jobs[0].input).toContain("locker code is at reception");
  const positive = JSON.parse(support.jobs[1].input);
  expect(positive.records).toHaveLength(1);
  expect(positive.records[0]).toMatchObject({ role: "supports", body: "Gate key in locker 32." });
  expect(support.jobs[1].input).not.toContain("locker code is at reception");
  expect(() => support.jobs[1].parse(verified)).toThrow();
  expect(() => coverage.parse({ F1: { ...found.F1, via: ["S1"] } })).toThrow();
  expect(() => markCheckpoint(target, items, found, verified)).toThrow(/Incomplete/);

  const decision = (full, direct) => markCheckpoint(target, items, found, { P1: full, S1: direct });
  const weak = decision("supported", "overstated");
  expect(weak).toMatchObject({
    passages: 1,
    currentPassages: 1,
    withoutEvidence: 0,
    withoutPositiveLinks: 0,
    attachmentSupported: 1,
    supported: 0,
    overstated: 1,
  });
  expect(weak.facts[0]).toMatchObject({
    completeSources: true,
    referenced: true,
    grounded: false,
    proof: false,
  });
  expect(decision("contradicted", "supported")).toMatchObject({ supported: 0, contradicted: 1 });
  expect(decision("supported", "supported").facts[0].proof).toBe(true);
  expect(markCheckpoint(target, items, found, verified, legacyRubric).facts[0].proof).toBe(true);
});

it("never awards a context-only passage support, including for an unresolved target", () => {
  const step = mixedEvidence();
  step.pages[0].dependencies[0].relation = "context";
  const target = checkpoints(stream, [[{ ...facts[0][0], facet: "uncertain" }]])[0];
  const items = passages(step, target);
  expect(reviewPackets(target, items).support.jobs).toHaveLength(1);
  expect(() => reviewPackets(target, items, "unknown")).toThrow(/rubric/);
  const result = markCheckpoint(target, items, found, verified);
  expect(result).toMatchObject({ supported: 0, unclear: 1, withoutPositiveLinks: 1 });
  expect(result.facts[0]).toMatchObject({
    completeSources: false,
    referenced: true,
    grounded: false,
    proof: false,
  });
  expect(markCheckpoint(target, items, found, verified, legacyRubric).facts[0].proof).toBe(true);
});

it("passes heading scope and isolates evidence sets even in the same library", () => {
  const step = sample();
  const page = step.pages[0];
  page.markdown = "# Previous location\n\n" + page.markdown;
  const brief = structuredClone(page);
  brief.dependencies.length = 1;
  brief.claims[0].refs.length = 1;
  step.pages.push(brief);
  const { support } = reviewPackets(cut, passages(step, cut));
  expect(support.jobs).toHaveLength(2);
  expect(JSON.parse(support.jobs[0].input).checks[0].scope.sectionPaths).toEqual([
    ["Previous location"],
  ]);
  expect(support.jobs[1].input).not.toContain("locker code");
  expect(() => support.jobs[1].parse(verified)).toThrow();
  const q = page.dependencies[0].ref + "#evidence:part";
  page.dependencies[0].ref = q;
  page.claims[0].refs[0] = q;
  expect(passages(step, cut)[0].sources).toHaveLength(1);
  step.excerpts.push({ documentId: "a0", id: "part", quote: "Gate key" });
  const { input } = reviewPackets(cut, passages(step, cut)).support.jobs[0];
  expect(input).toContain("Gate key");
  expect(input).not.toContain("Gate key in locker");
});

it("keeps first acquisitions, recovery and revised targets distinct", () => {
  const results = transitions(
    [false, true, true, false, true, true, false].map((proof, i) => ({
      id: "door",
      proof,
      version: i < 5 ? "one" : "two",
    })),
  );
  expect(results).toMatchObject({
    initial: 1,
    initialPassed: 0,
    acquired: 1,
    retained: 1,
    lost: 2,
    recovered: 1,
    revised: 1,
    revisedPassed: 1,
  });
});

function fixture(mode = "live", step = sample(), answers = [found, verified]) {
  const parent = mkdtempSync(join(realpathSync(tmpdir()), "open-rubric-"));
  onTestFinished(() => rmSync(parent, { force: true, recursive: true }));
  const root = join(parent, "capture");
  const record = reserveCapture(
    { root, mode, maxCalls: 10 },
    stream,
    "fixture",
    mode === "live" ? "b".repeat(64) : undefined,
  );
  record.step(0, step);
  record.seal();
  const run = vi.fn(async () => ({
    text: JSON.stringify(answers.shift()),
    inputTokens: 12,
    cachedTokens: 2,
    outputTokens: 7,
  }));
  const guard = vi.fn(async () => 0);
  const plan = () => auditPlan(root, stream, facts);
  const submit = () => submitReview(plan, run, guard, new AbortController().signal);
  return { plan, submit, root, guard, run };
}
it("reserves each assessment once and detects changed reports", async () => {
  const { root, plan, submit, run, guard } = fixture();
  await submit();
  await submit();
  expect(run).toHaveBeenCalledTimes(2);
  expect(guard).toHaveBeenCalledTimes(2);
  const result = report(plan());
  expect(result.total).toMatchObject({ targets: 1, proof: 1 });
  expect(result.judge).toMatchObject({ calls: 2, input: 24, output: 14 });
  const path = join(root + "-review-v2", "meaning-0.result");
  const row = JSON.parse(readFileSync(path, "utf8"));
  row.answer.F1.status = "partial";
  writeFileSync(path, JSON.stringify(row));
  expect(() => report(plan())).toThrow("Invalid review");
});

it("replays the original receipts read-only and keeps a new paid review separate", async () => {
  const { root, guard, run } = fixture("live", mixedEvidence(), [
    found,
    verified,
    { S1: "overstated" },
  ]);
  const load = (rubric) => auditPlan(root, stream, oneKey, rubric);
  const submit = (rubric) =>
    submitReview(() => load(rubric), run, guard, new AbortController().signal);
  const old = load(legacyRubric);
  expect(old.tasks.map((t) => t.id)).toEqual(["meaning-0", "support-0-0"]);
  const directory = root + "-review";
  mkdirSync(directory, { mode: 0o700 });
  const write = (name, value) =>
    writeFileSync(join(directory, name), JSON.stringify(value), { flag: "wx", mode: 0o600 });
  // Rebuild the original v1 receipt format independently of the new writer.
  const binding = hash([old.result, oneKey, MODEL]);
  const keys = old.tasks.map(({ id, job }) =>
    hash([binding, id, job.prompt, job.input, job.schema]),
  );
  write("manifest", hash([binding, keys]));
  for (const [i, { id }] of old.tasks.entries()) {
    const row = {
      key: keys[i],
      answer: [found, verified][i],
      usage: { inputTokens: 3, cachedTokens: 1, outputTokens: 2 },
      ms: 15,
    };
    write(id + ".start", row.key);
    write(id + ".result", { ...row, hash: hash(row) });
  }
  const historical = report(load());
  expect(historical).toMatchObject({
    format: 1,
    rubric: "attachments-v1",
    total: { proof: 1 },
    judge: { calls: 2 },
  });
  await expect(submit()).rejects.toThrow(/read-only/);
  expect(run).not.toHaveBeenCalled();
  expect(guard).not.toHaveBeenCalled();

  await submit(currentRubric);
  await submit();
  expect(run).toHaveBeenCalledTimes(3);
  expect(guard).toHaveBeenCalledTimes(3);
  const current = load();
  expect(report(current)).toMatchObject({
    format: 2,
    rubric: "positive-v2",
    capture: historical.capture,
    total: { proof: 0, referenced: 1, grounded: 0 },
    judge: { calls: 3, input: 36 },
    writer: { reviewsPlanned: 3 },
  });
  expect(report(load(legacyRubric))).toEqual(historical);
  expect(() => report({ ...current, root: directory })).toThrow(/Changed review inputs/);
  expect(() => report({ ...old, root: current.root })).toThrow(/Changed review inputs/);
});

it("keeps a skipped start recoverable but cannot repeat an interrupted call", async () => {
  const { submit, guard, run } = fixture();
  guard.mockResolvedValueOnce(80);
  await expect(submit()).rejects.toThrow("guard");
  expect(run).not.toHaveBeenCalled();
  run.mockRejectedValueOnce(new Error("interrupted"));
  await expect(submit()).rejects.toThrow("interrupted");
  await expect(submit()).rejects.toThrow("Missing review");
  expect(run).toHaveBeenCalledTimes(1);
  const dry = fixture("dry");
  await expect(dry.submit()).rejects.toThrow("pilot");
  expect(dry.run).not.toHaveBeenCalled();
});
it("counts a blank library as a miss without asking either judge", async () => {
  const { plan, run, submit } = fixture("live", { ...sample(), pages: [] });
  await submit();
  expect(report(plan()).total).toMatchObject({ targets: 1, proof: 0, missing: 1 });
  expect(run).not.toHaveBeenCalled();
});
