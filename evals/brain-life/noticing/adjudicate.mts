// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { digest } from "../dialogue-run.mjs";
import { model } from "../luna.mjs";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { approve, protocols, request, type Review } from "./applicability.mjs";
import { scenes } from "./trial.mjs";

const text = z.string().min(1);
const index = z.number().int().nonnegative();
const proposal = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/u),
  records: z.array(z.strictObject({ title: text, body: text, hours: z.number().int().positive() })),
  summary: text.max(1200),
  why: z.string().max(1600),
  citations: z.union([z.tuple([index, index]), z.tuple([index])]),
  quotes: z
    .array(z.strictObject({ row: index, passage: text }))
    .min(1)
    .max(2),
});

export function selectProposals(raw: unknown, histories: Set<string>) {
  const entries = z.array(proposal).min(1).parse(raw);
  if (new Set(entries.map((e) => e.id)).size !== entries.length)
    throw Error("Repeated observation");
  return entries.map(({ id, records, summary, why, citations: [a, b], quotes }) => {
    if (!histories.has(digest(records)) || a === b || quotes.length !== (b === undefined ? 1 : 2))
      throw Error("Unexpected history or repeated record");
    function cited(i: number) {
      const item = records[i];
      const quote = quotes.find((q) => q.row === i)?.passage;
      if (!item || !quote || !item.body.includes(quote)) throw Error("Missing source or passage");
      return { ...item, quote };
    }
    const other = records.flatMap(({ hours, title, body }, k) =>
      k === a || k === b ? [] : [{ hours, title, body: body.slice(0, 164) }],
    );
    return {
      id,
      input: (arm: Review) =>
        request(arm, b === undefined ? [cited(a)] : [cited(a), cited(b)], summary, why, other),
    };
  });
}

export const config = () => {
  const objections = process.argv[2] === "objections";
  if (objections) process.argv.splice(2, 1);
  return { ...argumentsFor(["weeknight", "supper"] as const), objections };
};
export async function adjudicate(session: ReturnType<typeof config>) {
  const { bank, root } = session;
  const versions: Partial<Record<Review, unknown>> = session.objections
    ? protocols.objections
    : protocols.basic;
  const modes = Object.keys(versions) as Review[];
  const fictional = scenes(
    JSON.parse(readFileSync(new URL(bank + ".json", import.meta.url), "utf8")),
  );
  const known = new Set(
    fictional.map((s) =>
      digest(s.records.map(({ hours, title, body }) => ({ title, body, hours }))),
    ),
  );
  const proposals = selectProposals(
    JSON.parse(readFileSync(join(root, "review.json"), "utf8")),
    known,
  );
  const inputs = proposals.flatMap(({ id, input }, i) =>
    (i % 2 ? [...modes].reverse() : modes).map((arm) => ({
      arm,
      dir: join(root, arm + "-" + i),
      unit: { id, arm, input: input(arm) },
    })),
  );
  const plan = {
    model,
    bank,
    versions,
    schedule: inputs.map(({ unit: { id, arm, input } }) => [id, arm, digest(input)]),
  };
  const counts = () => ({ approved: 0, discarded: 0, invalid: 0, input: 0, cached: 0, output: 0 });
  const results = { direct: counts(), audit: counts(), cited: counts(), window: counts() };
  const votes: { arm: Review; id: string; keep: boolean | null }[] = [];
  const receipt = await replay(
    session,
    plan,
    inputs,
    (k) => versions[k as Review],
    (_, { id, arm }, reply, usage) => {
      const t = results[arm];
      if (usage) {
        t.input += usage.inputTokens + usage.cachedTokens;
        t.cached += usage.cachedTokens;
        t.output += usage.outputTokens;
      }
      const keep = approve(arm, reply) ?? null;
      t[keep === null ? "invalid" : keep ? "approved" : "discarded"]++;
      votes.push({ arm, id, keep });
    },
  );
  return { receipt, results: Object.fromEntries(modes.map((k) => [k, results[k]])), votes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const session = config();
  const { receipt, results, votes } = await adjudicate(session);
  process.stdout.write(
    JSON.stringify({ receipt, results, votes: session.mode === "report" ? votes : undefined }) +
      "\n",
  );
}
