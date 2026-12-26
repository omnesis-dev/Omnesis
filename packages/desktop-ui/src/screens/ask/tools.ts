// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { documentsIn, fields, list, words, type DocRef, type ToolResult } from "./events.js";
import type { SymbolName } from "../../protocol/shapes.js";

/**
 * How a call to a tool appears: `ephemeral` cards leave by themselves, `persistent` ones stay,
 * `citation` calls add to the sources, `subagent` calls start a researcher, and `silent` ones are
 * never drawn.
 */
export interface ToolCard {
  readonly presentation: "ephemeral" | "persistent" | "citation" | "subagent" | "silent";
  readonly label?: string;
  readonly symbol?: SymbolName;
}

const passing = (label: string, symbol: SymbolName): ToolCard => ({
  presentation: "ephemeral",
  label,
  symbol,
});

/** The table every client follows; its test compares it with the one the library publishes. */
export const toolCards: Readonly<Record<string, ToolCard>> = {
  search_many: passing("Search", "search"),
  search_documents: passing("Search", "search"),
  fetch_many: passing("Open document", "document"),
  fetch_document: passing("Open document", "document"),
  knowledge_fetch: passing("Read wiki page", "library"),
  run_sql: passing("Run SQL", "database"),
  trace_connections: passing("Trace connections", "connection"),
  entity_context: passing("Gather context", "connection"),
  lookup_people: passing("Find people", "people"),
  count_messages: passing("Count messages", "people"),
  lookup_document_by_url: passing("Look up URL", "link"),
  search_loops: passing("Search loops", "checklist"),
  fetch_loop: passing("Open loop", "checklist"),
  list_loops: passing("List loops", "checklist"),
  temporal_query: passing("Check dates", "calendar"),
  annotate: { presentation: "citation" },
  annotate_many: { presentation: "citation" },
  cite_record: { presentation: "citation" },
  spawn_subagent: { presentation: "subagent" },
  join_subagents: { presentation: "silent" },
  plan: { presentation: "silent" },
  watches_list: { presentation: "silent" },
  watch_get: { presentation: "silent" },
  watch_probe: passing("Test watch", "watch"),
  watch_create: { presentation: "persistent", symbol: "watch" },
  watch_update: { presentation: "persistent", symbol: "watch" },
  watch_delete: { presentation: "persistent", label: "Delete watch", symbol: "watch" },
  task_list: passing("Check tasks", "checklist"),
  task_create: passing("Add a task", "checklist"),
  task_update: passing("Update a task", "checklist"),
  task_undo: passing("Undo a task change", "checklist"),
  conversation_memory_evidence: passing("Prepare memory", "memory"),
  annotation_search: passing("Search memory", "memory"),
  annotate_durable: passing("Remember document", "memory"),
  annotation_revise: passing("Update document memory", "memory"),
  annotation_retract: passing("Forget document memory", "memory"),
  annotation_supersede: passing("Replace document memory", "memory"),
  annotate_person: passing("Remember person", "memory"),
  person_annotation_revise: passing("Update person memory", "memory"),
  person_annotation_retract: passing("Forget person memory", "memory"),
  person_annotation_supersede: passing("Replace person memory", "memory"),
  open_loop_search: passing("Search loops", "checklist"),
  open_loop_fetch: passing("Open loop", "checklist"),
  open_loop_create: passing("Create loop", "checklist"),
  open_loop_update: passing("Update loop", "checklist"),
  open_loop_delete: passing("Delete loop", "checklist"),
  open_loop_ledger_append: passing("Note on loop", "checklist"),
  observation_list: passing("List brief items", "notification"),
  observation_note: passing("Note brief item", "notification"),
  observation_withdraw: passing("Withdraw brief item", "notification"),
  observation_suppress: passing("Mute brief item", "notification"),
  temporal_annotation_add: passing("Add date note", "calendar"),
  temporal_annotation_update: passing("Update date note", "calendar"),
  temporal_annotation_delete: passing("Remove date note", "calendar"),
  notes_append: passing("Append notes", "note"),
  notes_edit: passing("Edit notes", "note"),
  notes_rewrite: passing("Rewrite notes", "note"),
  schedule_agent_run: passing("Schedule follow-up", "clock"),
  knowledge_list: passing("List wiki pages", "library"),
  knowledge_links: passing("Read wiki links", "library"),
  knowledge_link: passing("Link wiki pages", "library"),
  knowledge_history: passing("Read wiki history", "library"),
  knowledge_reference: passing("Check references", "library"),
  knowledge_evidence: passing("Record evidence", "library"),
  knowledge_candidates: passing("Review page ideas", "library"),
  knowledge_candidate_decide: passing("Decide on a page idea", "library"),
  knowledge_propose_page: passing("Propose wiki page", "library"),
  knowledge_save: passing("Save wiki page", "library"),
  knowledge_edit: passing("Edit wiki page", "library"),
  knowledge_retire: passing("Retire wiki page", "library"),
};

/** Tools that only assistants with Direct access call. */
const directTitles: Readonly<Record<string, string>> = {
  list_sources: "List sources",
  list_tables: "List tables",
};

/** What a tool does, in a record of its calls. A tool this version does not know keeps its name. */
export const toolTitle = (tool: string): string =>
  toolCards[tool]?.label ?? directTitles[tool] ?? tool;

/** Names that older conversations carry for a tool. */
const RENAMED: Readonly<Record<string, string>> = {
  time_index_query: "temporal_query",
  time_index_add: "temporal_annotation_add",
  time_index_update: "temporal_annotation_update",
  time_index_delete: "temporal_annotation_delete",
};

/** Calls that do several things at once, each with a card of its own that reads as this tool. */
const BATCHES: Readonly<Record<string, string>> = {
  search_many: "search_documents",
  fetch_many: "fetch_document",
};

/** A question to the owner is asked by the composer, not by a card. */
const CLARIFICATION: ToolCard = { presentation: "silent" };

export function toolCard(tool: string): ToolCard {
  if (tool === "ask_clarification") return CLARIFICATION;
  const known = toolCards[RENAMED[tool] ?? tool];
  if (known) return known;
  const readable = tool.replaceAll("_", " ").trim();
  return passing(readable.slice(0, 1).toUpperCase() + readable.slice(1), "tools");
}

export const batchOf = (tool: string): string | undefined => BATCHES[tool];

/** The arguments of each item of a batch, in order. */
export const batchItems = (args: unknown): readonly unknown[] =>
  list(Object.values(fields(args)).find(Array.isArray));

/** What a call works on, in the owner's words where there are any. */
export function toolArgument(args: unknown, summary: string | undefined): string {
  const given = fields(args);
  for (const name of ["query", "question", "url", "title", "sql", "name"]) {
    const value = words(given[name]);
    if (value) return value.slice(0, 200);
  }
  // A summary that is an identifier or raw arguments tells the owner nothing.
  const text = words(summary);
  return /^[{[]/.test(text) || /^[\w-]{16,}$/.test(text) ? "" : text.slice(0, 200);
}

/** The one source a call is limited to, by its filter or by a `source:` term in its query. */
export function toolScope(args: unknown): string | undefined {
  const given = fields(args);
  const named = list(fields(given.filters).sourceIds).filter(
    (id): id is string => typeof id === "string" && id !== "",
  );
  if (named.length > 0) return named.length === 1 ? named[0] : undefined;
  const terms = words(given.query)
    .split(" ")
    .filter((term) => /^source:./i.test(term))
    .map((term) => term.slice("source:".length).replace(/^["']+|["']+$/g, ""));
  const scoped = new Set(terms.filter(Boolean));
  return scoped.size === 1 ? [...scoped][0] : undefined;
}

export interface ToolLine {
  readonly text: string;
  readonly sourceId?: string;
  readonly symbol?: SymbolName;
  /** The document the line names. */
  readonly documentId?: string;
}

const MAX_LINES = 12;
const MAX_BODY_LINES = 10;

function cell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return String(Math.round(value * 100) / 100);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** What a finished call shows passing by, one line after another. */
export function toolLines(result: ToolResult): ToolLine[] {
  const lines: ToolLine[] = [];
  const add = (value: unknown, from: Omit<ToolLine, "text">): void => {
    const text = words(value);
    if (text && lines.length < MAX_LINES) lines.push({ text: text.slice(0, 200), ...from });
  };
  switch (result.kind) {
    case "document": {
      for (const ref of documentsIn(result)) {
        add(ref.title, { sourceId: ref.sourceId, documentId: ref.documentId });
      }
      const content = fields(result.document).content;
      const body =
        typeof content === "string" ? content.split("\n").filter((line) => line.trim()) : [];
      for (const line of body.slice(0, MAX_BODY_LINES)) add(line, { symbol: "document" });
      break;
    }
    case "sql.rows":
      for (const row of list(result.rows)) {
        add(list(row).map(cell).join(" · "), { symbol: "database" });
      }
      break;
    case "person.results":
      for (const person of list(result.results)) {
        add(fields(person).displayName, { symbol: "person" });
      }
      break;
    case "event_trail.built":
      for (const event of list(result.events)) {
        const { doc, record } = fields(event);
        if (doc) {
          const { documentId, sourceId, title } = doc as DocRef;
          add(title, { sourceId, documentId });
        } else add(fields(record).title, { symbol: "database" });
      }
      break;
    case "loops.searched":
      for (const loop of list(result.loops)) add(fields(loop).title, { symbol: "checklist" });
      break;
    case "loop.fetched":
      add(fields(result.loop).title, { symbol: "checklist" });
      break;
    default:
      for (const ref of documentsIn(result)) {
        add(ref.title ?? fields(ref).snippet, {
          sourceId: ref.sourceId,
          documentId: ref.documentId,
        });
      }
  }
  return lines;
}
