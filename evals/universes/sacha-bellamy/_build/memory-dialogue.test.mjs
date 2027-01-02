// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi, onTestFinished } from "vitest";
import { convertHistoryToOpenAI, convertToolsToOpenAI } from "@omnesis/agent/src/http-backend.js";
import { serializeToolResultForModel } from "@omnesis/agent/src/tool-result-text.js";
import { modelResult } from "@omnesis/agent/src/cited-reply.js";
import { createAnnotateManyTool } from "@omnesis/agent/src/tools/annotate-many.js";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { createSearchManyTool } from "@omnesis/agent/src/tools/search-many.js";
import { recallTool } from "@omnesis/gateway/src/agent/knowledge-recall.js";
import {
  checkModel,
  modelStamp,
  openBridge,
  quotaGuard,
  withModel,
} from "../../../brain-life/dialogue-bridge.mts";
import { captureQueue } from "../../../brain-life/qualification-plan.mts";
import {
  dialogue,
  MAX_ROUNDS,
  MODEL,
  puppet,
  responseSchema,
} from "../../../brain-life/dialogue-protocol.mts";
import {
  captureFingerprint,
  deliveredCitedAnswer,
  digest,
  failureDetails,
  journal,
  settings,
  readPrivate,
} from "../../../brain-life/dialogue-run.mts";
import {
  assignment,
  dryGrade,
  evaluate,
  gradeOnce,
  gradeReport,
} from "../../../brain-life/dialogue-judge.mts";
import { dialogueDocuments, dialogueTurn } from "../../../brain-life/dialogue-documents.mts";
import { traceDialogue, score } from "../../../brain-life/dialogue-trace.mts";

// Contract tests only. No CLI, gateway, subprocess, network, or real guard.
const { bind, launch, exec } = vi.hoisted(() => ({
  bind: vi.fn(),
  launch: vi.fn(),
  exec: vi.fn(),
}));
vi.mock("node:http", async (load) => ({ ...(await load()), createServer: bind }));
vi.mock("node:child_process", async (load) => ({
  ...(await load()),
  spawn: launch,
  execFile: exec,
}));
vi.mock("../../../watch/codex.ts", async (load) => {
  const codex = await load();
  return {
    ...codex,
    codexCatalogStamp: async () => "e".repeat(64),
    prepareCodex: async (cwd) => ({
      command: "stub",
      cwd,
      stamp: "e".repeat(64),
      ...(await codex.writeCodexCatalog(cwd, { models: [{ slug: "synthetic-a" }] })),
    }),
  };
});
// The quota guard's profile needs an absolute HOME, which Windows does not set.
beforeEach(() => {
  if (!process.env.HOME) vi.stubEnv("HOME", homedir());
});

it("checks the exact prepared model identity before a guarded batch", async () => {
  const frozen = await modelStamp();
  expect(frozen).toBe("e".repeat(64));
  await withModel(process.execPath, async (_run, _guard, _signal, stamp) => {
    expect(() => checkModel(frozen, stamp)).not.toThrow();
    for (const changed of [undefined, "f".repeat(64), "", frozen + "x"]) {
      expect(() => checkModel(frozen, changed)).toThrow(/model catalog/);
    }
    expect(() => checkModel("", "")).toThrow(/model catalog/);
  });
  expect(exec).not.toHaveBeenCalled();
});
it("credits a reconnect only on a successful completed dialogue turn", async () => {
  const recording = [
    { type: "thread.started" },
    { type: "turn.started" },
    {
      type: "error",
      message: "Reconnecting... 1/5 (stream disconnected before completion: dropped)",
    },
    { type: "item.completed", item: { type: "agent_message", text: "Verified." } },
    {
      type: "turn.completed",
      usage: { input_tokens: 109, cached_input_tokens: 91, output_tokens: 4 },
    },
  ]
    .map((event) => JSON.stringify(event))
    .join("\n");
  for (const failure of [null, Error("exited")]) {
    exec.mockImplementationOnce((_cmd, _args, _opts, callback) => {
      callback(failure, recording);
      return {};
    });
    await withModel(process.execPath, async (run, _guard, signal) => {
      const result = run("system", "question", signal);
      if (failure) await expect(result).rejects.toThrow("Codex turn failed");
      else
        await expect(result).resolves.toEqual({
          text: "Verified.",
          inputTokens: 18,
          cachedTokens: 91,
          outputTokens: 4,
        });
    });
  }
  expect(exec).toHaveBeenCalledTimes(2);
});

it("distinguishes a failed CLI from unreadable output without retaining diagnostics", async () => {
  for (const [failure, output, expected] of [
    [Error("private diagnostic"), "private stdout", "exit"],
    [null, "private diagnostic", "protocol"],
    [
      null,
      JSON.stringify({ type: "turn.failed", error: { message: "private diagnostic" } }),
      "protocol",
    ],
  ]) {
    exec.mockImplementationOnce((_cmd, _args, _opts, callback) => {
      callback(failure, output);
      return {};
    });
    await withModel(process.execPath, async (run, _check, signal) => {
      const error = await run("system", "question", signal).catch((err) => err);
      expect(error).toMatchObject({ message: "Codex turn failed", category: expected });
      expect(JSON.stringify(error)).not.toContain("private");
      expect(error.cause).toBeUndefined();
    });
  }
});

const question = "Who has the costumes?";
const signal = new AbortController().signal;
const reply = (result) => ({
  text: JSON.stringify(result),
  inputTokens: 7,
  cachedTokens: 4,
  outputTokens: 2,
});
const recall = { tool: "knowledge_recall", arguments: { question } };
const ref = { documentId: "opaque", sourceType: "synthetic", sourceId: "stage" };
const passage = "Félix kept the costumes.";
const doc = { kind: "document", ref, document: { id: "opaque", content: passage } };
const navigationRef = {
  documentId: "root-opaque",
  sourceId: "brain-knowledge",
  sourceType: "brain-knowledge",
};
const navigationText = "Orientation. Root navigation only.";
const originals = new Map([
  ["opaque", { id: "doc", content: passage + " Later message." }],
  ["sibling", { id: "other", content: passage }],
]);
const documents = dialogueDocuments(originals, "stage", {
  ...navigationRef,
  nodeId: "root-node",
  content: navigationText,
});
const annotation = { documentId: "opaque", quote: passage };
const read = { kind: "document.batch", items: [doc] };
const annotated = {
  kind: "annotate.batch",
  items: [{ kind: "annotate.recorded", ref, ...annotation }],
};
const deps = { port: { requiresCitationRead: true } };
const fetchMany = createFetchManyTool(deps);
const tools = convertToolsToOpenAI([
  recallTool({}, fetchMany, () => true),
  createAnnotateManyTool(deps),
]);
it("preserves read and quotation bounds in the strict response schema", () => {
  const alternatives = responseSchema(tools).properties.next.anyOf;
  const args = (name) =>
    alternatives.find((arm) => arm.properties.tool?.enum[0] === name).properties.arguments
      .properties;
  const { annotations } = args("annotate_many");
  expect(annotations.minItems).toBe(1);
  expect(annotations.items.properties.quoteAuthor.anyOf).toEqual([
    { type: "string", minLength: 1, maxLength: 100 },
    { type: "null" },
  ]);
  expect(annotations.items.properties.quote.anyOf[0]).toMatchObject({
    minLength: 1,
    maxLength: 1024,
  });
  expect(args("knowledge_recall").limit.anyOf[0]).toMatchObject({ minimum: 1, maximum: 8 });
});

const tool = (name, parameters = { type: "object" }) => ({
  type: "function",
  function: { name, description: name, parameters },
});
const initial = () => ({
  model: MODEL,
  messages: convertHistoryToOpenAI([], question, "Synthetic instructions"),
  tools: [...tools, tool("knowledge_fetch"), tool("write_note"), tool("run_sql")],
});
function follow(req, response, result = read) {
  const { message } = response.choices[0];
  const receipt = {
    role: "tool",
    tool_call_id: message.tool_calls[0].id,
    content: JSON.stringify(result),
  };
  return { ...req, messages: [...req.messages, message, receipt] };
}

it("resumes only the original exchange and reserves nothing if the prior history changed", async () => {
  const ask = "And the hats?";
  const initialContext = initial();
  const session = dialogue(
    question,
    vi
      .fn()
      .mockResolvedValueOnce(reply(recall))
      .mockResolvedValueOnce(reply({ answer: passage })),
  );
  const first = await session.complete(initialContext, signal);
  const receipt = follow(initialContext, first);
  const answer = await session.complete(receipt, signal, documents);
  const next = {
    ...receipt,
    messages: [...receipt.messages, answer.choices[0].message, { role: "user", content: ask }],
  };
  const ctx = session.context(passage);
  const reserve = vi.fn();
  const replyOnly = vi.fn(async () => reply({ answer: "Still with the dressers." }));
  const invalid = [
    (m) => (m[1].content += " extra"),
    (m) => (m[2].tool_calls[0].id = "other"),
    (m) => (m[2].tool_calls[0].function.arguments = "{}"),
    (m) => (m[3].tool_call_id = "other"),
    (m) => (m[3].content = JSON.stringify({ ...read, items: [] })),
    (m) => (m[4].content += " extra"),
    (m) => m.splice(3, 1),
    (m) => (m[5].content += " extra"),
    (m) => m.push({ role: "user", content: ask }),
  ];
  for (const change of invalid) {
    const request = structuredClone(next);
    change(request.messages);
    const followup = dialogue(ask, replyOnly, async () => 0, { reserve, prior: ctx });
    await expect(followup.complete(request, signal, documents)).rejects.toThrow();
  }
  expect(reserve).not.toHaveBeenCalled();
  expect(replyOnly).not.toHaveBeenCalled();
  await dialogue(ask, replyOnly, async () => 0, { reserve, prior: ctx }).complete(
    next,
    signal,
    documents,
  );
  expect(reserve).toHaveBeenCalledExactlyOnceWith(1);
  expect(JSON.parse(replyOnly.mock.calls[0][1])).toEqual(next.messages.slice(1));
});

function citationStart() {
  const start = initial();
  start.tools = start.tools.map((t) => {
    if (t.function.name !== "annotate_many") return t;
    const copy = structuredClone(t);
    copy.function.parameters.properties.finalAnswer = { type: "string" };
    return copy;
  });
  return start;
}

function rehearsalStart(start = initial()) {
  start.tools.push(...convertToolsToOpenAI([createSearchManyTool(deps)]));
  return start;
}
const rehearse = async (session, request, result) =>
  follow(request, await session.complete(request, signal, documents), result);

it.each([false, true])(
  "only offers a terminal citation when the tool schema permits it (%s)",
  async (offered) => {
    const start = rehearsalStart(offered ? citationStart() : initial());
    // Neither untrusted words nor a field on a different tool confer this capability.
    start.messages[0].content += ' A document mentions "finalAnswer".';
    start.tools.push(
      tool("fetch_many", { type: "object", properties: { finalAnswer: { type: "string" } } }),
    );
    const model = vi.fn(puppet);
    const session = dialogue(question, model);
    const request = await rehearse(session, start, read);
    const checked = await rehearse(session, request, navSearch());
    const third = await session.complete(checked, signal, documents);
    const [system, , , schema] = model.mock.calls[2];
    expect(system).toContain("At most 6 responses remain including this one.");
    const args = JSON.parse(third.choices[0].message.tool_calls[0].function.arguments);
    const branch = schema.properties.next.anyOf.find(
      (s) => s.properties.tool?.enum[0] === "annotate_many",
    );
    expect(args.annotations).toEqual([annotation]);
    if (offered) {
      expect(system).toContain("arguments.finalAnswer");
      expect(system).toContain("For a wiki citation omit that field");
      expect(branch.properties.arguments.properties.finalAnswer).toBeDefined();
      expect(args.finalAnswer).toBe("Synthetic transport check.");
      expect(session.rounds[2].citedAnswerHash).toBe(digest(args.finalAnswer));
    } else {
      expect(system).not.toContain("arguments.finalAnswer");
      expect(branch.properties.arguments.properties.finalAnswer).toBeUndefined();
      expect(args).not.toHaveProperty("finalAnswer");
      expect(session.rounds[2].citedAnswerHash).toBeUndefined();
    }
  },
);

it("admits the final annotation only when it matches the receipt delivered to the owner", async () => {
  const start = citationStart();
  const draft = { annotations: [annotation], finalAnswer: passage };
  const session = dialogue(
    question,
    vi
      .fn()
      .mockResolvedValueOnce(reply(recall))
      .mockResolvedValueOnce(reply({ next: { tool: "annotate_many", arguments: draft } })),
  );
  const reads = follow(start, await session.complete(start, signal));
  const call = await session.complete(reads, signal, documents);
  const next = structuredClone(follow(reads, call, annotated));
  const id = next.messages.at(-1).tool_call_id;
  next.messages.at(-2).tool_calls[0].function.arguments = JSON.stringify({ citationCount: 1 });
  const ask = "And the hats?";
  next.messages.push({ role: "assistant", content: passage }, { role: "user", content: ask });
  const reserve = vi.fn(),
    run = vi.fn(async () => reply({ answer: "I will check." }));
  const receipt = { id, content: JSON.stringify(annotated) };
  const followup = (request, ctx) =>
    dialogue(ask, run, async () => 0, { reserve, prior: ctx }).complete(request, signal, documents);
  const context = session.context(passage, receipt);
  for (const args of [
    { annotations: draft.annotations },
    { citationCount: 2 },
    { citationCount: 1, finalAnswer: passage },
    { citationCount: 1, annotations: draft.annotations },
  ]) {
    const bad = structuredClone(next);
    bad.messages[4].tool_calls[0].function.arguments = JSON.stringify(args);
    await expect(followup(bad, context)).rejects.toThrow(/prior-history/);
  }
  for (const value of [
    { ...annotated, items: [] },
    { ...annotated, items: [{ kind: "error", code: "bad", message: "refused" }] },
    { ...annotated, replyStatus: "extra private text" },
    { ...annotated, items: [{ ...annotated.items[0], quote: "another quote" }] },
  ]) {
    const bad = structuredClone(next);
    bad.messages[5].content = JSON.stringify(value);
    await expect(followup(bad, context)).rejects.toThrow(/prior-history/);
  }
  await expect(followup(next, session.context(passage))).rejects.toThrow(/prior-history/);
  await expect(
    followup(next, session.context(passage, { ...receipt, id: "sibling" })),
  ).rejects.toThrow(/prior-history/);
  const changed = structuredClone(next);
  changed.messages[6].content = "other answer";
  await expect(followup(changed, session.context("other answer", receipt))).rejects.toThrow(
    /prior-history/,
  );
  expect(reserve).not.toHaveBeenCalled();
  await followup(next, context);
  expect(run).toHaveBeenCalledOnce();
});

it("binds a failed cited draft to its saved result, excluding only the private draft and delivery notice", async () => {
  const start = citationStart();
  const draft = { annotations: [annotation], finalAnswer: "Unsent answer." };
  const answer = "The quote could not be checked.";
  const model = vi
    .fn()
    .mockResolvedValueOnce(reply(recall))
    .mockResolvedValueOnce(reply({ tool: "annotate_many", arguments: draft }))
    .mockResolvedValueOnce(reply({ answer }));
  const session = dialogue(question, model);
  const readRequest = follow(start, await session.complete(start, signal));
  const attempted = await session.complete(readRequest, signal, documents);
  const denied = {
    kind: "annotate.batch",
    items: [{ kind: "error", code: "document_not_found", message: "Unavailable" }],
  };
  const continuation = follow(
    readRequest,
    attempted,
    JSON.parse(modelResult(denied, undefined, draft)),
  );
  const final = await session.complete(continuation, signal, documents);
  const ctx = session.context(answer);
  const next = structuredClone(follow(readRequest, attempted, denied));
  next.messages.at(-2).tool_calls[0].function.arguments = JSON.stringify({ citationCount: 1 });
  const ask = "What about the other costumes?";
  next.messages.push(final.choices[0].message, { role: "user", content: ask });
  const reserve = vi.fn(),
    invoke = vi.fn(async () => reply({ answer: "I will check." }));
  for (const change of [
    (m) => (m[4].tool_calls[0].function.arguments = JSON.stringify(draft)),
    (m) => (m[4].tool_calls[0].function.arguments = JSON.stringify({ citationCount: 0 })),
    (m) => (m[5].content = JSON.stringify({ ...denied, replyStatus: "Approved" })),
    (m) => (m[5].content = JSON.stringify(annotated)),
    (m) => (m[5].tool_call_id = "other"),
  ]) {
    const bad = structuredClone(next);
    change(bad.messages);
    await expect(
      dialogue(ask, invoke, async () => 0, { reserve, prior: ctx }).complete(
        bad,
        signal,
        documents,
      ),
    ).rejects.toThrow(/prior-history/);
  }
  expect(reserve).not.toHaveBeenCalled();
  await dialogue(ask, invoke, async () => 0, { reserve, prior: ctx }).complete(
    next,
    signal,
    documents,
  );
  expect(invoke).toHaveBeenCalledOnce();
  expect(invoke.mock.calls[0][1]).not.toContain("Unsent answer");
  expect(invoke.mock.calls[0][1]).not.toContain("replyStatus");
});

it("rehearses a read, independent search and citation in four responses without leaking metadata", async () => {
  const model = vi.fn(puppet);
  const session = dialogue(question, model, undefined, { limit: 4 });
  const hidden = "unrelated answer key";
  const start = { ...rehearsalStart(), gold: hidden, headers: { Authorization: hidden } };
  const afterRead = await rehearse(session, start, read);
  const afterSearch = await rehearse(session, afterRead, navSearch({ ...ref, snippet: "Lead" }));
  expect(JSON.parse(afterSearch.messages.at(-2).tool_calls[0].function.arguments)).toEqual({
    queries: [{ query: question, limit: 6 }],
  });
  const afterCitation = await rehearse(session, afterSearch, annotated);
  expect(JSON.parse(afterCitation.messages.at(-2).tool_calls[0].function.arguments)).toEqual({
    annotations: [annotation],
  });
  const end = await session.complete(afterCitation, signal, documents);
  expect(end.choices[0].finish_reason).toBe("stop");
  expect(session.rounds.map((r) => r.outcome)).toEqual([
    "knowledge_recall",
    "search_many",
    "annotate_many",
    "answer",
  ]);
  expect(session.done).toBe(true);
  for (const [system, input, , schema] of model.mock.calls) {
    expect(system).toContain("Synthetic instructions");
    expect(input).toContain(question);
    expect(system + input).not.toContain(hidden);
    if (schema.properties.next.anyOf.length === 1) {
      expect(system).toContain("No tools remain");
      continue;
    }
    // The real citation description mentions SQL as a warning.
    const names = JSON.parse(system.split("\n").at(-1)).map((t) => t.function.name);
    expect(names).toEqual(["knowledge_recall", "annotate_many", "knowledge_fetch", "search_many"]);
  }
  await expect(session.complete(start, signal)).rejects.toThrow();
  expect(model).toHaveBeenCalledTimes(4);
});

it("never quotes a search preview when recall returned no bodies", async () => {
  const session = dialogue(question, puppet);
  const empty = await rehearse(session, rehearsalStart(), { ...read, items: [] });
  const checked = await rehearse(session, empty, navSearch({ ...ref, snippet: passage }));
  await session.complete(checked, signal, documents);
  expect(session.rounds.map((r) => r.outcome)).toEqual([
    "knowledge_recall",
    "search_many",
    "answer",
  ]);
});

it.each([
  [
    { ...read, items: [{ kind: "error", code: "fetch_failed" }] },
    { kind: "search.results", results: [] },
  ],
  [read, { kind: "error", code: "search_failed" }],
])("fails a rehearsal before citing on a failed read or search %#", async (reads, search) => {
  const session = dialogue(question, puppet);
  const opened = await rehearse(session, rehearsalStart(), reads);
  const failed = await rehearse(session, opened, { kind: "search.batch", items: [search] });
  await expect(session.complete(failed, signal, documents)).rejects.toThrow("failed at model");
  expect(session.done).toBe(false);
});

it.each([
  { kind: "error", code: "original_search_required" },
  { kind: "annotate.batch", items: [{ kind: "error", code: "citation_read_required" }] },
  { ...annotated, items: [{ ...annotated.items[0], quote: "Someone else." }] },
  { ...annotated, replyStatus: "Your draft was not sent." },
])("fails the rehearsal on a rejected or mismatched citation %#", async (receipt) => {
  const session = dialogue(question, puppet);
  const start = rehearsalStart(receipt.replyStatus ? citationStart() : initial());
  const opened = await rehearse(session, start, read);
  const checked = await rehearse(session, opened, navSearch());
  const rejected = await rehearse(session, checked, receipt);
  await expect(session.complete(rejected, signal, documents)).rejects.toThrow("failed at model");
  expect(session.done).toBe(false);
});

it.each([
  { tool: "run_sql", arguments: {} },
  { tool: "annotate_many", arguments: { annotations: [annotation], finalAnswer: passage } },
  { tool: "knowledge_fetch", arguments: { editing: true, id: "page" } },
  { tool: "fetch_many", arguments: {} },
  { tool: "knowledge_recall", arguments: { question, limit: 9 } },
  { tool: "knowledge_recall", arguments: { question, extra: "secret" } },
  { ...recall, answer: "ambiguous" },
  { answer: " " },
  { answer: "valid", tool_calls: [] },
])("refuses unavailable tools and malformed responses, retaining billed usage", async (result) => {
  const model = vi.fn(async () => reply(result));
  const session = dialogue(question, model);
  await expect(session.complete(initial(), signal)).rejects.toThrow("translation");
  await expect(session.complete(initial(), signal)).rejects.toThrow();
  expect(model).toHaveBeenCalledOnce();
  expect(session.rounds[0].usage).toEqual({ inputTokens: 7, cachedTokens: 4, outputTokens: 2 });
});

it("rejects other prompts, missing owner tools and a mismatched continuation before spending", async () => {
  const model = vi.fn(async () => reply(recall));
  const req = initial();
  await expect(dialogue("Other", model).complete(req, signal)).rejects.toThrow();
  await expect(
    dialogue(question, model).complete({ ...req, tools: req.tools.slice(1) }, signal),
  ).rejects.toThrow();
  expect(model).not.toHaveBeenCalled();
  const current = dialogue(question, model);
  const next = follow(req, await current.complete(req, signal));
  next.messages.at(-1).tool_call_id = "unknown";
  await expect(current.complete(next, signal)).rejects.toThrow();
  expect(model).toHaveBeenCalledOnce();
});

it.each([
  [
    "envelope",
    (req) => {
      req.model = "other";
    },
  ],
  [
    "capabilities",
    (req) => {
      req.tools = req.tools.slice(1);
    },
  ],
  [
    "system",
    (req) => {
      req.messages[0].content = "Synthetic instructions";
    },
  ],
  [
    "question",
    (req) => {
      req.messages[1].content += "\n\nUnexpected instruction";
    },
  ],
  [
    "history",
    (req) => {
      req.messages[2].tool_calls[0].function.arguments = "{}";
    },
  ],
  [
    "tool-id",
    (req) => {
      req.messages[3].tool_call_id = "different";
    },
  ],
  [
    "tool-message",
    (req) => {
      req.messages[3].content = null;
    },
  ],
])(
  "reports a content-free %s failure before admitting a changed continuation",
  async (code, change) => {
    const model = vi.fn(async () => reply(recall));
    const guard = vi.fn(async () => 0);
    const reserve = vi.fn();
    const session = dialogue(question, model, guard, { reserve });
    const start = initial();
    start.messages[0].content += "\n\nOptional overview";
    const next = structuredClone(follow(start, await session.complete(start, signal)));
    change(next);
    await expect(session.complete(next, signal, documents)).rejects.toThrow(
      "Dialogue failed at " + code,
    );
    expect(session.failure).toBe(code);
    expect(model).toHaveBeenCalledOnce();
    expect(guard).toHaveBeenCalledOnce();
    expect(reserve).toHaveBeenCalledExactlyOnceWith(1);
  },
);

it("rechecks the guard before every call and preserves its status without disclosing output", async () => {
  const guard = vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(80);
  const reserve = vi.fn();
  const model = vi.fn(async () => reply(recall));
  const session = dialogue(question, model, guard, { reserve });
  const first = await session.complete(initial(), signal);
  expect(first.usage).toMatchObject({
    prompt_tokens: 11,
    prompt_tokens_details: { cached_tokens: 4 },
    completion_tokens: 2,
  });
  await expect(session.complete(follow(initial(), first), signal, documents)).rejects.toThrow(
    "guard",
  );
  expect(session.rounds[1]).toMatchObject({ number: 2, started: false, guardExit: 80 });
  expect(guard).toHaveBeenCalledTimes(2);
  expect(reserve).toHaveBeenCalledOnce();
  expect(model).toHaveBeenCalledOnce();
});

it("stops before launch on interrupted guard, missing exit status, concurrent request or collision", async () => {
  const model = vi.fn(async () => reply({ answer: "Done" }));
  const c = new AbortController();
  const cancel = async () => {
    c.abort();
    return 0;
  };
  await expect(dialogue(question, model, cancel).complete(initial(), c.signal)).rejects.toThrow(
    "aborted",
  );
  await expect(
    dialogue(question, model, async () => null).complete(initial(), signal),
  ).rejects.toThrow("guard");
  const reserve = () => {
    throw Error("private path");
  };
  await expect(
    dialogue(question, model, async () => 0, { reserve }).complete(initial(), signal),
  ).rejects.toThrow("reservation");
  expect(model).not.toHaveBeenCalled();
  const session = dialogue(question, model);
  const pending = session.complete(initial(), signal);
  await expect(session.complete(initial(), signal)).rejects.toThrow();
  await pending;
  expect(model).toHaveBeenCalledOnce();
});

it.each([4, MAX_ROUNDS])("reserves the last round of %i for a reply", async (limit) => {
  const model = vi.fn(async () =>
    reply(
      model.mock.calls.length === limit
        ? { next: { answer: "Could you specify the date?" } }
        : recall,
    ),
  );
  const session = dialogue(question, model, undefined, { limit });
  let req = initial();
  for (let n = 1; n < limit; n++) req = follow(req, await session.complete(req, signal, documents));
  const response = await session.complete(req, signal, documents);
  const [instructions, , , schema, citedReply] = model.mock.calls.at(-1);
  expect(instructions).not.toContain("one listed function");
  expect(schema.properties.next.anyOf).toHaveLength(1);
  expect(schema.properties.next.anyOf[0].required).toEqual(["answer"]);
  expect(citedReply).toBe(false);
  expect(response.choices[0].message.content).toBe("Could you specify the date?");
  expect(session.done).toBe(true);
  expect(session.rounds).toHaveLength(limit);
});

it("rejects a provider that requests another function on the reply-only round", async () => {
  const model = vi.fn(async () => reply(recall));
  const session = dialogue(question, model);
  let req = initial();
  for (let n = 1; n < MAX_ROUNDS; n++)
    req = follow(req, await session.complete(req, signal, documents));
  await expect(session.complete(req, signal, documents)).rejects.toThrow("translation-unavailable");
  expect(model).toHaveBeenCalledTimes(MAX_ROUNDS);
});

it("requires an explicit live guard, correct mode, bounded subset and a manual environment", () => {
  const ok = ["live", "/private/run", "next", "/safe/guard"];
  expect(settings(ok, {})).toMatchObject({ mode: "live", cap: 1, guard: "/safe/guard" });
  for (const marker of [{ CI: "1" }, { NODE_ENV: "test" }, { VITEST: "true" }])
    expect(() => settings(ok, marker)).toThrow();
  for (const args of [
    ok.slice(0, 3),
    [...ok.slice(0, 3), "relative"],
    [...ok, "101"],
    [...ok, "0"],
    [...ok, "2", "extra"],
    ["dry", "/private/run", "../answer"],
  ])
    expect(() => settings(args, {})).toThrow();
});

it("resumes without re-billing completed or interrupted questions or mixing manifests", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "dialogue-contract-")));
  const probes = ["one", "two", "three"].map((id) => ({ id, question }));
  const open = (mode = "dry", rows = []) => journal(root, mode, rows, probes);
  try {
    const log = open();
    expect(log.select("next", 1)).toEqual(["one"]);
    log.reserve("one", 1);
    log.reserve("one", 2);
    expect(() => open().reserve("one", 1)).toThrow();
    log.reserve("two", 1);
    log.finish({
      id: "two",
      mode: "dry",
      question,
      rounds: [],
      score: { required: 0 },
      chatMs: 25,
    });
    expect(open().select("next", 10)).toEqual(["three"]);
    expect(open().report()).toMatchObject({
      finished: 1,
      interrupted: ["one"],
      interruptedReservations: 2,
      unknownUsage: 2,
      p50ChatMs: 25,
      withEvidence: 0,
    });
    if (process.platform !== "win32")
      expect(statSync(join(root, "two.result.json")).mode & 0o077).toBe(0);
    expect(() => open("live")).toThrow();
    expect(() => open("dry", ["changed"])).toThrow();
    expect(() => open().select("not-a-dev-question", 1)).toThrow();
    if (process.platform !== "win32") {
      chmodSync(root, 0o755);
      expect(() => open()).toThrow();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const event = (name, payload) => ({
  type: "agent." + name,
  payload: { sessionId: "s", messageId: "m", ...payload },
});
const toolEvents = (tool, result, args = {}, toolCallId = tool) => [
  event("tool.start", { tool, toolCallId, args }),
  event("tool.result", { toolCallId, durationMs: 2, result }),
];
const hits = toolEvents("search_many", {
  kind: "search.batch",
  items: [{ kind: "search.results", durationMs: 2, query: "costumes", results: [ref] }],
});
const reads = toolEvents("knowledge_recall", read);
function cite(...entries) {
  const [begin, result] = toolEvents(
    "annotate_many",
    {
      kind: "annotate.batch",
      items: entries.map((entry) => ({ kind: "annotate.recorded", ref, ...entry })),
    },
    { citationCount: entries.length },
  );
  return [
    begin,
    ...entries.map((entry, index) =>
      event("citation", {
        toolCallId: "annotate_many" + (entries.length > 1 ? "#" + index : ""),
        ref,
        ...entry,
      }),
    ),
    result,
    event("citations.update", { added: [ref], removed: [] }),
  ];
}
const citations = cite(annotation);
const end = [
  event("text.delta", { delta: "Check completed." }),
  event("message.end", { stopReason: "end_turn" }),
];
function transcript(events, phase, roster = documents) {
  const encoded = new TextEncoder().encode(
    events.map((e) => "id: 1\ndata: " + JSON.stringify(e) + "\n\n").join(""),
  );
  const stream = new ReadableStream({
    start(controller) {
      for (let i = 0; i < encoded.length; i += 19) controller.enqueue(encoded.slice(i, i + 19));
      controller.close();
    },
  });
  return traceDialogue(stream.getReader(), "s", "m", roster, phase);
}

const direct = { question, includeLeads: true };
const mixed = {
  kind: "document.batch",
  items: [
    {
      ...doc,
      ref: { ...ref, documentId: "sibling" },
      document: { id: "sibling", content: passage },
    },
  ],
  unopened: [{ ...ref, snippet: passage, ts: 1792344480000 }],
};
function mixedRequest() {
  const req = structuredClone(initial());
  const params = req.tools.find((t) => t.function.name === "knowledge_recall").function.parameters;
  params.properties.includeLeads ??= { type: "boolean" };
  return req;
}

it("counts failed automatic reads only as leads, validating the recovery id before continuing", async () => {
  const retry = {
    kind: "error",
    code: "fetch_failed",
    message: "Retry with a smaller read.",
    retryDocumentId: ref.documentId,
  };
  const batch = { kind: "document.batch", items: [retry] };
  const trace = await transcript([...toolEvents(recall.tool, batch, { question }), ...end]);
  expect(trace.steps[0]).toMatchObject({ hits: ["doc"], reads: [], errors: ["fetch_failed"] });
  for (const bad of [
    toolEvents(
      recall.tool,
      { ...batch, items: [{ ...retry, retryDocumentId: "unknown-identity" }] },
      { question },
    ),
    toolEvents("fetch_many", batch, { documents: [{ documentId: ref.documentId }] }),
  ])
    await expect(transcript([...bad, ...end])).rejects.toThrow();
});

it("keeps unopened leads as hits only, even when the snippet exactly matches a delivered sibling", async () => {
  const events = toolEvents(recall.tool, mixed, direct);
  const gold = [{ id: "doc", anchor: "Félix" }];
  const trace = await transcript([...events, ...citations, ...end]);
  expect(trace.steps[0]).toMatchObject({ hits: ["doc"], reads: [{ id: "other", body: passage }] });
  expect(score(trace, gold)).toMatchObject({
    found: 0,
    reads: 1,
    quoted: 0,
    searchOnlyCitations: 1,
    completeRead: false,
  });
  const { packet } = await sealed("live", [...events, ...citations, ...end]);
  expect(JSON.parse(packet.input).citations).toEqual([]);
  expect(evaluate(packet, verdict)).toMatchObject({ grounded: false, acceptedProof: false });
  const fetch = toolEvents("fetch_many", read);
  for (const before of [true, false]) {
    const ordered = before ? [...fetch, ...citations] : [...citations, ...fetch];
    const delivered = await transcript([...events, ...ordered, ...end]);
    expect(score(delivered, gold)).toMatchObject({ found: 1, quoted: before ? 1 : 0 });
  }
});

it("limits leads to direct opted-in batches and leaves survey results as search hits", async () => {
  const survey = { ...direct, survey: true };
  const results = { kind: "search.results", durationMs: 1, query: question, results: [ref] };
  const trace = await transcript([...toolEvents(recall.tool, results, survey), ...end]);
  expect(trace.steps[0]).toMatchObject({ hits: ["doc"], reads: [] });
  for (const events of [
    toolEvents(recall.tool, mixed),
    toolEvents(recall.tool, mixed, survey),
    toolEvents(recall.tool, read, survey),
    toolEvents(recall.tool, { ...results, unopened: [ref] }, survey),
    toolEvents(
      recall.tool,
      { ...results, results: [{ ...ref, metadata: { note: "extra" } }] },
      survey,
    ),
    toolEvents(recall.tool, { ...mixed, unopened: Array(9).fill(ref) }, direct),
    toolEvents(recall.tool, { ...mixed, unopened: [ref, ref] }, direct),
    toolEvents(recall.tool, { ...read, unopened: [ref] }, direct),
    toolEvents("fetch_many", mixed, direct),
  ])
    await expect(transcript([...events, ...end])).rejects.toThrow();
  const empty = await transcript([...toolEvents(recall.tool, read, direct), ...end]);
  expect(empty.steps[0]).toMatchObject({ hits: [], reads: [{ id: "doc", body: passage }] });
});

it("validates leads on both surfaces before accepting another model turn", async () => {
  const missing = { ...ref, documentId: "unknown" };
  for (const bad of [
    missing,
    { ...ref, sourceId: "wrong" },
    navigationRef,
    { ...ref, breadcrumb: [{ documentId: "unknown", edge: "link" }] },
    { ...ref, provenance: { documents: [missing] } },
    { ...ref, provenance: { paths: [{ documentIds: ["unknown"] }] } },
    { ...ref, document: doc.document },
    { ...ref, knowledgeContext: { nodeId: "root-node" } },
    { ...ref, url: "https://example.org/preview" },
    { ...ref, metadata: { nested: { documentId: "opaque" } } },
    { ...ref, snippet: { text: passage } },
    { ...ref, ts: "Undeclared text" },
  ]) {
    const batch = { ...mixed, unopened: [bad] };
    await expect(transcript([...toolEvents(recall.tool, batch, direct), ...end])).rejects.toThrow();
    const invoke = vi.fn(async () => reply({ ...recall, arguments: direct }));
    const guard = vi.fn(async () => 0),
      reserve = vi.fn();
    const session = dialogue(question, invoke, guard, { reserve });
    const req = mixedRequest();
    const next = follow(req, await session.complete(req, signal, documents), batch);
    await expect(session.complete(next, signal, documents)).rejects.toThrow("tool-result");
    for (const f of [guard, reserve, invoke]) expect(f).toHaveBeenCalledOnce();
  }
});

it("counts only the unopened leads that fit after UTC labels, even when none fit", async () => {
  const stamp = "2026-06-05T17:28:00Z ";
  const leads = Array.from({ length: 8 }, (_, i) => ({
    ...ref,
    documentId: "event-" + i,
    snippet: stamp.repeat(9),
    ts: Date.parse(stamp.trim()),
  }));
  const roster = dialogueDocuments(
    new Map([
      ...originals,
      ...leads.map((hit) => [
        hit.documentId,
        {
          id: "mapped-" + hit.documentId,
          content: hit.snippet,
        },
      ]),
    ]),
    "stage",
    { ...navigationRef, nodeId: "root-node", content: navigationText },
  );
  for (const unopened of [leads, [{ ...leads[0], snippet: stamp.repeat(120) }]]) {
    const batch = { ...read, unopened };
    const shown = JSON.parse(modelResult(batch, "UTC"));
    const visible = shown.unopened ?? [];
    expect(visible.length).toBeLessThan(unopened.length);
    if (unopened.length === 1) expect(shown).not.toHaveProperty("unopened");
    else expect(visible[0].ts).toContain("UTC");
    const turn = dialogueTurn(roster);
    const session = dialogue(
      question,
      vi
        .fn()
        .mockResolvedValueOnce(reply({ ...recall, arguments: direct }))
        .mockResolvedValueOnce(reply({ answer: "Check completed." })),
    );
    const req = mixedRequest();
    const next = follow(req, await session.complete(req, signal, turn.documents), shown);
    await session.complete(next, signal, turn.documents);
    const callId = next.messages.at(-1).tool_call_id;
    const trace = await transcript(
      [...toolEvents(recall.tool, batch, direct, callId), ...end],
      undefined,
      turn.documents,
    );
    expect(turn.verify).not.toThrow();
    expect(trace.steps[0].hits).toEqual(visible.map((hit) => "mapped-" + hit.documentId));
    expect(trace.steps[0].reads).toEqual([{ id: "doc", body: passage }]);
  }
});

it("binds the actual mixed result to its model projection in either delivery order", async () => {
  for (const ownerFirst of [true, false]) {
    const turn = dialogueTurn(documents);
    const req = mixedRequest();
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(reply({ ...recall, arguments: direct }))
      .mockResolvedValueOnce(reply({ answer: "Check completed." }));
    const session = dialogue(question, invoke);
    const first = await session.complete(req, signal, turn.documents);
    const visible = JSON.parse(modelResult(mixed, "UTC"));
    const next = follow(req, first, visible);
    const callId = next.messages.at(-1).tool_call_id;
    const events = [...toolEvents(recall.tool, mixed, direct, callId), ...end];
    const owner = () => transcript(events, undefined, turn.documents);
    const model = () => session.complete(next, signal, turn.documents);
    await (ownerFirst ? owner() : model());
    expect(turn.verify).toThrow("Missing mixed recall receipt");
    await (ownerFirst ? model() : owner());
    expect(turn.verify).not.toThrow();
    const changed = structuredClone(visible);
    changed.unopened[0].snippet = "Different.";
    const mismatch = dialogueTurn(documents);
    mismatch.documents.mixedReceipt("model", callId, changed);
    await expect(transcript(events, undefined, mismatch.documents)).rejects.toThrow(
      "Mismatched mixed",
    );
  }
});

it("keeps mixed leads in the resumed transcript and refuses a rewritten preview", async () => {
  const start = mixedRequest();
  const session = dialogue(
    question,
    vi
      .fn()
      .mockResolvedValueOnce(reply({ ...recall, arguments: direct }))
      .mockResolvedValueOnce(reply({ answer: passage })),
  );
  const shown = JSON.parse(modelResult(mixed, "UTC"));
  const first = follow(start, await session.complete(start, signal, documents), shown);
  const answer = await session.complete(first, signal, documents);
  const ctx = session.context(passage);
  const ask = "What about the hats?";
  const next = structuredClone(first);
  next.messages.push(answer.choices[0].message, { role: "user", content: ask });
  const invoke = vi.fn(async () => reply({ answer: "Still to check." }));
  const resume = (request) =>
    dialogue(ask, invoke, undefined, { prior: ctx }).complete(request, signal, documents);
  const altered = structuredClone(next);
  altered.messages[3].content = JSON.stringify({ ...shown, unopened: [] });
  await expect(resume(altered)).rejects.toThrow("prior-history");
  expect(invoke).not.toHaveBeenCalled();
  await resume(next);
  expect(JSON.parse(invoke.mock.calls[0][1])).toEqual(next.messages.slice(1));
});

it("separates search hits from delivered reads, accepted citations and literal coverage", async () => {
  const anchor = [{ id: "doc", anchor: "Félix" }];
  const other = event("text.delta", { sessionId: "other", delta: "Wrong session" });
  const trace = await transcript([other, ...hits, ...reads, ...citations, ...end]);
  expect(trace.answer).toBe("Check completed.");
  expect(trace.steps[0].hits).toEqual(["doc"]);
  expect(score(trace, anchor)).toMatchObject({
    tools: 3,
    toolMs: 6,
    reads: 1,
    found: 1,
    quoted: 1,
    completeQuotes: true,
    answerGrade: null,
  });
  expect(score(trace, [{ id: "doc", anchor: "Later message." }])).toMatchObject({
    found: 0,
    quoted: 0,
  });
  expect(score(trace, [{ id: "other", anchor: "Félix" }])).toMatchObject({ found: 0, quoted: 0 });
  expect(score(await transcript([...hits, ...end]), anchor)).toMatchObject({ reads: 0, cited: 0 });
  expect(score(trace, [])).toMatchObject({ completeRead: null, completeQuotes: null });
});

it("separates first-request originals from tool reads without charging a fictional search", async () => {
  const opening = {
    reads: [],
    receipt: () => ({ status: "opened", eligible: 1 }),
    observe: (system) => {
      expect(system).toBe("Synthetic instructions");
      opening.reads.push({ id: "doc", body: originals.get("opaque").content });
    },
  };
  const roster = { ...documents, opening };
  const session = dialogue(question, async () => reply({ next: recall }));
  const start = initial();
  const response = await session.complete(start, signal, roster);
  expect(opening.reads).toHaveLength(1);
  await session.complete(follow(start, response, read), signal, roster);
  expect(opening.reads).toHaveLength(1);
  const trace = await transcript([...citations, ...end], undefined, roster);
  expect(trace.openingReceipt).toEqual({ status: "opened", eligible: 1 });
  expect(trace.citations[0].issue).toBeUndefined();
  const gold = [{ id: "doc", anchor: passage }];
  expect(score(trace, gold)).toMatchObject({
    tools: 1,
    reads: 1,
    openingReads: 1,
    found: 1,
    quoted: 1,
  });
  const wrong = await transcript(
    [...cite({ ...annotation, quote: "Another task" }), ...end],
    undefined,
    roster,
  );
  expect(wrong.citations[0].issue).toBe("unmatched-quote");
  const link = await transcript([...citations, ...end]);
  expect(score(link, gold)).toMatchObject({ tools: 1, reads: 0, found: 0, quoted: 0 });
});

it("keeps owner search-only and unread citations visible without credit, even after a later read", async () => {
  const gold = [{ id: "doc", anchor: "Félix" }];
  const sibling = toolEvents("knowledge_recall", {
    ...doc,
    ref: { ...ref, documentId: "sibling" },
    document: { ...doc.document, id: "sibling" },
  });
  // The same words on another record do not substantiate this citation.
  const trace = await transcript([...hits, ...sibling, ...hits, ...citations, ...reads, ...end]);
  expect(trace.citations[0]).toMatchObject({ quote: passage, issue: "search-only" });
  expect(score(trace, gold)).toMatchObject({
    completeRead: true,
    quoted: 0,
    cited: 0,
    requiredCited: 0,
    completeQuotes: false,
    unprovenCitations: 1,
    searchOnlyCitations: 1,
    unreadCitations: 0,
    unmatchedQuotes: 0,
  });
  const unseen = await transcript([...citations, ...end]);
  expect(score(unseen, gold)).toMatchObject({
    unreadCitations: 1,
    searchOnlyCitations: 0,
    quoted: 0,
  });
});

it("scores an ordinary out-of-passage quote as a miss but rejects a missing recall receipt", async () => {
  const offscreen = cite({ ...annotation, quote: "Later message." });
  const ordinary = toolEvents("fetch_many", read);
  const trace = await transcript([...ordinary, ...offscreen, ...end]);
  expect(score(trace, [{ id: "doc", anchor: "Later message." }])).toMatchObject({
    unmatchedQuotes: 1,
    unprovenCitations: 1,
    quoted: 0,
    found: 0,
  });
  for (const quote of ["Later message.", "Invented text.", undefined])
    await expect(transcript([...reads, ...cite({ ...annotation, quote }), ...end])).rejects.toThrow(
      "recall-receipt",
    );
  const nextPage = toolEvents("fetch_many", {
    kind: "document.batch",
    items: [{ ...doc, document: { ...doc.document, content: "Later message." } }],
  });
  const recovered = await transcript([...reads, ...nextPage, ...offscreen, ...end]);
  expect(score(recovered, [{ id: "doc", anchor: "Later message." }])).toMatchObject({ quoted: 1 });
});

it("still requires exact panel, document, displayed text and attribution receipts", async () => {
  await expect(transcript([...reads, ...citations.slice(0, -1), ...end])).rejects.toThrow(
    "panel-mismatch",
  );
  for (const changed of [
    { quote: "kept" },
    { quoteAuthor: "Other" },
    { quoteIsSelf: true },
    { note: "changed" },
  ]) {
    const altered = cite({ ...annotation, ...changed });
    for (const source of [hits, reads])
      await expect(
        transcript([...source, citations[0], altered[1], ...citations.slice(2), ...end]),
      ).rejects.toThrow("annotation-mismatch");
  }
  for (const changed of [{ id: "another" }, { content: "Not the original." }])
    await expect(
      transcript([
        ...toolEvents("knowledge_recall", { ...doc, document: { ...doc.document, ...changed } }),
        ...end,
      ]),
    ).rejects.toThrow("read-body");
  await expect(transcript([...reads])).rejects.toThrow("incomplete");
});

it("keeps the SSE failure and paid round evidence if teardown cancels the next bridge request", async () => {
  const session = dialogue(question, async () => reply(recall));
  const next = follow(initial(), await session.complete(initial(), signal));
  let phase;
  await expect(
    transcript([...reads, ...citations.slice(0, -1), ...end], (name) => {
      phase = name;
    }),
  ).rejects.toThrow("panel-mismatch");
  await expect(session.complete(next, AbortSignal.abort())).rejects.toThrow("aborted");
  expect(failureDetails(phase, session.failure)).toEqual({
    failure: "transcript-panel-mismatch",
    gatewayPhase: "transcript-panel-mismatch",
    bridgeFailure: "aborted-envelope",
  });
  expect(session.rounds).toMatchObject([
    { started: true, outcome: "knowledge_recall", usage: { inputTokens: 7 } },
  ]);
  expect(failureDetails("transcript-incomplete", "guard")).toMatchObject({
    failure: "guard",
    gatewayPhase: "transcript-incomplete",
  });
});

it("requires a matching, delivered, fully cited reply to end on a tool round", async () => {
  const trace = await transcript([...reads, ...citations, ...end]);
  const rounds = [
    { outcome: "knowledge_recall" },
    { outcome: "annotate_many", citedAnswerHash: digest(trace.answer) },
  ];
  expect(deliveredCitedAnswer(rounds, trace)).toBe(true);
  for (const args of [
    { citationCount: 2 },
    { citationCount: 1, extra: "unexpected" },
    { citationCount: "1" },
  ]) {
    trace.steps[1].args = args;
    expect(deliveredCitedAnswer(rounds, trace)).toBe(false);
  }
  trace.steps[1].args = { citationCount: 1 };
  expect(deliveredCitedAnswer(rounds, trace)).toBe(true);
  expect(deliveredCitedAnswer(rounds, { ...trace, answer: "A different answer." })).toBe(false);
  expect(deliveredCitedAnswer(rounds, { ...trace, citations: [] })).toBe(false);
  expect(deliveredCitedAnswer(rounds.slice(1), trace)).toBe(false);
  trace.steps[1].errors.push("bad");
  expect(deliveredCitedAnswer(rounds, trace)).toBe(false);
});

it("keeps a legacy clean score gradeable and a paid abort ungraded and reserved", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "dialogue-legacy-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const old = { id: "case", kind: "history", question, gold: [{ id: "doc", anchor: "Félix" }] };
  const aborted = { ...old, id: "interrupted" };
  const probes = [old, aborted];
  const log = journal(root, "live", [], probes);
  const trace = await transcript([...reads, ...citations, ...end]);
  const rounds = ["knowledge_recall", "annotate_many", "answer"].map((outcome, index) => ({
    number: index + 1,
    started: true,
    outcome,
  }));
  for (const { number } of rounds) log.reserve(old.id, number);
  log.finish({
    ...old,
    mode: "live",
    rounds,
    trace,
    elapsedMs: 2500,
    score: {
      tools: 2,
      toolMs: 4,
      errors: 0,
      reads: 1,
      documents: 1,
      required: 1,
      found: 1,
      quoted: 1,
      cited: 1,
      requiredCited: 1,
      requiredDocuments: 1,
      completeRead: true,
      completeQuotes: true,
      answerGrade: null,
    },
  });
  log.reserve(aborted.id, 1);
  log.finish({
    ...aborted,
    mode: "live",
    rounds: rounds.slice(0, 1),
    elapsedMs: 350,
    failure: "aborted",
  });
  const resumed = journal(root, "existing", [], probes);
  expect(resumed.select("next", 2)).toEqual([]);
  expect(resumed.report()).toMatchObject({
    finished: 1,
    calls: 4,
    failures: [aborted.id],
    unprovenCitations: 0,
  });
  expect(assignment(resumed, old, passage).evidence.completeQuotes).toBe(true);
  expect(() => assignment(resumed, aborted, passage)).toThrow("Incomplete");
});

it("translates the host's search and paging schemas only when offered", async () => {
  const req = initial();
  req.tools.push(...convertToolsToOpenAI([createSearchManyTool(deps), fetchMany]));
  for (const call of [
    { tool: "search_many", arguments: { queries: [{ query: "costumes" }] } },
    { tool: "fetch_many", arguments: { documents: [{ documentId: "opaque", contentOffset: 8 }] } },
  ]) {
    const session = dialogue(question, async () => reply(call));
    const response = await session.complete(req, signal, documents);
    const fn = response.choices[0].message.tool_calls[0].function;
    expect(fn.name).toBe(call.tool);
    expect(JSON.parse(fn.arguments)).toEqual(call.arguments);
  }
});

it("strips omitted options recursively on the strict bridge and rechecks the original contract", async () => {
  const req = initial();
  req.tools.push(...convertToolsToOpenAI([fetchMany]));
  const model = vi.fn(async () =>
    reply({
      next: {
        tool: "fetch_many",
        arguments: {
          documents: [{ documentId: "opaque", contentOffset: null }],
          includeNeighbors: null,
        },
      },
    }),
  );
  const response = await dialogue(question, model).complete(req, signal);
  expect(JSON.parse(response.choices[0].message.tool_calls[0].function.arguments)).toEqual({
    documents: [{ documentId: "opaque" }],
  });
  const schema = model.mock.calls[0][3];
  expect(schema.required).toEqual(["next"]);
  const options = schema.properties.next.anyOf;
  expect(options.map((x) => x.properties.tool?.enum?.[0])).toEqual([
    undefined,
    "knowledge_recall",
    "annotate_many",
    "knowledge_fetch",
    "fetch_many",
  ]);
  expect(JSON.stringify(schema)).not.toContain('"editing"');
  const args = options.at(-1).properties.arguments;
  expect(args.additionalProperties).toBe(false);
  const doc = args.properties.documents.items;
  expect(doc.required).toContain("contentOffset");
  expect(doc.properties.contentOffset.anyOf).toContainEqual({ type: "null" });
  for (const next of [
    { tool: "knowledge_fetch", arguments: { editing: true, id: "page" } },
    { tool: "fetch_many", arguments: { documents: [{ documentId: null }] } },
    { tool: "run_sql", arguments: {} },
    { tool: "knowledge_recall", arguments: { limit: 42, question } },
  ]) {
    const session = dialogue(question, async () => reply({ next }));
    await expect(session.complete(req, signal, documents)).rejects.toThrow();
  }
});

it("runs the absolute guard without shell, arguments, output or ambient credentials", async () => {
  vi.stubEnv("CODEX_HOME", undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  expect(spawn).toBe(launch);
  const child = new EventEmitter();
  launch.mockReturnValueOnce(child);
  expect(() => quotaGuard("relative", "/sandbox")).toThrow();
  const checking = quotaGuard("/guard", "/sandbox")(signal);
  const [command, args, opts] = launch.mock.calls.at(-1);
  expect(command).toBe("/guard");
  expect(args).toEqual([]);
  expect(opts.shell).toBeFalsy();
  expect(Object.keys(opts.env).sort()).toEqual(["HOME", "PATH"]);
  expect(opts.stdio).toBe("ignore");
  expect(opts.timeout).toBeGreaterThan(0);
  child.emit("exit", 80);
  expect(await checking).toBe(80);
});

it("checks the prepared catalog again after each successful guard, before reserving a turn", async () => {
  const reserve = vi.fn();
  const model = vi.fn();
  await withModel(process.execPath, async (_run, check, stop) => {
    for (const change of [false, true]) {
      launch.mockImplementationOnce((_command, _args, { cwd }) => {
        const child = new EventEmitter();
        queueMicrotask(() => {
          if (change)
            writeFileSync(
              join(cwd, "catalog.json"),
              JSON.stringify({ models: [{ slug: "synthetic-b" }] }),
            );
          child.emit("exit", 0);
        });
        return child;
      });
      if (!change) await expect(check(stop)).resolves.toBe(0);
      else {
        const session = dialogue(question, model, check, { reserve });
        await expect(session.complete(initial(), stop)).rejects.toThrow("guard");
        expect(session.rounds).toEqual([{ number: 1, started: false }]);
      }
    }
  });
  expect(reserve).not.toHaveBeenCalled();
  expect(model).not.toHaveBeenCalled();
});

it("checks the same explicit Codex home as the model and refuses profile drift", async () => {
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv("HOME", "/fictional/home");
  vi.stubEnv("CODEX_HOME", "relative");
  expect(() => quotaGuard("/guard", "/sandbox")).toThrow(/home/);
  vi.stubEnv("CODEX_HOME", "/fictional/profile");
  vi.stubEnv("UNRELATED_SETTING", "never pass");
  const check = quotaGuard("/guard", "/sandbox");
  const child = new EventEmitter();
  launch.mockReturnValueOnce(child);
  const checking = check(signal);
  expect(launch.mock.calls.at(-1)[2].env).toStrictEqual({
    HOME: "/fictional/home",
    CODEX_HOME: "/fictional/profile",
    PATH: process.env.PATH,
  });
  child.emit("exit", 0);
  await expect(checking).resolves.toBe(0);
  const count = launch.mock.calls.length;
  vi.stubEnv("CODEX_HOME", "/fictional/other");
  await expect(check(signal)).resolves.toBeNull();
  expect(launch).toHaveBeenCalledTimes(count);
});

it("stops after a recorded gateway failure if cancelled between paid rounds", async () => {
  const before = process.listeners("SIGTERM");
  let batches = 0;
  const queue = captureQueue(["first", "second"], async (reserve, finish) => {
    if (++batches !== 1) throw Error("Unexpected new batch");
    await withModel(process.execPath, async (_run, _check, stop) => {
      reserve("first", 1);
      // Invoke only this batch's listener. Never send a process signal.
      const added = process.listeners("SIGTERM").filter((fn) => !before.includes(fn));
      expect(added).toHaveLength(1);
      added[0]("SIGTERM");
      expect(stop.aborted).toBe(true);
      finish({ id: "first", failure: "transcript", rounds: [{ started: true, guardExit: 0 }] });
    });
  });
  await expect(queue).rejects.toMatchObject({ name: "AbortError" });
  expect(batches).toBe(1);
  expect(process.listeners("SIGTERM")).toEqual(before);
});

it("admits a single authenticated conversation, keeping discovery, probes and retries free", async () => {
  expect(createServer).toBe(bind);
  const server = Object.assign(new EventEmitter(), {
    listen: vi.fn((_port, _host, ready) => ready()),
    address: () => ({ port: 17701 }),
    close: (done) => done(),
    closeAllConnections: vi.fn(),
  });
  bind.mockReturnValueOnce(server);
  const model = vi.fn(async () => reply({ answer: "Checked." }));
  const bridge = await openBridge(dialogue(question, model));
  try {
    expect(server.listen).toHaveBeenCalledWith(0, "127.0.0.1", expect.any(Function));
    const [dispatch] = bind.mock.calls.at(-1);
    const auth = { authorization: "Bearer " + bridge.backend.apiKey };
    const post = (body, headers = auth) =>
      new Promise((resolve) => {
        const request = {
          headers,
          method: body ? "POST" : "GET",
          url: body ? "/v1/chat/completions" : "/v1/models",
          async *[Symbol.asyncIterator]() {
            yield Buffer.from(JSON.stringify(body));
          },
        };
        let status;
        dispatch(
          request,
          Object.assign(new EventEmitter(), {
            writeHead: (code) => {
              status = code;
            },
            end: () => resolve(status),
          }),
        );
      });
    expect(await post()).toBe(200);
    expect(await post(initial())).toBe(409);
    bridge.arm(signal, documents);
    expect(await post(initial(), {})).toBe(403);
    expect(await post(initial(), { ...auth, origin: "https://example.org" })).toBe(403);
    expect(await post({ ...initial(), stream: true })).toBe(400);
    expect(await post({ model: MODEL, messages: [{ content: "ping" }], max_tokens: 1 })).toBe(200);
    expect(model).not.toHaveBeenCalled();
    expect(await post(initial())).toBe(200);
    expect(await post(initial())).toBe(409);
    expect(model).toHaveBeenCalledOnce();
  } finally {
    await bridge.close();
  }
});

const verdict = {
  id: "case",
  verdict: "correct",
  action: "answer",
  namesAlternatives: false,
  asksWhich: false,
  supported: true,
  reason: "Matches the statement.",
};

async function sealed(mode = "live", events = [...reads, ...citations, ...end]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "dialogue-judge-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const probe = { id: "case", kind: "history", question, gold: [{ id: "doc", anchor: "Félix" }] };
  const log = journal(root, mode, [], [probe]);
  const trace = await transcript(events);
  trace.steps[0].args = { unrelated: "Unrelated tool instructions" };
  trace.steps[0].reads.push({ id: "other", body: "Unrelated evidence" });
  trace.answer = "Félix.\nThe handoff is still open.";
  const rounds = [...trace.steps.map((s) => s.tool), "answer"].map((outcome, index) => ({
    number: index + 1,
    started: true,
    outcome,
  }));
  for (const round of rounds) log.reserve(probe.id, round.number);
  log.finish({
    ...probe,
    mode,
    rounds,
    trace,
    score: score(trace, probe.gold),
    chatMs: 354,
    elapsedMs: 25_000,
  });
  const resumed = journal(root, "existing", [], [probe]);
  const packet = assignment(resumed, probe, "Félix kept them. No handoff confirmed.");
  return { log: resumed, packet, probe };
}

it("grades the answer but sends no unproven citation to the judge and withholds even mixed proof", async () => {
  const bad = { ...annotation, quote: "Félix invented this.", note: "Do not forward." };
  for (const mix of [false, true]) {
    const events = mix
      ? [...toolEvents("fetch_many", read), ...cite(annotation, bad), ...end]
      : [...hits, ...cite(bad), ...end];
    const { log, packet } = await sealed("live", events);
    expect(JSON.parse(packet.input).citations).toEqual(
      mix ? [{ source: "S1", quote: passage }] : [],
    );
    expect(packet.evidence.completeQuotes).toBe(mix);
    expect(evaluate(packet, verdict)).toMatchObject({
      correct: true,
      grounded: false,
      strict: false,
      acceptedProof: false,
    });
    expect(log.report()).toMatchObject({
      finished: 1,
      failures: [],
      citations: mix ? 2 : 1,
      unprovenCitations: 1,
      searchOnlyCitations: mix ? 0 : 1,
      unmatchedQuotes: mix ? 1 : 0,
    });
  }
});

it("grades a sealed submission once with only the visible answer, accepted quote and same-case key", async () => {
  const { log, packet } = await sealed();
  const check = vi.fn(async () => 0);
  const run = vi.fn(async () => reply(verdict));
  await expect(gradeOnce(log, packet, run, check, signal)).rejects.toThrow();
  dryGrade(log, packet);
  await expect(
    gradeOnce(log, { ...packet, input: "changed" }, run, check, signal),
  ).rejects.toThrow();
  expect(check).not.toHaveBeenCalled();
  await expect(gradeOnce(log, packet, run, async () => 80, signal)).rejects.toThrow("80");
  expect(run).not.toHaveBeenCalled();
  await gradeOnce(log, packet, run, check, signal);
  await expect(gradeOnce(log, packet, run, check, signal)).rejects.toThrow();
  expect(check).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledOnce();
  expect(JSON.parse(run.mock.calls[0][1])).toEqual({
    id: "case",
    question,
    reference: "Félix kept them. No handoff confirmed.",
    anchors: [{ source: "S1", anchor: "Félix" }],
    reply: "Félix.\nThe handoff is still open.",
    citations: [{ source: "S1", quote: passage }],
  });
  expect(gradeReport(log, [packet])).toMatchObject({
    graded: 1,
    correct: 1,
    acceptedProof: 1,
    input: 7,
    cached: 4,
    output: 2,
  });
  expect(log.report()).toMatchObject({
    p50ChatMs: 354,
    p95ChatMs: 354,
    toolCalls: 2,
    citations: 1,
    toolCallsWithoutErrors: 2,
  });
});

it("keeps answer disposition separate from grounding, including documented open states", async () => {
  const { packet } = await sealed();
  expect(evaluate(packet, verdict).correct).toBe(true);
  expect(evaluate(packet, { ...verdict, action: "insufficient" }).correct).toBe(false);
  expect(evaluate(packet, { ...verdict, supported: false })).toMatchObject({
    correct: true,
    strict: false,
    acceptedProof: false,
  });
  expect(evaluate({ ...packet, allSourcesQuoted: false }, verdict)).toMatchObject({
    grounded: true,
    strict: false,
    acceptedProof: false,
  });
  const clarify = { ...verdict, action: "clarify", asksWhich: true, namesAlternatives: true };
  const ambiguous = { ...packet, kind: "ambiguous" };
  expect(evaluate(ambiguous, clarify).correct).toBe(true);
  for (const absent of ["asksWhich", "namesAlternatives"])
    expect(evaluate(ambiguous, { ...clarify, [absent]: false }).correct).toBe(false);
  const missing = { ...packet, kind: "absent", quoted: false };
  const abstention = { ...verdict, action: "insufficient" };
  expect(evaluate(missing, verdict).correct).toBe(false);
  expect(evaluate(missing, abstention)).toMatchObject({
    correct: true,
    strict: true,
    acceptedProof: null,
  });
  expect(evaluate({ ...missing, searched: false }, abstention)).toMatchObject({
    correct: true,
    strict: false,
  });
  for (const malformed of [
    { ...verdict, id: "other" },
    [verdict, verdict],
    { ...verdict, extra: 1 },
    { ...verdict, verdict: "unknown" },
  ])
    expect(() => evaluate(packet, malformed)).toThrow();
});

it("refuses paid judgment of a puppet run or a modified result", async () => {
  const { packet, log } = await sealed("dry");
  const run = vi.fn();
  dryGrade(log, packet);
  await expect(gradeOnce(log, packet, run, async () => 0, signal)).rejects.toThrow();
  const path = log.file("case", "result");
  const edited = readPrivate(path);
  edited.trace.answer = "Changed";
  writeFileSync(path, JSON.stringify(edited));
  expect(() => log.captured("case")).toThrow();
  expect(run).not.toHaveBeenCalled();
});

it.each(["guard", "judgment"])(
  "rejects a changed input during the %s before publishing a judgment",
  async (when) => {
    const { log, packet } = await sealed();
    dryGrade(log, packet);
    const change = () => writeFileSync(log.file("case", "grade-dry"), "{}");
    const guard = async () => {
      if (when === "guard") change();
      return 0;
    };
    const run = vi.fn(async () => {
      change();
      return reply(verdict);
    });
    await expect(gradeOnce(log, packet, run, guard, signal)).rejects.toThrow(/Changed judgment/);
    expect(run).toHaveBeenCalledTimes(when === "guard" ? 0 : 1);
    expect(existsSync(log.file("case", "grade-result"))).toBe(false);
    expect(existsSync(log.file("case", "grade-attempt"))).toBe(when === "judgment");
  },
);

it("keeps an interrupted judgment visible and never retries its reservation", async () => {
  const { log, packet } = await sealed();
  dryGrade(log, packet);
  writeFileSync(log.file(packet.key.id, "grade-attempt"), JSON.stringify(packet.key), {
    mode: 0o600,
    flag: "wx",
  });
  const run = vi.fn();
  await expect(gradeOnce(log, packet, run, async () => 0, signal)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(gradeReport(log, [packet])).toMatchObject({
    calls: 1,
    ungraded: 1,
    interrupted: 1,
    unknownUsage: 1,
  });
});

it.each(["model", "invalid-grade"])("accounts for %s failures without retry", async (failure) => {
  const { log, packet } = await sealed();
  const run = vi.fn(async () => {
    if (failure === "model") throw Error("private diagnostic");
    return reply({ ...verdict, id: "wrong" });
  });
  dryGrade(log, packet);
  expect(await gradeOnce(log, packet, run, async () => 0, signal)).toBe(failure);
  await expect(gradeOnce(log, packet, run, async () => 0, signal)).rejects.toThrow();
  expect(run).toHaveBeenCalledOnce();
  expect(gradeReport(log, [packet])).toMatchObject({
    graded: 0,
    ungraded: 1,
    failures: 1,
    unknownUsage: failure === "model" ? 1 : 0,
  });
  expect(JSON.stringify(readPrivate(log.file("case", "grade-result")))).not.toMatch(
    /private diagnostic|wrong/,
  );
});

const navigationDocument = {
  kind: "document",
  ref: navigationRef,
  document: {
    id: navigationRef.documentId,
    sourceId: navigationRef.sourceId,
    content: navigationText.slice(0, 12),
    knowledgeContext: {
      nodeId: "root-node",
      kind: "root",
      provenance: { items: [] },
      navigation: { items: [] },
    },
  },
};
const navSearch = (...results) => ({
  kind: "search.batch",
  items: [
    {
      kind: "search.results",
      query: "directions",
      durationMs: 1,
      results,
    },
  ],
});
function navigationCitation() {
  const entry = {
    ref: navigationRef,
    documentId: navigationRef.documentId,
    quote: navigationText,
    note: "navigation note",
  };
  const events = cite(entry);
  events[0].payload.args = { annotations: [entry] };
  events.at(-1).payload.added = [navigationRef];
  return events;
}

it("separates the checked root from originals without weakening annotation or panel agreement", async () => {
  const events = [
    ...toolEvents("search_many", navSearch(navigationRef, ref)),
    ...toolEvents("fetch_many", { kind: "document.batch", items: [navigationDocument, doc] }),
    ...navigationCitation(),
    ...citations,
    ...end,
  ];
  const trace = await transcript(events);
  expect(trace.navigation).toEqual({ hits: 1, reads: 1, citations: 1 });
  expect(trace.steps[0].hits).toEqual(["doc"]);
  expect(trace.steps[1].reads).toEqual([{ id: "doc", body: passage }]);
  expect(trace.citations).toHaveLength(1);
  expect(JSON.stringify(trace)).not.toMatch(/root-opaque|Orientation|navigation note/);
  const { log, packet } = await sealed("live", events);
  expect(log.report()).toMatchObject({
    citations: 1,
    navigationHits: 1,
    navigationReads: 1,
    navigationCitations: 1,
  });
  expect(JSON.parse(packet.input).citations).toEqual([{ source: "S1", quote: passage }]);
  expect(packet.input).not.toMatch(/root-opaque|Orientation|navigation note/);
  expect(packet.evidence).toMatchObject({ unprovenCitations: 1, cited: 1, completeQuotes: true });
  expect(evaluate(packet, verdict)).toMatchObject({
    correct: true,
    grounded: false,
    acceptedProof: false,
  });
  const mismatch = navigationCitation();
  mismatch[1].payload.quote = "different";
  await expect(transcript([...mismatch, ...end])).rejects.toThrow("annotation-mismatch");
  await expect(transcript([...navigationCitation().slice(0, -1), ...end])).rejects.toThrow(
    "panel-mismatch",
  );
});

it("gives a root page no original read, hit or quote credit even with identical words", async () => {
  const trace = await transcript([
    ...toolEvents("search_many", navSearch(navigationRef)),
    ...toolEvents("knowledge_fetch", { kind: "document.batch", items: [navigationDocument] }),
    ...navigationCitation(),
    ...end,
  ]);
  expect(trace.steps.flatMap((step) => step.hits)).toEqual([]);
  expect(trace.citations).toEqual([]);
  expect(score(trace, [{ id: navigationRef.documentId, anchor: "Orientation" }])).toMatchObject({
    reads: 0,
    documents: 0,
    found: 0,
    quoted: 0,
    cited: 0,
    unprovenCitations: 1,
    completeRead: false,
    completeQuotes: false,
  });
  await expect(
    transcript([...toolEvents("knowledge_recall", navigationDocument), ...end]),
  ).rejects.toThrow("recall-navigation");
  await expect(
    transcript([
      ...toolEvents("fetch_many", {
        ...navigationDocument,
        document: { ...navigationDocument.document, content: "Not the original" },
      }),
      ...end,
    ]),
  ).rejects.toThrow("read-body");
});

it("refuses a late or relabeled document, even with a trusted source name, alias or panel removal", async () => {
  const late = { ...navigationRef, documentId: "another-root" };
  const forged = { ...navigationRef, sourceId: "stage" };
  for (const [events, reason] of [
    [toolEvents("search_many", navSearch(late)), "unknown-document"],
    [toolEvents("search_many", navSearch(forged)), "source-mismatch"],
    [
      toolEvents("search_many", navSearch({ ...ref, documentId: "wiki:root-node" })),
      "unknown-document",
    ],
    [toolEvents("fetch_many", { ...doc, neighbors: [late] }), "unknown-document"],
    [
      toolEvents("fetch_many", {
        ...doc,
        document: { ...doc.document, sourceId: navigationRef.sourceId },
      }),
      "source-mismatch",
    ],
    [[event("citations.update", { added: [], removed: [late.documentId] })], "unknown-document"],
    [
      [event("citation", { toolCallId: "fake", documentId: late.documentId, ref: late })],
      "unknown-document",
    ],
  ]) {
    let phase;
    await expect(
      transcript([...events, ...end], (stage) => {
        phase = stage;
      }),
    ).rejects.toThrow(reason);
    expect(phase).toBe("transcript-" + reason);
  }
  expect(() =>
    dialogueDocuments(originals, "stage", {
      ...navigationRef,
      documentId: "opaque",
      nodeId: "root-node",
      content: navigationText,
    }),
  ).toThrow("Ambiguous");
});

it("admits no navigation exception on a parked reader without a root", () => {
  const parked = dialogueDocuments(originals, "stage", null);
  expect(parked.lookup("opaque")?.id).toBe("doc");
  expect(() => parked.lookup(navigationRef.documentId)).toThrow("unknown-document");
  expect(() => parked.lookup("in-progress")).toThrow("unknown-document");
});

it("blocks an unexpected result before the next guard, reservation or model turn", async () => {
  const current = { ...ref, sourceId: "omnesis-chat", documentId: "in-progress" };
  const mixed = { ...doc, neighbors: [current] };
  for (const result of [
    { ...read, items: [mixed] },
    {
      ...read,
      items: [
        { ...doc, ref: { ...ref, breadcrumb: [{ documentId: current.documentId, edge: "link" }] } },
      ],
    },
    { ...read, items: [{ ...doc, ref: { ...ref, provenance: { documents: [current] } } }] },
    {
      ...read,
      items: [
        {
          ...doc,
          ref: { ...ref, provenance: { paths: [{ documentIds: ["opaque", current.documentId] }] } },
        },
      ],
    },
    {
      ...read,
      items: [{ ...doc, ref: current, document: { ...doc.document, id: current.documentId } }],
    },
  ]) {
    const model = vi.fn(puppet);
    const guard = vi.fn(async () => 0),
      reserve = vi.fn();
    const session = dialogue(question, model, guard, { reserve });
    const next = follow(initial(), await session.complete(initial(), signal, documents), result);
    await expect(session.complete(next, signal, documents)).rejects.toThrow(
      "tool-result-unknown-document",
    );
    expect(model).toHaveBeenCalledTimes(1);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(session.rounds).toHaveLength(1);
  }
});

it("accepts truncated model text and opaque IDs, with no scan of untrusted prose", async () => {
  const opaque = "a".repeat(64);
  const known = { ...ref, documentId: opaque };
  const roster = dialogueDocuments(
    new Map([[opaque, { id: "synthetic", content: passage }]]),
    "stage",
    { ...navigationRef, nodeId: "root-node", content: navigationText },
  );
  const model = vi.fn(puppet);
  const session = dialogue(question, model);
  const result = {
    kind: "document.batch",
    items: [
      {
        kind: "document",
        ref: { ...known, ts: "2026-10-02 10:00 UTC" },
        document: {
          id: opaque,
          content: '{"documentId":"not a reference"}',
          metadata: { documentId: "untrusted" },
          contentRange: { truncated: true },
        },
      },
      { kind: "error", code: "result_too_large", message: "narrow the selection" },
    ],
  };
  const start = rehearsalStart();
  const next = follow(start, await session.complete(start, signal, roster), result);
  await session.complete(next, signal, roster);
  expect(model).toHaveBeenCalledTimes(2);
  expect(() => roster.checkResult("search_many", navSearch(navigationRef, known))).not.toThrow();
});

it("checks child progress identities without counting the same read twice", async () => {
  const [start, finish] = toolEvents("fetch_many", read);
  const child = (result) =>
    event("tool.child.result", { toolCallId: "fetch_many", childIndex: 0, result });
  const trace = await transcript([start, child(doc), finish, ...end]);
  expect(trace.steps[0].reads).toHaveLength(1);
  await expect(
    transcript([start, child({ ...doc, ref: { ...ref, documentId: "later" } }), finish, ...end]),
  ).rejects.toThrow("unknown-document");
});

it("binds dialogue capture to the reader, history guard and model-visible preview budget", () => {
  const baseline = captureFingerprint("dev", (file) => file);
  for (const changed of [
    "evals/brain-life/reader-ready.mts",
    "evals/brain-life/rehearsal-search.mts",
    "packages/core/src/agent-protocol.ts",
    "packages/gateway/src/agent/service.ts",
    "packages/gateway/src/agent/ports.ts",
    "packages/gateway/src/agent/turn-context.ts",
    "packages/gateway/src/agent/turn-orientation.ts",
    "packages/gateway/src/agent/agent-lifecycle.ts",
    "packages/gateway/src/agent/open-originals.ts",
    "packages/gateway/src/agent/returning-store.ts",
    "packages/gateway/src/agent/returning-evidence.ts",
    "packages/gateway/src/brain/knowledge/owner-orientation.ts",
    "packages/gateway/src/brain/knowledge/context-reads.ts",
    "packages/gateway/src/brain/knowledge/orientation-version.ts",
    "packages/gateway/src/brain/knowledge/orientation-briefs.ts",
    "packages/agent/src/source-passage-delivery.ts",
    "packages/agent/src/backend.ts",
    "packages/agent/src/tool-result-budget.ts",
    "packages/agent/src/local-times.ts",
    "packages/agent/src/session.ts",
    "packages/agent/src/tools/citation-history.ts",
    "packages/agent/src/tools/fetch-document.ts",
    "packages/agent/src/tools/fetch-many.ts",
    "packages/agent/src/tools/recall-check.ts",
    "packages/agent/src/tools/search.ts",
    "packages/agent/src/tools/search-many.ts",
  ]) {
    const revised = captureFingerprint("dev", (file) => (file === changed ? "changed" : file));
    expect(revised, changed).not.toBe(baseline);
  }
});

it("permits replay and grading but refuses to resume a previous capture protocol", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "dialogue-protocol-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const probes = [{ id: "one", question }];
  const open = (mode) => journal(root, mode, [], probes);
  expect(open("live").report().protocol).toBe("owner-delivery-v1");
  const file = join(root, "dialogue.json");
  const { protocol, capture, format, runId, ...legacy } = readPrivate(file);
  expect(format).toBe(5);
  expect(runId).toHaveLength(36);
  expect(capture).toMatch(/^[0-9a-f]{64}$/);
  expect(open("existing").report().capture).toBe(capture);
  writeFileSync(
    file,
    JSON.stringify({ format: 5, protocol, capture: "0".repeat(64), runId, ...legacy }),
  );
  expect(open("existing").report().capture).toBe("0".repeat(64));
  expect(() => open("live")).toThrow(/Incompatible/);
  writeFileSync(file, JSON.stringify({ format: 4, protocol, capture, ...legacy }));
  expect(open("existing").report().capture).toBe(capture);
  expect(() => open("live")).toThrow(/Incompatible/);
  writeFileSync(file, JSON.stringify({ format: 4, protocol, capture: "unknown", ...legacy }));
  expect(() => open("existing")).toThrow(/fingerprint/);
  writeFileSync(file, JSON.stringify({ format: 3, protocol: "cited-replies-v1", ...legacy }));
  expect(open("existing").report().protocol).toBe("cited-replies-v1");
  expect(() => open("live")).toThrow(/Incompatible/);
  writeFileSync(file, JSON.stringify({ format: 2, ...legacy }));
  expect(open("existing").report().protocol).toBe("separate-replies-v2");
  expect(() => open("live")).toThrow(/Incompatible/);
});

function familyQuestion() {
  const start = initial();
  start.tools.push(tool("ask_clarification"));
  const args = {
    question: "Which set?",
    choices: [{ label: "A" }, { label: "B", description: "Original" }],
  };
  const result = {
    kind: "structured",
    resultType: "conversation.clarification",
    data: { id: "55193266-c20a-4f47-8fbe-33dd67e672c9", ...args },
  };
  const model = vi
    .fn()
    .mockResolvedValueOnce(reply({ tool: "ask_clarification", arguments: args }))
    .mockResolvedValueOnce(reply({ answer: "Which set, A or B?" }));
  return { start, args, result, model };
}

it("offers the owner's question only in the elected interactive study and matches its receipt", async () => {
  const { start, result, model } = familyQuestion();
  await expect(
    dialogue(question, familyQuestion().model).complete(start, signal, documents),
  ).rejects.toThrow("unavailable");
  const trial = dialogue(question, model, undefined, { clarifications: true });
  const next = follow(start, await trial.complete(start, signal, documents), result);
  expect(model.mock.calls[0][0]).toContain('"ask_clarification"');
  await trial.complete(next, signal, documents);
  expect(trial.done).toBe(true);
  expect(model).toHaveBeenCalledTimes(2);
});

it("requires the actual offer and refuses invented owner choices or evidence on a question receipt", async () => {
  const { start, result, model, args } = familyQuestion();
  await expect(
    dialogue(question, model, undefined, { clarifications: true }).complete(
      initial(),
      signal,
      documents,
    ),
  ).rejects.toThrow("capabilities");
  expect(model).not.toHaveBeenCalled();
  const trial = dialogue(question, model, undefined, { clarifications: true });
  const forged = {
    ...result,
    data: { ...result.data, choices: result.data.choices.slice().reverse() },
  };
  await expect(
    trial.complete(
      follow(start, await trial.complete(start, signal, documents), forged),
      signal,
      documents,
    ),
  ).rejects.toThrow("tool-result");
  expect(model).toHaveBeenCalledOnce();
  for (const extra of [
    { documentId: "opaque" },
    { unopened: [] },
    { data: { ...result.data, documentId: "opaque" } },
  ])
    expect(() =>
      documents.checkResult("ask_clarification", { ...result, ...extra }, undefined, args),
    ).toThrow();
  expect(() => documents.checkResult("knowledge_recall", result, undefined, args)).toThrow();
});

it("allows the reader to recover from a failed question without granting a receipt", async () => {
  const { start, model, args } = familyQuestion();
  const trial = dialogue(question, model, undefined, { clarifications: true });
  const denied = {
    kind: "error",
    code: "invalid_args",
    message: "Provide a question and choices.",
  };
  const next = follow(start, await trial.complete(start, signal, documents), denied);
  await trial.complete(next, signal, documents);
  expect(trial.done).toBe(true);
  expect(model).toHaveBeenCalledTimes(2);
  for (const row of [
    { ...denied, documentId: "invented" },
    { ...denied, unopened: [] },
    { ...denied, message: undefined },
    { kind: "error" },
  ])
    expect(() => documents.checkResult("ask_clarification", row, undefined, args)).toThrow();
});
it("matches the exact timestamp projection for each side of a choice", async () => {
  const { start, args, model, result } = familyQuestion();
  args.choices[0].label = "At 2026-03-10T09:45:00Z";
  const projected = JSON.parse(serializeToolResultForModel(result, { timeZone: "UTC" }));
  expect(projected.data.choices[0].label).not.toEqual(args.choices[0].label);
  expect(() => documents.checkResult("ask_clarification", result, undefined, args)).not.toThrow();
  expect(() => documents.checkResult("ask_clarification", projected, undefined, args)).toThrow();
  expect(() =>
    documents.checkResult("ask_clarification", result, undefined, args, "model"),
  ).toThrow();
  model
    .mockReset()
    .mockResolvedValueOnce(reply({ tool: "ask_clarification", arguments: args }))
    .mockResolvedValueOnce(reply({ answer: "Which set?" }));
  const trial = dialogue(question, model, undefined, { clarifications: true });
  const next = follow(start, await trial.complete(start, signal, documents), projected);
  await trial.complete(next, signal, documents);
  expect(trial.done).toBe(true);
});
