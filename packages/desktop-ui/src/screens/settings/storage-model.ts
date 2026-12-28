// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

const month = z.looseObject({
  month: z.string().nullish(),
  payloadBytes: z.number(),
  trimmableDocuments: z.number().nullish(),
});
const cleanupJob = z.looseObject({
  id: z.string(),
  target: z.string(),
  state: z.string(),
  removed: z.number().default(0),
  protected: z.number().default(0),
  hasPendingRemoval: z.boolean().nullish(),
});
export type CleanupJob = z.infer<typeof cleanupJob>;

export const storageSnapshot = z.looseObject({
  physical: z.looseObject({ totalBytes: z.number() }).nullish(),
  logical: z
    .looseObject({
      sources: z.array(
        z.looseObject({
          sourceId: z.string(),
          payloadBytes: z.number(),
          months: z.array(month).nullish(),
        }),
      ),
    })
    .nullish(),
  index: z
    .looseObject({
      lexicalBytes: z.number().nullish(),
      sources: z.array(
        z.looseObject({
          sourceId: z.string(),
          month: z.string().nullish(),
          textBytes: z.number(),
          embeddingBytes: z.number(),
        }),
      ),
    })
    .nullish(),
  pressure: z.looseObject({
    state: z.string(),
    reasons: z.array(z.string()).nullish(),
    usageBytes: z.number().nullish(),
    volumes: z
      .array(z.looseObject({ totalBytes: z.number(), availableBytes: z.number() }))
      .nullish(),
    policy: z.looseObject({ maxDiskUsedPercent: z.number(), minFreeBytes: z.number() }).nullish(),
  }),
  policy: z.looseObject({ maxBytes: z.number().nullish() }),
  retention: z.array(z.looseObject({ sourceId: z.string(), maxAgeDays: z.number().nullish() })),
  trimJobs: z
    .array(z.looseObject({ id: z.string(), sourceId: z.string(), state: z.string() }))
    .default([]),
  cleanupJobs: z.array(cleanupJob).default([]),
});
export type StorageSnapshot = z.infer<typeof storageSnapshot>;

/** The unit a limit is set in by every client of the library. */
const GIB = 1024 ** 3;
const DAY_MS = 86_400_000;
const DATED = /^\d{4}-(0[1-9]|1[0-2])$/;

const positive = (value: number | null | undefined): number => Math.max(0, value ?? 0);

export const isActive = (job: { readonly state: string }): boolean =>
  job.state === "queued" || job.state === "running";

/** A size limit the owner typed, in GiB, as bytes. */
export function quotaBytes(text: string): number | undefined {
  const amount = Number(text.trim().replace(",", "."));
  if (text.trim() === "" || !Number.isFinite(amount) || amount <= 0 || amount > 9_000_000) {
    return undefined;
  }
  return Math.max(1, Math.floor(amount * GIB));
}

/** A size as the owner would type it, never rounded to nothing. */
export function gibibytes(bytes: number): string {
  const amount = bytes / GIB;
  return String(amount < 0.01 ? Number(amount.toPrecision(2)) : Math.round(amount * 100) / 100);
}

/** The keyword index is shared, so each source takes a part of it as large as its part of the text. */
function indexShare(snapshot: StorageSnapshot): (textBytes: number) => number {
  const text = (snapshot.index?.sources ?? []).reduce(
    (sum, row) => sum + positive(row.textBytes),
    0,
  );
  const lexical = positive(snapshot.index?.lexicalBytes);
  return (textBytes) => (text > 0 ? (lexical * positive(textBytes)) / text : 0);
}

/** What each source takes, or undefined until the library has measured it. */
export function sourceBytes(snapshot: StorageSnapshot): ReadonlyMap<string, number> | undefined {
  if (!snapshot.logical) return undefined;
  const bytes = new Map<string, number>();
  const add = (id: string, amount: number) => bytes.set(id, (bytes.get(id) ?? 0) + amount);
  for (const { sourceId, payloadBytes } of snapshot.logical.sources) {
    add(sourceId, positive(payloadBytes));
  }
  const share = indexShare(snapshot);
  for (const { sourceId, textBytes, embeddingBytes } of snapshot.index?.sources ?? []) {
    add(sourceId, positive(textBytes) + positive(embeddingBytes) + share(textBytes));
  }
  return bytes;
}

export interface RetentionMonth {
  /** As YYYY-MM. */
  readonly month: string;
  readonly bytes: number;
  readonly outcome: "kept" | "removable" | "uncertain";
}

export interface RetentionPreview {
  readonly cutoff: Date | undefined;
  readonly kept: number;
  readonly removable: number;
  /** In the month of the cutoff, or without a date, so it may stay or go. */
  readonly uncertain: number;
  /** The size of the search index is not known, so the amounts are too small. */
  readonly partial: boolean;
  readonly months: readonly RetentionMonth[];
}

/**
 * What a rule that keeps the last days of a source would remove now. Undefined when the library's
 * monthly sizes are missing or don't add up, because a wrong estimate is worse than none.
 */
export function retentionPreview(
  snapshot: StorageSnapshot,
  sourceId: string,
  days: number | null,
  now: Date,
): RetentionPreview | undefined {
  const measured = (snapshot.logical?.sources ?? []).filter((row) => row.sourceId === sourceId);
  if (measured.length === 0) return undefined;
  const amounts = new Map<string, number>();
  const add = (key: string, amount: number) => amounts.set(key, (amounts.get(key) ?? 0) + amount);
  /** Months in which nothing may be removed. */
  const guarded = new Set<string>();
  for (const source of measured) {
    const months = source.months;
    if (!months || months.some(({ payloadBytes }) => payloadBytes < 0)) return undefined;
    if (months.reduce((sum, item) => sum + item.payloadBytes, 0) !== source.payloadBytes) {
      return undefined;
    }
    for (const item of months) {
      add(item.month ?? "", item.payloadBytes);
      if (item.trimmableDocuments === 0) guarded.add(item.month ?? "");
    }
  }
  const share = indexShare(snapshot);
  for (const row of snapshot.index?.sources ?? []) {
    if (row.sourceId !== sourceId) continue;
    add(
      row.month ?? "",
      positive(row.textBytes) + positive(row.embeddingBytes) + share(row.textBytes),
    );
  }

  const cutoff = days === null ? undefined : new Date(now.getTime() - days * DAY_MS);
  const cutoffMonth = cutoff?.toISOString().slice(0, 7);
  const thisMonth = now.toISOString().slice(0, 7);
  const totals = { kept: 0, removable: 0, uncertain: 0 };
  const months: RetentionMonth[] = [];
  for (const [key, bytes] of [...amounts].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const dated = DATED.test(key) && key <= thisMonth;
    let outcome: RetentionMonth["outcome"] = "kept";
    if (cutoffMonth !== undefined && !guarded.has(key)) {
      if (!dated || key === cutoffMonth) outcome = "uncertain";
      else if (key < cutoffMonth) outcome = "removable";
    }
    totals[outcome] += bytes;
    if (dated) months.push({ month: key, bytes, outcome });
  }
  return {
    cutoff,
    ...totals,
    partial: typeof snapshot.index?.lexicalBytes !== "number" || snapshot.index.lexicalBytes < 0,
    months,
  };
}

const ordinal = (key: string): number => Number(key.slice(0, 4)) * 12 + Number(key.slice(5)) - 1;
const MOST_BARS = 72;

export interface RetentionBar {
  /** A month as YYYY-MM, or a year. */
  readonly period: string;
  readonly bytes: number;
  readonly removed: number;
}

/** One bar for each month, empty ones included, or for each year when the history is long. */
export function retentionBars(months: readonly RetentionMonth[]): RetentionBar[] {
  const first = months[0];
  const last = months.at(-1);
  if (!first || !last) return [];
  const yearly = ordinal(last.month) - ordinal(first.month) >= MOST_BARS;
  const step = yearly ? 12 : 1;
  const place = (key: string): number => Math.floor(ordinal(key) / step);
  const start = place(first.month);
  const bars = Array.from({ length: place(last.month) - start + 1 }, (_, index) => {
    const at = (start + index) * step;
    const year = String(Math.floor(at / 12)).padStart(4, "0");
    return {
      period: yearly ? year : `${year}-${String((at % 12) + 1).padStart(2, "0")}`,
      bytes: 0,
      removed: 0,
    };
  });
  for (const { month: key, bytes, outcome } of months) {
    const bar = bars[place(key) - start]!;
    bar.bytes += bytes;
    if (outcome === "removable") bar.removed += bytes;
  }
  return bars;
}
