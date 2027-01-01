// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { checkModel, modelStamp, withModel } from "./dialogue-bridge.mjs";
import { originalEvidence } from "./dialogue-evidence.mjs";
import { assignment, dryGrade, gradeOnce } from "./dialogue-judge.mjs";
import { settings } from "./dialogue-run.mjs";
import { captureDialogues } from "./dialogue.mjs";
import { openQualification, type Qualification } from "./qualification-input.mjs";
import { reserve as protect, verify } from "./qualification-verify.mjs";
import { captureQueue, judgmentGuard, Pause } from "./qualification-plan.mjs";
import { requireCandidate, sealResult, type Command } from "./qualification-custody.mjs";

type Progress = (stage: "capture" | "grade") => void;

async function capture(run: Qualification, guard: string, progress: Progress) {
  for (const suite of run.suites) {
    const { directory, data, log, rowsFor } = suite;
    const options = settings(["live", directory, "next", guard, "100"], process.env);
    await captureQueue(log.select("next", options.cap), async (admit, settled) => {
      run.admit();
      await captureDialogues(
        options,
        {
          ...log,
          reserve(id, round) {
            admit(id, round);
            const marker = log.file(id, round === 1 ? "attempt" : "round-" + round);
            protect(run, suite, marker, () => log.reserve(id, round));
          },
          finish(record) {
            log.finish(record);
            sealResult(run.root, suite.split, log.file(record.id, "result"));
            progress("capture");
            settled(record);
          },
        },
        data.probes,
        rowsFor,
        run.catalog,
      );
    });
  }
}

// The judge receives exactly one sealed, independently sourced v2 packet
// per eligible conversation. No judgment exists while a chat is pending.
function prepareGrades(run: Qualification) {
  return run.suites.flatMap((suite) => {
    const { data, log } = suite;
    const references = data.references;
    const evidence = originalEvidence(log, data);
    return data.probes.flatMap((probe) => {
      const id = probe.id;
      if (!existsSync(log.file(id, "result")) || log.captured(id).failure) return [];
      const item = assignment(log, probe, references.get(id)!, evidence);
      if (item.key.judge !== "originals-v2") throw Error("Wrong qualification rubric");
      if (item.oversized) return [];
      dryGrade(log, item);
      return existsSync(log.file(id, "grade-attempt")) ? [] : [{ suite, item }];
    });
  });
}

async function grade(run: Qualification, guard: string, progress: Progress) {
  const work = prepareGrades(run);
  if (verify(run).stage !== "grade" || !work.length)
    throw Error("Inconsistent qualification grades");
  run.admit();
  await withModel(guard, async (invoke, check, stop, stamp) => {
    checkModel(run.catalog, stamp);
    if (!check) throw Error("Missing qualification guard");
    for (const { suite, item } of work) {
      let admitted = false;
      const failure = await gradeOnce(
        suite.log,
        item,
        async (...args) => {
          protect(run, suite, suite.log.file(item.key.id, "grade-attempt"));
          admitted = true;
          return invoke(...args);
        },
        judgmentGuard(run.admit, check),
        stop,
      );
      sealResult(run.root, suite.split, suite.log.file(item.key.id, "grade-result"));
      if (!admitted || failure === "aborted" || stop.aborted) throw new Pause();
      progress("grade");
    }
  });
}

export async function qualify(config: Command, location: string, progress: Progress) {
  const run = openQualification(
    config,
    location,
    config.stage === "freeze" ? await modelStamp() : undefined,
  );
  let current = verify(run);
  if (config.stage === "freeze") {
    if (current.stage !== "capture") throw Error("Expected a fresh qualification");
    return { status: "frozen", candidate: run.candidate, assignment: run.binding };
  }
  if (config.stage === "live") {
    try {
      if (current.stage === "capture") {
        await capture(run, config.guard!, progress);
        current = verify(run);
      }
      if (current.stage === "grade") {
        await grade(run, config.guard!, progress);
        current = verify(run);
      }
      if (current.stage !== "complete") throw new Pause();
    } catch (error) {
      if (error instanceof Pause) return { status: "paused" };
      throw error;
    }
  }
  requireCandidate(config.candidate);
  return current.final;
}
