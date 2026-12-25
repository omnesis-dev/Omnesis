// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import type { Formats } from "../../app/formats.js";

export const judgement = z.looseObject({
  lane: z.string().nullish(),
  verdict: z.string(),
  score: z.number().nullish(),
  threshold: z.number().nullish(),
  enforced: z.boolean().nullish(),
  modelId: z.string().nullish(),
  /** Milliseconds since 1970. */
  createdAt: z.number().nullish(),
});
export type Judgement = z.infer<typeof judgement>;

/** What Omnesis makes of two people who may be the same. */
export type Stance = "same" | "different" | "unsure" | "unchecked";

/** What the assistant and the automatic check said about one pair. */
export interface Opinions {
  readonly status?: string | null | undefined;
  readonly adjudicationVerdict?: string | null | undefined;
  readonly judgement?: Judgement | null | undefined;
}

/**
 * A merge the assistant decided takes the pair out of the pending ones, so one
 * that is still there was refused and settled nothing.
 */
const fromVerdict = (verdict: string, status: string | null | undefined): Stance => {
  if (verdict === "distinct") return "different";
  const answered = status === "accepted" || status === "denied";
  return verdict === "merge" && answered ? "same" : "unsure";
};

/** The check's lane is its answer; its `verdict` only says whether the model replied. */
const fromLane = (lane: string | null | undefined): Stance => {
  switch (lane) {
    case "merge":
      return "same";
    case "distinct":
      return "different";
    case "unavailable":
      return "unchecked";
    default:
      return "unsure";
  }
};

/** Undefined when nothing has looked at the pair. An assistant and a check that disagree leave it unsure. */
export function stanceOf({
  status,
  adjudicationVerdict,
  judgement: check,
}: Opinions): Stance | undefined {
  const assistant = adjudicationVerdict ? fromVerdict(adjudicationVerdict, status) : undefined;
  const checked = check ? fromLane(check.lane) : undefined;
  if (assistant && checked && assistant !== checked) return "unsure";
  return assistant ?? checked;
}

/** Whether a group's people start ticked: only when every opinion on it is that they are the same. */
export const startsTicked = (pairs: readonly Opinions[]): boolean =>
  pairs.every((pair) => (stanceOf(pair) ?? "same") === "same");

export const STANCE_SENTENCES: Readonly<Record<Stance, string>> = {
  same: "Omnesis thinks this is the same person.",
  different: "Omnesis thinks these are different people.",
  unsure: "Omnesis isn’t sure and leaves this to you.",
  unchecked: "Omnesis couldn’t check this one.",
};

function outcome({ lane, enforced }: Judgement): string {
  switch (lane) {
    case "merge":
      return enforced ? "Same person, merged" : "Same person, not acted on";
    case "distinct":
      return enforced ? "Different people, dismissed" : "Different people, not acted on";
    case "merge-held":
      return "Same person, held back by a safeguard";
    case "distinct-held":
      return "Different people, held back by a safeguard";
    case "unavailable":
      return "The model did not answer";
    default:
      return "Unsure";
  }
}

/** The check behind a sentence, folded until asked for: its outcome, score and model. */
export function technicalDetails(
  formats: Formats,
  check: Judgement,
  fold: { name: string; expanded: boolean; onToggle: (expanded: boolean) => void },
): UiNode {
  const fact = (title: string, value: string | false | null | undefined): Children =>
    value ? ui.row({ key: title, title, value }) : null;
  const score = (value: number | null | undefined): string | undefined =>
    typeof value === "number"
      ? formats.number(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : undefined;
  return ui.expander(
    { ...fold, title: "Technical details" },
    fold.expanded && [
      fact("Automatic check", outcome(check)),
      fact("Score", score(check.score)),
      fact("Threshold", score(check.threshold)),
      fact("Model", check.modelId),
    ],
  );
}
