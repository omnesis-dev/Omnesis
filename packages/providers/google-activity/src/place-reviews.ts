// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { epochMs, listDocuments, rowText, rowTime } from "./itemized.js";
import { sqlString } from "./values.js";
import type { AnalyticsTableSchema } from "@omnesis/source-sdk";
import type { FamilyHandler } from "./families.js";

const GOOGLE_PLACE_REVIEWS_TABLE = "google_place_reviews";

/** The document type of every review. */
export const REVIEW_DOCUMENT_TYPE = "review";

/** One review the owner wrote of a place on Google Maps. */
export interface PlaceReview {
  id: string;
  /** When it was written, ISO 8601 UTC, when Google says. */
  time: string | null;
  place: string;
  address: string | null;
  url: string | null;
  /** Stars out of five. */
  rating: number | null;
  /** What the owner wrote; a review can be stars alone. */
  text: string | null;
  latitude: number | null;
  longitude: number | null;
}

export const googlePlaceReviewsSchema: AnalyticsTableSchema = {
  tableName: GOOGLE_PLACE_REVIEWS_TABLE,
  displayName: "Google Maps reviews",
  description: "Reviews the account's owner wrote of places on Google Maps",
  columns: [
    { name: "id", type: "VARCHAR", description: "Stable id derived from the place and date" },
    { name: "account", type: "VARCHAR", description: "The Google account that wrote the review" },
    { name: "time", type: "TIMESTAMPTZ", description: "When it was written", nullable: true },
    { name: "place", type: "VARCHAR", description: "The place reviewed" },
    { name: "address", type: "VARCHAR", description: "The place's address", nullable: true },
    {
      name: "url",
      type: "VARCHAR",
      description: "The place on Google Maps",
      nullable: true,
      references: "url",
    },
    { name: "rating", type: "INTEGER", description: "Stars out of five", nullable: true },
    { name: "review", type: "VARCHAR", description: "What was written", nullable: true },
    { name: "latitude", type: "DOUBLE", description: "The place's latitude", nullable: true },
    { name: "longitude", type: "DOUBLE", description: "The place's longitude", nullable: true },
  ],
  primaryKey: ["id"],
  semanticTimeColumn: "time",
  record: { titleColumns: ["place"], keyColumns: ["time", "rating"] },
  sharedDiscriminatorColumn: "account",
  exampleQueries: [
    "SELECT place, rating, time FROM google_place_reviews ORDER BY time DESC LIMIT 50",
    "SELECT rating, COUNT(*) AS reviews FROM google_place_reviews GROUP BY rating ORDER BY rating DESC",
  ],
};

function reviewRow(review: PlaceReview, account: string): Record<string, unknown> {
  return {
    id: review.id,
    account,
    time: review.time,
    place: review.place,
    address: review.address,
    url: review.url,
    rating: review.rating,
    review: review.text,
    latitude: review.latitude,
    longitude: review.longitude,
  };
}

/** The owner's own writing about a place: one row and one document per review. */
export const reviewFamily: FamilyHandler<PlaceReview> = {
  tableName: GOOGLE_PLACE_REVIEWS_TABLE,
  row: reviewRow,
  documentKeys: (review) => [review.id],

  async buildDocuments(key, ctx) {
    const [row] = await ctx.query(
      `SELECT id, ${epochMs("time", "at_ms")}, place, address, url, rating, review ` +
        `FROM ${GOOGLE_PLACE_REVIEWS_TABLE} WHERE account = ${sqlString(ctx.account)} ` +
        `AND id = ${sqlString(key)}`,
      1,
    );
    if (!row) return [];
    const at = rowTime(row.at_ms);
    const place = String(row.place ?? "");
    const address = rowText(row.address);
    const url = rowText(row.url);
    const body = rowText(row.review);
    const rating =
      Number.isFinite(Number(row.rating)) && row.rating !== null ? Number(row.rating) : null;
    const facts = [
      ...(rating !== null ? [`**Rating:** ${rating} of 5`] : []),
      ...(at ? [`**Written:** ${at.slice(0, 10)}`] : []),
      ...(address ? [`**Address:** ${address}`] : []),
      ...(url ? [`**Place:** ${url}`] : []),
    ];
    return listDocuments({
      resource: "maps_reviews",
      externalId: `maps_reviews:${String(row.id)}`,
      documentType: REVIEW_DOCUMENT_TYPE,
      title: `Review of ${place}`,
      summary: facts.join("  \n"),
      blocks: [
        {
          facts: { id: String(row.id), at: at ?? ctx.undatedAt },
          write: (writer) => {
            writer.text(body ?? (rating !== null ? `${rating} of 5 stars, no text.` : "No text."));
          },
        },
      ],
      createdAt: at ?? ctx.undatedAt,
      updatedAt: at ?? ctx.undatedAt,
      rolling: false,
      extra: rating !== null ? { rating } : {},
      ctx,
    });
  },
};
