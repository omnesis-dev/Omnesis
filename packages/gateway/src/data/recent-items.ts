// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { knowledgeDocumentsReadable } from "../brain/knowledge/retrieval-fence.js";
import { getRecentDocumentsById } from "./repositories/DocumentRepository.js";
import type { Db, RecentDocument } from "./types.js";

/** The most attachments one recent item carries; the rest are only counted. */
export const RECENT_ITEM_ATTACHMENTS = 12;

const ATTACHMENT = "/att/";
/** A later part of a file whose text takes several documents (`continuationExternalId`). */
const LATER_PART = /#part-\d+$/;

const WALK_BATCH = 200;
/**
 * The most rows one page passes over once it holds an item, so a stretch of
 * thousands of attachments ends the page early instead of holding the thread.
 */
const WALK_LIMIT = 2_000;

/** A place in a source's documents, newest first. */
export interface RecentPosition {
  sourceCreatedAt: string;
  id: string;
}

export interface RecentAttachmentRow {
  id: string;
  external_id: string;
  title: string;
  metadata: string;
}

/** A document with the files attached to it. */
export interface RecentItem {
  document: RecentDocument;
  /** When the newest of the document and its attachments was created. */
  latestAt: string;
  /** Newest first, at most {@link RECENT_ITEM_ATTACHMENTS}. */
  attachments: RecentAttachmentRow[];
  attachmentCount: number;
}

interface WalkedRow {
  id: string;
  provider_id: string;
  external_id: string;
  stream_id: string;
  source_created_at: string;
}

type AttachmentRow = RecentAttachmentRow & { source_created_at: string };

const newerFirst = (
  a: { source_created_at: string; id: string },
  b: { source_created_at: string; id: string },
): number => {
  if (a.source_created_at !== b.source_created_at) {
    return a.source_created_at < b.source_created_at ? 1 : -1;
  }
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
};

/**
 * A source's newest items, each with the files attached to it.
 *
 * An attachment (`<document>/att/<attachment>`) is listed inside its document
 * and never on its own, unless the source holds no such document. An item
 * stands where its newest member does, so a conversation that gets a picture
 * moves up. The walk goes down every document by date and takes an item at the
 * first of its members it meets; on a later page, an item with a member above
 * the page's start was already listed.
 */
export function getRecentItems(
  db: Db,
  sourceId: string,
  limit: number,
  before?: RecentPosition,
): { items: RecentItem[]; next: RecentPosition | null } {
  const first = db.prepare<[string, number], WalkedRow>(
    `SELECT id, provider_id, external_id, stream_id, source_created_at FROM documents
      WHERE source_id = ?
      ORDER BY source_created_at DESC, id DESC LIMIT ?`,
  );
  const following = db.prepare<[string, string, string, number], WalkedRow>(
    `SELECT id, provider_id, external_id, stream_id, source_created_at FROM documents
      WHERE source_id = ? AND (source_created_at, id) < (?, ?)
      ORDER BY source_created_at DESC, id DESC LIMIT ?`,
  );
  const holder = db.prepare<[string, string, string, string], WalkedRow>(
    `SELECT id, provider_id, external_id, stream_id, source_created_at FROM documents
      WHERE provider_id = ? AND source_id = ? AND external_id = ? AND stream_id = ?`,
  );
  // One range of the unique key: `0` is the character after `/`.
  const attached = db.prepare<[string, string, string, string, string], AttachmentRow>(
    `SELECT id, external_id, title, metadata, source_created_at FROM documents
      WHERE provider_id = ? AND source_id = ? AND external_id >= ? AND external_id < ?
        AND stream_id = ?`,
  );

  /** The document a row is attached to, or the row itself. */
  const itemOf = (row: WalkedRow): WalkedRow => {
    const at = row.external_id.indexOf(ATTACHMENT);
    if (at <= 0) return row;
    return (
      holder.get(row.provider_id, sourceId, row.external_id.slice(0, at), row.stream_id) ?? row
    );
  };
  const attachmentsOf = (item: WalkedRow): AttachmentRow[] =>
    attached
      .all(
        item.provider_id,
        sourceId,
        `${item.external_id}${ATTACHMENT}`,
        `${item.external_id}/att0`,
        item.stream_id,
      )
      .sort(newerFirst);

  const met = new Set<string>();
  const found: { item: WalkedRow; latestAt: string; attachments: AttachmentRow[] }[] = [];
  let position = before;
  let reached: RecentPosition | undefined;
  let more = false;
  let walked = 0;
  walk: while (true) {
    const rows = position
      ? following.all(sourceId, position.sourceCreatedAt, position.id, WALK_BATCH)
      : first.all(sourceId, WALK_BATCH);
    for (const row of rows) {
      if (found.length > 0 && walked >= WALK_LIMIT) {
        more = true;
        break walk;
      }
      const item = itemOf(row);
      if (!met.has(item.id)) {
        const attachments = attachmentsOf(item);
        const newest = [item, ...attachments].sort(newerFirst)[0]!;
        // An item above the start of this page belongs to an earlier one.
        if (newest.id === row.id) {
          if (found.length === limit) {
            more = true;
            break walk;
          }
          found.push({ item, latestAt: row.source_created_at, attachments });
        }
        met.add(item.id);
      }
      walked++;
      reached = { sourceCreatedAt: row.source_created_at, id: row.id };
    }
    if (rows.length < WALK_BATCH) break;
    position = reached;
  }

  const documents = getRecentDocumentsById(
    db,
    found.map(({ item }) => item.id),
  );
  const items = found.flatMap(({ item, latestAt, attachments }) => {
    const document = documents.get(item.id);
    if (!document) return [];
    const files = attachments.filter((row) => !LATER_PART.test(row.external_id));
    const readable = knowledgeDocumentsReadable(
      db,
      files.map(({ id }) => ({ documentId: id, sourceId })),
    );
    const shown = files.filter((_, index) => readable[index]);
    return [
      {
        document,
        latestAt,
        attachments: shown.slice(0, RECENT_ITEM_ATTACHMENTS),
        attachmentCount: shown.length,
      },
    ];
  });
  return { items, next: more && reached ? reached : null };
}
