// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the filter editor reads: the entries a field offers, and what a draft
 * filter would do to an account.
 *
 * Entries come from the list the account's hosts publish for the field: a
 * page of a searchable list, or one level of a tree. People come from the
 * people the gateway already knows, with the identifiers a filter can name
 * them by. Every entry carries the number of records a filter holding only
 * that entry would share, counted with the conditions of the real check.
 *
 * These are pure reads of the corpus. The counts and the preview are read
 * from the account's filter rows (`filter-value-sql.ts`) when they are ready,
 * at a cost that follows the records matched rather than the account's size,
 * and otherwise from every record of the account; either way all of this
 * runs on a reader, never on the thread that serves requests. Pages are
 * bounded.
 */

import { deviceNames, fieldOptions } from "./filter-list-options.js";
import { personOptions } from "./filter-person-options.js";
import {
  type FilterOptions,
  type FilterOptionsRequest,
  type FilterOptionsCursor as Cursor,
} from "./filter-picker-types.js";
export { shortFilterLabel } from "./filter-list-options.js";
export { filterPersonIdentifiers } from "./filter-person-options.js";
export {
  FILTER_OPTIONS_PAGE,
  type FilterOption,
  type FilterOptions,
  type FilterOptionsRequest,
} from "./filter-picker-types.js";

import { createHash } from "node:crypto";
import { canonicalFilterIdentifier, storedSpellings } from "@omnesis/core";
import {
  sourceTypeOf,
  type FilterIdentifier,
  type FilterRef,
  type SourceFilter,
} from "@omnesis/types";
import { filterFieldsFor, type SourceFilterFields } from "./filter-fields.js";
import { getFilterListAncestors, getFilterListItems } from "./filter-lists.js";
import { filterPersonKey, registerFilterSqlFunctions } from "./filter-people.js";
import {
  FILTER_PEOPLE_FIELD,
  compileFieldProbe,
  compileSourceFilter,
  filterDeviceCountsSql,
  filterItemCountsSql,
  filterPersonCountsSql,
  type CompiledFilter,
  type FieldDetail,
  type FilterSql,
} from "./filter-sql.js";
import {
  countFilterVerdicts,
  filterValueDeviceCountsSql,
  filterValueItemCountsSql,
  filterValuePersonCountsSql,
} from "./filter-value-sql.js";
import { filterValueDeclaration, filterValuesReady } from "./filter-values.js";
import {
  SOURCE_FILTER_MAX_ENTRIES,
  sourceFilterEntryCount,
  hasUnreadableFilterIdentifiers,
} from "./scope-policy.js";
import type { Db } from "../data/types.js";

export type FilterEditorResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: "source-not-found" | "unsupported-field" | "invalid-cursor" | "invalid-filter";
    };

export interface FilterPreview {
  /** A retained identifier cannot be checked by this build; owner repair is required. */
  needsRepair?: boolean;
  sourceId: string;
  /** Records of the account. */
  total: number;
  /** Records an agent using the filter could read. */
  visible: number;
  /** Every other record, including the two kinds below. */
  hidden: number;
  /** Hidden because they are older than a field the filter uses. */
  tooOld: number;
  /** Hidden because a detail the filter uses is not known on them. */
  unmatched: number;
  /** The filter's entries, in order, with what each matches on its own. */
  items: Array<SavedFilterEntry & { count: number }>;
}

/** A saved filter entry, named for display. */
export interface SavedFilterEntry {
  ref: FilterRef;
  /** Retained values the current reader cannot judge; owner repair only. */
  unreadableIdentifiers?: string[];
  /** The full name: from the account's list, the saved entry, or the id when neither has one. */
  label: string;
  /**
   * Tree fields: how many nodes sit above the entry in the account's list,
   * which is the index of its noun in the field's `levels` (the last noun
   * names every deeper level). Absent on an entry naming a whole device and
   * on an entry the list does not hold.
   */
  depth?: number;
  /** The entry names something the account's list does not hold. */
  missing?: boolean;
  /**
   * Why the name may be missing: `not-in-list` when the list no longer holds
   * the entry, `list-gone` when the account has no list for the field at all.
   */
  reason?: "not-in-list" | "list-gone";
}

/**
 * Name each saved entry from what the gateway still holds: the account's
 * list for a field entry, the device's name for a whole device, the saved
 * name for a person. Reads only the list, so it works for an account that is
 * no longer connected while its list rows remain.
 */
export function savedFilterEntries(
  db: Db,
  sourceId: string,
  fields: SourceFilterFields,
  refs: readonly FilterRef[],
): SavedFilterEntry[] {
  const listed = db.prepare<[string, string, string], { one: number }>(
    `SELECT 1 AS one FROM source_filter_lists
      WHERE source_id = ? AND field = ? AND device_id = ? AND generation > 0`,
  );
  return refs.map((ref): SavedFilterEntry => {
    if (ref.capability === "person") {
      const unreadableIdentifiers = ref.identifiers
        .filter((identifier) => !canonicalFilterIdentifier(identifier.type, identifier.value))
        .map((identifier) => identifier.value);
      return {
        ref,
        label: ref.label,
        ...(unreadableIdentifiers.length ? { unreadableIdentifiers } : {}),
      };
    }
    if (ref.id === "" && ref.device !== undefined) {
      return { ref, label: deviceNames(db, [ref.device]).get(ref.device) ?? ref.device };
    }
    const key = { sourceId, field: ref.field, deviceId: ref.device ?? "" };
    const entry = getFilterListItems(db, key, [ref.id]).get(ref.id);
    if (!entry) {
      const gone = !listed.get(sourceId, ref.field, ref.device ?? "");
      return { ref, label: ref.id, missing: true, reason: gone ? "list-gone" : "not-in-list" };
    }
    const declared =
      fields.state === "declared"
        ? fields.fields.find((field) => field.path === ref.field)
        : undefined;
    const tree = declared?.state === "ready" && declared.filter.capability === "tree";
    return {
      ref,
      label: entry.label.trim() !== "" ? entry.label : ref.id,
      ...(tree ? { depth: getFilterListAncestors(db, key, ref.id).ids.length } : {}),
    };
  });
}

// ── Cursors ─────────────────────────────────────────────────────────────────

/** A cursor is only good for the listing it came from. */
function cursorScope(request: FilterOptionsRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        request.sourceId,
        request.field,
        (request.q ?? "").trim(),
        request.parentId ?? null,
        request.device ?? null,
        ...(request.includeRelatedRefs === true ? ["related-refs"] : []),
      ]),
    )
    .digest("hex");
}

function encodeCursor(scope: string, cursor: Cursor): string {
  return Buffer.from(JSON.stringify([1, scope, cursor.label, cursor.device, cursor.id])).toString(
    "base64url",
  );
}

/** `null` for no cursor; throws for one that is malformed or belongs to another listing. */
function decodeCursor(raw: string | undefined, scope: string): Cursor | null {
  if (raw === undefined) return null;
  if (raw.length > 8192) throw new Error("Invalid cursor.");
  const value: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  if (!Array.isArray(value) || value.length !== 5) throw new Error("Invalid cursor.");
  const [version, cursorScopeValue, label, device, id] = value as unknown[];
  if (
    version !== 1 ||
    cursorScopeValue !== scope ||
    typeof label !== "string" ||
    typeof device !== "string" ||
    typeof id !== "string"
  ) {
    throw new Error("Invalid cursor.");
  }
  return { label, device, id };
}

// ── Shared pieces ───────────────────────────────────────────────────────────

function sourceFields(db: Db, sourceId: string): SourceFilterFields | null {
  const exists = db.prepare<[string], { one: number }>("SELECT 1 AS one FROM sources WHERE id = ?");
  return exists.get(sourceId) ? filterFieldsFor(db, sourceTypeOf(sourceId)) : null;
}

/** The people-keys of a person entry, with every spelling a stored record may hold. */
function personKeys(identifiers: readonly FilterIdentifier[]): string[] {
  const keys = new Set<string>();
  for (const identifier of identifiers) {
    for (const spelling of storedSpellings(identifier)) {
      keys.add(filterPersonKey(identifier.type, spelling));
    }
  }
  return [...keys];
}

function rowsToCounts(rows: Array<{ idx: number; n: number }>, length: number): number[] {
  const counts = new Array<number>(length).fill(0);
  for (const row of rows) if (row.idx >= 0 && row.idx < length) counts[row.idx] = row.n;
  return counts;
}

/**
 * How many records each entry would share on its own, in the entries' order.
 * One pass over the account per kind of entry, whatever their number.
 */
export function countFilterEntries(
  db: Db,
  sourceId: string,
  fields: SourceFilterFields,
  refs: readonly FilterRef[],
): number[] {
  // One snapshot: whether the filter rows can answer, and their answer.
  return db.transaction(() => countEntries(db, sourceId, fields, refs))();
}

function countEntries(
  db: Db,
  sourceId: string,
  fields: SourceFilterFields,
  refs: readonly FilterRef[],
): number[] {
  registerFilterSqlFunctions(db);
  const values = filterValueDeclaration(fields);
  const ready = filterValuesReady(db, sourceId, values);
  /** The statement from the account's filter rows when they can answer, else from its records. */
  const pick = (fromValues: () => FilterSql | null, fromRecords: () => FilterSql): FilterSql =>
    (ready ? fromValues() : null) ?? fromRecords();
  const counts = new Array<number>(refs.length).fill(0);
  const byField = new Map<string, number[]>();
  refs.forEach((ref, index) => {
    const field = ref.capability === "person" ? FILTER_PEOPLE_FIELD : ref.field;
    byField.set(field, [...(byField.get(field) ?? []), index]);
  });
  for (const [field, indexes] of byField) {
    const probe = compileFieldProbe(sourceId, fields, field);
    if (probe.unusable !== null) continue;
    if (field === FILTER_PEOPLE_FIELD) {
      const entries: Array<[number, string]> = [];
      for (const index of indexes) {
        const ref = refs[index]!;
        if (ref.capability !== "person") continue;
        for (const key of personKeys(ref.identifiers)) entries.push([index, key]);
      }
      if (entries.length === 0) continue;
      const sql = pick(
        () => filterValuePersonCountsSql(probe, values, entries),
        () => filterPersonCountsSql(probe, entries),
      );
      const rows = db.prepare<unknown[], { idx: number; n: number }>(sql.sql).all(...sql.params);
      rowsToCounts(rows, refs.length).forEach((n, index) => {
        if (n > 0) counts[index] = n;
      });
      continue;
    }
    const detail = probe.details[0] as FieldDetail;
    const deviceScoped = detail.spec.scope === "device";
    const entries: Array<[number, string, string]> = [];
    const wholeDevices: Array<[number, string]> = [];
    for (const index of indexes) {
      const ref = refs[index]!;
      if (ref.capability === "person" || ref.capability !== detail.spec.capability) continue;
      if (deviceScoped) {
        if (!ref.device) continue;
        if (ref.id === "") wholeDevices.push([index, ref.device]);
        else entries.push([index, ref.device, ref.id]);
      } else if (ref.device === undefined && ref.id !== "") {
        entries.push([index, "", ref.id]);
      }
    }
    if (entries.length > 0) {
      const sql = pick(
        () => filterValueItemCountsSql(probe, values, entries),
        () => filterItemCountsSql(probe, entries),
      );
      for (const row of db
        .prepare<unknown[], { idx: number; n: number }>(sql.sql)
        .all(...sql.params)) {
        if (row.idx >= 0 && row.idx < counts.length) counts[row.idx] = row.n;
      }
    }
    if (wholeDevices.length > 0) {
      const sql = pick(
        () => filterValueDeviceCountsSql(probe, values),
        () => filterDeviceCountsSql(probe),
      );
      const perDevice = new Map(
        db
          .prepare<unknown[], { device: string; n: number }>(sql.sql)
          .all(...sql.params)
          .map((row) => [row.device, row.n]),
      );
      for (const [index, device] of wholeDevices) counts[index] = perDevice.get(device) ?? 0;
    }
  }
  return counts;
}

/** Count an equivalent group as a union, including records carrying several ids. */
export function countFilterOptionEntries(
  db: Db,
  sourceId: string,
  fields: SourceFilterFields,
  refs: readonly FilterRef[],
  groups?: readonly (readonly FilterRef[])[],
): number[] {
  const counts = countFilterEntries(db, sourceId, fields, refs);
  groups?.forEach((group, index) => {
    if (group.length <= 1) return;
    const compiled = compileSourceFilter(
      {
        sourceId,
        audience: { accessLevel: "picker-preview", capability: "direct" },
        rules: [{ action: "share", match: [...group] }],
        otherwise: "hide",
      },
      fields,
    );
    counts[index] = countFilterVerdicts(db, compiled, fields).R;
  });
  return counts;
}

// ── Options ─────────────────────────────────────────────────────────────────

/**
 * A page of the entries a field offers, with the count of each. Without
 * `withCounts` every count is 0 and the page reads only the account's list,
 * so it is quick on any account; {@link countFilterEntries} fills them in.
 */
export function readFilterOptions(
  db: Db,
  request: FilterOptionsRequest,
  options: { withCounts?: boolean } = {},
): FilterEditorResult<FilterOptions> {
  return db.transaction((): FilterEditorResult<FilterOptions> => {
    const fields = sourceFields(db, request.sourceId);
    if (!fields) return { ok: false, error: "source-not-found" };
    let after: Cursor | null;
    const scope = cursorScope(request);
    try {
      after = decodeCursor(request.cursor, scope);
    } catch {
      return { ok: false, error: "invalid-cursor" };
    }
    const page =
      request.field === FILTER_PEOPLE_FIELD
        ? personOptions(db, request, fields, after)
        : fieldOptions(db, request, fields, after);
    if (!page) return { ok: false, error: "unsupported-field" };
    if (options.withCounts !== false) {
      const counts = countFilterOptionEntries(
        db,
        request.sourceId,
        fields,
        page.items.map((item) => item.ref),
        page.items.map((item) => [item.ref, ...(item.relatedRefs ?? [])]),
      );
      page.items.forEach((item, index) => {
        item.count = counts[index]!;
      });
    }
    return {
      ok: true,
      value: {
        sourceId: request.sourceId,
        field: request.field,
        items: page.items,
        ...(page.next ? { nextCursor: encodeCursor(scope, page.next) } : {}),
      },
    };
  })();
}

// ── Preview ─────────────────────────────────────────────────────────────────

/**
 * What a draft filter would do to an account: how many records it leaves
 * readable, how many it hides and why, and what each entry matches. Counted
 * by the check itself, in one pass over the account plus one per kind of
 * entry.
 */
export function readFilterPreview(
  db: Db,
  sourceId: string,
  filter: SourceFilter,
): FilterEditorResult<FilterPreview> {
  return db.transaction((): FilterEditorResult<FilterPreview> => {
    const fields = sourceFields(db, sourceId);
    if (!fields) return { ok: false, error: "source-not-found" };
    let compiled: CompiledFilter;
    try {
      if (
        filter.sourceId !== sourceId ||
        sourceFilterEntryCount([filter]) > SOURCE_FILTER_MAX_ENTRIES
      ) {
        return { ok: false, error: "invalid-filter" };
      }
      compiled = compileSourceFilter(filter, fields);
    } catch {
      return { ok: false, error: "invalid-filter" };
    }
    if (compiled.unusable !== null && !hasUnreadableFilterIdentifiers(filter))
      return { ok: false, error: "invalid-filter" };
    registerFilterSqlFunctions(db);
    const totals = countFilterVerdicts(db, compiled, fields);
    const refs = filter.rules[0].match;
    const counts = countFilterEntries(db, sourceId, fields, refs);
    const items = savedFilterEntries(db, sourceId, fields, refs).map((entry, index) => ({
      ...entry,
      count: counts[index]!,
    }));
    return {
      ok: true,
      value: {
        sourceId,
        ...(compiled.unusable !== null && hasUnreadableFilterIdentifiers(filter)
          ? { needsRepair: true }
          : {}),
        total: totals.total,
        visible: totals.R,
        hidden: totals.total - totals.R,
        tooOld: totals.O,
        unmatched: totals.U,
        items,
      },
    };
  })();
}

// ── The filter-related details of one document ──────────────────────────────

export interface DocumentFilterDetails {
  /** The source version that wrote the record. */
  sourceVersion: number;
  fields: Array<{
    /** The field's path. */
    field: string;
    noun: { one: string; many: string };
    /**
     * `present`: the record carries the detail, possibly as "none".
     * `too-old`: the record was written before the field was.
     * `unknown`: the record is new enough and the detail is not there.
     */
    state: "present" | "too-old" | "unknown";
    /** What the record belongs to, named from the account's list; the id stands in for a name the list lacks. */
    items: Array<{ id: string; label: string; listed: boolean }>;
  }>;
}

/**
 * What a document's own record says for each filterable field of its source,
 * so its owner can see why a filter does or does not match it. `null` when
 * the document does not exist. An attachment shows the details of the record
 * it was attached to, since that record is what a filter decides it by.
 */
export function readDocumentFilterDetails(
  db: Db,
  documentId: string,
): DocumentFilterDetails | null {
  return db.transaction((): DocumentFilterDetails | null => {
    interface Row {
      id: string;
      provider_id: string;
      source_id: string;
      stream_id: string;
      source_version: number;
      metadata: string;
    }
    const columns = "id, provider_id, source_id, stream_id, source_version, metadata";
    const parse = (text: string): Record<string, unknown> | null => {
      try {
        const value: unknown = JSON.parse(text);
        return typeof value === "object" && value !== null && !Array.isArray(value)
          ? (value as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    };
    let row = db
      .prepare<[string], Row>(`SELECT ${columns} FROM documents WHERE id = ?`)
      .get(documentId);
    if (!row) return null;
    const own = row;
    let metadata = parse(row.metadata);
    const extra = metadata?.extra;
    const parentExternalId =
      typeof extra === "object" && extra !== null
        ? (extra as Record<string, unknown>).parentExternalId
        : undefined;
    if (metadata && (metadata.documentType === "attachment" || parentExternalId !== undefined)) {
      row =
        typeof parentExternalId === "string"
          ? db
              .prepare<[string, string, string, string, string], Row>(
                `SELECT ${columns} FROM documents
                  WHERE provider_id = ? AND source_id = ? AND external_id = ? AND stream_id = ? AND id <> ?`,
              )
              .get(row.provider_id, row.source_id, parentExternalId, row.stream_id, row.id)
          : undefined;
      metadata = row ? parse(row.metadata) : null;
    }
    const details: DocumentFilterDetails = {
      sourceVersion: (row ?? own).source_version,
      fields: [],
    };
    const declared = filterFieldsFor(db, sourceTypeOf(own.source_id));
    if (declared.state !== "declared") return details;
    for (const field of declared.fields) {
      if (field.state !== "ready") continue;
      const base = { field: field.path, noun: field.filter.noun };
      if (!row || row.source_version < field.filter.minVersion) {
        details.fields.push({ ...base, state: row ? "too-old" : "unknown", items: [] });
        continue;
      }
      let value: unknown = metadata;
      for (const segment of field.path.split(".")) {
        value =
          typeof value === "object" && value !== null && !Array.isArray(value)
            ? (value as Record<string, unknown>)[segment]
            : undefined;
      }
      const ids =
        field.type === "string-array"
          ? Array.isArray(value) && value.every((id) => typeof id === "string" && id !== "")
            ? (value as string[])
            : null
          : typeof value === "string" && value !== ""
            ? [value]
            : null;
      if (ids === null) {
        details.fields.push({ ...base, state: "unknown", items: [] });
        continue;
      }
      const listed = getFilterListItems(
        db,
        {
          sourceId: own.source_id,
          field: field.path,
          deviceId: field.filter.scope === "device" ? row.stream_id : "",
        },
        ids,
      );
      details.fields.push({
        ...base,
        state: "present",
        items: ids.map((id) => ({
          id,
          label: listed.get(id)?.label ?? id,
          listed: listed.has(id),
        })),
      });
    }
    return details;
  })();
}
