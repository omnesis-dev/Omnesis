// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a watch takes from each ontology entry it reads.
 *
 * An entry is a whole description — everything a source or a table declares —
 * and a watch depends on a few facts in it. A watch on calendar events means
 * the same thing when the calendar also starts writing attachments; a watch on
 * anything the calendar writes does not. A {@link SurfaceUse} holds the facts
 * that decide which, so an entry that changed can be told apart from a change
 * to what the watch does.
 *
 * It is consulted only about a watch that still validates, so it leaves out what
 * validation already proves, such as an item flag the watch names being
 * declared, and keeps what can change under a valid watch. Text that only
 * explains (descriptions, spoken aliases, display names) is not in it, because
 * evaluation reads none of it.
 *
 * Where the watch's text leaves room for doubt, the answer is the larger use:
 * a query that may read every column of a table is taken to.
 */

import { watchDslSchema, type WatchNode } from "../dsl/schema.js";
import { readsWholeRows } from "../validator/sql.js";
import { sourceIdsOf } from "../validator/context.js";
import { canonicalJson } from "./canonical.js";
import type {
  AnalyticsTableSnapshot,
  DocumentMetadataFieldSpecSnapshot,
  PersonDirectoryEntry,
  SourceOntology,
} from "./snapshot.js";

/** What one watch takes from one entry. Stored as JSON beside the entry's digest. */
export interface SurfaceUse {
  /** The document types the source writes that the watch takes: those it names, or all of them. */
  readonly documentTypes?: readonly string[];
  /** The columns the watch reads, each with its declaration. */
  readonly columns?: Readonly<Record<string, string>>;
  /** Every other fact the watch depends on, as one comparable value. */
  readonly facts?: unknown;
}

type DocumentNode = Extract<
  WatchNode,
  { type: "source.document_event" } | { type: "source.document_item" }
>;

const isDocumentNode = (node: WatchNode): node is DocumentNode =>
  node.type === "source.document_event" || node.type === "source.document_item";

/** Whether a node's filter lets this document type through. */
function takesType({ filter }: DocumentNode, type: string): boolean {
  return filter.documentType === undefined || [filter.documentType].flat().includes(type);
}

/** `$e.people[role=organizer]`, and a role a filter or a binding names. */
const SELECTED_ROLE = /people\s*\[\s*role\s*=\s*["']?([A-Za-z_]+)/g;

/** `$e.people` with no role picked, which reads everyone on the document. */
const EVERY_ROLE = /\$e\.people(?!\s*\[\s*role)/;

/** Every string a value holds, keys included, one per line. */
function stringsIn(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(stringsIn).join("\n");
  if (value === null || typeof value !== "object") return "";
  return Object.entries(value)
    .map(([key, held]) => `${key}\n${stringsIn(held)}`)
    .join("\n");
}

export class WatchUse {
  /** Everything the watch says, in lower case, for asking whether it mentions a name. */
  private readonly text: string;
  private readonly roles: ReadonlySet<string>;
  private readonly everyRole: boolean;
  /** Whether some query may read columns it does not name. */
  private readonly wholeRows: boolean;
  /** Tables read row by row, where a write to any column can arm the watch. */
  private readonly rowTables: ReadonlySet<string>;

  private constructor(
    private readonly nodes: readonly WatchNode[],
    watch: unknown,
  ) {
    const text = stringsIn(watch);
    this.text = text.toLowerCase();

    this.everyRole = EVERY_ROLE.test(text);
    const roles = new Set<string>([...text.matchAll(SELECTED_ROLE)].map((match) => match[1]!));
    const rowTables = new Set<string>();
    let wholeRows = false;
    for (const node of nodes) {
      if (isDocumentNode(node)) {
        for (const person of node.filter.people ?? []) roles.add(person.role);
        if (node.filter.bind) roles.add(node.filter.bind.role);
      } else if (node.type === "source.analytics_row") {
        // A new column is filled in on rows that already exist, and each of
        // those is an update of the row.
        if (node.op.includes("updated") || /\$e\.row(?![\w.])/.test(stringsIn(node))) {
          rowTables.add(node.table);
        }
        wholeRows ||=
          node.predicate !== undefined && readsWholeRows(`SELECT (${node.predicate}) AS fires`);
      } else if (node.type === "sql") {
        wholeRows ||= readsWholeRows(node.query);
      }
    }
    this.roles = roles;
    this.rowTables = rowTables;
    this.wholeRows = wholeRows;
  }

  /** The uses of this document, or null for one that is not a watch. */
  static of(dsl: unknown): WatchUse | null {
    const parsed = watchDslSchema.safeParse(dsl);
    return parsed.success ? new WatchUse(parsed.data.watch.nodes, parsed.data.watch) : null;
  }

  source(source: SourceOntology): SurfaceUse {
    const { profile } = source;
    const nodes = this.nodes
      .filter(isDocumentNode)
      .filter((node) => sourceIdsOf(node).includes(source.sourceId));
    const items = nodes.some((node) => node.type === "source.document_item")
      ? profile.items
      : undefined;
    return {
      documentTypes: (profile.documentTypes ?? [])
        .filter((type) => nodes.some((node) => takesType(node, type)))
        .sort(),
      facts: {
        roles: (profile.personRoles ?? [])
          .filter((role) => this.everyRole || this.roles.has(role))
          .sort(),
        items: items && { noun: items.noun, authored: items.authored, threaded: items.threaded },
      },
    };
  }

  metadataField(field: DocumentMetadataFieldSpecSnapshot): SurfaceUse {
    const { type, allowedValues, canonicalValues, identifiesPeople } = field;
    return { facts: { type, allowedValues, canonicalValues, identifiesPeople } };
  }

  table(table: AnalyticsTableSnapshot): SurfaceUse {
    const every = this.wholeRows || this.rowTables.has(table.tableName);
    return {
      columns: Object.fromEntries(
        table.columns
          .filter((column) => every || this.mentions(column.name))
          .map(({ name, type, allowedValues, canonicalValues, volatile }) => [
            name,
            canonicalJson({ type, allowedValues, canonicalValues, volatile }),
          ]),
      ),
      facts: { primaryKey: table.primaryKey, semanticTimeColumn: table.semanticTimeColumn },
    };
  }

  person(person: PersonDirectoryEntry): SurfaceUse {
    return { facts: { isSelf: person.isSelf, mergedInto: person.mergedInto } };
  }

  /** Whether the document says this name anywhere, as a word of its own. */
  private mentions(name: string): boolean {
    const wanted = name.toLowerCase();
    if (wanted === "") return true;
    for (let at = this.text.indexOf(wanted); at !== -1; at = this.text.indexOf(wanted, at + 1)) {
      const before = this.text[at - 1] ?? "";
      const after = this.text[at + wanted.length] ?? "";
      if (!/[a-z0-9_]/.test(before) && !/[a-z0-9_]/.test(after)) return true;
    }
    return false;
  }
}

/** What a change to an entry added to and took from the watch. */
export interface SurfaceUseChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

/** The use as it reads back from storage, where a key with no value is gone. */
const stored = (use: SurfaceUse): unknown => JSON.parse(JSON.stringify(use));

/** How what the watch takes from an entry changed, or null when it did not. */
export function compareUse(before: SurfaceUse, after: SurfaceUse): SurfaceUseChange | null {
  if (canonicalJson(stored(before)) === canonicalJson(stored(after))) return null;
  const names = (use: SurfaceUse) => use.documentTypes ?? Object.keys(use.columns ?? {});
  const had = new Set(names(before));
  const has = new Set(names(after));
  return {
    added: [...has].filter((name) => !had.has(name)),
    removed: [...had].filter((name) => !has.has(name)),
  };
}
