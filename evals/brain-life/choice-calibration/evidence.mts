// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Shapes and checks for public scripted exchanges only. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { deliveredCitedAnswer } from "../dialogue-run.mjs";
import type { Round } from "../dialogue-protocol.mjs";
import type { Trace } from "../dialogue-trace.mjs";

export const hash = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");

type Pair<T> = [T, T];
export interface Topic {
  rows: [string, string, string][];
  chats: Pair<Pair<string>>;
}
interface Original {
  id: string;
  created: string;
  updated: string;
  title: string;
  content: string;
}
export interface Casebook {
  topics: Topic[];
  pages: Original[][];
  rows: Original[];
}
export interface Task {
  arm: "base" | "candidate";
  topic: number;
  variant: number;
  turn: number;
}

const text = z.string().min(1);
const anchor = z.tuple([z.number().int().positive(), text]);
const proof = z.array(z.array(anchor).min(1)).min(1);
const fact = z.tuple([text, proof]);
const key = z.strictObject({
  policy: z.enum(["ask", "either", "answer", "stop"]),
  targets: z.array(z.strictObject({ answer: fact, name: fact.optional() })).max(2),
  omit: z.array(text),
});
const pair = z.tuple([key, key]);
const rubric = z.strictObject({
  type: z.enum(["selector", "dominant", "equivalent", "multiple"]),
  keys: z.tuple([pair, pair]),
});
export type Key = z.infer<typeof key>;
export type Proof = z.infer<typeof proof>;

export function validate(book: Casebook, raw: unknown) {
  const rules = z.array(rubric).length(book.topics.length).parse(raw);
  for (const [i, rule] of rules.entries()) {
    const pages = book.pages[i]!;
    const policies = rule.keys.map(([a]) => a.policy);
    if (policies.filter((p) => p === "answer").length !== 1 || policies.includes("stop"))
      throw Error("Expected one close control");
    for (const [first, last] of rule.keys) {
      if (last.policy !== "answer" && last.policy !== "stop")
        throw Error("Unexpected continuation");
      for (const k of [first, last]) {
        const amb = k.policy === "ask" || k.policy === "either";
        if (
          (amb && k.targets.length !== 2) ||
          (k.policy === "stop") !== (k.targets.length === 0) ||
          (k.policy === "ask" && k.omit.length < 2) ||
          k.omit.some((s) => s.length < 3 || !pages.some((r) => r.content.includes(s)))
        )
          throw Error("Incomplete boundary");
        for (const t of k.targets) {
          if (amb !== !!t.name) throw Error("Missing identity");
          for (const [, alternatives] of [t.answer, ...(t.name ? [t.name] : [])]) {
            for (const set of alternatives) {
              for (const [index, span] of set)
                if (
                  !pages[index - 1]?.content.includes(span) ||
                  span.trim() !== span ||
                  span.split(/\s+/u).length > 22
                )
                  throw Error("Invalid local evidence");
            }
          }
        }
      }
    }
  }
  return rules;
}

const count = z.number().int().nonnegative();
export const usage = z.object({ inputTokens: count, outputTokens: count, cachedTokens: count });
const exposure = z.strictObject({
  started: z.boolean(),
  grouped: count,
  ordinary: count,
});
const turn = z.strictObject({
  answer: text,
  reads: z.array(z.strictObject({ id: text, body: z.string() })),
  citations: z.array(
    z.strictObject({
      id: text,
      quote: z.string().optional(),
      note: z.string().optional(),
      author: z.string().optional(),
      card: z
        .strictObject({
          title: z.string().optional(),
          snippet: z.string().optional(),
          people: z.array(z.string()).optional(),
          ts: z.number().optional(),
        })
        .optional(),
      valid: z.boolean(),
    }),
  ),
  tools: count,
  firstReadSize: count,
  toolErrors: count,
  chatMs: count,
  fused: z.boolean(),
});
export const captureSchema = z
  .strictObject({
    turns: z.array(turn).max(2),
    exposure: z.array(exposure).min(1).max(2),
    calls: count,
    unknown: count,
    tokens: count,
    failure: z.enum(["guard", "model", "history", "translation", "gateway", "bridge"]).optional(),
  })
  .refine(
    (r) =>
      r.calls >= r.turns.length &&
      r.calls >= r.unknown &&
      (!!r.failure || r.turns.length === 2) &&
      r.exposure.length >= r.turns.length &&
      r.exposure.reduce((total, e) => total + e.ordinary + e.grouped, 0) <= r.calls &&
      r.exposure.every((e) => e.started || (!e.grouped && !e.ordinary)),
  );
export type Capture = z.infer<typeof captureSchema>;
export type Turn = z.infer<typeof turn>;

export function tokens(u: z.infer<typeof usage>) {
  return u.inputTokens + u.cachedTokens + u.outputTokens;
}

// Cards and layout are supplied by the synthetic trace. No gateway
// behavior or additional fields on production traces are needed.
export type ScriptRound = Round & { readLayout?: "ordinary" | "grouped" };
export type ScriptTrace = Omit<Trace, "citations"> & {
  citations: Array<Trace["citations"][number] & { card?: Turn["citations"][number]["card"] }>;
};
interface Exchange {
  rounds: ScriptRound[];
  done: boolean;
}
// Count only checked results actually supplied to a reader invocation.
export function measureExposure(session: Pick<Exchange, "rounds">) {
  const calls = session.rounds.filter((r) => r.started);
  return {
    started: !!calls.length,
    grouped: calls.filter((r) => r.readLayout === "grouped").length,
    ordinary: calls.filter((r) => r.readLayout === "ordinary").length,
  };
}
export function project(
  trace: ScriptTrace,
  chatMs: number,
  session: Pick<Exchange, "rounds" | "done">,
) {
  const fused = deliveredCitedAnswer(session.rounds, trace);
  if (!session.done && !fused) throw Error("Unfinished response");
  return turn.parse({
    answer: trace.answer,
    reads: [...(trace.opening ?? []), ...trace.steps.flatMap((s) => s.reads)],
    citations: trace.citations.map((c) => ({
      id: c.id,
      quote: c.quote,
      note: c.note,
      author: c.quoteAuthor,
      card: c.card,
      valid: !c.issue && !!c.quote?.trim(),
    })),
    tools: trace.steps.length,
    firstReadSize:
      (trace.opening?.length || trace.steps.find((s) => s.reads.length)?.reads.length) ?? 0,
    toolErrors: trace.steps.reduce((n, s) => n + s.errors.length, 0),
    chatMs,
    fused,
  });
}
