// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { dayOf } from "./activity.js";
import { epochMs, listDocuments, rowText } from "./itemized.js";
import { isResource, resourceFamily, resourceLabel } from "./resources.js";
import { GOOGLE_ACTIVITY_TABLE, activityRow } from "./schemas.js";
import { sqlString } from "./values.js";
import type { DocumentInput, ItemizedBlock } from "@omnesis/types";
import type { ActivityEvent } from "./activity.js";
import type { FamilyHandler } from "./families.js";
import type { DocumentContext } from "./itemized.js";
import type { Resource } from "./resources.js";

/** The document type of every day of activity. */
export const ACTIVITY_DOCUMENT_TYPE = "activity-log";

/** The most records one day's documents carry. */
const DAY_RECORD_LIMIT = 5000;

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

function clock(time: string): string {
  return time.slice(11, 16);
}

/**
 * The documents for one product's activity on one UTC day.
 *
 * Each record is one line. The record's title is its text; the time, the
 * lines under the title and the link frame it.
 */
export function buildDayDocuments(options: {
  product: Resource;
  day: string;
  activities: readonly DayActivity[];
  ctx: Pick<DocumentContext, "sourceId" | "providerId">;
  /** Set when the day holds more records than `activities` carries. */
  truncated?: boolean;
}): DocumentInput[] {
  const { product, day, activities } = options;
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
  return listDocuments({
    resource: product,
    externalId: `${product}:${day}`,
    documentType: ACTIVITY_DOCUMENT_TYPE,
    title: `${resourceLabel(product)} activity — ${day}`,
    summary:
      `**Total:** ${options.truncated ? "more than " : ""}${count} ` +
      `${count === 1 ? "activity" : "activities"} (times in UTC)`,
    blocks,
    createdAt: `${day}T00:00:00.000Z`,
    updatedAt: `${day}T23:59:59.999Z`,
    rolling: true,
    extra: { date: day },
    ctx: options.ctx,
  });
}

/** A dated log of things done: one row per record, one document per product and day. */
export const activityFamily: FamilyHandler<ActivityEvent> = {
  tableName: GOOGLE_ACTIVITY_TABLE,
  row: activityRow,
  documentKeys: (event) => [`${event.product}|${dayOf(event.time)}`],

  async buildDocuments(key, ctx) {
    const [product, day] = key.split("|");
    if (!isResource(product) || resourceFamily(product) !== "activity") return [];
    if (!day || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) return [];
    const rows = await ctx.query(
      `SELECT id, ${epochMs("time", "at_ms")}, title, title_url, subtitle, detail ` +
        `FROM ${GOOGLE_ACTIVITY_TABLE} WHERE account = ${sqlString(ctx.account)} ` +
        `AND product = ${sqlString(product)} AND day = DATE ${sqlString(day)} ` +
        `ORDER BY time, id`,
      DAY_RECORD_LIMIT + 1,
    );
    if (rows.length === 0) return [];
    return buildDayDocuments({
      product,
      day,
      activities: rows.slice(0, DAY_RECORD_LIMIT).map((row) => ({
        id: String(row.id),
        time: new Date(Number(row.at_ms)).toISOString(),
        title: String(row.title ?? ""),
        titleUrl: rowText(row.title_url),
        subtitle: rowText(row.subtitle),
        detail: rowText(row.detail),
      })),
      ctx,
      truncated: rows.length > DAY_RECORD_LIMIT,
    });
  },
};
