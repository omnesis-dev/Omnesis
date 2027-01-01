// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { words } from "@omnesis/gateway/src/brain/knowledge/orientation-openings.js";
import type { Forecast } from "./forecast.mjs";
import type { History } from "./cases.mjs";

type Page = History["pages"][number];
export const gates = ["all", "title", "property", "question", "contrast", "other"] as const;
export type Gate = (typeof gates)[number];

// Counterfactual only. The model words can veto a proposal already
// qualified by the owner path. They can never supply a record, change
// what was read, or become an answer. A missing prediction abstains.
export function accepts(
  method: Gate,
  q: string,
  page: Page,
  forecasts: ReadonlyMap<string, Forecast>,
  other: Page,
) {
  if (method === "all") return true;
  const literal = q.toLowerCase().includes(page.title.toLowerCase());
  if (method === "title") return literal;
  const f = forecasts.get((method === "other" ? other : page).id);
  if (!f) return false;
  const question = words(q),
    subject = words(page.claims[0].text);
  const gaps = new Set([...question].filter((t) => !subject.has(t)));
  const shared = (t: string, tokens: Set<string>) =>
    [...words(t)].filter((w) => tokens.has(w)).length;
  if (!literal && !shared(f.identity, question)) return false;
  const property = shared(f.property, gaps);
  if (method === "property") return property > 0;
  const positive = Math.max(shared(f.named, gaps), shared(f.described, gaps));
  if (method === "question") return positive > 0;
  return positive > shared(f.unanswered, gaps) && property > 0;
}

export function storage(p: Forecast) {
  return {
    all: Buffer.byteLength(JSON.stringify(p)),
    cue: Buffer.byteLength(JSON.stringify([p.identity, p.property])),
  };
}
