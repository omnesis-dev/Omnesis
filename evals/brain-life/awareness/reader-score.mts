// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { jsonReply } from "../dialogue-protocol.mjs";
import { readerKey } from "./key.mjs";
import { records } from "./story.mjs";
import type { Attempt } from "./reader.mjs";

const phrase = z.string().trim().min(1).nullable();
const response = z.strictObject({ answer: phrase, quote: phrase });

export function grade({ turn, result, reserved }: Attempt) {
  const expected = readerKey[turn.id];
  if (expected === undefined) throw Error("Unassigned reader case");
  const label = expected ? records[expected[0]].label : undefined;
  const available = !!label && turn.context.includes(label);
  const status = () => {
    if (!reserved) return "pending";
    if (!result) return "interrupted";
    if (result.outcome.kind !== "reply") return result.outcome.kind;
    try {
      const { answer, quote } = response.parse(jsonReply(result.outcome.text));
      if (answer === null && quote === null)
        return expected === null ? "correct-abstention" : "miss";
      if (!answer || !quote) return "invalid";
      if (!expected) return "unsupported";
      if (answer.replace(/^the /i, "").toLowerCase() !== expected[1].toLowerCase()) return "wrong";
      if (
        !available ||
        !quote.includes(label!) ||
        !turn.context.includes(quote) ||
        !quote.includes(answer)
      )
        return "unsupported";
      return "grounded";
    } catch {
      return "invalid";
    }
  };
  const state = status();
  return {
    id: turn.id,
    arm: turn.arm,
    available,
    answerable: !!expected,
    state,
    correct: state === "grounded" || state === "correct-abstention",
  };
}

export function readerReport(attempts: Attempt[]) {
  const scored = attempts.map(grade);
  const ids = Object.keys(readerKey);
  if (
    scored.length !== ids.length * 2 ||
    ids.some((id) =>
      ["overview", "briefs"].some(
        (arm) => scored.filter((r) => r.id === id && r.arm === arm).length !== 1,
      ),
    )
  )
    throw Error("Reader coverage mismatch");
  const arms = (["overview", "briefs"] as const).map((arm) => {
    const rows = scored.filter((r) => r.arm === arm);
    const selected = attempts.filter((a) => a.turn.arm === arm);
    const replies = selected.flatMap((a) =>
      a.result?.outcome.kind === "reply" ? [a.result.outcome] : [],
    );
    const count = (state: string) => rows.filter((r) => r.state === state).length;
    const reserved = selected.filter((a) => a.reserved).length;
    return {
      arm,
      assigned: rows.length,
      reserved,
      replies: replies.length,
      unknownUsage: reserved - replies.length,
      answerable: rows.filter((r) => r.answerable).length,
      available: rows.filter((r) => r.available).length,
      correct: rows.filter((r) => r.correct).length,
      grounded: count("grounded"),
      correctAbstentions: count("correct-abstention"),
      states: Object.fromEntries(
        [...new Set(rows.map((r) => r.state))].sort().map((s) => [s, count(s)]),
      ),
      inputTokens: replies.reduce((s, r) => s + r.inputTokens, 0),
      cachedTokens: replies.reduce((s, r) => s + r.cachedTokens, 0),
      totalInputTokens: replies.reduce((s, r) => s + r.inputTokens + r.cachedTokens, 0),
      outputTokens: replies.reduce((s, r) => s + r.outputTokens, 0),
      recordedModelMs: selected.reduce((s, r) => s + (r.result?.ms ?? 0), 0),
    };
  });
  const pairs = ids.map((id) => {
    const a = attempts.find((r) => r.turn.id === id && r.turn.arm === "overview")!;
    const b = attempts.find((r) => r.turn.id === id && r.turn.arm === "briefs")!;
    if (a.result?.outcome.kind !== "reply" || b.result?.outcome.kind !== "reply") return undefined;
    const uncached = b.result.outcome.inputTokens - a.result.outcome.inputTokens;
    return {
      delta: Number(grade(b).correct) - Number(grade(a).correct),
      uncached,
      input: uncached + b.result.outcome.cachedTokens - a.result.outcome.cachedTokens,
    };
  });
  return {
    arms,
    assignedPairs: pairs.length,
    completedPairs: pairs.filter(Boolean).length,
    wins: pairs.filter((p) => p?.delta === 1).length,
    losses: pairs.filter((p) => p?.delta === -1).length,
    pairedInputTokenDelta: pairs.reduce((n, p) => n + (p?.input ?? 0), 0),
    pairedUncachedInputTokenDelta: pairs.reduce((n, p) => n + (p?.uncached ?? 0), 0),
    cases: scored,
  };
}
