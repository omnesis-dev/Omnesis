// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { Formats } from "../../app/formats.js";

export const judgement = z.looseObject({
  lane: z.string().nullish(),
  verdict: z.string(),
  score: z.number().nullish(),
  threshold: z.number().nullish(),
  enforced: z.boolean().nullish(),
  /** Milliseconds since 1970. */
  createdAt: z.number().nullish(),
});
export type Judgement = z.infer<typeof judgement>;

/** What the library's merge judge decided, in words: "Judge: same person (0.92, needs 0.80)". */
export function judgeNote(
  formats: Formats,
  { lane, verdict, score, threshold, enforced }: Judgement,
): string {
  const word = (): string => {
    if (verdict === "unavailable") return "not judged yet";
    switch (lane) {
      case "merge":
        return enforced ? "same person" : "would merge";
      case "distinct":
        return enforced ? "different people" : "would dismiss";
      case "merge-held":
        return "same person, held back by a safeguard";
      case "distinct-held":
        return "different, not applied";
      default:
        return "unsure";
    }
  };
  const digits = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  const scores = [
    typeof score === "number" && formats.number(score, digits),
    typeof threshold === "number" && `needs ${formats.number(threshold, digits)}`,
  ].filter(Boolean);
  return `Judge: ${word()}${scores.length > 0 ? ` (${scores.join(", ")})` : ""}`;
}
