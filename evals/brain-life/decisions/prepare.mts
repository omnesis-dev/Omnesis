// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A manual, once-only comparison of editorial instructions. All
// produce claims before the future owner's question is revealed.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { model } from "../luna.mjs";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { digest, prompt, schema, roster, methods, unpack, matches, type Note } from "./cases.mjs";

export function config() {
  return argumentsFor(["practice", "revision", "field"] as const);
}
function totals() {
  return {
    written: 0,
    missing: 0,
    quiet: 0,
    wrongQuiet: 0,
    recovered: 0,
    partial: 0,
    wrong: 0,
    selected: 0,
    input: 0,
    cached: 0,
    output: 0,
  };
}
export async function study(session: ReturnType<typeof config>) {
  const { bank, root } = session;
  const scenes = roster(bank === "revision" ? "practice" : bank);
  const strategies = methods(bank);
  const packets = scenes.flatMap((s, i) =>
    (i % 2 ? [...strategies].reverse() : strategies).map((strategy) => ({
      arm: strategy,
      dir: join(root, strategy + "-" + i),
      unit: { input: prompt(s, strategy), i, strategy },
    })),
  );
  const plan = {
    bank,
    model,
    schema,
    source: digest(scenes),
    calls: packets.map((p) => [p.arm, digest(p.unit.input)]),
  };
  const stats = Object.fromEntries(strategies.map((k) => [k, totals()]));
  const decisions: Record<string, (Note | undefined)[]> = Object.fromEntries(
    strategies.map((k) => [k, []]),
  );
  const receipt = await replay(
    session,
    plan,
    packets,
    () => schema,
    (_arm, { strategy, i }, reply, usage) => {
      const r = stats[strategy]!;
      if (usage) {
        r.input += usage.inputTokens + usage.cachedTokens;
        r.cached += usage.cachedTokens;
        r.output += usage.outputTokens;
      }
      const written = unpack(reply);
      decisions[strategy]![i] = written;
      if (!written) {
        r.missing++;
        return;
      }
      r.written++;
      const { need } = scenes[i]!;
      const { earlier } = written;
      r.selected += earlier.length;
      if (!need.length) {
        if (earlier.length) r.wrongQuiet++;
        else r.quiet++;
      } else if (matches(need, earlier)) r.recovered++;
      else if (earlier.some((x) => !need.includes(x))) r.wrong++;
      else if (earlier.length) r.partial++;
    },
  );
  const expected = scenes.filter((s) => s.need.length > 0).length;
  return {
    summary: { receipt, expected, controls: scenes.length - expected, stats },
    scenes,
    decisions,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(JSON.stringify((await study(config())).summary) + "\n");
