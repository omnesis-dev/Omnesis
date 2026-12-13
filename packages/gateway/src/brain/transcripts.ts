// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Per-run Brain transcripts — operator debug artifacts, one JSON
 * file per run attempt on the gateway's filesystem (like logs, and like
 * the conversation store's JSON-file convention).
 *
 * Deliberate non-properties, per the feature contract:
 *   - transcripts are NEVER indexed as documents (nothing here touches
 *     the corpus or the indexer);
 *   - future runs never read them (the open-loop ledger carries the
 *     durable history of reasoning);
 *   - no document deletion touches them (debug artifacts, like logs) —
 *     the retention prune is their only deletion path.
 *
 * Retention: the gateway-wide activity-retention task prunes files once
 * their run finished outside the configured window. The legacy
 * `brain.transcriptRetention` setting can override that window for these
 * files. The finished-at instant is encoded in the filename
 * (`<finishedAt>-<runId>-a<attempt>.json`) so pruning needs no JSON parsing
 * and no reliance on fs mtimes — which also keeps it honest under a
 * compressed test clock.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Dir,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { opendir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import Sqlite from "better-sqlite3";
import { ManagedTextFiles } from "../managed-text-files.js";
import { fileIdentity } from "../agent/conversation-retention.js";
import type { SecretFileOptions, AgentContextAssessment } from "@omnesis/core";
import type {
  HistoryCleanupCandidate,
  HistoryCleanupPage,
  HistoryCleanupOutcome,
} from "../storage/history-cleanup-types.js";
import type { CognitionRunKind, CognitionRunUsage } from "./storage/types.js";

/**
 * Canonical transcripts directory under a gateway config dir — the single
 * place the path shape is decided (the composition root wires it into the
 * run driver; the operator admin routes read from the same place).
 */
export function cognitionTranscriptsDir(configDir: string): string {
  return join(configDir, "briefs", "transcripts");
}

/** One persisted run-attempt transcript. */
export interface CognitionRunTranscript {
  runId: string;
  /** 1-based attempt number (a re-claimed run writes a separate file). */
  attempt: number;
  kind: CognitionRunKind;
  /**
   * The queue payload the run executed (per-kind shape; see
   * run-payloads.ts). The queue row's payload is cleared when the run
   * settles, so this copy is what the operator decision view keys on —
   * e.g. resolving which datum a `data` run processed. Absent on
   * transcripts written before the field existed.
   */
  payload?: unknown;
  startedAt: number;
  finishedAt: number;
  /** The exact prompt the run was sent. */
  prompt: string;
  /** The full agent event stream, in order (type + payload, verbatim). */
  events: Array<{ type: string; payload: unknown }>;
  /** The assistant's final text, if any. */
  finalText: string;
  outcome: "completed" | "failed";
  errorMessage?: string;
  /** Stable terminal failure code when the model turn supplied one. */
  failureCode?: string;
  /** Context-window assessment captured from the terminal model event. */
  context?: AgentContextAssessment;
  usage: CognitionRunUsage | null;
  /**
   * The model assignment that ran it, as `backend/model`, where the run names
   * one (a watch compile does). Absent on transcripts written before it was kept.
   */
  model?: string;
}

/** A stored transcript file, decoded from its filename. */
export interface CognitionTranscriptRef {
  fileName: string;
  runId: string;
  attempt: number;
  finishedAt: number;
}

/** Stable key for walking transcript refs newest-first. */
export interface CognitionTranscriptCursor {
  finishedAt: number;
  fileName: string;
}

// Middle group = exactly the charset `sanitizeRunId` can produce — in
// particular no path separators, so a name that matches can never
// resolve outside the transcripts directory.
const FILE_PATTERN = /^(\d+)-([A-Za-z0-9._:-]+)-a(\d+)\.json$/;

interface IndexScanState {
  directory: Dir | null;
}

// Every transcript consumer can hold its own store façade. Legacy discovery
// and retention are nevertheless one process-wide operation per archive:
// serializing them prevents a delayed discovery flush from resurrecting a ref
// another façade just unlinked. The scan's open directory handle survives
// between bounded calls; inserted refs are durable, so a restart safely
// restarts the unfinished enumeration with idempotent upserts.
// Only pending asynchronous publications are retained. A newer save or a
// deletion invalidates the older publication across every facade of an archive.
const PENDING_PUBLICATIONS = new Map<string, symbol>();
const ASYNC_PENDING_PATTERN = /\.json\.[a-f0-9-]{36}\.pending$/u;
const INDEX_OPERATION_TAILS = new Map<string, Promise<void>>();
const INDEX_SCAN_STATES = new Map<string, IndexScanState>();
const INDEX_OWNERS = new Map<string, Set<FsCognitionTranscriptStore>>();

function parseRef(fileName: string): CognitionTranscriptRef | null {
  const match = FILE_PATTERN.exec(fileName);
  if (!match) return null;
  return {
    fileName,
    finishedAt: Number(match[1]),
    runId: match[2]!,
    attempt: Number(match[3]),
  };
}

/** Filesystem-safe projection of a run id (run ids are caller-chosen). */
function sanitizeRunId(runId: string): string {
  return runId.replace(/[^A-Za-z0-9._:-]/g, "_");
}

export class FsCognitionTranscriptStore {
  private pruneDir: Dir | null = null;
  private indexDb: Sqlite.Database | null = null;
  private closed = false;
  private activeIndexOperation = false;
  private closePromise: Promise<void> | null = null;
  private backgroundIndexBuild: Promise<void> | null = null;

  private readonly protectedFiles: ManagedTextFiles;

  constructor(
    private readonly dir: string,
    secretOptions: SecretFileOptions = {},
  ) {
    this.protectedFiles = new ManagedTextFiles(
      secretOptions.configDir ?? dirname(dirname(dir)),
      secretOptions,
    );
    const key = resolve(this.indexPath());
    const owners = INDEX_OWNERS.get(key) ?? new Set<FsCognitionTranscriptStore>();
    owners.add(this);
    INDEX_OWNERS.set(key, owners);
    try {
      this.index();
    } catch (error) {
      owners.delete(this);
      if (!owners.size) INDEX_OWNERS.delete(key);
      throw error;
    }
  }

  /** Persist one attempt's transcript (creates the directory on demand). */
  save(transcript: CognitionRunTranscript): void {
    this.assertOpen();
    mkdirSync(this.dir, { recursive: true });
    const name = `${transcript.finishedAt}-${sanitizeRunId(transcript.runId)}-a${transcript.attempt}.json`;
    PENDING_PUBLICATIONS.delete(resolve(this.dir, name));
    const ref = parseRef(name);
    if (ref) this.upsertIndexedRef(ref, "pending_save");
    const pendingPath = join(this.dir, `${name}.pending`);
    try {
      const body = JSON.stringify(transcript, null, 2);
      if (!this.protectedFiles.publishProtectedSync(pendingPath, body, join(this.dir, name))) {
        writeFileSync(pendingPath, body, { encoding: "utf8", mode: 0o600 });
      }
      renameSync(pendingPath, join(this.dir, name));
      if (ref) this.markIndexedRefState(name, "committed");
    } catch (err) {
      if (existsSync(pendingPath)) unlinkSync(pendingPath);
      throw err;
    }
  }

  /**
   * Production publication yields during encryption and disk I/O. The archive's
   * operation queue also serializes retention and close; a later synchronous
   * save or deletion invalidates this publication before its atomic rename.
   */
  async saveAsync(transcript: CognitionRunTranscript): Promise<void> {
    this.assertOpen();
    const name = `${transcript.finishedAt}-${sanitizeRunId(transcript.runId)}-a${transcript.attempt}.json`;
    const path = join(this.dir, name);
    const key = resolve(path);
    const generation = Symbol();
    PENDING_PUBLICATIONS.set(key, generation);
    try {
      await this.withIndexOperation(async () => {
        if (PENDING_PUBLICATIONS.get(key) !== generation) return;
        mkdirSync(this.dir, { recursive: true });
        const pendingPath = `${path}.${randomUUID()}.pending`;
        try {
          const body = JSON.stringify(transcript, null, 2);
          if (!(await this.protectedFiles.publishProtected(pendingPath, body, path)))
            await writeFile(pendingPath, body, { encoding: "utf8", mode: 0o600 });
          if (PENDING_PUBLICATIONS.get(key) !== generation) return;
          // Keep the previous committed version visible while bytes are staged.
          // No await separates the durable ref transition and the final rename.
          const ref = parseRef(name);
          if (ref) this.upsertIndexedRef(ref, "pending_save");
          renameSync(pendingPath, path);
          if (ref) this.markIndexedRefState(name, "committed");
        } catch (error) {
          if (PENDING_PUBLICATIONS.get(key) === generation) {
            if (existsSync(path)) this.markIndexedRefState(name, "committed");
            else this.removeIndexedRefs([name]);
          }
          throw error;
        } finally {
          await unlink(pendingPath).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
        }
      }, true);
    } finally {
      if (PENDING_PUBLICATIONS.get(key) === generation) PENDING_PUBLICATIONS.delete(key);
    }
  }

  /** All stored transcripts, oldest first. */
  list(): CognitionTranscriptRef[] {
    this.assertOpen();
    const refs: CognitionTranscriptRef[] = [];
    for (const fileName of this.readDir()) {
      const ref = parseRef(fileName);
      if (ref) refs.push(ref);
    }
    refs.sort((a, b) => a.finishedAt - b.finishedAt);
    return refs;
  }

  /**
   * Read a newest-first page from the small persisted ref index. Upgrading an
   * existing archive discovers legacy refs in bounded, serialized batches
   * before the first page is returned. The batch boundary releases the
   * archive-local operation queue, so retention and another reader can
   * interleave without a long synchronous critical section. Once discovery
   * completes, both latency and memory are proportional to `limit`, not
   * archive size.
   * A cursor is a strict `(finishedAt,fileName)` boundary, so equal timestamps
   * cannot duplicate or disappear between pages.
   */
  async listPage(opts: {
    limit: number;
    before?: CognitionTranscriptCursor;
    runId?: string;
  }): Promise<CognitionTranscriptRef[]> {
    return (await this.listPageWithStatus(opts)).items;
  }

  async listPageWithStatus(opts: {
    limit: number;
    before?: CognitionTranscriptCursor;
    runId?: string;
  }): Promise<{ items: CognitionTranscriptRef[]; indexComplete: boolean }> {
    const indexComplete = await this.withIndexOperation(() => this.advanceIndexBatch());
    if (!indexComplete) this.startBackgroundIndexBuild();
    const limit = Math.max(1, Math.floor(opts.limit));
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (opts.runId !== undefined) {
      conditions.push("run_id = ?");
      params.push(sanitizeRunId(opts.runId));
    }
    conditions.push("state = 'committed'");
    if (opts.before) {
      conditions.push("(finished_at, file_name) < (?, ?)");
      params.push(opts.before.finishedAt, opts.before.fileName);
    }
    params.push(limit);
    const db = this.index();
    const items = db
      .prepare<
        Array<string | number>,
        { file_name: string; run_id: string; attempt: number; finished_at: number }
      >(
        `SELECT file_name, run_id, attempt, finished_at
           FROM transcript_refs
           ${conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""}
           ORDER BY finished_at DESC, file_name DESC
           LIMIT ?`,
      )
      .all(...params)
      .map((row) => ({
        fileName: row.file_name,
        runId: row.run_id,
        attempt: row.attempt,
        finishedAt: row.finished_at,
      }));
    return { items, indexComplete };
  }

  /**
   * Complete attempt history for one run. The `(run_id,finished_at)` index
   * keeps this proportional to the run's attempts, not the global archive.
   */
  async listForRun(runId: string): Promise<CognitionTranscriptRef[]> {
    return (await this.listForRunWithStatus(runId)).items;
  }

  async listForRunWithStatus(
    runId: string,
  ): Promise<{ items: CognitionTranscriptRef[]; indexComplete: boolean }> {
    const complete = await this.withIndexOperation(() => this.advanceIndexBatch());
    if (!complete) this.startBackgroundIndexBuild();
    const db = this.index();
    const items = db
      .prepare<
        [string],
        { file_name: string; run_id: string; attempt: number; finished_at: number }
      >(
        `SELECT file_name, run_id, attempt, finished_at
           FROM transcript_refs
           WHERE run_id = ? AND state = 'committed'
           ORDER BY finished_at DESC, file_name DESC`,
      )
      .all(sanitizeRunId(runId))
      .map((row) => ({
        fileName: row.file_name,
        runId: row.run_id,
        attempt: row.attempt,
        finishedAt: row.finished_at,
      }));
    return { items, indexComplete: complete };
  }

  /** Validate and decode one caller-provided stored filename without a scan. */
  ref(fileName: string): CognitionTranscriptRef | null {
    return parseRef(fileName);
  }

  /**
   * Load one transcript by its stored file name. The name must match the
   * store's own naming pattern — file names arrive from HTTP callers
   * (the operator transcript route), and the pattern check keeps a
   * crafted name from escaping the transcripts directory.
   */
  load(fileName: string): CognitionRunTranscript {
    this.assertOpen();
    if (!FILE_PATTERN.test(fileName)) {
      throw new Error(`not a transcript file name: ${fileName}`);
    }
    return parseTranscript(
      this.protectedFiles.decodeSync(
        join(this.dir, fileName),
        readFileSync(join(this.dir, fileName), "utf8"),
      ),
    ) as CognitionRunTranscript;
  }

  /** Asynchronous counterpart for HTTP reads and bounded index traversal. */
  async loadAsync(fileName: string): Promise<CognitionRunTranscript> {
    this.assertOpen();
    if (!FILE_PATTERN.test(fileName)) {
      throw new Error(`not a transcript file name: ${fileName}`);
    }
    try {
      return parseTranscript(
        await this.protectedFiles.decode(
          join(this.dir, fileName),
          await readFile(join(this.dir, fileName), "utf8"),
        ),
      ) as CognitionRunTranscript;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        // A manual filesystem cleanup or retention race may leave an indexed
        // ref briefly visible. Serialize cleanup with incremental discovery so
        // a delayed discovery flush cannot resurrect the dead ref.
        await this.withIndexOperation(async () => {
          await this.advanceIndexBatch();
          // The failed read can predate a successful publication. Missing-file
          // cleanup neither removes that version nor cancels an admitted save.
          if (!existsSync(join(this.dir, fileName))) this.removeIndexedRefs([fileName], false);
        });
      }
      throw err;
    }
  }

  /**
   * Asynchronously drop at most `limit` expired transcripts. The directory
   * read happens in libuv's filesystem pool and deletion is capped, so one
   * retention tick cannot monopolize the gateway event loop. A rotating scan
   * cursor ensures expired files are eventually reached even when directory
   * enumeration does not happen to be oldest-first.
   */
  async pruneBatch(cutoff: number, limit = 100): Promise<{ deleted: number; hasMore: boolean }> {
    return this.withIndexOperation(async () => {
      // Advance legacy discovery by a fixed amount, then perform one fixed
      // prune scan. Neither archive size can stretch this scheduler unit.
      const indexComplete = await this.advanceIndexBatch();
      const deleteLimit = Math.max(1, limit);
      const scanLimit = Math.max(100, deleteLimit * 10);
      let deleted = 0;
      let scanned = 0;
      let exhausted = false;
      try {
        while (scanned < scanLimit && deleted < deleteLimit) {
          if (!this.pruneDir) {
            try {
              this.pruneDir = await opendir(this.dir);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === "ENOENT") {
                return { deleted: 0, hasMore: !indexComplete };
              }
              throw err;
            }
          }
          const entry = await this.pruneDir.read();
          if (!entry) {
            await this.pruneDir.close().catch(() => {});
            this.pruneDir = null;
            exhausted = true;
            break;
          }
          scanned += 1;
          if (!entry.isFile()) continue;
          const match = FILE_PATTERN.exec(entry.name);
          if (!match || Number(match[1]) >= cutoff) continue;
          this.markIndexedRefState(entry.name, "deleting");
          try {
            await this.unlinkTranscript(entry.name);
            this.removeIndexedRefs([entry.name]);
            deleted += 1;
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "ENOENT") {
              this.removeIndexedRefs([entry.name]);
              continue;
            }
            this.markIndexedRefState(entry.name, "committed");
            throw err;
          }
        }
      } finally {
        // Ref transitions are committed per file around its unlink.
      }
      return { deleted, hasMore: !indexComplete || !exhausted };
    });
  }

  /** A manual command owns an indexed cursor independently of the automatic sweep. */
  async cleanupPage(cutoff: number, cursor: string | null): Promise<HistoryCleanupPage> {
    return this.withIndexOperation(async (): Promise<HistoryCleanupPage> => {
      if (!(await this.advanceIndexBatch()))
        return { cursor, scanned: 0, protectedReasons: {}, done: false, progressed: true };
      const boundary = cursor
        ? (JSON.parse(cursor) as { finishedAt: number; fileName: string })
        : { finishedAt: -1, fileName: "" };
      const row = this.index()
        .prepare<[number, number, string], { file_name: string; finished_at: number }>(
          `SELECT file_name,finished_at FROM transcript_refs WHERE state='committed' AND finished_at<?
        AND (finished_at,file_name)>(?,?) ORDER BY finished_at,file_name LIMIT 1`,
        )
        .get(cutoff, boundary.finishedAt, boundary.fileName);
      if (!row) return { cursor, scanned: 0, protectedReasons: {}, done: true };
      const next = JSON.stringify({ finishedAt: row.finished_at, fileName: row.file_name });
      try {
        const st = lstatSync(join(this.dir, row.file_name), { bigint: true });
        if (!st.isFile())
          return { cursor: next, scanned: 1, protectedReasons: { unsafe: 1 }, done: false };
        return {
          cursor: next,
          scanned: 1,
          protectedReasons: {},
          done: false,
          candidate: {
            id: row.file_name,
            identity: fileIdentity(st),
            bytesEstimate: Number(st.size),
          },
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        this.removeIndexedRefs([row.file_name]);
        return {
          cursor: next,
          scanned: 1,
          protectedReasons: { "already-removed": 1 },
          done: false,
        };
      }
    });
  }

  /** Reuse the archive's durable deleting state; no yield separates identity validation and unlink. */
  async cleanupRemove(
    candidate: HistoryCleanupCandidate,
    cutoff: number,
  ): Promise<HistoryCleanupOutcome> {
    return this.withIndexOperation(async () => {
      const ref = parseRef(candidate.id);
      if (!ref || ref.finishedAt >= cutoff) return { state: "protected", reason: "unsafe" };
      try {
        const st = lstatSync(join(this.dir, candidate.id), { bigint: true });
        if (!st.isFile()) return { state: "protected", reason: "unsafe" };
        if (fileIdentity(st) !== candidate.identity)
          return { state: "protected", reason: "changed" };
        this.markIndexedRefState(candidate.id, "deleting");
        unlinkSync(join(this.dir, candidate.id));
        this.removeIndexedRefs([candidate.id]);
        return { state: "removed", bytesEstimate: candidate.bytesEstimate };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          this.removeIndexedRefs([candidate.id]);
          return { state: "protected", reason: "already-removed" };
        }
        if (existsSync(join(this.dir, candidate.id)))
          this.markIndexedRefState(candidate.id, "committed");
        throw error;
      }
    });
  }

  /**
   * Delete every stored attempt of the named runs.
   *
   * Targeted deletion, as against {@link pruneBatch}'s age-based sweep: it
   * exists for the case where a run's history is retired deliberately rather
   * than aged out. It goes through the store — and through the same
   * `withIndexOperation` gate the sweep uses — because the directory and the
   * ref index are two stores that must agree: files unlinked behind the
   * index's back leave refs resolving to ENOENT, which `listPage` shows as
   * phantom attempts until each one is touched.
   *
   * Reports how many files went. Missing files are counted as already gone
   * rather than as errors, so the operation is idempotent.
   */
  async evictRuns(runIds: readonly string[]): Promise<number> {
    if (runIds.length === 0) return 0;
    return this.withIndexOperation(async () => {
      // Legacy discovery has to finish first. An archive upgraded from before
      // the ref index existed holds files the index has never seen, and a
      // lookup by run id would find no rows and report a clean eviction over
      // files still sitting on disk.
      while (!(await this.advanceIndexBatch())) {
        // Each batch commits its refs; the loop ends at directory EOF.
      }
      let deleted = 0;
      for (const runId of runIds) {
        const names = this.index()
          .prepare<[string], { file_name: string }>(
            "SELECT file_name FROM transcript_refs WHERE run_id = ?",
          )
          .all(sanitizeRunId(runId))
          .map((row) => row.file_name);
        for (const name of names) {
          this.markIndexedRefState(name, "deleting");
          try {
            await this.unlinkTranscript(name);
            deleted += 1;
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
              this.markIndexedRefState(name, "committed");
              throw err;
            }
          }
          this.removeIndexedRefs([name]);
        }
      }
      return deleted;
    });
  }

  private unlinkTranscript(fileName: string): Promise<void> {
    return unlink(join(this.dir, fileName));
  }

  private indexPath(): string {
    return join(this.dir, ".transcript-index.sqlite");
  }

  /**
   * The ref index, opened on first use and kept open. Opening creates the
   * directory and settles the schema, and closing a write-ahead-logged
   * database checkpoints it, so neither runs on the event loop around each
   * read and write; what remains per call is the statement itself.
   */
  private index(): Sqlite.Database {
    // An operation already admitted before close drains to a consistent batch
    // boundary; public entrypoints and queued operations still fail closed.
    if (!this.activeIndexOperation) this.assertOpen();
    if (!this.indexDb) {
      const db = this.openIndex();
      try {
        this.reconcilePendingRefs(db);
      } catch (error) {
        const failures: unknown[] = [error];
        try {
          db.close();
        } catch (cleanup) {
          failures.push(cleanup);
        }
        if (failures.length > 1)
          throw new AggregateError(failures, "Transcript recovery and cleanup failed", {
            cause: error,
          });
        throw error;
      }
      this.indexDb = db;
    }
    return this.indexDb;
  }

  /**
   * Closes the store for good: later resource operations fail, and a background
   * index build stops at its next batch. The caller awaits archive-local work
   * and owned directory/SQLite handles.
   * Other facades retain a shared discovery cursor until its final owner closes.
   */
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closePromise = this.withIndexOperation(async () => {
      const failures: unknown[] = [];
      const closeDirectory = async (directory: Dir | null): Promise<void> => {
        if (!directory) return;
        try {
          await directory.close();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ERR_DIR_CLOSED") failures.push(error);
        }
      };
      await closeDirectory(this.pruneDir);
      this.pruneDir = null;
      const key = resolve(this.indexPath());
      const owners = INDEX_OWNERS.get(key);
      owners?.delete(this);
      if (!owners?.size) {
        await closeDirectory(INDEX_SCAN_STATES.get(key)?.directory ?? null);
        INDEX_SCAN_STATES.delete(key);
        INDEX_OWNERS.delete(key);
      }
      try {
        this.indexDb?.close();
      } catch (error) {
        failures.push(error);
      }
      this.indexDb = null;
      if (failures.length) throw new AggregateError(failures, "Transcript store cleanup failed");
    }, true).finally(async () => {
      await this.backgroundIndexBuild;
    });
    return this.closePromise;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error(`transcript store is closed: ${this.dir}`);
  }

  private openIndex(): Sqlite.Database {
    mkdirSync(this.dir, { recursive: true });
    const db = new Sqlite(this.indexPath());
    try {
      const empty =
        db
          .prepare<[], { count: number }>(
            "SELECT COUNT(*) AS count FROM sqlite_master WHERE type IN ('table', 'index')",
          )
          .get()?.count === 0;
      if (empty) db.pragma("auto_vacuum = INCREMENTAL");
      db.pragma("journal_mode = WAL");
      db.exec(`
      CREATE TABLE IF NOT EXISTS transcript_refs (
        file_name TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        finished_at INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'committed'
      );
      CREATE INDEX IF NOT EXISTS idx_transcript_refs_newest
        ON transcript_refs(finished_at DESC, file_name DESC);
      CREATE INDEX IF NOT EXISTS idx_transcript_refs_run
        ON transcript_refs(run_id, finished_at DESC, file_name DESC);
      CREATE TABLE IF NOT EXISTS transcript_index_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
      const columns = db
        .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('transcript_refs')")
        .all()
        .map((row) => row.name);
      if (!columns.includes("state")) {
        db.exec("ALTER TABLE transcript_refs ADD COLUMN state TEXT NOT NULL DEFAULT 'committed'");
      }
      db.exec(`
      CREATE INDEX IF NOT EXISTS idx_transcript_refs_state_newest
        ON transcript_refs(state, finished_at DESC, file_name DESC);
      CREATE INDEX IF NOT EXISTS idx_transcript_refs_run_state
        ON transcript_refs(run_id, state, finished_at DESC, file_name DESC);
    `);
    } catch (error) {
      const failures: unknown[] = [error];
      try {
        db.close();
      } catch (cleanup) {
        failures.push(cleanup);
      }
      if (failures.length > 1)
        throw new AggregateError(failures, "Transcript index setup and cleanup failed", {
          cause: error,
        });
      throw error;
    }
    return db;
  }

  private upsertIndexedRef(
    ref: CognitionTranscriptRef,
    state: "pending_save" | "committed" = "committed",
  ): void {
    const db = this.index();
    db.prepare(
      `INSERT INTO transcript_refs (file_name, run_id, attempt, finished_at, state)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(file_name) DO UPDATE SET
         run_id = excluded.run_id,
         attempt = excluded.attempt,
         finished_at = excluded.finished_at,
         state = excluded.state`,
    ).run(ref.fileName, ref.runId, ref.attempt, ref.finishedAt, state);
  }

  private markIndexedRefState(
    fileName: string,
    state: "pending_save" | "committed" | "deleting",
  ): void {
    const db = this.index();
    db.prepare("UPDATE transcript_refs SET state = ? WHERE file_name = ?").run(state, fileName);
  }

  /**
   * Settle the two-store transitions a crash interrupted, from what the
   * directory holds: a save caught between its pending ref and its rename, or
   * a delete caught between marking its ref and unlinking the file. Every state
   * other than `committed` is one of these. The filter is written as the two
   * ranges either side of `committed`, rather than as `!=`, because SQLite
   * seeks the state index for a range but scans the whole index for `!=`. The
   * cost therefore follows the number of interrupted transitions, not the size
   * of the archive, and a state this build does not know (one a newer build
   * wrote before a rollback) is still settled.
   */
  private reconcilePendingRefs(db: Sqlite.Database): void {
    const pending = db
      .prepare<[], { file_name: string }>(
        `SELECT file_name FROM transcript_refs
          WHERE state < 'committed' OR state > 'committed'`,
      )
      .all();
    const remove = db.prepare("DELETE FROM transcript_refs WHERE file_name = ?");
    const commit = db.prepare("UPDATE transcript_refs SET state = 'committed' WHERE file_name = ?");
    db.transaction(() => {
      for (const row of pending) {
        const pendingPath = join(this.dir, `${row.file_name}.pending`);
        if (existsSync(pendingPath)) unlinkSync(pendingPath);
        if (existsSync(join(this.dir, row.file_name))) commit.run(row.file_name);
        else remove.run(row.file_name);
      }
    })();
  }

  private removeIndexedRefs(fileNames: readonly string[], invalidatePending = true): void {
    if (fileNames.length === 0) return;
    const db = this.index();
    if (invalidatePending)
      for (const name of fileNames) PENDING_PUBLICATIONS.delete(resolve(this.dir, name));
    const remove = db.prepare("DELETE FROM transcript_refs WHERE file_name = ?");
    db.transaction((names: readonly string[]) => {
      for (const fileName of names) remove.run(fileName);
    })(fileNames);
    if ((db.pragma("auto_vacuum", { simple: true }) as number) === 2) {
      db.exec("PRAGMA incremental_vacuum(16)");
    }
  }

  private startBackgroundIndexBuild(): void {
    if (this.closed || this.backgroundIndexBuild) return;
    this.backgroundIndexBuild = (async () => {
      let complete = false;
      while (!complete) {
        await new Promise<void>((resolveYield) => setImmediate(resolveYield));
        complete = await this.withIndexOperation(() => this.advanceIndexBatch());
      }
    })()
      .catch(() => {
        // A later list/retention tick retries the idempotent discovery batch.
      })
      .finally(() => {
        this.backgroundIndexBuild = null;
      });
  }

  private async withIndexOperation<T>(
    operation: () => Promise<T>,
    allowClosed = false,
  ): Promise<T> {
    if (!allowClosed) this.assertOpen();
    const key = resolve(this.indexPath());
    const previous = INDEX_OPERATION_TAILS.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const tail = previous.catch(() => {}).then(() => gate);
    INDEX_OPERATION_TAILS.set(key, tail);
    await previous.catch(() => {});
    try {
      if (!allowClosed) this.assertOpen();
      this.activeIndexOperation = true;
      return await operation();
    } finally {
      this.activeIndexOperation = false;
      release();
      if (INDEX_OPERATION_TAILS.get(key) === tail) INDEX_OPERATION_TAILS.delete(key);
    }
  }

  /**
   * Discover at most `entryLimit` legacy directory entries and flush their refs
   * in one SQLite transaction. Returns true only after reaching directory EOF.
   */
  private async advanceIndexBatch(entryLimit = 100): Promise<boolean> {
    const db = this.index();
    if (
      db
        .prepare<[string], { value: string }>(
          "SELECT value FROM transcript_index_meta WHERE key = ?",
        )
        .get("scan-complete")?.value === "1"
    ) {
      return true;
    }

    const key = resolve(this.indexPath());
    const state = INDEX_SCAN_STATES.get(key) ?? { directory: null };
    INDEX_SCAN_STATES.set(key, state);
    if (!state.directory) state.directory = await opendir(this.dir);
    const refs: CognitionTranscriptRef[] = [];
    let scanned = 0;
    let complete = false;
    try {
      while (scanned < Math.max(1, Math.floor(entryLimit))) {
        const entry = await state.directory.read();
        if (!entry) {
          await state.directory.close().catch(() => {});
          state.directory = null;
          INDEX_SCAN_STATES.delete(key);
          complete = true;
          break;
        }
        scanned += 1;
        if (!entry.isFile()) continue;
        if (ASYNC_PENDING_PATTERN.test(entry.name)) {
          await unlink(join(this.dir, entry.name));
          continue;
        }
        const ref = parseRef(entry.name);
        if (ref) refs.push(ref);
      }
    } catch (err) {
      await state.directory?.close().catch(() => {});
      state.directory = null;
      INDEX_SCAN_STATES.delete(key);
      throw err;
    }

    try {
      const insert = db.prepare(
        `INSERT INTO transcript_refs (file_name, run_id, attempt, finished_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(file_name) DO NOTHING`,
      );
      db.transaction((batch: readonly CognitionTranscriptRef[]) => {
        for (const ref of batch) {
          insert.run(ref.fileName, ref.runId, ref.attempt, ref.finishedAt);
        }
      })(refs);
      if (complete) {
        db.prepare(
          `INSERT INTO transcript_index_meta (key, value) VALUES ('scan-complete', '1')
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        ).run();
      }
      return complete;
    } catch (err) {
      // Directory iteration is stateful. If a transaction fails after reads
      // advanced the handle, restart discovery from the beginning so those
      // entries are retried; the successful earlier upserts are idempotent.
      await state.directory?.close().catch(() => {});
      state.directory = null;
      INDEX_SCAN_STATES.delete(key);
      throw err;
    }
  }

  private readDir(): string[] {
    try {
      return readdirSync(this.dir);
    } catch {
      // Directory not created yet — no transcripts.
      return [];
    }
  }
}

function parseTranscript(serialized: string): CognitionRunTranscript {
  try {
    return JSON.parse(serialized) as CognitionRunTranscript;
  } catch {
    throw new Error("The stored background transcript is invalid.");
  }
}
