// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { performance } from "node:perf_hooks";
import { FILTER_LIST_LIMITS } from "@omnesis/types";
import { parseCorpusAuthorization } from "../access/corpus-authorization.js";
import { documentAccessGrant } from "../access/document-inclusion.js";
import { filterReadableDocumentIds } from "../access/filter-decision.js";
import {
  getFilterListAncestors,
  getFilterListDescendants,
  getFilterListItems,
} from "../data/repositories/SourceFilterListRepository.js";
import type { FilterListKey } from "../data/repositories/SourceFilterListRepository.js";
import type { Db } from "../data/types.js";
import type { ReadPort } from "../scheduler/read-port.js";

/** Bounds on a read-worker message, independent of the source's total document count. */
export const SOURCE_BROWSE_SCAN_ROWS = 16;
export const SOURCE_BROWSE_METADATA_BYTES = 256 * 1024;
export const SOURCE_BROWSE_MEMBERSHIPS = 128;
const SOURCE_BROWSE_MEMBERSHIP_BYTES = 8 * 1024;
const READ_SLICE_MS = 8;
// Three maximum-length published strings still fit with JSON escaping.
const CONTAINER_BYTES = 12 * 1024;

export interface SourceBrowseDocument {
  seq: number;
  documentId: string;
  title: string | null;
  timestamp: string | null;
  memberships: string[];
}
export interface SourceBrowseName {
  id: string;
  label: string;
  parentId: string | null;
  witness: string;
}
export interface SourceBrowseScanOptions {
  key: FilterListKey;
  after: number;
  minVersion: number;
  valueType: "string" | "string-array";
  authorization?: string;
  names?: { after: string; query: string; limit: number };
}

/** Parse document details and apply the existing grant on the read worker, never the main loop. */
function readSourceBrowseDocumentPage(db: Db, options: SourceBrowseScanOptions) {
  const { key, names } = options;
  const started = performance.now();
  const rows = db
    .prepare<
      [number, string, number, number],
      {
        seq: number;
        documentId: string;
        title: string | null;
        timestamp: string | null;
        metadata: string | null;
        streamId: string;
        sourceVersion: number;
      }
    >(
      `SELECT rowid AS seq, id AS documentId, substr(title, 1, 512) AS title,
      substr(source_created_at, 1, 128) AS timestamp,
      CASE WHEN length(CAST(metadata AS BLOB)) <= ? THEN metadata ELSE NULL END AS metadata,
      stream_id AS streamId, source_version AS sourceVersion
      FROM documents WHERE source_id = ? AND rowid > ? ORDER BY rowid LIMIT ?`,
    )
    .all(SOURCE_BROWSE_METADATA_BYTES, key.sourceId, options.after, SOURCE_BROWSE_SCAN_ROWS);
  const authorization = options.authorization
    ? parseCorpusAuthorization(options.authorization)
    : null;
  const readable = authorization
    ? filterReadableDocumentIds(
        db,
        documentAccessGrant(db, authorization),
        rows
          .filter((row) => row.metadata !== null || authorization.scopePolicies.length === 0)
          .map((row) => row.documentId),
      )
    : null;
  const documents: SourceBrowseDocument[] = [];
  const candidates = new Map<string, SourceBrowseName>();
  const lineages = new Map<string, Array<{ id: string; label: string; parentId: string | null }>>();
  let membershipIncomplete = false;
  let last = options.after;
  for (const row of rows) {
    if (last !== options.after && performance.now() - started >= READ_SLICE_MS) break;
    last = row.seq;
    if (key.deviceId && row.streamId !== key.deviceId) continue;
    // Metadata-dependent grants see only bounded details. An oversized row
    // without readable proof contributes neither a name nor a completeness signal.
    if (readable && !readable.has(row.documentId)) continue;
    if (row.metadata === null) {
      membershipIncomplete = true;
      continue;
    }
    if (row.sourceVersion < options.minVersion) {
      membershipIncomplete = true;
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(row.metadata);
      for (const part of key.field.split("."))
        value =
          value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined;
    } catch {
      membershipIncomplete = true;
      continue;
    }
    const memberships =
      options.valueType === "string"
        ? typeof value === "string"
          ? [value]
          : null
        : Array.isArray(value) &&
            value.length <= SOURCE_BROWSE_MEMBERSHIPS &&
            value.every((id) => typeof id === "string")
          ? (value as string[])
          : null;
    if (
      !memberships ||
      row.documentId.length > 2000 ||
      memberships.some((id) => id.length > FILTER_LIST_LIMITS.idLength) ||
      Buffer.byteLength(JSON.stringify(memberships)) > SOURCE_BROWSE_MEMBERSHIP_BYTES
    ) {
      membershipIncomplete = true;
      continue;
    }
    documents.push({
      seq: row.seq,
      documentId: row.documentId,
      title: row.title,
      timestamp: row.timestamp,
      memberships,
    });
    if (!names) continue;
    for (const id of memberships) {
      let lineage = lineages.get(id);
      if (!lineage) {
        const ancestors = getFilterListAncestors(db, key, id);
        if (!ancestors.complete) membershipIncomplete = true;
        lineage = [...getFilterListItems(db, key, [id, ...ancestors.ids]).values()].map(
          ({ id, label, parentId }) => ({ id, label, parentId }),
        );
        lineages.set(id, lineage);
      }
      for (const entry of lineage) {
        if (
          entry.id.length > FILTER_LIST_LIMITS.idLength ||
          entry.label.length > FILTER_LIST_LIMITS.labelLength ||
          (entry.parentId?.length ?? 0) > FILTER_LIST_LIMITS.idLength ||
          Buffer.byteLength(JSON.stringify(entry)) > CONTAINER_BYTES
        ) {
          membershipIncomplete = true;
          continue;
        }
        if (entry.id <= names.after || !entry.label.toLowerCase().includes(names.query)) continue;
        if (!candidates.has(entry.id))
          candidates.set(entry.id, { ...entry, witness: row.documentId });
        if (candidates.size > names.limit + 1)
          candidates.delete([...candidates.keys()].sort().at(-1)!);
      }
    }
  }
  return {
    documents,
    candidates: [...candidates.values()],
    membershipIncomplete,
    last,
    exhausted:
      rows.length < SOURCE_BROWSE_SCAN_ROWS && last === (rows.at(-1)?.seq ?? options.after),
  };
}

/** Resolve a bounded subtree on the worker; large recursive walks never block the main reader. */
function readSourceBrowseContainer(
  db: Db,
  key: FilterListKey,
  itemId: string,
  includeDescendants: boolean,
) {
  const item = getFilterListItems(db, key, [itemId]).get(itemId);
  const container = item ? { id: item.id, label: item.label, parentId: item.parentId } : null;
  if (!container)
    return { container: null, descendants: { ids: [] as string[], truncated: false } };
  const descendants = includeDescendants
    ? getFilterListDescendants(db, key, itemId, 10_000)
    : { ids: [] as string[], truncated: false };
  const oversized =
    Buffer.byteLength(JSON.stringify(container)) > CONTAINER_BYTES ||
    Buffer.byteLength(JSON.stringify(descendants.ids)) > 256 * 1024;
  return {
    container: oversized ? null : container,
    descendants: oversized ? { ids: [], truncated: true } : descendants,
  };
}

/** Each page has one deferred WAL snapshot; it closes before the worker replies. */
function sourceBrowseDocumentPage(db: Db, options: SourceBrowseScanOptions) {
  return db.transaction(() => readSourceBrowseDocumentPage(db, options)).deferred();
}

function sourceBrowseContainer(
  db: Db,
  key: FilterListKey,
  itemId: string,
  includeDescendants: boolean,
) {
  return db
    .transaction(() => readSourceBrowseContainer(db, key, itemId, includeDescendants))
    .deferred();
}

export const SOURCE_BROWSE_READS = { sourceBrowseDocumentPage, sourceBrowseContainer };
export type SourceBrowseReads = ReadPort<typeof SOURCE_BROWSE_READS>;
