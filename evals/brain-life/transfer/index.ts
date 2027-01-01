// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { tripsDocuments, tripsQuestions } from "./trips.js";
import { editionsDocuments, editionsQuestions } from "./editions.js";
import { yardDocuments, yardQuestions } from "./yard.js";
import { accountsDocuments, accountsQuestions } from "./accounts.js";
import { readingsDocuments, readingsQuestions } from "./readings.js";
import type { StreamDocument, StreamQuestion } from "../stream/types.js";

// Availability follows receipt time. The original timestamp remains the date of the evidence.
export const transferDocuments: StreamDocument[] = [
  ...tripsDocuments,
  ...editionsDocuments,
  ...yardDocuments,
  ...accountsDocuments,
  ...readingsDocuments,
].sort((a, b) => Date.parse(a.arrived ?? a.at) - Date.parse(b.arrived ?? b.at));

export const transferQuestions: StreamQuestion[] = [
  ...tripsQuestions,
  ...editionsQuestions,
  ...yardQuestions,
  ...accountsQuestions,
  ...readingsQuestions,
].sort((a, b) => Date.parse(a.asOf) - Date.parse(b.asOf));

// The transfer challenge extends the timeline into the following months.
// Keep the entire independent storyline sealed while tuning. The final
// examination adds those sources back against the same competing history.
export function transferPool(split: string) {
  if (!split.startsWith("stream-transfer-")) return [];
  if (split === "stream-transfer-holdout") return transferDocuments;
  if (split !== "stream-transfer-dev") throw Error("Unknown transfer set");
  const sealed = new Set(readingsDocuments.map((d) => d.id));
  return transferDocuments.filter((d) => !sealed.has(d.id));
}
