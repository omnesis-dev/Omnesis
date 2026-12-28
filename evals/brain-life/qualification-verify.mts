// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { inventory, verifiedDialogue } from "./dialogue-paired.mjs";
import { digest, readPrivate } from "./dialogue-run.mjs";
import { backup, backupName, verifyResultSeal } from "./qualification-custody.mjs";
import { aggregate, type Entry } from "./qualification-report.mjs";
import { denied, phase } from "./qualification-plan.mjs";
import type { Qualification, Suite } from "./qualification-input.mjs";

function outcome(suite: Suite, row: Entry) {
  const { log } = suite;
  if (row.state === "unattempted") return;
  if (row.state === "interrupted") {
    row.failure = "chatInterrupted";
    return;
  }
  const record = log.captured(row.id);
  if (record.rounds.some((r) => r.started && r.guardExit !== 0))
    throw Error("Missing guard admission");
  if (row.state === "failed") {
    const issue = record.bridgeFailure;
    row.failure = denied(record)
      ? "quota"
      : issue?.startsWith("aborted")
        ? "cancelled"
        : issue === "model"
          ? "model"
          : issue === "round-limit"
            ? "roundLimit"
            : issue
              ? "bridge"
              : "gateway";
  } else if (row.state === "gradeInterrupted" || row.state === "oversizedGrade")
    row.failure = row.state;
  else if (row.state === "graded" || row.state === "gradeFailed") {
    // verifiedDialogue has already rechecked the complete grade and input.
    const grade = readPrivate(log.file(row.id, "grade-result")) as {
      assessment?: { grade: { verdict: string } };
      failure?: string;
    };
    if (grade.assessment) row.verdict = grade.assessment.grade.verdict;
    else
      row.failure =
        grade.failure === "aborted"
          ? "gradeCancelled"
          : grade.failure === "invalid-grade"
            ? "invalidGrade"
            : "gradeModel";
  }
}

export function reserve(run: Qualification, suite: Suite, marker: string, create?: () => void) {
  run.admit();
  if (digest(readPrivate(join(suite.directory, "dialogue.json"))) !== suite.log.identity)
    throw Error("Changed qualification journal");
  create?.();
  backup(run.root, suite.split, basename(marker), marker);
}

export function verify(run: Qualification) {
  const unused = new Set(readdirSync(join(run.root, "reservations")));
  const expected = run.suites.flatMap(({ split, data }) =>
    data.probes.map(({ id }) => ({ split, id })),
  );
  const all: Entry[] = [];
  const usage = run.suites.map((suite) => {
    const { directory, split, data, log } = suite;
    const before = inventory(directory);
    if (digest(readPrivate(join(directory, "dialogue.json"))) !== log.identity)
      throw Error("Changed qualification journal");
    const { cases, summary } = verifiedDialogue(directory, log, data);
    const { chat, judge } = summary;
    if (judge.version !== null && judge.version !== "originals-v2")
      throw Error("Unexpected qualification rubric");
    const byId = new Map<string, Entry>();
    for (const [i, item] of cases.entries()) {
      verifyResultSeal(run.root, split, log.file(item.id, "result"), unused);
      verifyResultSeal(run.root, split, log.file(item.id, "grade-result"), unused);
      const row: Entry = {
        ...item,
        split,
        kind: data.probes[i]!.kind,
        dry: existsSync(log.file(item.id, "grade-dry")),
      };
      outcome(suite, row);
      all.push(row);
      byId.set(item.id, row);
    }
    for (const name of readdirSync(directory)) {
      const match = /^([a-zA-Z0-9_-]+)\.(attempt|round-\d+|grade-attempt)\.json$/.exec(name);
      if (!match) continue;
      const state = byId.get(match[1]!)!.state;
      const key = backupName(split, name);
      // A sudden exit between the exclusive marker and its backup is
      // terminal too. It must have no completed result for that stage.
      if (!unused.delete(key)) {
        if (state === (match[2] === "grade-attempt" ? "gradeInterrupted" : "interrupted")) continue;
        throw Error("Missing independent reservation");
      }
      backup(run.root, split, name, join(directory, name), true);
    }
    if (inventory(directory) !== before) throw Error("Changed qualification journal");
    return {
      split,
      chat: {
        calls: chat.calls,
        interruptedReservations: chat.interruptedReservations,
        input: chat.input,
        cached: chat.cached,
        output: chat.output,
        unknownUsage: chat.unknownUsage,
        modelMs: chat.modelMs,
        guardMs: chat.guardMs,
        toolMs: chat.toolMs,
        toolCalls: chat.toolCalls,
        toolErrors: chat.toolErrors,
        reads: chat.reads,
        citations: chat.citations,
      },
      judge: {
        calls: judge.calls,
        input: judge.input,
        cached: judge.cached,
        output: judge.output,
        unknownUsage: judge.unknownUsage,
        ms: judge.ms,
        wrongAction: judge.wrongAction,
      },
    };
  });
  if (unused.size) throw Error("Orphan qualification reservation");
  const stage = phase(expected, all);
  return {
    stage,
    final:
      stage === "complete"
        ? {
            ...aggregate(expected, all),
            candidate: run.candidate,
            assignment: run.binding,
            judge: "originals-v2",
            clock: { dated: "arrival-cutoff-utc", gateway: "wall" },
            usage,
          }
        : { status: "pending" },
  };
}
