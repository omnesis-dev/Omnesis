// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  canonicalizeInterval,
  intervalOverlapsWindow,
  MAX_TIME_ZONE_SHIFT_MS,
} from "@omnesis/core";
import { z } from "zod";
import { TEMPORAL_KINDS, temporalVocabularyCheck, type TemporalKind } from "@omnesis/types";
import { DOCUMENTS_SOURCE_EXTERNAL_ID_INDEX } from "../../data/migration-187-documents-source-external-index.js";
import { resolveTemporalRange } from "../../enrichment/temporal/temporal-range.js";
import { boundedOriginalHeaderSql, isCognitionAuthoredDocument } from "../cognition-authored.js";
import { brainSourceInclusionSql } from "../source-exclusion.js";
import {
  eventFingerprint,
  localProjectionBounds,
  MAX_SCHEDULE_ENTRIES,
} from "./orientation-analytics.js";
import { localDay, shiftDay } from "./orientation-clock.js";
import { isClaimIdentifier } from "./references.js";
import type {
  OrientationCandidate,
  OrientationScheduleEntry,
  OrientationWindow,
} from "./orientation-types.js";
import type Database from "better-sqlite3";

type Projection = {
  id: string;
  source: string;
  documentType: string | null;
  eventStatus: string | null;
  selfResponseStatus: string | null;
  created: string | null;
  updated: string | null;
  kind: TemporalKind;
  modality: "scheduled" | "asserted";
  label: string;
  startMs: number;
  endExclusiveMs: number;
  startCanonical: string;
  endCanonical: string;
  precision: "instant" | "day";
};

// Give each kind a presentation policy. Episodes describe observed history.
// A newly introduced kind needs an explicit decision before it can appear.
const display: Record<TemporalKind, { booking?: true; due?: true; label?: string } | null> = {
  visit: {},
  appointment: { booking: true },
  event: { booking: true },
  deadline: { due: true },
  reminder: { label: "Reminder" },
  expiry: { due: true, label: "Expiry" },
  episode: null,
};
const prospectiveKinds = temporalVocabularyCheck(
  "p.kind",
  TEMPORAL_KINDS.filter((kind) => display[kind]),
);
const LABEL_LIMIT = 180;
const NEARBY_SAMPLE = 24;
const DAILY_SAMPLE = 8;

function originalGuard(window: OrientationWindow) {
  const allowed = brainSourceInclusionSql(window.excludedSources, "d.source_id");
  return {
    params: allowed.params,
    sql: `(r.document_id IS NULL OR (r.deleted=0 AND r.content_hash=d.content_hash))
      AND ${allowed.sql} AND ${boundedOriginalHeaderSql}
      AND NOT EXISTS (SELECT 1 FROM removed_sources WHERE id=d.source_id)
      AND NOT EXISTS (SELECT 1 FROM removed_documents
        WHERE provider_id=d.provider_id AND source_id=d.source_id
          AND external_id=d.external_id AND stream_id=d.stream_id)`,
  };
}

// Limit the covering index walk *before* any status, permission or freshness
// check. A dense run of declined or unreadable entries can cost a few leads,
// never a scan through the owner's history. One lookup per surviving original.
function sample(db: Database.Database, window: OrientationWindow, order: "ASC" | "DESC") {
  const allowed = originalGuard(window);
  const rows = db.prepare<(string | number)[], Projection>(`
    WITH sample AS MATERIALIZED (
      SELECT rowid AS rid
      FROM document_temporal_projections INDEXED BY idx_document_temporal_projections_window
      WHERE start_ms >= ? AND start_ms < ?
      ORDER BY start_ms ${order}, end_exclusive_ms ${order}, rowid ${order} LIMIT ?
    )
    SELECT d.id, d.source_id source, json_extract(d.metadata,'$.documentType') documentType,
      json_extract(d.metadata,'$.extra.status') eventStatus,
      json_extract(d.metadata,'$.extra.selfResponseStatus') selfResponseStatus,
      d.source_created_at created,d.source_updated_at updated,p.kind, p.modality, p.label, p.precision,
      p.start_ms startMs, p.end_exclusive_ms endExclusiveMs,
      p.start_canonical startCanonical, p.end_canonical endCanonical
    FROM sample s
    CROSS JOIN document_temporal_projections p ON p.rowid=s.rid
    CROSS JOIN documents d ON d.id=p.document_id
    LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    WHERE p.end_exclusive_ms>=? AND p.status='active' AND p.modality IN ('scheduled','asserted')
      AND ${prospectiveKinds}
      AND octet_length(p.label)<=${4 * LABEL_LIMIT}
      AND p.source_id=d.source_id AND p.document_external_id=d.external_id
      AND p.source_updated_at=d.source_updated_at AND p.projected_at>=d.updated_at
      AND ${allowed.sql}
  `);
  const low = window.weekStart - MAX_TIME_ZONE_SHIFT_MS;
  return (from: number, to: number, limit: number) =>
    rows.iterate(from, to, limit, low, ...allowed.params);
}

function candidate(row: Projection, window: OrientationWindow): OrientationCandidate | undefined {
  if (!isClaimIdentifier(row.id) || isCognitionAuthoredDocument(row.source, row.documentType))
    return;
  const label = row.label.replace(/\s+/gu, " ").trim();
  // Keep the whole label or omit it. A missing qualifier can reverse its meaning.
  if (!label || label.length > LABEL_LIMIT || /[\p{Cc}\p{Bidi_Control}]/u.test(label)) return;
  const bounds = localProjectionBounds(row, window.timeZone);
  if (!bounds) return;
  const { startMs, endExclusiveMs } = bounds;
  const allDay = row.precision === "day";
  if (
    !intervalOverlapsWindow(
      { startMs, endExclusiveMs },
      {
        fromMs: window.weekStart,
        toExclusiveMs: window.weekEnd,
      },
    ) ||
    (startMs < window.weekStart && endExclusiveMs > window.weekEnd)
  )
    return;
  const style = display[row.kind];
  if (!style) return;
  const deadline = style.due;
  // A provider can project the same booking through either store. A
  // still-active time slot alone does not establish the owner's RSVP.
  let status: string = row.modality;
  if (row.documentType === "event" && style.booking) {
    if (row.selfResponseStatus === "declined" || row.eventStatus === "cancelled") return;
    if (row.eventStatus === "tentative" || row.selfResponseStatus === "tentative")
      status = "tentative";
    else if (row.selfResponseStatus === "needsAction") status = "invitation";
  }
  // Prefer recently edited records to otherwise equivalent bookings.
  // An edit does not establish that the event moved or actually happened.
  const changed = Date.parse(row.updated ?? "");
  const recentEdit =
    changed >= window.weekStart && changed <= window.now && changed > Date.parse(row.created ?? "");
  const ref = `source:${row.id}`;
  return {
    kind: deadline ? "deadline" : "scheduled",
    at: startMs,
    ...(endExclusiveMs > startMs ? { until: endExclusiveMs } : {}),
    allDay,
    text: style.label ? `${style.label} — ${label}` : label,
    refs: [ref],
    status,
    subject: `${ref}:${row.kind}:${startMs}`,
    priority: (deadline ? 85 : 65) + (recentEdit ? 8 : 0),
  };
}

// This is the shared event document shape also used by the agent's
// eventMoment. A projecting source must supply concrete, matching bounds.
const eventMetadata = z.object({
  documentType: z.literal("event"),
  extra: z.object({
    start: z.string(),
    end: z.string().nullish(),
    allDay: z.boolean().optional(),
    status: z.enum(["active", "confirmed", "tentative"]).nullish(),
    selfResponseStatus: z.string().nullish(),
    recurrence: z.string().nullish(),
    isDetachedOccurrence: z.boolean().optional(),
  }),
});

/** A binding has no provider or stream discriminator. Require exactly
 * one unpartitioned document before considering its permissions. Never
 * trust a calendar payload during a two-store sync or an interrupted one. */
function readEventTwin(db: Database.Database, window: OrientationWindow) {
  const allowed = originalGuard(window);
  const lookup = db.prepare<
    string[],
    {
      id: string;
      source: string;
      created: string | null;
      updated: string;
      title: string;
      metadata: string;
    }
  >(`
    WITH twins AS MATERIALIZED (
      SELECT rowid rid FROM documents INDEXED BY ${DOCUMENTS_SOURCE_EXTERNAL_ID_INDEX}
      WHERE source_id=? AND external_id=? LIMIT 2
    )
    SELECT d.id,d.source_id source,d.source_created_at created,d.source_updated_at updated,d.title,d.metadata
    FROM twins t CROSS JOIN documents d ON d.rowid=t.rid
    LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    WHERE (SELECT count(*) FROM twins)=1 AND d.stream_id='' AND ${allowed.sql}
      AND NOT EXISTS (SELECT 1 FROM pending_source_pages WHERE source_id=d.source_id)
      AND NOT EXISTS (SELECT 1 FROM document_temporal_projections WHERE document_id=d.id)
  `);
  return (item: OrientationScheduleEntry) => {
    const doc = lookup.get(item.sourceId, item.externalId, ...allowed.params);
    if (!doc) return;
    // Analytics can commit before the local document. Its projection time
    // is only an upper bound on the upstream edit, never on local ingestion.
    const updated = Date.parse(doc.updated);
    if (
      !Number.isFinite(updated) ||
      (item.sourceUpdatedAt === null
        ? !(updated <= item.projectedAt)
        : updated !== item.sourceUpdatedAt)
    )
      return;
    const extra = eventMetadata.safeParse(JSON.parse(doc.metadata)).data?.extra;
    if (
      !extra ||
      extra.selfResponseStatus === "declined" ||
      (extra.recurrence && !extra.isDetachedOccurrence)
    )
      return;
    let interval;
    try {
      interval = canonicalizeInterval({
        start: extra.start,
        end: extra.end || undefined,
        allDay: extra.allDay,
      });
    } catch {
      return;
    }
    if (
      item.fingerprint !==
      eventFingerprint(doc.title, interval.startCanonical, interval.endCanonical)
    )
      return;
    return candidate(
      {
        id: doc.id,
        source: doc.source,
        created: doc.created,
        updated: doc.updated,
        documentType: "event",
        eventStatus: extra.status ?? null,
        selfResponseStatus: extra.selfResponseStatus ?? null,
        label: doc.title,
        kind: "event",
        modality: "scheduled",
        ...interval,
      },
      window,
    );
  };
}

/** Calendar leads for one owner turn. Only source-owned, document-backed
 * slots carry a live original and an asserted or scheduled date. Inferred
 * annotations can survive on a single intact quote without a verified date. */
export function calendarCandidates(
  db: Database.Database,
  window: OrientationWindow,
  check: () => void,
): OrientationCandidate[] {
  check();
  const read = () => {
    const before = sample(db, window, "DESC");
    const after = sample(db, window, "ASC");
    const result: OrientationCandidate[] = [];
    function collect(
      range: ReturnType<typeof sample>,
      from: number,
      to: number,
      limit = DAILY_SAMPLE,
    ) {
      check();
      for (const row of range(from, to, limit)) {
        check();
        const item = candidate(row, window);
        if (item) result.push(item);
      }
    }
    // Keep both sides of now, each other civil day, both padding bands
    // for day-only UTC keys and the tail of longer spans independent.
    // In all, at most 2 × 24 + 9 × 8 index entries. A crowded Tuesday
    // cannot hide Thursday's only booking or spend today's budget.
    const { weekStart, weekEnd, todayStart, tomorrowStart, timeZone } = window;
    const low = weekStart - MAX_TIME_ZONE_SHIFT_MS;
    collect(before, Number.MIN_SAFE_INTEGER, low);
    collect(before, low, weekStart);
    const first = localDay(weekStart, timeZone);
    for (let i = 0; i < 7; i++) {
      const { fromMs, toExclusiveMs } = resolveTemporalRange({
        from: shiftDay(first, i),
        timeZone,
      });
      if (fromMs === todayStart) {
        collect(before, todayStart, window.now, NEARBY_SAMPLE);
        collect(after, window.now, tomorrowStart, NEARBY_SAMPLE);
      } else collect(fromMs < todayStart ? before : after, fromMs, toExclusiveMs);
    }
    collect(after, weekEnd, weekEnd + MAX_TIME_ZONE_SHIFT_MS);
    if (window.schedule?.length) {
      check();
      const twin = readEventTwin(db, window);
      for (const item of window.schedule.slice(0, MAX_SCHEDULE_ENTRIES)) {
        check();
        const lead = twin(item);
        if (lead) result.push(lead);
      }
    }
    check();
    return result.sort((a, b) => a.at - b.at || b.priority - a.priority);
  };
  return db.inTransaction ? read() : db.transaction(read)();
}
