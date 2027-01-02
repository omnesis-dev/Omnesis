// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a source remembers of each page or row it has read.
 *
 * Notion gives no list of changes. A page put in the trash, taken out of it or
 * moved keeps its edit time, an edit time names only a minute, and a row's
 * formulas and rollups change without the row being edited. So each pass lists
 * everything and compares it with this record: what is new or differs is read,
 * and what is no longer listed is looked up by name.
 */

import { createHash } from "node:crypto";
import { mapNotionApiError } from "./api-error.js";
import { isNotionObjectNotFound, type NotionClient } from "./client.js";
import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints.js";

/** An entry per page or row, by its id without hyphens. */
export type Ledger = Record<string, string>;

/** Something that exists and was not read. It matches no fingerprint. */
export const UNREAD = "-";

/** Marks an entry read while its edit time could still cover another edit. */
const READ_AGAIN = "!";

/**
 * How long after its edit time a page may still change under the same one:
 * the minute the time names, and another for clocks that disagree.
 */
const SETTLE_MS = 2 * 60 * 1000;

/** Lookups one pass makes for what its listing left out; the rest wait for the next. */
export const LOOKUPS_PER_PASS = 200;

export function plainId(notionId: string): string {
  return notionId.replace(/-/g, "");
}

/** The ledger entry of something read now: its edit time, and what else of it is shown. */
export function fingerprint(editedAt: string, shown: readonly unknown[], now: number): string {
  const edited = Date.parse(editedAt);
  const digest = createHash("sha256").update(JSON.stringify(shown)).digest("base64url");
  const entry = `${Math.floor(edited / 60_000).toString(36)}.${digest.slice(0, 12)}`;
  return now - edited < SETTLE_MS ? entry + READ_AGAIN : entry;
}

/** Whether what was listed now must be read, given what the ledger says of it. */
export function isUnchanged(entry: string | undefined, listed: string): boolean {
  return entry !== undefined && !entry.endsWith(READ_AGAIN) && entry === listed;
}

/** Whether both entries carry the same edit time, and the first was settled. */
export function sameEdit(entry: string | undefined, listed: string): boolean {
  return (
    entry !== undefined &&
    !entry.endsWith(READ_AGAIN) &&
    entry.split(".")[0] === listed.split(".")[0]
  );
}

export function isFullPage(result: unknown): result is PageObjectResponse {
  return (
    typeof result === "object" &&
    result !== null &&
    "properties" in result &&
    (result as { object?: string }).object === "page"
  );
}

export function isTrashed(object: {
  archived?: boolean;
  is_archived?: boolean;
  in_trash?: boolean;
}): boolean {
  return Boolean(object.archived || object.is_archived || object.in_trash);
}

/** What became of a page a listing left out. */
export type Whereabouts =
  | { kind: "trashed" }
  /** Deleted for good, or no longer shared with Omnesis; Notion does not say which. */
  | { kind: "not-found" }
  | { kind: "exists"; page: PageObjectResponse }
  /** Notion did not answer, so nothing is known. */
  | { kind: "unknown" };

export async function lookUpPage(client: NotionClient, id: string): Promise<Whereabouts> {
  try {
    const page = await client.getPage(id);
    if (!isFullPage(page)) return { kind: "unknown" };
    return isTrashed(page) ? { kind: "trashed" } : { kind: "exists", page };
  } catch (err) {
    if (isNotionObjectNotFound(err)) return { kind: "not-found" };
    // A withdrawn grant answers every lookup the same way and must be reported.
    const mapped = mapNotionApiError(err);
    if ((mapped as { kind?: string }).kind === "auth") throw err;
    return { kind: "unknown" };
  }
}
