// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Document nodes that ask an item's question.
 *
 * A `source.document_event` node with a recall reads a document's text and
 * settles once per document. On a source whose documents are made of items —
 * a day of a chat, a day of notes — that is a condition about one message
 * judged against the whole day: it stays silent after the day's first match
 * and cannot say who wrote what. The same condition on a
 * `source.document_item` node is answered per item.
 *
 * Nothing here decides anything. It names the nodes, so a host can offer the
 * owner a recompilation of a watch that was written before its source
 * declared items.
 */

import type { OntologyReads } from "../ontology/snapshot.js";
import type { WatchDefinition } from "./schema.js";

/**
 * The ids of the document nodes that read text on a source that has items.
 *
 * A node qualifies when all three hold: it carries a `recall`, so its
 * condition is about what the text says; it listens to `created` or `updated`,
 * the only events that carry text; and at least one source it names declares
 * items. A structural document node is left alone — a filter on a document's
 * people or metadata is about the document and is answered correctly there.
 */
export function documentNodesThatShouldReadItems(
  watch: WatchDefinition,
  ontology: OntologyReads,
): string[] {
  const found: string[] = [];
  for (const node of watch.nodes) {
    if (node.type !== "source.document_event") continue;
    if (node.recall === undefined) continue;
    if (!node.filter.event.some((op) => op === "created" || op === "updated")) continue;
    const sources =
      typeof node.filter.source === "string" ? [node.filter.source] : node.filter.source;
    if (sources.some((id) => ontology.source(id)?.profile.items !== undefined)) found.push(node.id);
  }
  return found;
}

/** Whether a watch has any document node that should be an item node instead. */
export function watchShouldReadItems(watch: WatchDefinition, ontology: OntologyReads): boolean {
  return documentNodesThatShouldReadItems(watch, ontology).length > 0;
}
