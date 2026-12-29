// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * DocumentSource implementation that reads directly from the gateway SQLite database.
 * Replaces the HTTP-based GatewayDocumentSource now that the indexer runs in-process.
 *
 * The row → projection mapping is shared with
 * the HTTP `/documents/list` route via `data/document-mappers.ts` so
 * the indexer pipeline and the wire response always see the same
 * shape for a given metadata-field addition.
 */

import type Database from "better-sqlite3";
type Db = Database.Database;
import {
  listDocuments,
  listDocumentsLightweight,
  getDocumentUpdatedAtBoundary,
  listDocumentIds,
  listDocumentsByIds,
  documentExistsForSource,
  getDocumentSourceIds,
} from "../db.js";
import { toListedDocument } from "../data/document-mappers.js";
import { withCaptions } from "../data/caption-view.js";
import { listCaptionChanges } from "../data/document-captions.js";
import { listItemLayoutChanges, readItemStarts } from "../data/document-items.js";
import { listIndexableDocumentIds } from "./indexable-documents.js";
import type {
  CaptionChange,
  DocumentSource,
  IndexableDocument,
  ItemLayoutChange,
  ItemLayoutCursor,
  LightweightDocumentHeader,
} from "./types.js";

type ListedMetadata = IndexableDocument["metadata"] & { lowSignal?: boolean };

export class DirectDocumentSource implements DocumentSource {
  constructor(private db: Db) {}

  async getUpdatedAtBoundary(): Promise<string | null> {
    return getDocumentUpdatedAtBoundary(this.db);
  }

  async listUpdated(
    since: string | null,
    limit: number,
    afterId?: string,
  ): Promise<{ documents: IndexableDocument[]; hasMore: boolean }> {
    const result = listDocuments(this.db, {
      updatedSince: since ?? undefined,
      limit,
      afterId,
    });
    return {
      // Indexer is a trusted internal consumer — skip Zod validation.
      documents: result.documents.map((d) => toListedDocument(d, { skipValidation: true })),
      hasMore: result.hasMore,
    };
  }

  async listUpdatedLightweight(
    since: string | null,
    limit: number,
    afterId?: string,
  ): Promise<{ documents: LightweightDocumentHeader[]; hasMore: boolean }> {
    const result = listDocumentsLightweight(this.db, {
      updatedSince: since ?? undefined,
      limit,
      afterId,
    });
    return {
      documents: result.documents.map((row) => ({
        id: row.id,
        sourceId: row.source_id,
        contentHash: row.content_hash,
        sourceUrl: row.source_url,
        sourceCreatedAt: row.source_created_at,
        updatedAt: row.updated_at,
        documentType: row.document_type,
      })),
      hasMore: result.hasMore,
    };
  }

  async listAllIds(): Promise<string[]> {
    return listDocumentIds(this.db);
  }

  async listIndexableIds(cutoffFor: (sourceId: string) => string | null): Promise<string[]> {
    return listIndexableDocumentIds(this.db, cutoffFor);
  }

  async getByIds(ids: string[]): Promise<IndexableDocument[]> {
    if (ids.length === 0) return [];
    // Indexer is a trusted internal consumer — skip Zod validation.
    const stored = listDocumentsByIds(this.db, ids).map((d) =>
      toListedDocument(d, { skipValidation: true }),
    );
    const documents: IndexableDocument[] = withCaptions(this.db, stored);
    const starts = readItemStarts(
      this.db,
      documents.map((document) => ({ id: document.id, contentHash: document.contentHash })),
    );
    for (const [index, document] of documents.entries()) {
      const itemStarts = starts.get(document.id);
      // Offsets are into the stored text, which is not what a described
      // picture is read as when its device had described it too.
      if (itemStarts && document.content === stored[index]!.content) {
        document.itemStarts = itemStarts;
      }
      // Its source found nothing to say about the picture; the description does.
      if (document.caption) {
        const metadata: ListedMetadata = { ...document.metadata, lowSignal: undefined };
        document.metadata = metadata;
      }
    }
    return documents;
  }

  async listItemLayoutChanges(
    after: ItemLayoutCursor | null,
    limit: number,
  ): Promise<ItemLayoutChange[]> {
    return listItemLayoutChanges(this.db, after, limit);
  }

  async listCaptionChanges(
    after: ItemLayoutCursor | null,
    limit: number,
  ): Promise<CaptionChange[]> {
    return listCaptionChanges(this.db, after, limit);
  }

  async hasDocuments(sourceId: string): Promise<boolean> {
    return documentExistsForSource(this.db, sourceId);
  }

  async getSourceIdsByIds(ids: string[]): Promise<Map<string, string>> {
    return getDocumentSourceIds(this.db, ids);
  }
}
