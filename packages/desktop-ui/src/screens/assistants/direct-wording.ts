// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { documentsIn, fields, list, words, type ToolResult } from "../ask/events.js";
import { batchItems, batchOf, toolArgument, toolTitle } from "../ask/tools.js";
import { plural } from "./shared.js";
import type { App } from "../../app/app.js";

/** What one call did, in the words of its record. */
export interface CallWording {
  readonly title: string;
  readonly detail?: string | undefined;
}

const LONGEST_NAME = 80;

/** “Q4 budget”, “ferry” and 2 more */
function named(app: App, names: readonly string[]): string {
  const [first, second, ...rest] = names.map(
    (name) => `“${name.length > LONGEST_NAME ? `${name.slice(0, LONGEST_NAME)}…` : name}”`,
  );
  if (second === undefined) return first ?? "";
  return rest.length === 0
    ? `${first} and ${second}`
    : `${first}, ${second} and ${app.formats.number(rest.length)} more`;
}

/**
 * How a call reads in the list of a session. Until its record is read, and for a call that did not
 * come to an end, that is the name of its tool, which claims nothing about what it did.
 */
export function callWording(
  app: App,
  { tool, outcome }: { readonly tool: string; readonly outcome: string },
  payload: unknown,
): CallWording {
  const { args, result } = fields(payload);
  const asked = (batchOf(tool) ? batchItems(args) : [args])
    .map((item) => toolArgument(item, undefined))
    .filter(Boolean);
  const answer = fields(result) as Partial<ToolResult>;
  const known = typeof answer.kind === "string" ? (answer as ToolResult) : undefined;
  if (outcome === "ok") {
    const found = documentsIn(known);
    if (["search_many", "search_documents"].includes(tool) && asked.length > 0) {
      const counts = known?.kind === "search.batch" || known?.kind === "search.results";
      return {
        title: `Searched for ${named(app, asked)}`,
        detail: counts ? plural(app, found.length, "result") : undefined,
      };
    }
    const titles = found.map(({ title }) => words(title)).filter(Boolean);
    if (["fetch_many", "fetch_document"].includes(tool) && titles.length > 0) {
      return { title: `Read ${named(app, titles)}` };
    }
    if (known?.kind === "sql.rows") {
      return {
        title: toolTitle(tool),
        detail: [asked[0], plural(app, list(known.rows).length, "row")].filter(Boolean).join(" · "),
      };
    }
  }
  return { title: toolTitle(tool), detail: asked.length > 0 ? asked.join(" · ") : undefined };
}
