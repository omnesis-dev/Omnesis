// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";

/** A trimmed, non-empty string, or `null` for anything else. */
export function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A web address, or `null` for anything that is not one. */
export function httpUrl(value: unknown): string | null {
  const raw = text(value);
  return raw && /^https?:\/\//iu.test(raw) ? raw : null;
}

/** The first millisecond of the year 10000, which ISO 8601 and SQL write differently. */
const END_OF_TIME_MS = Date.UTC(10000, 0, 1);

/** An instant in epoch milliseconds as ISO 8601 UTC, or `null` for one no record can have. */
export function isoFromMs(ms: number): string | null {
  return Number.isFinite(ms) && Math.abs(ms) < END_OF_TIME_MS ? new Date(ms).toISOString() : null;
}

/** An instant as ISO 8601 UTC, or `null` when the value names none. */
export function isoTime(value: unknown): string | null {
  const raw = text(value);
  return raw ? isoFromMs(Date.parse(raw)) : null;
}

/**
 * An identifier derived from the fields that make a record what it is.
 *
 * Google's exports carry no identifier for most records, so the same record
 * exported twice has to land on the same row by its content.
 */
export function contentId(...parts: Array<string | null>): string {
  return createHash("sha256")
    .update(parts.map((part) => part ?? "").join("\n"))
    .digest("hex")
    .slice(0, 32);
}

/** A string as a SQL literal. */
export function sqlString(value: string): string {
  return `'${value.replace(/'/gu, "''")}'`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Text with its HTML or XML character references resolved. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}
