// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual owner conversations. The synthetic card is the only extra tool.
 * Each follow-up goes through the live session, never a constructed replay. */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { choices, captureChoices } from "../dialogue-choices.mjs";
import { verifiedDialogue } from "../dialogue-paired.mjs";
import { digest, journal, settings, snapshot } from "../dialogue-run.mjs";
import { compareReadings, dryQuestion } from "./contrast.mjs";

const text = z.string().trim().min(1);
const option = z.strictObject({
  label: text,
  identity: z.strictObject({ id: text, quote: text }),
  values: z.array(text).min(1),
});
const extra = z.array(z.looseObject({ options: z.tuple([option, option]) })).length(24);
const lane = z.enum(["pilot", "transfer"]);
const treatment = z.enum(["cards", "compare"]);
type Lane = z.infer<typeof lane>;
type Arm = z.infer<typeof treatment>;

function artifact(name: string) {
  return readFileSync(new URL(name, import.meta.url), "utf8");
}

export function extension(bank: unknown) {
  const ext = extra.parse(bank);
  for (const { records, first, options } of ext) {
    const files = z.array(z.object({ id: text, body: text })).parse(records);
    const opening = z
      .object({ decision: text, question: text, proof: z.array(option.shape.identity) })
      .parse(first);
    if (options[0].label === options[1].label) throw Error("Duplicate choice");
    for (const { identity: q } of options)
      if (
        q.quote.split(/\s+/u).length > 20 ||
        !files.some((f) => f.id === q.id && f.body.includes(q.quote))
      )
        throw Error("Invalid identification");
    if (opening.decision === "clarify") {
      if (
        !options.every(({ identity: q }) =>
          opening.proof.some((p) => p.id === q.id && p.quote === q.quote),
        )
      )
        throw Error("Missing identifying proof");
      const published = [
        opening.question,
        ...opening.proof.map((p) => p.quote),
        ...options.map((o) => o.label),
      ]
        .join("\n")
        .toLowerCase();
      if (options.some((o) => o.values.some((v) => published.includes(v.toLowerCase()))))
        throw Error("Value inside identifying evidence");
    }
  }
  return ext.map(({ options: _, ...row }) => row);
}

/** Pilot asks one preselected branch per story. Both choices are separate
 * sessions on transfer. Selection never depends on the first answer. */
export function cases(bank: Lane, rows: ReturnType<typeof snapshot>["rows"]) {
  const records =
    bank === "pilot"
      ? JSON.parse(artifact("../choices.json"))
      : extension(JSON.parse(artifact("transfer.json")));
  const data = choices(rows, records);
  data.branches = data.branches.filter(
    (_, i) => bank === "transfer" || i % 2 === Math.floor(i / 2) % 2,
  );
  const selected = new Set(data.branches.flatMap((b) => [b.first, b.second]));
  data.probes = data.probes.filter((p) => selected.has(p.id));
  data.branches.sort((a, b) => digest(a.first).localeCompare(digest(b.first), "en"));
  return data;
}

export function measurement(
  bank: Lane,
  arm: Arm,
  root: string,
  mode: "dry" | "live" | "existing",
  rows = snapshot().rows,
) {
  const data = cases(bank, rows);
  const id = digest([
    bank,
    arm,
    artifact("run.mts"),
    artifact("contrast.mts"),
    bank === "transfer" ? artifact("transfer.json") : artifact("../choices.json"),
  ]);
  const log = journal(root, mode, data.rows, data.probes, data.split, undefined, id);
  return { log, data, id };
}

if (import.meta.main) {
  const [command, which, kind, ...args] = process.argv.slice(2);
  const bank = lane.parse(which);
  const arm = treatment.parse(kind);
  if (command === "report" && args.length === 1) {
    const root = args[0]!;
    const { log, data, id } = measurement(bank, arm, root, "existing");
    verifiedDialogue(root, log, data);
    const report = log.report();
    const turns = data.probes
      .filter(
        (p) =>
          !log.select("next", data.probes.length).includes(p.id) &&
          !report.interrupted.includes(p.id),
      )
      .map((p) => {
        const r = log.captured(p.id);
        const steps = r.trace?.steps ?? [];
        const cards = steps.filter((s) => s.tool === "ask_clarification" && !s.errors.length);
        return {
          id: p.id,
          delivered: !!r.trace,
          expected: p.kind === "ambiguous",
          cards: cards.length,
          rounds: r.rounds.length,
          proof: r.score?.completeQuotes,
          reads: r.score?.reads,
          ms: r.chatMs,
        };
      });
    process.stdout.write(JSON.stringify({ bank, arm, protocol: id, report, turns }) + "\n");
  } else if (command === "capture") {
    const opts = settings(args, process.env);
    const { data, log } = measurement(bank, arm, opts.root, opts.mode);
    await captureChoices(opts, log, data, (base, mode) =>
      mode === "dry" ? dryQuestion(base) : arm === "compare" ? compareReadings(base) : base,
    );
  } else throw Error("Use capture or report, pilot or transfer and cards or compare");
}
