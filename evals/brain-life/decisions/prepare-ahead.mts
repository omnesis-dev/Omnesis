// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Study-only, question-free preparation. Each unique recent record is
// processed once across versions. Reuse its receipt on the other engine.
import { join } from "node:path";
import { model, type parseTurn } from "../luna.mjs";
import { replay } from "../manual-replay.mjs";
import { digest } from "./cases.mjs";
import { aheadSchema, parseBatch, type batches } from "./ahead.mjs";

type Units = ReturnType<typeof batches>;
export async function prepare(session: Parameters<typeof replay>[0], units: Units) {
  const plan = {
    model,
    bank: session.bank,
    format: aheadSchema,
    units: units.map((u) => digest(u)),
  };
  const proposed = new Map<string, string[]>();
  const tokens = { input: 0, cached: 0, output: 0 };
  const packets = units.map((unit, i) => ({
    arm: "prepare",
    dir: join(session.root, "entry-" + i),
    unit,
  }));
  const receipt = await replay(
    session,
    plan,
    packets,
    () => aheadSchema,
    (_, unit, raw, usage?: ReturnType<typeof parseTurn>) => {
      if (usage) {
        tokens.input += usage.inputTokens + usage.cachedTokens;
        tokens.cached += usage.cachedTokens;
        tokens.output += usage.outputTokens;
      }
      const result = parseBatch(unit.rows, raw);
      if (result) for (const [id, cues] of result) proposed.set(id, cues);
    },
  );
  return { receipt, tokens, proposed };
}
