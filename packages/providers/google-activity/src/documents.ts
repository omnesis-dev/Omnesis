// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { dayOf } from "./activity.js";
import { epochMs, listDocuments, rowText } from "./itemized.js";
import { isPrivateAddress } from "./private-address.js";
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

/** The most records one day's documents are built from; one more is read to tell a longer day. */
const DAY_RECORD_LIMIT = 9_999;

/**
 * The products that log every page load and map movement, where most records
 * repeat another. Their days are shown one line per thing, with a count.
 */
const REPETITIVE: ReadonlySet<Resource> = new Set(["chrome", "maps"]);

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

/** Records of one day that read the same, shown as one line. */
interface Entry {
  /** The earliest record, which gives the line its id, time and link. */
  first: DayActivity;
  lastTime: string;
  count: number;
}

/**
 * What makes two records the same line. A page is its title and its address
 * up to the query, which often differs between loads of one page. A map
 * record's address holds the exact view, so its text alone decides.
 */
function entryKey(product: Resource, activity: DayActivity): string {
  const page = product === "chrome" ? (activity.titleUrl?.replace(/[?#].*$/u, "") ?? "") : "";
  return [activity.title, activity.subtitle ?? "", activity.detail ?? "", page].join("\n");
}

/** The lines of a day, in the order each first happened. */
function dayEntries(product: Resource, activities: readonly DayActivity[]): Entry[] {
  const entries = new Map<string, Entry>();
  for (const activity of activities) {
    const key = REPETITIVE.has(product) ? entryKey(product, activity) : activity.id;
    const entry = entries.get(key);
    if (entry) {
      entry.count += 1;
      entry.lastTime = activity.time;
    } else {
      entries.set(key, { first: activity, lastTime: activity.time, count: 1 });
    }
  }
  return [...entries.values()];
}

function clock(time: string): string {
  return time.slice(11, 16);
}

/**
 * The documents for one product's activity on one UTC day.
 *
 * Each record is one line, except in a repetitive product, where records that
 * read the same share one and pages on a private network are left out; the
 * table holds every record either way. The title is a line's text; the time,
 * the lines under the title and the link frame it. A day with nothing to show
 * has no document. `activities` are in time order.
 */
export function buildDayDocuments(options: {
  product: Resource;
  day: string;
  activities: readonly DayActivity[];
  ctx: Pick<DocumentContext, "sourceId" | "providerId">;
  /** Set when the day holds more records than `activities` carries. */
  truncated?: boolean;
}): DocumentInput[] {
  const { product, day } = options;
  const activities = REPETITIVE.has(product)
    ? options.activities.filter(({ titleUrl }) => !titleUrl || !isPrivateAddress(titleUrl))
    : options.activities;
  if (activities.length === 0) return [];
  const entries = dayEntries(product, activities);
  const blocks: ItemizedBlock[] = entries.map(({ first: activity, lastTime, count }) => ({
    facts: { id: activity.id, at: activity.time },
    write: (writer) => {
      writer.append(`- ${clock(activity.time)} `).text(activity.title);
      if (count > 1) writer.append(` (${count} times, last at ${clock(lastTime)})`);
      if (activity.subtitle) writer.append(` (${activity.subtitle})`);
      if (activity.detail) writer.append(` [${activity.detail}]`);
      if (activity.titleUrl) writer.append(` ${activity.titleUrl}`);
    },
  }));
  const count = activities.length;
  const hidden = options.activities.length - count;
  return listDocuments({
    resource: product,
    externalId: `${product}:${day}`,
    documentType: ACTIVITY_DOCUMENT_TYPE,
    title: `${resourceLabel(product)} activity — ${day}`,
    summary:
      `**Total:** ${options.truncated ? "more than " : ""}${count} ` +
      `${count === 1 ? "activity" : "activities"} (times in UTC)` +
      (entries.length < count ? `, repeats shown once` : "") +
      (hidden > 0 ? `, ${hidden} on private networks not listed` : ""),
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
