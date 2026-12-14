// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { computeContentHash, countryNameToISO2, createLogger, normalizePhone } from "@omnesis/core";
import { renderItemizedParts } from "@omnesis/types";
import {
  cutoffMs,
  fingerprint,
  groupRows,
  planPage,
  settlePage,
  storeUnavailablePage,
  utcDay,
  utcTime,
  type OmatelCursor,
} from "./group-sync.js";
import { OMATEL_CALL_LOG_TABLE } from "./schemas.js";
import { historyCoverage } from "./coverage.js";
import { CALLS_STORE, openStore } from "./store.js";
import type {
  DocumentInput,
  DocumentItemFacts,
  ItemizedBlock,
  PersonMention,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import type { StructuredSyncResult } from "@omnesis/source-sdk";

const log = createLogger("source:omatel-calls");

/**
 * Bump when what a day document carries changes — its rendering, or what it
 * declares beside the body — so every day renders again.
 */
export const CALLS_RENDER_VERSION = 2;

/**
 * The most text one day document carries, in characters. A longer day
 * continues in further documents.
 */
export const MAX_DAY_PART_CHARS = 2_000_000;

/**
 * The id a call's item carries. omatel gives the number of a deleted last
 * call to the next one stored, so the call's start is part of the id: a
 * number that comes back for another call is another item.
 */
export function callItemId(row: Pick<CallRow, "id" | "started_at">): string {
  return `${row.id}:${row.started_at}`;
}

const PAGE_DAYS = 100;

/** One row of omatel's `calls` table. Times are epoch milliseconds, duration seconds. */
export interface CallRow {
  id: number;
  number: string;
  raw_number: string;
  direction: string;
  outcome: string;
  started_at: number;
  duration: number;
}

export interface CallsSyncOptions {
  dataDir: string;
  sourceId: SourceId;
  providerId: ProviderId;
  dataCutoff?: string;
  /** ISO 3166 region for numbers omatel could not normalize to E.164. */
  phoneRegion?: string;
  /** The most text one document carries; {@link MAX_DAY_PART_CHARS} when unset. */
  maxPartChars?: number;
}

/** How each omatel outcome reads in a day's list, and whether the call connected. */
const OUTCOMES: Record<string, { label: string; connected: boolean }> = {
  answered: { label: "", connected: true },
  missed: { label: "missed", connected: false },
  rejected: { label: "declined", connected: false },
  blocked: { label: "blocked", connected: false },
  unanswered: { label: "no answer", connected: false },
  failed: { label: "failed", connected: false },
};

function outcomeOf(row: CallRow): { label: string; connected: boolean } {
  return OUTCOMES[row.outcome] ?? { label: row.outcome, connected: false };
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

/** The peer's E.164 number: omatel's own normalization, else ours, else nothing. */
export function peerPhone(
  row: { number: string; raw_number: string },
  region?: string,
): string | undefined {
  const hint = countryNameToISO2(region);
  return normalizePhone(row.number, hint) ?? normalizePhone(row.raw_number, hint) ?? undefined;
}

export function readCalls(dataDir: string, dataCutoff?: string): CallRow[] | null {
  const db = openStore(dataDir, CALLS_STORE);
  if (!db) return null;
  try {
    return db
      .prepare(
        `SELECT id, number, raw_number, direction, outcome, started_at, duration
         FROM calls WHERE started_at >= ? ORDER BY started_at, id`,
      )
      .all(cutoffMs(dataCutoff)) as CallRow[];
  } finally {
    db.close();
  }
}

export function callToRecord(row: CallRow, region?: string): Record<string, unknown> {
  const phone = peerPhone(row, region);
  return {
    id: String(row.id),
    date: utcDay(row.started_at),
    time: new Date(row.started_at).toISOString(),
    direction: row.direction === "out" ? "outgoing" : "incoming",
    outcome: row.outcome,
    duration_seconds: row.duration,
    connected: outcomeOf(row).connected,
    counterparty: phone ?? (row.raw_number || row.number || "unknown"),
  };
}

/**
 * The documents of one day of calls: one, or several parts when the day's
 * list is more than one document carries. Every part opens with the day's
 * heading and total.
 */
export function buildCallDay(
  day: string,
  rows: readonly CallRow[],
  opts: Pick<CallsSyncOptions, "sourceId" | "providerId" | "phoneRegion" | "maxPartChars">,
): DocumentInput[] {
  const people: PersonMention[] = [{ role: "participant", name: "You", isSelf: true }];
  const seen = new Set<string>();
  const calls: Record<string, unknown>[] = [];
  let talked = 0;
  // The total is written above the calls, so every call is worked out before
  // any of the body is.
  const blocks = rows.map((row): ItemizedBlock => {
    const outgoing = row.direction === "out";
    const { label, connected } = outcomeOf(row);
    const phone = peerPhone(row, opts.phoneRegion);
    const peer = phone ?? (row.raw_number || row.number || "Unknown");
    const qualifier = connected ? `, ${formatDuration(row.duration)}` : ` (${label})`;
    if (connected) talked += row.duration;
    if (phone && !seen.has(phone)) {
      seen.add(phone);
      people.push({ role: "participant", phones: [phone] });
    }
    calls.push({
      time: new Date(row.started_at).toISOString(),
      direction: outgoing ? "outgoing" : "incoming",
      outcome: row.outcome,
      durationSeconds: row.duration,
      connected,
      peer: phone ?? null,
    });
    const facts: DocumentItemFacts = {
      id: callItemId(row),
      at: row.started_at,
      ...(outgoing
        ? { author: { isSelf: true }, flags: ["fromSelf"] as const }
        : phone
          ? { author: { identifiers: [{ kind: "phone", value: phone }] } }
          : {}),
      // A call has no words: it changes when its direction, length or
      // outcome does.
      fingerprintOf: [outgoing ? "outgoing" : "incoming", row.duration, row.outcome].join("|"),
    };
    const line = `- ${utcTime(row.started_at)} ${outgoing ? "Outgoing" : "Incoming"} call ${outgoing ? "→" : "←"} ${peer}${qualifier}`;
    return { facts, write: (writer) => writer.append(line) };
  });
  const total = `**Total:** ${rows.length} call${rows.length === 1 ? "" : "s"}, ${formatDuration(talked)}\n${rows.length > 0 ? "\n" : ""}`;
  const partNote = (part: number, parts: number): string =>
    parts > 1 ? ` (part ${part} of ${parts})` : "";
  return renderItemizedParts({
    externalId: `call-log:${day}`,
    maxChars: opts.maxPartChars ?? MAX_DAY_PART_CHARS,
    separator: "\n",
    header: (part, parts) => `# Calls — ${day}${partNote(part, parts)}\n\n${total}`,
    blocks,
  }).map(({ externalId, content, items, continuation }) => ({
    providerId: opts.providerId,
    sourceId: opts.sourceId,
    externalId,
    title: `Calls — ${day}${continuation ? partNote(continuation.part, continuation.parts) : ""}`,
    content,
    contentHash: computeContentHash(content),
    items,
    ...(continuation ? { continuation } : {}),
    metadata: {
      documentType: "call-log",
      // Rewritten whenever a call lands on this day: batch it with the day's
      // other rolling documents instead of waking the agent per edit.
      rollingAggregate: true,
      people,
      tags: [],
      // The whole day's figures, on every part of it.
      extra: { date: day, callCount: rows.length, totalDurationSeconds: talked, calls },
    },
    sourceCreatedAt: `${day}T00:00:00.000Z`,
    sourceUpdatedAt: `${day}T23:59:59.999Z`,
  }));
}

/**
 * One page of the call log: one `call-log` document per UTC day, rebuilt only
 * when that day's calls changed, and one `omatel_call_log` row per call.
 */
export function syncCalls(
  cursor: OmatelCursor | null,
  opts: CallsSyncOptions,
): StructuredSyncResult<OmatelCursor> {
  const rows = readCalls(opts.dataDir, opts.dataCutoff);
  if (rows === null) {
    return storeUnavailablePage(cursor, CALLS_RENDER_VERSION, CALLS_STORE.file, opts.dataCutoff);
  }
  const days = groupRows(rows, (row) => utcDay(row.started_at));
  const current = new Map(
    [...days].map(([day, dayRows]) => [day, fingerprint([opts.phoneRegion ?? null, dayRows])]),
  );
  const plan = planPage(cursor, current, CALLS_RENDER_VERSION, PAGE_DAYS);
  const renderedParts = new Map<string, number>();
  const documents = plan.render.flatMap((day) => {
    const parts = buildCallDay(day, days.get(day)!, opts);
    renderedParts.set(day, parts.length);
    return parts;
  });
  const settled = settlePage(plan, renderedParts, (day) => `call-log:${day}`);
  const records = plan.render.flatMap((day) =>
    days.get(day)!.map((row) => callToRecord(row, opts.phoneRegion)),
  );
  if (plan.render.length > 0 || plan.removed.length > 0) {
    log.info(
      `Call log page: ${plan.render.length} days rendered, ${plan.removed.length} removed, ${records.length} calls (hasMore: ${plan.hasMore})`,
    );
  }
  return {
    analytics: {
      tableName: OMATEL_CALL_LOG_TABLE,
      records,
      // The last page of every cycle names every call still in the store, so
      // a call the owner deleted leaves the table once enough snapshots agree.
      ...(plan.hasMore ? {} : { presentKeys: rows.map((row) => ({ id: String(row.id) })) }),
    },
    documents,
    deletedExternalIds: settled.deletedExternalIds,
    cursor: settled.cursor,
    hasMore: plan.hasMore,
    // A complete read clears a withheld snapshot an unavailable store left.
    issues: plan.hasMore ? undefined : [],
    progress: {
      phase: cursor === null ? "bootstrap" : "incremental",
      processed: Object.keys(plan.next.groups).length,
      total: current.size,
      percentComplete:
        current.size > 0
          ? Math.round((Object.keys(plan.next.groups).length / current.size) * 100)
          : 100,
      ...historyCoverage(opts.dataCutoff),
    },
  };
}
