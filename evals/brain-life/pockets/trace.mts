// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { routingTerms } from "@omnesis/gateway/src/brain/knowledge/routing-terms.js";

const pointer = z.object({
  ref: z.string().startsWith("wiki:"),
  title: z.string(),
  targetClaimId: z.string().optional(),
});
export const rootView = z.object({
  text: z.string().optional(),
  observations: z.array(z.object({ text: z.string() })).optional(),
  relatedPages: z.array(pointer).optional(),
});

/** These benchmark titles contain no brackets. Only consider visible
 * pointers. Use the wording of observations actually in the overview.
 * No page source, answer key, language or private ranking is available. */
export function trace(input: string, question: string) {
  const pages = new Map<string, { title: string; ref: string; order: number }>();
  const observations: string[] = [];
  function add(page: z.infer<typeof pointer>, order = 0) {
    if (pages.has(page.ref) && !order) return;
    pages.set(page.ref, { ...page, order });
  }
  for (const line of input.split("\n")) {
    if (line.startsWith("{")) {
      const view = rootView.safeParse(JSON.parse(line));
      if (!view.success) continue;
      for (const p of view.data.relatedPages ?? []) add(p);
      // Whole overviews can put all their links in a separate
      // directory. Keep their paragraphs separate to avoid borrowing
      // an unrelated subject's vocabulary.
      for (const o of view.data.observations ?? []) observations.push(o.text);
      if (view.data.text) observations.push(...view.data.text.split(/\n\n+/u));
      continue;
    }
    if (!line.includes("wiki:")) continue;
    if (line.startsWith("[[")) {
      for (const [title, ref] of z.array(z.tuple([z.string(), z.string()])).parse(JSON.parse(line)))
        add({ title, ref });
    }
    if (line.includes("knowledge_fetch")) {
      let rank = 1;
      for (const hit of line.matchAll(/\[\{[^[\]]+\}\]/gu)) {
        const batch = z.array(pointer).safeParse(JSON.parse(hit[0]));
        if (batch.success) for (const p of batch.data) add(p, rank++);
      }
    }
  }
  const asked = new Set(routingTerms(question));
  const overlap = (s: string) => routingTerms(s).filter((t) => asked.has(t)).length;
  const sorted = [...pages.values()]
    .map(({ title, ref, order }) => {
      const exact = question.toLowerCase().includes(title.toLowerCase());
      const subject = overlap(title);
      const mentions = observations.filter((s) => s.includes(title));
      const rootMatch = Math.max(0, ...mentions.map((o) => overlap(o.replace(title, ""))));
      const score = Number(exact) * 100 + subject * 4 + rootMatch * 3 + (order ? 1 / order : 0);
      return { title, ref, exact, subject, rootMatch, score, order };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
  const first = sorted[0],
    gap = (first?.score ?? 0) - (sorted[1]?.score ?? 0);
  const hints = [
    !!first?.exact,
    (first?.subject ?? 0) > 0,
    (first?.rootMatch ?? 0) > 0,
    (first?.rootMatch ?? 0) >= 2,
    !!first?.order,
    gap >= 2,
    gap >= 5,
    (sorted[1]?.score ?? 0) >= 3,
    asked.size >= 5,
  ];
  return { pages: sorted, hints };
}
export type Trace = ReturnType<typeof trace>;
