// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An ontology that remembers what was asked of it.
 *
 * Validate a watch against one of these and {@link RecordingOntology.digest}
 * hashes exactly the entries the validation consulted — the source profiles it
 * resolved a filter against, the tables a SQL node reads, the people a
 * predicate names. Nothing else: an install can grow a source, a table, or
 * fifty thousand contacts without moving it.
 *
 * That is the difference between this and the install-wide fingerprint, and
 * why both exist. The fingerprint is one hash over the whole declared surface,
 * so it moves whenever *anything* does — which makes it a fine alarm ("the
 * world is not the one you were checked against") and a useless answer to the
 * question that follows it ("did the part I depend on move?"). This answers
 * that one, and it answers it as a proof rather than an estimate: two
 * validations over byte-identical consulted entries cannot reach different
 * conclusions, because there is nothing else for a conclusion to be drawn
 * from. `OntologyReads` is what makes that true — it is the whole channel
 * between an ontology and a validation, so recording it records everything.
 *
 * Consequences worth knowing before relying on the digest:
 *
 * - **Entries are recorded whole**, because the validator reads them whole — a
 *   source through the same declared projection the fingerprint hashes, so the
 *   two agree about what changing a source means. A
 *   new column on a table a watch already reads changes the digest even though
 *   the watch never names that column. A digest that moved is therefore a
 *   question rather than an answer: {@link diffSurfaceEntries} says whether
 *   anything the watch takes from those entries moved with it.
 * - **An absence is a recorded answer.** A source a watch names and the
 *   ontology does not have records `null`, so the source *appearing* is a
 *   change, not a coincidence.
 * - **The fingerprint is not recorded.** It is the hash of everything; keeping
 *   it would make every drift look like a change to whatever the watch reads.
 * - **This is the validator's view, not the runtime's.** The engine also reads
 *   the ontology — it re-canonicalizes every person id on every arriving
 *   document, ids no validation ever sees — so the guarantee is precisely that
 *   a *validation* over identical consulted entries reaches identical
 *   conclusions. That is the right scope for the caller this exists for: the
 *   runtime's extra reads are of people, and people are deliberately outside
 *   the fingerprint, so they never produce the drift this is consulted about.
 */

import { createHash } from "node:crypto";
import { canonicalJson, declaredMetadataField, declaredSource } from "./canonical.js";
import { compareUse, type SurfaceUse, type SurfaceUseChange, type WatchUse } from "./use.js";
import type {
  AnalyticsTableSnapshot,
  DocumentMetadataFieldSpecSnapshot,
  OntologyReads,
  PersonDirectoryEntry,
  SourceOntology,
} from "./snapshot.js";

/**
 * What kind of ontology entry a watch validation consulted.
 *
 * Kept small and operator-facing so a diff between the surface a watch was
 * approved against and the surface it sees now can say which source profile,
 * metadata field, analytics table or person entry moved.
 */
export type SurfaceEntryKind =
  "source" | "metadata-field" | "table" | "person" | "source-list" | "table-list";

/** One entry consulted during validation, hashed independently for drift diffs. */
export interface RecordedSurfaceEntry {
  readonly key: string;
  readonly kind: SurfaceEntryKind;
  readonly target: string | null;
  readonly field?: string;
  readonly digest: string;
  /**
   * What the watch takes from the entry. Absent on an entry recorded without
   * knowing the watch, and then any change to the entry counts as one.
   */
  readonly use?: SurfaceUse;
}

export type SurfaceChangeType = "changed" | "added" | "removed";

/** One logical ontology entry that moved between two validations. */
export interface SurfaceChange {
  readonly kind: SurfaceEntryKind;
  readonly target: string | null;
  readonly field?: string;
  readonly change: SurfaceChangeType;
  /**
   * What the watch now takes from the entry that it did not, and the reverse:
   * document types of a source, columns of a table. Present when both
   * validations recorded what the watch takes.
   */
  readonly added?: readonly string[];
  readonly removed?: readonly string[];
}

interface EntryDescriptor {
  readonly kind: SurfaceEntryKind;
  readonly target: string | null;
  readonly field?: string;
}

const SURFACE_KIND_ORDER: Readonly<Record<SurfaceEntryKind, number>> = {
  source: 0,
  "metadata-field": 1,
  table: 2,
  person: 3,
  "source-list": 4,
  "table-list": 5,
};

function hashEntry(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex").slice(0, 32);
}

/**
 * What changed for a watch between the surface it was last approved against and
 * the surface a fresh validation just read. Empty when nothing did, which is
 * the whole condition for letting a still-valid watch carry on.
 *
 * An entry whose text moved counts only if what the watch takes from it did
 * (see `use.ts`). Where either side did not record that, the entry counts: a
 * change that cannot be shown to be irrelevant is a change.
 *
 * Semantic aliases for the same entity (`unwatchable:<id>` beside
 * `source:<id>`, and `canonicalPerson:<id>` beside `person:<id>`) collapse to
 * one change so the operator sees one line per moved entity rather than the
 * validator's internal read breakdown.
 */
export function diffSurfaceEntries(
  previous: readonly RecordedSurfaceEntry[],
  current: readonly RecordedSurfaceEntry[],
): SurfaceChange[] {
  const prevByKey = new Map(previous.map((entry) => [entry.key, entry]));
  const currByKey = new Map(current.map((entry) => [entry.key, entry]));
  const keys = new Set([...prevByKey.keys(), ...currByKey.keys()]);

  const changedKeys = new Map<
    string,
    { entry: RecordedSurfaceEntry; change: SurfaceChangeType; use?: SurfaceUseChange }
  >();
  for (const key of keys) {
    const before = prevByKey.get(key);
    const after = currByKey.get(key);
    if (before && after) {
      if (before.digest === after.digest) continue;
      if (before.use === undefined || after.use === undefined) {
        changedKeys.set(key, { entry: after, change: "changed" });
        continue;
      }
      const use = compareUse(before.use, after.use);
      if (use !== null) changedKeys.set(key, { entry: after, change: "changed", use });
    } else if (after) {
      changedKeys.set(key, { entry: after, change: "added" });
    } else if (before) {
      changedKeys.set(key, { entry: before, change: "removed" });
    }
  }

  const out: SurfaceChange[] = [];
  for (const [key, { entry, change, use }] of changedKeys) {
    if (
      key.startsWith("unwatchable:") &&
      entry.target !== null &&
      changedKeys.has(`source:${entry.target}`)
    ) {
      continue;
    }
    if (
      key.startsWith("canonicalPerson:") &&
      entry.target !== null &&
      changedKeys.has(`person:${entry.target}`)
    ) {
      continue;
    }
    out.push({
      kind: entry.kind,
      target: entry.target,
      ...(entry.field !== undefined ? { field: entry.field } : {}),
      change,
      ...(use && use.added.length > 0 ? { added: use.added } : {}),
      ...(use && use.removed.length > 0 ? { removed: use.removed } : {}),
    });
  }

  return out.sort((left, right) => {
    const kindDiff = SURFACE_KIND_ORDER[left.kind] - SURFACE_KIND_ORDER[right.kind];
    if (kindDiff !== 0) return kindDiff;
    const leftTarget = left.target ?? "";
    const rightTarget = right.target ?? "";
    if (leftTarget !== rightTarget) return leftTarget < rightTarget ? -1 : 1;
    const leftField = left.field ?? "";
    const rightField = right.field ?? "";
    if (leftField !== rightField) return leftField < rightField ? -1 : 1;
    return 0;
  });
}

export class RecordingOntology implements OntologyReads {
  /** Keyed by the question asked, holding the answer given. */
  private readonly consulted = new Map<string, unknown>();
  /** Structured identity of each key, so callers never parse colon-joined keys. */
  private readonly descriptors = new Map<string, EntryDescriptor>();
  /** What the watch takes from each entry, for the entries that say. */
  private readonly uses = new Map<string, SurfaceUse>();

  /** With a `use`, each recorded entry also says what that watch takes from it. */
  constructor(
    private readonly inner: OntologyReads,
    private readonly use: WatchUse | null = null,
  ) {}

  get fingerprint(): string {
    return this.inner.fingerprint;
  }

  source(sourceId: string): SourceOntology | undefined {
    const found = this.inner.source(sourceId);
    // The declared half only, matching what the install-wide fingerprint
    // hashes. The raw entry also carries `providerId`, which appears on a
    // source's first sync — recording it would hold a watch for review because
    // its source produced a document.
    const key = `source:${sourceId}`;
    this.consulted.set(key, found === undefined ? null : declaredSource(found));
    this.descriptors.set(key, { kind: "source", target: sourceId });
    if (found && this.use) this.uses.set(key, this.use.source(found));
    return found;
  }

  sourceIds(): string[] {
    return this.keep("sourceIds", this.inner.sourceIds(), { kind: "source-list", target: null });
  }

  unwatchable(sourceId: string): boolean {
    return this.keep(`unwatchable:${sourceId}`, this.inner.unwatchable(sourceId), {
      kind: "source",
      target: sourceId,
    });
  }

  table(tableName: string): AnalyticsTableSnapshot | undefined {
    const key = `table:${tableName}`;
    const found = this.inner.table(tableName);
    if (found && this.use) this.uses.set(key, this.use.table(found));
    return this.keep(key, found, { kind: "table", target: tableName });
  }

  tableNames(): string[] {
    return this.keep("tableNames", this.inner.tableNames(), { kind: "table-list", target: null });
  }

  person(personId: string): PersonDirectoryEntry | undefined {
    const key = `person:${personId}`;
    const found = this.inner.person(personId);
    if (found && this.use) this.uses.set(key, this.use.person(found));
    return this.keep(key, found, { kind: "person", target: personId });
  }

  canonicalPersonId(personId: string): string | undefined {
    // The answer rather than the chain that produced it. A merge that reroutes
    // the hops without moving the surviving id leaves every watch naming this
    // person meaning precisely what it meant before.
    return this.keep(`canonicalPerson:${personId}`, this.inner.canonicalPersonId(personId), {
      kind: "person",
      target: personId,
    });
  }

  metadataField(sourceId: string, path: string): DocumentMetadataFieldSpecSnapshot | undefined {
    const found = this.inner.metadataField(sourceId, path);
    // The declared half only, as for a source: a field that gains a filter
    // declaration is the same field to every watch that reads it.
    const key = `metadataField:${sourceId}:${path}`;
    this.consulted.set(key, found === undefined ? null : declaredMetadataField(found));
    this.descriptors.set(key, { kind: "metadata-field", target: sourceId, field: path });
    if (found && this.use) this.uses.set(key, this.use.metadataField(found));
    return found;
  }

  /**
   * A hash over everything consulted, in an order that is a function of the
   * questions rather than of when they were asked.
   *
   * Sorted because the validator's traversal order is its own business: two
   * runs over the same watch and the same ontology must agree, and a check
   * reordered inside the validator must not read as the world having moved.
   */
  digest(): string {
    const entries = [...this.consulted.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => `${JSON.stringify(key)}:${canonicalJson(value)}`);
    return createHash("sha256")
      .update(`{${entries.join(",")}}`)
      .digest("hex")
      .slice(0, 32);
  }

  /**
   * Per-entry digests over the exact surface {@link digest} summarizes.
   *
   * Stored beside the combined digest so that when a watch pauses for surface
   * drift, the review screen can name which source profile, metadata field,
   * analytics table, or person entry moved without storing the raw snapshots.
   */
  surfaceEntries(): RecordedSurfaceEntry[] {
    return [...this.consulted.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => {
        const descriptor = this.descriptors.get(key) ?? { kind: "source" as const, target: key };
        const use = this.uses.get(key);
        return {
          key,
          kind: descriptor.kind,
          target: descriptor.target,
          ...(descriptor.field !== undefined ? { field: descriptor.field } : {}),
          digest: hashEntry(value),
          ...(use !== undefined ? { use } : {}),
        };
      });
  }

  private keep<T>(key: string, value: T, descriptor: EntryDescriptor): T {
    // `undefined` and `null` both canonicalize to "null", so an absence is
    // recorded as an answer rather than as a question never asked.
    this.consulted.set(key, value ?? null);
    this.descriptors.set(key, descriptor);
    return value;
  }
}
