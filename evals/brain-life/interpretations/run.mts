// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { arms, decide, receipt, request, type Arm } from "./reader.mjs";
import { score, type Observed } from "./scoring.mjs";
import { episodes, hash, scene, variations, type Episode } from "./world.mjs";

export function schedule(rows: Episode[], seed = "first") {
  const schedule = rows
    .flatMap((row, i) =>
      variations.map((v) => ({
        rank: hash("order/" + row.id + "/" + v),
        scene: scene(rows, i, v, seed),
      })),
    )
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  return schedule.flatMap(({ scene }, i) =>
    (i % 2 ? arms.toReversed() : arms).map((arm) => ({
      arm,
      index: i,
      unit: { input: request(arm, scene.view), index: i, scene },
    })),
  );
}

if (import.meta.main) {
  const session = argumentsFor(["study", "transfer"] as const);
  const body = readFileSync(new URL(session.bank + ".json", import.meta.url), "utf8");
  const tasks = schedule(episodes(JSON.parse(body)));
  const packets = tasks.map(({ arm, index, unit }) => ({
    arm,
    dir: join(session.root, arm + "-" + index),
    unit,
  }));
  const plan = {
    dataset: hash(body),
    shapes: arms.map(receipt),
    requests: packets.map(({ arm, unit }) => [arm, hash(unit.input)]),
    rules: ["world", "reader", "scoring", "run", "../manual-replay", "../luna"].map((f) =>
      hash(readFileSync(new URL(f + ".mts", import.meta.url), "utf8")),
    ),
  };
  const observed = new Map<number, Observed>();
  const empty = () => ({ input: 0, cached: 0, output: 0 });
  const spend = { direct: empty(), branches: empty() };
  const result = await replay(
    session,
    plan,
    packets,
    receipt,
    (arm, { index, scene }, answer, usage) => {
      const d = observed.get(index) ?? { scene, direct: "missing", branches: "missing" };
      d[arm as Arm] = decide(arm as Arm, scene.view, answer);
      observed.set(index, d);
      if (usage) {
        const t = spend[arm as Arm];
        t.input += usage.inputTokens;
        t.cached += usage.cachedTokens;
        t.output += usage.outputTokens;
      }
    },
  );
  process.stdout.write(
    JSON.stringify({ ...result, ...score([...observed.values()]), spend }) + "\n",
  );
}
