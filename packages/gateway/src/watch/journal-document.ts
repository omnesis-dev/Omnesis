// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Reading journal rows back as events, and the one read the evaluation engine
 * makes per indexed document: the newest revision of a document at or before
 * a sequence.
 *
 * The engine asks that question for every `doc.indexed` event it walks, and
 * again for each older revision it looks back through, so on a real install it
 * is many statements and payload decodes per evaluation pass. The engine asks
 * synchronously, from inside the write transaction it holds for an event, so
 * the gateway does not answer from an io worker there: before a run it reads
 * the recent revision history of every document the run's index events name,
 * on an io worker (`io.watchDocumentHistories`, a read-only connection to the
 * journal of its own), and the run's lookups are answered from that
 * ({@link PrefetchedJournalDocuments}). A preflight replay reads its window
 * the same way: where it starts ({@link journalReplayStart}) and its events a
 * page at a time ({@link journalEventsAfter}), on the worker. This module is
 * shared by that worker and by the journal store's direct reads.
 *
 * Kept free of the rest of the Watch runtime so that the io worker, which
 * imports it, loads only the event contract to run one query.
 */

import {
  journalEventSchema,
  toJournalInstant,
  type DocEvent,
  type JournalEvent,
} from "@omnesis/watch/journal";

/** One row of `watch_events` as SQLite returns it. */
export interface EventRow {
  seq: number;
  kind: string;
  occurred_at: string;
  observed_at: string;
  payload: string;
}

/** A document event the journal holds, and where it sits in the sequence. */
export interface JournalDocumentAt {
  readonly event: DocEvent;
  readonly seq: number;
}

/** A document whose revisions at or before `atSeq` are wanted. */
export interface JournalHistoryRequest {
  readonly docId: string;
  readonly atSeq: number;
}

/**
 * A document's newest journalled revisions at or before `atSeq`, newest
 * first. A revision this build cannot read is held as `document: null`, as
 * {@link journalDocumentAt} answers for it. `complete` says the list reaches
 * the document's first revision.
 */
export interface JournalDocumentHistory {
  readonly docId: string;
  readonly atSeq: number;
  readonly revisions: ReadonlyArray<{ seq: number; document: JournalDocumentAt | null }>;
  readonly complete: boolean;
}

/** Reads {@link journalDocumentHistories} somewhere other than the calling thread. */
export type JournalHistoryReader = (
  requests: readonly JournalHistoryRequest[],
) => Promise<JournalDocumentHistory[]>;

/**
 * Revisions read per document: the newest at the index event, plus every
 * older one the engine's look back through a document's history can reach
 * (eight), with room for the same document indexed again within one run.
 */
export const JOURNAL_HISTORY_DEPTH = 12;

/** The statement surface the read needs, whichever driver opened the file. */
export interface JournalReadHandle {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
}

/**
 * One stored row as a journal event, or `null` when this build cannot read it.
 *
 * The JSON parse belongs inside the guard rather than beside it: a payload that
 * is not JSON at all is exactly the corruption the skip exists for, and a parse
 * that threw from outside would take down the whole read — turning "skip one
 * row" into "reach no row after it", which is the failure the caller was trying
 * to avoid.
 */
export function decodeEvent(row: EventRow): { event: JournalEvent } | { why: string } {
  try {
    const payload = JSON.parse(row.payload) as Record<string, unknown>;
    // Normalized on the way out as well as on the way in, so an event written
    // before the writer canonicalized its instants is readable now rather than
    // invisible forever. The schema is unchanged and still refuses anything
    // outside the canonical form; this only maps known spellings onto it.
    const candidate = {
      seq: row.seq,
      kind: row.kind,
      occurredAt: toJournalInstant(row.occurred_at) ?? row.occurred_at,
      observedAt: toJournalInstant(row.observed_at) ?? row.observed_at,
      payload: normalizePayloadInstants(payload),
    };
    const parsed = journalEventSchema.safeParse(candidate);
    if (parsed.success) return { event: parsed.data };
    // Paths and codes only. The values are corpus content — titles, names,
    // message text — and a log line is the one place they must never reach.
    const why = parsed.error.issues
      .map((issue) => `${issue.path.join("/") || "(root)"}:${issue.code}`)
      .join(" ");
    return { why };
  } catch {
    return { why: "payload is not JSON" };
  }
}

/** The instants a payload carries, in the journal's canonical spelling. */
function normalizePayloadInstants(payload: Record<string, unknown>): Record<string, unknown> {
  const out = { ...payload };
  for (const field of ["semanticTime", "eventIndexedAt"]) {
    const held = out[field];
    if (typeof held === "string") out[field] = toJournalInstant(held) ?? held;
  }
  return out;
}

const DOCUMENT_ROWS = `SELECT seq, kind, occurred_at, observed_at, payload FROM watch_events
  WHERE kind = 'doc.event' AND json_valid(payload)
    AND json_extract(payload, '$.docId') = ? AND seq <= ?
  ORDER BY seq DESC LIMIT ?`;

function asDocument(row: EventRow): JournalDocumentAt | null {
  const decoded = decodeEvent(row);
  if (!("event" in decoded)) return null;
  const event = decoded.event;
  return event.kind === "doc.event" ? { event: event.payload, seq: event.seq } : null;
}

/**
 * The most recent `doc.event` for a document at or before `atSeq`.
 *
 * The bound is the whole point: a consumer catching up after a restart is
 * walking a backlog, so an unbounded "most recent" would hand it a revision
 * that had not happened yet at the event it is evaluating — and a watch would
 * then decide differently depending on how far behind it was.
 *
 * `json_extract` rather than a column, because the docId lives in the payload
 * and adding a column would be a second copy that can disagree with the
 * event.
 *
 * The `json_valid` term is not redundant: SQLite uses a partial index only
 * when the query repeats the index's own WHERE terms, and without it this
 * degrades to a backwards scan of the whole journal — measured at 416ms
 * against 1ms over twenty thousand events, once per indexed document.
 */
export function journalDocumentAt(
  db: JournalReadHandle,
  docId: string,
  atSeq: number,
): JournalDocumentAt | null {
  const row = db.prepare(DOCUMENT_ROWS).get(docId, atSeq, 1) as EventRow | undefined;
  return row ? asDocument(row) : null;
}

/** The newest `depth` revisions of each requested document, one index seek each. */
export function journalDocumentHistories(
  db: JournalReadHandle,
  requests: readonly JournalHistoryRequest[],
  depth: number = JOURNAL_HISTORY_DEPTH,
): JournalDocumentHistory[] {
  const statement = db.prepare(DOCUMENT_ROWS);
  return requests.map(({ docId, atSeq }) => {
    const rows = statement.all(docId, atSeq, depth) as EventRow[];
    return {
      docId,
      atSeq,
      revisions: rows.map((row) => ({ seq: row.seq, document: asDocument(row) })),
      complete: rows.length < depth,
    };
  });
}

/**
 * One page of journal rows read forward from a sequence, as events.
 *
 * `rows` and `throughSeq` count every row the read reached, readable or not,
 * because that is what the `LIMIT` counted: a caller reading the journal in
 * pages continues after `throughSeq`, and stops once a page holds fewer rows
 * than it asked for. Paging on the events instead would re-read an unreadable
 * row at a page boundary, or end a page early on one.
 */
export interface JournalEventPage {
  readonly events: JournalEvent[];
  /** Rows this build could not read and skipped: where, what kind, and why — never the payload. */
  readonly unreadable: ReadonlyArray<{ seq: number; kind: string; why: string }>;
  /** Rows read, readable or not. */
  readonly rows: number;
  /** The last row's sequence, or the `afterSeq` asked from when the page is empty. */
  readonly throughSeq: number;
}

const ROWS_AFTER = `SELECT seq, kind, occurred_at, observed_at, payload FROM watch_events
  WHERE seq > ? ORDER BY seq ASC LIMIT ?`;

/**
 * Up to `limit` rows after `afterSeq`, oldest first, decoded.
 *
 * A row the current build cannot parse is skipped and reported in
 * `unreadable` rather than thrown on: one unreadable event written by a build
 * whose payload shape has since moved must not stop the reader reaching every
 * event after it.
 */
export function journalEventsAfter(
  db: JournalReadHandle,
  afterSeq: number,
  limit: number,
): JournalEventPage {
  const rows = db.prepare(ROWS_AFTER).all(afterSeq, limit) as EventRow[];
  const events: JournalEvent[] = [];
  const unreadable: { seq: number; kind: string; why: string }[] = [];
  for (const row of rows) {
    const decoded = decodeEvent(row);
    if ("event" in decoded) events.push(decoded.event);
    else unreadable.push({ seq: row.seq, kind: row.kind, why: decoded.why });
  }
  return {
    events,
    unreadable,
    rows: rows.length,
    throughSeq: rows.length > 0 ? rows[rows.length - 1]!.seq : afterSeq,
  };
}

/**
 * Where a span-bounded replay starts, as an exclusive `afterSeq`, and whether
 * an event ceiling cut the span short.
 *
 * The span is every event observed at or after `observedAtIso` — on
 * `observed_at`, the clock that records when the install saw an event, never
 * `occurred_at`, the event's own claim about when it happened, which a
 * backfill can put years out in either direction. The replay reads at most a
 * ceiling of events and keeps the recent end, so it never starts before
 * `floorSeq` (`head - ceiling`); `truncated` says the span reached further
 * back than that.
 *
 * Equal to `max(MIN(seq) - 1, floorSeq)` over the events in the span — the
 * journal head when the span holds none — without reading the whole journal
 * for it. `observed_at` is not monotonic in `seq` (an index event carries the
 * corpus's own indexed-at, hours behind a sweep catching up), so no seek can
 * find the span's first event; but the answer only needs to know whether any
 * event at or before the floor is in the span, and if none is, which is the
 * first one after it:
 *
 * - backwards from the floor, the first row in the span answers the first
 *   question. On an install busy enough for the ceiling to bind, that is the
 *   row just below the floor, observed moments before the rows above it;
 * - forwards from the floor, the first row in the span answers the second, in
 *   at most `head - floorSeq` rows: the ceiling.
 *
 * Both walk the table in rowid order, a `SEARCH` on the integer primary key.
 * The first walks every older row only when none of them is in the span — a
 * window that holds fewer events than the ceiling over a journal with a long
 * history — and the caller runs it on an io worker for that reason.
 */
export function journalReplayStart(
  db: JournalReadHandle,
  observedAtIso: string,
  floorSeq: number,
): { afterSeq: number; truncated: boolean } {
  if (floorSeq > 0) {
    const older = db.prepare(REPLAY_SPAN_REACHES_FLOOR_SQL).get(floorSeq, observedAtIso);
    if (older !== undefined) return { afterSeq: floorSeq, truncated: true };
  }
  const first = db.prepare(REPLAY_SPAN_FIRST_AFTER_FLOOR_SQL).get(floorSeq, observedAtIso) as
    { seq: number } | undefined;
  if (first !== undefined) return { afterSeq: first.seq - 1, truncated: false };
  const head = db.prepare("SELECT MAX(seq) AS seq FROM watch_events").get() as {
    seq: number | null;
  };
  return { afterSeq: Math.max(head.seq ?? 0, floorSeq), truncated: false };
}

/** Whether any event at or before a sequence was observed at or after an instant. Exported for its plan test. */
export const REPLAY_SPAN_REACHES_FLOOR_SQL = `SELECT seq FROM watch_events
  WHERE seq <= ? AND observed_at >= ? ORDER BY seq DESC LIMIT 1`;

/** The first event after a sequence observed at or after an instant. Exported for its plan test. */
export const REPLAY_SPAN_FIRST_AFTER_FLOOR_SQL = `SELECT seq FROM watch_events
  WHERE seq > ? AND observed_at >= ? ORDER BY seq ASC LIMIT 1`;

/**
 * Reads a replay's slice of the journal somewhere other than the calling
 * thread: {@link journalReplayStart} and {@link journalEventsAfter}.
 */
export interface JournalReplayReader {
  start(observedAtIso: string, floorSeq: number): Promise<{ afterSeq: number; truncated: boolean }>;
  page(afterSeq: number, limit: number): Promise<JournalEventPage>;
}

/** Requests per io call, so one reply stays small. */
const HISTORY_REQUESTS_PER_CALL = 256;

/**
 * Document lookups for one engine run, answered from histories read ahead of
 * it, and from `direct` — a read on the calling thread — for anything they do
 * not cover: a document the prefetch did not name, a look back past the
 * revisions read, or a prefetch that failed.
 *
 * Answers equal {@link journalDocumentAt}'s, because the journal is append-only:
 * a document's revisions at or before a sequence never change once that
 * sequence has been read.
 */
export class PrefetchedJournalDocuments {
  private readonly held = new Map<string, JournalDocumentHistory>();

  constructor(
    private readonly direct: (docId: string, atSeq: number) => JournalDocumentAt | null,
  ) {}

  /**
   * Read ahead the histories `wanted` will be asked about, one request per
   * document at its newest sequence. A failure leaves those documents to
   * `direct`: it costs the main thread the reads, never a wrong answer.
   */
  async prefetch(
    reader: JournalHistoryReader,
    wanted: Iterable<JournalHistoryRequest>,
    onError?: (err: unknown) => void,
  ): Promise<void> {
    const newest = new Map<string, number>();
    for (const { docId, atSeq } of wanted) {
      if ((this.held.get(docId)?.atSeq ?? -1) >= atSeq) continue;
      newest.set(docId, Math.max(newest.get(docId) ?? -1, atSeq));
    }
    const requests = [...newest].map(([docId, atSeq]) => ({ docId, atSeq }));
    for (let offset = 0; offset < requests.length; offset += HISTORY_REQUESTS_PER_CALL) {
      try {
        const histories = await reader(requests.slice(offset, offset + HISTORY_REQUESTS_PER_CALL));
        for (const history of histories) this.held.set(history.docId, history);
      } catch (err) {
        onError?.(err);
        return;
      }
    }
  }

  lookup(docId: string, atSeq: number): JournalDocumentAt | null {
    const history = this.held.get(docId);
    if (history && atSeq <= history.atSeq) {
      for (const revision of history.revisions) {
        if (revision.seq <= atSeq) return revision.document;
      }
      if (history.complete) return null;
    }
    return this.direct(docId, atSeq);
  }
}
