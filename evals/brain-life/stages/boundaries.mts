// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { contract } from "../packet-study.mjs";
import { gradeProof, proofPairs, proofScore, requestFor, type ProofPair } from "./proof.mjs";
import { examples, reframe, schema } from "./source-order.mjs";

const conditions = {
  familiar: ["scope"],
  new: ["current", "scope"],
} as const;
type Bank = keyof typeof conditions;
type Condition = "current" | "scope";
const sides = ["yes", "no"] as const;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const text = z.string().min(1);
const side = z
  .array(
    z.strictObject({
      before: z.string(),
      quote: text,
      after: z.string(),
    }),
  )
  .min(1)
  .max(2);

export function fresh(raw: unknown): ProofPair[] {
  const pairs = z
    .array(
      z.strictObject({
        key: text.regex(/^[ghi](?:0[1-9]|1[0-9]|20)$/u),
        language: z.enum(["en", "fr", "de", "es", "ja", "pt-BR", "it"]),
        skill: text,
        claim: text,
        context: text,
        yes: side,
        no: side,
        why: text,
      }),
    )
    .length(60)
    .parse(raw);
  if (
    new Set(pairs.map((p) => p.key)).size !== pairs.length ||
    new Set(pairs.map((p) => p.claim)).size !== pairs.length
  )
    throw Error("Repeated example");
  for (const p of pairs) {
    if (p.yes.length !== p.no.length || JSON.stringify(p.yes) === JSON.stringify(p.no))
      throw Error("Invalid contrast");
    for (const k of sides) {
      const row = p[k];
      if (new Set(row.map((r) => r.quote)).size !== row.length) throw Error("Repeated selection");
      for (const { before, quote, after } of row) {
        const source = before + quote + after;
        if (quote !== quote.trim() || source.indexOf(quote) !== source.lastIndexOf(quote))
          throw Error("Ambiguous passage");
      }
    }
  }
  return pairs;
}

const focus = [
  "State exactly which subject, action, interval and status each correction, exception or reported statement governs. Apply it to that part only. A correction to one item leaves independent assertions intact. Use the latest applicable qualification, including corrections to earlier qualifications. Do not infer an event from a plan or treat someone's report as direct confirmation.",
  "For placement, ask what a reader would additionally believe from the heading or path. Check those factual associations using evidence IDs. A category need not be named in the original when the established facts clearly belong to it. A generic organizing label alone adds no claim and needs no source filing record. Never let a heading supply missing facts.",
];
export function boundaries(prompt: string) {
  const lines = reframe(prompt, "both").split("\n");
  lines.splice(-2, 0, ...focus);
  return lines.join("\n");
}

export function bankRows(bank: Bank) {
  return bank === "familiar"
    ? [...proofPairs(), ...examples("transfer")]
    : fresh(JSON.parse(readFileSync(new URL("./boundaries.json", import.meta.url), "utf8")));
}
export function filings(bank: Bank) {
  return bankRows(bank)
    .flatMap((row) =>
      sides.flatMap((side) => {
        const request = requestFor(row, side);
        return conditions[bank].map((arm) => ({
          arm,
          order: digest(JSON.stringify(["scope1", bank, row.key, arm, side])),
          unit: {
            key: row.key,
            side,
            language: row.language,
            joint: row[side].length === 2,
            framing: row.yes.every((s, i) => s.quote === row.no[i]!.quote),
            request,
            input: arm === "current" ? request.prompt : boundaries(request.prompt),
          },
        }));
      }),
    )
    .sort((a, b) => a.order.localeCompare(b.order));
}

type Result = Parameters<typeof proofScore>[0][number] & { condition: Condition; framing: boolean };
async function run(session: ReturnType<typeof argumentsFor<Bank>>) {
  const { bank } = session;
  const packets = filings(bank).map(({ arm, unit }, i) => ({
    arm,
    unit,
    dir: join(session.root, "call-" + i),
  }));
  const schemas = Object.fromEntries(
    conditions[bank].map((arm) => [arm, schema(arm === "scope" ? "both" : "current")]),
  );
  const plan = {
    bank,
    schemas,
    contract: contract([
      "manual-replay.mts",
      "stages/proof.mts",
      "stages/source-order.mts",
      "stages/boundaries.mts",
      ...(bank === "familiar"
        ? ["stages/proof.json", "stages/source-order.json"]
        : ["stages/boundaries.json"]),
      "../../packages/gateway/src/inference/contextual-segments.ts",
      "../../packages/gateway/src/inference/contextual-entailment.ts",
    ]),
    requests: packets.map(({ arm, unit }) => [arm, unit.key, unit.side, digest(unit.input)]),
  };
  const results: Result[] = [];
  const audit = await replay(
    session,
    plan,
    packets,
    (arm) => schemas[arm],
    (arm, unit, raw, usage) => {
      const { key, side, language, joint, framing, request, input } = unit;
      results.push({
        arm: "current",
        condition: arm as Condition,
        key,
        side,
        language,
        joint,
        framing,
        judgment: gradeProof("current", request, raw),
        bytes: Buffer.byteLength(input),
        input: usage?.inputTokens ?? 0,
        hits: usage?.cachedTokens ?? 0,
        output: usage?.outputTokens ?? 0,
      });
    },
  );
  const score = Object.fromEntries(
    conditions[bank].map((arm) => [arm, proofScore(results.filter((r) => r.condition === arm))]),
  );
  return { ...audit, score, results };
}
if (import.meta.main)
  process.stdout.write(
    JSON.stringify(await run(argumentsFor(["familiar", "new"] as const))) + "\n",
  );
