// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// No labelled question is passed to the two indexers. Their only shared
// information is the original notebook. Test with or without the patch
// by running trial.mts. This command only needs the patch for reporting.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { model } from "../luna.mjs";
import { bank as check, measure } from "./trial.mjs";
import { decode, proposal, schema, sha, type Entry } from "./designations.mjs";
import { admit, project, schema as prediction } from "./predictions.mjs";

const arm = z.enum(["extract", "predict", "both"]).parse(process.argv.splice(2, 1)[0]);
const session = argumentsFor(["examples", "stress", "new"] as const);
const { bank, root, mode } = session;
if (arm === "both" && mode !== "report") throw Error("The combined arm is an offline comparison");
const histories = check(JSON.parse(readFileSync(new URL(bank + ".json", import.meta.url), "utf8")));

async function run<T extends { input: string }>(
  part: string,
  shape: unknown,
  units: T[],
  parse: (packet: T, reply: unknown) => { invalid: number; entries: Entry[] },
) {
  const folder = arm === "both" ? join(root, part) : root;
  const stats = {
    input: 0,
    cached: 0,
    output: 0,
    unanswered: 0,
    rejected: 0,
    entries: 0,
    historiesWithNames: 0,
  };
  const labels: Entry[][] = [];
  const summary = await replay(
    { ...session, root: folder },
    {
      bank,
      model,
      schema: shape,
      roster: sha(JSON.stringify(histories)),
      packets: units.map((u) => sha(u.input)),
    },
    units.map((unit, i) => ({ arm: part, dir: join(folder, part + "-" + i), unit })),
    () => shape,
    (_, packet, reply, usage) => {
      if (usage) {
        stats.input += usage.inputTokens;
        stats.cached += usage.cachedTokens;
        stats.output += usage.outputTokens;
      } else stats.unanswered++;
      const { entries, invalid } = parse(packet, reply);
      if (usage) stats.rejected += invalid;
      stats.entries += entries.length;
      stats.historiesWithNames += Number(entries.length > 0);
      labels.push(entries);
    },
  );
  return { receipt: { ...summary, stats }, labels };
}
const extract = () =>
  run(
    "extract",
    schema,
    histories.map(({ pages }) => proposal(pages)),
    decode,
  );
const predict = () =>
  run(
    "predict",
    prediction,
    histories.map(({ pages, updates }) => project({ pages, updates })),
    admit,
  );
const rows: Record<string, Record<string, number>> = {};
async function report() {
  if (arm !== "both") return arm === "extract" ? extract() : predict();
  const a = await extract();
  const b = await predict();
  const labels = b.labels.map((line, i) =>
    line.filter((t) => a.labels[i]!.some((h) => h.ref === t.ref && h.handle === t.handle)),
  );
  rows.shifted = await measure(histories, "ordinary", false, [...labels.slice(1), labels[0]!]);
  if (bank === "new") {
    const reader = z
      .array(
        z.strictObject({
          id: z.string(),
          pair: z.tuple([z.number(), z.number(), z.number()]).nullable(),
        }),
      )
      .parse(JSON.parse(readFileSync(new URL("review.json", import.meta.url), "utf8")));
    if (
      new Set(reader.map((x) => x.id)).size !== histories.length ||
      reader.length !== histories.length
    )
      throw Error("Check the second reader roster");
    const second = histories.map((s) => {
      const judgement = reader.find((x) => x.id === s.id);
      if (!judgement) throw Error("Missing second reader judgement");
      return { ...s, pair: judgement.pair };
    });
    rows.second = await measure(second, "ordinary", false, labels);
    rows.raw = await measure(second, "ordinary", false);
  }
  return { receipt: { parts: [a.receipt, b.receipt], labels: labels.flat().length }, labels };
}
const { receipt, labels } = await report();
if (mode === "report")
  for (const c of ["ordinary", "reversed", "crowded", "withdrawn", "unfiled"] as const)
    rows[c] = await measure(histories, c, false, labels);
process.stdout.write(JSON.stringify({ ...receipt, rows }) + "\n");
