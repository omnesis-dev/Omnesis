// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The slice of the ontology one watch's meaning rests on.
 *
 * A watch is re-stamped across an ontology move only when nothing it takes from
 * the entries its validation consulted has changed since it was approved.
 * A source's entry is recorded whole, and a source's `items` declaration is
 * part of it — which is right for a watch with an item node on that source,
 * whose every predicate is checked against the declaration, and wrong for
 * every other watch: nothing but an item node reads it, so a source that
 * starts declaring items has changed nothing a document-event watch means.
 * Holding such a watch for review would stop it over a purely additive
 * declaration.
 *
 * So each watch is validated through a view that shows a source's `items`
 * only where one of the watch's own item nodes names that source. What the
 * view hides the validator cannot have read, so the recorded surface stays the
 * whole of what the answer rested on; and for a source an item node does name,
 * the declaration is recorded and any change to it holds the watch.
 *
 * Every place that records or compares a watch's surface reads it through
 * {@link watchSurfaceReading}. Two readings of one watch through different
 * views would disagree about a source that has items, and the difference
 * would read as the surface having moved.
 */

import { RecordingOntology, WatchUse } from "@omnesis/watch";
import type {
  AnalyticsTableSnapshot,
  DocumentMetadataFieldSpecSnapshot,
  OntologyReads,
  PersonDirectoryEntry,
  SourceOntology,
} from "@omnesis/watch";

/**
 * A recorder over the ontology as this watch reads it.
 *
 * Takes the stored document rather than a parsed watch, because the reading is
 * what validates it: a document this build cannot parse still has to be
 * validated, and its diagnostics are the answer.
 */
export function watchSurfaceReading(dsl: unknown, ontology: OntologyReads): RecordingOntology {
  return new RecordingOntology(new ItemsWhereRead(ontology, itemSourcesOf(dsl)), WatchUse.of(dsl));
}

/**
 * The sources this document's item nodes name.
 *
 * Read from the raw document, tolerating any shape: a node that is not an
 * item node, or whose filter names no source, contributes nothing.
 */
export function itemSourcesOf(dsl: unknown): ReadonlySet<string> {
  const sources = new Set<string>();
  const nodes = (dsl as { watch?: { nodes?: unknown } } | null)?.watch?.nodes;
  if (!Array.isArray(nodes)) return sources;
  for (const raw of nodes) {
    if (typeof raw !== "object" || raw === null) continue;
    const node = raw as { type?: unknown; filter?: { source?: unknown } | null };
    if (node.type !== "source.document_item") continue;
    const named = node.filter?.source;
    for (const id of Array.isArray(named) ? named : [named]) {
      if (typeof id === "string") sources.add(id);
    }
  }
  return sources;
}

/**
 * An ontology whose sources declare items only where the watch reads them.
 *
 * Everything else is the inner ontology's answer, including the fingerprint:
 * the view changes what one watch is shown of a source, not which world the
 * watch is stamped against.
 */
class ItemsWhereRead implements OntologyReads {
  constructor(
    private readonly inner: OntologyReads,
    private readonly itemSources: ReadonlySet<string>,
  ) {}

  get fingerprint(): string {
    return this.inner.fingerprint;
  }

  source(sourceId: string): SourceOntology | undefined {
    const found = this.inner.source(sourceId);
    if (found === undefined || found.profile.items === undefined) return found;
    if (this.itemSources.has(sourceId)) return found;
    // The key is removed rather than set to undefined: a recorded entry is
    // hashed as canonical JSON, where an undefined value is written as null and
    // would differ from the entry of a source that never declared items.
    const { items: _items, ...profile } = found.profile;
    return { ...found, profile };
  }

  sourceIds(): string[] {
    return this.inner.sourceIds();
  }

  unwatchable(sourceId: string): boolean {
    return this.inner.unwatchable(sourceId);
  }

  table(tableName: string): AnalyticsTableSnapshot | undefined {
    return this.inner.table(tableName);
  }

  tableNames(): string[] {
    return this.inner.tableNames();
  }

  person(personId: string): PersonDirectoryEntry | undefined {
    return this.inner.person(personId);
  }

  canonicalPersonId(personId: string): string | undefined {
    return this.inner.canonicalPersonId(personId);
  }

  metadataField(sourceId: string, path: string): DocumentMetadataFieldSpecSnapshot | undefined {
    return this.inner.metadataField(sourceId, path);
  }
}
