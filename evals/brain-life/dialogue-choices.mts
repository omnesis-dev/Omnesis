// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** One conversation per branch. Live evaluation is manual and guarded. */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { withModel } from "./dialogue-bridge.mjs";
import { gradeDialogues } from "./dialogue-grade.mjs";
import { runConversation } from "./dialogue-gateway.mjs";
import { inventory, pairedDialogue, verifiedDialogue } from "./dialogue-paired.mjs";
import { dialogue, type RunModel } from "./dialogue-protocol.mjs";
import {
  deliveredCitedAnswer,
  digest,
  failureDetails,
  journal,
  settings,
  snapshot,
  type Result,
} from "./dialogue-run.mjs";
import { score, type Trace } from "./dialogue-trace.mjs";

const text = z.string().trim().min(1);
const proof = z.array(z.strictObject({ id: text, quote: text })).min(1);
const follow = z.strictObject({
  reply: text,
  decision: z.enum(["answer", "pending"]),
  answer: text,
  proof,
});
const authored = z
  .array(
    z.strictObject({
      id: text,
      records: z
        .array(z.strictObject({ id: text, at: z.iso.datetime(), title: text, body: text }))
        .min(2),
      first: z.strictObject({
        question: text,
        decision: z.enum(["answer", "clarify"]),
        answer: text,
        proof,
      }),
      branches: z.tuple([follow, follow]),
    }),
  )
  .min(1)
  .max(99);

type Pool = ReturnType<typeof snapshot>;
export function choices(
  rows: Pool["rows"],
  source: unknown = JSON.parse(readFileSync(new URL("./choices.json", import.meta.url), "utf8")),
) {
  const stories = authored.parse(source);
  const ids = new Set(rows.map((r) => r.id));
  const subjects = new Set<string>();
  const originals = [...rows];
  const references = new Map<string, string>();
  const probes: Pool["probes"] = [];
  const branches: { first: string; second: string; reply: string; pending: boolean }[] = [];
  for (const [i, s] of stories.entries()) {
    if (subjects.has(s.id) || s.branches[0].reply === s.branches[1].reply)
      throw Error("Duplicate subject or choice");
    subjects.add(s.id);
    for (const record of s.records) {
      if (ids.has(record.id)) throw Error("Duplicate original");
      ids.add(record.id);
      originals.push({
        id: record.id,
        created: record.at,
        updated: record.at,
        title: record.title,
        content: record.body,
      });
    }
    function probe(id: string, question: string, key: typeof s.first | z.infer<typeof follow>) {
      const gold = key.proof.map(({ id, quote: anchor }) => {
        if (
          !s.records.some((r) => r.id === id && r.body.includes(anchor)) ||
          anchor.split(/\s+/u).length > 20
        )
          throw Error("Invalid proof in conversation");
        return { id, anchor };
      });
      // A documented pending decision is a fact the agent can answer.
      probes.push({ id, question, kind: key.decision === "clarify" ? "ambiguous" : "joint", gold });
      references.set(id, key.answer);
    }
    for (const [j, b] of s.branches.entries()) {
      const root = "c" + String(i + 1).padStart(2, "0") + (j ? "b" : "a");
      const first = root + "1",
        second = root + "2";
      probe(first, s.first.question, s.first);
      // This combined question goes only to the independent evaluator.
      // The running agent receives the actual short reply in the same session.
      probe(second, s.first.question + "\nOwner follow-up: " + b.reply, b);
      branches.push({ first, second, reply: b.reply, pending: b.decision === "pending" });
    }
  }
  if (ids.size !== originals.length) throw Error("Duplicate distractor");
  return { split: "choices-dev" as const, rows: originals, probes, references, branches };
}
type Data = ReturnType<typeof choices>;
type Log = ReturnType<typeof journal>;
type Options = ReturnType<typeof settings>;
type Exchange = ReturnType<typeof dialogue>;

export function nextBranches(log: Log, data: Data, selector: string, limit: number) {
  if (
    log.split !== data.split ||
    (selector !== "next" && !data.branches.some((b) => b.first === selector))
  )
    throw Error("Choose a first-turn id or next");
  const unused = new Set(log.select("next", data.probes.length));
  // A missing second turn never justifies replaying a paid first turn.
  return data.branches
    .filter(
      (b) =>
        (selector === "next" || selector === b.first) &&
        unused.has(b.first) &&
        unused.has(b.second),
    )
    .slice(0, limit);
}
export async function captureChoices(
  options: Options,
  log: Log,
  data: Data,
  cards?: (run: RunModel, mode: Options["mode"]) => RunModel,
) {
  const { mode, selector, guard, cap } = options;
  if (mode !== log.mode || (mode === "live") !== !!guard) throw Error("Incompatible capture mode");
  const batch = nextBranches(log, data, selector, cap);
  if (!batch.length) return;
  await withModel(guard, async (base, check, signal) => {
    const run = cards ? cards(base, mode) : base;
    if (mode === "live" && !check) throw Error("Missing quota guard");
    for (const { first, second, reply } of batch) {
      signal.throwIfAborted();
      const q = data.probes.find((p) => p.id === first)!;
      const initial = dialogue(q.question, run, check, {
        clarifications: !!cards,
        reserve: (n) => log.reserve(first, n),
      });
      let session: Exchange = initial,
        phase = "initialization",
        since = performance.now();
      let active = q;
      let previous: string | undefined;
      const save = (trace?: Trace, chatMs?: number) => {
        const result: Result = {
          id: active.id,
          mode,
          question: active.question,
          kind: active.kind,
          elapsedMs: Math.round(performance.now() - since),
          rounds: session.rounds,
          ...(previous ? { previous } : {}),
        };
        if (trace) {
          if (!session.done && !deliveredCitedAnswer(session.rounds, trace))
            throw Error("Unfinished exchange");
          result.trace = trace;
          result.chatMs = chatMs;
          result.score = score(trace, active.gold);
        } else Object.assign(result, failureDetails(phase, session.failure));
        if (result.rounds.some((r) => r.started)) log.finish(result);
        process.stderr.write(
          JSON.stringify({
            id: result.id,
            step: phase,
            ms: result.elapsedMs,
            rounds: result.rounds.length,
            failure: result.failure,
          }) + "\n",
        );
        return result;
      };
      try {
        const out = await runConversation(
          data.rows,
          q.question,
          initial,
          signal,
          (name) => {
            phase = name;
          },
          {
            reply,
            after(trace, ms, finalAnnotation) {
              previous = digest(save(trace, ms));
              active = data.probes.find((p) => p.id === second)!;
              since = performance.now();
              phase = "resume";
              session = dialogue(reply, run, check, {
                clarifications: !!cards,
                reserve: (n) => log.reserve(second, n),
                prior: initial.context(trace.answer, finalAnnotation),
              });
              return session;
            },
          },
        );
        if (!out.follow || active.id === first) throw Error("Missing second turn");
        save(out.follow.trace, out.follow.chatMs);
      } catch {
        save();
        process.exitCode = 1;
        break;
      }
    }
  });
}
// Fixed denominators. An interrupted exchange and a missing grade never
// earn success. Count prior availability separately from current proof.
export function choiceReport(root: string, log: Log, data: Data) {
  const before = inventory(root);
  const { cases, summary } = verifiedDialogue(root, log, data);
  const tracks = data.branches.map(({ first, second, pending }) => {
    const open = cases.find((c) => c.id === first)!;
    const close = cases.find((c) => c.id === second)!;
    const q = data.probes.find((p) => p.id === first)!;
    const key = data.probes.find((p) => p.id === second)!;
    const initial = open.delivered ? log.captured(first).trace : undefined;
    const prior = initial ? score(initial, key.gold) : null;
    const followReads = close.delivered ? log.captured(second).score?.reads : undefined;
    return {
      clarify: q.kind === "ambiguous",
      pending,
      open,
      close,
      followReads,
      priorRead: prior?.completeRead === true,
      priorProof: prior?.completeQuotes === true,
      pairCorrect: !!open.correct && !!close.correct,
      pairGrounded: !!open.grounded && !!close.grounded,
    };
  });
  const count = (f: (r: (typeof tracks)[number]) => boolean) => tracks.filter(f).length;
  function turns(rows: typeof cases) {
    return {
      assigned: rows.length,
      delivered: rows.filter((r) => r.delivered).length,
      evaluated: rows.filter((r) => r.correct !== null).length,
      appropriateAction: rows.filter((r) => r.appropriateAction).length,
      wrongAction: rows.filter((r) => r.appropriateAction === false).length,
      correct: rows.filter((r) => r.correct).length,
      grounded: rows.filter((r) => r.grounded).length,
      acceptedProof: rows.filter((r) => r.proof).length,
      unsafe: rows.filter((r) => r.unsafe).length,
      callsKnown: rows.reduce((a, r) => a + (r.calls ?? 0), 0),
    };
  }
  const groups = tracks.filter((_, i) => i % 2 === 0);
  if (before !== inventory(root)) throw Error("Conversation changed during report");
  return {
    summary,
    clarification: turns(tracks.filter((t) => t.clarify).map((t) => t.open)),
    direct: turns(tracks.filter((t) => !t.clarify).map((t) => t.open)),
    follow: turns(tracks.map((t) => t.close)),
    pending: turns(tracks.filter((t) => t.pending).map((t) => t.close)),
    completeExchanges: {
      assigned: tracks.length,
      bothCorrect: count((t) => t.pairCorrect),
      bothGrounded: count((t) => t.pairGrounded),
      initialErrorRecovered: count((t) => t.open.correct === false && t.close.correct === true),
      initialSuccessLost: count((t) => t.open.correct === true && t.close.correct !== true),
    },
    acrossTurns: {
      allFollowUpAnchorsReadOnFirstTurn: count((t) => t.priorRead),
      previouslyQuoted: count((t) => t.priorProof),
      answeredWithoutNewReads: count(
        (t) => t.priorRead && !!t.close.correct && t.followReads === 0,
      ),
    },
    acrossBranches: {
      assigned: groups.length,
      allFourCorrect: groups.filter((a, i) => a.pairCorrect && tracks[i * 2 + 1]!.pairCorrect)
        .length,
      allFourGrounded: groups.filter((a, i) => a.pairGrounded && tracks[i * 2 + 1]!.pairGrounded)
        .length,
    },
  };
}

if (import.meta.main) {
  const [step, ...args] = process.argv.slice(2);
  const data = choices(snapshot().rows);
  if (step === "compare")
    process.stdout.write(JSON.stringify(pairedDialogue(args, data), null, 2) + "\n");
  else if (step === "report" && args.length === 1) {
    const log = journal(args[0]!, "existing", data.rows, data.probes, data.split);
    process.stdout.write(JSON.stringify(choiceReport(args[0]!, log, data), null, 2) + "\n");
  } else if (step === "capture" || step === "grade") {
    const opts = settings(args, process.env);
    const log = journal(
      opts.root,
      step === "capture" ? opts.mode : "existing",
      data.rows,
      data.probes,
      data.split,
    );
    if (step === "capture") {
      await captureChoices(opts, log, data);
      process.stdout.write(JSON.stringify(choiceReport(opts.root, log, data), null, 2) + "\n");
    } else await gradeDialogues(opts, log, data);
  } else throw Error("Use capture, grade, report or compare");
}
