// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { contract } from "../packet-study.mjs";
import { gradeProof, proofScore } from "./proof.mjs";
import { reframe, schema } from "./source-order.mjs";
import { filings } from "./boundaries.mjs";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const piece = z.union([
  z.strictObject({ context: z.string() }),
  z.strictObject({ id: z.string().regex(/^s[0-9]+$/u), text: z.string() }),
]);
const packet = z
  .object({
    evidence: z
      .object({
        sources: z.array(z.object({ passage: z.array(piece) }).passthrough()).length(1),
      })
      .passthrough(),
  })
  .passthrough();
const premiseRule =
  "Write the source finding first. For contentInContext.reason, restate the selected information as a single self-contained fact in the original's language, as the writer would stand by it after reading the entire source. Preserve the speaker, the force of the statement and the scope of later changes. If the passage makes no such assertion, say what it actually is. Compare that finding against the proposed filing, then give the verdict. In placementSupport.reason give the association warranted by the source before its verdict.";

// Preserve the entire passage as a continuous text. Only an existing,
// unambiguous authorized segment can be marked. On a collision fall
// back to the structured form, without attempting to interpret the text.
export function premise(prompt: string) {
  const ordinary = reframe(prompt, "both");
  const lines = ordinary.split("\n");
  const raw = lines.at(-1)!;
  if (/[⟦⟧]/u.test(raw) || Object.hasOwn(JSON.parse(raw).evidence, "evidenceParts"))
    return ordinary;
  const decoded = packet.parse(JSON.parse(raw));
  const source = decoded.evidence.sources[0]!;
  const prose = source.passage
    .map((p) => ("context" in p ? p.context : "⟦" + p.id + "⟧" + p.text + "⟦/" + p.id + "⟧"))
    .join("");
  const i = lines.findIndex((s) =>
    s.includes("only from entries with an ID in the original passage in order;"),
  );
  if (i < 0 || !lines.at(-3)?.startsWith("Begin each reason"))
    throw Error("Unexpected inline contract");
  lines[i] = lines[i]!.replace(
    "only from entries with an ID in the original passage in order;",
    "only from marked spans in passage (⟦ID⟧ through ⟦/ID⟧). Everything outside the marks is context for interpretation;",
  );
  lines[lines.length - 3] = premiseRule;
  lines[lines.length - 1] = JSON.stringify({
    ...decoded,
    evidence: { ...decoded.evidence, sources: [{ ...source, passage: prose }] },
  });
  return lines.join("\n");
}

type Bank = Parameters<typeof filings>[0];
type Condition = "current" | "premise";
type Result = Parameters<typeof proofScore>[0][number] & { condition: Condition; framing: boolean };
export function experiment(bank: Bank) {
  return filings(bank)
    .filter(({ unit }) => bank !== "familiar" || !unit.joint)
    .map(({ arm, unit }) => {
      const condition: Condition = arm === "current" ? "current" : "premise";
      return {
        arm: condition,
        order: digest(JSON.stringify(["premise1", bank, unit.key, condition, unit.side])),
        unit: {
          ...unit,
          input: condition === "current" ? unit.request.prompt : premise(unit.request.prompt),
        },
      };
    })
    .sort((a, b) => a.order.localeCompare(b.order));
}

async function run(session: ReturnType<typeof argumentsFor<Bank>>) {
  const { bank } = session;
  const packets = experiment(bank).map(({ arm, unit }, i) => ({
    arm,
    unit,
    dir: join(session.root, "call-" + i),
  }));
  const schemas = { current: schema("current"), premise: schema("both") };
  const plan = {
    bank,
    schemas,
    contract: contract([
      "manual-replay.mts",
      "stages/proof.mts",
      "stages/source-order.mts",
      "stages/boundaries.mts",
      "stages/premise.mts",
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
    (arm) => schemas[arm as Condition],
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
    [...new Set(results.map((r) => r.condition))].map((arm) => [
      arm,
      proofScore(results.filter((r) => r.condition === arm)),
    ]),
  );
  return { ...audit, score, results };
}

if (import.meta.main)
  process.stdout.write(
    JSON.stringify(await run(argumentsFor(["familiar", "new"] as const))) + "\n",
  );
