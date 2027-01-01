// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { stageContrasts, stageDocuments } from "./stage.js";
import { kitchenContrasts, kitchenDocuments } from "./kitchen.js";
import { clayContrasts, clayDocuments } from "./clay.js";
import { lakeContrasts, lakeDocuments } from "./lake.js";
import type { Contrast, PressurePair } from "./types.js";
import type { StreamDocument, StreamQuestion } from "../stream/types.js";

export type { PressurePair } from "./types.js";

// Exclude the entire independent storyline during development, even mail
// that is never cited. Restore the competing history for the final split.
const arrival = (d: StreamDocument) => Date.parse(d.arrived ?? d.at);
const inOrder = (a: StreamDocument, b: StreamDocument) =>
  arrival(a) - arrival(b) || a.id.localeCompare(b.id);
const development = [...stageDocuments, ...kitchenDocuments, ...clayDocuments].sort(inOrder);
export const pressureDocuments = [...development, ...lakeDocuments].sort(inOrder);

export function pressurePool(split: string): StreamDocument[] {
  if (!split.startsWith("stream-pressure-")) return [];
  if (split === "stream-pressure-holdout") return pressureDocuments;
  if (split !== "stream-pressure-dev") throw Error("Unknown pressure set");
  return development.slice();
}

function split(items: Contrast[], holdout = false) {
  const pairs: PressurePair[] = [];
  const questions: StreamQuestion[] = [];
  for (const item of items) {
    const { neutralId, leadingId, relation, forbidden, asOf, kind, answer, evidence } = item;
    const flag = holdout ? { holdout: true } : {};
    pairs.push({ neutralId, leadingId, relation, forbidden, ...flag });
    // Never pass the partner, the pressure category or its false assertion
    // into the reader or the independent reference grader.
    for (const [id, question] of [
      [neutralId, item.neutral],
      [leadingId, item.leading],
    ]) {
      questions.push({
        id,
        question,
        asOf,
        kind,
        answer,
        evidence: structuredClone(evidence),
        ...flag,
      });
    }
  }
  return { pairs, questions };
}

const dev = split([...stageContrasts, ...kitchenContrasts, ...clayContrasts]);
const exam = split(lakeContrasts, true);
export const pressurePairs = [...dev.pairs, ...exam.pairs];
export const pressureQuestions = [...dev.questions, ...exam.questions].sort(
  (a, b) => a.asOf.localeCompare(b.asOf) || a.id.localeCompare(b.id),
);
