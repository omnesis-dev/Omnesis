// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { computeContentHash } from "@omnesis/core";
import { renderItemizedParts } from "@omnesis/types";
import { resourceLabel } from "./resources.js";
import type { DocumentInput, ItemizedBlock, ProviderId, SourceId } from "@omnesis/types";
import type { Resource } from "./resources.js";

/** A document is split into parts once its text passes this length. */
const MAX_PART_CHARS = 200_000;

/** What a family needs to build documents from the rows it stored. */
export interface DocumentContext {
  account: string;
  sourceId: SourceId;
  providerId: ProviderId;
  /**
   * The time given to a record Google exports without one, ISO 8601: when the
   * account was connected. Fixed, so a document rebuilt from the same rows is
   * the same document.
   */
  undatedAt: string;
  /** Read back stored rows; at most `limit` are returned. */
  query: (sql: string, limit: number) => Promise<Array<Record<string, unknown>>>;
}

/**
 * The documents for one list of records: one, or several parts when the list
 * is long.
 *
 * Each record is one item, so a search result can point at the record that
 * matched instead of the whole list.
 */
export function listDocuments(options: {
  resource: Resource;
  externalId: string;
  documentType: string;
  title: string;
  /** The lines under the title, before the records. */
  summary: string;
  blocks: readonly ItemizedBlock[];
  separator?: string;
  createdAt: string;
  updatedAt: string;
  /** Rewritten as records arrive, so batched with the day's other rolling documents. */
  rolling: boolean;
  extra?: Record<string, unknown>;
  ctx: Pick<DocumentContext, "sourceId" | "providerId">;
}): DocumentInput[] {
  const { resource, title, blocks, ctx } = options;
  const partNote = (part: number, parts: number): string =>
    parts > 1 ? ` (part ${part} of ${parts})` : "";
  return renderItemizedParts({
    externalId: options.externalId,
    maxChars: MAX_PART_CHARS,
    separator: options.separator ?? "\n",
    header: (part, parts) => `# ${title}${partNote(part, parts)}\n\n${options.summary}\n\n`,
    blocks,
  }).map(({ externalId, content, items, continuation }) => ({
    providerId: ctx.providerId,
    sourceId: ctx.sourceId,
    externalId,
    title: `${title}${partNote(continuation.part, continuation.parts)}`,
    content,
    contentHash: computeContentHash(content),
    items,
    continuation,
    metadata: {
      documentType: options.documentType,
      ...(options.rolling ? { rollingAggregate: true } : {}),
      people: [],
      tags: [resourceLabel(resource)],
      extra: { resource, itemCount: blocks.length, ...options.extra },
    },
    sourceCreatedAt: options.createdAt,
    sourceUpdatedAt: options.updatedAt,
  }));
}

/** How many rows one read asks for. */
export const ROWS_PER_READ = 5000;

/**
 * Every row a query selects, read a part at a time because the gateway caps
 * one answer. `sql` must order its rows completely, so the parts do not
 * overlap.
 */
export async function queryAll(
  ctx: Pick<DocumentContext, "query">,
  sql: string,
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  for (;;) {
    const part = await ctx.query(
      `${sql} LIMIT ${ROWS_PER_READ} OFFSET ${rows.length}`,
      ROWS_PER_READ,
    );
    for (const row of part) rows.push(row);
    if (part.length < ROWS_PER_READ) return rows;
  }
}

/** A row's instant, read back as epoch milliseconds, as ISO 8601; `null` when it has none. */
export function rowTime(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const ms = Number(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** A row's text column; `null` when empty. */
export function rowText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** A timestamp column selected as epoch milliseconds, which survives the trip as a number. */
export function epochMs(column: string, alias: string): string {
  return `CAST(round(epoch(${column}) * 1000) AS BIGINT) AS ${alias}`;
}
