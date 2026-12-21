// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Source-scoped People options with a fixed, validated identifier snapshot. */
import {
  canonicalFilterIdentifier,
  normalizeEmail,
  readTypedFilterIdentifier,
} from "@omnesis/core";
import { personIdentifiers, type FilterIdentifier } from "@omnesis/types";
import { escapeLike } from "../data/repositories/person-match.js";
import {
  FILTER_MEMBER_SQL_FUNCTION,
  filterPersonKey,
  registerFilterSqlFunctions,
} from "./filter-people.js";
import { SOURCE_FILTER_MAX_ENTRIES } from "./scope-policy.js";
import {
  FILTER_OPTIONS_PAGE,
  type FilterOption,
  type FilterOptionsRequest,
  type FilterOptionsCursor as Cursor,
  type FilterOptionsPage as OptionsPage,
} from "./filter-picker-types.js";
import type Database from "better-sqlite3";
import type { SourceFilterFields } from "./filter-fields.js";
import type { Db } from "../data/types.js";

interface AliasRow {
  alias_type: string;
  alias: string;
}

/**
 * The identifiers a filter can name a known person by: every address and
 * number of the person and of the people merged into them, of the kinds the
 * source declares. `null` when there are more than a filter may hold, so a
 * partial identity is never offered as the whole one.
 */
export function filterPersonIdentifiers(
  db: Db,
  personId: string,
  kinds: readonly string[],
): FilterIdentifier[] | null {
  return personIdentifierReader(db, kinds)(personId);
}

/** {@link filterPersonIdentifiers} for many people, on one prepared statement. */
function personIdentifierReader(
  db: Db,
  kinds: readonly string[],
): (personId: string) => FilterIdentifier[] | null {
  // Walk from the person to their aliases. Left to choose, SQLite starts from
  // every alias of the declared kinds, which reads the whole directory once
  // for each person listed.
  const statement = db.prepare<[string, string], AliasRow>(
    `WITH RECURSIVE members(id) AS (
       SELECT id FROM people WHERE id = ?
       UNION SELECT p.id FROM people p JOIN members m ON p.merged_into = m.id
     )
     SELECT DISTINCT a.alias_type, a.alias FROM members m
       CROSS JOIN person_aliases a INDEXED BY idx_person_aliases_person ON a.person_id = m.id
      WHERE a.alias_type IN (SELECT value FROM json_each(?))
      ORDER BY a.alias_type, a.alias LIMIT ${SOURCE_FILTER_MAX_ENTRIES + 1}`,
  );
  const declared = JSON.stringify(kinds.filter((kind) => kind === "email" || kind === "phone"));
  return (personId) => canonicalIdentifiers(statement.all(personId, declared));
}

function canonicalIdentifiers(rows: readonly AliasRow[]): FilterIdentifier[] | null {
  if (rows.length > SOURCE_FILTER_MAX_ENTRIES) return null;
  const found = new Map<string, FilterIdentifier>();
  for (const row of rows) {
    const type = row.alias_type === "email" ? "email" : "phone";
    const identifier = canonicalFilterIdentifier(type, row.alias);
    // Offering only the remaining aliases could make a new hide-person rule
    // miss this person's records. Keep saved identities intact; omit the option.
    if (identifier && "error" in readTypedFilterIdentifier(type, identifier.value)) return null;
    if (identifier) found.set(filterPersonKey(identifier.type, identifier.value), identifier);
  }
  return [...found.values()].sort(
    (left, right) =>
      left.type.localeCompare(right.type) ||
      (left.value < right.value ? -1 : left.value > right.value ? 1 : 0),
  );
}

/** One record a person's display name can come from, with its names as `filter-names.ts` stores them. */
interface NamedRecord {
  id: string;
  names: string | null;
}

interface MentionReader {
  /** The metadata of the records a person is named from, in order. */
  metadata(personId: string): string[];
  /** The same records with their stored names, `null` where none are stored. */
  names(personId: string): NamedRecord[];
  /** The metadata of records picked by {@link names}, each read as it is asked for. */
  metadataOf(records: readonly NamedRecord[]): Iterable<string>;
}

/**
 * Whether none of these records can name the person by a text holding `query`,
 * given in lower case. False when a record's names are not stored, so the
 * caller reads the records themselves.
 */
function namesRuleOut(records: readonly NamedRecord[], query: string): boolean {
  return records.every(({ names }) => names !== null && !names.includes(query));
}

function sourceMentionReader(db: Db, sourceId: string): MentionReader {
  // Seek this identity's memberships, then sample the first eight stored rows.
  // Pick their ids before reading metadata so neither a sort nor a different
  // join order turns one label lookup into a scan of the account's documents.
  const picked = `WITH RECURSIVE identities(id) AS (
       SELECT ? UNION SELECT child.id FROM people child JOIN identities parent ON child.merged_into = parent.id
     ), source_documents AS MATERIALIZED (
       SELECT dp.document_id, dp.rowid AS ordinal FROM identities identity
       CROSS JOIN document_people dp INDEXED BY idx_document_people_person_source
         ON dp.person_id = identity.id AND dp.source_id = ?
       WHERE EXISTS (SELECT 1 FROM documents present WHERE present.id = dp.document_id)
       ORDER BY dp.rowid LIMIT 8
     )`;
  const metadata = db.prepare<[string, string], { metadata: string }>(
    `${picked} SELECT d.metadata FROM source_documents picked
       CROSS JOIN documents d ON d.id = picked.document_id ORDER BY picked.ordinal`,
  );
  // Prepared on first use: most reads never consult the names.
  let names: Database.Statement<[string, string], NamedRecord> | undefined;
  let one: Database.Statement<[string], { metadata: string }> | undefined;
  return {
    metadata: (personId) => metadata.all(personId, sourceId).map((row) => row.metadata),
    names: (personId) => {
      names ??= db.prepare<[string, string], NamedRecord>(
        `${picked} SELECT picked.document_id AS id, n.names FROM source_documents picked
           CROSS JOIN documents d ON d.id = picked.document_id
           LEFT JOIN document_filter_names n ON n.seq = d.rowid ORDER BY picked.ordinal`,
      );
      return names.all(personId, sourceId);
    },
    *metadataOf(records) {
      one ??= db.prepare<[string], { metadata: string }>(
        "SELECT metadata FROM documents WHERE id = ?",
      );
      for (const { id } of records) {
        const row = one.get(id);
        if (row) yield row.metadata;
      }
    },
  };
}

/**
 * How many lookups of stored names one read may lose. One that rules a person
 * out saves reading their records and earns another; the rest were for
 * nothing. A read that runs out goes on without the names, so a store whose
 * names are mostly missing, or a text most of them hold, costs a read no more
 * than this many lookups.
 */
const NAME_LOOKUP_CREDIT = 8;

/** Whether a directory label is only a number or an address, which a record's name can replace. */
function isBareIdentifier(label: string): boolean {
  return (
    canonicalFilterIdentifier("phone", label) !== null ||
    canonicalFilterIdentifier("email", label) !== null
  );
}

/** Prefer a source's named mention when the directory knows only a number. */
function sourcePersonLabel(
  mentions: MentionReader,
  personId: string,
  picked: readonly NamedRecord[] | null,
  label: string,
  identifiers: FilterIdentifier[],
): string {
  if (!isBareIdentifier(label)) return label;
  const keys = new Set(
    identifiers.map((identifier) => filterPersonKey(identifier.type, identifier.value)),
  );
  for (const text of picked ? mentions.metadataOf(picked) : mentions.metadata(personId)) {
    let metadata: { people?: unknown };
    try {
      metadata = JSON.parse(text) as { people?: unknown };
    } catch {
      continue;
    }
    if (!Array.isArray(metadata?.people)) continue;
    for (const mention of metadata.people as unknown[]) {
      if (typeof mention !== "object" || mention === null) continue;
      const name = (mention as { name?: unknown }).name;
      if (
        typeof name !== "string" ||
        !name.trim() ||
        canonicalFilterIdentifier("phone", name) ||
        canonicalFilterIdentifier("email", name)
      )
        continue;
      let aliases;
      try {
        aliases = personIdentifiers(mention);
      } catch {
        continue;
      }
      if (
        aliases.some((alias) => {
          if (alias.kind !== "phone" && alias.kind !== "email") return false;
          const identifier = canonicalFilterIdentifier(alias.kind, alias.value);
          return identifier && keys.has(filterPersonKey(identifier.type, identifier.value));
        })
      )
        return name.trim();
    }
  }
  return label;
}

export function personOptions(
  db: Db,
  request: FilterOptionsRequest,
  fields: SourceFilterFields,
  after: Cursor | null,
): OptionsPage | null {
  if (fields.state !== "declared" || fields.person?.state !== "ready") return null;
  registerFilterSqlFunctions(db);
  const kinds = fields.person.filter.identifiers;
  const query = (request.q ?? "").trim();
  const params = {
    sourceId: request.sourceId,
    memberField: fields.person.filter.membersOf ?? null,
    kinds: JSON.stringify(kinds),
    name: `%${escapeLike(query.toLowerCase())}%`,
    alias: `%${escapeLike(normalizeEmail(query))}%`,
    afterLabel: after?.label ?? null,
    afterId: after?.id ?? "",
  };
  const match = `(lower(p.canonical_name) LIKE @name ESCAPE '\\'
    OR EXISTS (WITH RECURSIVE identities(id) AS (
      SELECT p.id UNION SELECT child.id FROM people child JOIN identities parent ON child.merged_into = parent.id
    ) SELECT 1 FROM person_aliases a JOIN identities identity ON identity.id = a.person_id
       WHERE lower(a.alias) LIKE @alias ESCAPE '\\'))`;
  const statement = db.prepare<[typeof params], { id: string; label: string; matches: number }>(
    `WITH roster_keys(key) AS MATERIALIZED (
         SELECT DISTINCT m.identifier_type || ':' || m.identifier_value
           FROM source_filter_lists l
           JOIN source_filter_item_members m ON m.source_id = l.source_id AND m.field = l.field
             AND m.device_id = l.device_id AND m.generation = l.generation
          WHERE @memberField IS NOT NULL AND l.source_id = @sourceId AND l.field = @memberField
       ), roster_people(id) AS MATERIALIZED (
         SELECT DISTINCT a.person_id FROM person_aliases a
           JOIN json_each(${FILTER_MEMBER_SQL_FUNCTION}(a.alias_type, a.alias, @kinds)) k
           JOIN roster_keys r ON r.key = k.value
          WHERE @memberField IS NOT NULL AND a.alias_type IN (SELECT value FROM json_each(@kinds))
       )
       SELECT p.id AS id, p.canonical_name AS label, ${match} AS matches FROM people p
        WHERE p.merged_into IS NULL
          AND EXISTS (
            WITH RECURSIVE identities(id) AS (
              SELECT p.id UNION SELECT child.id FROM people child JOIN identities parent
                ON child.merged_into = parent.id
            )
            SELECT 1 FROM identities identity WHERE
              EXISTS (SELECT 1 FROM document_people dp
                       WHERE dp.person_id = identity.id AND dp.source_id = @sourceId)
              OR identity.id IN (SELECT id FROM roster_people)
          )
          AND (${match} OR p.canonical_name GLOB '+[0-9]*' OR p.canonical_name LIKE '%@%')
          AND (@afterLabel IS NULL
               OR p.canonical_name COLLATE NOCASE > @afterLabel
               OR (p.canonical_name COLLATE NOCASE = @afterLabel AND p.id > @afterId))
        ORDER BY p.canonical_name COLLATE NOCASE, p.id`,
  );
  const readIdentifiers = personIdentifierReader(db, kinds);
  const mentions = sourceMentionReader(db, request.sourceId);
  const accepted: Array<{ item: FilterOption; cursor: Cursor }> = [];
  // Bare-address directory entries may acquire their display name from the
  // source. Apply the query to that name before deciding the page boundary.
  const wanted = query.toLowerCase();
  let credit = NAME_LOOKUP_CREDIT;
  for (const row of statement.iterate(params)) {
    // What needs no records comes first: some of these people are on very many.
    const identifiers = readIdentifiers(row.id);
    if (!identifiers || identifiers.length === 0) continue;
    // Listed only under a name their records give them, so the stored names
    // settle most of these without opening a record.
    let picked: NamedRecord[] | null = null;
    if (!row.matches && !row.label.toLowerCase().includes(wanted)) {
      if (!isBareIdentifier(row.label)) continue;
      if (credit > 0) {
        picked = mentions.names(row.id);
        if (namesRuleOut(picked, wanted)) {
          credit++;
          continue;
        }
        credit--;
      }
    }
    const label = sourcePersonLabel(mentions, row.id, picked, row.label, identifiers);
    if (!row.matches && !label.toLowerCase().includes(wanted)) continue;
    accepted.push({
      item: {
        ref: { capability: "person", label, identifiers },
        label,
        shortLabel: label,
        count: 0,
        personId: row.id,
      },
      cursor: { label: row.label, device: "", id: row.id },
    });
    if (accepted.length > FILTER_OPTIONS_PAGE) break;
  }
  return {
    items: accepted.slice(0, FILTER_OPTIONS_PAGE).map((entry) => entry.item),
    ...(accepted.length > FILTER_OPTIONS_PAGE
      ? { next: accepted[FILTER_OPTIONS_PAGE - 1]!.cursor }
      : {}),
  };
}
