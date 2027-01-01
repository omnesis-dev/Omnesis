// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Post-hoc only. No gateway, tool calls or arbitrary response files. */
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { withModel } from "./dialogue-bridge.mjs";
import { datedDevelopment, DATED_SPLIT } from "./dialogue-dated-input.mjs";
import { originalEvidence, population, type Survey } from "./dialogue-evidence.mjs";
import { assignment, dryGrade, gradeOnce, gradeReport } from "./dialogue-judge.mjs";
import { inventory, verifiedDialogue } from "./dialogue-paired.mjs";
import { MAX_ROUNDS } from "./dialogue-protocol.mjs";
import { digest, journal, readPrivate, settings, snapshot, write } from "./dialogue-run.mjs";
import { questions } from "./stream-replay.mjs";

export async function gradeDialogues(
  { mode, selector, cap, guard, root }: ReturnType<typeof settings>,
  log: ReturnType<typeof journal>,
  data: Survey,
) {
  if ((mode === "live") !== !!guard) throw Error("Incompatible grading mode");
  if (mode === "live" && log.mode !== "live")
    throw Error("A puppet answer cannot consume a paid judgment");
  const { summary } = verifiedDialogue(root, log, data);
  const { probes, references } = data;
  const version = summary.judge.version ?? "originals-v2";
  const evidence = version === "originals-v2" ? originalEvidence(log, data) : undefined;
  const reader = log.report();
  const cases = probes.filter(
    (p) => existsSync(log.file(p.id, "result")) && !reader.failures.includes(p.id),
  );
  const items = cases.map((p) => assignment(log, p, references.get(p.id)!, evidence));
  if (selector !== "next" && !cases.some((p) => p.id === selector))
    throw Error("No successful development chat for this id");
  const selected = items
    .filter(({ key: { id } }) => {
      if (selector !== "next") return id === selector;
      return (
        !existsSync(log.file(id, "grade-attempt")) &&
        existsSync(log.file(id, "grade-dry")) === (mode === "live")
      );
    })
    .slice(0, cap);
  // Show the ledger if a fresh quota check stops a batch partway through.
  try {
    if (mode === "dry") for (const item of selected) dryGrade(log, item);
    else if (selected.length)
      await withModel(guard, async (run, check, signal) => {
        if (!check) throw Error("Missing quota guard");
        for (const item of selected) {
          const failure = await gradeOnce(log, item, run, check, signal);
          if (failure) {
            process.stderr.write("Judgment stopped at " + item.key.id + " (" + failure + ")\n");
            process.exitCode = 1;
            break;
          }
        }
      });
  } finally {
    process.stdout.write(
      JSON.stringify(
        {
          mode,
          ...(log.split === "dev" ? {} : { split: log.split }),
          selected: selected.map((item) => item.key.id),
          reader,
          judge: { version, ...gradeReport(log, items) },
        },
        null,
        2,
      ) + "\n",
    );
  }
}

/** Fork only the sealed chat receipts. No grade, previous judgment or
 * pending chat crosses into the new private directory. Retain the capture
 * identity so a second opinion cannot count as another independent chat. */
export function prepareRegrade(source: string, target: string, data: Survey) {
  const repo = resolve(import.meta.dirname, "../..");
  if (
    !isAbsolute(source) ||
    source !== realpathSync(source) ||
    !isAbsolute(target) ||
    target !== resolve(target) ||
    target === repo ||
    target.startsWith(repo + sep) ||
    target === source ||
    target.startsWith(source + sep) ||
    realpathSync(dirname(target)) !== dirname(target)
  )
    throw Error("Expected separate private dialogue directories");
  const { split, rows } = population(data);
  const log = journal(source, "existing", rows, data.probes, split);
  const initial = inventory(source);
  const { summary } = verifiedDialogue(source, log, data);
  if (
    summary.judge.version !== "quotes-v1" ||
    summary.chat.attempted !== summary.chat.available ||
    summary.chat.interrupted ||
    summary.judge.interrupted
  )
    throw Error("Expected completed chats under the old judge");
  const manifest = readPrivate(join(source, "dialogue.json"));
  mkdirSync(target, { mode: 0o700 });
  for (const { id } of data.probes) {
    const copy = (suffix: string) => {
      const path = log.file(id, suffix);
      write(join(target, basename(path)), readPrivate(path));
    };
    copy("attempt");
    for (let n = 2; n <= MAX_ROUNDS; n++)
      if (existsSync(log.file(id, "round-" + n))) copy("round-" + n);
    copy("result");
  }
  // Publish the manifest last. Partial copies cannot be opened as a run.
  if (inventory(source) !== initial) throw Error("Dialogue changed during regrade preparation");
  write(join(target, "dialogue.json"), manifest);
  const clone = journal(target, "existing", rows, data.probes, split);
  const checked = verifiedDialogue(target, clone, data);
  if (
    checked.summary.judge.version !== null ||
    digest(checked.summary.chat) !== digest(summary.chat)
  )
    throw Error("Regrade preparation mismatch");
  return { split, chats: summary.chat.finished, failures: summary.chat.failures };
}

function development() {
  return { ...snapshot(), references: new Map(questions("dev").map((q) => [q.id, q.answer])) };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "prepare-regrade") {
    const [, split, source, target] = args;
    if (args.length !== 4 || !source || !target || (split !== "dev" && split !== DATED_SPLIT))
      throw Error("Expected prepare-regrade dev|stream-transfer-dev /old /new");
    const data = split === "dev" ? development() : datedDevelopment();
    process.stdout.write(JSON.stringify(prepareRegrade(source, target, data)) + "\n");
  } else {
    const options = settings(args, process.env);
    const data = development();
    const log = journal(options.root, "existing", data.rows, data.probes);
    await gradeDialogues(options, log, data);
  }
}
