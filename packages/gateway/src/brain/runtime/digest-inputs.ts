// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { readSourceFacts } from "../../source-frontiers/facts.js";
import { excludedDocumentIds, isBrainExcludedSource } from "../source-exclusion.js";
import { latestSentMorningBrief, listMorningBriefItems } from "../storage/morning-brief-items.js";
import { getObservation } from "../storage/observations.js";
import { morningTaskFilter, readDueSoonDeltaPrime, type MorningTaskChange } from "./delta-prime.js";
import { renderDigestHorizonLines, type DigestHorizon } from "./digest-horizon.js";
import type { ResolvedBrainSettings } from "../config.js";
import type { TaskEvent } from "../storage/types.js";
import type Database from "better-sqlite3";

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/**
 * One line per ranked observation the morning recheck chose for `day`. A
 * citation of a source excluded from the Brain is left out of the line.
 */
export function renderMorningBriefItemLines(
  db: Database.Database,
  day: string,
  excludedSources: readonly string[] = [],
  tasksEnabled = true,
): string[] {
  const titles = db.prepare<[string], { title: string }>(
    "SELECT title FROM documents WHERE id = ?",
  );
  return listMorningBriefItems(db, day).flatMap((item) => {
    const observation = getObservation(db, item.observationId);
    if (!observation || (!tasksEnabled && observation.relatedLoopIds.length > 0)) return [];
    const excluded = excludedDocumentIds(db, excludedSources, observation.citations);
    const sources = observation.citations
      .filter((id) => !excluded.has(id))
      .map((id) => `${titles.get(id)?.title ?? "untitled"} (${id})`)
      .join("; ");
    const window = [
      observation.windowStart !== null ? `from ${iso(observation.windowStart)}` : null,
      observation.relevantUntil !== null ? `until ${iso(observation.relevantUntil)}` : null,
    ]
      .filter(Boolean)
      .join(", ");
    return [
      `${item.rank}. [${observation.id}] ${observation.summary}` +
        (observation.why ? ` — why: ${observation.why}` : "") +
        (window ? ` — ${window}` : "") +
        (sources ? ` — sources: ${sources}` : ""),
    ];
  });
}

/** What the composition is told to do with {@link renderSourcesBehindLines}. */
export function sourcesBehindGuidance(lines: readonly string[]): string[] {
  return lines.length === 0
    ? []
    : [
        `Sources whose newest data may be missing from this brief:\n${lines.join("\n")}\nClose with one short plain line naming them, so the user knows what the brief could not see. Do not present anything as absent, unanswered or cleared on the strength of these sources.`,
      ];
}

/** Most task changes the brief is told about; the rest are counted. */
const AUTO_APPLIED_LINES_MAX = 10;

/** How many of the newest task events are read for them. */
const RECENT_TASK_EVENTS_MAX = 2000;

/**
 * One line per change Omnesis applied on its own to the user's tasks since
 * the last brief was sent (or the last day, before the first brief), newest
 * first, leaving out any the user has since undone.
 */
export function renderAutoAppliedTaskLines(
  db: Database.Database,
  now: number,
  onDisplay?: (change: MorningTaskChange) => void,
  excluded: readonly string[] = [],
): string[] {
  const since = latestSentMorningBrief(db)?.sentAt ?? now - 86_400_000;
  const undone = new Set<number>();
  const applied: Array<{ seq: number; loopId: string; event: TaskEvent }> = [];
  // The newest task events, along the primary key: far more than a day's
  // worth of changes, without reading the whole ledger.
  const rows = db
    .prepare<[number], { seq: number; loop_id: string; at: number; event_json: string }>(
      `SELECT seq, loop_id, at, event_json FROM open_loop_ledger
        WHERE event_json IS NOT NULL ORDER BY seq DESC LIMIT ?`,
    )
    .all(RECENT_TASK_EVENTS_MAX);
  for (const row of rows) {
    if (row.at <= since) continue;
    const event = JSON.parse(row.event_json) as TaskEvent;
    if (event.kind === "undone" && event.undoOf !== undefined) undone.add(event.undoOf);
    else if (event.kind === "auto_applied" || event.kind === "auto_accepted")
      applied.push({ seq: row.seq, loopId: row.loop_id, event });
  }
  const filter = morningTaskFilter(db, excluded);
  const title = db.prepare<[string, ...string[]], { title: string }>(
    `SELECT title FROM open_loops WHERE id = ? AND ${filter.sql}`,
  );
  const lines: string[] = [];
  let omitted = 0;
  for (const { seq, loopId, event } of applied) {
    if (undone.has(seq)) continue;
    const task = title.get(loopId, ...filter.params)?.title;
    if (task === undefined) continue;
    if (lines.length === AUTO_APPLIED_LINES_MAX) {
      omitted++;
      continue;
    }
    onDisplay?.({ seq, title: task, throughSeq: rows[0]!.seq });
    const verb =
      event.kind === "auto_accepted"
        ? "Added"
        : event.change?.kind === "complete"
          ? "Marked done"
          : event.change?.kind === "strike"
            ? "Struck"
            : "Updated";
    lines.push(`- ${verb}: ${task}${event.note ? ` — ${event.note}` : ""}`);
  }
  if (omitted) lines.push(`- … and ${omitted} more`);
  return lines;
}

/** One line per source whose newest data may be missing from today's brief. */
export function renderSourcesBehindLines(
  db: Database.Database,
  now: number,
  excludedSources: readonly string[] = [],
): string[] {
  return readSourceFacts(db, now)
    .filter((fact) => fact.behind && !isBrainExcludedSource(excludedSources, fact.sourceId))
    .map((fact) =>
      [
        `- ${fact.sourceId}`,
        fact.paused ? "paused by the user" : null,
        fact.everythingThrough
          ? `current through ${fact.everythingThrough}`
          : fact.lastReadStarted
            ? `last read started ${fact.lastReadStarted}`
            : "coverage unknown",
        fact.notRead?.length ? "partial read" : null,
        fact.waitingOnDevice ? `${fact.waitingOnDevice} items still on the device` : null,
      ]
        .filter(Boolean)
        .join(" — "),
    );
}

/**
 * The morning brief's input packet: today's horizon, the ranked observations
 * the recheck chose, and the loops coming due. The brief is sent only when
 * one of those three has something in it; loops merely touched recently,
 * and the task changes Omnesis applied on its own, are context for the
 * composition, never a reason to send.
 */
export function readDigestInputs(
  db: Database.Database,
  now: number,
  cfg: ResolvedBrainSettings,
  horizon: DigestHorizon,
  day: string,
  tasksEnabled = true,
) {
  const horizonLines = renderDigestHorizonLines(horizon);
  if (horizon.truncated || horizon.omittedCount) {
    horizonLines.push(
      `Partial calendar: ${horizon.items.length} shown, ${horizon.omittedCount ?? 0} omitted from display${horizon.truncated ? ", further pages unread" : ""}. Use temporal_query for the rest. Never infer free time from this selection.`,
    );
  }
  const itemLines = renderMorningBriefItemLines(db, day, cfg.excludedSources, tasksEnabled);
  const showLoops =
    tasksEnabled && !isBrainExcludedSource(cfg.excludedSources, OPEN_LOOP_SOURCE_ID);
  const prime = showLoops
    ? readDueSoonDeltaPrime(db, { now, cfg })
    : { text: "", dueLoopCount: 0, taskLines: undefined };
  const autoApplied: MorningTaskChange[] = [];
  const autoAppliedLines = showLoops
    ? renderAutoAppliedTaskLines(db, now, (change) => autoApplied.push(change), cfg.excludedSources)
    : [];
  return {
    horizonLines,
    itemLines,
    deltaPrime: prime.text,
    taskLines: prime.taskLines && { ...prime.taskLines, autoApplied },
    autoAppliedLines,
    behindLines: renderSourcesBehindLines(db, now, cfg.excludedSources),
    hasInputs: horizon.items.length > 0 || itemLines.length > 0 || prime.dueLoopCount > 0,
  };
}
