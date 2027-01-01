// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual only. Pin each judge protocol separately. The managed backend,
 * quota admission, clean revision requirement and receipts are shared. */
import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  admission,
  command as custody,
  exclusive,
  freezeGuard,
  requireCandidate,
} from "../qualification-custody.mjs";
import { hash } from "./evidence.mjs";
import { ledger } from "./ledger.mjs";
import { aggregate, assigned, examples, reference } from "./study.mjs";
import { matched } from "./aggregate-check.mjs";
import { fingerprint, model, protocolName, queue } from "./journal.mjs";

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const pin = z.strictObject({
  study: z.enum([
    "public-choice-calibration-v1",
    "separate-names-v1",
    "per-unit-choice-v1",
    "exposure-choice-v1",
  ]),
  nonce: z.uuid(),
  model: z.literal(model),
  candidate: z.string().regex(/^[a-f0-9]{40}$/u),
  location: digest,
  guard: digest,
  catalog: digest,
  protocol: digest,
});
const consent = "--manual-gpt-6-luna";

export function command(argv: string[], env: NodeJS.ProcessEnv) {
  if (env.CI || env.VITEST || env.NODE_ENV === "test") throw Error("Manual command only");
  const independent = argv[0] === "independent";
  const units = argv[0] === "units";
  const method = argv[0] === "exposure" || argv[0] === "units" ? argv[0] : independent;
  const [mode, ...args] = method ? argv.slice(1) : argv;
  if (!method && mode === "reference" && !args.length) return { stage: "reference" } as const;
  if (mode === "report")
    return { ...custody([mode, ...args], env), method, independent, units, limit: 0 } as const;
  if (!["freeze", "grade"].includes(mode ?? "") || args.shift() !== consent)
    throw Error("Explicit opt-in required");
  const raw = mode === "grade" ? args.pop() : "1";
  if (!raw || !/^[1-9][0-9]?$/u.test(raw) || Number(raw) > assigned)
    throw Error("Expected a bounded batch");
  return {
    ...custody([mode === "grade" ? "live" : "freeze", ...args], env),
    method,
    independent,
    units,
    limit: Number(raw),
  } as const;
}

export function referenceSummary() {
  const probes = examples();
  const protocol = fingerprint(probes);
  const contrast = (overlap: boolean) => {
    const result = matched(probes, overlap);
    return {
      asks: result.candidate.ambiguous.asked,
      eligible: result.candidate.ambiguous.identityReceipts,
      grounded: result.candidate.ambiguous.groundedRequest,
    };
  };
  return {
    status: "reference",
    protocol,
    synthetic: aggregate(probes.map(reference)),
    shortSpan: contrast(false),
    wholeSpan: contrast(true),
  };
}

async function study(config: ReturnType<typeof command>, tick: () => void) {
  if (config.stage === "reference") return referenceSummary();
  const probes = examples();
  const { root, candidate, guard, method } = config;
  const protocol = fingerprint(probes, method);
  requireCandidate(candidate);
  return exclusive(root, config.stage === "freeze", async (location) => {
    const log = ledger(root);
    if (config.stage === "freeze") {
      const pinned = freezeGuard(config);
      const { modelStamp } = await import("../dialogue-bridge.mjs");
      const plan = pin.parse({
        study: protocolName(method),
        nonce: randomUUID(),
        model,
        candidate,
        location,
        guard: pinned,
        catalog: await modelStamp(),
        protocol,
      });
      admission(config, location, pinned)();
      log.pin(plan);
      log.checked();
      return { status: "frozen", binding: hash(plan), protocol, assigned: probes.length };
    }
    const plan = pin.parse(log.plan());
    if (
      protocolName(method) !== plan.study ||
      candidate !== plan.candidate ||
      location !== plan.location ||
      protocol !== plan.protocol
    )
      throw Error("Changed calibration");
    const binding = hash(plan);
    const open = () => queue(log, binding, probes, method);
    let progress = open();
    if (config.stage === "report") {
      requireCandidate(candidate);
      return progress.pending
        ? { status: "pending", pending: progress.pending, binding }
        : { status: "complete", binding, protocol, model, results: progress.report() };
    }
    if (!guard) throw Error("Quota guard required");
    const admit = admission(config, location, plan.guard);
    admit();
    let paused = false;
    if (progress.pending) {
      const { checkModel, withModel } = await import("../dialogue-bridge.mjs");
      await withModel(guard, async (run, test, stop, catalog) => {
        checkModel(plan.catalog, catalog);
        if (!test) throw Error("No live guard");
        paused = (await progress.step(config.limit, run, test, stop, admit, tick)) === "paused";
      });
      admit();
      progress = open();
    }
    return {
      status: paused ? "paused" : progress.pending ? "pending" : "graded",
      binding,
      consumed: progress.finished,
      pending: progress.pending,
    };
  });
}

async function terminal(argv: string[]) {
  const { PATH, HOME, CODEX_HOME, LANG, TMPDIR } = process.env;
  const child = fork(import.meta.filename, argv, {
    execArgv: ["--import", "tsx"],
    env: { PATH, HOME, CODEX_HOME, LANG, TMPDIR, TZ: "UTC", OMNESIS_LOG_LEVEL: "error" },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const stop = () => child.kill("SIGTERM");
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let result: { status: string } | undefined;
  try {
    child.on("message", (m: { count?: number; result?: typeof result }) => {
      if (m.count && Number.isSafeInteger(m.count))
        process.stderr.write("Completed this invocation " + m.count + "\n");
      if (m.result) result = m.result;
    });
    const [code] = await once(child, "exit");
    if (code !== 0 || !result) throw Error("Incomplete worker");
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (result.status === "paused") process.exitCode = 1;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    const config = command(argv, process.env);
    if (process.send) {
      let count = 0;
      const result = await study(config, () => process.send!({ count: ++count }));
      process.send({ result });
      process.exitCode = 0;
    } else await terminal(argv);
  } catch {
    process.stderr.write(
      "Calibration stopped. Check the manual opt-in, stage, clean revision, private directory, quota guard and receipts.\n",
    );
    process.exitCode = 1;
  }
}
