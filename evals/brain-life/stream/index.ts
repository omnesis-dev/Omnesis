// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { radioDocuments, radioQuestions } from "./radio.js";
import { flatDocuments, flatQuestions } from "./flat.js";
import { officeDocuments, officeQuestions } from "./office.js";
import { weekendsDocuments, weekendsQuestions } from "./weekends.js";
import type { StreamDocument, StreamQuestion } from "./types.js";

export type { StreamDocument, StreamQuestion } from "./types.js";

// Arrival is when a reader first sees a record. Keep the source time intact
// for judging which event came first, even if an older source syncs later.
export const streamDocuments: StreamDocument[] = [
  ...radioDocuments,
  ...flatDocuments,
  ...officeDocuments,
  ...weekendsDocuments,
].sort((a, b) => Date.parse(a.arrived ?? a.at) - Date.parse(b.arrived ?? b.at));

export const streamQuestions: StreamQuestion[] = [
  ...radioQuestions,
  ...flatQuestions,
  ...officeQuestions,
  ...weekendsQuestions,
].sort((a, b) => Date.parse(a.asOf) - Date.parse(b.asOf));
