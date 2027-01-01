// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual split study. The only model lanes are "write live" and
 * "answer live", subject to the same quota guard for every request.
 * The local encoder processes only the frozen fictional timeline. */
import { collect, hash, packetCommand, spend } from "./packet-study.mjs";
import { prepareSemanticCache, readSemanticVectors } from "./semantic.mjs";
import { syntheticEmbeddings } from "./synthetic-embeddings.mjs";
import { nightPlan, protocol } from "./sleep/writer.mjs";

export async function run(args: string[], env: NodeJS.ProcessEnv) {
  const [op, stage, split, source, cache, ...rest] = args;
  if (!split || !source || !stage) throw Error("Missing sleep command");
  const planIndex = packetCommand(["report", split, source], env);
  const writer = nightPlan(planIndex.split);
  if (op === "write") {
    const task = packetCommand(args.slice(1), env);
    const logged = await collect(task, writer);
    return {
      split: task.split,
      run: logged.signature,
      source: logged.source,
      spend: spend(logged.rows),
      hypotheses: logged.rows.reduce((n, r) => n + (r.output?.leads.length ?? 0), 0),
    };
  }
  if (
    (op !== "answer" && op !== "encode" && op !== "rank") ||
    !cache ||
    (op !== "answer" && (stage !== "report" || rest.length)) ||
    (op === "rank" && split !== "dev")
  )
    throw Error("Invalid command");
  const pin = protocol();
  const logged = await collect(planIndex, writer);
  const planning = spend(logged.rows);
  if (planning.started !== planning.assigned || !logged.guard) throw Error("Finish nights first");
  const validNights = logged.rows.filter((r) => r.output).length;
  if (!validNights) throw Error("No valid writer output");
  const { morningPlan, dayPlan } = await import("./sleep/study.mjs");
  const inputs = morningPlan(planIndex.split, logged.rows);
  const { docs, queries, hints, entries, truncatedDocs, truncatedQueries } = inputs.entries;
  const origin = hash([logged.signature, logged.source, logged.rows]);
  const about = {
    split,
    planning,
    validNights,
    hints,
    entries,
    origin,
    indexing: {
      ...inputs.provenance,
      truncatedDocs,
      truncatedQueries,
      skipped: inputs.provenance.eligible - inputs.provenance.failedRows - hints,
      encodedDocs: docs.length,
      encodedQueries: queries.length,
      storedLeadBytes: logged.rows.reduce(
        (n, r) => n + (r.output ? Buffer.byteLength(JSON.stringify(r.output)) : 0),
        0,
      ),
    },
  };
  if (op === "encode") {
    const stats = await prepareSemanticCache(
      cache,
      docs,
      queries,
      syntheticEmbeddings(),
      (kind, n, total) => process.stderr.write("[sleep] " + kind + " " + n + "/" + total + "\n"),
    );
    if (protocol() !== pin) throw Error("Changed job");
    return { ...about, stats };
  }
  const vectors = readSemanticVectors(cache, docs, queries);
  const day = dayPlan(inputs, vectors, origin);
  if (protocol() !== pin) throw Error("Changed job");
  const decisions =
    op === "answer"
      ? await collect(
          packetCommand([stage, split, ...rest], env),
          day.plan,
          undefined,
          logged.guard,
        )
      : undefined;
  const ready = stage === "report" && (!decisions || decisions.rows.every((r) => r.reserved));
  const evaluation = ready
    ? (await import("./sleep/score.mjs")).score(planIndex.split, inputs, day, decisions?.rows)
    : undefined;
  if (protocol() !== pin) throw Error("Changed protocol");
  return {
    ...about,
    build: day.plan.source(),
    assigned: day.plan.packets.length,
    stamp: vectors.stamp,
    ...(decisions
      ? {
          run: decisions.signature,
          spend: spend(decisions.rows),
          combined: spend([...logged.rows, ...decisions.rows]),
        }
      : {}),
    evaluation,
  };
}

if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await run(process.argv.slice(2), process.env)) + "\n");
  } catch {
    process.stderr.write(
      "Check the frozen study, completed nights, embedding cache, guard and result receipts.\n",
    );
    process.exitCode = 1;
  }
}
