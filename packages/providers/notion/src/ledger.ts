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
import { RequestTimeoutError, isHTTPResponseError } from "@notionhq/client";
import { mapNotionApiError } from "./api-error.js";
import { isNotionObjectNotFound, type NotionClient } from "./client.js";
import type { SyncIssue } from "@omnesis/types";
import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints.js";

/** An entry per page or row, by its id without hyphens. */
export type Ledger = Record<string, string>;

/**
 * Something that exists and was not read. With a time and a count after it, a
 * read failed that many times and is tried again from then on.
 */
export const UNREAD = "-";

/** Ends an entry read while its edit time could still cover another edit. */
const READ_AGAIN = "!";

/** Something that was read and shows a title that has changed since. */
export const STALE = UNREAD + READ_AGAIN;

/** Ends an entry whose turn in the daily reading of everything has come. */
const DUE = "~";

/**
 * How long after its edit time a page may still change under the same one:
 * the minute the time names, and another for clocks that disagree.
 */
const SETTLE_MS = 2 * 60 * 1000;

/** Longest wait between two attempts at a page that cannot be read. */
const LONGEST_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * Pages or rows one pass reads again only because their turn has come, so that
 * a large workspace spreads them over the day and edits are not kept waiting.
 */
export const REREADS_PER_PASS = 500;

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

/**
 * What the ledger says of something listed now: it changed or was never read,
 * it is as it was, it is as it was and its turn to be read again has come, or
 * it could not be read and the next attempt is not due.
 */
export type Standing = "changed" | "current" | "due" | "waiting";

export function standingOf(entry: string | undefined, listed: string, now: number): Standing {
  if (entry === undefined) return "changed";
  if (entry.startsWith(UNREAD)) return now >= failuresOf(entry).retryAt ? "changed" : "waiting";
  if (entry.endsWith(DUE)) return entry.slice(0, -1) === listed ? "due" : "changed";
  return !entry.endsWith(READ_AGAIN) && entry === listed ? "current" : "changed";
}

/** Whether both entries carry the same edit time, and the first was settled. */
export function sameEdit(entry: string | undefined, listed: string): boolean {
  return (
    entry !== undefined &&
    !entry.endsWith(READ_AGAIN) &&
    entry.split(".")[0] === listed.split(".")[0]
  );
}

/** The ledger with the turn of everything in it come. */
export function allDue(ledger: Ledger): Ledger {
  return Object.fromEntries(
    Object.entries(ledger).map(([id, entry]) => [
      id,
      entry.startsWith(UNREAD) || entry.endsWith(DUE) || entry.endsWith(READ_AGAIN)
        ? entry
        : entry + DUE,
    ]),
  );
}

/** Whether something in it still waits for its turn to be read again. */
export function hasDue(ledger: Ledger): boolean {
  return Object.values(ledger).some((entry) => entry.endsWith(DUE));
}

/** The ids of what still waits for its turn to be read again. */
export function dueIds(ledger: Ledger): string[] {
  return Object.keys(ledger).filter((id) => ledger[id]!.endsWith(DUE));
}

/** The ids of what shows a title that has changed since it was read. */
export function staleIds(ledger: Ledger): string[] {
  return Object.keys(ledger).filter((id) => ledger[id] === STALE);
}

/** Have something read again, unless it waits to be read already. */
export function markStale(ledger: Ledger, id: string): void {
  if (ledger[id] !== undefined && !ledger[id].startsWith(UNREAD)) ledger[id] = STALE;
}

function failuresOf(entry: string | undefined): { failures: number; retryAt: number } {
  const [minute, failures] = entry?.startsWith(UNREAD) ? entry.slice(1).split(".") : [];
  if (!minute || !failures) return { failures: 0, retryAt: 0 };
  return { failures: Number(failures), retryAt: Number.parseInt(minute, 36) * 60_000 };
}

/**
 * The entry of something that could not be read: at the next pass it is tried
 * once more, and then at growing intervals.
 */
export function failedRead(before: string | undefined, now: number): string {
  const failures = failuresOf(before).failures + 1;
  const wait = failures === 1 ? 0 : Math.min(2 ** (failures - 2) * 3_600_000, LONGEST_WAIT_MS);
  return `${UNREAD}${Math.floor((now + wait) / 60_000).toString(36)}.${failures}`;
}

/** What to tell the operator about what failed to be read more than once. */
export function unreadableIssues(unit: "pages" | "rows", ledgers: readonly Ledger[]): SyncIssue[] {
  const count = ledgers
    .flatMap((ledger) => Object.values(ledger))
    .filter((entry) => failuresOf(entry).failures > 1).length;
  if (count === 0) return [];
  return [
    {
      code: `notion-${unit}-unreadable`,
      scope: "item",
      kind: "transient",
      count,
      message: `Notion did not return the content of ${count} ${unit}. Omnesis keeps what it has of them and tries again at growing intervals.`,
    },
  ];
}

/**
 * Whether an error may concern only the one object that was asked for, and not
 * the connection as a whole. Notion can take too long over a single page every
 * time it is asked; that it is slow with everything shows in several in a row.
 */
export function isAboutOneObject(err: unknown): boolean {
  if (RequestTimeoutError.isRequestTimeoutError(err)) return true;
  if (!isHTTPResponseError(err)) return false;
  const { kind } = mapNotionApiError(err);
  return kind !== "auth" && kind !== "rate-limit";
}

/** Whether Notion failed to answer, rather than refusing. */
export function isNoAnswer(err: unknown): boolean {
  const { kind } = mapNotionApiError(err);
  return kind === "transient" || kind === "network";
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
  | { kind: "trashed"; page: PageObjectResponse }
  /** Deleted for good, or no longer shared with Omnesis; Notion does not say which. */
  | { kind: "not-found" }
  | { kind: "exists"; page: PageObjectResponse }
  /** Notion did not answer, so nothing is known. */
  | { kind: "unknown" };

export async function lookUpPage(client: NotionClient, id: string): Promise<Whereabouts> {
  try {
    const page = await client.getPage(id);
    if (!isFullPage(page)) return { kind: "unknown" };
    return { kind: isTrashed(page) ? "trashed" : "exists", page };
  } catch (err) {
    if (isNotionObjectNotFound(err)) return { kind: "not-found" };
    // A withdrawn grant answers every lookup the same way and must be reported.
    const mapped = mapNotionApiError(err);
    if ((mapped as { kind?: string }).kind === "auth") throw err;
    return { kind: "unknown" };
  }
}
