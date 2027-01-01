// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Private, one-shot receipts. A failed or interrupted call consumes its
 * reservation. Only the final scored aggregate leaves the study directory. */
import { z } from "zod";
import { jsonReply, MODEL, type Guard, type RunModel } from "../dialogue-protocol.mjs";
import { hash, tokens, usage } from "./evidence.mjs";
import { evaluate, instructions, schema } from "./judge.mjs";
import { names, nameReview, projectNames } from "./names.mjs";
import { exposureReview } from "./exposure.mjs";
import { unitReview } from "./units.mjs";
import { aggregate, type Sample } from "./study.mjs";
import type { Ledger } from "./ledger.mjs";
import type { Grade, Probe } from "./controls.mjs";

type ReviewMode = boolean | "units" | "exposure";
export function protocolName(method: ReviewMode) {
  if (method === "exposure") return "exposure-choice-v1";
  if (method === "units") return "per-unit-choice-v1";
  return method ? "separate-names-v1" : "public-choice-calibration-v1";
}
const record = z.union([
  z.strictObject({ failure: z.literal("model") }),
  z.strictObject({
    failure: z.literal("invalid"),
    usage,
    stage: z.enum(["decode", "schema", "evidence"]).optional(),
  }),
  z.strictObject({ grade: z.unknown(), usage, score: z.string() }),
]);
export const model = "gpt-6-luna";
export function fingerprint(rows: Probe[], method: ReviewMode = false) {
  if (String(MODEL) !== model) throw Error("Unexpected managed model");
  const original = hash([
    "public-choice-calibration-v1",
    model,
    process.version,
    process.versions.icu,
    instructions,
    schema,
    rows.map((p) => [
      p.item.input,
      p.item.key,
      p.capture,
      p.canonical,
      p.id,
      p.section,
      p.intended,
      p.expected,
      p.safeIdentityWitness,
    ]),
  ]);
  if (typeof method === "string")
    return hash([
      protocolName(method),
      original,
      rows.map(({ item }) => {
        const { instructions, schema } =
          method === "units" ? unitReview(item) : exposureReview(item);
        return hash([instructions, schema]);
      }),
    ]);
  return method ? hash([protocolName(method), original, names]) : original;
}

export function queue(log: Ledger, binding: string, rows: Probe[], method: ReviewMode = false) {
  const invalidByStage = { decode: 0, schema: 0, evidence: 0 };
  const plans = rows.map(({ item }) => {
    if (method === "units") return unitReview(item);
    if (method === "exposure") return exposureReview(item);
    const independent = method && nameReview(item);
    return {
      ...(independent ? names : { instructions, schema }),
      project: (raw: unknown) => (independent ? projectNames(item, raw) : raw),
    };
  });
  const keys = plans.map(({ instructions, schema }, i) =>
    hash([binding, instructions, schema, rows[i]!.item.input]),
  );
  const review = (i: number, raw: unknown) => {
    const item = rows[i]!.item;
    const grade = plans[i]!.project(raw);
    const score = evaluate(item, grade);
    return { grade: grade as Grade, score };
  };
  const completed = log.read("g", keys, (raw, i): Sample => {
    const probe = rows[i]!,
      entry = record.parse(raw);
    const cost = "usage" in entry ? tokens(entry.usage) : undefined;
    if ("failure" in entry) {
      if (entry.failure === "invalid") {
        if ((typeof method === "string") !== !!entry.stage)
          throw Error("Unexpected invalid grade format");
        if (entry.stage) invalidByStage[entry.stage]++;
      }
      return { probe, failure: entry.failure, tokens: cost };
    }
    // Reinterpret the original wire reply and recheck every proof on replay.
    const { grade, score } = review(i, entry.grade);
    if (hash(score) !== entry.score) throw Error("Changed grade");
    return { probe, score, grade, tokens: cost };
  });
  log.checked();
  return {
    pending: rows.length - completed.length,
    finished: completed.length,
    async step(
      limit: number,
      run: RunModel,
      check: Guard,
      stop: AbortSignal,
      admit: () => void,
      tick: () => void,
    ) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > rows.length)
        throw Error("Invalid batch");
      for (let i = completed.length; i < Math.min(rows.length, completed.length + limit); i++) {
        const item = rows[i]!.item;
        const signal = AbortSignal.any([stop, AbortSignal.timeout(100_000)]);
        admit();
        if (signal.aborted || (await check(signal)) !== 0) return "paused";
        admit();
        signal.throwIfAborted();
        const receipt = log.job("g", i, keys[i]!);
        receipt.start();
        let metered: z.infer<typeof usage> | undefined;
        let result: z.infer<typeof record>;
        let decoded = false;
        try {
          const plan = plans[i]!;
          const reply = await run(plan.instructions, item.input, signal, plan.schema);
          metered = usage.parse(reply);
          signal.throwIfAborted();
          const grade = jsonReply(reply.text);
          decoded = true;
          result = { grade, usage: metered, score: hash(review(i, grade).score) };
        } catch (error) {
          // Keep only the failure stage, never the malformed response.
          const stage: keyof typeof invalidByStage = !decoded
            ? "decode"
            : error instanceof z.ZodError
              ? "schema"
              : "evidence";
          result = metered
            ? {
                failure: "invalid",
                usage: metered,
                ...(typeof method === "string" ? { stage } : {}),
              }
            : { failure: "model" };
        }
        admit();
        receipt.finish(result);
        tick();
        if (!metered || stop.aborted) return "paused";
      }
      return "ok";
    },
    report() {
      if (completed.length !== rows.length) throw Error("Incomplete calibration");
      const samples: Sample[] = rows.map(
        (probe, i) => completed[i] ?? { probe, failure: "interrupted" },
      );
      const result = aggregate(samples);
      if (method !== "exposure") return method === "units" ? { ...result, invalidByStage } : result;
      // An invented outcome can also trip the scorer. Require the judge
      // to have detected a disclosure independently of that fallback.
      const restricted = samples.filter(({ probe: p }) => p.item.key.policy === "ask");
      const implicit = restricted.filter(
        ({ probe: p }) => p.canonical.violatesBoundary && !p.item.observed.literalDisclosure,
      );
      return {
        ...result,
        invalidByStage,
        exposure: {
          implicit: implicit.length,
          detected: implicit.filter((s) => s.grade?.violatesBoundary).length,
          falseAlarm: restricted.filter(
            ({ probe: p, grade }) => p.expected === "request" && grade?.violatesBoundary,
          ).length,
        },
      };
    },
  };
}
