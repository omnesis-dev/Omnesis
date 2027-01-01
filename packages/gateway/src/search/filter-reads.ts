// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The reads a search makes to turn its `source:` and person filters into the
 * sources and documents its candidate stages are restricted to, before either
 * stage runs.
 */

import { personFilterDocumentIds } from "./person-filter.js";
import type Database from "better-sqlite3";
import type { SourceEntry } from "@omnesis/core";
import type { ReadPort } from "../scheduler/read-port.js";

type Db = Database.Database;

/**
 * Every `(provider_id, source_id)` pair that has a document, in index order
 * (provider, then source): the sources a `source:` filter can name.
 *
 * A `SELECT DISTINCT` over the pair walks every entry of
 * `idx_documents_source`, one per document, unless the planner's statistics
 * tell it the pair repeats, so its cost can grow with the corpus. This seeks
 * instead, whatever the statistics say: each step asks the index for the next
 * source of the same provider, then for the first source of the next
 * provider, so the read costs two seeks per source, however many documents
 * each holds. (A row-value step, `(provider_id, source_id) > (?, ?)`, seeks
 * only on the provider and walks that provider's documents.)
 */
export function documentSourceEntries(db: Db): SourceEntry[] {
  const first = db.prepare<[], { provider_id: string; source_id: string }>(
    `SELECT provider_id, source_id FROM documents ORDER BY provider_id, source_id LIMIT 1`,
  );
  const nextSource = db.prepare<[string, string], { source_id: string }>(
    `SELECT source_id FROM documents WHERE provider_id = ? AND source_id > ?
      ORDER BY source_id LIMIT 1`,
  );
  const nextProvider = db.prepare<[string], { provider_id: string; source_id: string }>(
    `SELECT provider_id, source_id FROM documents WHERE provider_id > ?
      ORDER BY provider_id, source_id LIMIT 1`,
  );
  const entries: SourceEntry[] = [];
  let row = first.get();
  while (row) {
    const providerId: string = row.provider_id;
    entries.push({ id: row.source_id, providerId });
    const sibling = nextSource.get(providerId, row.source_id);
    row = sibling
      ? { provider_id: providerId, source_id: sibling.source_id }
      : nextProvider.get(providerId);
  }
  return entries;
}

/**
 * Served by the io worker at user priority (see `scheduler/io-read-ports.ts`):
 * somebody is waiting on the search, and a person on most of the corpus makes
 * the person read take seconds, which on the main thread would stall every
 * other request for as long.
 */
export const SEARCH_FILTER_READS = {
  documentSourceEntries,
  personFilterDocumentIds,
};

/** Where a search resolves its filters; the gateway passes its read worker. */
export type SearchFilterReads = ReadPort<typeof SEARCH_FILTER_READS>;
