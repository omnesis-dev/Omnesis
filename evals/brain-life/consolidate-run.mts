// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual, fictional histories only. Rebuild v2 packet identities from
 * the original sealed writer and vector store. Never rewrite its ledger. */
import { collect, hash, packetCommand, spend } from "./packet-study.mjs";
import { prepareSemanticCache, readSemanticVectors } from "./semantic.mjs";
import { syntheticEmbeddings } from "./synthetic-embeddings.mjs";
import { events } from "./sleep/chronicle.mjs";
import { nightPlan } from "./sleep/writer.mjs";
import { capture, complete, independent, vectorStore } from "./consolidation/custody.mjs";
import { inventory } from "./consolidation/pairing.mjs";
import { bind, preview, proposal, protocol } from "./consolidation/proposal.mjs";
import { history } from "./consolidation/timeline.mjs";

const stages = {
  "encode-history": 2,
  preview: 3,
  write: 3,
  "encode-links": 3,
  rank: 4,
  answer: 6,
} as const;

export function command(args: string[], env: NodeJS.ProcessEnv) {
  const [op, stage, split, ...roots] = args;
  if (!op || !Object.hasOwn(stages, op) || !stage || !split) throw Error("Incomplete command");
  const count = stages[op as keyof typeof stages];
  const paths = roots.slice(0, count);
  const task = packetCommand([stage, split, paths.at(-1)!, ...roots.slice(count)], env);
  independent(paths);
  if (
    paths.length !== count ||
    (op !== "write" && op !== "answer" && stage !== "report") ||
    ((op === "preview" || op === "rank") && split !== "dev")
  )
    throw Error("Invalid stage");
  return { op, task, paths };
}

export async function run(args: string[], env: NodeJS.ProcessEnv) {
  if (process.env.CI || process.env.VITEST || process.env.NODE_ENV === "test")
    throw Error("Manual only");
  return runStudy(command(args, env), {
    prior: collect,
    capture,
    encoder: syntheticEmbeddings,
    progress: (_, n, total) => process.stderr.write("[consolidation] " + n + "/" + total + "\n"),
  });
}

// Require every external capability explicitly so a scripted replay can
// exercise the actual command sequence without any network or model.
type Ports = {
  prior: typeof collect;
  capture: typeof capture;
  encoder: typeof syntheticEmbeddings;
  progress?: Parameters<typeof prepareSemanticCache>[4];
};
export async function runStudy({ op, task, paths }: ReturnType<typeof command>, ports: Ports) {
  const { split } = task;
  const report = (root: string) => ({ stage: "report", split, root }) as const;
  const [nights, extension, writing, cache, decisions] = paths;
  const pin = protocol();
  const check = () => {
    if (protocol() !== pin) throw Error("Changed consolidation study");
  };
  const previous = await ports.prior(report(nights!), nightPlan(split));
  const { origin, guard } = complete(previous);
  if (!previous.rows.some((r) => r.output)) throw Error("No verified writer output");
  const replayStart = performance.now();
  const observed = history(events(split), previous.rows);
  const pool = inventory(observed);
  const replayMs = performance.now() - replayStart;
  const about = {
    split,
    protocol: pin,
    baselineWriter: spend(previous.rows),
    origin,
    windows: observed.windows.size,
    replayMs,
    storedVectors: pool.length,
    truncatedVectors: pool.filter((d) => Array.from(d.body).length > 384).length,
  };
  const directory = vectorStore(extension!, split, origin, op === "encode-history");
  async function encode(docs: typeof pool) {
    check();
    const stats = await prepareSemanticCache(directory, docs, [], ports.encoder(), ports.progress);
    check();
    return stats;
  }
  if (op === "encode-history") return { ...about, stats: await encode(pool) };
  const vectors = readSemanticVectors(directory, pool, []);
  const start = performance.now();
  const study = proposal(observed, vectors, origin);
  const nominationMs = performance.now() - start;
  const nominations = new Map(
    [...study.slates.values()].flatMap((s) =>
      s.packet ? [[s.packet.id, s.paired.length] as const] : [],
    ),
  );
  const roster = {
    ...about,
    stamp: vectors.stamp,
    plannedWrites: study.plan.packets.length,
    nominationMs,
    comparisons: [...nominations.values()].reduce((n, m) => n + m, 0),
    writerBytes: study.plan.packets.reduce((n, p) => n + Buffer.byteLength(p.input + p.system), 0),
  };
  check();
  const logged =
    op === "preview"
      ? undefined
      : await ports.capture(op === "write" ? task : report(writing!), study.plan, guard);
  check();
  const receipt = logged
    ? {
        run: logged.signature,
        source: logged.source,
        spend: spend(logged.rows),
        accepted: logged.rows.reduce((n, r) => n + (r.output?.links.length ?? 0), 0),
        storedBytes: logged.rows.reduce(
          (n, r) => n + (r.output ? Buffer.byteLength(JSON.stringify(r.output)) : 0),
          0,
        ),
      }
    : undefined;
  if (op === "write") return { ...roster, writer: receipt };

  const source = logged ? complete(logged, guard).origin : hash(["preview", origin]);
  const bound = logged ? bind(study, logged.rows) : preview(study);
  if (op === "encode-links") return { ...roster, writer: receipt, stats: await encode(bound.docs) };
  const cues = readSemanticVectors(directory, bound.docs, []);
  // Keep the dependency tree containing questions off both writer stages.
  const { morningPlan, dayPlan } = await import("./sleep/study.mjs");
  const { readers, answerPlan } = await import("./consolidation/reading.mjs");
  const inputs = morningPlan(split, previous.rows);
  const morning = readSemanticVectors(
    op === "preview" ? writing! : cache!,
    inputs.entries.docs,
    inputs.entries.queries,
  );
  const day = dayPlan(inputs, morning, origin);
  const routingStart = performance.now();
  const extra = readers(inputs, day, bound, morning.requests, cues, source);
  const routingMs = performance.now() - routingStart;
  check();
  const base = {
    ...roster,
    writer: receipt,
    cueVectors: bound.docs.length,
    cueStamp: cues.stamp,
    assignment: extra.basis,
    routingMs,
    sharing: extra.sharing,
  };
  if (op === "preview" || op === "rank") {
    const { diagnose } = await import("./consolidation/score.mjs");
    const metrics = diagnose(split, inputs, day, extra, op === "preview");
    check();
    return { ...base, metrics };
  }
  if (op !== "answer" || !logged) throw Error("Missing writer");
  // Verify and reopen v2 only after scheduling all study packets. Reuse
  // failures exactly like successes. No question is sent for grading.
  const prior = await ports.prior(report(decisions!), day.plan, undefined, guard);
  const assignment = answerPlan(day, extra, complete(prior, guard).origin);
  check();
  const added = await ports.capture(task, assignment, guard);
  check();
  const costs = {
    originalReader: spend(prior.rows),
    extraReader: spend(added.rows),
    incremental: spend([...logged.rows, ...added.rows]),
    total: spend([...previous.rows, ...prior.rows, ...logged.rows, ...added.rows]),
  };
  const ready = task.stage === "report" && added.rows.every((r) => r.reserved);
  const metrics = ready
    ? (await import("./consolidation/score.mjs")).evaluate(
        split,
        inputs,
        day,
        extra,
        study,
        previous.rows,
        logged.rows,
        prior.rows,
        added.rows,
      )
    : undefined;
  check();
  return { ...base, run: added.signature, source: added.source, costs, metrics };
}

if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await run(process.argv.slice(2), process.env)) + "\n");
  } catch {
    process.stderr.write(
      "Check the stages, frozen receipts, private vector caches, guard and command.\n",
    );
    process.exitCode = 1;
  }
}
