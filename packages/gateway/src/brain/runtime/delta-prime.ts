// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Delta-priming — the compact, deterministic "your current model" block
 * injected into the low-frequency runs (per-source daily batches, the morning
 * digest, synthesis and sweeps), so the Brain reasons about what
 * CHANGED since it last looked instead of rebuilding its whole picture from
 * scratch every time.
 *
 * Two hard contracts, both pinned by tests:
 *
 *  1. The block injects ONLY the agent's OWN derived state — the open/snoozed
 *     loops it maintains and the recent decisions (loop touches + brief
 *     creations) it made — NEVER raw source document content or data points.
 *     The daily prompt's "nothing is inlined here" contract still holds: the
 *     agent queries the source's actual data itself with its tools.
 *
 *  2. It is NON-authoritative. The header frames it as a possibly-stale
 *     memory to reason about and re-verify with tools, never as ground truth
 *     — the agent must confirm before acting.
 *
 * Deterministic: SQL projections + string rendering, zero model tokens to
 * build. Every projection is bounded by a `ResolvedBrainSettings` cap
 * (`primeMaxLoops` / `primeLedgerChars` / `primeMaxDecisions`) so the block
 * stays a few hundred prompt tokens on the busiest install. `data` runs are
 * deliberately NOT primed — their delta is the graph-based reconcile
 * candidates the datum itself seeds (`open_loop_search`).
 */

import { pendingRemovalClause } from "../knowledge/storage-source-fence.js";
import { brainSourceInclusionSql } from "../source-exclusion.js";
import { knowledgeOwnerReadPredicate } from "../knowledge/storage-fence.js";
import { deadlineDueDay } from "../deadlines.js";
import { cognitionSpendDay } from "../storage/spend.js";
import { listRecentLiveAnnotations } from "../storage/annotations.js";
import { listRecentLivePersonAnnotations } from "../storage/person-annotations.js";
import type Database from "better-sqlite3";
import type { ResolvedBrainSettings } from "../config.js";

type Db = Database.Database;

/** The resolved caps + window the prime rendering reads. */
type PrimeCfg = Pick<
  ResolvedBrainSettings,
  "primeMaxLoops" | "primeLedgerChars" | "primeMaxDecisions" | "recencyWindowMs"
> & { excludedSources?: readonly string[] };

/** The states a loop must be in to be part of the agent's live model. */
const ACTIVE_LOOP_STATES = ["open", "snoozed"] as const;

/**
 * The non-authoritative header. States, in the strongest possible terms,
 * that the block is the agent's remembered model (possibly stale) and must
 * be re-verified with tools before it drives any action.
 */
const PRIME_HEADER =
  "Your current model (as of earlier runs — it may be stale; reason about what CHANGED since, and verify with your tools before acting on any of it). This lists only your OWN tracked loops and recent decisions — no source data is inlined here; query the source's actual data points yourself:";

/** A loop row projected for one prime line (never carries source content). */
interface PrimeLoopRow {
  id: string;
  title: string;
  state: string;
  importance: number;
  deadline_json: string | null;
  last_update: number;
}

/** A recent-decision row (a loop touch or a brief creation). */
interface PrimeDecisionRow {
  at: number;
  line: string;
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function ageDays(at: number, now: number): string {
  const days = Math.max(0, Math.floor((now - at) / 86_400_000));
  return days === 0 ? "today" : days === 1 ? "1d ago" : `${days}d ago`;
}

/**
 * Render one loop as a single compact line:
 *   [id] "title" (state, importance 0.80, due 2026-08-01) — last: <ledger tail> — updated Nd ago
 * The ledger tail is the loop's most recent ledger note, truncated to the
 * `primeLedgerChars` cap — the agent's OWN note, never source content.
 */
function renderLoopLine(
  db: Db,
  loop: PrimeLoopRow | MorningLoopRow,
  cfg: PrimeCfg,
  now: number,
): string {
  const attrs = [loop.state];
  if ("owned" in loop) attrs.push(loop.owned ? "owned task" : "suggestion");
  attrs.push(`importance ${loop.importance.toFixed(2)}`);
  const deadline = loop.deadline_json === null ? null : safeJson(loop.deadline_json);
  const due = deadline === null ? null : deadlineDueDay(deadline);
  if (due !== null) attrs.push(`due ${due}`);

  const tail = db
    .prepare<[string], { note: string }>(
      "SELECT note FROM open_loop_ledger WHERE loop_id = ? ORDER BY seq DESC LIMIT 1",
    )
    .get(loop.id);
  const last =
    tail === undefined ? "no ledger notes yet" : truncate(tail.note, cfg.primeLedgerChars);

  return `[${loop.id}] "${truncate(loop.title, 120)}" (${attrs.join(", ")}) — last: ${last} — updated ${ageDays(loop.last_update, now)}`;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The recent decisions the agent made inside `[fromMs, toMs]` — loops it
 * touched (`last_update` in window) and observations it noted (`created_at`
 * in window), most-recent first, capped. Titles + ids only; never source data.
 */
function recentDecisions(db: Db, fromMs: number, toMs: number, cap: number): PrimeDecisionRow[] {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) return [];
  const loops = db
    .prepare<[number, number, number], { id: string; title: string; at: number }>(
      `SELECT id, title, last_update AS at FROM open_loops
        WHERE ${knowledgeOwnerReadPredicate(db, "open_loops.id")} AND last_update >= ? AND last_update <= ?
        ORDER BY last_update DESC LIMIT ?`,
    )
    .all(fromMs, toMs, cap)
    .map((r) => ({ at: r.at, line: `updated loop [${r.id}] "${truncate(r.title, 100)}"` }));
  const observations = db
    .prepare<[number, number, number], { id: string; summary: string; at: number }>(
      `SELECT id, summary, created_at AS at FROM observations
        WHERE ${knowledgeOwnerReadPredicate(db, "observations.id")} AND created_at >= ? AND created_at <= ?
        ORDER BY created_at DESC LIMIT ?`,
    )
    .all(fromMs, toMs, cap)
    .map((r) => ({
      at: r.at,
      line: `noted observation [${r.id}] "${truncate(r.summary, 100)}"`,
    }));
  return [...loops, ...observations].sort((a, b) => b.at - a.at).slice(0, cap);
}

/** Only maintenance runs see the general decision history. */
function assemble(
  loopLines: string[],
  decisions: PrimeDecisionRow[] | null,
  loopsLabel: string,
): string {
  const header = decisions
    ? PRIME_HEADER
    : "Your current model of tasks and suggestions may be stale. Verify each item before using it.";
  const parts: string[] = ["", header, "", loopsLabel];
  parts.push(...(loopLines.length > 0 ? loopLines.map((l) => `- ${l}`) : ["- (none)"]));
  if (decisions) {
    parts.push("", "Recent decisions in this window:");
    parts.push(...(decisions.length > 0 ? decisions.map((d) => `- ${d.line}`) : ["- (none)"]));
  }
  return parts.join("\n");
}

export interface SourceDeltaPrimeInput {
  /** The source whose daily batch this run reviews. */
  sourceId: string;
  /** Recent-decisions window start (unix ms) — the daily payload's `dateFrom`. */
  fromMs: number;
  /** Recent-decisions window end (unix ms) — the daily payload's `dateTo`. */
  toMs: number;
  now: number;
  cfg: PrimeCfg;
}

/**
 * The delta-prime block for a per-source `daily` run: the open/snoozed loops
 * that touch this source (any of their `docs[]` is a document from it),
 * importance-ordered, plus the recent decisions in the run's own
 * `[fromMs, toMs]` window. A source with no tracked loops and no recent
 * decisions yields a clean minimal block (both sections "(none)"), never a
 * crash.
 */
export function buildSourceDeltaPrime(db: Db, input: SourceDeltaPrimeInput): string {
  const { sourceId, fromMs, toMs, now, cfg } = input;
  const loops = db
    .prepare<[string, ...string[], number], PrimeLoopRow>(
      `SELECT o.id AS id, o.title AS title, o.state AS state, o.importance AS importance,
              o.deadline_json AS deadline_json, o.last_update AS last_update
         FROM open_loops o
         JOIN open_loop_docs old ON old.loop_id = o.id
         JOIN documents d ON d.id = old.doc_id
        WHERE ${knowledgeOwnerReadPredicate(db, "o.id")} AND d.source_id = ?
          AND o.state IN (${ACTIVE_LOOP_STATES.map(() => "?").join(", ")})
        GROUP BY o.id
        ORDER BY o.importance DESC, o.last_update DESC
        LIMIT ?`,
    )
    .all(sourceId, ...ACTIVE_LOOP_STATES, cfg.primeMaxLoops);
  const loopLines = loops.map((l) => renderLoopLine(db, l, cfg, now));
  const decisions = recentDecisions(db, fromMs, toMs, cfg.primeMaxDecisions);
  return assemble(
    loopLines,
    decisions,
    `Tracked loops touching source "${sourceId}" (most important first):`,
  );
}

export interface DueSoonDeltaPrimeInput {
  now: number;
  cfg: PrimeCfg;
}

const OWNED_TASK = "(origin != 'brain' OR accepted = 1)";
const MORNING_LOOP_COLUMNS = `id, title, state, importance, deadline_json, last_update,
  ${OWNED_TASK} AS owned`;

/** A deleted source queues a review before owner sync marks the mirror
 * stale. An owner's task stands independently of the suggestion's evidence. */
export function morningTaskFilter(db: Db, excluded: readonly string[] = []) {
  const allowed = brainSourceInclusionSql(excluded, "d.source_id");
  return {
    params: allowed.params,
    sql: `ignored = 0 AND ${knowledgeOwnerReadPredicate(db, "open_loops.id")}
    AND (${OWNED_TASK} OR (
      NOT EXISTS (SELECT 1 FROM knowledge_owner_changes c
        WHERE c.kind='loop' AND c.owner_id=open_loops.id AND c.operation='review')
      AND NOT EXISTS (SELECT 1 FROM knowledge_nodes n
        WHERE n.id=open_loops.id AND n.validity='stale')
      AND NOT EXISTS (SELECT 1 FROM open_loop_docs linked WHERE linked.loop_id=open_loops.id
        AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id=linked.doc_id
          AND ${allowed.sql}${pendingRemovalClause(db)}))
    ))`,
  };
}

// The literal states match the active partial index.
const MORNING_LOOP_FILTER = "state IN ('open', 'snoozed')";

interface MorningLoopRow extends PrimeLoopRow {
  owned: number;
}

const MORNING_ORDER = { approaching: 0, overdue: 1, recent: 2 };

interface MorningCandidate {
  row: MorningLoopRow;
  group: keyof typeof MORNING_ORDER;
  /** Only approaching deadlines are ordered by day. */
  day: string;
}

function compareMorningLoops(a: MorningCandidate, b: MorningCandidate): number {
  return (
    MORNING_ORDER[a.group] - MORNING_ORDER[b.group] ||
    a.day.localeCompare(b.day) ||
    b.row.owned - a.row.owned ||
    b.row.importance - a.row.importance ||
    b.row.last_update - a.row.last_update ||
    (a.row.id < b.row.id ? -1 : a.row.id === b.row.id ? 0 : 1)
  );
}

export interface MorningTaskChange {
  seq: number;
  title: string;
  throughSeq: number;
}

export interface MorningTaskLines {
  now: number;
  lines: Array<{ id: string; text: string }>;
  autoApplied?: MorningTaskChange[];
}

/** Recheck only the displayed lines, using the composition clock for relative ages. */
export function morningTaskLinesCurrent(
  db: Db,
  snapshot: MorningTaskLines,
  cfg: PrimeCfg,
): boolean {
  const { sql: filter, params } = morningTaskFilter(db, cfg.excludedSources);
  if (snapshot.autoApplied?.length) {
    // The event is immutable. An undo appends a new event, even if the
    // clock has not advanced. Seek only the displayed tasks' newer events.
    const current = db.prepare<[number, string, number, ...string[]]>(
      `SELECT 1 FROM open_loop_ledger e JOIN open_loops ON open_loops.id=e.loop_id
       WHERE e.seq=? AND open_loops.title=?
         AND NOT EXISTS (SELECT 1 FROM open_loop_ledger later
           WHERE later.loop_id=e.loop_id AND later.seq>? AND later.event_json IS NOT NULL) AND ${filter}`,
    );
    if (
      !snapshot.autoApplied.every(({ seq, title, throughSeq }) =>
        current.get(seq, title, throughSeq, ...params),
      )
    )
      return false;
  }
  const lookup = db.prepare<[string, ...string[]], MorningLoopRow>(
    `SELECT ${MORNING_LOOP_COLUMNS} FROM open_loops
      WHERE id = ? AND ${MORNING_LOOP_FILTER} AND ${filter}`,
  );
  return snapshot.lines.every(({ id, text }) => {
    const row = lookup.get(id, ...params);
    return row !== undefined && renderLoopLine(db, row, cfg, snapshot.now) === text;
  });
}

/**
 * The due-soon delta-prime block, used by the morning digest: the
 * open/snoozed loops that are due-soon (deadline within `recencyWindowMs` of
 * now, overdue included) OR were touched in the last `recencyWindowMs`,
 * deadlines first. A separate decision history would repeat omitted and
 * hidden tasks and bypass the morning recheck's selection of observations.
 * Reuses `recencyWindowMs` for both directions — no new timescale is invented.
 *
 * Narrower than the synthesis prime on purpose: a composition pass about
 * TODAY wants what is landing, not the whole tracked world.
 */
export function buildDueSoonDeltaPrime(db: Db, input: DueSoonDeltaPrimeInput): string {
  return readDueSoonDeltaPrime(db, input).text;
}

/** Count every eligible obligation before limiting the prompt. */
export function readDueSoonDeltaPrime(db: Db, input: DueSoonDeltaPrimeInput) {
  const { now, cfg } = input;
  const windowStart = now - cfg.recencyWindowMs;
  const dueWindowEdgeDay = cognitionSpendDay(now + cfg.recencyWindowMs);
  const filter = morningTaskFilter(db, cfg.excludedSources);
  const rows = db
    .prepare<[number, ...string[]], MorningLoopRow>(
      `SELECT ${MORNING_LOOP_COLUMNS} FROM open_loops INDEXED BY idx_open_loops_active_importance_page
        WHERE ${MORNING_LOOP_FILTER} AND (deadline_json IS NOT NULL OR last_update >= ?)
          AND ${filter.sql}`,
    )
    .iterate(windowStart, ...filter.params);
  const today = cognitionSpendDay(now);
  const relevant: MorningCandidate[] = [];
  let upcoming = 0;
  let overdue = 0;
  for (const row of rows) {
    const day = deadlineDueDay(row.deadline_json === null ? null : safeJson(row.deadline_json));
    const candidate: MorningCandidate = { row, group: "recent", day: "" };
    if (day !== null && day <= dueWindowEdgeDay) {
      if (day < today) {
        candidate.group = "overdue";
        overdue++;
      } else {
        candidate.group = "approaching";
        candidate.day = day;
        upcoming++;
      }
    } else if (row.last_update < windowStart) continue;
    // Count every deadline, retaining only the bounded prompt selection.
    const index = relevant.findIndex((other) => compareMorningLoops(candidate, other) < 0);
    if (index >= 0) relevant.splice(index, 0, candidate);
    else relevant.push(candidate);
    if (relevant.length > cfg.primeMaxLoops) relevant.pop();
  }
  const dueLoopCount = upcoming + overdue;
  const omittedDueCount = Math.max(0, dueLoopCount - cfg.primeMaxLoops);
  const lines = relevant.map(({ row }) => ({
    id: row.id,
    text: renderLoopLine(db, row, cfg, now),
  }));
  const loopLines = lines.map((line) => line.text);
  if (omittedDueCount)
    loopLines.push(
      `${omittedDueCount} additional due or overdue loops omitted. Use open_loop_search for details on a specific obligation.`,
    );
  return {
    hasInputs: loopLines.length > 0,
    dueLoopCount,
    omittedDueCount,
    taskLines: { now, lines },
    text: assemble(
      loopLines,
      null,
      `Loops due soon or recently touched (approaching: ${upcoming}, overdue: ${overdue}, then recent context):`,
    ),
  };
}

/** The wider cfg slice the synthesis prime reads (loops + decisions + annotations). */
type SynthesisPrimeCfg = Pick<
  ResolvedBrainSettings,
  | "primeMaxLoops"
  | "primeLedgerChars"
  | "primeMaxDecisions"
  | "recencyWindowMs"
  | "synthesisLookbackMs"
  | "primeMaxAnnotations"
  | "annotations"
>;

export interface SynthesisDeltaPrimeInput {
  now: number;
  cfg: SynthesisPrimeCfg;
  /**
   * Consumption-provenance seam: called with the annotation ids the prime
   * inlines as priors (they are consumed by the run reading this prompt).
   */
  onAnnotationsInlined?: (store: "doc" | "person", ids: readonly string[]) => void;
}

/**
 * The delta-prime block for a `synthesis` ("Noticing") run: ALL active loops
 * cross-source (importance-ordered), the recent decisions in the lookback
 * window, and — when annotations are enabled — the recent durable observations
 * the agent recorded, surfaced as priors under the SAME non-authoritative
 * header. Everything here is a hint to re-ground against the source, never a
 * fact. Reuses the loop/decision renderers; the whole block stays a few
 * hundred prompt tokens via the display caps.
 */
export function buildSynthesisDeltaPrime(db: Db, input: SynthesisDeltaPrimeInput): string {
  const { now, cfg } = input;
  const windowStart = now - cfg.synthesisLookbackMs;
  const rows = db
    .prepare<(string | number)[], PrimeLoopRow>(
      `SELECT id, title, state, importance, deadline_json, last_update
         FROM open_loops
        WHERE ${knowledgeOwnerReadPredicate(db, "open_loops.id")} AND state IN (${ACTIVE_LOOP_STATES.map(() => "?").join(", ")})
        ORDER BY importance DESC, last_update DESC
        LIMIT ?`,
    )
    .all(...ACTIVE_LOOP_STATES, cfg.primeMaxLoops);
  const loopLines = rows.map((l) => renderLoopLine(db, l, cfg, now));
  const decisions = recentDecisions(db, windowStart, now, cfg.primeMaxDecisions);
  const base = assemble(loopLines, decisions, "All tracked loops (most important first):");
  if (!cfg.annotations.enabled) return base;
  const annos = listRecentLiveAnnotations(db, {
    sinceMs: windowStart,
    limit: cfg.primeMaxAnnotations,
  });
  const personAnnos = listRecentLivePersonAnnotations(db, {
    sinceMs: windowStart,
    limit: cfg.primeMaxAnnotations,
  });
  input.onAnnotationsInlined?.(
    "doc",
    annos.map((a) => a.id),
  );
  input.onAnnotationsInlined?.(
    "person",
    personAnnos.map((a) => a.id),
  );
  const sections: string[] = [base];
  if (annos.length > 0) {
    sections.push(
      "",
      "Recent durable observations you recorded (priors — re-ground against the cited documents before use):",
      ...annos.map(
        (a) =>
          `- [annotation doc:${a.id}; ${a.claimType}] ${truncate(a.claimText, 160)} (conf ${a.confidence.toFixed(2)}; re-read doc ${a.docId} before use)`,
      ),
    );
  }
  if (personAnnos.length > 0) {
    sections.push(
      "",
      "Recent observations about people you recorded (priors — re-ground against the cited documents before use):",
      ...personAnnos.map(
        (a) =>
          `- [annotation person:${a.id}; ${a.claimType}] ${truncate(a.claimText, 160)} (conf ${a.confidence.toFixed(2)}; re-read doc ${a.evidenceDocId} before use)`,
      ),
    );
  }
  return sections.join("\n");
}
