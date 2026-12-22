// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { dayOf } from "./activity.js";
import { googlePlaceReviewsSchema } from "./place-reviews.js";
import { googlePlayPurchasesSchema } from "./play-purchases.js";
import { resourcesOf } from "./resources.js";
import { googleSavedItemsSchema } from "./saved-items.js";
import type { AnalyticsTableSchema } from "@omnesis/source-sdk";
import type { ActivityEvent } from "./activity.js";

export const GOOGLE_ACTIVITY_TABLE = "google_activity";

/** One row per activity record Google exported. */
export const googleActivitySchema: AnalyticsTableSchema = {
  tableName: GOOGLE_ACTIVITY_TABLE,
  displayName: "Google Activity",
  description:
    "Activity recorded by Google for the account: searches, results opened, videos watched, " +
    "places looked up, apps and products viewed, pages visited in Chrome",
  columns: [
    { name: "id", type: "VARCHAR", description: "Stable id derived from the record's content" },
    {
      name: "account",
      type: "VARCHAR",
      description: "The Google account the activity belongs to",
    },
    {
      name: "product",
      type: "VARCHAR",
      description: "The Google product the activity was recorded by",
      allowedValues: resourcesOf("activity"),
    },
    { name: "time", type: "TIMESTAMPTZ", description: "When the activity happened" },
    { name: "day", type: "DATE", description: "The UTC calendar day of the activity" },
    {
      name: "header",
      type: "VARCHAR",
      description: "The heading Google shows for the record, usually a product or site name",
    },
    {
      name: "title",
      type: "VARCHAR",
      description: 'What happened, in Google\'s words, e.g. "Searched for …" or "Watched …"',
    },
    {
      name: "title_url",
      type: "VARCHAR",
      description: "The page, video or place the activity points at",
      nullable: true,
      references: "url",
    },
    {
      name: "subtitle",
      type: "VARCHAR",
      description: "The lines under the title, joined: a channel name, a place, a result",
      nullable: true,
    },
    {
      name: "detail",
      type: "VARCHAR",
      description: "Where the activity came from when Google says, e.g. an ad",
      nullable: true,
    },
  ],
  primaryKey: ["id"],
  semanticTimeColumn: "time",
  record: { titleColumns: ["title"], keyColumns: ["product", "time", "title_url"] },
  // One table for every connected Google account; a row belongs to the
  // account named in `account`, which is the source's account id.
  sharedDiscriminatorColumn: "account",
  exampleQueries: [
    "SELECT title, time FROM google_activity WHERE product = 'search' AND time > CURRENT_DATE - INTERVAL '7 days' ORDER BY time DESC LIMIT 50",
    "SELECT product, COUNT(*) AS activities FROM google_activity GROUP BY product ORDER BY activities DESC",
    "SELECT day, COUNT(*) AS videos FROM google_activity WHERE product = 'youtube' AND title LIKE 'Watched %' GROUP BY day ORDER BY day DESC LIMIT 30",
  ],
};

export const allSchemas: AnalyticsTableSchema[] = [
  googleActivitySchema,
  googleSavedItemsSchema,
  googlePlaceReviewsSchema,
  googlePlayPurchasesSchema,
];

/** The stored form of one event. */
export function activityRow(event: ActivityEvent, account: string): Record<string, unknown> {
  return {
    id: event.id,
    account,
    product: event.product,
    time: event.time,
    day: dayOf(event.time),
    header: event.header,
    title: event.title,
    title_url: event.titleUrl,
    subtitle: event.subtitles.length > 0 ? event.subtitles.map((s) => s.name).join(" · ") : null,
    detail: event.details.length > 0 ? event.details.join(" · ") : null,
  };
}
