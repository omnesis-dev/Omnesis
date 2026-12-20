// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { computeContentHash } from "@omnesis/core";
import { renderItemizedParts } from "@omnesis/types";
import { productLabel } from "./products.js";
import type { DocumentInput, ItemizedBlock, ProviderId, SourceId } from "@omnesis/types";
import type { Product } from "./products.js";

/** A day's document is split into parts once its text passes this length. */
const MAX_PART_CHARS = 200_000;

/** The document type of every day this source writes. */
export const ACTIVITY_DOCUMENT_TYPE = "activity-log";

/** One stored activity record, as a day's document renders it. */
export interface DayActivity {
  id: string;
  /** ISO 8601 UTC. */
  time: string;
  title: string;
  titleUrl: string | null;
  subtitle: string | null;
  detail: string | null;
}

/** The document a product's day is stored under. */
function dayExternalId(product: Product, day: string): string {
  return `${product}:${day}`;
}

function clock(time: string): string {
  return time.slice(11, 16);
}

/**
 * The documents for one product's activity on one UTC day: one, or several
 * parts when the day is long.
 *
 * Each record is one line and one item, so a search result can point at the
 * record that matched instead of the whole day. The record's title is its
 * text; the time, the lines under the title and the link frame it.
 */
export function buildDayDocuments(options: {
  product: Product;
  day: string;
  activities: readonly DayActivity[];
  sourceId: SourceId;
  providerId: ProviderId;
  /** Set when the day holds more records than `activities` carries. */
  truncated?: boolean;
}): DocumentInput[] {
  const { product, day, activities, sourceId, providerId } = options;
  const label = productLabel(product);
  const blocks: ItemizedBlock[] = activities.map((activity) => ({
    facts: { id: activity.id, at: activity.time },
    write: (writer) => {
      writer.append(`- ${clock(activity.time)} `).text(activity.title);
      if (activity.subtitle) writer.append(` (${activity.subtitle})`);
      if (activity.detail) writer.append(` [${activity.detail}]`);
      if (activity.titleUrl) writer.append(` ${activity.titleUrl}`);
    },
  }));
  const count = activities.length;
  const total =
    `**Total:** ${options.truncated ? "more than " : ""}${count} ` +
    `${count === 1 ? "activity" : "activities"} (times in UTC)\n\n`;
  const partNote = (part: number, parts: number): string =>
    parts > 1 ? ` (part ${part} of ${parts})` : "";
  const title = `${label} activity — ${day}`;
  return renderItemizedParts({
    externalId: dayExternalId(product, day),
    maxChars: MAX_PART_CHARS,
    separator: "\n",
    header: (part, parts) => `# ${title}${partNote(part, parts)}\n\n${total}`,
    blocks,
  }).map(({ externalId, content, items, continuation }) => ({
    providerId,
    sourceId,
    externalId,
    title: `${title}${partNote(continuation.part, continuation.parts)}`,
    content,
    contentHash: computeContentHash(content),
    items,
    continuation,
    metadata: {
      documentType: ACTIVITY_DOCUMENT_TYPE,
      // Rewritten whenever an export adds activity to this day: batched with
      // the day's other rolling documents.
      rollingAggregate: true,
      people: [],
      tags: [label],
      extra: { date: day, product, activityCount: count },
    },
    sourceCreatedAt: `${day}T00:00:00.000Z`,
    sourceUpdatedAt: `${day}T23:59:59.999Z`,
  }));
}
