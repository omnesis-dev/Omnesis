// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import type { Product } from "./products.js";

/**
 * One activity record as this source stores it.
 *
 * Google's export has no identifier for a record, so `id` is derived from the
 * fields that make a record what it is. The same record exported twice (an
 * overlapping window, a repeated full export) therefore lands on the same row.
 */
export interface ActivityEvent {
  id: string;
  product: Product;
  /** ISO 8601 UTC. */
  time: string;
  /** The card heading Google shows, usually the product or site name. */
  header: string;
  /** What happened, in Google's words: "Searched for …", "Watched …". */
  title: string;
  titleUrl: string | null;
  /** The lines under the title: a channel, a place, a result. */
  subtitles: Array<{ name: string; url: string | null }>;
  /** Where the activity came from, when Google says ("From Google Ads"). */
  details: string[];
  description: string | null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Google wraps most outbound links in a redirect through its own domain. The
 * destination is what the owner visited, so it is what gets stored.
 */
export function unwrapGoogleRedirect(url: string): string {
  try {
    const parsed = new URL(url);
    if (/(^|\.)google\.[a-z.]+$/u.test(parsed.hostname) && parsed.pathname === "/url") {
      const target = parsed.searchParams.get("q") ?? parsed.searchParams.get("url");
      if (target && /^https?:\/\//u.test(target)) return target;
    }
  } catch {
    // Not a URL this can read; stored as exported.
  }
  return url;
}

function link(value: unknown): string | null {
  const raw = text(value);
  if (!raw || !/^https?:\/\//u.test(raw)) return null;
  return unwrapGoogleRedirect(raw);
}

export function activityId(
  account: string,
  product: Product,
  time: string,
  title: string,
  titleUrl: string | null,
): string {
  return createHash("sha256")
    .update([account, product, time, title, titleUrl ?? ""].join("\n"))
    .digest("hex")
    .slice(0, 32);
}

/**
 * Read one exported record. Returns `null` for a value that is not an
 * activity record: it has no time or no title to stand for it.
 */
export function normalizeActivity(
  raw: unknown,
  product: Product,
  account: string,
): ActivityEvent | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const title = text(record.title);
  const rawTime = text(record.time);
  if (!title || !rawTime) return null;
  const parsed = Date.parse(rawTime);
  if (!Number.isFinite(parsed)) return null;
  const time = new Date(parsed).toISOString();
  const titleUrl = link(record.titleUrl);

  const subtitles: ActivityEvent["subtitles"] = [];
  if (Array.isArray(record.subtitles)) {
    for (const entry of record.subtitles) {
      if (typeof entry !== "object" || entry === null) continue;
      const name = text((entry as Record<string, unknown>).name);
      if (name) subtitles.push({ name, url: link((entry as Record<string, unknown>).url) });
    }
  }
  const details: string[] = [];
  if (Array.isArray(record.details)) {
    for (const entry of record.details) {
      if (typeof entry !== "object" || entry === null) continue;
      const name = text((entry as Record<string, unknown>).name);
      if (name) details.push(name);
    }
  }

  return {
    id: activityId(account, product, time, title, titleUrl),
    product,
    time,
    header: text(record.header) ?? "",
    title,
    titleUrl,
    subtitles,
    details,
    description: text(record.description),
  };
}

/** The UTC calendar day an event falls on. */
export function dayOf(time: string): string {
  return time.slice(0, 10);
}
