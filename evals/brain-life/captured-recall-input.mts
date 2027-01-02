// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Deliberately separate from the live dialogue entry points. Their static
// imports include other suites. Read only bound, first-turn dev receipts.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import { MAX_ROUNDS, MODEL } from "./dialogue-protocol.mjs";
import { callerOwns, modeLacks } from "./private-stat.mjs";
import type { selectPool } from "./gateway.mjs";

export type Split = "dev" | "choices-dev";
export type Original = ReturnType<typeof selectPool>[number];
export type Proof = { id: string; anchor: string }[];
export type Key = { id: string; kind: string; question: string; gold: Proof };
export type Evaluation = {
  wrongOption: string[];
  superseded: string[];
  branches?: Proof[];
};
export type Pool = {
  split: Split;
  rows: Original[];
  probes: Key[];
  // Follow-ups remain part of the manifest. Only openings have an evaluation.
  openings: Map<string, Evaluation>;
};

export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const header = z.strictObject({
  format: z.literal(5),
  protocol: z.literal("owner-delivery-v1"),
  capture: hex,
  runId: z.uuidv4(),
  mode: z.literal("live"),
  model: z.literal(MODEL),
  maxRounds: z.literal(MAX_ROUNDS),
  split: z.enum(["dev", "choices-dev"]),
  pool: hex,
  questions: hex,
  ids: z
    .array(z.string().regex(/^[a-z0-9]+$/))
    .min(1)
    .max(100),
});
const request = z.strictObject({
  question: z.string().min(1).max(640),
  subjects: z.array(z.string().min(1).max(160)).max(2).optional(),
  survey: z.boolean().optional(),
  includeLeads: z.boolean().optional(),
  limit: z.number().int().min(1).max(8).optional(),
  alreadyRead: z.array(z.string()).max(0).optional(),
});
const selection = z.object({
  hits: z.array(z.string()),
  reads: z.array(z.object({ id: z.string(), body: z.string() })),
});
const result = z.object({
  id: z.string(),
  mode: z.literal("live"),
  kind: z.string(),
  question: z.string(),
  failure: z.string().optional(),
  previous: z.never().optional(),
  rounds: z
    .array(
      z.object({
        number: z.number(),
        started: z.boolean(),
        guardExit: z.number().nullable().optional(),
        outcome: z.string().optional(),
      }),
    )
    .max(MAX_ROUNDS),
  trace: z
    .object({
      steps: z.array(
        selection.extend({ tool: z.string(), args: z.unknown(), errors: z.array(z.string()) }),
      ),
    })
    .optional(),
});
export type Call = { id: string; at: string; args: z.infer<typeof request> };
export type Selection = z.infer<typeof selection>;

function privatePath(path: string, directory = false) {
  const stat = lstatSync(path);
  const repo = resolve(import.meta.dirname, "../..");
  if (
    !isAbsolute(path) ||
    realpathSync(path) !== path ||
    path === repo ||
    path.startsWith(repo + sep) ||
    !callerOwns(stat) ||
    !modeLacks(stat, 0o077) ||
    (directory
      ? !stat.isDirectory()
      : !stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
  )
    throw Error("Expected private scratch outside the checkout");
}

export function privateJson(path: string): unknown {
  privatePath(path);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw Error("Unreadable private file");
  }
}

export function readOpenings(root: string, data: Pool) {
  privatePath(root, true);
  const load = (name: string) => privateJson(join(root, name + ".json"));
  const manifest = load("dialogue");
  const parsed = header.safeParse(manifest);
  if (
    !parsed.success ||
    parsed.data.split !== data.split ||
    parsed.data.pool !== digest(data.rows) ||
    parsed.data.questions !== digest(data.probes) ||
    digest(parsed.data.ids) !== digest(data.probes.map((p) => p.id)) ||
    new Set(parsed.data.ids).size !== data.probes.length
  )
    throw Error("Unmatched development capture");
  const run = digest(manifest);
  const rows = new Map(data.rows.map((r) => [r.id, r.content]));
  if (rows.size !== data.rows.length) throw Error("Duplicate original");
  const skipped: { id: string; reason: string }[] = [];
  const openings = [];
  for (const key of data.probes) {
    const { id } = key;
    const evaluation = data.openings.get(id);
    if (!evaluation) {
      if (data.split !== "choices-dev" || !/^c\d\d[ab]2$/.test(id)) throw Error("Missing opening");
      skipped.push({ id, reason: "follow-up" });
      continue;
    }
    for (const proof of [key.gold, ...(evaluation.branches ?? [])])
      if (proof.some((p) => !p.anchor || !rows.get(p.id)?.includes(p.anchor)))
        throw Error("Missing development evidence");
    const marker = z
      .object({ id: z.literal(id), round: z.literal(1), run: z.literal(run), at: z.iso.datetime() })
      .safeParse(load(id + ".attempt"));
    const { hash, ...body } = z.record(z.string(), z.unknown()).parse(load(id + ".result"));
    const receipt = result.safeParse(body);
    if (
      !marker.success ||
      hash !== digest([manifest, body]) ||
      !receipt.success ||
      receipt.data.id !== id ||
      receipt.data.kind !== key.kind ||
      receipt.data.question !== key.question
    )
      throw Error("Changed or foreign receipt " + id);
    const { rounds, trace, failure } = receipt.data;
    if (!trace && failure) {
      skipped.push({ id, reason: "failed" });
      continue;
    }
    if (!trace || failure) throw Error("Invalid terminal state " + id);
    const first = trace.steps[0];
    if (first?.tool !== "knowledge_recall") {
      skipped.push({ id, reason: "other-opening" });
      continue;
    }
    if (first.errors.length) {
      skipped.push({ id, reason: "tool-error" });
      continue;
    }
    const round = rounds[0];
    const validated = request.safeParse(first.args);
    if (
      !round?.started ||
      round.number !== 1 ||
      round.guardExit !== 0 ||
      round.outcome !== first.tool ||
      !validated.success
    )
      throw Error("Unsupported opening " + id);
    // Preserve the exact recorded object, including omitted options.
    const args = first.args as Call["args"];
    const { hits, reads } = first;
    const ids = [...hits, ...reads.map((r) => r.id)];
    if (
      (args.survey && reads.length > 0) ||
      hits.length > (args.survey ? 24 : args.includeLeads ? 8 : 0) ||
      reads.length > (args.limit ?? 6) ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !rows.has(id)) ||
      reads.some((r) => !rows.get(r.id)?.includes(r.body))
    )
      throw Error("Invalid delivered selection " + id);
    openings.push({
      call: { id, at: marker.data.at, args },
      key,
      evaluation,
      delivered: { hits, reads },
      hash,
    });
  }
  if (!openings.length || run !== digest(load("dialogue"))) throw Error("No stable opening set");
  return {
    split: data.split,
    rows: data.rows,
    openings,
    skipped,
    input: digest([run, openings.map((o) => [o.call, o.hash, o.evaluation]), skipped]),
  };
}
export type Capture = ReturnType<typeof readOpenings>;
