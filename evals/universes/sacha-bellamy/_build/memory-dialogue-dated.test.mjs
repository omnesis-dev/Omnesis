// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi, onTestFinished } from "vitest";
import {
  compareDated,
  datedJournal,
  datedReport,
  runDated,
} from "../../../brain-life/dialogue-dated.mts";
import { dialogueDocuments } from "../../../brain-life/dialogue-documents.mts";
import { prepareRegrade } from "../../../brain-life/dialogue-grade.mts";
import { assignment, dryGrade } from "../../../brain-life/dialogue-judge.mts";
import { MODEL, puppet } from "../../../brain-life/dialogue-protocol.mts";
import { journal, settings } from "../../../brain-life/dialogue-run.mts";
import { datedDevelopment, datedInputs } from "../../../brain-life/dialogue-dated-input.mts";

const { gateway, bridge } = vi.hoisted(() => ({ gateway: vi.fn(), bridge: vi.fn() }));
vi.mock("../../../brain-life/dialogue-gateway.mts", () => ({ runConversation: gateway }));
vi.mock("../../../brain-life/dialogue-bridge.mts", () => ({ withModel: bridge }));

const first = "2026-02-01T12:00:00.000Z";
const second = "2026-02-02T12:00:00.000Z";
const last = "2026-02-03T12:00:00.000Z";

function source(id, body, dates = {}) {
  return { id, title: "Object register", channel: "fixture", body, at: first, ...dates };
}
const originals = [
  source("shelf", "Top row", { deleted: second }),
  source("shelf", "Middle row", { at: second, replyTo: "discarded" }),
  source("repair", "Ceramic seal", { arrived: second, deleted: last }),
  source("discarded", "Superseded record", { arrived: second, deleted: second }),
  source("later", "Later change", { at: last }),
];
const probe = (id, asOf, anchor) => ({
  id,
  question: "Where is the jug?",
  asOf,
  answer: "Reference only",
  kind: "history",
  evidence: [{ key: "shelf", part: "native", anchor }],
});
const cases = [
  probe("early", first, "Top row"),
  probe("change", second, "Middle row"),
  probe("late", last, "Middle row"),
];

it("builds each gateway from its own dated population with changes applied before ranking", () => {
  const data = datedInputs(originals, cases);
  const early = data.rowsFor("early");
  expect(early).toEqual([
    { id: "shelf", title: "Object register", content: "Top row", created: first, updated: first },
  ]);
  const atChange = data.rowsFor("change");
  expect(atChange).toEqual([
    {
      id: "repair",
      title: "Object register",
      content: "Ceramic seal",
      created: first,
      updated: second,
    },
    {
      id: "shelf",
      title: "Object register",
      content: "Middle row",
      created: second,
      updated: second,
    },
  ]);
  expect(data.rowsFor("late").map((r) => r.id)).toEqual(["shelf", "later"]);
  atChange[1].content = "Carried across chat";
  expect(data.rowsFor("change")[1].content).toBe("Middle row");
  expect(data.rowsFor("early")).toEqual(early);
  expect(() => data.rowsFor("unknown")).toThrow();
  for (const [index, { question, asOf }] of data.probes.entries()) {
    expect(question).toContain(cases[index].question);
    expect(question).toContain(asOf);
    expect(question).toContain("UTC");
    expect(question).not.toContain(cases[index].answer);
    expect(question).not.toContain(cases[index].evidence[0].anchor);
  }
});

it("refuses malformed timelines and invisible anchors without adding any missing evidence", () => {
  for (const extra of [
    source("shelf", "Conflicting edition"),
    source("other", "Bad arrival", { arrived: "invalid" }),
    source("other", "Bad source time", { at: "invalid", arrived: first }),
    source("other", "Negative window", { arrived: second, deleted: first }),
  ])
    expect(() => datedInputs([...originals, extra], cases)).toThrow();
  for (const probes of [
    [probe("early", first, "Middle row")],
    [probe("late", last, "Top row")],
    [probe("invalid", "invalid", "Top row")],
    [cases[0], cases[0]],
  ])
    expect(() => datedInputs(originals, probes)).toThrow();
});

it("checks all 60 transfer development cutoffs against the live source intervals", () => {
  const data = datedDevelopment();
  expect(data.probes.length).toBe(60);
  expect(data.probes.flatMap((p) => p.gold).length).toBe(155);
  for (const { id, asOf, kind, gold, originals } of data.probes) {
    expect(/^[a-f0-9]{14}$/.test(id)).toBe(true);
    expect(gold.length === 0, id).toBe(kind === "absent");
    const rows = data.rowsFor(id);
    expect(rows.length).toBe(originals);
    const visible = new Map(rows.map((r) => [r.id, r]));
    expect(visible.size === rows.length, id).toBe(true);
    expect(
      rows.every((row) => row.updated <= asOf),
      id,
    ).toBe(true);
    expect(
      gold.every((g) => visible.get(g.id)?.content.includes(g.anchor)),
      id,
    ).toBe(true);
  }
});

// Use the real dialogue state machine and quotation ledger. These two
// substitutes cannot launch a subprocess, contact a gateway or run inference.
function rig(citationFields = {}) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "dated-dialogue-")));
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const previous = process.exitCode;
  onTestFinished(() => {
    stdout.mockRestore();
    stderr.mockRestore();
    process.exitCode = previous;
    rmSync(scratch, { recursive: true, force: true });
  });
  const check = vi.fn(async () => 0);
  const chats = [];
  const grades = [];
  const usage = { inputTokens: 7, cachedTokens: 2, outputTokens: 3 };
  bridge.mockReset().mockImplementation(async (guard, work) => {
    await work(
      async (system, input, signal) => {
        const packet = JSON.parse(input);
        if (Array.isArray(packet)) {
          chats.push(packet);
          return { ...(await puppet(system, input, signal)), ...usage };
        }
        grades.push(packet);
        return {
          ...usage,
          text: JSON.stringify({
            id: packet.id,
            verdict: "correct",
            action: "answer",
            namesAlternatives: false,
            asksWhich: false,
            supported: true,
            reason: "Confirmed in the supplied quotation.",
          }),
        };
      },
      guard ? check : undefined,
      new AbortController().signal,
    );
  });
  gateway.mockReset().mockImplementation(async (rows, question, session, signal) => {
    const row = rows.find((r) => r.id === "shelf");
    const ref = { documentId: "opaque", sourceId: "fixture", sourceType: "fixture" };
    const roster = dialogueDocuments(new Map([[ref.documentId, row]]), ref.sourceId, {
      documentId: "root",
      sourceId: "knowledge",
      nodeId: "root-node",
      content: "Orientation",
    });
    const messages = [
      { role: "system", content: "Owner chat" },
      { role: "user", content: question },
    ];
    const tools = ["knowledge_recall", "search_many", "annotate_many"].map((name) => ({
      type: "function",
      function: {
        name,
        description: "",
        parameters: { type: "object", additionalProperties: true },
      },
    }));
    const next = async () =>
      (await session.complete({ model: MODEL, tools, messages }, signal, roster)).choices[0]
        .message;
    const steps = [];
    const tool = async (result, step) => {
      const message = await next();
      const call = message.tool_calls[0];
      const args = JSON.parse(call.function.arguments);
      steps.push({
        tool: call.function.name,
        args,
        hits: [],
        reads: [],
        errors: [],
        ms: 0,
        ...step,
      });
      messages.push(message, {
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
    };
    await tool(
      {
        kind: "document.batch",
        items: [{ kind: "document", ref, document: { id: ref.documentId, content: row.content } }],
      },
      { reads: [{ id: row.id, body: row.content }] },
    );
    await tool(
      { kind: "search.batch", items: [{ kind: "search.results", results: [ref] }] },
      { hits: [row.id] },
    );
    await tool(
      {
        kind: "annotate.batch",
        items: [{ kind: "annotate.recorded", ref, documentId: ref.documentId, quote: row.content }],
      },
      { citations: 1 },
    );
    const answer = (await next()).content;
    return {
      chatMs: 0,
      trace: {
        answer,
        steps,
        citations: [{ id: row.id, quote: steps[2].args.annotations[0].quote, ...citationFields }],
      },
    };
  });
  const options = (name, mode = "live") =>
    settings(
      [
        mode,
        join(scratch, name),
        "next",
        ...(mode === "live" ? [join(scratch, "missing-guard")] : []),
        "2",
      ],
      {},
    );
  return { options, check, chats, grades };
}

it("keeps as-of questions and visible records isolated from grading keys and prior chats", async () => {
  const { options, chats, grades, check } = rig();
  const data = datedInputs(
    originals,
    cases.slice(0, 2).map((p, i) => ({ ...p, id: String(i + 1).padStart(14, "0") })),
  );
  const live = options("arm");
  await runDated("capture", live, data);
  expect(gateway).toHaveBeenCalledTimes(2);
  const [a, b] = gateway.mock.calls;
  expect(a[2]).not.toBe(b[2]);
  expect(a[0]).toEqual(data.rowsFor(data.probes[0].id));
  expect(b[0]).toEqual(data.rowsFor(data.probes[1].id));
  expect(chats[0]).toEqual([{ role: "user", content: data.probes[0].question }]);
  expect(chats[4]).toEqual([{ role: "user", content: data.probes[1].question }]);
  expect(JSON.stringify(chats)).not.toContain("Reference only");
  expect(JSON.stringify(chats.slice(0, 4))).not.toContain("Middle row");
  expect(JSON.stringify(chats.slice(4))).not.toContain("Top row");
  expect(check).toHaveBeenCalledTimes(8);
  await runDated("grade", live, data);
  expect(grades).toHaveLength(0);
  await runDated("grade", options("arm", "dry"), data);
  await runDated("grade", live, data);
  await runDated("grade", live, data);
  await runDated("capture", live, data);
  expect(grades).toHaveLength(2);
  expect(grades[0].reference).toBe("Reference only");
  expect(grades[0].citations).toEqual([
    { source: "S1", quote: "Top row", title: "Object register", sourceAt: first, visibleAt: first },
  ]);
  expect(grades[1].citations).toEqual([
    {
      source: "S1",
      quote: "Middle row",
      title: "Object register",
      sourceAt: second,
      visibleAt: second,
    },
  ]);
  expect(grades[1].question).toContain(second);
  expect(check).toHaveBeenCalledTimes(10);
  const report = datedReport(live.root, data);
  expect(report).toMatchObject({
    split: "stream-transfer-dev",
    chat: { attempted: 2, finished: 2, calls: 8, input: 56, cached: 16, output: 24, p50ChatMs: 0 },
    judge: { version: "originals-v2", calls: 2, graded: 2, input: 14, acceptedProof: 2, unsafe: 0 },
    cases: [
      { state: "graded", asOf: first, originals: 1, acceptedProof: true },
      { state: "graded", asOf: second, originals: 2, acceptedProof: true },
    ],
  });
  expect(JSON.stringify(report)).not.toContain("Reference only");
  const other = options("second");
  await runDated("capture", other, data);
  const comparison = compareDated([live.root, other.root], data);
  expect(comparison).toMatchObject({
    split: "stream-transfer-dev",
    roster: { both: 2 },
    before: { judge: { acceptedProof: 2 } },
    after: { judge: { ungraded: 2 } },
  });
});

it("joins only the available edition and never promotes agent notes, authors or dates to evidence", async () => {
  const { options, grades } = rig({
    quoteAuthor: "Asserted sender",
    quoteIsSelf: true,
    note: "Asserted approval",
    title: "Made-up heading",
    sourceAt: last,
  });
  const data = datedInputs(
    [
      source("shelf", "Top row", {
        arrived: second,
        deleted: last,
        title: "Reply from the workshop",
      }),
      source("shelf", "Top row", { at: last, title: "Future replacement" }),
      source("other", "Top row", { title: "Uncited title" }),
    ],
    [probe("late", second, "Top row")],
  );
  const live = options("delayed");
  await runDated("capture", live, data);
  await runDated("grade", options("delayed", "dry"), data);
  await runDated("grade", live, data);
  expect(grades).toHaveLength(1);
  expect(grades[0].citations).toEqual([
    {
      source: "S1",
      quote: "Top row",
      title: "Reply from the workshop",
      sourceAt: first,
      visibleAt: second,
    },
  ]);
  expect(JSON.stringify(grades[0])).not.toMatch(
    /Asserted|Made-up|Future replacement|Uncited title/,
  );
  expect(JSON.stringify(grades[0])).not.toContain(last);
});

it("rejects mixed dated assignments before reserving work or opening a gateway", async () => {
  const { options } = rig();
  const live = options("mixed");
  const early = datedInputs(originals, [cases[0]]);
  const later = datedInputs(originals, [{ ...cases[1], id: cases[0].id, answer: "Later key" }]);
  for (const replacement of [
    { pool: later.pool },
    { probes: later.probes },
    { references: later.references },
    { rowsFor: later.rowsFor },
  ]) {
    const mixed = { ...early, ...replacement };
    await expect(runDated("capture", live, mixed)).rejects.toThrow(/assignment/);
    await expect(runDated("grade", live, mixed)).rejects.toThrow(/assignment/);
    expect(() => datedReport(live.root, mixed)).toThrow(/assignment/);
    expect(() => compareDated([live.root, live.root], mixed)).toThrow(/assignment/);
  }
  expect(existsSync(live.root)).toBe(false);
  expect(bridge).not.toHaveBeenCalled();
  expect(gateway).not.toHaveBeenCalled();
});

it("keeps historical dated grades readable while judging the same chat under the new rubric", async () => {
  const { options, grades, check } = rig();
  const data = datedInputs(originals, [cases[0]]);
  const old = options("old");
  await runDated("capture", old, data);
  const oldLog = datedJournal(old.root, "existing", data);
  dryGrade(oldLog, assignment(oldLog, data.probes[0], data.references.get("early")));
  await runDated("grade", old, data);
  const before = datedReport(old.root, data);
  expect(before.judge).toMatchObject({ version: "quotes-v1", graded: 1 });
  expect(grades[0].citations).toEqual([{ source: "S1", quote: "Top row" }]);
  const fresh = options("fresh");
  prepareRegrade(old.root, fresh.root, data);
  expect(datedReport(fresh.root, data).judge).toMatchObject({ version: null, calls: 0 });
  await runDated("grade", options("fresh", "dry"), data);
  await runDated("grade", fresh, data);
  expect(datedReport(fresh.root, data).judge).toMatchObject({ version: "originals-v2", graded: 1 });
  expect(grades[1].citations).toEqual([
    {
      source: "S1",
      quote: "Top row",
      title: "Object register",
      sourceAt: first,
      visibleAt: first,
    },
  ]);
  expect(datedReport(old.root, data)).toEqual(before);
  expect(gateway).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledTimes(6);
});

it("keeps a captured cutoff, proof and grading key stable across dry and paid grading", async () => {
  const { options, grades } = rig();
  const live = options("stable");
  const data = datedInputs(originals, [cases[0]]);
  await runDated("capture", live, data);
  for (const [target, key, replacement] of [
    [data.pool, "timeline", "later"],
    [data.probes, "length", 0],
    [data.probes[0], "asOf", second],
    [data.probes[0].gold, "length", 0],
    [data.probes[0].gold[0], "anchor", "Middle row"],
    [data, "rowsFor", () => []],
  ])
    expect(Reflect.set(target, key, replacement)).toBe(false);
  data.references.set("early", "Wrong key");
  await runDated("grade", options("stable", "dry"), data);
  data.references.delete("early");
  await runDated("grade", live, data);
  expect(grades).toHaveLength(1);
  expect(grades[0]).toMatchObject({
    question: expect.stringContaining(first),
    reference: "Reference only",
    anchors: [{ source: "S1", anchor: "Top row" }],
  });
  expect(datedReport(live.root, data).cases[0]).toMatchObject({ asOf: first, state: "graded" });
});

it("keeps interrupted attempts, refuses changed cutoffs and separates dry, live and static custody", async () => {
  const { options } = rig();
  const data = datedInputs(originals, [cases[0]]);
  const dry = options("sandbox", "dry");
  const log = datedJournal(dry.root, "dry", data);
  log.reserve("early", 1);
  await runDated("capture", dry, data);
  expect(bridge).not.toHaveBeenCalled();
  expect(datedReport(dry.root, data).chat).toMatchObject({ interrupted: 1, unknownUsage: 1 });
  await expect(runDated("grade", options("sandbox"), data)).rejects.toThrow(/puppet/);
  expect(() => datedJournal(dry.root, "live", data)).toThrow(/Incompatible/);
  expect(() => journal(dry.root, "existing", data.pool, data.probes)).toThrow(/Incompatible/);
  for (const edit of [{ asOf: "2026-02-01T13:00:00Z" }, { answer: "Changed reference" }]) {
    const altered = datedInputs(originals, [{ ...cases[0], ...edit }]);
    expect(() => datedReport(dry.root, altered)).toThrow(/Incompatible/);
  }
  expect(() => settings(["live", dry.root, "next", "/guard"], { CI: "true" })).toThrow();
  expect(() => settings(["live", dry.root, "next"], {})).toThrow();
});

it("fails closed before ingestion if the live runner loses its guard", async () => {
  const { options } = rig();
  const data = datedInputs(originals, [cases[0]]);
  bridge.mockImplementationOnce(async (_guard, work) =>
    work(puppet, undefined, new AbortController().signal),
  );
  await expect(runDated("capture", options("missing"), data)).rejects.toThrow(
    /Missing quota guard/,
  );
  expect(gateway).not.toHaveBeenCalled();
});
