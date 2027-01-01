// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, vi } from "vitest";
import { cases, extension, measurement } from "../../../brain-life/clarifying/run.mts";
import { compareReadings, dryQuestion } from "../../../brain-life/clarifying/contrast.mts";
import { conceal, displayed, align, reviewTurns } from "../../../brain-life/clarifying/reviews.mts";
import { responseSchema } from "../../../brain-life/dialogue-protocol.mts";

const bank = () =>
  JSON.parse(
    readFileSync(new URL("../../../brain-life/clarifying/transfer.json", import.meta.url), "utf8"),
  );
const signal = new AbortController().signal;
const usage = { inputTokens: 9, cachedTokens: 1, outputTokens: 3 };

it("fixes the branch and turn counts before reading an owner answer", () => {
  const pilot = cases("pilot", []);
  const transfer = cases("transfer", []);
  expect(pilot.branches).toHaveLength(16);
  expect(pilot.probes).toHaveLength(32);
  expect(pilot.probes.filter((p) => p.kind === "ambiguous")).toHaveLength(10);
  expect(transfer.probes).toHaveLength(96);
  expect(transfer.branches).toHaveLength(48);
  expect(transfer.probes.filter((p) => p.kind === "ambiguous")).toHaveLength(24);
  expect(transfer.rows).toHaveLength(125);
  const stories = bank().filter((b) => b.first.decision === "clarify");
  expect(stories.some((b) => b.options[0].identity.id !== b.options[1].identity.id)).toBe(true);
  expect(stories.some((b) => b.options[0].identity.id === b.options[1].identity.id)).toBe(true);
  expect(transfer.branches.some((b) => b.pending)).toBe(true);
});

it("rejects keys that give away the outcome or cannot identify each possible subject", () => {
  const sample = bank();
  const story = sample.find((b) => b.first.decision === "clarify");
  story.options[0].values.push(story.options[1].identity.quote);
  expect(() => extension(sample)).toThrow("Value inside");
  story.options[0].values.pop();
  story.first.proof.length = 1;
  expect(() => extension(sample)).toThrow("identifying proof");
  story.options[1].identity.quote = "Not in this file";
  expect(() => extension(sample)).toThrow("identification");
});

it("keeps the same actions and removes the declaration before the next call", async () => {
  const previous = responseSchema([]);
  const next = { answer: "The proposal is pending." };
  const run = vi.fn(async () => ({
    ...usage,
    text: JSON.stringify({
      readings: { scope: "single", candidates: [{ label: "candidate label", outcome: 0 }] },
      next,
    }),
  }));
  const reader = compareReadings(run);
  const reply = await reader("base", "user", signal, previous, false);
  expect(reply).toEqual({ ...usage, text: JSON.stringify({ next }) });
  const [system, input, , schema] = run.mock.calls[0];
  expect(input).toBe("user");
  expect(system.startsWith("base")).toBe(true);
  expect(schema.required).toEqual(["readings", "next"]);
  expect(schema.properties.next).toEqual(previous.properties.next);
  expect(Object.keys(schema.properties)[0]).toBe("readings");
  run.mockResolvedValueOnce({
    ...usage,
    text: JSON.stringify({
      readings: { scope: "single", candidates: [{ label: "x", outcome: -1 }] },
      next,
    }),
  });
  expect(await reader("base", "user", signal, previous)).toEqual({ ...usage, text: "" });
});
it("never mixes model conditions when resuming an attempted story", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "card-study-")));
  try {
    const pilot = measurement("pilot", "compare", root, "dry", []);
    const first = pilot.data.branches[0].first;
    pilot.log.reserve(first, 1);
    expect(measurement("pilot", "compare", root, "existing", []).log.report().interrupted).toEqual([
      first,
    ]);
    expect(() => measurement("pilot", "cards", root, "existing", [])).toThrow("Incompatible");
    expect(() => measurement("transfer", "compare", root, "existing", [])).toThrow("Incompatible");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it("checks the actual question path in dry mode and resumes ordinary tools for the owner's reply", async () => {
  const fake = vi.fn(async () => ({ ...usage, text: "follow" }));
  const invoke = dryQuestion(fake);
  const turn = async (...roles) =>
    invoke("", JSON.stringify(roles.map((role) => ({ role }))), signal);
  expect(JSON.parse((await turn("user")).text).next.tool).toBe("ask_clarification");
  expect(JSON.parse((await turn("user", "assistant", "tool")).text).next.answer).toContain(
    "A or B",
  );
  expect(fake).not.toHaveBeenCalled();
  expect((await turn("user", "assistant", "user")).text).toBe("follow");
});

it("shows reviewers only delivered questions, notes and verified spans", () => {
  const title = "A map of the clay pits";
  const trace = {
    answer: "Which map?",
    steps: [
      { tool: "ask_clarification", args: { question: "Which map?" }, errors: [] },
      { tool: "ask_clarification", args: { question: "Failed card" }, errors: ["unavailable"] },
      { tool: "fetch", args: { why: "private field" }, errors: [] },
    ],
    citations: [
      { id: "map", quote: "Low resolution", note: "Original map", quoteAuthor: "Author" },
      {
        id: "map",
        quote: "This text never matched.",
        note: "Another map",
        issue: "unmatched-quote",
      },
    ],
  };
  expect(displayed(trace, new Map([["map", title]]))).toEqual({
    answer: "Which map?",
    questions: [{ question: "Which map?" }],
    citations: [
      { title, quote: "Low resolution", modelNote: "Original map", modelAuthor: "Author" },
      {
        title,
        modelNote: "Another map",
        unverified: true,
        displayedOnly: "This text never matched.",
      },
    ],
  });
  expect(displayed(undefined, new Map())).toBeNull();
});
it("splits anonymous assignments from lookup keys and catches duplicate turns", () => {
  const entries = ["cards", "compare"].map((reader) => ({
    key: { reader, id: "q22" },
    sample: { shown: null },
  }));
  const seed = "fictional assignment one";
  const a = conceal(entries, seed);
  expect(conceal(entries, seed)).toEqual(a);
  expect(conceal(entries, "fictional assignment two")).not.toEqual(a);
  expect(a.assignment).toEqual(a.key.map(({ token }) => ({ token, shown: null })));
  expect(a.key.map((row) => row.reader).sort()).toEqual(["cards", "compare"]);
  expect(() => conceal([...entries, entries[0]], seed)).toThrow("Ambiguous");
  expect(() => conceal(entries, "")).toThrow("seed");
});

it("keeps failed openings and interrupted follow-ups in a fixed review assignment", () => {
  const branches = [
    { first: "a", second: "b" },
    { first: "c", second: "d" },
    { first: "e", second: "f" },
  ];
  const check = [
    { id: "a", state: "interrupted", delivered: false },
    { id: "b", state: "unattempted", delivered: false },
    { id: "c", state: "failed", delivered: false },
    { id: "d", state: "unattempted", delivered: false },
    { id: "e", state: "ungraded", delivered: true },
    { id: "f", state: "unattempted", delivered: false },
  ];
  const load = vi.fn().mockReturnValue("delivered");
  expect([...reviewTurns(branches, check, load)]).toEqual([
    ["a", null],
    ["b", null],
    ["c", null],
    ["d", null],
    ["e", "delivered"],
    ["f", null],
  ]);
  expect(load).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledWith("e");
  expect(() =>
    reviewTurns(branches, [{ id: "a", state: "unattempted" }, ...check.slice(1)], load),
  ).toThrow("opening");
  expect(() => reviewTurns(branches, check.slice(1), load)).toThrow("assignment");
});

it("requires a common capture for paired owner turns", () => {
  const a = { capture: "a", rows: [1] },
    b = { capture: "a", rows: [2] };
  expect(align(a, b)).toEqual([1, 2]);
  expect(() => align(a, { ...b, capture: "b" })).toThrow("capture");
  expect(() => align({ ...a, capture: null }, { ...b, capture: null })).toThrow("capture");
});
