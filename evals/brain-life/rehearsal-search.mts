// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2027 Adrien Conrath

import { z } from "zod";

// Rehearsals exercise the ordinary search path even when the prompt
// supplied a complete original. Keep appended navigation notes out of
// the query and never turn a search preview into a citable passage.
export function sourceSearch(question: string) {
  const query = question.split("\n\n", 1)[0]!.trim();
  if (!query) throw Error("Missing rehearsal question");
  return { tool: "search_many" as const, arguments: { queries: [{ query, limit: 6 }] } };
}

const completed = z.object({
  kind: z.literal("search.batch"),
  items: z.tuple([z.object({ kind: z.literal("search.results"), results: z.array(z.unknown()) })]),
});

// A successful empty search is a valid attempt. The gateway independently
// checks that a nonempty search reached the original corpus before citation.
export function verifySearch(raw: unknown): void {
  if (!completed.safeParse(raw).success) throw Error("Missing completed rehearsal search");
}
