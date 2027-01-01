// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { yieldToEventLoop } from "../async-yield.js";
import { knowledgeDocumentsReadable } from "../brain/knowledge/retrieval-fence.js";
import { getRecentDocumentsById } from "./repositories/DocumentRepository.js";
import type { Db, RecentDocument } from "./types.js";

/** The most attachments one recent item carries; the rest are only counted. */
export const RECENT_ITEM_ATTACHMENTS = 12;

const ATTACHMENT = "/att/";
/** A later part of a file whose text takes several documents (`continuationExternalId`). */
const LATER_PART = /#part-\d+$/;

/** The most rows read at once. Other requests get their turn between two batches. */
const WALK_BATCH = 200;
const ATTACHMENT_BATCH = 500;

/** A place in a source's documents, newest first. */
export interface RecentPosition {
  sourceCreatedAt: string;
  id: string;
}

/** Where a page of a source's items starts. */
export interface RecentPageStart extends RecentPosition {
  /** The newest place of the first page. What arrived after it moves no item between pages. */
  since?: RecentPosition;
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

type Dated = Pick<WalkedRow, "id" | "source_created_at">;
type AttachmentRow = Dated & { external_id: string };

const newerFirst = (a: Dated, b: Dated): number => {
  if (a.source_created_at !== b.source_created_at) {
    return a.source_created_at < b.source_created_at ? 1 : -1;
  }
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
};

const isNewer = (row: Dated, place: RecentPosition): boolean =>
  newerFirst(row, { source_created_at: place.sourceCreatedAt, id: place.id }) < 0;

/**
 * A source's newest items, each with the files attached to it.
 *
 * An attachment (`<document>/att/<attachment>`) is listed inside its document
 * and never on its own, unless the source holds no such document. An item
 * stands where its newest member does, so a conversation that gets a picture
 * moves up. The walk goes down every document by date and takes an item at the
 * newest of its members; on a later page, an item with a newer member than the
 * page's start was already listed, unless that member arrived since the first
 * page was read.
 */
export async function getRecentItems(
  db: Db,
  sourceId: string,
  limit: number,
  before?: RecentPageStart,
): Promise<{ items: RecentItem[]; next: RecentPageStart | null }> {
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
  // One range of the unique key: `0` is the character after `/`. The `+` keeps
  // the planner on that range rather than on everything of one stream.
  const attached = db.prepare<[string, string, string, string, string, number], AttachmentRow>(
    `SELECT id, external_id, source_created_at FROM documents
      WHERE provider_id = ? AND source_id = ? AND external_id > ? AND external_id < ?
        AND +stream_id = ?
      ORDER BY external_id LIMIT ?`,
  );
  const shownAttachment = db.prepare<[string], RecentAttachmentRow>(
    "SELECT id, external_id, title, metadata FROM documents WHERE id = ?",
  );

  /** The document a row is attached to, the outermost one the source holds, or the row itself. */
  const itemOf = (row: WalkedRow): WalkedRow => {
    let at = row.external_id.indexOf(ATTACHMENT, 1);
    while (at > 0) {
      const outer = row.external_id.slice(0, at);
      const held = holder.get(row.provider_id, sourceId, outer, row.stream_id);
      if (held) return held;
      at = row.external_id.indexOf(ATTACHMENT, at + 1);
    }
    return row;
  };
  const attachmentsOf = async (item: WalkedRow): Promise<AttachmentRow[]> => {
    const rows: AttachmentRow[] = [];
    let after = `${item.external_id}${ATTACHMENT}`;
    while (true) {
      const batch = attached.all(
        item.provider_id,
        sourceId,
        after,
        `${item.external_id}/att0`,
        item.stream_id,
        ATTACHMENT_BATCH,
      );
      rows.push(...batch);
      if (batch.length < ATTACHMENT_BATCH) return rows.sort(newerFirst);
      after = batch.at(-1)!.external_id;
      await yieldToEventLoop();
    }
  };
  const readableFiles = async (rows: AttachmentRow[]): Promise<AttachmentRow[]> => {
    const files = rows.filter((row) => !LATER_PART.test(row.external_id));
    const readable: AttachmentRow[] = [];
    for (let from = 0; from < files.length; from += ATTACHMENT_BATCH) {
      if (from > 0) await yieldToEventLoop();
      const batch = files.slice(from, from + ATTACHMENT_BATCH);
      const allowed = knowledgeDocumentsReadable(
        db,
        batch.map(({ id }) => ({ documentId: id, sourceId })),
      );
      readable.push(...batch.filter((_, index) => allowed[index]));
    }
    return readable;
  };

  const met = new Set<string>();
  const found: { item: WalkedRow; latestAt: string; attachments: AttachmentRow[] }[] = [];
  let position: RecentPosition | undefined = before;
  let since = before?.since;
  let reached: RecentPosition | undefined;
  let more = false;
  walk: while (true) {
    const rows = position
      ? following.all(sourceId, position.sourceCreatedAt, position.id, WALK_BATCH)
      : first.all(sourceId, WALK_BATCH);
    for (const row of rows) {
      if (!before) since ??= { sourceCreatedAt: row.source_created_at, id: row.id };
      const item = itemOf(row);
      if (!met.has(item.id)) {
        const attachments = await attachmentsOf(item);
        const members = [item, ...attachments].sort(newerFirst);
        const placed = members.find((member) => !since || !isNewer(member, since));
        // An item placed above the start of this page belongs to an earlier one.
        if (placed?.id === row.id) {
          if (found.length === limit) {
            more = true;
            break walk;
          }
          found.push({ item, latestAt: members[0]!.source_created_at, attachments });
        }
        met.add(item.id);
      }
      reached = { sourceCreatedAt: row.source_created_at, id: row.id };
    }
    if (rows.length < WALK_BATCH) break;
    position = reached;
    await yieldToEventLoop();
  }

  const documents = getRecentDocumentsById(
    db,
    found.map(({ item }) => item.id),
  );
  const items: RecentItem[] = [];
  for (const { item, latestAt, attachments } of found) {
    const document = documents.get(item.id);
    if (!document) continue;
    const files = await readableFiles(attachments);
    items.push({
      document,
      latestAt,
      attachments: files.slice(0, RECENT_ITEM_ATTACHMENTS).flatMap(({ id }) => {
        const row = shownAttachment.get(id);
        return row ? [row] : [];
      }),
      attachmentCount: files.length,
    });
  }
  return { items, next: more && reached ? { ...reached, since } : null };
}
