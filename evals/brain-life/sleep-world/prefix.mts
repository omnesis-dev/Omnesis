// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Host-only entry point. No evaluator, proof, option list or answer imports.
// Dispatch only a prefix or the current stage. The host retains the calendar.
import { locate } from "./registry.mjs";
import { questions } from "./questions.mjs";
import type { Split } from "./material.mjs";
export { schedule, world, checkpoint } from "./writer.mjs";
export { prefix, type Split, type Row, type Stage, type World } from "./material.mjs";

/** Host-only. Withhold this and the offer until after the final sleep. */
export function question(split: Split, id: string): string {
  const text = questions[split][locate(split, id).life.slug];
  if (!text) throw Error("Missing sleep-world question");
  return text;
}

export function prompt(split: Split, id: string): string {
  return (
    question(split, id) +
    " Respond with the single offered name only. If the records do not determine a unique match, respond UNKNOWN. Either way cite the deciding originals, including the offer, with exact quotes."
  );
}
