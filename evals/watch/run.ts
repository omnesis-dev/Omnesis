// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { parseArgs } from "node:util";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import { world as original } from "./world.js";
import { buildChallenge, stories } from "./challenge.js";
import { inferenceProfile } from "./models.js";
import { startInference } from "./inference.js";
import { replay, type Frozen } from "./replay.js";
import { embedder } from "./gateway.js";
import { breakdown, markdown } from "./report.js";
import type { Result } from "./score.js";

const str = { type: "string" } as const;
const flag = { type: "boolean" } as const;
async function main() {
  const { values: v } = parseArgs({
    options: {
      compare: str,
      reuse: str,
      only: str,
      tag: str,
      suite: str,
      density: str,
      "batch-size": str,
      mode: str,
      compiler: str,
      judge: str,
      budget: str,
      samples: str,
      cassette: str,
      definitions: str,
      variants: flag,
      "base-only": flag,
      generate: flag,
      "no-compiler-tools": flag,
      paraphrases: flag,
      prices: str,
      list: flag,
    },
  });
  const mode = z.enum(["live", "compiler", "judge", "replay"]).parse(v.mode ?? "live");
  const suite = z.enum(["full", "smoke", "hard", "frontier", "challenge"]).parse(v.suite ?? "full");
  const legacy = suite === "full" || suite === "smoke";
  const density = z.enum(["focused", "daily", "scale"]).parse(v.density ?? "focused");
  const batchSize = z.coerce
    .number()
    .int()
    .min(1)
    .max(45)
    .parse(v["batch-size"] ?? 45);
  if (legacy && (v.density || v["batch-size"]))
    throw new Error("Density and batch size require a challenge suite");
  if (v.variants && v["base-only"]) throw new Error("Choose either --variants or --base-only");
  const variants = !!v.variants || (!legacy && !v["base-only"]);
  const pool = stories.filter(
    (s) =>
      (suite === "challenge" || !!s.frontier === (suite === "frontier")) &&
      (!v.only || s.id === v.only) &&
      (!v.tag || s.tags.includes(v.tag)),
  );
  const dataset = legacy
    ? undefined
    : buildChallenge(pool, v.list ? "focused" : density, batchSize);
  const world = dataset?.world ?? original;
  const cases = world.cases
    .filter(
      (c) =>
        (!v.only || v.only === c.id) &&
        (!v.tag || c.tags.includes(v.tag)) &&
        (suite !== "smoke" || c.tags.includes("smoke")),
    )
    .flatMap((c) => [
      { ...c, family: c.id },
      ...(v.paraphrases ? (c.paraphrases ?? []) : []).map((request, i) => ({
        ...c,
        family: c.id,
        request,
        id: c.id + "-" + (i + 1),
      })),
    ]);
  if (!cases.length) throw new Error("No matching WatchBench requests");
  if (v.list) {
    for (const c of cases) process.stdout.write(c.id + "  " + c.request + "\n");
    return;
  }
  if ((mode === "replay") !== !!v.cassette || (mode === "judge") !== !!v.definitions)
    throw new Error("Provide --cassette for replay or --definitions for judge mode only");
  const frozen = v.definitions
    ? z
        .record(z.string(), z.object({ watch: z.object({}).passthrough() }).passthrough())
        .parse(JSON.parse(readFileSync(v.definitions, "utf8")))
    : undefined;
  const samples = z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .parse(v.samples ?? 1);
  const dir = resolve("evals/watch/runs", new Date().toISOString().replaceAll(":", "-"));
  const compiler = v.compiler ?? "claude-opus-5-5",
    judge = v.judge ?? compiler;
  const budgetUsd = z.coerce
    .number()
    .finite()
    .positive()
    .parse(v.budget ?? 25);
  const price = z.number().finite().nonnegative();
  const prices = v.prices
    ? z.object({ input: price, cached: price, output: price }).parse(JSON.parse(v.prices))
    : undefined;
  const rows: Result[] = [];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const save = (name: string, data: unknown) =>
    writeFileSync(join(dir, name + ".json"), JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  const groups = dataset?.groups ?? [world];
  const digest = createHash("sha256").update(JSON.stringify(world));
  if (dataset)
    digest.update(JSON.stringify(dataset.manifest)).update(JSON.stringify(dataset.ambient));
  const compilerTools = !v["no-compiler-tools"];
  const meta = {
    compilerTools,
    suite,
    density,
    batchSize,
    mode,
    compiler,
    judge,
    profile: inferenceProfile(process.env.WATCHBENCH_BASE_URL),
    embedder,
    budgetUsd,
    prices,
    samples,
    requests: cases.map((c) => c.id),
    variants,
    groups: dataset?.manifest,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    dirty: !!execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(),
    dataset: digest.digest("hex"),
  };
  if (v.reuse) {
    if (mode !== "live") throw new Error("--reuse requires live mode");
    const previous = z
      .object({
        mode: z.literal("live"),
        compiler: z.literal(compiler),
        judge: z.literal(judge),
        profile: z.literal(meta.profile),
        compilerTools: z.literal(compilerTools),
        dataset: z.literal(meta.dataset),
        variants: z.literal(variants),
        samples: z.literal(samples),
        requests: z.array(z.string()),
      })
      .parse(JSON.parse(readFileSync(join(v.reuse, "config.json"), "utf8")));
    if (JSON.stringify(previous.requests) !== JSON.stringify(meta.requests))
      throw new Error("Different requests in prior run");
  }
  const comparison = new Map<string, boolean>();
  if (v.compare) {
    const read = (name: string): unknown =>
      JSON.parse(readFileSync(join(v.compare!, name + ".json"), "utf8"));
    z.object({ dataset: z.literal(meta.dataset) }).parse(read("config"));
    for (const r of z
      .array(
        z.object({ sample: z.number(), variant: z.string(), id: z.string(), pass: z.boolean() }),
      )
      .parse(read("results")))
      comparison.set(r.sample + "-" + r.variant + "/" + r.id, r.pass);
  }
  save("config", meta);
  save("world", world);
  if (dataset) save("ledger", dataset.ledger);
  if (dataset?.ambient.length) save("background", dataset.ambient);
  process.stdout.write("WatchBench " + dir + "\n");
  if (v.generate) return;
  const bridge = await startInference({
    mode,
    compiler,
    judge,
    budgetUsd,
    prices,
    compilerTools,
    baseUrl: process.env.WATCHBENCH_BASE_URL,
    reuse: v.reuse ? join(v.reuse, "answers.jsonl") : undefined,
    cassette: v.cassette ?? join(dir, "answers.jsonl"),
  });
  delete process.env.WATCHBENCH_API_KEY;
  try {
    for (let sample = 1; sample <= samples; sample++) {
      const definitions: Frozen = {};
      for (const group of groups) {
        const members = cases.filter((c) => group.cases.some((m) => m.id === c.family));
        for (const variant of ["base", ...(variants ? Object.keys(group.variants ?? {}) : [])]) {
          const selected = members.filter((c) => variant === "base" || c.variants?.[variant]);
          if (!selected.length) continue;
          const prefix = sample + "-" + variant;
          mkdirSync(join(dir, prefix), { recursive: true });
          const result = await replay({
            world: group,
            cases: selected,
            variant,
            sample,
            url: bridge.url,
            compilerTools,
            frozen: variant === "base" ? frozen : definitions,
            save: (name, data) =>
              save(
                join(
                  prefix,
                  name === "steps" && groups.length > 1 ? name + "-" + members[0].id : name,
                ),
                name === "definitions" ? { ...(definitions as object), ...(data as object) } : data,
              ),
          });
          if (variant === "base") Object.assign(definitions, result.definitions);
          rows.push(...result.rows);
          save("results", rows);
          save("calls", bridge.calls);
          if (bridge.calls.some((c) => c.error === "compiler tool mismatch"))
            throw new Error(
              "Unexpected compiler tools. Check gateway agent assignment and --no-compiler-tools.",
            );
          if (bridge.calls.some((c) => c.error === "budget exhausted"))
            throw new Error("Budget exhausted");
        }
      }
    }
  } finally {
    await bridge.close();
    save("calls", bridge.calls);
  }
  const calls = bridge.calls;
  const report = { ...meta, ...breakdown(rows, calls) };
  writeFileSync(join(dir, "report.md"), markdown(rows, report, comparison));
  save("report", report);
  process.stdout.write(
    JSON.stringify(
      {
        ...report.overall,
        calls: report.calls,
        errors: report.errors,
        estimatedUsd: report.estimatedUsd,
      },
      null,
      2,
    ) + "\n",
  );
  if (report.errors) process.exitCode = 2;
  else if (rows.some((r) => !r.pass)) process.exitCode = 1;
}
main().catch((e) => {
  process.stderr.write(String(e?.stack ?? e) + "\n");
  process.exitCode = 2;
});
