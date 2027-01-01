// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Post-hoc development review. Never invoke the owner, tools or gateway. */
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { withModel } from "./dialogue-bridge.mjs";
import {
  choicePlan,
  choiceScores,
  type ChoicePlan,
  type Choices,
  type Judgment,
} from "./dialogue-choice-plan.mjs";
import { choiceRubric, evaluateChoice } from "./dialogue-choice-rubric.mjs";
import { choices } from "./dialogue-choices.mjs";
import { inventory } from "./dialogue-paired.mjs";
import { jsonReply } from "./dialogue-protocol.mjs";
import { digest, readPrivate, snapshot, write } from "./dialogue-run.mjs";
import { exclusive, sealResult, verifyResultSeal } from "./qualification-custody.mjs";

export function choiceCommand(argv: string[], env: NodeJS.ProcessEnv) {
  const [stage, source, value, limit = "1"] = argv;
  if (env.VITEST || env.CI || env.NODE_ENV === "test" || !source || !isAbsolute(source))
    throw Error("Manual choice review requires an absolute path");
  if (stage === "dry" && argv.length === 3 && value && /^[a-f0-9]{64}$/.test(value))
    return { stage, source, fingerprint: value } as const;
  if (stage === "report" && argv.length === 2) return { stage, source } as const;
  if (
    stage === "live" &&
    value &&
    isAbsolute(value) &&
    argv.length <= 4 &&
    /^(?:[1-9]|[1-5]\d|6[0-4])$/.test(limit)
  )
    return { stage, source, guard: value, limit: Number(limit) } as const;
  throw Error("Invalid choice review command");
}

const count = z.number().int().nonnegative();
const usage = z.object({ inputTokens: count, cachedTokens: count, outputTokens: count });
const invalidReason = z.enum([
  "json",
  "schema",
  "ticket",
  "unit",
  "citation",
  "span",
  "request",
  "inconsistent",
]);
export class InvalidOpeningGrade extends Error {
  constructor(readonly reason: z.infer<typeof invalidReason>) {
    super(reason);
  }
}
const completion = z.strictObject({
  key: z.string(),
  ms: count,
  usage: usage.optional(),
  grade: z.unknown().optional(),
  score: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  failure: z.enum(["invalid-grade", "aborted", "model"]).optional(),
  invalid: invalidReason.optional(),
});

type Packet = { key: string; prompt: string; input: string; schema: object };
type Review<P> = Pick<ChoicePlan, "binding" | "source" | "before"> & {
  turns: { id: string; packet: P | undefined }[];
};
function ledger<P extends Packet, S>(
  root: string,
  plan: Review<P>,
  location: string,
  fresh: boolean,
  evaluate: (packet: P, grade: unknown) => S,
) {
  const { rubric } = plan.binding;
  const stamp = () => digest([inventory(root), inventory(join(root, "reservations"))]);
  const unchanged = (before: string) => {
    if (inventory(plan.source) !== plan.before || stamp() !== before)
      throw Error("Changed choice capture or journal");
  };
  const put = (name: string, value: unknown) => {
    const path = join(root, name);
    write(path, value);
    sealResult(root, rubric, path);
  };
  const manifest = { ...plan.binding, location };
  if (fresh) put("manifest", manifest);
  const read = () => {
    const before = stamp();
    const names = new Set(readdirSync(root));
    const seals = new Set(readdirSync(join(root, "reservations")));
    names.delete("run.lock");
    names.delete("reservations");
    function take(name: string) {
      const path = join(root, name);
      verifyResultSeal(root, rubric, path, seals);
      return names.delete(name) ? readPrivate(path) : undefined;
    }
    const savedManifest = take("manifest");
    if (!savedManifest || digest(savedManifest) !== digest(manifest))
      throw Error("Changed choice review inputs");
    const grades = new Map<string, Judgment<S>>();
    let pending = false;
    for (const { id, packet } of plan.turns) {
      if (!packet) continue;
      const attempt = take(id + ".attempt.json");
      const saved = take(id + ".result.json");
      if (attempt === undefined && saved === undefined) {
        pending = true;
        continue;
      }
      if (pending || attempt !== packet.key) throw Error("Invalid choice reservation");
      if (saved === undefined) {
        grades.set(id, { failure: "interrupted" });
        continue;
      }
      const row = completion.parse(saved);
      const score = row.failure ? undefined : evaluate(packet, row.grade);
      if (
        row.key !== packet.key ||
        (row.grade !== undefined) === !!row.failure ||
        row.score !== (score && digest(score)) ||
        (!row.failure && !row.usage) ||
        (row.failure === "invalid-grade" && !row.usage) ||
        !!row.invalid !== (rubric !== choiceRubric && row.failure === "invalid-grade") ||
        (row.failure === "model" && row.usage)
      )
        throw Error("Invalid choice result");
      grades.set(id, {
        usage: row.usage,
        ms: row.ms,
        failure: row.failure,
        invalid: row.invalid,
        score,
      });
    }
    if (seals.size || names.size) throw Error("Unexpected choice review receipts");
    unchanged(before);
    return grades;
  };
  return { read, put, unchanged, stamp };
}

export async function reviewChoices(
  config: ReturnType<typeof choiceCommand>,
  data: Choices,
  drive?: typeof withModel,
) {
  const plan = choicePlan(config.source, data);
  return choiceScores(plan, await collectReviews(config, plan, evaluateChoice, drive));
}

export async function collectReviews<P extends Packet, S>(
  config: ReturnType<typeof choiceCommand>,
  plan: Review<P>,
  evaluate: (packet: P, grade: unknown) => S,
  drive?: typeof withModel,
) {
  const source = config.source;
  if (source !== plan.source || source !== realpathSync(source))
    throw Error("Use the canonical choice capture");
  if (config.stage === "dry" && config.fingerprint !== plan.binding.capture)
    throw Error("Unexpected choice capture fingerprint");
  if (config.stage === "live" && plan.binding.mode !== "live")
    throw Error("Expected a live owner capture and a guarded judge");
  const old = plan.binding.rubric === choiceRubric;
  const root = source + (old ? "-choice-grade-v2" : "-grounded-openings-v1");
  const fresh = config.stage === "dry" && !existsSync(root);
  return exclusive(root, fresh, async (location) => {
    const log = ledger(root, plan, location, fresh, evaluate);
    const previous = log.read();
    const next = plan.turns.filter((t) => t.packet && !previous.has(t.id));
    if (config.stage === "live" && next.length) {
      if (!drive) throw Error("Missing guarded judge");
      let before = log.stamp();
      await drive(config.guard, async (run, guard, stop) => {
        if (!guard) throw Error("Missing choice quota guard");
        for (const { id, packet } of next.slice(0, config.limit)) {
          if (!packet) throw Error("Missing choice turn");
          const signal = AbortSignal.any([stop, AbortSignal.timeout(100_000)]);
          signal.throwIfAborted();
          log.unchanged(before);
          if ((await guard(signal)) !== 0) throw Error("Choice review guard stopped");
          signal.throwIfAborted();
          log.unchanged(before);
          log.put(id + ".attempt.json", packet.key);
          before = log.stamp();
          const start = performance.now();
          let metered: Judgment["usage"];
          let grade: unknown;
          let score: string | undefined;
          let failure: z.infer<typeof completion>["failure"];
          let invalid: z.infer<typeof invalidReason> | undefined;
          try {
            const response = await run(packet.prompt, packet.input, signal, packet.schema);
            metered = usage.parse(response);
            signal.throwIfAborted();
            const raw = jsonReply(response.text);
            score = digest(evaluate(packet, raw));
            grade = raw;
          } catch (error) {
            failure = signal.aborted ? "aborted" : metered ? "invalid-grade" : "model";
            if (!old && failure === "invalid-grade")
              invalid =
                error instanceof InvalidOpeningGrade
                  ? error.reason
                  : error instanceof SyntaxError
                    ? "json"
                    : "schema";
          }
          log.unchanged(before);
          log.put(id + ".result.json", {
            key: packet.key,
            ms: Math.round(performance.now() - start),
            usage: metered,
            grade,
            score,
            failure,
            invalid,
          });
          before = log.stamp();
          if (failure) throw Error("Choice judgment failed and was recorded");
        }
      });
      log.unchanged(before);
    }
    return log.read();
  });
}

if (import.meta.main) {
  try {
    const config = choiceCommand(process.argv.slice(2), process.env);
    const report = await reviewChoices(config, choices(snapshot().rows), withModel);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch {
    process.stderr.write(
      "Choice review stopped. Check the capture fingerprint, private receipts and quota guard. Reserved turns cannot be repeated.\n",
    );
    process.exitCode = 1;
  }
}
