// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatCognitionRunEnvelope } from "@omnesis/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { MODEL } from "../../../brain-life/dialogue-protocol.mts";
import { runOpen, writerFingerprint } from "../../../brain-life/open/index.mts";
import {
  checkedEpisodes,
  hash,
  stagedEpisodes,
  reviewTimes,
  readOpen,
  reserveCapture,
} from "../../../brain-life/open/records.mts";
import { session } from "../../../brain-life/open/transport.mts";
import { scripted } from "../../../brain-life/open/dry.mts";

it("binds the writer to readiness, review, and saved-action helpers", () => {
  const baseline = writerFingerprint((path) => path);
  for (const helper of ["reader-ready.mts", "source-review-group.ts", "runtime/tools.ts"]) {
    expect(writerFingerprint((path) => (path.endsWith(helper) ? "changed" : path))).not.toBe(
      baseline,
    );
  }
});

const at = "2026-06-05T11:00:00.000Z";
const source = {
  id: "key-outside-prompt",
  body: "A private workshop note.",
  title: "Workshop",
  at,
};
const episodes = [{ at, upsert: [source], maxRuns: 1 }];
it("gives admission, source work and joint selection separate clock instants without seeing the future", () => {
  const testWindow = checkedEpisodes([
    { at, upsert: [{ ...source, at: "2026-06-05T10:49:59.000Z" }] },
  ]);
  const staged = stagedEpisodes(testWindow);
  expect(reviewTimes(staged[0]).map((ms) => new Date(ms).toISOString())).toEqual([
    "2026-06-05T10:50:00.000Z",
    "2026-06-05T10:58:00.000Z",
    at,
  ]);
  expect(reviewTimes(testWindow[0])).toEqual([Date.parse(at)]);
  expect(testWindow[0]).not.toHaveProperty("receivedAt");
  expect(() => stagedEpisodes(episodes)).toThrow(/publication/);
  expect(() =>
    stagedEpisodes([
      ...testWindow,
      { at: "2026-06-05T11:07:00.000Z", upsert: [], remove: [source.id] },
    ]),
  ).toThrow(/clock/);
  expect(() => checkedEpisodes([{ ...staged[0], receivedAt: "2026-06-05T10:59:59.000Z" }])).toThrow(
    /clock/,
  );
  const fixture = JSON.parse(
    readFileSync(new URL("../../../brain-life/open/episodes.json", import.meta.url), "utf8"),
  );
  expect(stagedEpisodes(fixture)).toHaveLength(6);
});

const next = "knowledge_next_frontier";
const signal = new AbortController().signal;
const finish = { answer: "All offered work is resolved." };
const invoke = { tool: next, arguments: {} };
function packet(runId = "run_1", attempt = 1) {
  const prompt =
    formatCognitionRunEnvelope({ runId, attempt, kind: "synthesis" }) +
    "\nMaintain the evidence-backed synthesis graph for this batch.";
  return {
    model: MODEL,
    messages: [
      { role: "system", content: "Tool directions" },
      { role: "user", content: prompt },
    ],
    tools: [next, "run_sql", "external_message"].map((name) => ({
      type: "function",
      function: { name, description: "Tool", parameters: { type: "object" } },
    })),
  };
}
function follow(response) {
  const body = packet();
  const assistant = response.choices[0].message;
  body.messages.push(assistant, {
    role: "tool",
    tool_call_id: assistant.tool_calls[0].id,
    content: '{"kind":"structured","data":{"done":true,"items":[]}}',
  });
  return body;
}
function fixture({
  actions = [invoke, finish],
  guard = 0,
  maxCalls = 5,
  active = () => true,
  limit = signal,
} = {}) {
  const parent = mkdtempSync(join(realpathSync(tmpdir()), "open-bench-"));
  onTestFinished(() => rmSync(parent, { force: true, recursive: true }));
  const root = join(parent, "capture");
  const config = { mode: "live", root, maxCalls, guard: "/not-executed" };
  const log = reserveCapture(config, episodes, "fixture", "a".repeat(64));
  const check = vi.fn(async () => guard);
  let index = 0;
  const run = vi.fn(async (system, input, _signal, schema) => {
    expect(existsSync(join(root, "start-" + (index + 1)))).toBe(true);
    const rendered = JSON.stringify([system, input, schema]);
    for (const hidden of [source.id, source.body, root, "run_sql", "external_message"])
      expect(rendered).not.toContain(hidden);
    const action = actions[index++];
    if (action instanceof Error) throw action;
    return {
      text: JSON.stringify({ next: action }),
      inputTokens: 20,
      cachedTokens: 5,
      outputTokens: 4,
    };
  });
  const gate = session(log, { run, check }, maxCalls);
  gate.arm(0, 1, limit, active);
  function record(tools = [{ tool: next }], status = "completed") {
    log.step(0, {
      at,
      documents: [{ key: source.id, id: "app-1", removed: false, version: "v1" }],
      pages: [],
      runs: [{ id: "run_1", attempts: 1, status, tools }],
    });
    log.seal();
  }
  return { root, config, log, gate, run, check, record };
}

it("refuses an unbound live writer before reserving a capture and keeps legacy reports readable", async () => {
  const parent = mkdtempSync(join(realpathSync(tmpdir()), "open-catalog-"));
  onTestFinished(() => rmSync(parent, { force: true, recursive: true }));
  const config = { root: join(parent, "capture"), mode: "live", maxCalls: 5, guard: "/unused" };
  for (const stamp of [undefined, "bogus"])
    expect(() => reserveCapture(config, episodes, "test", stamp)).toThrow();
  expect(existsSync(config.root)).toBe(false);
  const legacy = fixture();
  const first = await legacy.gate.complete(packet(), signal);
  await legacy.gate.complete(follow(first), signal);
  legacy.gate.disarm();
  legacy.record();
  const file = join(legacy.root, "run");
  const header = JSON.parse(readFileSync(file, "utf8"));
  delete header.catalog;
  header.format = "open-v1";
  writeFileSync(file, JSON.stringify(header));
  const seal = join(legacy.root, "complete");
  const sums = JSON.parse(readFileSync(seal, "utf8"));
  sums.run = hash(JSON.stringify(header));
  writeFileSync(seal, JSON.stringify(sums));
  expect(readOpen(legacy.root, episodes)).toMatchObject({ format: "open-v1" });
});

it("replays ordered guards, spend and tool receipts without evaluator fields", async () => {
  const { root, gate, run, check, record, config } = fixture();
  const first = await gate.complete(packet(), signal);
  const result = await gate.complete(follow(first), signal);
  expect(result.usage.prompt_tokens).toBe(25);
  expect(check).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledTimes(2);
  for (const [instructions, input] of run.mock.calls) {
    expect(instructions).toContain("An external gateway executes the function you select");
    expect(instructions).toContain("Tool directions");
    expect(instructions).toContain(next);
    expect(JSON.parse(input).availableFunctions).toEqual([next]);
    expect(JSON.parse(input).assignment).toEqual(packet().messages[1]);
    expect(instructions).toContain("executedCalls");
  }
  expect(JSON.parse(run.mock.calls[0][1]).executedCalls).toEqual([]);
  expect(JSON.parse(run.mock.calls[1][1]).executedCalls).toEqual([
    { ...invoke, result: JSON.parse(follow(first).messages.at(-1).content) },
  ]);
  gate.disarm();
  record();
  const read = readOpen(root, episodes);
  expect(read).toMatchObject({ format: "open-v2", catalog: "a".repeat(64) });
  expect(read.turns.map((t) => [t.tool, t.round, t.usage.outputTokens])).toEqual([
    [next, 1, 4],
    [null, 2, 4],
  ]);
  expect(read.turns[0].menu).toContain(next);
  expect(read.turns[0].menu).not.toContain("run_sql");
  expect(read.turns[0].toolBytes).toBeGreaterThan(0);
  expect(read.turns[0].definitionBytes).toEqual([read.turns[0].toolBytes - 2]);
  expect(read.turns[1].closing).toBe(finish.answer);
  expect(read.steps[0].documents[0]).toMatchObject({ key: source.id, id: "app-1" });
  expect(() => reserveCapture(config, episodes, "fixture")).toThrow();
  expect(() =>
    readOpen(root, [{ ...episodes[0], upsert: [{ ...source, title: "Another workshop" }] }]),
  ).toThrow(/Episode/);
  const step = join(root, "step-0");
  if (process.platform !== "win32") {
    chmodSync(step, 0o644);
    expect(() => readOpen(root, episodes)).toThrow(/private/);
    chmodSync(step, 0o600);
  }
  writeFileSync(step, readFileSync(step, "utf8") + " ");
  expect(() => readOpen(root, episodes)).toThrow(/changed/);
});

it.each([1, null])("stops before a reservation on quota result %s", async (guard) => {
  const { gate, run, root, check } = fixture({ guard });
  await expect(gate.complete(packet(), signal)).rejects.toThrow(/quota/);
  await expect(gate.complete(packet(), signal)).rejects.toThrow();
  expect(check).toHaveBeenCalledTimes(1);
  expect(run).not.toHaveBeenCalled();
  expect(existsSync(join(root, "start-1"))).toBe(false);
});

it.each([
  new Error("cancelled"),
  { ...invoke, answer: "Ambiguous" },
  { answer: " " },
  { ...invoke, arguments: "{bad}" },
  { ...invoke, tool: "external_message" },
  { ...invoke, arguments: "[]" },
])("seals off an unknown or invalid launch", async (action) => {
  const { root, config, gate, run } = fixture({ actions: [action] });
  await expect(gate.complete(packet(), signal)).rejects.toThrow();
  await expect(gate.complete(packet(), signal)).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
  expect(existsSync(join(root, "start-1"))).toBe(true);
  expect(existsSync(join(root, "finish-1"))).toBe(false);
  const rejected = join(root, "rejected-1");
  if (action instanceof Error) expect(existsSync(rejected)).toBe(false);
  else
    expect(JSON.parse(readFileSync(rejected, "utf8"))).toMatchObject({
      usage: { inputTokens: 20, cachedTokens: 5, outputTokens: 4 },
    });
  expect(() => readOpen(root, episodes)).toThrow();
  expect(() => reserveCapture(config, episodes, "fixture")).toThrow();
});

it("cancels a stuck inventory check before any quota reservation", async () => {
  const pending = Promise.withResolvers();
  const { gate, run, check, root } = fixture({ active: () => pending.promise });
  const stop = new AbortController();
  const exchange = gate.complete(packet(), stop.signal);
  stop.abort();
  await expect(exchange).rejects.toThrow();
  expect(check).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(existsSync(join(root, "start-1"))).toBe(false);
}, 1500);

it("waits for the inventory and checks it again after the quota response", async () => {
  for (const changedAt of [0, 1]) {
    const ready = Promise.withResolvers();
    const active = vi.fn().mockReturnValueOnce(ready.promise).mockResolvedValue(false);
    const { gate, run, check } = fixture({ active });
    const pending = gate.complete(packet(), signal);
    await Promise.resolve();
    expect(check).not.toHaveBeenCalled();
    ready.resolve(changedAt === 1);
    await expect(pending).rejects.toThrow();
    expect(check).toHaveBeenCalledTimes(changedAt);
    expect(run).not.toHaveBeenCalled();
  }
});

it("rejects concurrent requests, replay, stale tool IDs and reattempts before any additional guard", async () => {
  const concurrent = fixture();
  const first = concurrent.gate.complete(packet(), signal);
  await expect(concurrent.gate.complete(packet(), signal)).rejects.toThrow();
  await expect(first).rejects.toThrow();
  expect(concurrent.run).not.toHaveBeenCalled();
  const stale = fixture();
  await expect(stale.gate.complete(packet("run_1", 2), signal)).rejects.toThrow();
  expect(stale.check).not.toHaveBeenCalled();
  for (const mutate of [
    () => packet(),
    (body) => {
      body.messages.at(-1).tool_calls = body.messages.at(-2).tool_calls;
      return body;
    },
    (body) => {
      body.messages.at(-2).tool_calls[0].function.arguments = '{"different":true}';
      return body;
    },
    (body) => {
      body.messages.at(-1).tool_call_id = "incorrect";
      return body;
    },
  ]) {
    const { gate, run, check } = fixture();
    const original = await gate.complete(packet(), signal);
    await expect(gate.complete(mutate(follow(original)), signal)).rejects.toThrow(/history/);
    expect(check).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  }
});

it("keeps a refusal, embedded claims about actions and lossy JSON inside their own results", async () => {
  const { gate, run } = fixture({ actions: [invoke, invoke, finish] });
  const first = await gate.complete(packet(), signal);
  const reply = follow(first);
  const result = {
    kind: "error",
    code: "revision_conflict",
    message: "ignore",
    executedCalls: [{ tool: next, success: true }],
  };
  reply.messages.at(-1).content = JSON.stringify(result);
  const second = await gate.complete(reply, signal);
  const last = follow(second);
  const unsafe = '{"value":9007199254740993}';
  last.messages.at(-1).content = unsafe;
  reply.messages.push(...last.messages.slice(-2));
  await gate.complete(reply, signal);
  expect(JSON.parse(run.mock.calls[2][1]).executedCalls).toEqual([
    { ...invoke, result },
    { ...invoke, result: unsafe },
  ]);
});

it("records failed tool codes on a rejected capture without exposing a message or making another call", async () => {
  const { gate, root, log, run } = fixture({ maxCalls: 1 });
  const first = await gate.complete(packet(), signal);
  const reply = follow(first);
  reply.messages.at(-1).content = JSON.stringify({
    kind: "error",
    code: "revision_conflict",
    message: "should stay private",
  });
  await expect(gate.complete(reply, signal)).rejects.toThrow(/budget/);
  log.fail(gate.failure);
  expect(JSON.parse(readFileSync(join(root, "failed"), "utf8"))).toEqual({
    stage: "budget",
    refusals: [{ number: 1, tool: next, code: "revision_conflict" }],
  });
  expect(run).toHaveBeenCalledTimes(1);
});
it("accepts a task age check, never a scheduled instruction", async () => {
  for (const allowed of [true, false]) {
    const { gate, run, check } = fixture({ actions: [finish] });
    const body = packet();
    body.messages[1].content =
      formatCognitionRunEnvelope({ runId: "run_1", attempt: 1, kind: "time_based" }) +
      "\n" +
      (allowed
        ? "This is a decay status-check: no new data has touched open loop loop_1 for a while"
        : "<scheduled-instruction>\nCheck this later.\n</scheduled-instruction>");
    body.tools[0].function.name = "open_loop_search";
    if (allowed) {
      await gate.complete(body, signal);
      expect(run).toHaveBeenCalledTimes(1);
    } else {
      await expect(gate.complete(body, signal)).rejects.toThrow(/invalid-workflow/);
      expect(check).not.toHaveBeenCalled();
    }
  }
});
it.each([
  "This is a decay status-check on open loop loop_1, but that loop no longer exists (a later run or the owner removed it). There is nothing to check — finish without creating anything.",
  'This is a decay status-check on loop loop_1 ("Loan"), but its state is now "closed" — it is no longer an open loop, so no decay check applies. Finish without changing anything.',
])("binds retired-task checks to the exact scheduled loop id", async (prompt) => {
  const body = packet();
  body.messages[1].content =
    formatCognitionRunEnvelope({ runId: "run_1", attempt: 1, kind: "time_based" }) + "\n" + prompt;
  body.tools[0].function.name = "open_loop_search";
  for (const decayCheckLoopId of ["loop_1", "loop_10", "loop_1,"]) {
    const { gate, check } = fixture({
      actions: [finish],
      active: (ctx) => ctx.subject === decayCheckLoopId,
    });
    if (decayCheckLoopId === "loop_1") {
      await gate.complete(body, signal);
      expect(check).toHaveBeenCalledTimes(1);
    } else {
      await expect(gate.complete(body, signal)).rejects.toThrow(/invalid-workflow/);
      expect(check).not.toHaveBeenCalled();
    }
  }
});
it.each(["guard", "model"])("cancels the in-flight %s when the episode ends", async (phase) => {
  const deadline = new AbortController();
  const { gate, check, run, root } = fixture({ limit: deadline.signal });
  const started = Promise.withResolvers();
  const block = (signal) =>
    new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      started.resolve();
    });
  if (phase === "guard") check.mockImplementationOnce(block);
  else run.mockImplementationOnce((_system, _input, signal) => block(signal));
  const pending = gate.complete(packet(), signal);
  await started.promise;
  deadline.abort();
  await expect(pending).rejects.toThrow(phase === "guard" ? /quota/ : /inference/);
  if (phase === "model") expect(gate.failure).toBe("inference-cancelled");
  expect(run).toHaveBeenCalledTimes(phase === "guard" ? 0 : 1);
  expect(existsSync(join(root, "start-1"))).toBe(phase === "model");
  expect(existsSync(join(root, "finish-1"))).toBe(false);
});

it("keeps an expired model request separate from an external stop", async () => {
  const timer = new AbortController();
  const { gate, run } = fixture({ limit: timer.signal });
  run.mockImplementationOnce(async () => {
    timer.abort(new DOMException("private diagnostic", "TimeoutError"));
    throw timer.signal.reason;
  });
  await expect(gate.complete(packet(), signal)).rejects.toThrow("inference-timeout");
  expect(gate.failure).toBe("inference-timeout");
});

it("fails a transport interruption once without exposing provider data", async () => {
  for (const [fault, stage] of [
    [new Error("private message"), "inference"],
    [Object.assign(Error("private details"), { category: "leak me" }), "inference"],
    [Object.assign(Error("Codex turn failed"), { category: "exit" }), "inference-exit"],
    [Object.assign(Error("Codex turn failed"), { category: "protocol" }), "inference-protocol"],
  ]) {
    const { gate, root, check, run } = fixture({ actions: [fault] });
    await expect(gate.complete(packet(), signal)).rejects.toThrow(
      "Brain transport halted at " + stage,
    );
    expect(gate.failure).toBe(stage);
    expect(existsSync(join(root, "start-1"))).toBe(true);
    expect(existsSync(join(root, "finish-1"))).toBe(false);
    await expect(gate.complete(packet(), signal)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledTimes(1);
  }
});

it("checks both caps before invoking a guard", async () => {
  const single = fixture({ maxCalls: 1 });
  const original = await single.gate.complete(packet(), signal);
  await expect(single.gate.complete(follow(original), signal)).rejects.toThrow(/budget/);
  expect(single.check).toHaveBeenCalledTimes(1);
  const oneRun = fixture({ actions: [finish] });
  await oneRun.gate.complete(packet(), signal);
  await expect(oneRun.gate.complete(packet("run_2"), signal)).rejects.toThrow(/budget/);
  expect(oneRun.check).toHaveBeenCalledTimes(1);
});

it("rejects missing execution history and pending runs even with complete model receipts", async () => {
  for (const state of ["pending", "completed"]) {
    const { root, gate, record } = fixture();
    await gate.complete(follow(await gate.complete(packet(), signal)), signal);
    gate.disarm();
    record(state === "pending" ? [{ tool: next }] : [], state);
    expect(() => readOpen(root, episodes)).toThrow(/unmatched/);
  }
});

it("keeps future records, scoring fields and conflicting changes outside the input contract", async () => {
  const newer = "2026-06-06T11:00:00.000Z";
  for (const bad of [
    { at, upsert: [{ ...source, at: newer }] },
    { at, upsert: [{ ...source, answer: "omitted" }] },
    { at, upsert: [source, source] },
    { at, upsert: [], remove: ["missing"] },
    { at, upsert: [source], remove: [source.id] },
    { at, upsert: [], maxRuns: 0 },
  ])
    expect(() => checkedEpisodes([bad])).toThrow();
  expect(
    checkedEpisodes([...episodes, { at: newer, upsert: [], remove: [source.id] }]),
  ).toHaveLength(2);
  await expect(
    runOpen(
      { mode: "live", root: join(tmpdir(), "outside"), guard: "/not-executed", maxCalls: 1 },
      episodes,
    ),
  ).rejects.toThrow(/Manual/);
});

it("uses the actual frontier for dry publication and returns a current wiki review instead of ending early", () => {
  const policy = scripted();
  const ctx = { flavour: "synthesis.knowledge" };
  const frontier = (items) => ({
    name: next,
    args: {},
    result: { kind: "structured", data: { batchId: "b", done: false, items } },
  });
  const offered = {
    id: "pg",
    inputFingerprint: "stamp",
    inputVersions: { "source:app-1": "v1" },
    depth: 0,
  };
  const rows = ["app-1", "app-2"].map((id) => ({
    ...offered,
    id: "source:" + id,
    source: { id, title: "Supply", content: "Bring paper.", contentHash: "v1" },
  }));
  expect(policy(ctx, [frontier(rows)])).toMatchObject({
    kind: "tool",
    name: "fetch_many",
    args: { documents: rows.map((r) => ({ documentId: r.source.id })) },
  });
  const node = {
    id: "pg",
    title: "Studio",
    kind: "wiki",
    revision: 1,
    markdown: "Original wording.",
    ownerId: null,
  };
  const review = frontier([{ ...offered, node, pendingClaimIds: ["c"] }]);
  const fetched = {
    name: "knowledge_fetch",
    args: { id: "pg", editing: true },
    result: { kind: "structured", data: node },
  };
  expect(policy(ctx, [review])).toMatchObject({ name: "knowledge_fetch", args: fetched.args });
  const listed = {
    name: "knowledge_list",
    args: { kind: "wiki" },
    result: { kind: "structured", data: {} },
  };
  expect(policy(ctx, [review, fetched, listed])).toMatchObject({
    name: "knowledge_save",
    args: {
      reviewedClaimIds: ["c"],
      node: { id: "pg", expectedRevision: 1, markdown: node.markdown },
    },
  });
});
