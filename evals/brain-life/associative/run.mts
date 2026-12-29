// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual development study. Ranking reads the existing writer and vector
 * cache only. Only an explicit live call may dispatch new reader requests. */
import { collect, hash, packetCommand, spend } from "../packet-study.mjs";
import { readSemanticVectors } from "../semantic.mjs";
import { nightPlan, protocol } from "../sleep/writer.mjs";
import { dayPlan, morningPlan } from "../sleep/study.mjs";
import { planStudy } from "./study.mjs";

export async function run(args: string[], env: NodeJS.ProcessEnv) {
  const [stage, split, root, cache, baseline, ...rest] = args;
  if (
    split !== "dev" ||
    !stage ||
    !root ||
    !cache ||
    (stage === "rank" ? args.length !== 4 : !baseline)
  )
    throw Error("Expected a development study");
  const command = stage === "rank" ? undefined : packetCommand([stage, split, ...rest], env);
  const read = (path: string) => packetCommand(["report", split, path], env);
  const pin = protocol();
  const written = await collect(read(root), nightPlan(split));
  if (!written.guard || written.rows.some((row) => !row.reserved)) throw Error("Incomplete nights");
  const inputs = morningPlan(split, written.rows);
  const vectors = readSemanticVectors(cache, inputs.entries.docs, inputs.entries.queries);
  const day = dayPlan(inputs, vectors, hash([written.signature, written.source, written.rows]));
  const study = planStudy(inputs, day, vectors);
  const source = study.plan.source();
  const check = () => {
    if (protocol() !== pin || study.plan.source() !== source) throw Error("Changed experiment");
  };
  check();
  const base = {
    split,
    source,
    stamp: vectors.stamp,
    sharing: study.sharing,
    logicalBytes: study.bytes,
  };
  if (!command) {
    const metrics = (await import("./report.mjs")).report(inputs, day, study);
    check();
    return { ...base, ...metrics };
  }
  const prior = await collect(read(baseline!), day.plan, undefined, written.guard);
  if (!prior.guard || prior.rows.some((row) => !row.reserved)) throw Error("Incomplete baseline");
  check();
  const trial = study.plan.packets.length
    ? await collect(command, study.plan, undefined, written.guard)
    : { rows: [], signature: null };
  const metrics =
    stage === "report" && trial.rows.every((row) => row.reserved)
      ? (await import("./report.mjs")).report(inputs, day, study, {
          prior: prior.rows,
          fresh: trial.rows,
        })
      : undefined;
  check();
  return { ...base, run: trial.signature, spend: spend(trial.rows), ...metrics };
}

if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await run(process.argv.slice(2), process.env)) + "\n");
  } catch {
    process.stderr.write(
      "Check the dev split, frozen writer, vectors, original reader receipts and guard.\n",
    );
    process.exitCode = 1;
  }
}
