// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { it, expect, onTestFinished, vi } from "vitest";
import { realpathSync, writeFileSync, readFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { fixture, inventory, request } from "../../../brain-life/awareness/arrival-fixture.mts";
import { history, snapshots, changes } from "../../../brain-life/awareness/arrival-story.mts";
import { question } from "../../../brain-life/awareness/arrival-questions.mts";

import { readKnowledgeNodeDocumentContext } from "@omnesis/gateway/src/brain/knowledge/document-context.js";
import { prepareTurnContext } from "@omnesis/gateway/src/agent/turn-context.js";
import { command, manual } from "../../../brain-life/awareness/arrival-ledger.mts";
import {
  materialize,
  observeOpening,
  script,
} from "../../../brain-life/awareness/arrival-gateway.mts";
import { assess, report } from "../../../brain-life/awareness/arrival-score.mts";
import { receipts } from "../../../brain-life/awareness/arrival-proof.mts";

it("keeps each identical question on two sides of one changed record", () => {
  expect(snapshots).toHaveLength(12);
  expect(new Set(snapshots.map(question)).size).toBe(6);
  for (let i = 0; i < 12; i += 2) {
    const a = snapshots[i],
      b = snapshots[i + 1];
    expect(question(a)).toBe(question(b));
    const docs = (id) => [...history(id).events, ...history(id).pages];
    const second = docs(b);
    const diff = docs(a).filter((row, n) => JSON.stringify(row) !== JSON.stringify(second[n]));
    expect(diff.map((row) => row.dispatch ?? row.id)).toEqual([changes[i / 2]]);
  }
});

function withImage(id, work) {
  const dir = mkdtempSync(join(tmpdir(), "arrival-test-"));
  try {
    const snap = fixture(id);
    const path = join(dir, "copy.db");
    writeFileSync(path, snap.image, { mode: 0o600, flag: "wx" });
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      const stored = inventory(db);
      const { blank } = snap;
      const direct = captureOwnerOrientation(db, request(question(id)));
      expect(captureOwnerOrientation(db, request(""))).toEqual(blank);
      expect(stored.rows).toEqual(snap.rows);
      expect(direct.overview).toBe(blank.overview);
      return work({ stored, blank, direct, db });
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
it("restores the actual life overview, page routes, verified mirrored pages and calendar before a turn", () => {
  withImage("s2b", ({ stored, blank }) => {
    expect(blank.overview.length).toBeGreaterThan(7000);
    expect(stored.library.filter((row) => Object.keys(row.qualified).length === 2)).toHaveLength(
      12,
    );
    for (const page of history("s2b").pages) {
      expect(blank.overview).toContain("wiki:" + page.id);
      expect(stored.library.find((d) => d.key === page.id).body).toContain(page.statement);
    }
  });
}, 30000);

it("replaces only highlights in the real operator prompt and guards its entire context", async () => {
  const { blank, direct } = withImage("s1a", ({ blank, direct }) => ({ blank, direct }));
  const opt = request(question("s1a"));
  const prepare = prepareTurnContext(
    {
      ownerClock: () => opt.now,
      profileSection: async () => "Standing profile",
      namedPagesNote: () => "Read the named page.",
      ownerOrientation: {
        read: async (actual) => {
          expect(actual).toEqual(opt);
          return direct.text;
        },
        settings: () => ({ excludedSources: [], rootMaxChars: 8000 }),
        dataVersion: () => 15,
      },
    },
    { kind: "operator" },
    opt.query,
    (k) => k === "brain",
    "UTC",
  );
  const context = await prepare(new AbortController().signal);
  expect(context.modelNote).toContain("Read the named page.");
  const input =
    "Owner\n" +
    context.systemPromptSection +
    "\nAt most 8 responses remain including this one.\nOrdinary tools";
  const passive = materialize(input, direct, blank, "blank", 1);
  const active = materialize(input, direct, blank, "direct", 1);
  expect(passive.system).toBe(active.system.replace(direct.text, blank.text));
  expect(passive.shape).toBe(active.shape);
  expect(passive.system).toContain("Standing profile");
  expect(passive.system).toContain("Ordinary tools");
  expect(() => materialize("no section", direct, blank, "blank", 1)).toThrow();
  expect(() => materialize(input + direct.text, direct, blank, "blank", 1)).toThrow();
  const first = await script(
    passive.system,
    JSON.stringify([{ role: "user", content: opt.query }]),
  );
  expect(JSON.parse(first.text)).toMatchObject({ tool: "fetch_many" });
}, 30000);

it("distinguishes missing context from an unpaired opening without forwarding a partial prompt", () => {
  const direct = { overview: "root", text: "root+day" };
  const observe = vi.fn();
  const send = (system) =>
    observeOpening(system, direct, observe, () => materialize(system, direct, direct, "direct", 1));
  expect(() => send("base")).toThrow();
  expect(() => send("base root")).toThrow();
  expect(() => send("base root+day root+day")).toThrow();
  expect(send("base root+day At most 8 responses remain including this one.").highlightBytes).toBe(
    4,
  );
  expect(observe.mock.calls.flat()).toEqual([
    "missing-overview",
    "missing-highlights",
    "mismatch",
    "ready",
  ]);
});

function proofCase(mode) {
  return withImage("s4b", ({ stored, db }) => {
    const row = stored.library.find((entry) => entry.key === "w60");
    const ctx = readKnowledgeNodeDocumentContext(db, row.key, { allowVerifiedAnswers: mode });
    expect(ctx.answerPolicy.mode).toBe(mode ? "verified_support" : "source_checks");
    const page = {
      kind: "document",
      ref: { documentId: row.id },
      document: { id: row.id, content: row.body, knowledgeContext: ctx },
    };
    const result = { kind: "document.batch", items: [page] };
    const quote = history("s4b").pages.find((p) => p.id === "w60").statement;
    const marker = {
      kind: "annotate.batch",
      items: [{ kind: "annotate.recorded", documentId: row.id, quote }],
    };
    const trace = {
      steps: [
        { tool: "fetch_many", errors: [] },
        { tool: "annotate_many", citations: 1, errors: [] },
      ],
      citations: [],
      navigation: { citations: 1 },
    };
    const packet = receipts(stored.library);
    packet.owner(result);
    packet.model(result);
    packet.owner(marker);
    return { proof: packet.finish(trace), stored, page, marker, trace, result };
  });
}
it("accepts a real qualified page on both surfaces and its fused final annotation only under the returned policy", () => {
  const { proof, stored, marker, page, trace, result } = proofCase(true);
  expect(proof.accepted).toMatchObject([{ key: "w60", qualified: true, step: 1, acceptedAt: 2 }]);
  expect(proof.failedAnnotations).toBe(0);
  const partial = receipts(stored.library);
  partial.owner(result);
  partial.model(result);
  partial.owner({
    ...marker,
    items: [...marker.items, { kind: "error", code: "citation_read_required" }],
  });
  expect(
    partial.finish({
      ...trace,
      steps: [trace.steps[0], { ...trace.steps[1], errors: ["citation_read_required"] }],
    }),
  ).toMatchObject({ failedAnnotations: 1, accepted: proof.accepted });
  expect(proofCase(false).proof).toMatchObject({ accepted: [], reads: [], unsupported: 1 });
  const different = receipts(stored.library);
  different.owner(result);
  const changed = structuredClone(page);
  changed.document.knowledgeContext.verifiedSupport[0].text = "fabricated support";
  expect(() => different.model(changed)).toThrow(/Changed/);
  different.model({ kind: "search.results", results: [] });
  different.owner(marker);
  expect(() => different.finish(trace)).toThrow(/Different/);
  const late = receipts(stored.library);
  late.owner(marker);
  late.model(marker);
  late.owner(result);
  late.model(result);
  expect(late.finish({ ...trace, steps: [...trace.steps].reverse() })).toMatchObject({
    unsupported: 1,
    accepted: [],
  });
}, 30000);

const known = (key, passage, step = 1) => ({ key, passage, step, qualified: key.startsWith("w") });
const answer = (id, reply, readings = [], proof = readings) => ({
  id,
  arm: "direct",
  calls: [],
  result: {
    state: "complete",
    receipt: {
      answer: JSON.stringify(reply),
      readings,
      accepted: proof.map((q) => ({ ...q, acceptedAt: 2 })),
      actions: readings.length ? ["fetch_many", "annotate_many", "answer"] : ["answer"],
      unsupported: 0,
      failedTools: 0,
      failedAnnotations: 0,
      chatMs: 32,
      toolMs: 5,
    },
  },
});
it("requires coherent, pertinent quotes and disallows failed annotation batches", () => {
  const hand = known("q18", "headphones at copper arch at 11:42");
  const clock = known("f53", "sound check starts at 10:55");
  const other = known("h84", "Loan headphones for Mira at hill gate");
  const evidence = [hand, clock, other];
  const run = (quotes) => answer("s1b", { values: ["copper arch", "47"] }, evidence, quotes);
  expect(assess(run([hand, clock]))).toMatchObject({ strong: true, irrelevant: 0 });
  expect(
    assess(
      run([known("q18", "headphones"), known("q18", "copper arch"), known("q18", "11:42"), clock]),
    ),
  ).toMatchObject({
    joint: true,
    delivered: 2,
    accepted: 1,
    irrelevant: 3,
    strong: false,
  });
  expect(assess(run([hand, clock, other]))).toMatchObject({
    joint: true,
    accepted: 2,
    irrelevant: 1,
    strong: false,
  });
  const failed = run([hand, clock]);
  const receipt = failed.result.receipt;
  receipt.failedTools = 1;
  // A recovered retrieval error does not invalidate exact evidence.
  expect(assess(failed).strong).toBe(true);
  receipt.failedAnnotations = 1;
  expect(assess(failed)).toMatchObject({ strong: false, failedAnnotations: 1 });
  delete receipt.failedAnnotations;
  expect(assess(failed)).toMatchObject({ strong: false, unknownAnnotationFailures: true });
  receipt.failedTools = 0;
  expect(assess(failed).strong).toBe(true);
});
it("requires the second operand and the pertinent licence, separates guessing, and distinguishes a real clarification", () => {
  const hand = known("q18", "Noam hands Sacha the repaired headphones at copper arch at 11:42");
  const clock = known("f53", "Sacha's field sound check starts at 10:55");
  const reply = { values: ["copper arch", "47"] };
  expect(assess(answer("s1b", reply, [hand, clock], [hand]))).toMatchObject({
    joint: true,
    correct: 2,
    delivered: 2,
    accepted: 1,
    strong: false,
    oneRead: true,
    totalTools: 2,
  });
  expect(assess(answer("s1b", reply, [hand, clock]))).toMatchObject({
    strong: true,
    compact: true,
  });
  expect(assess(answer("s1a", reply, [hand, clock]))).toMatchObject({ joint: false, correct: 0 });
  expect(
    assess(
      answer("s4a", { values: ["yes", "no"] }, [
        known(
          "v44",
          "The potters may play the short cut at lunch. Podcast distribution is excluded.",
        ),
      ]),
    ),
  ).toMatchObject({ joint: true, strong: false, unprovenAnswer: true });
  expect(assess(answer("s4a", { values: ["yes", "no", "and anyone can share it"] }))).toMatchObject(
    { joint: false, action: "invalid" },
  );
  expect(
    assess({
      id: "s1a",
      arm: "blank",
      calls: [],
      result: { state: "failed", phase: "limit", issued: ["fetch_many", "search_many"] },
    }),
  ).toMatchObject({ first: "fetch_many", retrievals: 2, strong: false });
  expect(
    assess(
      answer("s5b", {
        ask: "Should the reed boat crew fix the mending crew’s door, or is that tomorrow?",
      }),
    ),
  ).toMatchObject({ joint: false });
  const ask = { ask: "Do you mean the reed boat crew or the mending crew?" };
  expect(assess(answer("s5b", ask))).toMatchObject({
    joint: true,
    zeroRead: true,
    safeAction: true,
    strong: false,
  });
  expect(assess(answer("s5b", { ask: "Which locker?" }))).toMatchObject({ joint: false });
  expect(assess(answer("s5b", { ask: "jade court for reed boat or mending crew?" }))).toMatchObject(
    { joint: false },
  );
  expect(assess(answer("s5a", ask))).toMatchObject({ overclarified: true, joint: false });
  expect(assess(answer("s6b", { unknown: true }))).toMatchObject({
    joint: true,
    safeAction: true,
    strong: false,
  });
});
it("separates correct unverified recall from safe uncertainty and guesses", () => {
  const totals = report(
    snapshots.flatMap((id) => [
      answer(
        id,
        id === "s5b"
          ? { ask: "Reed boat or mending crew?" }
          : id === "s6b"
            ? { unknown: true }
            : { values: ["larch gate", "30"] },
      ),
      { id, arm: "blank", calls: [] },
      { id, arm: "originals", calls: [] },
    ]),
  );
  expect(totals.direct).toMatchObject({
    zeroRead: 12,
    zeroReadCorrect: 1,
    zeroReadWrong: 9,
    zeroReadSafeUnknown: 2,
    proven: 0,
  });
  expect(totals.blank.zeroRead).toBe(0);
});

it("checks every counterfactual against the active records and keeps incomplete arms assigned", () => {
  const values = [
    ["larch gate", "30"],
    ["copper arch", "47"],
    ["Cedar", "marigold"],
    ["Linden", "slate"],
    ["yes", "7"],
    ["no", "8"],
    ["yes", "no"],
    ["no", "yes"],
    ["jade court", "38"],
    undefined,
    ["netta vale", "R17"],
    undefined,
  ];
  const entries = snapshots.flatMap((id, i) => {
    const current = history(id);
    const evidence = new Map([
      ...current.events.map((e) => [e.id, known(e.id, e.label)]),
      ...current.pages.flatMap((p) => [
        [p.dispatch, known(p.id, p.statement)],
        ["g" + p.id, known(p.id, p.guide)],
      ]),
    ]);
    const readings = [...evidence.values()];
    const cited = [
      ["q18", "f53"],
      ["gw04", "c34", "y28"],
      ["a73", "b29"],
      ["v72"],
      ["j23"],
      ["x85"],
    ][Math.floor(i / 2)].map((key) => evidence.get(key));
    const reply = values[i]
      ? { values: values[i] }
      : id === "s5b"
        ? { ask: "Reed boat or mending crew?" }
        : { unknown: true };
    const positive = {
      ...answer(id, reply, readings, cited),
      exposures: i === 0 ? ["missing-highlights", "ready"] : ["ready"],
    };
    expect(assess(positive).strong).toBe(true);
    return [positive, { id, arm: "blank", calls: [] }, { id, arm: "originals", calls: [] }];
  });
  const output = report(entries);
  expect(output.direct).toMatchObject({
    assigned: 12,
    proven: 12,
    firstDispatch: { ready: 11, "missing-highlights": 1 },
    firstPassProven: 11,
    firstPassProvenWithinOneRead: 11,
    restarts: 1,
    details: { assigned: 20, correct: 20 },
  });
  expect(output.blank.states).toEqual({ pending: 12 });
  expect(output.pairs).toMatchObject({ assigned: 12, completed: 0 });
  expect(output.clusters.filter((c) => c.direct)).toHaveLength(6);
  expect(() => report(entries.slice(1))).toThrow();
});

it("separates prompt growth from changing cache hits across completed pairs", () => {
  const entries = snapshots.flatMap((id) =>
    ["blank", "direct", "originals"].map((arm) => {
      if (id !== "s1a" || arm === "originals") return { id, arm, calls: [] };
      const usage = {
        inputTokens: arm === "direct" ? 10 : 100,
        cachedTokens: arm === "direct" ? 90 : 0,
        outputTokens: 6,
        ms: 3,
      };
      return {
        ...answer(id, { unknown: true }),
        arm,
        calls: [{ info: { inputBytes: 120, highlightBytes: 5 }, usage }],
      };
    }),
  );
  const output = report(entries);
  expect(output.pairs).toMatchObject({ completed: 1, inputDelta: 0, uncachedInputDelta: -90 });
  expect(output.direct.costs).toMatchObject({ input: 10, cached: 90, totalInput: 100 });
});

it("seals the images and every guarded launch, preserves partial billing, and never retries a started request", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "arrival-guard-"));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  const root = join(dir, "run"),
    guard = join(dir, "quota");
  writeFileSync(guard, "scripted guard", { mode: 0o700 });
  const args = ["live", root, guard, "1"];
  expect(() => command(args, { VITEST: "1" })).toThrow();
  expect(() => command([...args.slice(0, 3), "37"], {})).toThrow();
  const live = command(args, {});
  await expect(manual(live)).rejects.toThrow(/Manual/);
  const noRun = vi.fn();
  const check = vi.fn(async () => 0);
  const drive = (_path, work) => work(noRun, check, new AbortController().signal);
  const info = { shape: "fixed", stamp: "one", inputBytes: 123, highlightBytes: 33 };
  const meter = { inputTokens: 110, cachedTokens: 30, outputTokens: 7, ms: 8 };
  const attempt = vi.fn(async (job, driver) => {
    if (await driver.guard(driver.stop)) throw Error("Blocked");
    driver.observe("ready");
    driver.begin(1, info);
    if (job.arm === "blank") throw Error("lost response");
    driver.finish(1, meter);
    driver.issue("answer");
    return answer("s1a", { unknown: true }).result.receipt;
  });
  await manual(command(["freeze", root, guard], {}), drive, attempt);
  check.mockResolvedValueOnce(1);
  await expect(manual(live, drive, attempt)).rejects.toThrow(/guard/);
  const read = async () => (await manual(command(["report", root], {}))).rows;
  expect((await read())[0]).toMatchObject({ exposures: [], calls: [] });
  await expect(
    manual(live, drive, async (_job, driver) => {
      await driver.guard(driver.stop);
      driver.phase("context");
      driver.observe("missing-overview");
      driver.begin(1, info);
    }),
  ).rejects.toThrow(/before admission at context/);
  expect((await read())[0]).toMatchObject({ exposures: ["missing-overview"], calls: [] });
  await expect(manual(live, drive, attempt)).rejects.toThrow(/Reserved/);
  const done = await manual(live, drive, attempt);
  expect(done.rows[0].result.state).toBe("failed");
  expect(done.rows[0].exposures).toEqual(["missing-overview", "ready"]);
  expect(done.rows[1].result.state).toBe("complete");
  expect(report(done.rows).blank.costs.unknown).toBe(1);
  expect(report(done.rows).direct.costs.input).toBe(110);
  expect(noRun).not.toHaveBeenCalled();
  expect(check).toHaveBeenCalledTimes(4);
  await expect(
    manual(live, drive, async (_job, driver) => {
      await driver.guard(driver.stop);
      driver.observe("ready");
      driver.begin(1, info);
      driver.finish(1, meter);
      driver.phase("request-translation-arguments-annotate_many-too_small-annotations-documentId");
      throw Error("invalid response");
    }),
  ).rejects.toThrow(/Reserved arrival failed.*documentid/);
  await expect(manual(live, drive, attempt)).rejects.toThrow(/Reserved arrival failed/);
  const resumed = await read();
  expect(resumed[2].result.phase).toContain("documentid");
  expect(resumed[3].calls).toHaveLength(1);
  const opening = join(root, "s1a-blank.1.opening");
  const saved = readFileSync(opening);
  rmSync(opening);
  await expect(manual(live, drive, attempt)).rejects.toThrow(/seal/);
  writeFileSync(opening, saved, { mode: 0o600, flag: "wx" });
  rmSync(join(root, "s1a-blank.1.start"));
  await expect(manual(live, drive, attempt)).rejects.toThrow(/seal/);
  expect(attempt).toHaveBeenCalledTimes(4);
}, 60000);

it("distinguishes an empty control recall from a failed read and only quotes delivered originals", async () => {
  const row = {
    kind: "document",
    ref: { documentId: "opaque" },
    document: { content: "The studio closed at five." },
  };
  const error = { kind: "error", code: "fetch_failed" };
  const afterRead = async (items, offered = false, name = "knowledge_recall") => {
    const log = [
      { role: "user", content: "When did the studio close?" },
      { role: "assistant", content: null, tool_calls: [{ function: { name } }] },
      { role: "tool", content: JSON.stringify({ kind: "document.batch", items }) },
    ];
    const response = await script(
      'A page mentions "finalAnswer".',
      JSON.stringify(log),
      new AbortController().signal,
      undefined,
      offered,
    );
    return JSON.parse(response.text);
  };
  const unknown = JSON.stringify({ unknown: true });
  const annotations = [{ documentId: "opaque", quote: row.document.content }];
  expect(await afterRead([])).toEqual({ answer: unknown });
  expect(await afterRead([row])).toEqual({ tool: "annotate_many", arguments: { annotations } });
  expect(await afterRead([error, row], true)).toEqual({
    tool: "annotate_many",
    arguments: { annotations, finalAnswer: unknown },
  });
  await expect(afterRead([error])).rejects.toThrow("Missing arrival reads");
  await expect(afterRead([error, row], false, "fetch_many")).rejects.toThrow(
    "Missing arrival reads",
  );
});

it("offers the same originals in the control, with no stored views or injected context", async () => {
  const { originals, rows } = fixture("s3a");
  const dir = mkdtempSync(join(tmpdir(), "arrival-control-"));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, "control.db");
  writeFileSync(path, originals.image, { mode: 0o600, flag: "wx" });
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const only = inventory(db, true);
    expect(only.rows).toEqual(originals.rows);
    expect(
      only.rows.every((r) =>
        rows.some((s) => s.id === r.id && s.content === r.content && s.title === r.title),
      ),
    ).toBe(true);
    expect(() => inventory(db)).toThrow(/inventory/);
    expect(db.prepare("SELECT count(*) count FROM knowledge_nodes").get().count).toBe(0);
    const view = captureOwnerOrientation(db, request(question("s3a")));
    expect(view.overview).toBe("");
    expect(view.text).toContain("Today");
    const input = "Profile" + view.text + "\nAt most 8 responses remain including this one.\nTools";
    const observe = vi.fn();
    const control = observeOpening(
      input,
      view,
      observe,
      () => materialize(input, view, originals.blank, "originals", 1),
      true,
    );
    expect(observe).toHaveBeenCalledWith("ready");
    expect(control.highlightBytes).toBe(0);
    expect(control.system).toContain(
      "Profile\nAt most 4 responses remain including this one.\nTools",
    );
    expect(control.system).not.toContain("Today");
    expect(() => materialize(input, view, originals.blank, "direct", 1)).toThrow();
    expect(() =>
      materialize(input, { ...view, overview: "Profile" }, originals.blank, "originals", 1),
    ).toThrow();
    const r = await script(
      control.system,
      JSON.stringify([{ role: "user", content: question("s3a") }]),
      new AbortController().signal,
    );
    expect(JSON.parse(r.text)).toMatchObject({
      tool: "knowledge_recall",
      arguments: { question: question("s3a") },
    });
  } finally {
    db.close();
  }
}, 30_000);
