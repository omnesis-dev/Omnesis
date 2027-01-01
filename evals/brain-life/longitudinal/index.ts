// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { recordsA } from "./records-a.js";
import { questionsA } from "./questions-a.js";
import { recordsB } from "./records-b.js";
import { questionsB } from "./questions-b.js";
import { recordsC } from "./records-c.js";
import { questionsC } from "./questions-c.js";
import { recordsD } from "./records-d.js";
import { questionsD } from "./questions-d.js";

// Keep this challenge separate from development. The dated reader must see
// the evidence available at the question cutoff, including late arrivals.
export const longitudinalDocuments = [...recordsA, ...recordsB, ...recordsC, ...recordsD].sort(
  (a, b) => (a.arrived ?? a.at).localeCompare(b.arrived ?? b.at),
);
export const longitudinalQuestions = [
  ...questionsA,
  ...questionsB,
  ...questionsC,
  ...questionsD,
].sort((a, b) => a.asOf.localeCompare(b.asOf));
