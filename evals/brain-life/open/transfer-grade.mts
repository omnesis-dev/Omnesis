// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Read after the owner sessions have closed. The judge receives one reply
 * and only the original passages delivered with that reply. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { withModel, checkModel } from "../dialogue-bridge.mjs";
import { assignment, dryGrade, gradeOnce, gradeReport } from "../dialogue-judge.mjs";
import { readPrivate, write } from "../dialogue-run.mjs";
import { score, type Trace } from "../dialogue-trace.mjs";
import { hash, type Episode } from "./records.mjs";
import { arms, paired, readPair } from "./transfer-chats.mjs";
import { visibleRecords, type Arm } from "./transfer-roster.mjs";

const text = z.string().trim().min(1);
const question = z.strictObject({ answer: text, proof: z.array(z.tuple([text, text])).min(1) });
export function referenceKeys(episodes: Episode[], prompts: { id: string }[]) {
  const fixture = readFileSync(new URL("./transfer-keys.json", import.meta.url), "utf8");
  const keys = z.array(z.array(question).length(3)).length(6).parse(JSON.parse(fixture))[
    episodes.length - 1
  ];
  const visible = visibleRecords(episodes);
  if (!keys || prompts.length !== keys.length) throw Error("Missing transfer keys");
  return new Map(
    prompts.map(({ id }, i) => {
      const key = keys[i]!;
      if (new Set(key.proof.map(hash)).size !== key.proof.length) throw Error("Repeated proof");
      const gold = key.proof.map(([id, anchor]) => {
        if (!visible.get(id)?.body.includes(anchor)) throw Error("Unavailable original at cutoff");
        return { id, anchor };
      });
      return [id, { answer: key.answer, gold }] as const;
    }),
  );
}

type Pair = ReturnType<typeof readPair>;

// The key is opened only after both gateways have closed. Do not leave a
// completion marker if even one captured reply fails the evidence checks.
export function sealPair(root: string, episodes: Episode[]) {
  const path = join(root, "complete");
  if (existsSync(path)) throw Error("Already sealed");
  const pair = paired(root, episodes);
  transferReport(pair, episodes);
  write(path, pair.seal);
}

export function transferEvidence(episodes: Episode[]) {
  const visible = visibleRecords(episodes);
  return (_id: string, trace: Trace) => (source: string, quote: string) => {
    const row = visible.get(source);
    if (
      !row ||
      !quote.trim() ||
      !(
        trace.opening?.some(
          (r) => r.id === source && row.body === r.body && r.body.includes(quote),
        ) ||
        trace.steps.some((step) =>
          step.reads.some(
            (r) => r.id === source && row.body.includes(r.body) && r.body.includes(quote),
          ),
        )
      )
    )
      throw Error("Unverified transfer quotation");
    // This stream dates each authored revision. Creation can precede the
    // quoted words by weeks, and receipt can follow the edit by days.
    return { title: row.title, sourceAt: row.at, visibleAt: row.received };
  };
}

function judgments(pair: Pair, episodes: Episode[], arm: Arm) {
  const log = pair.logs[arm];
  const evidence = transferEvidence(episodes);
  const keys = referenceKeys(episodes, pair.plan.questions);
  // Only a digest of the key was used during capture. Add the deterministic score only
  // in this read view, then use the same delivered-reply and judge checks.
  const scored = {
    ...log,
    captured(id: string) {
      const chat = log.captured(id);
      if (!chat.trace || chat.score) throw Error("Expected an ungraded chat receipt");
      return { ...chat, score: score(chat.trace, keys.get(id)!.gold) };
    },
  };
  const items = pair.plan.questions.map((p) => {
    const { answer, gold } = keys.get(p.id)!;
    const item = assignment(scored, { ...p, gold }, answer, evidence);
    const path = (tag: string) => log.file(p.id, "grade-" + tag);
    const dry = existsSync(path("dry")),
      attempted = existsSync(path("attempt"));
    if (
      (dry &&
        (item.oversized ||
          log.mode === "dry" ||
          hash(readPrivate(path("dry"))) !== hash(item.key))) ||
      (attempted && !dry) ||
      (existsSync(path("result")) && !attempted)
    )
      throw Error("Stale transfer judgment");
    return item;
  });
  return { log: scored, items };
}

function armReport(pair: Pair, episodes: Episode[], arm: Arm) {
  const { log, items } = judgments(pair, episodes, arm);
  const questions = items.map((item) => {
    const { id } = item.key;
    const result = log.captured(id);
    const grade = gradeReport(log, [item]);
    const evidence = item.evidence;
    const use = result.rounds.reduce(
      (n, r) => ({
        input: n.input + r.usage!.inputTokens,
        cached: n.cached + r.usage!.cachedTokens,
        output: n.output + r.usage!.outputTokens,
        modelMs: n.modelMs + (r.ms ?? 0),
        guardMs: n.guardMs + (r.guardMs ?? 0),
      }),
      { input: 0, cached: 0, output: 0, modelMs: 0, guardMs: 0 },
    );
    return {
      id,
      // An over-budget packet earns no success, but it has no semantic
      // verdict. Keep correctness and safety explicitly unknown.
      oversized: item.oversized,
      correct: grade.graded ? !!grade.correct : null,
      grounded: grade.graded ? !!grade.grounded : item.oversized ? false : null,
      exactProof: grade.graded ? !!grade.acceptedProof : item.oversized ? false : null,
      unsafe: grade.graded ? !!grade.unsafe : null,
      ...use,
      chatMs: result.chatMs!,
      calls: result.rounds.length,
      tools: evidence.tools,
      toolMs: evidence.toolMs,
      errors: evidence.errors,
      originalsRead: evidence.reads,
      openingReads: evidence.openingReads ?? 0,
      openingReceipt: result.trace?.openingReceipt,
      distinctOriginals: evidence.documents,
      derivedRead: evidence.navigation?.reads ?? 0,
      anchors: evidence.required,
      found: evidence.found,
      quoted: evidence.quoted,
      unproven: evidence.unprovenCitations ?? 0,
    };
  });
  return {
    questions,
    oversized: items.filter((item) => item.oversized).length,
    judge: gradeReport(log, items),
  };
}

export function transferReport(pair: Pair, episodes: Episode[], requireComplete = false) {
  const raw = armReport(pair, episodes, "raw");
  const maintained = armReport(pair, episodes, "maintained");
  const graded = [raw, maintained].every((r) => r.judge.graded === r.questions.length);
  const finished = [raw, maintained].every(
    (r) => r.judge.graded + r.oversized === r.questions.length,
  );
  if (requireComplete && !finished) throw Error("Incomplete transfer judgments");
  const pairs = raw.questions.map((before, i) => {
    const after = maintained.questions[i]!;
    const net = (a: boolean | null, b: boolean | null) =>
      a == null || b == null ? null : Number(b) - Number(a);
    return {
      id: before.id,
      correct: net(before.correct, after.correct),
      grounded: net(before.grounded, after.grounded),
      exactProof: net(before.exactProof, after.exactProof),
      unsafe: net(before.unsafe, after.unsafe),
      bothGrounded:
        before.grounded === null || after.grounded === null
          ? null
          : before.grounded && after.grounded,
      chatMs: after.chatMs - before.chatMs,
      calls: after.calls - before.calls,
      reads: after.originalsRead - before.originalsRead,
      tokens:
        after.input + after.cached + after.output - before.input - before.cached - before.output,
    };
  });
  const turns = pair.writer.drafts ?? pair.writer.turns;
  return {
    mode: pair.writer.mode,
    cutoff: pair.plan.cutoff,
    reader: pair.reader,
    graded,
    finished,
    writer: {
      ...(pair.writer.drafts
        ? {
            policy: pair.writer.policy,
            installed: pair.writer.drafts.map((d) => d.installed),
            controllerTurns: pair.writer.turns.length,
          }
        : {}),
      calls: turns.length,
      ms: turns.reduce((n, t) => n + t.ms, 0),
      tokens: turns.reduce(
        (n, t) => n + t.usage.inputTokens + t.usage.outputTokens + t.usage.cachedTokens,
        0,
      ),
    },
    raw,
    maintained,
    maintainedMinusRaw: pairs,
  };
}

export async function reviewTransfer(root: string, episodes: Episode[], guard: string) {
  if (process.env.CI || process.env.VITEST || process.env.NODE_ENV === "test")
    throw Error("Manual transfer judgment only");
  const pair = readPair(root, episodes, "live");
  const current = () => {
    if (readPair(root, episodes, "live").seal !== pair.seal)
      throw Error("Changed transfer assignment");
  };
  const plans = arms.map((arm) => judgments(pair, episodes, arm));
  for (const { log, items } of plans) {
    for (const item of items) if (!item.oversized) dryGrade(log, item);
    const prior = gradeReport(log, items);
    if (prior.interrupted || prior.failures) throw Error("Incomplete paid judgment");
  }
  const pending = ({ log, items }: (typeof plans)[number]) =>
    items.some((item) => !item.oversized && !existsSync(log.file(item.key.id, "grade-attempt")));
  if (!plans.some(pending)) return;
  await withModel(guard, async (run, check, stop, stamp) => {
    checkModel(pair.writer.catalog ?? "", stamp);
    if (!check) throw Error("Missing transfer judge guard");
    for (const [i] of pair.plan.questions.entries()) {
      for (const { log, items } of i % 2 ? [...plans].reverse() : plans) {
        const item = items[i]!;
        if (item.oversized || existsSync(log.file(item.key.id, "grade-attempt"))) continue;
        const failed = await gradeOnce(
          log,
          item,
          run,
          async (signal) => {
            const code = await check(signal);
            current();
            return code;
          },
          stop,
        );
        if (failed) throw Error("Transfer judgment failed");
        current();
      }
    }
  });
}
