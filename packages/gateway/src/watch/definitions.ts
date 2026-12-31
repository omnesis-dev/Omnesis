// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The watches the hosted runtime is running, and the shape they arrived in.
 *
 * A watch is data. Nothing here compiles one and nothing here decides what one
 * means: the DSL is validated against the live ontology when it is stored, and
 * stored verbatim. A definition whose ontology has since moved is **paused**,
 * never reinterpreted — a watch that quietly means something else is no longer
 * the watch the operator approved.
 *
 * Kept in the journal beside the journal, for the same reason the journal is:
 * runtime-owned state whose shape is still moving, and the gateway's own schema
 * is on an append-only migration discipline that a moving shape would abuse.
 */

import { createLogger } from "@omnesis/core";
import {
  forwardsDecisionEvidence,
  type RecordedSurfaceEntry,
  type WatchDelivery,
  type WatchNode,
} from "@omnesis/watch";
import type { EncryptedSqliteDatabase } from "../sqlite-encryption.js";

const log = createLogger("gateway").child("watch-v2:definitions");

/** What the runtime does with a watch, and why. */
export type WatchStatus =
  /** Evaluated on every drain. */
  | "active"
  /** Held: the ontology it validated against has moved, or an operator paused it. */
  | "paused"
  /** Finished — `once_ever` fired, or the horizon passed. */
  | "retired";

export const WATCH_STATUSES: readonly WatchStatus[] = ["active", "paused", "retired"];

/** What one passing validation of a watch's document read, and its digest. */
export interface ValidatedSurface {
  readonly digest: string;
  readonly entries: readonly RecordedSurfaceEntry[];
}

export interface StoredWatch {
  /** The runtime's identity for this watch. */
  readonly id: string;
  /** The name the DSL carries, for a person reading a list. */
  readonly name: string;
  readonly status: WatchStatus;
  /** The DSL exactly as it was accepted. */
  readonly dsl: unknown;
  readonly addedAt: string;
  /**
   * Where in the journal this watch began.
   *
   * A watch added today watches the future, not the corpus: it starts at the
   * journal head, because "tell me when someone emails about X" is a claim
   * about what happens next and a watch that woke on four years of history
   * would be answering a question nobody asked. `--from-seq` overrides it, for
   * a test that wants the past.
   */
  readonly fromSeq: number;
  /** Why it is paused, when it is. */
  readonly note: string | null;
  /**
   * The cognition run that compiled this watch — the handle onto the
   * transcript of what the compiler saw and answered.
   *
   * Kept on the watch rather than only on the subscription revision, because
   * most watches have no revision: only one that wakes an agent keeps a record
   * among the subscriptions, and an operator's notify-only watch would
   * otherwise have no path from the thing they installed to the reasoning that
   * produced it.
   *
   * Null for a watch installed by hand from a DSL document (nothing was
   * compiled), for one whose ledger write did not land, and for every watch
   * stored before this column existed.
   */
  readonly compileRunId: string | null;
  /**
   * The asker's own name for the request that installed this watch.
   *
   * Only an integration brings one — an operator's install is a person
   * clicking once — and it is what makes compiling and installing idempotent
   * rather than only the record at the end of them. Unique across the store,
   * so a retry that reached the install and failed after it converges on the
   * watch it already made instead of compiling a second copy of it.
   */
  readonly requestKey: string | null;
  /**
   * A hash over the slice of the ontology this watch's last successful
   * validation actually consulted.
   *
   * Host bookkeeping rather than part of the document: the operator approved a
   * watch, not a digest, and putting it in the DSL would make every install a
   * rewrite of the thing being installed. It exists to answer the one question
   * the install-wide fingerprint cannot — the fingerprint says *something*
   * moved, this says whether the part this watch reads did.
   *
   * Null for a watch that has not validated since the column existed, and
   * again after any rewrite of its DSL. Null means unproven, and unproven is
   * treated as changed.
   */
  readonly referenceDigest: string | null;
  /**
   * Per-entry digests for the exact surface {@link referenceDigest} hashes.
   *
   * Optional on write and null on rows recorded before per-entry tracking
   * existed. Used only for operator review when a watch pauses for surface
   * drift, so the detail view can name which source profile, metadata field,
   * analytics table, or person entry moved.
   */
  readonly referenceEntries?: readonly RecordedSurfaceEntry[] | null;
  /**
   * The last time the gateway itself rewrote this watch's definition, or null
   * when the definition is the one its author installed.
   *
   * Read-only: {@link WatchDefinitionStore.put} ignores it, and only
   * {@link WatchDefinitionStore.revise} writes one.
   */
  readonly revision?: WatchRevision | null;
}

/**
 * Why the gateway rewrote a stored definition on its own.
 *
 * `items`: the watch read whole documents on a source that declares the items
 * its documents are made of, and was recompiled from its own request so its
 * condition is asked of each item.
 *
 * `items-reverted`: a producer of one of the sources the recompiled watch read
 * by items wrote a document without them, and the plan the recompile replaced
 * was put back.
 */
export type WatchRevisionReason = "items" | "items-reverted";

export const WATCH_REVISION_REASONS: readonly WatchRevisionReason[] = ["items", "items-reverted"];

/** One rewrite of a stored definition by the gateway, as its owner is shown it. */
export interface WatchRevision {
  /** Counts from 1 per watch. */
  readonly revision: number;
  readonly at: string;
  readonly reason: WatchRevisionReason;
  /** One English sentence saying what changed, for a surface with no copy of its own. */
  readonly note: string;
  /** The compile that wrote the definition this revision installed. */
  readonly compileRunId: string | null;
  /** The compile that wrote the definition it replaced. */
  readonly previousCompileRunId: string | null;
}

/** A revision together with the document it replaced. */
export interface WatchRevisionRecord extends WatchRevision {
  readonly previousDsl: unknown;
}

/**
 * How one automatic recompile of a watch onto item nodes ended.
 *
 * `upgraded` swapped the definition. `unchanged` compiled a valid watch that
 * still has no item node. `failed` produced nothing installable. A watch that
 * was written by hand has no request to recompile and is `not-recompilable`.
 */
export type ItemRecompileOutcome = "upgraded" | "unchanged" | "failed" | "not-recompilable";

const ITEM_RECOMPILE_OUTCOMES: readonly ItemRecompileOutcome[] = [
  "upgraded",
  "unchanged",
  "failed",
  "not-recompilable",
];

/** One attempt, keyed by the watch and the item declarations it was made against. */
export interface ItemRecompileAttempt {
  readonly watchId: string;
  /** A digest of the item declarations of the sources the watch's text nodes name. */
  readonly surfaceKey: string;
  readonly outcome: ItemRecompileOutcome;
  /** A closed code saying which way it ended; never a model's or a validator's words. */
  readonly detail: string | null;
  readonly compileRunId: string | null;
  readonly at: string;
}

interface WatchRow {
  id: string;
  name: string;
  status: string;
  dsl_json: string;
  added_at: string;
  from_seq: number;
  note: string | null;
  compile_run_id: string | null;
  request_key: string | null;
  reference_digest: string | null;
  reference_entries: string | null;
  revision_no: number | null;
  revision_at: string | null;
  revision_reason: string | null;
  revision_note: string | null;
  revision_compile_run_id: string | null;
  revision_previous_compile_run_id: string | null;
}

/**
 * Every stored watch, each with its latest revision when it has one.
 *
 * One statement for every read, so a watch cannot be decoded with its
 * revision on one path and without it on another.
 */
const SELECT_WATCHES = `
  SELECT d.*,
         r.revision AS revision_no,
         r.at AS revision_at,
         r.reason AS revision_reason,
         r.note AS revision_note,
         r.compile_run_id AS revision_compile_run_id,
         r.previous_compile_run_id AS revision_previous_compile_run_id
    FROM watch_defs AS d
    LEFT JOIN watch_definition_revisions AS r
      ON r.watch_id = d.id
     AND r.revision = (SELECT MAX(revision) FROM watch_definition_revisions WHERE watch_id = d.id)`;

/**
 * The same watch, carrying a different ontology fingerprint.
 *
 * Returned as a copy: the stored definition is only rewritten once the copy has
 * been validated, so a refusal leaves the original exactly as it was.
 *
 * Beside {@link WatchDefinitionStore.restamp} because they are two halves of
 * one operation — this builds what is checked, that writes what was accepted —
 * and two implementations of "the same watch with a new fingerprint" is how one
 * of them acquires a second edit nobody asked for.
 */
export function withFingerprint(dsl: unknown, fingerprint: string): unknown {
  const copy = JSON.parse(JSON.stringify(dsl)) as { watch?: Record<string, unknown> } | null;
  // Only where one already is. The fingerprint is optional, and a watch written
  // without one has opted out of the drift alarm; adding it here would arm an
  // alarm its author deliberately left off.
  if (copy?.watch && copy.watch["ontology_fingerprint"] !== undefined) {
    copy.watch["ontology_fingerprint"] = fingerprint;
  }
  return copy;
}

export class WatchDefinitionStore {
  constructor(private readonly db: EncryptedSqliteDatabase) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS watch_defs (
        id             TEXT PRIMARY KEY,
        name           TEXT NOT NULL,
        status         TEXT NOT NULL,
        dsl_json       TEXT NOT NULL,
        added_at       TEXT NOT NULL,
        from_seq       INTEGER NOT NULL DEFAULT 0,
        note           TEXT,
        compile_run_id TEXT,
        request_key TEXT,
        reference_digest TEXT,
        reference_entries TEXT
      );
      -- A definition the gateway rewrote, with the document it replaced. The
      -- owner approved the first document; this is the record that the one
      -- running is a later one, why, and what it was before.
      CREATE TABLE IF NOT EXISTS watch_definition_revisions (
        watch_id                TEXT NOT NULL,
        revision                INTEGER NOT NULL,
        at                      TEXT NOT NULL,
        reason                  TEXT NOT NULL,
        note                    TEXT NOT NULL,
        compile_run_id          TEXT,
        previous_compile_run_id TEXT,
        previous_dsl_json       TEXT NOT NULL,
        PRIMARY KEY (watch_id, revision)
      ) WITHOUT ROWID;
      -- Each automatic recompile onto item nodes, once per watch and per set of
      -- item declarations it was made against. The primary key is what makes a
      -- recompile happen once: a key that is here is never attempted again.
      CREATE TABLE IF NOT EXISTS watch_item_recompiles (
        watch_id       TEXT NOT NULL,
        surface_key    TEXT NOT NULL,
        outcome        TEXT NOT NULL,
        detail         TEXT,
        compile_run_id TEXT,
        at             TEXT NOT NULL,
        PRIMARY KEY (watch_id, surface_key)
      ) WITHOUT ROWID;
    `);
    // This store predates the column and is not under the main database's
    // numbered-migration discipline, so an install that has been running keeps
    // its table and gains the column here. Probed rather than blind, because
    // `ADD COLUMN` on a column that exists is an error rather than a no-op.
    const columns = db
      .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('watch_defs')")
      .all()
      .map((row) => row.name);
    if (!columns.includes("compile_run_id")) {
      db.exec("ALTER TABLE watch_defs ADD COLUMN compile_run_id TEXT");
    }
    if (!columns.includes("request_key")) {
      db.exec("ALTER TABLE watch_defs ADD COLUMN request_key TEXT");
    }
    if (!columns.includes("reference_digest")) {
      db.exec("ALTER TABLE watch_defs ADD COLUMN reference_digest TEXT");
    }
    if (!columns.includes("reference_entries")) {
      db.exec("ALTER TABLE watch_defs ADD COLUMN reference_entries TEXT");
    }
    // After the column exists on both paths, never inside the CREATE batch: on
    // an install that already has this table the CREATE is a no-op and the
    // ALTER above is what supplies the column, so an index declared alongside
    // the table runs against a column that is not there yet. This store is
    // constructed at boot with nothing above it catching anything, so that is
    // a crash loop rather than a degraded start.
    //
    // Partial because most watches carry no key: SQLite treats NULLs as
    // distinct in a unique index either way, and saying so is what makes the
    // intent legible.
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS watch_defs_request_key
         ON watch_defs (request_key) WHERE request_key IS NOT NULL`,
    );
  }

  /**
   * Store a watch, replacing one of the same id.
   *
   * A replaced watch loses its revisions with its document: they say what the
   * gateway did to a definition that is no longer the one stored.
   *
   * The surface this document was validated against is recorded with it when
   * the caller passes one, in the same transaction. A digest carried on
   * `watch` itself is ignored, because a copy of a stored row with a new DSL
   * would carry the surface the previous document read.
   */
  put(watch: StoredWatch, surface?: ValidatedSurface): void {
    this.db.transaction(() => {
      this.db
        .prepare<[string]>("DELETE FROM watch_definition_revisions WHERE watch_id = ?")
        .run(watch.id);
      this.upsert(watch);
      if (surface) this.recordReferenceDigest(watch.id, surface.digest, surface.entries);
    })();
  }

  private upsert(watch: StoredWatch): void {
    this.db
      .prepare<
        [
          string,
          string,
          string,
          string,
          string,
          number,
          string | null,
          string | null,
          string | null,
        ]
      >(
        `INSERT INTO watch_defs
           (id, name, status, dsl_json, added_at, from_seq, note, compile_run_id, request_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             status = excluded.status,
             dsl_json = excluded.dsl_json,
             from_seq = excluded.from_seq,
             note = excluded.note,
             compile_run_id = excluded.compile_run_id,
             request_key = excluded.request_key,
             -- Cleared rather than carried: this call may be replacing the DSL,
             -- and a digest describing the surface the *previous* document read
             -- would let the next drift auto-re-stamp a watch on the strength of
             -- a comparison against a watch that no longer exists. The next
             -- successful validation records the right one.
             reference_digest = NULL,
             reference_entries = NULL`,
      )
      .run(
        watch.id,
        watch.name,
        watch.status,
        JSON.stringify(watch.dsl),
        watch.addedAt,
        watch.fromSeq,
        watch.note,
        watch.compileRunId,
        watch.requestKey ?? null,
      );
  }

  /**
   * The watch an asker's own key already installed, if any.
   *
   * What makes compiling and installing idempotent, rather than only the
   * subscription record at the end of them. A caller whose request reached the
   * install and failed after it retries with the same key and has nothing to
   * deduplicate against downstream — there is no record yet — so without this
   * the retry compiles again and installs a second watch beside the first,
   * which then evaluates and spends judge budget forever.
   */
  findByRequestKey(requestKey: string): StoredWatch | null {
    const row = this.db
      .prepare<[string], WatchRow>(`${SELECT_WATCHES} WHERE d.request_key = ?`)
      .get(requestKey);
    return row ? decode(row) : null;
  }

  get(id: string): StoredWatch | null {
    const row = this.db.prepare<[string], WatchRow>(`${SELECT_WATCHES} WHERE d.id = ?`).get(id);
    return row ? decode(row) : null;
  }

  /** Every watch, newest first. */
  /** Upgrade discovery needs existence, without deserializing every watch definition. */
  hasAny(): boolean {
    return this.db.prepare("SELECT 1 FROM watch_defs LIMIT 1").get() !== undefined;
  }

  list(): StoredWatch[] {
    return this.db
      .prepare<[], WatchRow>(`${SELECT_WATCHES} ORDER BY d.added_at DESC, d.id DESC`)
      .all()
      .map(decode)
      .filter((watch): watch is StoredWatch => watch !== null);
  }

  /** The watches the runtime should evaluate this tick. */
  active(): StoredWatch[] {
    return this.list().filter((watch) => watch.status === "active");
  }

  /** Shadow probes and uncertain classifications can fall through to a judge. */
  modelRequirements(watch: StoredWatch): {
    judgeRequired: boolean;
    decisionUse: "none" | "optional" | "required";
  } {
    const root = watch.dsl as { watch?: { nodes?: WatchNode[] } } | null;
    let judgeRequired = false;
    let decisionUse: "none" | "optional" | "required" = "none";
    for (const node of root?.watch?.nodes ?? []) {
      if (typeof node !== "object" || node === null) continue;
      if (node.type === "llm" || ("judge" in node && node.judge !== undefined))
        judgeRequired = true;
      if (node.type === "decision" && decisionUse !== "required") {
        decisionUse = forwardsDecisionEvidence(node) ? "optional" : "required";
      }
    }
    return { judgeRequired, decisionUse };
  }

  /** Remove a watch, with its revisions and its record of recompiles. */
  remove(id: string): boolean {
    return this.db.transaction(() => {
      this.db
        .prepare<[string]>("DELETE FROM watch_definition_revisions WHERE watch_id = ?")
        .run(id);
      this.db.prepare<[string]>("DELETE FROM watch_item_recompiles WHERE watch_id = ?").run(id);
      return this.db.prepare<[string]>("DELETE FROM watch_defs WHERE id = ?").run(id).changes > 0;
    })();
  }

  /**
   * Replace a watch's document with one the gateway produced, keeping the watch.
   *
   * The id, name, status, note, start, request key and everything the runtime
   * holds under the id stay as they are; the document, the compile that wrote
   * it and the surface it was validated against are replaced together, and the
   * document that was there is kept in a revision. One transaction, so no
   * reader sees the new document beside the old surface or without its
   * revision.
   *
   * Returns null, having written nothing, when there is no such watch.
   */
  revise(input: {
    readonly id: string;
    readonly dsl: unknown;
    readonly compileRunId: string | null;
    readonly reason: WatchRevisionReason;
    readonly note: string;
    readonly at: string;
    /** The surface `dsl` was validated against; see {@link recordReferenceDigest}. */
    readonly referenceDigest: string;
    readonly referenceEntries: readonly RecordedSurfaceEntry[];
  }): WatchRevision | null {
    return this.db.transaction((): WatchRevision | null => {
      const row = this.db
        .prepare<[string], { dsl_json: string; compile_run_id: string | null }>(
          "SELECT dsl_json, compile_run_id FROM watch_defs WHERE id = ?",
        )
        .get(input.id);
      if (!row) return null;
      const last = this.db
        .prepare<[string], { revision: number | null }>(
          "SELECT MAX(revision) AS revision FROM watch_definition_revisions WHERE watch_id = ?",
        )
        .get(input.id);
      const revision: WatchRevision = {
        revision: (last?.revision ?? 0) + 1,
        at: input.at,
        reason: input.reason,
        note: input.note,
        compileRunId: input.compileRunId,
        previousCompileRunId: row.compile_run_id ?? null,
      };
      this.db
        .prepare<[string, number, string, string, string, string | null, string | null, string]>(
          `INSERT INTO watch_definition_revisions
             (watch_id, revision, at, reason, note, compile_run_id, previous_compile_run_id,
              previous_dsl_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          revision.revision,
          revision.at,
          revision.reason,
          revision.note,
          revision.compileRunId,
          revision.previousCompileRunId,
          row.dsl_json,
        );
      this.db
        .prepare<[string, string | null, string, string, string]>(
          `UPDATE watch_defs
              SET dsl_json = ?, compile_run_id = ?, reference_digest = ?, reference_entries = ?
            WHERE id = ?`,
        )
        .run(
          JSON.stringify(input.dsl),
          input.compileRunId,
          input.referenceDigest,
          JSON.stringify(input.referenceEntries),
          input.id,
        );
      return revision;
    })();
  }

  /** Every rewrite the gateway made of this watch, oldest first, with what each replaced. */
  revisions(id: string): WatchRevisionRecord[] {
    return this.db
      .prepare<[string], RevisionRow>(
        `SELECT revision, at, reason, note, compile_run_id, previous_compile_run_id,
                previous_dsl_json
           FROM watch_definition_revisions
          WHERE watch_id = ?
          ORDER BY revision`,
      )
      .all(id)
      .flatMap((row) => {
        const revision = decodeRevision(
          row.revision,
          row.at,
          row.reason,
          row.note,
          row.compile_run_id,
          row.previous_compile_run_id,
        );
        if (revision === null) return [];
        try {
          return [{ ...revision, previousDsl: JSON.parse(row.previous_dsl_json) as unknown }];
        } catch {
          return [];
        }
      });
  }

  /** The recompile of this watch against these item declarations, if one was made. */
  itemRecompile(watchId: string, surfaceKey: string): ItemRecompileAttempt | null {
    const row = this.db
      .prepare<[string, string], ItemRecompileRow>(
        "SELECT * FROM watch_item_recompiles WHERE watch_id = ? AND surface_key = ?",
      )
      .get(watchId, surfaceKey);
    return row ? decodeItemRecompile(row) : null;
  }

  /** Every recompile recorded for this watch, oldest first. */
  itemRecompiles(watchId: string): ItemRecompileAttempt[] {
    return this.db
      .prepare<[string], ItemRecompileRow>(
        "SELECT * FROM watch_item_recompiles WHERE watch_id = ? ORDER BY at, surface_key",
      )
      .all(watchId)
      .map(decodeItemRecompile);
  }

  /**
   * Record how a recompile ended, unless one is already recorded for its key.
   *
   * The first outcome stands: the row is what stops a second attempt, so a
   * later writer must not be able to turn an `upgraded` into anything else.
   * Reports whether this call wrote the row.
   */
  recordItemRecompile(attempt: ItemRecompileAttempt): boolean {
    return (
      this.db
        .prepare<[string, string, string, string | null, string | null, string]>(
          `INSERT OR IGNORE INTO watch_item_recompiles
             (watch_id, surface_key, outcome, detail, compile_run_id, at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          attempt.watchId,
          attempt.surfaceKey,
          attempt.outcome,
          attempt.detail,
          attempt.compileRunId,
          attempt.at,
        ).changes > 0
    );
  }

  /**
   * Record the ontology slice this watch was last validated against.
   *
   * Written after a validation that passed, so what it holds is always "the
   * surface the watch was last known to mean what it says against". A drift
   * that leaves this digest identical has left the watch's meaning identical;
   * one that moves it has not, whether or not the watch still validates.
   *
   * Every writer of `dsl_json` owes this a call or a clear, because a digest
   * describing the surface a *previous* document read would answer a later
   * drift about a watch that no longer exists. {@link put} clears it unless
   * handed the surface its own document was validated against; the two
   * routes that rewrite one field of a stored document record the surface they
   * validated against, which is also the operator's approval of it.
   */
  recordReferenceDigest(
    id: string,
    digest: string,
    entries?: readonly RecordedSurfaceEntry[] | null,
  ): void {
    if (entries !== undefined) {
      this.db
        .prepare<[string, string | null, string]>(
          "UPDATE watch_defs SET reference_digest = ?, reference_entries = ? WHERE id = ?",
        )
        .run(digest, entries === null ? null : JSON.stringify(entries), id);
      return;
    }
    this.db
      .prepare<[string, string]>("UPDATE watch_defs SET reference_digest = ? WHERE id = ?")
      .run(digest, id);
  }

  /**
   * Record that this watch has been re-validated against a newer ontology.
   *
   * The fingerprint lives inside the DSL rather than in a column beside it, so
   * re-stamping means rewriting the stored document — and rewriting exactly one
   * field of it. Anything else changed here would be a different watch wearing
   * the history of the old one, which is the thing the fingerprint exists to
   * make impossible.
   */
  restamp(id: string, fingerprint: string): void {
    const row = this.db
      .prepare<[string], { dsl_json: string }>("SELECT dsl_json FROM watch_defs WHERE id = ?")
      .get(id);
    if (!row) return;
    const dsl = JSON.parse(row.dsl_json) as { watch?: Record<string, unknown> } | null;
    // Same tolerance the decoder has: a row this build cannot read is left
    // alone rather than throwing, so one of them cannot fail a bulk pass.
    if (!dsl?.watch || dsl.watch["ontology_fingerprint"] === undefined) return;
    dsl.watch["ontology_fingerprint"] = fingerprint;
    this.db
      .prepare<[string, string]>("UPDATE watch_defs SET dsl_json = ? WHERE id = ?")
      .run(JSON.stringify(dsl), id);
  }

  /**
   * Turn delivery on or off for an installed watch.
   *
   * The same shape as `restamp`, and for the same reason: delivery lives inside
   * the DSL, so changing it means rewriting the stored document and exactly one
   * field of it. Keeping it in the DSL rather than in a column beside it means
   * `watch2 show` describes the watch that is running — including whether it
   * will interrupt someone — rather than most of it.
   *
   * `null` clears the block entirely, which is what shadow means: the key is
   * removed rather than set to a "none" kind, so a definition with no delivery
   * reads exactly like one written without it.
   */
  setDelivery(id: string, delivery: WatchDelivery | null): boolean {
    const row = this.db
      .prepare<[string], { dsl_json: string }>("SELECT dsl_json FROM watch_defs WHERE id = ?")
      .get(id);
    if (!row) return false;
    const dsl = JSON.parse(row.dsl_json) as { watch?: Record<string, unknown> } | null;
    // Reported rather than swallowed: the caller answers an operator, and a
    // row this build cannot read is a no-op that must not be called a success.
    if (!dsl?.watch) return false;
    if (delivery === null) delete dsl.watch["delivery"];
    else dsl.watch["delivery"] = delivery;
    this.db
      .prepare<[string, string]>("UPDATE watch_defs SET dsl_json = ? WHERE id = ?")
      .run(JSON.stringify(dsl), id);
    return true;
  }

  setStatus(id: string, status: WatchStatus, note: string | null = null): void {
    this.db
      .prepare<[string, string | null, string]>(
        "UPDATE watch_defs SET status = ?, note = ? WHERE id = ?",
      )
      .run(status, note, id);
  }
}

/**
 * A stored row as a watch, or `null` when this build cannot read it.
 *
 * A definition written by a build whose DSL has since moved must not stop the
 * runtime loading every other watch: one unreadable row would otherwise take
 * the whole subsystem down on a downgrade.
 */
function decode(row: WatchRow): StoredWatch | null {
  const status = WATCH_STATUSES.includes(row.status as WatchStatus)
    ? (row.status as WatchStatus)
    : null;
  if (status === null) {
    log.warn(`watch ${row.id} has an unreadable status '${row.status}' and was skipped`);
    return null;
  }
  try {
    return {
      id: row.id,
      name: row.name,
      status,
      dsl: JSON.parse(row.dsl_json) as unknown,
      addedAt: row.added_at,
      fromSeq: row.from_seq,
      note: row.note,
      compileRunId: row.compile_run_id ?? null,
      requestKey: row.request_key ?? null,
      referenceDigest: row.reference_digest ?? null,
      referenceEntries: decodeReferenceEntries(row.reference_entries),
      revision:
        row.revision_no === null || row.revision_at === null
          ? null
          : decodeRevision(
              row.revision_no,
              row.revision_at,
              row.revision_reason,
              row.revision_note,
              row.revision_compile_run_id,
              row.revision_previous_compile_run_id,
            ),
    };
  } catch {
    log.warn(`watch ${row.id} has an unreadable definition and was skipped`);
    return null;
  }
}

function decodeReferenceEntries(raw: string | null): readonly RecordedSurfaceEntry[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as RecordedSurfaceEntry[]) : null;
  } catch {
    return null;
  }
}

interface RevisionRow {
  revision: number;
  at: string;
  reason: string;
  note: string;
  compile_run_id: string | null;
  previous_compile_run_id: string | null;
  previous_dsl_json: string;
}

/** A stored revision, or null when its reason is one this build does not know. */
function decodeRevision(
  revision: number,
  at: string,
  reason: string | null,
  note: string | null,
  compileRunId: string | null,
  previousCompileRunId: string | null,
): WatchRevision | null {
  if (!WATCH_REVISION_REASONS.includes(reason as WatchRevisionReason)) return null;
  return {
    revision,
    at,
    reason: reason as WatchRevisionReason,
    note: note ?? "",
    compileRunId: compileRunId ?? null,
    previousCompileRunId: previousCompileRunId ?? null,
  };
}

interface ItemRecompileRow {
  watch_id: string;
  surface_key: string;
  outcome: string;
  detail: string | null;
  compile_run_id: string | null;
  at: string;
}

/**
 * A stored attempt. An outcome this build does not know reads as `failed`: the
 * row still has to stop a second attempt, and failed is the outcome that
 * claims nothing about the definition.
 */
function decodeItemRecompile(row: ItemRecompileRow): ItemRecompileAttempt {
  return {
    watchId: row.watch_id,
    surfaceKey: row.surface_key,
    outcome: ITEM_RECOMPILE_OUTCOMES.includes(row.outcome as ItemRecompileOutcome)
      ? (row.outcome as ItemRecompileOutcome)
      : "failed",
    detail: row.detail ?? null,
    compileRunId: row.compile_run_id ?? null,
    at: row.at,
  };
}
