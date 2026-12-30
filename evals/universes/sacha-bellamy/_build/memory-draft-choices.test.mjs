// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { compile, draft } from "../../../brain-life/clarifying/draft.mts";
import { planned, planOffer } from "../../../brain-life/clarifying/continue.mts";
import { study } from "../../../brain-life/clarifying/plan.mts";
import { measurement } from "../../../brain-life/clarifying/run.mts";
import { responseSchema } from "../../../brain-life/dialogue-protocol.mts";

const a = { documentId: "one", quote: "Lapis guild" },
  b = { documentId: "two", quote: "Woodwind club" };
const time = { documentId: "three", quote: "Starting at nine today." };
const fact = { proof: [a, time], say: "The guild starts at nine." };
function choice() {
  return {
    scope: "one",
    candidates: [
      { label: "Lapis", result: 1, identity: [a] },
      { label: "Woodwind", result: 2, identity: [b] },
    ],
    question: "Which workshop?",
    facts: [fact],
  };
}
const tools = ["knowledge_recall", "search_many", "annotate_many", "ask_clarification"];
const offer = (...names) =>
  responseSchema(
    names.map((name) => ({
      type: "function",
      function: {
        name,
        description: "",
        parameters: { type: "object", properties: {}, required: [] },
      },
    })),
  );
const wire = offer(...tools);
const output = (next) => ({
  text: JSON.stringify({ next }),
  inputTokens: 57,
  cachedTokens: 18,
  outputTokens: 6,
});
const signal = new AbortController().signal;
const user = [{ role: "user", content: "When does the workshop start?" }];
function fixture(first = choice()) {
  const base = vi
    .fn()
    .mockResolvedValueOnce(output(first))
    .mockResolvedValue(output({ insufficient: "I could not establish that." }));
  const run = planned(base);
  const call = async (h = user, schema = wire, cited = true, token = signal) =>
    run("ground your answers", JSON.stringify(h), token, schema, cited);
  return { base, call };
}
const parse = (out) => JSON.parse(out.text).next;
const extend = (h, command, result, id = "a1") => [
  ...h,
  {
    role: "assistant",
    content: null,
    tool_calls: [
      {
        type: "function",
        id,
        function: { name: command.tool, arguments: JSON.stringify(command.arguments) },
      },
    ],
  },
  { role: "tool", content: JSON.stringify(result), tool_call_id: id },
];
const record = (...xs) => ({
  kind: "annotate.batch",
  items: xs.map((x) => ({ kind: "annotate.recorded", ref: { documentId: x.documentId }, ...x })),
});

it("publishes only identities while the choice is unresolved, even if both payloads were generated", () => {
  const supplied = choice();
  supplied.facts.push({ proof: [b], say: "The second group starts at ten." });
  const chain = compile(draft.parse(supplied), true, 4);
  expect(chain).toEqual([
    { tool: "annotate_many", arguments: { annotations: [a, b] } },
    {
      tool: "ask_clarification",
      arguments: {
        question: "Which workshop?",
        choices: [{ label: "Lapis" }, { label: "Woodwind" }],
      },
    },
    { answer: "Which workshop?\n\n- Lapis\n- Woodwind" },
  ]);
  expect(JSON.stringify(chain)).not.toMatch(/nine|ten|finalAnswer|three/);
});
it("combines direct answers atomically when offered, or sends proof first and deduplicates identical quotes", () => {
  const proposed = choice();
  proposed.scope = "several";
  proposed.facts.push({ proof: [b, time], say: "The club meets then too." });
  const answer = proposed.facts.map((f) => f.say).join(" ");
  const annotations = [a, time, b];
  expect(compile(proposed, true, 4)).toEqual([
    { tool: "annotate_many", arguments: { annotations, finalAnswer: answer } },
  ]);
  proposed.scope = "one";
  proposed.candidates[1].result = 1;
  expect(compile(proposed, false, 2)).toEqual([
    { tool: "annotate_many", arguments: { annotations } },
    { answer },
  ]);
  proposed.candidates.pop();
  proposed.facts = [fact];
  expect(compile(proposed, true, 4)[0].arguments.finalAnswer).toEqual(fact.say);
});
it("rejects incomplete or oversized plans and never schedules a question on the last tool round", () => {
  expect(() => compile(choice(), true, 2)).toThrow();
  const v = choice();
  v.candidates[0].identity = [];
  expect(() => compile(v, false, 3)).toThrow();
  v.scope = "several";
  v.facts = [];
  expect(() => compile(v, true, 4)).toThrow();
  v.facts = Array.from({ length: 3 }, (_, i) => ({
    say: "Workshop",
    proof: Array.from({ length: 6 }, (_, j) => ({ documentId: String(i), quote: String(j) })),
  }));
  expect(() => compile(draft.parse(v), true, 3)).toThrow("count");
  expect(() => draft.parse({ ...v, facts: [{ proof: [a], say: " " }] })).toThrow();
  expect(() => draft.parse({ ...v, tool: "annotate_many" })).toThrow();
});
it("maps only actual allowed lookups and never grants arbitrary functions to a plan", async () => {
  const { format } = planOffer(offer(...tools, "invented"));
  const schema = JSON.stringify(format);
  expect(schema).toContain("knowledge_recall");
  expect(schema).not.toMatch(/annotate_many|ask_clarification|invented|fetch_many|finalAnswer/);
  const read = { tool: "knowledge_recall", arguments: { question: "workshop" } };
  expect(parse(await fixture(read).call())).toEqual(read);
  for (const tool of ["invented", "fetch_many", "ask_clarification", "annotate_many"]) {
    const result = await fixture({ ...read, tool }).call();
    expect(result).toMatchObject({ text: "", inputTokens: 57, cachedTokens: 18, outputTokens: 6 });
  }
});
it("requires genuine ordered receipts before continuing and repeats the posted text without another model call", async () => {
  const { base, call } = fixture();
  const proof = await call();
  expect(proof.inputTokens).toBe(57);
  const continuation = extend(user, parse(proof), record(a, b));
  const ask = await call(continuation);
  expect(ask).toMatchObject({ inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
  expect(parse(ask).tool).toBe("ask_clarification");
  const receipt = {
    kind: "structured",
    resultType: "conversation.clarification",
    data: { ...parse(ask).arguments, id: "2df7e1ab-c368-450a-9f04-940028da93f9" },
  };
  const last = extend(continuation, parse(ask), receipt, "a2");
  const answer = await call(last);
  expect(parse(answer)).toEqual({ answer: "Which workshop?\n\n- Lapis\n- Woodwind" });
  expect(base).toHaveBeenCalledOnce();
  expect(
    (
      await call([
        ...last,
        { role: "assistant", content: parse(answer).answer },
        { role: "user", content: "Lapis" },
      ])
    ).inputTokens,
  ).toBe(57);
});
it("abandons a pending choice on any partial batch, changed prefix, wrong tool or rejected receipt", async () => {
  for (const mutate of [
    (h) => {
      h[2].content = JSON.stringify(record(a));
    },
    (h) => {
      h[2].content = JSON.stringify(record(b, a));
    },
    (h) => {
      h[2].content = JSON.stringify(record(a, { ...b, quote: "different" }));
    },
    (h) => {
      h[2].content = JSON.stringify(record(a, { ...b, ref: { documentId: "other" } }));
    },
    (h) => {
      h[2].content = JSON.stringify({ kind: "error", code: "bad_quote", message: "no" });
    },
    (h) => {
      h[2].tool_call_id = "other";
    },
    (h) => {
      h[1].tool_calls[0].function.arguments = "{}";
    },
    (h) => {
      h[1].tool_calls[0].function.name = "search_many";
    },
    (h) => {
      h[0].content = "Different user input";
    },
    (h) => {
      h.splice(0, h.length, { role: "user", content: "Lapis" });
    },
  ]) {
    const { call } = fixture();
    const h = extend(user, parse(await call()), record(a, b));
    const changed = structuredClone(h);
    mutate(changed);
    expect(parse(await call(changed)).answer).toContain("could not");
    expect(parse(await call(h)).answer).toContain("could not");
  }
  const { call } = fixture();
  const h = extend(user, parse(await call()), record(a, b));
  const ask = parse(await call(h));
  expect(
    parse(await call(extend(h, ask, { kind: "error", code: "canceled", message: "no" }))).answer,
  ).toContain("could not");
});
it("drops the continuation after cancellation and respects lost tools, without fabricating a successful citation", async () => {
  const { call, base } = fixture();
  const h = extend(user, parse(await call()), record(a, b));
  const exit = new AbortController();
  exit.abort();
  await expect(call(h, wire, true, exit.signal)).rejects.toThrow();
  expect(parse(await call(h)).answer).toContain("could not");
  expect(base).toHaveBeenCalledTimes(2);
  const next = fixture();
  const out = await next.call(user, offer("knowledge_recall"));
  expect(out.inputTokens).toBe(57);
  expect(next.base.mock.calls[0][0]).toBe("ground your answers");
});
it("only continues a non-fused direct answer after exact matching receipts", async () => {
  const sample = choice();
  sample.scope = "several";
  const { call, base } = fixture(sample);
  const initial = parse(await call(user, wire, false));
  expect(initial.arguments).toEqual({ annotations: [a, time] });
  const response = await call(extend(user, initial, record(a, time)));
  expect(parse(response)).toEqual({ answer: fact.say });
  expect(base).toHaveBeenCalledOnce();
});
it("cannot mix the earlier prompt comparison, the new reader and its control", () => {
  const root = mkdtempSync(join(tmpdir(), "workshop-slots-"));
  try {
    const capture = study("pilot", "draft", root, "dry", []);
    expect(capture.data.branches).toHaveLength(16);
    expect(study("pilot", "draft", root, "existing", []).id).toEqual(capture.id);
    expect(() => study("pilot", "cards", root, "existing", [])).toThrow();
    expect(() => study("transfer", "draft", root, "existing", [])).toThrow();
    expect(() => measurement("pilot", "compare", root, "existing", [])).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
