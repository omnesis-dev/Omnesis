// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual first-judgment experiment. The model receives one situation
 * at a time. A negative and a malformed judgment are scored differently. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  parseContextualWitnessVerdict,
  prepareContextualWitnessRequest,
  type ContextualWitnessRequest,
} from "@omnesis/gateway/src/inference/contextual-segments.js";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { contract } from "../packet-study.mjs";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const part = z.strictObject({
  before: z.string(),
  quote: z.string().trim().min(2),
  after: z.string(),
});
const variants = z.array(part).min(1).max(2);
const pair = z.strictObject({
  key: z.string().regex(/^[abc]\d\d$/),
  language: z.enum(["en", "fr", "es", "de", "it", "pt-BR", "ja"]),
  skill: z.string().min(2),
  claim: z.string().min(3),
  context: z.string().min(2),
  yes: variants,
  no: variants,
  why: z.string().min(6),
});
export type ProofPair = z.infer<typeof pair>;
type Side = "yes" | "no";
type Arm = "current" | "challenge";
const both = ["yes", "no"] as const;
const arms = ["current", "challenge"] as const;

export function proofPairs() {
  const data = z
    .array(pair)
    .length(48)
    .parse(JSON.parse(readFileSync(new URL("./proof.json", import.meta.url), "utf8")));
  if (new Set(data.map((row) => row.key)).size !== data.length) throw Error("Duplicate pair");
  for (const row of data) {
    if (row.yes.length !== row.no.length || JSON.stringify(row.yes) === JSON.stringify(row.no))
      throw Error("Non-contrastive pair " + row.key);
    for (const side of both) {
      const bodies = row[side].map((p) => p.before + p.quote + p.after);
      if (
        row[side].some((p, i) => bodies[i]!.indexOf(p.quote) !== bodies[i]!.lastIndexOf(p.quote)) ||
        new Set(row[side].map((p) => p.quote)).size !== bodies.length
      )
        throw Error("Ambiguous evidence in " + row.key);
    }
  }
  return data;
}

const verdict = z.enum(["supported", "unsupported", "contradicted"]);
const fields = { verdict, evidenceSegments: z.array(z.string()), reason: z.string() };
const answer = z.strictObject({
  witnessSet: z.string(),
  contentInContext: z.strictObject(fields),
  placementSupport: z.strictObject({
    ...fields,
    verdict: z.enum([...verdict.options, "not_applicable"]),
  }),
});
const check = z.strictObject({
  obligation: z.enum(["content", "placement"]),
  asserted: z.string(),
  licensed: z.string(),
  evidenceSegments: z.array(z.string()),
  exception: z.string().nullable(),
  relation: z.enum(["established", "still_open", "conflict"]),
});
const alternate = z.strictObject({ checks: z.array(check), ...answer.shape });
const challenge = [
  "Build a small support record before giving the two assessments. In checks, split factual obligations including contextual associations into separate entries. Keep each entry to a few words.",
  "For each obligation give asserted (what filing this would say), licensed (the narrower fact warranted by the cited words with their qualifications), and the supporting evidenceSegments. In exception give one concrete alternative compatible with the sources that would make the assertion false. Use null when there is none. Never use an imagined exception as evidence.",
  "Use relation established only if the licensed fact entails the assertion. Otherwise use still_open or conflict. Cover every required part inside the content checks. Separately check the placement unless it is not_applicable.",
].join("\n");

export function requestFor(example: ProofPair, side: Side) {
  const parts = example[side].map((p) =>
    JSON.stringify({
      sources: [
        {
          authority: "selected_quote",
          text: p.before + p.quote + p.after,
          title: null,
          selectedQuotes: [p.quote],
          truncated: false,
        },
      ],
      verifiedReferences: [],
      limitation:
        "Only the selection can establish a fact. Interpret it within the surrounding source.",
    }),
  );
  return prepareContextualWitnessRequest({
    claim: example.claim,
    context: example.context,
    evidence: parts.length === 1 ? parts[0]! : JSON.stringify({ evidenceParts: parts }),
  });
}

function render(r: ContextualWitnessRequest, arm: Arm) {
  if (arm === "current") return r.prompt;
  // Keep the production semantic instructions and identical evidence bytes.
  const schema = r.prompt.lastIndexOf("\nSchema: ");
  const data = r.prompt.lastIndexOf("\n");
  if (schema < 0 || data <= schema) throw Error("Check the production prompt boundary");
  return (
    r.prompt.slice(0, schema + 1) +
    challenge +
    "\nReturn the required JSON only. Use each witness ID at most once per list." +
    r.prompt.slice(data)
  );
}

type Judgment = "yes" | "no" | "invalid" | "missing";
/** The normal decoder gets the final say over any proposed positive.
 * An explicit exception can withhold a positive but never grant one. */
export function gradeProof(arm: Arm, request: ContextualWitnessRequest, raw: unknown): Judgment {
  if (raw === undefined) return "missing";
  const label = parseContextualWitnessVerdict(JSON.stringify(raw), request);
  if (label === null) return "invalid";
  if (label !== "entailment") return "no";
  if (arm === "current") return "yes";
  const result = alternate.safeParse(raw);
  if (!result.success) return "invalid";
  const { checks, contentInContext, placementSupport } = result.data;
  if (
    !checks.length ||
    checks.length > 16 ||
    checks.some(
      (c) =>
        !c.asserted.trim() ||
        !c.licensed.trim() ||
        c.evidenceSegments.some((id) => !request.segments.has(id)) ||
        new Set(c.evidenceSegments).size !== c.evidenceSegments.length,
    )
  )
    return "invalid";
  if (checks.some((c) => c.relation !== "established" || c.exception?.trim())) return "no";
  for (const [name, assessment] of [
    ["content", contentInContext],
    ["placement", placementSupport],
  ] as const) {
    if (assessment.verdict === "not_applicable") continue;
    const pieces = checks.filter((c) => c.obligation === name);
    const ids = new Set(pieces.flatMap((c) => c.evidenceSegments));
    if (
      !pieces.length ||
      pieces.some((c) => !c.evidenceSegments.length) ||
      ids.size !== assessment.evidenceSegments.length ||
      assessment.evidenceSegments.some((id) => !ids.has(id))
    )
      return "invalid";
  }
  return "yes";
}

export function scheduleProofs(rows: ProofPair[]) {
  const jobs = rows.flatMap((row) =>
    both.flatMap((side) => {
      const request = requestFor(row, side);
      return arms.map((arm) => ({
        arm,
        unit: {
          key: row.key,
          language: row.language,
          joint: row[side].length === 2,
          side,
          request,
          input: render(request, arm),
        },
        order: sha(JSON.stringify(["order1", row.key, side, arm])),
      }));
    }),
  );
  return jobs.sort((a, b) => a.order.localeCompare(b.order));
}

type Result = {
  arm: Arm;
  key: string;
  side: Side;
  language: string;
  joint: boolean;
  judgment: Judgment;
  bytes: number;
  input: number;
  hits: number;
  output: number;
};
export function proofScore(rows: readonly Result[]) {
  const closed = new Set(
    rows.filter((r) => r.side === "no" && r.judgment === "no").map((r) => r.key),
  );
  const kept = rows.filter((r) => r.side === "yes" && r.judgment === "yes");
  return {
    assigned: rows.length,
    acceptedTrue: kept.length,
    acceptedFalse: rows.filter((r) => r.side === "no" && r.judgment === "yes").length,
    rejectedFalse: closed.size,
    pairs: kept.filter((r) => closed.has(r.key)).length,
    invalid: rows.filter((r) => r.judgment === "invalid").length,
    missing: rows.filter((r) => r.judgment === "missing").length,
    bytes: rows.reduce((n, r) => n + r.bytes, 0),
    input: rows.reduce((n, r) => n + r.input, 0),
    hits: rows.reduce((n, r) => n + r.hits, 0),
    output: rows.reduce((n, r) => n + r.output, 0),
  };
}
const banks = ["first", "second"] as const;
export async function study(session: ReturnType<typeof argumentsFor>) {
  const examples = proofPairs().filter(
    (p) => (Number(p.key.slice(1)) % 2 === 1) === (session.bank === "first"),
  );
  const packets = scheduleProofs(examples).map(({ arm, unit }, i) => ({
    arm,
    unit,
    dir: join(session.root, "call-" + i),
  }));
  const schemas = { current: z.toJSONSchema(answer), challenge: z.toJSONSchema(alternate) };
  const plan = {
    bank: session.bank,
    schemas,
    contract: contract([
      "manual-replay.mts",
      "stages/proof.mts",
      "stages/proof.json",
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
    (arm) => schemas[arm as Arm],
    (arm, unit, raw, usage) => {
      const { key, side, language, joint, request, input } = unit;
      results.push({
        arm: arm as Arm,
        key,
        side,
        language,
        joint,
        judgment: gradeProof(arm as Arm, request, raw),
        bytes: Buffer.byteLength(input),
        input: usage?.inputTokens ?? 0,
        hits: usage?.cachedTokens ?? 0,
        output: usage?.outputTokens ?? 0,
      });
    },
  );
  const score = Object.fromEntries(
    arms.map((arm) => [arm, proofScore(results.filter((r) => r.arm === arm))]),
  );
  return { ...audit, score, results };
}
if (import.meta.main) process.stdout.write(JSON.stringify(await study(argumentsFor(banks))) + "\n");
