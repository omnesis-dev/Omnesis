// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Gateway-boot wiring for the omnesis-notes source. Owns the side-effects:
 *   - Seeds the source's display identity (`sync_state.icon/label/…`) in
 *     the background (idempotent; capture never depends on it).
 *   - Reconciles the ledger and the day-doc projections in the
 *     background (crash recovery; see the comment on the pass below).
 *   - Builds a `NotesDayUpserter` bound to the live writeGate + read
 *     handle + document-ingest/delete paths, and exposes the capture/
 *     edit/remove/list runtime the HTTP routes drive.
 *
 * The boot caller hands in everything from outside (writeGate, read
 * handle, the `DocumentService.ingest`/`deleteByIds` bound functions).
 * This module owns no shared globals — every dependency is explicit so
 * tests can swap any piece in isolation.
 */

import { randomUUID } from "node:crypto";

import { createLogger } from "@omnesis/core";

import { reconcileShareLinks } from "../../shares/containment.js";
import { dayAttachments } from "../../shares/storage.js";
import { resolveMcpNoteId } from "./capture-id.js";
import { dayKeyFor } from "./day.js";
import { NotesDayUpserter, type NotesDayUpserterDeps } from "./upsert.js";
import {
  seedOmnesisNotesSourceMeta,
  OMNESIS_NOTES_PROVIDER_ID,
  OMNESIS_NOTES_SOURCE_ID,
} from "./source-meta.js";
import {
  getNoteEntry,
  listNoteEntriesForDay,
  listNoteEntriesHistory,
  listBrowserPageNotes,
  type BrowserPageNote,
  type BrowserNoteEditInput,
  type BrowserNoteEditResult,
  type NoteEntry,
  type NotePageContext,
  type BrowserNoteAuthority,
  type NoteHistoryCursor,
  type NoteHistoryPage,
} from "./storage.js";
import type Database from "better-sqlite3";
import type { McpToolInvocationAuditInput } from "../../access/types.js";
import type { DocumentInput, NoteCaptureContext } from "@omnesis/types";
import type { WriteGate } from "../../write-gate.js";

const log = createLogger("gateway:omnesis-notes");

export interface OmnesisNotesBootDeps {
  onRemove?: (id: string) => void;
  writeGate: WriteGate;
  /** Read-side SQLite handle for entry lookups + day listings. */
  readDb: Database.Database;
  /**
   * Document write path — `DocumentService.ingest` in production, so
   * the day-doc upsert emits `document.upserted` (the briefs waker's
   * signal) and wakes the indexer.
   */
  ingest: (docs: DocumentInput[]) => Promise<unknown>;
  /**
   * Document delete path — `DocumentService.deleteByIds` in production,
   * so dropping a day document (its last entry removed) also cascades
   * into `index.db` and runs the annotation / temporal-annotation privacy
   * cascades. The direct WriteGate path would skip all three.
   */
  deleteByIds: (providerId: string, sourceId: string, externalIds: string[]) => Promise<unknown>;
  /** Live opt-in gate for source-owned authored vocabulary evidence. */
  isTranscriptionVocabularyEnabled?: () => boolean;
  /**
   * The owner's note agent switch, read live at capture: an owner's note
   * captured while it is off is never read. Omitted ⇒ captures are unstamped.
   */
  isNoteAgentEnabled?: () => boolean;
  /** Optional override of the debounce window. Tests pass 0. */
  debounceMs?: number;
  /** Optional scheduler override for unit tests with fake timers. */
  scheduler?: NotesDayUpserterDeps["scheduler"];
}

/** Input to `capture` — one quick-capture note addressed to the assistant. */
export interface CaptureNoteInput {
  page?: NotePageContext;
  browserAuthority?: BrowserNoteAuthority;
  captureContext?: NoteCaptureContext;
  /**
   * Client-supplied idempotency key (UUID). When a capture with this id
   * already exists, `capture` returns the stored entry unchanged
   * instead of appending a duplicate — retry-safe for clients whose
   * first attempt timed out after the gateway committed.
   */
  id?: string;
  text: string;
  /** ISO-8601 capture instant; defaults to now. */
  capturedAt?: string;
  /** IANA zone and observed UTC offset snapshotted with `capturedAt`. */
  capturedTimeZoneId?: string;
  capturedUtcOffsetSeconds?: number;
  /** Capture surface slug (e.g. "cli", "portal", "ios-app", "ios-siri"). */
  surface?: string;
  deviceId?: string;
  /** WGS-84 capture location; attached best-effort by the device. */
  latitude?: number;
  longitude?: number;
  /** Device-side reverse-geocoded place name (e.g. "Paris"). */
  placeName?: string;
  /** The capturing principal is the owner's own client; see `NoteEntry.fromOwner`. */
  fromOwner?: boolean;
  /** The task the note is about; see `NoteEntry.taskId`. */
  taskId?: string;
  /**
   * Leave the day document as it is for now; the caller calls `project(day)`
   * once whatever must accompany the note (a voice note's queued recording)
   * is in place, so readers never see the day without it.
   */
  deferProjection?: boolean;
}

export interface OmnesisNotesRuntime {
  /** Append one note to the ledger and schedule its day's re-render. */
  capture(input: CaptureNoteInput, audit?: McpToolInvocationAuditInput): Promise<NoteEntry>;
  /** Replace an entry's text; null when the id is unknown. */
  edit(id: string, text: string, owner?: boolean): Promise<NoteEntry | null>;
  editBrowser(input: BrowserNoteEditInput): Promise<BrowserNoteEditResult>;
  listBrowser(deviceId: BrowserNoteAuthority["deviceId"], url: string): BrowserPageNote[];
  /**
   * Write a voice note's gateway transcript over its text, only while the
   * text still reads `expected`: an edit the user made in the meantime wins.
   * Stamps `transcribedAt`, so the change never reads as an edit. `changed`
   * when the text no longer matches, `missing` when the entry is gone.
   */
  applyTranscript(
    id: string,
    expected: string,
    text: string,
  ): Promise<"replaced" | "changed" | "missing">;
  /**
   * Hard-delete an entry (false when the id is unknown). The day's
   * re-render drops the projected document when the day is now empty.
   */
  remove(id: string): Promise<boolean>;
  /** Entries for one day (default: today, gateway-local). */
  listDay(day?: string): NoteEntry[];
  /**
   * Newest-first cross-day history page for the Tell Omnesis manager.
   * `beforeDay` seeds the first page at that day (or the nearest older
   * notes when the day is empty); `cursor` continues a feed. Bounded to
   * `limit`; see `listNoteEntriesHistory` for the stability contract.
   */
  listHistory(options: {
    limit: number;
    cursor?: NoteHistoryCursor | null;
    beforeDay?: string | null;
  }): NoteHistoryPage;
  /**
   * Flush every pending debounce timer and await every in-flight
   * upsert. Call before `dispose()` so a capture that landed within the
   * debounce window before SIGTERM still lands as a corpus document.
   */
  flushAll(): Promise<void>;
  /** Re-render a day's document; see `CaptureNoteInput.deferProjection`. */
  project(day: string): void;
  /** Tear-down on gateway shutdown. Drops timers; does NOT flush. */
  dispose(): void;
}

/**
 * Set everything up. Returns the runtime the HTTP routes drive and the
 * gateway keeps alive; the boot caller is responsible for calling
 * `flushAll()` + `dispose()` on shutdown. Synchronous — the source-meta
 * seed and the ledger/projection reconciliation both run in the
 * background (idempotent; a failed or slow pass must not block or fail
 * capture).
 */
export function bootOmnesisNotes(deps: OmnesisNotesBootDeps): OmnesisNotesRuntime {
  // Never rejects — the catch converts a failed seed into a warn log so
  // `flushAll` can await it unconditionally.
  const seeded = seedOmnesisNotesSourceMeta(deps.writeGate).catch((err) =>
    log.warn(`source-meta seed threw: ${(err as Error).message ?? err}`),
  );

  const upserter = new NotesDayUpserter({
    attachments: (day) => dayAttachments(deps.readDb, day),
    listEntries: (day) => listNoteEntriesForDay(deps.readDb, day),
    ingest: async (docs) => {
      await deps.ingest(docs);
      for (const doc of docs)
        await reconcileShareLinks(deps.readDb, deps.writeGate, doc.externalId);
    },
    deleteDayDoc: async (day) => {
      await deps.deleteByIds(OMNESIS_NOTES_PROVIDER_ID, OMNESIS_NOTES_SOURCE_ID, [day]);
    },
    isTranscriptionVocabularyEnabled: deps.isTranscriptionVocabularyEnabled,
    debounceMs: deps.debounceMs,
    scheduler: deps.scheduler,
  });

  // Boot reconciliation: a crash inside the debounce window (or a
  // capture racing shutdown) can strand a ledger row without a
  // projected day document, and a crashed delete-last-entry can strand
  // a stale day doc whose ledger rows are gone. Enqueue both directions
  // through the debounced upserter to converge them — its zero-entries
  // path deletes stale docs; re-projecting an already-current day is a
  // no-op upsert, so the pass is idempotent. Never rejects (warn log),
  // so `flushAll` can await it unconditionally.
  const reconciled = Promise.resolve()
    .then(() => {
      for (const day of daysToReconcile(
        deps.readDb,
        deps.isTranscriptionVocabularyEnabled?.() === true,
      ))
        upserter.enqueue(day);
      return reconcileShareLinks(deps.readDb, deps.writeGate);
    })
    .catch((err) => log.warn(`boot reconciliation threw: ${(err as Error).message ?? err}`));

  return {
    capture: async (input, audit) => {
      const text = input.text.trim();
      if (text.length === 0) {
        throw new Error("note text must not be empty");
      }
      // Canonicalize to UTC ISO (the schema already guarantees the
      // input parses) so every stored instant is lexically sortable.
      const receivedAt = new Date().toISOString();
      const fromOwner = input.fromOwner === true && !audit && !input.browserAuthority;
      const capturedAt = new Date(input.capturedAt ?? receivedAt).toISOString();
      const entry: NoteEntry = {
        ...(input.page ? { page: input.page } : {}),
        ...(input.captureContext ? { captureContext: input.captureContext } : {}),
        id: input.id
          ? audit
            ? resolveMcpNoteId(deps.readDb, audit.principalId, input.id)
            : input.id
          : randomUUID(),
        day: dayKeyFor(capturedAt, input.capturedUtcOffsetSeconds),
        capturedAt,
        updatedAt: capturedAt,
        capturedTimeZoneId: input.capturedTimeZoneId ?? null,
        capturedUtcOffsetSeconds: input.capturedUtcOffsetSeconds ?? null,
        receivedAt,
        text,
        surface: input.surface ?? null,
        deviceId: input.deviceId ?? null,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
        placeName: input.placeName ?? null,
        ...(fromOwner ? { fromOwner: true } : {}),
        ...(fromOwner && deps.isNoteAgentEnabled?.() === false ? { noteAgentOff: true } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
      };
      // INSERT OR IGNORE under the hood: a false result means this id
      // was already captured (client retry) — return the stored entry
      // untouched and skip the re-render.
      const inserted = await deps.writeGate.appendNoteEntry(entry, audit, input.browserAuthority);
      if (!inserted) {
        const existing = getNoteEntry(deps.readDb, entry.id);
        if (existing) return existing;
        // The writer reported a duplicate but its first committed row is
        // not visible on this read handle yet. Never return this retry's
        // freshly stamped `receivedAt` as if it were the stored value;
        // surface a transient 500 so the idempotent client can retry once
        // read-side WAL visibility catches up.
        throw new Error(`captured note ${entry.id} is not visible yet; retry`);
      }
      if (!input.deferProjection) upserter.enqueue(entry.day);
      log.info(`Captured note ${entry.id} for ${entry.day} (${text.length} chars)`);
      return entry;
    },
    edit: async (id, text, owner = false) => {
      const existing = getNoteEntry(deps.readDb, id);
      if (!existing) return null;
      const trimmed = text.trim();
      if (trimmed.length === 0) {
        throw new Error("note text must not be empty");
      }
      const now = new Date().toISOString();
      // The row can vanish between the read above and this write (a
      // concurrent delete) — a false result is the same 404 as unknown.
      const updated = await deps.writeGate.updateNoteEntry(id, trimmed, now, {
        owner,
        enabled: deps.isNoteAgentEnabled?.() !== false,
      });
      if (!updated) return null;
      upserter.enqueue(existing.day);
      return getNoteEntry(deps.readDb, id);
    },
    editBrowser: async (input) => {
      const result = await deps.writeGate.updateBrowserNoteEntry(input);
      if (result.outcome === "updated") upserter.enqueue(result.entry.day);
      return result;
    },
    listBrowser: (deviceId, url) => listBrowserPageNotes(deps.readDb, deviceId, url),
    applyTranscript: async (id, expected, text) => {
      const trimmed = text.trim();
      if (trimmed.length === 0) {
        throw new Error("note text must not be empty");
      }
      const result = await deps.writeGate.applyNoteEntryTranscript(
        id,
        expected,
        trimmed,
        new Date().toISOString(),
      );
      if (result.outcome === "replaced") upserter.enqueue(result.day);
      return result.outcome;
    },
    remove: async (id) => {
      const { deleted, day } = await deps.writeGate.deleteNoteEntry(id);
      if (!deleted || day === null) return false;
      deps.onRemove?.(id);
      upserter.enqueue(day);
      return true;
    },
    project: (day) => upserter.enqueue(day),
    listDay: (day) =>
      listNoteEntriesForDay(deps.readDb, day ?? dayKeyFor(new Date().toISOString())),
    listHistory: (options) =>
      listNoteEntriesHistory(deps.readDb, options.limit, options.cursor, options.beforeDay),
    // Quiesce ALL background work: the boot-time seed and reconciliation
    // too, so a caller that flushes before closing its DB handle can't
    // race a straggling write.
    flushAll: async () => {
      await seeded;
      await reconciled;
      await upserter.flushAll();
    },
    dispose: () => upserter.dispose(),
  };
}

/**
 * Days whose ledger and projection disagree: ledger days with no
 * projected document, projected documents whose ledger days are empty,
 * and projections missing the entry boundaries used for indexing.
 * Each converges through one `runUpsert` per day.
 */
function daysToReconcile(db: Database.Database, vocabularyEnabled = false): string[] {
  const unprojected = db
    .prepare<[string, string], { day: string }>(
      `SELECT DISTINCT day FROM note_entries
       WHERE day NOT IN (
         SELECT external_id FROM documents WHERE provider_id = ? AND source_id = ?
       )`,
    )
    .all(OMNESIS_NOTES_PROVIDER_ID, OMNESIS_NOTES_SOURCE_ID);
  const stale = db
    .prepare<[string, string], { day: string }>(
      `SELECT external_id AS day FROM documents
       WHERE provider_id = ? AND source_id = ?
         AND external_id NOT LIKE '%/att/%' AND external_id NOT IN (SELECT DISTINCT day FROM note_entries)`,
    )
    .all(OMNESIS_NOTES_PROVIDER_ID, OMNESIS_NOTES_SOURCE_ID);
  // Persist explicit entry boundaries through the acknowledged projection path.
  // The boundary-aware content hash makes the indexer refresh these documents;
  // failed writes remain eligible at the next boot.
  const unbounded = db
    .prepare<[string, string], { day: string }>(
      `SELECT external_id AS day FROM documents
       WHERE provider_id = ? AND source_id = ?
         AND external_id NOT LIKE '%/att/%' AND json_extract(metadata, '$.extra.chunkBoundaries') IS NULL`,
    )
    .all(OMNESIS_NOTES_PROVIDER_ID, OMNESIS_NOTES_SOURCE_ID);
  // Source-owned metadata-only enrollment: old day projections had no safe
  // written-text view. Persist it once through the normal acknowledged write
  // path; failed writes remain eligible at the next boot. Enabling mid-run
  // updates newly changed days immediately and historical days at next boot.
  const unmarked = vocabularyEnabled
    ? db
        .prepare<[string, string], { day: string }>(
          `SELECT external_id AS day FROM documents
         WHERE provider_id = ? AND source_id = ?
           AND external_id NOT LIKE '%/att/%' AND json_extract(metadata, '$.vocabularyText') IS NULL`,
        )
        .all(OMNESIS_NOTES_PROVIDER_ID, OMNESIS_NOTES_SOURCE_ID)
    : [];
  return [...new Set([...unprojected, ...stale, ...unbounded, ...unmarked].map((row) => row.day))];
}
