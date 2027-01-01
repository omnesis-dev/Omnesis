// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { contract } from "../packet-study.mjs";
import { gradeProof, proofPairs, proofScore, requestFor, type ProofPair } from "./proof.mjs";

type Study = "pilot" | "replica" | "transfer";
type Condition = "current" | "inline" | "reason" | "both";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const text = z.string().min(1);
const parts = z
  .array(z.strictObject({ before: z.string(), quote: text, after: z.string() }))
  .min(1)
  .max(2);
const pair = z.strictObject({
  key: text.regex(/^[def]\d\d$/u),
  language: z.enum(["en", "fr", "es", "de", "it", "pt-BR", "ja"]),
  skill: text,
  claim: text,
  context: text,
  yes: parts,
  no: parts,
  why: text,
});
export function examples(bank: Study): ProofPair[] {
  if (bank !== "transfer")
    return proofPairs().filter((p) => (Number(p.key.slice(1)) % 2 === 1) === (bank === "pilot"));
  const rows = pair
    .array()
    .length(48)
    .parse(JSON.parse(readFileSync(new URL("./source-order.json", import.meta.url), "utf8")));
  if (new Set(rows.map((r) => r.key)).size !== rows.length) throw Error("Repeated example");
  for (const row of rows) {
    if (row.no.length !== row.yes.length || JSON.stringify(row.no) === JSON.stringify(row.yes))
      throw Error("Non-contrastive pair");
    for (const side of [row.yes, row.no]) {
      if (new Set(side.map((s) => s.quote)).size !== side.length) throw Error("Repeated premise");
      for (const part of side) {
        const raw = part.before + part.quote + part.after;
        if (
          raw.indexOf(part.quote) !== raw.lastIndexOf(part.quote) ||
          part.quote !== part.quote.trim() ||
          part.quote.length < 2
        )
          throw Error("Repeated selection");
      }
    }
  }
  return rows;
}

const beforeVerdict = (k: Condition) => k === "reason" || k === "both";
const verdict = z.enum(["supported", "unsupported", "contradicted"]);
export const schema = (k: Condition) => {
  const fields = { verdict, evidenceSegments: z.array(z.string()), reason: z.string() };
  const ordered = beforeVerdict(k)
    ? { reason: fields.reason, verdict, evidenceSegments: fields.evidenceSegments }
    : fields;
  return z.toJSONSchema(
    z.strictObject({
      witnessSet: z.string(),
      contentInContext: z.strictObject(ordered),
      placementSupport: z.strictObject({
        ...ordered,
        verdict: z.enum([...verdict.options, "not_applicable"]),
      }),
    }),
  );
};
const directions =
  "Begin each reason with the source's own account, including what qualifies it. Identify what the cited words commit to in that account before comparing with the claim. Give the verdict after that short reason.";
const example =
  'Schema: {"witnessSet":"exact supplied binding","contentInContext":{"reason":"...","verdict":"supported|unsupported|contradicted","evidenceSegments":["s0"]},"placementSupport":{"reason":"...","verdict":"supported|unsupported|contradicted|not_applicable","evidenceSegments":["s1"]}}.';

const piece = z.strictObject({ id: text, text });
const source = z
  .object({
    authority: z.literal("selected_quote"),
    text: z.string(),
    selectedQuotes: z.array(z.array(piece).min(1)).length(1),
  })
  .passthrough();
const record = z.object({ sources: z.array(source).length(1) }).passthrough();
const envelope = z.union([record, z.strictObject({ evidenceParts: z.array(record) })]);
type Frame = z.infer<typeof record>;

// Start from the engine's actual rendered packet. Never use the author's
// boundary markers, expected verdict or test category as input.
function onePass(frame: Frame) {
  return {
    ...frame,
    sources: frame.sources.map(({ text, selectedQuotes, ...rest }) => {
      const quote = selectedQuotes[0]!;
      const exact = quote.map((s) => s.text).join("");
      const at = text.indexOf(exact);
      if (at < 0 || at !== text.lastIndexOf(exact)) throw Error("Quote location is ambiguous");
      return {
        ...rest,
        passage: [
          { context: text.slice(0, at) },
          ...quote,
          { context: text.slice(at + exact.length) },
        ],
      };
    }),
  };
}
export function reframe(prompt: string, k: Condition) {
  if (k === "current") return prompt;
  const lines = prompt.split("\n");
  const encoded = lines.pop()!;
  const packet = z.object({ evidence: envelope }).passthrough().parse(JSON.parse(encoded));
  let schemaLine = lines.pop()!;
  if (!schemaLine.startsWith("Schema: ") || !schemaLine.includes("}. Use each ID"))
    throw Error("Unexpected verifier prompt");
  if (beforeVerdict(k)) {
    schemaLine = example + schemaLine.slice(schemaLine.indexOf("}. Use each ID") + 2);
    lines.push(directions);
  }
  if (k === "inline" || k === "both") {
    const i = lines.findIndex((line) => line.includes("only from selectedQuotes;"));
    if (i < 0) throw Error("Unexpected evidence contract");
    lines[i] = lines[i]!.replace(
      "only from selectedQuotes;",
      "only from entries with an ID in the original passage in order;",
    );
    const raw = packet.evidence;
    const evidence =
      "sources" in raw ? onePass(raw) : { evidenceParts: raw.evidenceParts.map(onePass) };
    return [...lines, schemaLine, JSON.stringify({ ...packet, evidence })].join("\n");
  }
  return [...lines, schemaLine, encoded].join("\n");
}
const studies = ["pilot", "replica", "transfer"] as const;
const conditions = (study: Study): Condition[] =>
  study === "transfer" ? ["current", "both"] : ["inline", "reason", "both"];
const sides = ["yes", "no"] as const;
export function assignments(study: Study) {
  const rows = examples(study);
  return rows
    .flatMap((row) =>
      sides.flatMap((side) => {
        const request = requestFor(row, side);
        return conditions(study).map((arm) => ({
          arm,
          unit: {
            key: row.key,
            language: row.language,
            joint: row[side].length === 2,
            framing: row.yes.every((p, i) => p.quote === row.no[i]!.quote),
            side,
            request,
            input: reframe(request.prompt, arm),
          },
          order: sha(JSON.stringify(["source-order1", study, row.key, side, arm])),
        }));
      }),
    )
    .sort((a, b) => a.order.localeCompare(b.order));
}

type Result = Parameters<typeof proofScore>[0][number] & { condition: Condition; framing: boolean };
export async function study(session: ReturnType<typeof argumentsFor<Study>>) {
  const { bank } = session;
  const packets = assignments(bank).map(({ arm, unit }, i) => ({
    arm,
    unit,
    dir: join(session.root, "call-" + i),
  }));
  const schemas = Object.fromEntries(conditions(bank).map((c) => [c, schema(c)]));
  const plan = {
    bank,
    schemas,
    contract: contract([
      "manual-replay.mts",
      "stages/proof.mts",
      "stages/source-order.mts",
      bank === "transfer" ? "stages/source-order.json" : "stages/proof.json",
      "../../packages/gateway/src/inference/contextual-segments.ts",
      "../../packages/gateway/src/inference/contextual-entailment.ts",
    ]),
    requests: packets.map(({ arm, unit }) => [arm, unit.key, unit.side, sha(unit.input)]),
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
    conditions(bank).map((c) => [c, proofScore(results.filter((r) => r.condition === c))]),
  );
  return { ...audit, score, results };
}
if (import.meta.main)
  process.stdout.write(JSON.stringify(await study(argumentsFor(studies))) + "\n");
