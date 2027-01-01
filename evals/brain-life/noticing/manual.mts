// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manual only. One fresh, tool-free turn per scene and arm. Never repeat
// a started attempt on resume. Generated prompts contain fictional data only.
import { join } from "node:path";
import { model } from "../luna.mjs";
import { argumentsFor, replay } from "../manual-replay.mjs";
import {
  add,
  packet,
  roster,
  schema,
  sha,
  totals,
  replySchema,
  variants,
  type Arm,
} from "./selection.mjs";

const session = argumentsFor(["pilot", "independent", "practice", "replication"] as const);
const { bank, root } = session;
const arms = variants(bank);
const histories = roster(bank);
const state = Object.fromEntries(arms.map((a) => [a, totals()]));
const packets = histories.flatMap((s, i) =>
  (i % 2 ? arms : [...arms].reverse()).map((arm) => ({
    dir: join(root, arm + "-" + i),
    arm,
    unit: packet(s, arm),
  })),
);
const plan = {
  bank,
  model,
  schema: bank === "practice" || bank === "replication" ? arms.map(replySchema) : schema,
  roster: sha(JSON.stringify(histories)),
  packets: packets.map(({ arm, unit }) => [
    arm,
    sha(JSON.stringify({ ...unit, index: [...unit.index] })),
  ]),
};
const summary = await replay(
  session,
  plan,
  packets,
  (arm) => replySchema(arm as Arm),
  (arm, unit, answer, usage) => {
    const counter = state[arm]!;
    if (usage) {
      counter.input += usage.inputTokens;
      counter.cached += usage.cachedTokens;
      counter.output += usage.outputTokens;
    }
    add(counter, unit, answer, arm as Arm);
  },
);
process.stdout.write(JSON.stringify({ ...summary, state }) + "\n");
