// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdirSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { withModel, checkModel } from "../dialogue-bridge.mjs";
import { jsonReply, MODEL, type RunModel, type Guard } from "../dialogue-protocol.mjs";
import { readPrivate, write } from "../dialogue-run.mjs";
import { callerOwns, modeLacks } from "../private-stat.mjs";
import { hash, readOpen, usage, type Episode } from "./records.mjs";
import {
  currentRubric,
  legacyRubric,
  markCheckpoint,
  reviewPackets,
  type Rubric,
} from "./rubric.mjs";
import { activePages, activeTasks, checkpoints, passages } from "./projection.mjs";

const receipt = z.strictObject({
  key: z.string(),
  answer: z.unknown(),
  usage,
  ms: z.number().int().nonnegative(),
  hash: z.string(),
});
type Plan = ReturnType<typeof auditPlan>;

export function auditPlan(
  root: string,
  episodes: readonly Episode[],
  facts: unknown,
  requested?: Rubric,
) {
  const result = readOpen(root, episodes);
  const tests = checkpoints(episodes, facts);
  const legacy = root + "-review";
  const latest = root + "-review-v2";
  // A legacy review remains readable by its original command. Starting a
  // second paid review beside it requires an explicit choice of rubric.
  const rubric =
    requested ?? (existsSync(legacy) && !existsSync(latest) ? legacyRubric : currentRubric);
  const capture = hash([result, facts, MODEL]);
  const binding = rubric === legacyRubric ? capture : hash([rubric, capture]);
  const items = result.steps.map((step, i) => {
    const cut = tests[i]!;
    const entries = passages(step, cut);
    const { coverage, support } = reviewPackets(cut, entries, rubric);
    return { cut, entries, coverage, support };
  });
  const tasks = items
    .flatMap(({ coverage, support }, i) => [
      { id: "meaning-" + i, job: coverage },
      ...support.jobs.map((job, j) => ({ id: "support-" + i + "-" + j, job })),
    ])
    .filter(({ job }) => !job.skip)
    .map(({ id, job }) => ({
      id,
      job,
      key: hash([binding, id, job.prompt, job.input, job.schema]),
    }));
  if (tasks.some((t) => Buffer.byteLength(t.job.input) > 180_000))
    throw Error("Review would exceed packet limit");
  const directory = rubric === legacyRubric ? legacy : latest;
  return { root: directory, rubric, capture, binding, items, tasks, result };
}

function verifyDirectory(root: string) {
  const stat = lstatSync(root);
  if (
    !stat.isDirectory() ||
    !modeLacks(stat, 0o077) ||
    !callerOwns(stat) ||
    realpathSync(root) !== root
  )
    throw Error("Expected a private review directory");
}

function manifest(plan: Plan) {
  const seal = hash([plan.binding, plan.tasks.map((t) => t.key)]);
  return plan.rubric === legacyRubric ? seal : { rubric: plan.rubric, seal };
}

function existing(plan: Plan) {
  verifyDirectory(plan.root);
  const names = new Set(readdirSync(plan.root));
  const consume = (id: string) => {
    if (!names.delete(id)) throw Error("Missing review receipt");
    return readPrivate(join(plan.root, id));
  };
  if (hash(consume("manifest")) !== hash(manifest(plan))) throw Error("Changed review inputs");
  const answers = new Map<string, z.infer<typeof receipt>>();
  for (const t of plan.tasks) {
    if (!names.has(t.id + ".start")) continue;
    if (consume(t.id + ".start") !== t.key) throw Error("Invalid review reservation");
    const saved = receipt.parse(consume(t.id + ".result"));
    const { hash: checksum, ...body } = saved;
    if (saved.key !== t.key || hash(body) !== checksum) throw Error("Invalid review result");
    t.job.parse(saved.answer);
    answers.set(t.id, saved);
  }
  if (names.size) throw Error("Unexpected review artifacts");
  return answers;
}

// Before a paid request, recheck both the capture and previous receipts.
// An interrupted reservation is terminal. Only untouched tasks may start.
export async function submitReview(
  load: () => Plan,
  run: RunModel,
  guard: Guard,
  stop: AbortSignal,
) {
  const plan = load();
  if (plan.result.mode !== "live") throw Error("The pilot is never graded with a live model");
  if (plan.rubric !== currentRubric) throw Error("Legacy review is read-only. Use review-v2.");
  if (!existsSync(plan.root)) {
    mkdirSync(plan.root, { mode: 0o700 });
    write(join(plan.root, "manifest"), manifest(plan));
  }
  const pending = existing(plan);
  const check = () => {
    const fresh = load();
    if (fresh.root !== plan.root || fresh.binding !== plan.binding) throw Error("Changed capture");
  };
  for (const t of plan.tasks) {
    if (pending.has(t.id)) continue;
    stop.throwIfAborted();
    const signal = AbortSignal.any([stop, AbortSignal.timeout(180_000)]);
    const exit = await guard(signal);
    if (exit !== 0) throw Error("Review guard stopped the batch");
    check();
    const previous = existing(plan);
    if (previous.size !== pending.size || previous.has(t.id)) throw Error("Changed review journal");
    signal.throwIfAborted();
    write(join(plan.root, t.id + ".start"), t.key);
    const at = performance.now();
    const reply = await run(t.job.prompt, t.job.input, signal, t.job.schema);
    signal.throwIfAborted();
    const answer = jsonReply(reply.text);
    t.job.parse(answer);
    check();
    if (readPrivate(join(plan.root, t.id + ".start")) !== t.key) throw Error("Changed reservation");
    const row = {
      key: t.key,
      answer,
      usage: usage.parse(reply),
      ms: Math.round(performance.now() - at),
    };
    const item = { ...row, hash: hash(row) };
    write(join(plan.root, t.id + ".result"), item);
    pending.set(t.id, item);
    process.stderr.write(JSON.stringify({ step: t.id, ms: item.ms }) + "\n");
  }
}

export function report(plan: Plan) {
  const rows = existing(plan);
  if (rows.size !== plan.tasks.length) throw Error("Incomplete review");
  const steps = plan.items.map(({ cut, entries, support }, i) => {
    const answers = Object.fromEntries(
      support.jobs.flatMap((job, j) =>
        job.parse(rows.get("support-" + i + "-" + j)?.answer).map((r) => [r.passage, r.status]),
      ),
    );
    return markCheckpoint(
      cut,
      entries,
      rows.get("meaning-" + i)?.answer ?? null,
      answers,
      plan.rubric,
    );
  });
  const all = steps.flatMap((s) => s.facts);
  const evaluate = (facts: typeof all) => ({
    targets: facts.length,
    covered: facts.filter((f) => f.status === "covered").length,
    partial: facts.filter((f) => f.status === "partial").length,
    missing: facts.filter((f) => f.status === "missing").length,
    contradicted: facts.filter((f) => f.status === "contradicted").length,
    located: facts.filter((f) => f.located).length,
    current: facts.filter((f) => f.current).length,
    grounded: facts.filter((f) => f.grounded).length,
    referenced: facts.filter((f) => f.referenced).length,
    proof: facts.filter((f) => f.proof).length,
  });
  const changes = transitions(
    steps.flatMap((s, i) =>
      s.facts.map((f, j) => {
        const cut = plan.items[i]!.cut;
        const target = cut.facts[j]!;
        return {
          id: f.id,
          proof: f.proof,
          version: hash([target, target.keys.map((k) => cut.originals.get(k))]),
        };
      }),
    ),
  );
  return {
    format: plan.rubric === legacyRubric ? 1 : 2,
    rubric: plan.rubric,
    mode: plan.result.mode,
    capture: plan.capture,
    implementation: plan.result.implementation,
    total: evaluate(all),
    changes,
    facets: Object.fromEntries(
      [...new Set(all.map((f) => f.facet))].map((kind) => [
        kind,
        evaluate(all.filter((f) => f.facet === kind)),
      ]),
    ),
    writer: work(plan),
    judge: spend([...rows.values()]),
    steps,
  };
}

// A changed answer key, source or required placement is a new test.
// A first pass after an initial miss is acquisition, never recovery.
export function transitions(rows: { id: string; proof: boolean; version: string }[]) {
  const last = new Map<string, { version: string; success: boolean; ever: boolean }>();
  const counts = {
    initial: 0,
    initialPassed: 0,
    retained: 0,
    lost: 0,
    acquired: 0,
    recovered: 0,
    stillMissing: 0,
    revised: 0,
    revisedPassed: 0,
  };
  for (const { id, version, proof } of rows) {
    const before = last.get(id);
    if (!before) {
      counts.initial++;
      if (proof) counts.initialPassed++;
    } else if (before.version !== version) {
      counts.revised++;
      if (proof) counts.revisedPassed++;
    } else if (before.success) {
      if (proof) counts.retained++;
      else counts.lost++;
    } else if (!proof) counts.stillMissing++;
    else if (before.ever) counts.recovered++;
    else counts.acquired++;
    last.set(id, {
      version,
      success: proof,
      ever: proof || (before?.version === version && before.ever),
    });
  }
  return counts;
}

function spend(rows: { usage: z.infer<typeof usage>; ms: number }[]) {
  return {
    calls: rows.length,
    ms: rows.reduce((a, b) => a + b.ms, 0),
    input: rows.reduce((a, b) => a + b.usage.inputTokens, 0),
    cached: rows.reduce((a, b) => a + b.usage.cachedTokens, 0),
    output: rows.reduce((a, b) => a + b.usage.outputTokens, 0),
  };
}

// readOpen checks the tool names in order within each run. Results from
// different runs can interleave. Charge an error to the request that made
// it, excluding any later recovery or repeated history on other calls.
export function decisionCost(
  runs: Plan["result"]["steps"][number]["runs"],
  turns: Plan["result"]["turns"],
) {
  const labels = { use: 0, unchanged: 0, wait: 0, unrelated: 0, omitted: 0 };
  let openSearches = 0;
  let emptySearches = 0;
  const refused = [];
  const repeated = [];
  for (const run of runs) {
    const calls = turns.filter((t) => t.runId === run.id && t.tool !== null);
    const seen = new Set<string>();
    for (const [index, { tool, args, result }] of run.tools.entries()) {
      const call = calls[index];
      if (!call || call.tool !== tool) throw Error("Missing decision receipt");
      if (result?.kind === "error") {
        refused.push(call);
        // Identical payload and code in one attempt, not semantic similarity.
        const key = hash([tool, args, result.code]);
        if (seen.has(key)) repeated.push(call);
        seen.add(key);
        if (!result.completedPrefixLength) continue;
      } else if (result?.kind !== "structured") continue;
      if (tool === "knowledge_discovery_complete") {
        const group =
          z
            .array(z.object({ review: z.string() }))
            .max(3)
            .optional()
            .parse(args.additionalReviews) ?? [];
        const count =
          result.kind === "error"
            ? z.number().int().positive().max(group.length).parse(result.completedPrefixLength)
            : group.length + 1;
        for (const { review: value } of [args, ...group].slice(0, count)) {
          if (value === "use" || value === "unchanged" || value === "wait" || value === "unrelated")
            labels[value]++;
          else labels.omitted++;
        }
      }
      if (result.kind === "structured" && tool === "open_loop_search") {
        openSearches++;
        const { loops, retired } = result.data ?? {};
        if (Array.isArray(loops) && !loops.length && Array.isArray(retired) && !retired.length)
          emptySearches++;
      }
    }
  }
  return {
    labels,
    openSearches,
    emptySearches,
    refused: spend(refused),
    repeated: spend(repeated),
  };
}

/** Count actual exposure, including closing turns. Historical captures can
 * lack component counts, so keep the number of measured prompts explicit. */
export function promptCost(
  turns: Pick<
    ReturnType<typeof readOpen>["turns"][number],
    "promptBytes" | "menu" | "definitionBytes" | "toolBytes" | "historyBytes" | "systemBytes"
  >[],
) {
  const byTool = new Map<string, number>();
  let prompts = 0,
    bytes = 0,
    definitions = 0,
    history = 0,
    instructions = 0,
    menus = 0;
  for (const t of turns) {
    if (t.historyBytes === undefined || t.systemBytes === undefined || t.toolBytes === undefined)
      continue;
    prompts++;
    bytes += t.promptBytes;
    history += t.historyBytes;
    instructions += t.systemBytes;
    definitions += t.toolBytes;
    if (!t.menu || !t.definitionBytes) continue;
    menus++;
    for (const [i, name] of t.menu.entries())
      byTool.set(name, (byTool.get(name) ?? 0) + t.definitionBytes[i]!);
  }
  return {
    prompts,
    bytes,
    history,
    instructions,
    definitions,
    menus,
    byTool: Object.fromEntries([...byTool].sort((a, b) => b[1] - a[1])),
  };
}

export function work({ result, tasks, rubric }: Pick<Plan, "result" | "tasks" | "rubric">) {
  return {
    ...spend(result.drafts ?? result.turns),
    ...(result.drafts
      ? {
          policy: result.policy,
          controllerTurns: result.turns.length,
          installed: result.drafts.filter((d) => d.installed).length,
          draftBytes: result.drafts.reduce((n, d) => n + d.promptBytes, 0),
        }
      : {}),
    context: promptCost(result.turns),
    rubric,
    reviewsPlanned: tasks.length,
    steps: result.steps.map((s, i) => {
      const pages = activePages(s);
      const active = new Map(s.documents.filter((d) => !d.removed).map((d) => [d.id, d.version]));
      const coverage = s.coverage.filter(
        (r) => active.get(String(r.subject_id)) === r.input_revision,
      );
      const byPhase = (phase: string) => {
        const records = coverage.filter((r) => r.phase === phase);
        return Object.fromEntries(
          Array.from(new Set(records.map((r) => String(r.status))))
            .sort()
            .map((status) => [
              status,
              new Set(records.filter((r) => r.status === status).map((r) => r.subject_id)).size,
            ]),
        );
      };
      const tools = s.runs.flatMap((r) => r.tools);
      return {
        at: s.at,
        runs: s.runs.length,
        nonCompletions: s.runs.filter((r) => r.status !== "completed").length,
        ...(result.drafts ? { draft: result.drafts[i] } : {}),
        calls: result.drafts ? 1 : result.turns.filter((t) => t.episode === i).length,
        tools: tools.length,
        decisions: decisionCost(
          s.runs,
          result.turns.filter((t) => t.episode === i),
        ),
        errors: tools.filter((t) => t.result?.kind === "error").length,
        documents: s.documents.filter((d) => !d.removed).length,
        pages: pages.length,
        withdrawn: s.pages.length - pages.length,
        claims: pages.reduce((n, p) => n + p.claims.length, 0),
        stale: pages.filter((p) => p.validity !== "current").length,
        bytes: pages.reduce((n, p) => n + Buffer.byteLength(p.markdown), 0),
        loops: activeTasks(s).length,
        observations: s.observations.length,
        briefs: s.briefs.length,
        interpretation: byPhase("interpretation"),
        organization: byPhase("organization"),
      };
    }),
  };
}

export async function liveReview(load: () => Plan, guard: string) {
  if (
    !guard ||
    !guard.startsWith("/") ||
    process.env.CI ||
    process.env.VITEST ||
    process.env.NODE_ENV === "test"
  )
    throw Error("Manual review requires a quota guard");
  if (load().rubric !== currentRubric) throw Error("Legacy review is read-only. Use review-v2.");
  await withModel(guard, async (run, check, signal, stamp) => {
    if (!check) throw Error("Missing review guard");
    await submitReview(
      () => {
        const plan = load();
        checkModel(plan.result.catalog ?? "", stamp);
        return plan;
      },
      run,
      check,
      signal,
    );
  });
  return report(load());
}
