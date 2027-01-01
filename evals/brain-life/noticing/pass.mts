// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manually authorized study only. Dry runs use only scripted actions. A
// started run cannot be replayed, including after a process interruption.
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { candidate } from "../awareness/arrival-candidate.mjs";
import { ledger } from "../choice-calibration/ledger.mjs";
import { checkModel, modelStamp, withModel } from "../dialogue-bridge.mjs";
import { MODEL } from "../dialogue-protocol.mjs";
import { digest } from "../dialogue-run.mjs";
import { exclusive, freezeGuard } from "../qualification-custody.mjs";
import { scenes } from "./trial.mjs";
import { runNight, limit } from "./outcome.mjs";
import { receipt, score, type Receipt, type Trial } from "./outcome-score.mjs";

export function settings(argv: string[], env: NodeJS.ProcessEnv) {
  const [mode, root, guard, count] = argv;
  if (env.CI || env.VITEST || env.NODE_ENV === "test" || !root || !isAbsolute(root))
    throw Error("Expected manual mode");
  if (argv.length === 2 && (mode === "dry" || mode === "report" || mode === "review"))
    return { mode, root } as const;
  if (
    argv.length === 4 &&
    mode === "live" &&
    guard &&
    isAbsolute(guard) &&
    count &&
    /^[1-9]\d?$/u.test(count) &&
    Number(count) <= 80
  )
    return { mode, root, guard, n: Number(count) } as const;
  throw Error("Invalid command");
}

function sourceId() {
  const files = [
    "pass",
    "outcome",
    "comparison",
    "alternatives",
    "preview",
    "outcome-score",
    "trial",
    "../dialogue-protocol",
    "../dialogue-run",
    "../dialogue-bridge",
    "../choice-calibration/ledger",
    "../choice-calibration/evidence",
    "../qualification-custody",
    "../awareness/arrival-candidate",
    "../gateway",
    "../luna",
  ].map((n) => n + ".mts");
  return digest([
    "noticing-compare-v5",
    MODEL,
    candidate(),
    [
      ...files,
      "practice.json",
      "weeknight.json",
      "supper.json",
      "../../watch/codex.ts",
      "../../../package-lock.json",
    ].map((file) => [file, digest(readFileSync(new URL(file, import.meta.url), "utf8"))]),
  ]);
}

const roster = (name: "weeknight" | "practice" | "supper") =>
  scenes(JSON.parse(readFileSync(new URL(name + ".json", import.meta.url), "utf8")));

function blind(trials: Trial[], rows: (Receipt | undefined)[], tickets: string[]) {
  return rows
    .flatMap((r, i) =>
      (r?.trace?.saved ?? []).map(({ summary, why, citations, quotes }) => ({
        id: digest(tickets[i]),
        records: trials[i]!.scene.records.map(({ hours, title, body }) => ({ hours, title, body })),
        summary,
        why,
        citations,
        quotes,
      })),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function main() {
  const argv = process.argv.slice(2);
  const alternatives = argv[0] === "supper";
  if (alternatives) argv.shift();
  const pilot = argv[0] === "pilot";
  const config = settings(pilot ? argv.slice(1) : argv, process.env);
  const { root, mode } = config;
  const source = sourceId();
  const practice = roster("practice");
  const sample = pilot
    ? [
        ...practice.filter((s) => s.pairs.length === 1).slice(0, 6),
        ...practice.filter((s) => s.pairs.length === 0).slice(0, 4),
      ]
    : roster(alternatives ? "supper" : "weeknight");
  const trials: Trial[] = sample.flatMap((scene, i) =>
    (i % 2 ? [true, false] : [false, true]).map((preview) => ({ scene, preview })),
  );
  if (
    trials.length !== (pilot ? 20 : 96) ||
    trials.some((t) => t.scene.pairs.length > 1) ||
    trials.filter((t) => !t.scene.pairs.length).length !== (pilot ? 8 : 48)
  )
    throw Error("Changed design");
  return exclusive(root, mode === "dry", async (location) => {
    const log = ledger(root);
    const plan = digest([
      source,
      alternatives,
      pilot,
      location,
      trials.map((t) => [t.scene.id, t.preview]),
    ]);
    const tickets = trials.map((_, i) => digest([plan, i]));
    const validate = () => {
      log.unchanged();
      if (sourceId() !== source) throw Error("Changed candidate");
    };
    function read() {
      z.strictObject({ plan: z.literal(plan), scripted: z.literal(62) }).parse(log.plan());
      const pin = log.read("g", [plan], (d) =>
        z
          .string()
          .regex(/^[a-f0-9]{64}$/u)
          .parse(d),
      );
      const rows = log.read("c", tickets, (d) => receipt.parse(d));
      if ((pin.length || rows.length) && !pin[0]) throw Error("Missing guard pin");
      log.checked();
      return { pin: pin[0], rows };
    }
    if (mode === "dry") {
      let scripted = 0;
      for (const scene of roster("practice"))
        for (const preview of [false, true]) {
          const run = await runNight(scene.records, preview, AbortSignal.timeout(20000));
          if (
            run.failed ||
            run.noted !== 1 ||
            run.seen.length !== 2 ||
            run.sample !== preview ||
            !run.listed
          )
            throw Error("Failed scripted route");
          scripted++;
        }
      validate();
      if (scripted !== 62) throw Error("Incomplete rehearsal");
      log.pin({ plan, scripted });
      return { source, scripted, assigned: trials.length };
    }
    const before = read();
    if (mode === "review") {
      if (before.rows.length !== trials.length) throw Error("Incomplete study");
      return blind(trials, before.rows, tickets);
    }
    const result = () => ({ source, ...score(trials, read().rows) });
    if (config.mode !== "live" || before.rows.length === trials.length) return result();
    const stamp = await modelStamp();
    const pin = () =>
      digest([stamp, freezeGuard({ stage: "live", root, candidate: source, guard: config.guard })]);
    const guard = pin();
    if (!before.pin) {
      const job = log.job("g", 0, plan);
      job.start();
      job.finish(guard);
    } else if (before.pin !== guard) throw Error("Changed guard");
    await withModel(config.guard, async (run, check, signal, actual) => {
      checkModel(stamp, actual);
      if (!check) throw Error("Missing guard");
      for (
        let i = before.rows.length;
        i < Math.min(trials.length, before.rows.length + config.n);
        i++
      ) {
        const job = log.job("c", i, tickets[i]!);
        const trial = trials[i]!;
        const usage = { input: 0, cached: 0, output: 0, calls: 0 };
        process.stderr.write("[night] " + (i + 1) + "/" + trials.length + "\n");
        try {
          const trace = await runNight(
            trial.scene.records,
            trial.preview,
            signal,
            async (system, input, stop, schema) => {
              validate();
              if (
                pin() !== guard ||
                usage.calls >= limit ||
                (await check(stop)) !== 0 ||
                pin() !== guard
              )
                throw Error("Admission stopped");
              stop.throwIfAborted();
              job.start();
              usage.calls++;
              const answer = await run(system, input, stop, schema);
              usage.input += answer.inputTokens + answer.cachedTokens;
              usage.cached += answer.cachedTokens;
              usage.output += answer.outputTokens;
              return answer;
            },
            alternatives,
          );
          validate();
          job.finish(receipt.parse({ usage, trace }));
        } catch {
          if (job.started) job.finish({ usage });
          throw Error("Stopped");
        }
      }
    });
    return result();
  });
}
if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await main(), null, 2) + "\n");
  } catch {
    process.stderr.write(
      "Stopped. Check the command, candidate, guard and receipts. A reserved pass cannot retry.\n",
    );
    process.exitCode = 1;
  }
}
