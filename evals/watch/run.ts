// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { parseArgs } from "node:util";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import { world } from "./world.js";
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
      only: str,
      tag: str,
      suite: str,
      mode: str,
      compiler: str,
      judge: str,
      budget: str,
      samples: str,
      cassette: str,
      definitions: str,
      variants: flag,
      paraphrases: flag,
      prices: str,
      list: flag,
    },
  });
  const mode = z.enum(["live", "compiler", "judge", "replay"]).parse(v.mode ?? "live");
  const suite = z.enum(["full", "smoke"]).parse(v.suite ?? "full");
  const cases = world.cases
    .filter(
      (c) =>
        (!v.only || v.only === c.id) &&
        (!v.tag || c.tags.includes(v.tag)) &&
        (suite === "full" || c.tags.includes("smoke")),
    )
    .flatMap((c) => [
      c,
      ...(v.paraphrases ? (c.paraphrases ?? []) : []).map((request, i) => ({
        ...c,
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
  const meta = {
    mode,
    compiler,
    judge,
    embedder,
    budgetUsd,
    prices,
    samples,
    requests: cases.map((c) => c.id),
    variants: !!v.variants,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    dirty: !!execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(),
    dataset: createHash("sha256").update(JSON.stringify(world)).digest("hex"),
  };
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
  process.stdout.write("WatchBench " + dir + "\n");
  const bridge = await startInference({
    mode,
    compiler,
    judge,
    budgetUsd,
    prices,
    baseUrl: process.env.WATCHBENCH_BASE_URL,
    cassette: v.cassette ?? join(dir, "answers.jsonl"),
  });
  delete process.env.WATCHBENCH_API_KEY;
  try {
    for (let sample = 1; sample <= samples; sample++) {
      let definitions: Frozen | undefined = frozen;
      for (const variant of ["base", ...(v.variants ? Object.keys(world.variants ?? {}) : [])]) {
        const selected = cases.filter((c) => variant === "base" || c.variants?.[variant]);
        if (!selected.length) continue;
        const prefix = sample + "-" + variant;
        mkdirSync(join(dir, prefix));
        const result = await replay({
          world,
          cases: selected,
          variant,
          sample,
          url: bridge.url,
          frozen: definitions,
          save: (name, data) => save(join(prefix, name), data),
        });
        if (variant === "base") definitions = result.definitions;
        rows.push(...result.rows);
        save("results", rows);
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
