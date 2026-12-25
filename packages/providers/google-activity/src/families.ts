// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { activityFamily } from "./documents.js";
import { reviewFamily } from "./place-reviews.js";
import { purchaseFamily } from "./play-purchases.js";
import { savedFamily } from "./saved-items.js";
import type { DocumentInput } from "@omnesis/types";
import type { ActivityEvent } from "./activity.js";
import type { DocumentContext } from "./itemized.js";
import type { PlaceReview } from "./place-reviews.js";
import type { PlayPurchase } from "./play-purchases.js";
import type { Family } from "./resources.js";
import type { SavedItem } from "./saved-items.js";

/** One record read from an export, in the form it is staged and stored. */
export type StagedRecord = ActivityEvent | SavedItem | PlaceReview | PlayPurchase;

/**
 * How one family of resources is stored: the table its records are rows of,
 * and the documents those rows are shown as.
 *
 * Documents are never built from an export directly. A record names the
 * documents it belongs to; once its row is stored, each named document is
 * rebuilt from every row it holds. So a document is always the whole of what
 * is stored for it, whichever export last added to it.
 */
export interface FamilyHandler<R> {
  tableName: string;
  row(record: R, account: string): Record<string, unknown>;
  /** The documents this record appears in, as keys {@link buildDocuments} reads. */
  documentKeys(record: R): string[];
  buildDocuments(key: string, ctx: DocumentContext): Promise<DocumentInput[]>;
}

/**
 * A staged export holds the records of one resource, and a resource belongs
 * to one family, so the handler a resource names is the handler of every
 * record staged for it. This is the one place that is taken on trust.
 */
function forAnyRecord<R extends StagedRecord>(
  handler: FamilyHandler<R>,
): FamilyHandler<StagedRecord> {
  return handler as unknown as FamilyHandler<StagedRecord>;
}

export const FAMILIES: Record<Family, FamilyHandler<StagedRecord>> = {
  activity: forAnyRecord(activityFamily),
  saved: forAnyRecord(savedFamily),
  reviews: forAnyRecord(reviewFamily),
  purchases: forAnyRecord(purchaseFamily),
};

const FAMILY_NAMES = Object.keys(FAMILIES) as Family[];

/** A document waiting to be rebuilt, as the cursor carries it. */
export function pendingDocument(family: Family, key: string): string {
  return `${family}|${key}`;
}

export function readPendingDocument(pending: string): { family: Family; key: string } | null {
  const cut = pending.indexOf("|");
  const family = FAMILY_NAMES.find((name) => name === pending.slice(0, cut));
  return cut > 0 && family ? { family, key: pending.slice(cut + 1) } : null;
}
