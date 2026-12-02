// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { SyncError } from "@omnesis/types";

const log = createLogger("source:github-commits");

/** The author entry that stands for the account the token belongs to. */
export const SELF_AUTHOR = "me";

/** GitHub's login rule: alphanumerics and single inner dashes, at most 39. */
const LOGIN_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;

/**
 * Which commits of each repository the commits source reads.
 *
 * `authors` narrows every listing to commits whose author is one of these
 * GitHub logins or commit emails. GitHub applies it server-side (the commits
 * listing's `author` parameter, one identity per request), so a fork carrying
 * an upstream project's whole history costs one short listing per identity
 * rather than a walk of that history. Co-authors named only in a commit
 * message's trailers are not matched: GitHub offers no way to ask for them.
 *
 * `allBranches` reads every branch instead of the default branch alone — where
 * work on a fork usually lives before it becomes a pull request upstream.
 */
export interface CommitSelection {
  authors?: string[];
  allBranches?: boolean;
}

/** One commits listing: a branch (the default when absent) and an author. */
export interface CommitQuery {
  branch?: string;
  author?: string;
}

function param(sourceConfig: Record<string, unknown> | undefined, name: string): unknown {
  const params = (sourceConfig?.params ?? {}) as Record<string, unknown>;
  return params[name] ?? sourceConfig?.[name];
}

/**
 * Parse the `authors` setting: comma-separated GitHub logins or commit emails,
 * where `me` is the token's own user. Malformed entries are skipped with a
 * warning; a setting that parses to nothing is refused rather than widened to
 * every author, for the same reason as the repository filter.
 */
export function parseAuthors(value: unknown, selfLogin: string | undefined): string[] | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const items = Array.isArray(value) ? value : String(value).split(",");
  const entries = items.map((v) => String(v).trim()).filter((v) => v.length > 0);
  // Keyed case-insensitively; an email keeps its case as written, since a
  // commit email is matched as stored. Logins are case-insensitive on GitHub.
  const authors = new Map<string, string>();
  for (const entry of entries) {
    const lower = entry.toLowerCase();
    if (lower === SELF_AUTHOR) {
      if (selfLogin) authors.set(selfLogin.toLowerCase(), selfLogin.toLowerCase());
      else log.warn(`Ignoring author "${SELF_AUTHOR}" — this account's login is unknown`);
    } else if (LOGIN_RE.test(lower)) {
      authors.set(lower, lower);
    } else if (EMAIL_RE.test(entry)) {
      if (!authors.has(lower)) authors.set(lower, entry);
    } else {
      log.warn(`Ignoring malformed author entry "${entry}" — expected a GitHub login or email`);
    }
  }
  if (entries.length > 0 && authors.size === 0) {
    throw new SyncError(
      "unknown",
      `The author filter has no valid login or email entries (got: ${entries.join(", ")}).`,
    );
  }
  return authors.size > 0 ? [...authors.values()].sort() : undefined;
}

/** Read the commit selection from a source's stored config (nested `params` or flat). */
export function commitSelection(
  sourceConfig: Record<string, unknown> | undefined,
  selfLogin: string | undefined,
): CommitSelection {
  const authors = parseAuthors(param(sourceConfig, "authors"), selfLogin);
  const branches = param(sourceConfig, "branches");
  const allBranches = String(branches ?? "").trim() === "all";
  return { ...(authors ? { authors } : {}), ...(allBranches ? { allBranches } : {}) };
}

/** A stable key for comparing two selections; the default selection is "". */
export function selectionKey(selection: CommitSelection | undefined): string {
  const authors = selection?.authors ?? [];
  const allBranches = selection?.allBranches === true;
  if (authors.length === 0 && !allBranches) return "";
  return JSON.stringify({ authors, allBranches });
}

/** The listings one repository needs: each branch crossed with each author. */
export function commitQueries(
  selection: CommitSelection | undefined,
  branches: readonly string[] | undefined,
): CommitQuery[] {
  const branchList: Array<string | undefined> = branches ? [...branches] : [undefined];
  const authorList: Array<string | undefined> = selection?.authors?.length
    ? selection.authors
    : [undefined];
  const queries: CommitQuery[] = [];
  for (const branch of branchList) {
    for (const author of authorList) {
      queries.push({
        ...(branch !== undefined ? { branch } : {}),
        ...(author !== undefined ? { author } : {}),
      });
    }
  }
  return queries;
}

export function isCommitSelection(v: unknown): v is CommitSelection {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const s = v as Record<string, unknown>;
  if (
    s.authors !== undefined &&
    !(Array.isArray(s.authors) && s.authors.every((a) => typeof a === "string"))
  ) {
    return false;
  }
  return s.allBranches === undefined || typeof s.allBranches === "boolean";
}
