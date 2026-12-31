// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Blind review of what reached the owner. No request to a model. */
import { z } from "zod";
import { digest } from "../dialogue-run.mjs";
import { verifiedDialogue } from "../dialogue-paired.mjs";
import { measurement } from "./run.mjs";
import type { Trace } from "../dialogue-trace.mjs";

const bankSchema = z.enum(["pilot", "transfer"]);
type Bank = z.infer<typeof bankSchema>;
type Reader = "cards" | "compare";

export function displayed(trace: Trace | undefined, titles: ReadonlyMap<string, string | null>) {
  if (!trace) return null;
  return {
    answer: trace.answer,
    questions: trace.steps
      .filter((s) => s.tool === "ask_clarification" && !s.errors.length)
      .map((s) => s.args),
    citations: trace.citations.map((c) => ({
      title: titles.get(c.id) ?? null,
      modelNote: c.note,
      modelAuthor: c.quoteAuthor,
      modelSelf: c.quoteIsSelf,
      ...(c.issue || !c.quote ? { unverified: true, displayedOnly: c.quote } : { quote: c.quote }),
    })),
  };
}

// A branch is charged on the first reservation. A failed opening cannot
// be replayed. An interrupted session can also leave no second reservation.
export function reviewTurns<T>(
  branches: readonly { first: string; second: string }[],
  cases: readonly { id: string; state: string; delivered: boolean }[],
  load: (id: string) => T,
) {
  const rows = new Map(cases.map((r) => [r.id, r]));
  if (
    rows.size !== 2 * branches.length ||
    branches.some((b) => !rows.has(b.first) || !rows.has(b.second))
  )
    throw Error("Incomplete assignment");
  if (branches.some((b) => rows.get(b.first)!.state === "unattempted"))
    throw Error("Finish assigning all openings before review");
  return new Map(cases.map((r) => [r.id, r.delivered ? load(r.id) : null] as const));
}

export function align<T>(
  a: { capture: string | null; rows: T[] },
  b: { capture: string | null; rows: T[] },
) {
  if (!a.capture || a.capture !== b.capture) throw Error("Mismatched capture versions");
  return [...a.rows, ...b.rows];
}

function read(bank: Bank, reader: Reader, root: string) {
  return review(root, reader, measurement(bank, reader, root, "existing"));
}

export function review(
  root: string,
  reader: Reader | "draft" | "names" | "outcomes" | "prefetch",
  { log, data }: Pick<ReturnType<typeof measurement>, "log" | "data">,
) {
  const { cases, summary } = verifiedDialogue(root, log, data);
  const records = new Map(data.rows.map((r) => [r.id, r.title ?? null]));
  if (summary.mode !== "live") throw Error("Expected a live capture");
  const turns = reviewTurns(data.branches, cases, (id) =>
    displayed(log.captured(id).trace, records),
  );
  const rows = data.branches.flatMap(({ first, second }) =>
    [first, second].map((id) => {
      const probe = data.probes.find((p) => p.id === id)!;
      return {
        key: { reader, id },
        sample: {
          task: id === second ? "follow" : probe.kind === "ambiguous" ? "clarify" : "answer",
          owner: probe.question,
          expected: data.references.get(id)!,
          ...(id === second ? { previous: turns.get(first) } : {}),
          shown: turns.get(id),
        },
      };
    }),
  );
  return {
    capture: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .parse(summary.capture),
    rows,
  };
}

type Entry = ReturnType<typeof read>["rows"][number];
/** Give each reviewer a different assignment and a different key for each
 * turn. Keep the mapping local to the scorer. The seed must be private. */
export function conceal(rows: readonly Entry[], seed: string) {
  if (seed.trim().length < 16) throw Error("Supply a private review seed");
  const entries = rows.map(({ key, sample }) => ({
    token: digest([seed, key]).slice(0, 16),
    key,
    sample,
  }));
  if (new Set(entries.map((r) => r.token)).size !== entries.length)
    throw Error("Ambiguous review key");
  entries.sort((a, b) => a.token.localeCompare(b.token, "en"));
  return {
    assignment: entries.map(({ token, sample }) => ({ token, ...sample })),
    key: entries.map(({ token, key }) => ({ token, ...key })),
  };
}

if (import.meta.main) {
  const [command, which, cards, compare, ...rest] = process.argv.slice(2);
  if ((command !== "assign" && command !== "key") || !cards || !compare || rest.length)
    throw Error(
      "Use assign or key, pilot or transfer, then both capture directories in cards, compare order",
    );
  const bank = bankSchema.parse(which);
  const { assignment, key } = conceal(
    align(read(bank, "cards", cards), read(bank, "compare", compare)),
    process.env.REVIEW_SEED ?? "",
  );
  process.stdout.write(JSON.stringify(command === "assign" ? assignment : key) + "\n");
}
