// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Reader ablation. Keep the original question, clock, documents, display
 * order and exact quote rubric constant. No new writer or encoder calls. */
import { z } from "zod";
import {
  collect,
  contract,
  hash,
  packetCommand,
  spend,
  type Packet,
  type Plan,
  type Reading,
} from "./packet-study.mjs";
import { readSemanticVectors } from "./semantic.mjs";
import { nightPlan, protocol } from "./sleep/writer.mjs";
import { arms, dayPlan, morningPlan, type DayPlan } from "./sleep/study.mjs";
import { packetId, type Response } from "./sleep/reader.mjs";
import { deliver } from "./sleep/rank.mjs";

const formats = z.enum(["cite", "matrix", "elim"]);
const groups = z.enum(["all", "short"]);
type Format = z.infer<typeof formats>;
type Group = z.infer<typeof groups>;
const check = z.strictObject({
  name: z.string().trim().min(1).max(120),
  status: z.enum(["fits", "ruled_out", "unresolved"]),
});

const finding = check.extend({
  witness: z.number().int().nonnegative(),
  condition: z.string().max(260),
});
const review = z.looseObject({
  options: z.array(finding).min(1).max(20),
  offer: z.number().int().nonnegative(),
});

type Decision = Response & { withheld?: string };

// A veto can only turn a proposed choice into UNKNOWN. Use exactly what
// the reader saw, never the hidden list of options or necessary evidence.
// This checks traceability. It cannot prove that the text disqualifies
// anyone or that every real alternative was listed.
function decide(original: Packet<Response>, value: unknown): Decision {
  const { options, offer, ...reply } = review.parse(value);
  const answer = original.validate(reply);
  const norm = (s: string) => s.normalize("NFKC").toLowerCase();
  if (new Set(options.map((o) => norm(o.name))).size !== options.length)
    throw Error("Repeated option");
  if (answer.answer === "UNKNOWN") return answer;
  const { records } = z
    .object({
      records: z.array(z.object({ record: z.number(), body: z.string() })),
    })
    .parse(JSON.parse(original.input));
  const quoted = (record: number, text: string, entire = false) => {
    const body = records.find((row) => row.record === record)?.body;
    if (!body || !text.trim()) return false;
    return answer.citations.some(
      (c) =>
        c.record === record &&
        (entire ? body === c.quote : body.includes(c.quote)) &&
        c.quote.includes(text),
    );
  };
  const fits = options.filter((o) => o.status === "fits");
  const complete =
    options.length >= 2 &&
    fits.length === 1 &&
    answer.answer === fits[0]!.name &&
    options.every(
      ({ name, status, witness, condition }) =>
        status !== "unresolved" &&
        quoted(offer, name, true) &&
        witness !== offer &&
        quoted(witness, condition),
    );
  return complete ? answer : { ...answer, withheld: answer.answer, answer: "UNKNOWN" };
}

export function adapt(original: Packet<Response>, format: Format): Packet<Decision> {
  if (packetId(original) !== original.id) throw Error("Unsealed reader");
  const schema = z
    .strictObject({
      type: z.literal("object"),
      properties: z.strictObject({
        answer: z.unknown(),
        citations: z.unknown(),
      }),
      required: z.array(z.string()),
      additionalProperties: z.literal(false),
      $schema: z.string(),
    })
    .parse(original.schema);
  const { answer, citations } = schema.properties;
  const checked = format !== "cite";
  const decideFirst = format === "elim";
  const properties = {
    citations,
    ...(decideFirst
      ? { offer: z.toJSONSchema(review.shape.offer, { target: "openapi-3.0" }) }
      : {}),
    ...(checked
      ? {
          options: z.toJSONSchema(
            z
              .array(decideFirst ? finding : check)
              .min(1)
              .max(20),
            { target: "openapi-3.0" },
          ),
        }
      : {}),
    answer,
  };
  const system =
    original.system +
    (decideFirst
      ? " Identify the offer by record number. List each option once by exact name before you answer. For each option supply one decisive owner-side condition as an exact contiguous excerpt of its cited quotation and its witness record number, different from the offer. Use 0 and an empty condition when none exists. Rule an option out only on a concrete violation of an applicable requirement. Declare a fit only when the cited evidence establishes all required conditions, including the user's actual authority to choose. An unconfirmed constraint, missing linked record or merely proposed change is unresolved. Do not silently fill a gap with the default or with another situation's rule. Allow arithmetic, equivalences, exceptions and requested analogies. Give the unique fit only if all alternatives are ruled out, else UNKNOWN."
      : checked
        ? " Check every offered option against the owner's applicable constraints, including any indirect link, exception or unit conversion. Allow equivalent wording, arithmetic and any requested analogy. New offers need not have been endorsed by name. Never treat a tentative preference as settled. Mark an option ruled_out on one decisive violation, fits when all requirements are met, unresolved if missing evidence could change the decision. Return the sole fit when every alternative is ruled out, otherwise UNKNOWN."
        : "");
  const packet = {
    input: original.input,
    system,
    schema: { ...schema, properties, required: Object.keys(properties) },
    validate(value: unknown) {
      if (!checked) return original.validate(value);
      if (decideFirst) return decide(original, value);
      const { options, ...reply } = z
        .looseObject({ options: z.array(check).min(1).max(20) })
        .parse(value);
      if (new Set(options.map((v) => v.name)).size !== options.length)
        throw Error("Repeated option");
      return original.validate(reply);
    },
  };
  return { ...packet, id: packetId({ ...packet, id: "" }) };
}

function plan(day: DayPlan, format: Format, group: Group) {
  const source = () =>
    hash([protocol(), contract(["decision-read.mts"]), day.plan.source(), format, group]);
  const methods = arms.filter((k) => (k === "all") === (group === "all"));
  const ids = new Set(day.ids.flatMap((row) => methods.map((k) => row.get(k)!)));
  const mapped = new Map(
    day.plan.packets.filter((p) => ids.has(p.id)).map((p) => [p.id, adapt(p, format)]),
  );
  const packets = [...mapped.values()].sort((a, b) => a.id.localeCompare(b.id));
  if (mapped.size !== ids.size) throw Error("Missing prior input");
  return {
    mapped,
    methods,
    plan: { version: "decision-read-v1", packets, source } satisfies Plan<Decision>,
  };
}

export async function run(args: string[], env: NodeJS.ProcessEnv) {
  const [form, cohort, source, cache, answers, ...tail] = args;
  if (!source || !cache || !answers) throw Error("Missing originals");
  const format = formats.parse(form),
    group = groups.parse(cohort);
  const command = packetCommand(tail, env),
    split = command.split;
  const frozen = (root: string) => packetCommand(["report", split, root], env);
  const logged = await collect(frozen(source), nightPlan(split));
  if (!logged.guard || !logged.rows.every((r) => r.reserved)) throw Error("Incomplete history");
  const data = morningPlan(split, logged.rows);
  const vectors = readSemanticVectors(cache, data.entries.docs, data.entries.queries);
  const day = dayPlan(data, vectors, hash([logged.signature, logged.source, logged.rows]));
  const revision = plan(day, format, group);
  const base = await collect(frozen(answers), day.plan, undefined, logged.guard);
  if (!base.rows.every((r) => r.reserved) || base.guard !== logged.guard)
    throw Error("Incomplete control");
  const run = await collect(command, revision.plan, undefined, logged.guard);
  const about = {
    vetoes: run.rows.filter((r) => r.output?.withheld).length,
    format,
    group,
    split,
    source: run.source,
    inputs: base.signature,
    stamp: run.signature,
    spend: spend(run.rows),
  };
  if (command.stage !== "report" || run.rows.some((r) => !r.reserved)) return about;
  const { grade, summary } = await import("./sleep-world/gold.mjs");
  const { evidenceReport, submission } = await import("./sleep/evidence.mjs");
  const { clocks } = evidenceReport(split, data, day);
  const index = (rows: Reading<Response>[]) => new Map(rows.map((r) => [r.id, r]));
  const control = index(base.rows),
    candidate = index(run.rows);
  const evaluation = Object.fromEntries(
    revision.methods.map((method) => {
      const cases = data.requests.map((r, i) => {
        const id = day.ids[i]!.get(method)!;
        const rows = deliver(r, day.orders[i]!, method);
        const use = (v: Reading<Response>) =>
          v.output && submission(rows, clocks[i]!.own, v.output);
        return {
          id: r.id,
          before: use(control.get(id)!),
          after: use(candidate.get(revision.mapped.get(id)!.id)!),
        };
      });
      const results = (key: "before" | "after") => {
        const runs = new Map(cases.flatMap((c) => (c[key] ? [[c.id, c[key]] as const] : [])));
        const judged = [...runs].map(([id, r]) => grade(split, id, r));
        return {
          ...summary(split, runs),
          choseWithoutProof: judged.filter((g) => !g.abstained && g.available < g.required).length,
          invalid: judged.filter((g) => g.invalid > 0).length,
        };
      };
      let gained = 0,
        lost = 0;
      for (const c of cases) {
        const before = c.before && grade(split, c.id, c.before).strict;
        const after = c.after && grade(split, c.id, c.after).strict;
        if (before && !after) lost++;
        if (after && !before) gained++;
      }
      return [method, { before: results("before"), after: results("after"), gained, lost }];
    }),
  );
  if (revision.plan.source() !== run.source) throw Error("Changed protocol");
  return { ...about, evaluation };
}
if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await run(process.argv.slice(2), process.env)) + "\n");
  } catch {
    process.stderr.write("Check sealed decisions and quota guard.\n");
    process.exitCode = 1;
  }
}
