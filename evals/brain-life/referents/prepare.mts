// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { model } from "../luna.mjs";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { dated } from "./dated.mjs";
import { schema, exercise, admit, type Hint } from "./boundaries.mjs";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const load = (name: string) =>
  dated(JSON.parse(readFileSync(new URL(name + ".json", import.meta.url), "utf8")));

export async function prepare(session: ReturnType<typeof argumentsFor>) {
  const { root, bank } = session;
  const data = load(bank);
  const packets = data.map((s) => exercise(s.pages));
  const stats = { assignedFacts: 0, valid: 0, input: 0, cached: 0, output: 0 };
  const labels: Hint[][] = [];
  const receipt = await replay(
    session,
    {
      model,
      bank,
      schema,
      roster: sha(JSON.stringify(data)),
      packets: packets.map((p) => sha(p.input)),
    },
    packets.map((unit, i) => ({ arm: "predict", unit, dir: join(root, "p-" + i) })),
    () => schema,
    (_, unit, reply, usage) => {
      const hints = admit(unit, reply);
      labels.push(hints);
      stats.assignedFacts += unit.table.length;
      stats.valid += hints.length;
      if (usage) {
        stats.input += usage.inputTokens;
        stats.cached += usage.cachedTokens;
        stats.output += usage.outputTokens;
      }
    },
  );
  return { data, labels, receipt: { ...receipt, ...stats } };
}
export function args() {
  return argumentsFor(["earlier-development", "dated-practice", "earlier-fresh"] as const);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(JSON.stringify((await prepare(args())).receipt) + "\n");
