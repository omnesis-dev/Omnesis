// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * When a deadline may be read as silence.
 *
 * "Nobody replied by five" is a claim about data that did not arrive, and a
 * clock reaching five does not establish it: the reply may exist and not have
 * been synced. So a timer whose outcome depends on something being absent is
 * held until the host can say that every source able to deliver it has been
 * heard from past the deadline.
 *
 * The plan here is a property of the graph alone. Which sources a filter
 * reaches, and how current each is, belong to the host, which answers through
 * {@link SilencePort}. A replay supplies no port: its journal is the whole of
 * what happened, so its own clock settles every deadline.
 */

import type { TimerRow } from "./state.js";
import type { WatchDefinition, WatchNode } from "../dsl/schema.js";

type DocumentSourceNode = Extract<
  WatchNode,
  { type: "source.document_event" | "source.document_item" }
>;

/** Data whose absence a deadline relies on. */
export type SilenceSubject =
  | {
      readonly kind: "documents";
      /** The node's document filter: the source types or ids and document types it admits. */
      readonly filter: DocumentSourceNode["filter"];
      /** The node matches on embeddings, so a document counts only once indexed. */
      readonly needsIndex: boolean;
    }
  | { readonly kind: "table"; readonly table: string };

export type SilenceVerdict =
  | { readonly established: true }
  | {
      readonly established: false;
      /** The configured sources still to be heard from. */
      readonly waitingOn: readonly string[];
    };

/**
 * Answers from one fixed snapshot, taken before the journal slice was read.
 * Evidence newer than the slice could vouch for a reply the slice lacks.
 */
export interface SilencePort {
  established(subjects: readonly SilenceSubject[], throughMs: number): SilenceVerdict;
}

/** A deadline that has passed and is not settled yet. */
export interface WatchHold {
  readonly nodeId: string;
  readonly key: Readonly<Record<string, unknown>>;
  readonly dueAtMs: number;
  /** Empty when the watch itself is still weighing something it received. */
  readonly waitingOn: readonly string[];
}

export interface SilencePlan {
  readonly kind: TimerRow["kind"];
  readonly subjects: readonly SilenceSubject[];
  /** Nodes that may still be deciding whether an arrival cancels the deadline. */
  readonly weighing: ReadonlySet<string>;
}

/** The inputs of a node, for one that has any. */
function inputsOf(node: WatchNode): Record<string, { role: "arm" | "cancel" }> {
  return "inputs" in node ? node.inputs : {};
}

/** A query that always fires reports what is there; nothing missing changes whether it speaks. */
const ALWAYS_FIRES = /\btrue\s+as\s+"?fires\b/i;

function tablesRead(query: string, tables: readonly string[]): string[] {
  if (ALWAYS_FIRES.test(query)) return [];
  const words = new Set(query.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? []);
  return tables.filter((table) => words.has(table.toLowerCase()));
}

/**
 * The timers of a watch that wait for silence, by node.
 *
 * - A `wait` relies on whatever could still cancel it.
 * - A `wait`, a schedule or a poll relies on the tables read by the queries it
 *   leads to, up to the next node that keeps a deadline of its own.
 */
export function silencePlans(
  watch: WatchDefinition,
  tables: readonly string[],
): Map<string, SilencePlan> {
  const nodes = new Map(watch.nodes.map((node) => [node.id, node]));
  const armedBy = new Map<string, WatchNode[]>();
  for (const node of watch.nodes) {
    for (const [from, input] of Object.entries(inputsOf(node))) {
      if (input.role !== "arm") continue;
      armedBy.set(from, [...(armedBy.get(from) ?? []), node]);
    }
  }

  const queriedAfter = (start: WatchNode): SilenceSubject[] => {
    const found = new Set<string>();
    const seen = new Set<string>();
    const queue = [...(armedBy.get(start.id) ?? [])];
    for (let node = queue.pop(); node; node = queue.pop()) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      if (node.type === "stateful.wait") continue;
      if (node.type === "sql") for (const t of tablesRead(node.query, tables)) found.add(t);
      queue.push(...(armedBy.get(node.id) ?? []));
    }
    return [...found].map((table) => ({ kind: "table", table }));
  };

  const plans = new Map<string, SilencePlan>();
  for (const node of watch.nodes) {
    if (node.type === "source.time") {
      const subjects = queriedAfter(node);
      if (subjects.length > 0) {
        plans.set(node.id, { kind: "tick", subjects, weighing: new Set() });
      }
    } else if (node.type === "sql" && node.timer !== undefined) {
      const subjects: SilenceSubject[] = tablesRead(node.query, tables).map((table) => ({
        kind: "table",
        table,
      }));
      if (subjects.length > 0) {
        plans.set(node.id, { kind: "poll", subjects, weighing: new Set() });
      }
    } else if (node.type === "stateful.wait") {
      const subjects = queriedAfter(node);
      const weighing = new Set<string>();
      const queue = Object.entries(node.inputs)
        .filter(([, input]) => input.role === "cancel")
        .map(([id]) => id);
      for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
        const source = nodes.get(id);
        if (!source || weighing.has(id)) continue;
        weighing.add(id);
        if (source.type === "source.document_event" || source.type === "source.document_item") {
          subjects.push({
            kind: "documents",
            filter: source.filter,
            needsIndex:
              source.type === "source.document_event" && source.recall?.semantic !== undefined,
          });
        } else if (source.type === "source.analytics_row") {
          subjects.push({ kind: "table", table: source.table });
        } else if (source.type === "sql") {
          for (const table of tablesRead(source.query, tables)) {
            subjects.push({ kind: "table", table });
          }
        }
        queue.push(...Object.keys(inputsOf(source)));
      }
      if (subjects.length > 0) plans.set(node.id, { kind: "wait", subjects, weighing });
    }
  }
  return plans;
}
