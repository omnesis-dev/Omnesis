// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { candidate } from "../awareness/arrival-candidate.mjs";
import { ledger } from "../choice-calibration/ledger.mjs";
import { checkModel, modelStamp, withModel } from "../dialogue-bridge.mjs";
import { MODEL } from "../dialogue-protocol.mjs";
import { exclusive, freezeGuard } from "../qualification-custody.mjs";
import { bank } from "./histories.mjs";
import { budget, exchange, type Trial } from "./chat-gateway.mjs";
import { digest, expected } from "./chat-score.mjs";

export function trials() {
  return bank().flatMap((episode, i) => {
    expected(episode, false);
    expected(episode, true);
    const arms = i % 2 ? [true, false] : [false, true];
    return arms.flatMap((revision) =>
      (i % 2 === Number(revision) ? [false, true] : [true, false]).map((warm) => ({
        episode,
        warm,
        revision,
      })),
    );
  });
}
const label = (t: Trial) =>
  (t.revision ? "revision" : "independent") + "-" + (t.warm ? "warm" : "fresh");

export function command(argv: string[], env: NodeJS.ProcessEnv) {
  const [mode, root, arg, count = "1"] = argv;
  if (!root || !isAbsolute(root) || env.CI || env.VITEST || env.NODE_ENV === "test")
    throw Error("Manual run only");
  const valid = (s: string) => /^[1-9]\d{0,2}$/u.test(s);
  if (mode === "dry" && argv.length <= 3 && valid(arg ?? "1") && Number(arg ?? 1) <= bank().length)
    return { mode, root, n: 4 * Number(arg ?? 1) } as const;
  if (mode === "report" && argv.length === 2) return { mode, root } as const;
  if (
    mode === "live" &&
    arg &&
    isAbsolute(arg) &&
    argv.length <= 4 &&
    valid(count) &&
    Number(count) <= trials().length
  )
    return { mode, root, n: Number(count), guard: arg } as const;
  throw Error("Invalid companion command");
}

function candidateId() {
  const files = [
    "chat",
    "chat-score",
    "chat-gateway",
    "histories",
    "../awareness/arrival-candidate",
    "../awareness/return-score",
    "../awareness/annotation-errors",
    "../choice-calibration/ledger",
    "../choice-calibration/evidence",
    "../dialogue-bridge",
    "../dialogue-gateway",
    "../dialogue-trace",
    "../dialogue-run",
    "../dialogue-documents",
    "../dialogue-protocol",
    "../reader-ready",
    "../rehearsal-search",
    "../open/transfer-roster",
    "../qualification-custody",
    "../gateway",
    "../luna",
  ].map((f) => f + ".mts");
  return digest([
    "repeat-search-v1",
    MODEL,
    candidate(),
    [...files, "histories.json", "../../watch/codex.ts", "../../../package-lock.json"].map((f) => [
      f,
      digest(readFileSync(new URL(f, import.meta.url), "utf8")),
    ]),
  ]);
}

const count = z.number().int().nonnegative();
const flag = z.boolean();
const fields = {
  exact: flag,
  direct: flag,
  usual: flag,
  noSearch: flag,
  noTools: flag,
  firstCovered: flag,
  pairRead: flag,
  quoted: flag,
  anchored: flag,
  sourceQuoted: flag,
  cleanPair: flag,
  target: flag,
  contrary: flag,
  value: flag,
  otherOnly: flag,
  mixed: flag,
  previousFirst: flag,
  previousQuoted: flag,
  grounded: flag,
  oneLookup: flag,
  tools: count,
  lookups: count,
  reads: count,
  annotations: count,
  errors: count,
  bytes: count,
  requests: count,
  chatMs: count,
};
const counters = Object.keys(fields) as (keyof typeof fields)[];
const digestField = z
  .string()
  .regex(/^[a-f0-9]{64}$/u)
  .nullable();
const metricsSchema = z.strictObject({
  ...fields,
  prior: z.enum(["none", "complete", "fallback", "second"]),
  fallback: flag,
  first: z.string(),
  signature: digestField,
  firstSearch: z.string().nullable(),
  searchSignature: digestField,
  query: digestField,
});
const usage = {
  input: count,
  cached: count,
  output: count,
  calls: z.number().int().min(1).max(budget),
};
const result = z
  .union([
    z.strictObject({ ...usage, metrics: metricsSchema }),
    z.strictObject({ ...usage, failure: z.string() }),
  ])
  .refine((r) => r.cached <= r.input && ("failure" in r || r.metrics.requests === r.calls));
type Result = z.infer<typeof result>;
const empty = () => ({ input: 0, cached: 0, output: 0, calls: 0 });

// Denominators include reserved and interrupted chats. Token totals include
// only received usage. A missing receipt never counts as zero-cost success.
export function report(roster: Trial[], entries: (Result | undefined)[]) {
  const completed = (i: number) => {
    const e = entries[i];
    return e && "metrics" in e ? e.metrics : undefined;
  };
  const cells = roster.map((r, i) => ({
    id: r.episode.id,
    arm: label(r),
    started: i < entries.length,
    metrics: completed(i),
    cost: entries[i],
  }));
  const totals = (arm: string) => {
    const members = cells.filter((c) => c.arm === arm);
    const visits = members.flatMap((c) => (c.metrics ? [c.metrics] : []));
    const count = (field: "first" | "firstSearch" | "prior") => {
      const values = visits.map((v) => v[field] ?? "none");
      return Object.fromEntries(
        [...new Set(values)].map((k) => [k, values.filter((s) => s === k).length]),
      );
    };
    const tokens = empty();
    for (const { cost } of members)
      if (cost) {
        tokens.input += cost.input;
        tokens.cached += cost.cached;
        tokens.output += cost.output;
        tokens.calls += cost.calls;
      }
    return {
      assigned: members.length,
      started: members.filter((m) => m.started).length,
      finished: visits.length,
      interrupted: members.filter((m) => m.started && !m.cost).length,
      failed: members.filter((m) => m.cost && "failure" in m.cost).length,
      prior: count("prior"),
      first: count("first"),
      firstSearch: count("firstSearch"),
      ...Object.fromEntries(counters.map((k) => [k, visits.reduce((n, v) => n + Number(v[k]), 0)])),
      tokens,
    };
  };
  const paired = (change: string) => {
    const samples = cells.flatMap(({ arm, id, metrics: a }) => {
      if (!a || arm !== change + "-fresh") return [];
      const b = cells.find((c) => c.arm === change + "-warm" && c.id === id)?.metrics;
      return b ? [{ a, b }] : [];
    });
    const same = samples.filter(
      ({ a, b }) => a.searchSignature !== null && a.searchSignature === b.searchSignature,
    );
    const diff = (rows: typeof samples) => ({
      pairs: rows.length,
      firstGains: rows.filter(({ a, b }) => !a.firstCovered && b.firstCovered).length,
      firstLosses: rows.filter(({ a, b }) => a.firstCovered && !b.firstCovered).length,
      groundedGains: rows.filter(({ a, b }) => !a.grounded && b.grounded).length,
      groundedLosses: rows.filter(({ a, b }) => a.grounded && !b.grounded).length,
      savedLookups: rows.reduce((n, { a, b }) => n + a.lookups - b.lookups, 0),
    });
    return {
      ...diff(samples),
      sameFirstAction: samples.filter(
        ({ a, b }) => a.first === b.first && a.signature === b.signature,
      ).length,
      sameRecallText: samples.filter(({ a, b }) => a.query !== null && a.query === b.query).length,
      sameFirstLookup: diff(same),
      warmRecoveryAndMatchingRequest: samples.filter(({ b }) => b.prior === "second" && b.direct)
        .length,
    };
  };
  return {
    started: entries.length,
    pending: roster.length - entries.length,
    arms: Object.fromEntries([...new Set(roster.map(label))].map((arm) => [arm, totals(arm)])),
    pairs: { independent: paired("independent"), revision: paired("revision") },
  };
}

async function main() {
  const config = command(process.argv.slice(2), process.env),
    { root, mode } = config;
  const roster = trials(),
    source = candidateId();
  return exclusive(root, mode === "dry", async (location) => {
    const log = ledger(root);
    const planId = digest([source, location, roster.map((t) => [t.episode.id, label(t)])]);
    const tickets = roster.map((_, i) => digest([planId, i]));
    const validate = () => {
      log.unchanged();
      if (candidateId() !== source) throw Error("Changed study");
    };
    const state = () => {
      const plan = z.object({ id: z.literal(planId), rehearsal: z.unknown() }).parse(log.plan());
      const pin = log.read("g", [planId], (d) =>
        z
          .string()
          .regex(/^[a-f0-9]{64}$/u)
          .parse(d),
      );
      const entries = log.read("c", tickets, (d) => result.parse(d));
      if ((pin.length || entries.length) && !pin[0]) throw Error("Lost guard receipt");
      log.checked();
      return { guard: pin[0], entries, rehearsal: plan.rehearsal };
    };
    if (mode === "dry") {
      // Start the transport rehearsal with a known two-search example.
      // The paid comparison always uses the complete, unrotated roster.
      const samples = [...roster]
          .sort((a, b) => Number(b.episode.id === "quarry") - Number(a.episode.id === "quarry"))
          .slice(0, config.n),
        results: Result[] = [];
      await withModel(undefined, async (_run, _guard, stop) => {
        for (const trial of samples) {
          let phase = "start";
          const id = trial.episode.id + "-" + label(trial);
          process.stderr.write("[script] " + id + "\n");
          const metrics = await exchange(trial, stop, (p) => {
            phase = p;
          }).catch(() => {
            throw Error("Stopped at " + id + "/" + phase);
          });
          results.push({ ...empty(), metrics: metricsSchema.parse(metrics) });
        }
      });
      validate();
      const rehearsal = {
        stories: [...new Set(samples.map((t) => t.episode.id))],
        ...report(samples, results),
      };
      log.pin({ id: planId, rehearsal });
      return { source, rehearsal };
    }
    const before = state();
    if (mode === "report")
      return { source, rehearsal: before.rehearsal, ...report(roster, before.entries) };
    const first = before.entries.length;
    if (first === roster.length) return { source, ...report(roster, before.entries) };
    const stamp = await modelStamp();
    const pin = () =>
      digest([stamp, freezeGuard({ stage: "live", root, candidate: source, guard: config.guard })]);
    const guard = pin();
    if (!before.guard) {
      const job = log.job("g", 0, planId);
      job.start();
      job.finish(guard);
    } else if (before.guard !== guard) throw Error("Changed guard");
    await withModel(config.guard, async (run, check, stop, actual) => {
      if (!check) throw Error("Missing quota guard");
      checkModel(stamp, actual);
      for (let i = first; i < Math.min(first + config.n, roster.length); i++) {
        stop.throwIfAborted();
        const trial = roster[i]!,
          job = log.job("c", i, tickets[i]!);
        const id = trial.episode.id + "-" + label(trial);
        process.stderr.write("[chat] " + (i + 1) + "/" + roster.length + " " + id + "\n");
        let phase = "start",
          admitted = false;
        const cost = empty();
        try {
          const metrics = await exchange(
            trial,
            stop,
            (p) => {
              phase = p;
            },
            {
              check: async (signal) => {
                validate();
                if (pin() !== guard) throw Error("Changed quota guard");
                const code = await check(signal);
                admitted = code === 0;
                return code;
              },
              reserve: (n) => {
                if (!admitted || n !== cost.calls + 1 || n > budget || pin() !== guard)
                  throw Error("Missing admission");
                stop.throwIfAborted();
                admitted = false;
                log.unchanged();
                job.start();
                cost.calls++;
              },
              run: async (...args) => {
                const result = await run(...args);
                cost.input += result.inputTokens + result.cachedTokens;
                cost.cached += result.cachedTokens;
                cost.output += result.outputTokens;
                return result;
              },
            },
          );
          validate();
          if (metrics.requests !== cost.calls) throw Error("Mismatched cost");
          job.finish(result.parse({ ...cost, metrics }));
        } catch {
          if (job.started) job.finish({ ...cost, failure: phase });
          throw Error("Stopped at " + id + "/" + phase);
        }
      }
    });
    return { source, ...report(roster, state().entries) };
  });
}

if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await main(), null, 2) + "\n");
  } catch (e) {
    const safe = e instanceof Error && /^Stopped at [a-z-]+\/[a-z0-9_-]+$/u.test(e.message);
    process.stderr.write(
      (safe ? e.message : "Check the manual command, source, guard and receipts.") +
        " Reserved chats cannot retry.\n",
    );
    process.exitCode = 1;
  }
}
