// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import EncryptedDatabase from "better-sqlite3-multiple-ciphers";
import {
  createLogger,
  toErrorMessage,
  normalizePhone,
  assertNever,
  readStorageKeySync,
  readStorageKey,
  ownedProcessCleanupReceipt,
  storageEncryptionRequired,
  storageKeyHex,
  AUDIO_UNREADABLE,
  TRANSCRIBER_UNAVAILABLE,
} from "@omnesis/core";
import {
  bestContactName,
  buildContactIndex,
  contactsForJid,
  usableName,
} from "./contact-identity.js";
import type { LocalStoreProbeResult } from "@omnesis/source-sdk";
import type {
  StoredMessage,
  StoredChat,
  StoredContact,
  HistorySyncState,
  ChatKind,
  MediaState,
  MediaOutcome,
} from "./types.js";

type Db = Database.Database;

const log = createLogger("whatsapp:store");
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "utf8");

/** Schema version stamped in `meta.user_version`. Bump when the schema changes. */
const SCHEMA_VERSION = 1;

/** Written-only evidence replaces the earlier projection that included ASR. */
const SELF_AUTHORED_TEXT_NORMALIZATION_VERSION = "2";

/**
 * The version of how a transcribed voice note renders in its day. An archive
 * whose days were published under an earlier one publishes the days holding a
 * transcript again, once.
 */
const TRANSCRIPT_RENDER_VERSION = "1";

/** Default number of dirty day-chats drained per `sync()` page (bounds memory + HTTP body). */
const DEFAULT_DRAIN_LIMIT = 200;

/**
 * Default backoff (seconds) between media re-download attempts, indexed by
 * attempt number: 20s, 1m, 5m, 30m, 2h, 6h, then 12h for every later attempt.
 * The short first step catches a CDN-propagation blip on fresh media; the long
 * tail trades quick recovery from a brief outage (phone momentarily asleep,
 * transcriber restarting) against not hammering the WhatsApp media-retry path.
 * Overridable per store (see {@link MessageStoreOptions}) so tests don't sleep
 * and operators can retune without a code change.
 */
const DEFAULT_MEDIA_RETRY_BACKOFF_SEC = [20, 60, 300, 1800, 7200, 21_600, 43_200];

/**
 * Default cap on transient media-download attempts before a message is marked
 * terminally `unavailable`. With the default backoff this spans ~3 days, after
 * which further retries are vanishingly likely to succeed (the CDN blob is gone
 * and no device re-uploaded it) and would only churn re-emits.
 */
const DEFAULT_MEDIA_MAX_ATTEMPTS = 12;

/**
 * When pending media is overdue (a retry just fired and the woken sync hasn't
 * updated `media_next_attempt` yet, or more days are due than one sweep drains),
 * re-check on this cadence rather than spinning. Long enough for a woken sync to
 * run, short enough to drain a backlog promptly.
 */
const MEDIA_RETRY_OVERDUE_RECHECK_MS = 60_000;
/** Floor on a future retry-wake delay (avoids sub-second churn). */
const MEDIA_RETRY_MIN_DELAY_MS = 1_000;
/** Ceiling — `setTimeout` clamps past the 32-bit range and would fire immediately. */
const MEDIA_RETRY_MAX_DELAY_MS = 2_147_483_000;

/** Tunables for the media-download retry policy. */
export interface MediaRetryPolicy {
  /** Backoff schedule in seconds, indexed by (attempt − 1); the last entry repeats. */
  backoffSec: number[];
  /** Transient-failure attempts after which a message becomes `unavailable`. */
  maxAttempts: number;
}

export interface MessageStoreOptions {
  retryPolicy?: Partial<MediaRetryPolicy>;
  /**
   * Whether to run the self-scheduling timer that wakes a sync when a media
   * retry comes due (so backoff fires on its own clock instead of waiting for
   * the next sync poll). Defaults to true; tests disable it for determinism.
   */
  mediaRetryWake?: boolean;
}

/**
 * Seconds to wait before the next media-download attempt, given the (post-
 * increment) attempt count, or `null` once `maxAttempts` is reached — the caller
 * then marks the message terminally `unavailable`. Pure so it can be unit-tested
 * directly and reused by the store.
 */
export function computeMediaRetryDelaySec(
  attempts: number,
  policy: MediaRetryPolicy,
): number | null {
  if (attempts >= policy.maxAttempts) return null;
  const idx = Math.min(Math.max(attempts - 1, 0), policy.backoffSec.length - 1);
  return policy.backoffSec[idx];
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Message types whose media the collector can download + process. A video is
 * enrolled like the others and waits until the source reads videos.
 */
const PROCESSABLE_MEDIA_TYPES = new Set(["audio", "image", "document", "video"]);

// Shared by the retry sweep and wake timer; filter before either query's LIMIT/MIN.
// Invalid stored JSON has the same empty-media fallback as rowToMessage().
const MEDIA_RETRY_ELIGIBILITY = `
  media_state = 'pending' AND media_next_attempt IS NOT NULL AND deleted = 0
  AND (@minTimestamp IS NULL OR ts >= @minTimestamp)
  AND (
    (@voiceNotes = 1 AND type = 'audio'
      AND json_extract(CASE WHEN json_valid(media_json) THEN media_json ELSE '{}' END, '$.isVoiceNote') = 1)
    OR ((@attachments = 1 AND type IN ('image', 'document') OR @videos = 1 AND type = 'video')
      AND COALESCE(json_extract(CASE WHEN json_valid(media_json) THEN media_json ELSE '{}' END, '$.mimetype'), '') != '')
  )`;

/**
 * Whether a message carries media we can actually fetch: a processable type
 * plus the decryption key and a CDN locator (mirrors `getMediaDownloader`'s own
 * guard). Media with no keys can never be decrypted, so it's not enrolled in
 * the retry lifecycle — it renders as a plain placeholder forever.
 */
export function isDownloadableMedia(m: StoredMessage): boolean {
  return (
    PROCESSABLE_MEDIA_TYPES.has(m.type) &&
    !!m.media?.mediaKey &&
    (!!m.media.url || !!m.media.directPath)
  );
}

/**
 * SQL: whether a row holds no content, as when a message could not be decrypted
 * on arrival. Another copy of the same message may hold what it lacks.
 */
const CONTENTLESS = (table: string): string =>
  `(${table}.type IN ('system', 'unknown') AND ${table}.text = '')`;

/** The same test on a row already read. */
function isContentless(row: MessageRow): boolean {
  return (row.type === "system" || row.type === "unknown") && row.text === "";
}

/** UTC `YYYY-MM-DD` for a unix-seconds timestamp (matches SQLite `strftime(... 'unixepoch')`). */
function messageDate(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString().split("T")[0];
}

/** Ids looked up per statement by `locateMessages`, under SQLite's bound-parameter limit. */
const LOCATE_CHUNK = 500;

/** Where a walk over archived messages stands. */
export interface ArchivedPosition {
  chatJid: string;
  /** Unix seconds. */
  timestamp: number;
  id: string;
}

/** Where one message sits in the archive. See `MessageStore.locateMessages`. */
export interface MessageLocation {
  /** UTC `YYYY-MM-DD` of the day document that renders the message. */
  date: string;
  /** Unix seconds. */
  timestamp: number;
  fromMe: boolean;
  /** The id the message is filed under, when it is not the chat id asked about. */
  chatJid?: string;
}

/** Parse a stored JID list, treating a torn or foreign value as no list. */
function storedJidList(json: string | null): string[] | undefined {
  if (!json) return undefined;
  const parsed = safeJsonParse<unknown>(json, undefined);
  if (!Array.isArray(parsed)) return undefined;
  const jids = parsed.filter((jid): jid is string => typeof jid === "string");
  return jids.length > 0 ? jids : undefined;
}

/** The surviving messages of a chat within a `dayRange`. */
const SELECT_DAY = `SELECT * FROM messages
  WHERE chat_jid = ? AND ts >= ? AND ts < ? AND deleted = 0 ORDER BY ts ASC`;

/** Half-open unix-seconds range [start, end) covering a UTC `YYYY-MM-DD`. */
function dayRange(date: string): [number, number] {
  const start = Math.floor(Date.parse(`${date}T00:00:00.000Z`) / 1000);
  return [start, start + 86_400];
}

/**
 * Parse a stored JSON cell, tolerating a torn/corrupt value (possible after a
 * crash under WAL+synchronous=NORMAL) by returning the fallback rather than
 * throwing out of the constructor — a single bad cell must not block startup.
 */
function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    log.warn("Discarding a corrupt JSON cell in store.db");
    return fallback;
  }
}

function openStoreDatabase(path: string, key: Buffer | null): Db {
  if (key && sqliteFileLooksPlaintext(path)) migratePlaintextStore(path, key);
  // SQLite may delete a rejected WAL when a writable handle closes. Validate
  // existing bytes read-only first so corruption quarantine retains sidecars.
  if (existsSync(path)) {
    const probe = (key
      ? new EncryptedDatabase(path, { readonly: true })
      : new Database(path, { readonly: true })) as unknown as Db;
    try {
      if (key) keyStoreDatabase(probe, key);
      probe.prepare("SELECT count(*) FROM sqlite_master").get();
    } catch (error) {
      closeFailedDatabase(probe, error);
    }
    probe.close();
  }
  if (!key) return new Database(path);
  const db = new EncryptedDatabase(path) as unknown as Db;
  try {
    keyStoreDatabase(db, key);
  } catch (error) {
    closeFailedDatabase(db, error);
  }
  return db;
}

/** A failed open owns its new handle until it closes, including before quarantine. */
function closeFailedDatabase(db: Db, error: unknown): never {
  const failures: unknown[] = [error];
  try {
    db.close();
  } catch (cleanup) {
    failures.push(cleanup);
  }
  if (failures.length > 1)
    throw new AggregateError(
      failures,
      "Failed database initialization could not close its handle",
      { cause: error },
    );
  throw error;
}

function keyStoreDatabase(db: Db, key: Buffer): void {
  db.pragma("cipher='sqlcipher'");
  db.pragma("legacy=4");
  db.pragma(`key='${storageKeyHex(key)}'`);
}

/**
 * Encrypt the archive by rekeying a staging copy and swapping it in, never by
 * rewriting `store.db` where it lies.
 *
 * `PRAGMA rekey` commits the header page last, so for most of an in-place
 * rekey an interrupted file still reads as plaintext and SQLite rolls it back
 * from the hot journal on the next open. The exception is the commit itself:
 * between the header being written encrypted and the journal being unlinked,
 * the file is an encrypted header over a rollback journal that the keyed pager
 * cannot replay, and every subsequent open fails "file is not a database" —
 * which {@link MessageStore.open} answers by quarantining the archive and
 * bootstrapping an empty one. Rekeying a copy and swapping it with `rename`
 * removes that window: the plaintext original is untouched until one atomic
 * syscall replaces it, so an interruption leaves either the whole archive or
 * the whole encrypted archive and never something in between.
 */
function migratePlaintextStore(path: string, key: Buffer): void {
  const staging = `${path}.rekey`;
  try {
    const plain = new Database(path);
    try {
      plain.pragma("busy_timeout = 30000");
      const checkpoint = plain.pragma("wal_checkpoint(TRUNCATE)") as { busy: number }[];
      if (checkpoint.some((row) => row.busy !== 0))
        throw new Error("Archive WAL checkpoint is busy");
      if (plain.pragma("journal_mode = DELETE", { simple: true }) !== "delete")
        throw new Error("Archive journal is busy");
    } finally {
      plain.close();
    }
    clearStagingRekey(staging);
    copyFileSync(path, staging);
    const db = new EncryptedDatabase(staging);
    try {
      db.pragma("cipher='sqlcipher'");
      db.pragma("legacy=4");
      db.pragma(`rekey='${storageKeyHex(key)}'`);
    } finally {
      db.close();
    }
    // Publication failures are operational migration failures, never evidence
    // that the valid active archive should be quarantined or replaced empty.
    renameSync(staging, path);
    rmSync(`${path}-wal`, { force: true });
    rmSync(`${path}-shm`, { force: true });
  } catch (err) {
    try {
      clearStagingRekey(staging);
    } catch {
      /* A later retry removes owned staging. */
    }
    throw new StoreRekeyFailure(toErrorMessage(err), err);
  }
}

/** A migration that failed after the archive was read intact. */
class StoreRekeyFailure extends Error {
  constructor(detail: string, cause?: unknown) {
    super(`WhatsApp store encryption failed; the archive was preserved: ${detail}`, { cause });
    this.name = "StoreRekeyFailure";
  }
}

/** Remove a staging rekey file and any journal SQLite left beside it. */
function clearStagingRekey(staging: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    rmSync(`${staging}${suffix}`, { force: true });
  }
}

/**
 * Inspect the archive under `dir` for the host's health check without
 * opening it for use: what is on disk, and whether this host's key opens it.
 * The archive itself is never migrated, repaired or written; SQLite may
 * leave its WAL side files beside a WAL-mode archive, as any reader does.
 * A store that does not exist yet is simply absent.
 */
export async function inspectMessageStore(
  dir: string,
  signal?: AbortSignal,
): Promise<LocalStoreProbeResult> {
  signal?.throwIfAborted();
  const label = "WhatsApp message archive";
  const keyName = "whatsapp-store";
  const path = join(dir, "store.db");
  if (!existsSync(path) || statSync(path).size === 0) return { keyName, label, state: "absent" };
  if (sqliteFileLooksPlaintext(path)) return { keyName, label, state: "plaintext" };
  const configDir = dirname(dirname(dir));
  let key: Buffer | null;
  try {
    key = await readStorageKey(keyName, { configDir });
  } catch (error) {
    if (ownedProcessCleanupReceipt(error)) throw error;
    signal?.throwIfAborted();
    return { keyName, label, state: "locked", detail: "Its key could not be read." };
  }
  if (!key) {
    signal?.throwIfAborted();
    return { keyName, label, state: "locked", detail: "No wrapped key exists for it." };
  }
  try {
    signal?.throwIfAborted();
    const db = new EncryptedDatabase(path, { readonly: true }) as unknown as Db;
    try {
      keyStoreDatabase(db, key);
      db.prepare("SELECT count(*) FROM sqlite_master").get();
    } finally {
      db.close();
    }
    return { keyName, label, state: "encrypted" };
  } catch (err) {
    if (signal?.aborted) throw err;
    // SQLite reports a wrong key as "not a database"; anything else is the
    // file being unreadable right now, which is not a verdict on the key.
    return sqliteNotADatabase(err)
      ? { keyName, label, state: "unverifiable", detail: "It did not open with this host's key." }
      : { keyName, label, state: "locked", detail: "It could not be opened for inspection." };
  } finally {
    key.fill(0);
  }
}

/** Operational access/locking failures never justify discarding a valid archive. */
function sqliteCorruption(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return (
    typeof error.code === "string" &&
    (error.code === "SQLITE_NOTADB" ||
      error.code === "SQLITE_CORRUPT" ||
      error.code.startsWith("SQLITE_CORRUPT_"))
  );
}

function sqliteNotADatabase(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "SQLITE_NOTADB"
  );
}

function sqliteFileLooksPlaintext(path: string): boolean {
  if (!existsSync(path)) return false;
  const st = statSync(path);
  if (!st.isFile() || st.size < SQLITE_HEADER.length) return false;
  const header = Buffer.alloc(SQLITE_HEADER.length);
  const fd = openSync(path, "r");
  try {
    return (
      readSync(fd, header, 0, header.length, 0) === header.length && header.equals(SQLITE_HEADER)
    );
  } finally {
    closeSync(fd);
  }
}

/**
 * Derive (bareLid, normalizedPhone) from a Baileys-style contact record.
 * Returns null when the contact doesn't carry both a lid and a phoneNumber.
 *
 * `Contact.phoneNumber` is in JID form (`447700000000@s.whatsapp.net`);
 * `Contact.lid` is in LID form (`64171878182992@lid`). Either field can
 * also arrive as a bare value, so accept both shapes.
 */
function deriveLidMapping(contact: StoredContact): [string, string] | null {
  if (!contact.lid || !contact.phoneNumber) return null;
  const lidUser = contact.lid.split("@")[0];
  const phoneDigits = contact.phoneNumber.split("@")[0];
  if (!lidUser || !phoneDigits) return null;
  const normalized = normalizePhone(phoneDigits.startsWith("+") ? phoneDigits : `+${phoneDigits}`);
  if (!normalized) return null;
  return [lidUser, normalized];
}

/**
 * What decides how a contact is shown in a chat: the name Omnesis would pick
 * for them and the identities that link that name to a chat. Raw field churn
 * that changes none of these (a new push name under a saved name, say)
 * leaves the key unchanged.
 */
function presentationKey(contact: StoredContact | undefined): string {
  if (!contact) return "";
  return JSON.stringify([
    bestContactName([contact]) ?? "",
    contact.lid ?? "",
    contact.phoneNumber ?? "",
  ]);
}

/**
 * Reduce a Baileys LID JID to its bare user part (no `@lid` / `:device`).
 * Accepts both `"229969796026444@lid"` and `"229969796026444:0@lid"`.
 */
function bareLid(lid: string): string {
  return lid.split("@")[0].split(":")[0];
}

/**
 * Normalize a Baileys phone value to E.164. The lid-mapping surfaces return
 * the PN as a device-suffixed JID (`"447700900123:0@s.whatsapp.net"`); the
 * `lidPnMappings`/`lid-mapping.update` events use the same shape. Strip the
 * `:device` and `@server` parts before parsing — otherwise the digits never
 * parse and the mapping is silently dropped (the most common failure mode).
 */
function pnToE164(pn: string): string | null {
  const digits = pn.split("@")[0].split(":")[0];
  if (!digits) return null;
  return normalizePhone(digits.startsWith("+") ? digits : `+${digits}`);
}

/** Legacy JSON-blob shape, read once during migration then deleted. */
interface LegacyPersistedState {
  messages: Record<string, Record<string, StoredMessage>>;
  chats: Record<string, StoredChat>;
  contacts: Record<string, StoredContact>;
  historySyncComplete: boolean;
}

/** What `mediaHealthStats` reports: media by lifecycle state, voice notes apart. */
export interface MediaHealthStats {
  /** `unreadable` voice notes are given up on and not counted under `unavailable`. */
  voiceNotes: {
    pending: number;
    transcriberUnavailable: number;
    unavailable: number;
    unreadable: number;
  };
  attachments: { pending: number; unavailable: number };
}

interface MessageRow {
  chat_jid: string;
  address_jid: string | null;
  id: string;
  sender_jid: string;
  sender_name: string;
  from_me: number;
  ts: number;
  type: string;
  text: string;
  media_json: string | null;
  reaction_emoji: string | null;
  reaction_target_id: string | null;
  quoted_text: string | null;
  quoted_sender: string | null;
  quoted_id: string | null;
  mentioned_json: string | null;
  edited: number;
  deleted: number;
  transcript: string | null;
  media_state: string | null;
  media_next_attempt: number | null;
  media_last_error: string | null;
}

/**
 * Durable, per-account ground truth for WhatsApp messages, backed by a
 * `better-sqlite3` database at `<account-dir>/store.db` (WAL).
 *
 * Unlike a transient buffer, messages are **never
 * garbage-collected** — the store is the local archive WhatsApp history is
 * rendered from, and the merge target a one-time backup import writes into.
 * Because a day always re-renders from the complete archive,
 * day-document content is monotonic and never shrinks on buffer rollover, which
 * is what closes the link-loss bug. The gateway DB is an indexed *view*;
 * this store is the reproducible source. Recovery from a wiped/corrupt store is
 * "re-pair the device + history sync" (the store is intentionally non-portable /
 * not backed up).
 *
 * Memory model: the message archive lives **only on disk** (queried per day in
 * `drain()`); chat / contact / lid-mapping metadata is mirrored in RAM (bounded
 * — one entry per chat / contact / distinct LID).
 *
 * Re-emission to the gateway is **commit-gated**: `drain()` is non-destructive
 * and stamps each drained day with a monotonic `emit_seq` carried in the sync
 * cursor. The engine persists the cursor atomically with the documents, so the
 * next `sync()` proves which days actually landed and only then clears their
 * dirty rows. A failed/rejected POST leaves the cursor un-advanced and the days
 * re-emit (idempotent via gateway content-hash dedup).
 *
 * One person, two chat ids: WhatsApp addresses a one-to-one chat by phone JID or
 * by LID, and may deliver the same message under either (a new link re-sends
 * history under one id that arrived live under the other). A message is stored
 * once, and a day of the conversation sits under one id; see `filedChatJid`.
 * Days already stored keep their id, because day documents, the citations to
 * them and saved filters all name it.
 */
export class MessageStore {
  private db: Db;

  /** Chat metadata mirrored in RAM (durably persisted to the `chats` table). */
  private chats = new Map<string, StoredChat>();
  /** Contact metadata mirrored in RAM (durably persisted to the `contacts` table). */
  private contacts = new Map<string, StoredContact>();
  /** LID → E.164 phone mapping mirrored in RAM (durably persisted to `lid_phone`). */
  private _lidPhoneMap = new Map<string, string>();
  /** LIDs seen mapping to >1 phone — untrusted, never resolved to a phone. */
  private _contestedLids = new Set<string>();
  /** E.164 phone → the LIDs mapped to it. Two LIDs on one phone link nothing. */
  private lidsByPhone = new Map<string, Set<string>>();
  /** E.164 phone → the phone-keyed one-to-one chats known for it. */
  private phoneChatsByPhone = new Map<string, Set<string>>();

  /** Monotonic counter backing `dirty_days.emit_seq`; persisted in `meta`. */
  private emitSeqCounter = 0;
  /** Durable identity of this archive, independent of its filesystem location. */
  readonly storeId: string;

  /** Optional callback fired when new messages arrive / mutate. */
  private changeHandler: (() => void) | null = null;

  /** Account directory (for migration + corrupt-DB quarantine), or null for in-memory. */
  private readonly dir: string | null;

  /** Effective media-download retry policy (defaults + caller overrides). */
  private readonly retryPolicy: MediaRetryPolicy;

  /** Whether the media-retry wake timer is enabled (off in tests). */
  private readonly mediaRetryWakeEnabled: boolean;
  /** Self-rescheduling timer that wakes a sync when a media retry comes due. */
  private mediaRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private mediaRetryScope = {
    voiceNotes: 1,
    attachments: 1,
    videos: 0,
    minTimestamp: null as number | null,
  };

  // ── Prepared statements (lazily created in #prepare after schema setup) ──
  private stmts!: {
    insertMessage: Database.Statement;
    insertMessageIfAbsent: Database.Statement;
    markDeleted: Database.Statement;
    updateText: Database.Statement;
    messageTs: Database.Statement;
    dayHasMessages: Database.Statement;
    chatHasMessages: Database.Statement;
    quotingDays: Database.Statement;
    upsertDirty: Database.Statement;
    markChatDaysDirty: Database.Statement;
    upsertChat: Database.Statement;
    upsertContact: Database.Statement;
    upsertLid: Database.Statement;
    deleteLid: Database.Statement;
    insertContested: Database.Statement;
    setMeta: Database.Statement;
    getMeta: Database.Statement;
  };

  /**
   * @param dir Account directory (e.g. `<config>/whatsapp/+1555…`). When
   *   omitted the store is in-memory (`:memory:`), used by unit tests.
   * @param options Optional overrides (e.g. a fast media-retry policy for tests).
   */
  constructor(dir?: string, options?: MessageStoreOptions) {
    this.dir = dir ?? null;
    const backoffSec = options?.retryPolicy?.backoffSec;
    this.retryPolicy = {
      // Reject an empty override: an empty schedule would index to `undefined`
      // and persist a NaN `media_next_attempt` that wedges a message in pending.
      backoffSec:
        backoffSec && backoffSec.length > 0 ? backoffSec : DEFAULT_MEDIA_RETRY_BACKOFF_SEC,
      maxAttempts: options?.retryPolicy?.maxAttempts ?? DEFAULT_MEDIA_MAX_ATTEMPTS,
    };
    this.mediaRetryWakeEnabled = options?.mediaRetryWake ?? true;
    this.db = this.open();
    this.runSchema(this.db);
    this.prepare();
    this.db
      .prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('store_id', ?)")
      .run(randomUUID());
    this.storeId = this.getMeta("store_id")!;
    this.maybeMigrateFromJson();
    this.loadMetadata();
    this.emitSeqCounter = this.computeEmitSeqHighWater();
    this.mergeStoredSplitDays();
    this.enrollTranscriptRendering();
  }

  /** Open the DB with resilient corrupt-file quarantine. */
  private open(): Db {
    if (!this.dir) return this.configurePragmas(new Database(":memory:"));
    mkdirSync(this.dir, { recursive: true });
    const dbPath = join(this.dir, "store.db");
    const storageKey = this.readStoreEncryptionKey();
    try {
      try {
        return this.configurePragmas(openStoreDatabase(dbPath, storageKey));
      } catch (err) {
        // A migration that failed with the archive intact is not this case:
        // quarantining there would answer a full disk by destroying the very
        // thing that could not be copied. It is raised instead, which is the
        // same posture as a required key being unavailable.
        if (
          err instanceof StoreRekeyFailure ||
          err instanceof AggregateError ||
          !sqliteCorruption(err)
        )
          throw err;
        // Confirmed corrupt file: quarantine and re-bootstrap fresh
        // rather than throwing (which would skip or crash the source). The
        // archive is rebuildable via re-pair, so a clean restart is acceptable.
        log.error(`store.db open failed (${toErrorMessage(err)}); quarantining and starting fresh`);
        try {
          const quarantined = `${dbPath}.corrupt-${Date.now()}`;
          if (existsSync(dbPath)) renameSync(dbPath, quarantined);
          // The sidecars move with the file they belong to. A `-wal` or a
          // `-journal` holds the pages that would roll the quarantined archive
          // back, so deleting them is what turns "set this aside for a human"
          // into "lose it"; leaving them in place is worse still, because they
          // would then be sitting beside the empty database opened next. The
          // `-shm` is a derived index of a WAL that is no longer here, so it
          // goes rather than travelling with it.
          for (const sfx of ["-wal", "-journal"]) {
            if (existsSync(dbPath + sfx)) renameSync(dbPath + sfx, quarantined + sfx);
          }
          rmSync(dbPath + "-shm", { force: true });
        } catch (quarantineErr) {
          log.warn(`Failed to quarantine corrupt store.db: ${toErrorMessage(quarantineErr)}`);
        }
        return this.configurePragmas(openStoreDatabase(dbPath, storageKey));
      }
    } finally {
      storageKey?.fill(0);
    }
  }

  private readStoreEncryptionKey(): Buffer | null {
    if (!this.dir) return null;
    const configDir = dirname(dirname(this.dir));
    const key = readStorageKeySync("whatsapp-store", { configDir });
    if (key) return key;
    if (storageEncryptionRequired(configDir)) {
      throw new Error(
        "WhatsApp store encryption is required, but the whatsapp-store key is unavailable. Unlock the Omnesis keyring or run `omnesis keyring storage-init`.",
      );
    }
    return null;
  }

  private configurePragmas(db: Db): Db {
    try {
      db.pragma("journal_mode = WAL");
      // Provider-internal rebuildable cache: NORMAL is durable enough (the phone
      // is the real ground truth), and far cheaper than FULL for history bursts.
      db.pragma("synchronous = NORMAL");
      db.pragma("busy_timeout = 5000");
      // Force pread() over mmap — same SIGBUS-avoidance rationale as the gateway.
      db.pragma("mmap_size = 0");
      db.pragma("wal_autocheckpoint = 1000");
      return db;
    } catch (error) {
      return closeFailedDatabase(db, error);
    }
  }

  private runSchema(db: Db): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        chat_jid TEXT NOT NULL,
        id TEXT NOT NULL,
        sender_jid TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        from_me INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        type TEXT NOT NULL,
        text TEXT NOT NULL,
        media_json TEXT,
        reaction_emoji TEXT,
        reaction_target_id TEXT,
        quoted_text TEXT,
        quoted_sender TEXT,
        quoted_id TEXT,
        mentioned_json TEXT,
        edited INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0,
        transcript TEXT,
        media_state TEXT,
        media_attempts INTEGER NOT NULL DEFAULT 0,
        media_last_attempt INTEGER,
        media_next_attempt INTEGER,
        media_last_error TEXT,
        address_jid TEXT,
        PRIMARY KEY (chat_jid, id)
      );
      CREATE INDEX IF NOT EXISTS messages_by_chat_ts ON messages(chat_jid, ts);

      CREATE TABLE IF NOT EXISTS dirty_days (
        chat_jid TEXT NOT NULL,
        date TEXT NOT NULL,
        emit_seq INTEGER,
        PRIMARY KEY (chat_jid, date)
      );
      CREATE INDEX IF NOT EXISTS dirty_days_emit_seq ON dirty_days(emit_seq);

      CREATE TABLE IF NOT EXISTS day_parts (
        chat_jid TEXT NOT NULL,
        date TEXT NOT NULL,
        parts INTEGER NOT NULL,
        PRIMARY KEY (chat_jid, date)
      );

      -- The attachment documents of a day, by the message that carried them.
      -- retired_seq is the page that named one for deletion.
      CREATE TABLE IF NOT EXISTS attachment_documents (
        chat_jid TEXT NOT NULL,
        date TEXT NOT NULL,
        message_id TEXT NOT NULL,
        external_id TEXT NOT NULL,
        retired_seq INTEGER,
        PRIMARY KEY (chat_jid, date, message_id, external_id)
      );

      CREATE TABLE IF NOT EXISTS chats (
        jid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        is_group INTEGER NOT NULL,
        kind TEXT,
        parent_community_jid TEXT,
        participants_json TEXT,
        participants_fetched_at INTEGER,
        roster_complete INTEGER
      );

      CREATE TABLE IF NOT EXISTS contacts (
        jid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        push_name TEXT,
        phone_number TEXT,
        lid TEXT,
        verified_name TEXT,
        username TEXT
      );

      CREATE TABLE IF NOT EXISTS lid_phone (
        lid TEXT PRIMARY KEY,
        phone TEXT NOT NULL
      );

      -- LIDs observed mapping to >1 distinct phone. WhatsApp's LID↔phone
      -- mapping is unstable; a contested LID is untrusted — we never derive a
      -- phone for it (mentions stay LID-only), so a bad pairing can't staple a
      -- stranger's phone onto a person downstream.
      CREATE TABLE IF NOT EXISTS lid_contested (
        lid TEXT PRIMARY KEY
      );

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Additive column migrations for stores created before a column existed.
    // ADD COLUMN is a no-op on a fresh DB (the CREATE above already has them).
    const cols = new Set(
      (db.prepare(`PRAGMA table_info(messages)`).all() as { name: string }[]).map((c) => c.name),
    );
    // Voice-note transcripts (speech-to-text).
    if (!cols.has("transcript")) {
      db.exec(`ALTER TABLE messages ADD COLUMN transcript TEXT`);
    }
    // Media download/processing lifecycle (resilient retry — see MediaState).
    const mediaCols: [string, string][] = [
      ["media_state", "TEXT"],
      ["media_attempts", "INTEGER NOT NULL DEFAULT 0"],
      ["media_last_attempt", "INTEGER"],
      ["media_next_attempt", "INTEGER"],
      ["media_last_error", "TEXT"],
    ];
    const addedMediaCols = mediaCols.filter(([name]) => !cols.has(name));
    for (const [name, decl] of addedMediaCols) {
      db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${decl}`);
    }
    if (addedMediaCols.length > 0) {
      // Backfill on first upgrade only. Already-transcribed voice notes become
      // `done`/`empty` so the retry sweep skips them. Everything else (incl.
      // never-transcribed voice notes and all attachments) is intentionally
      // left NULL: NULL keeps the pre-existing opportunistic behavior (retried
      // only when its day re-dirties), so the upgrade does NOT trigger an
      // archive-wide re-download storm. New media arriving after the upgrade is
      // initialized to `pending` and gets the full backoff retry; a resync opts
      // the whole archive back into reprocessing.
      db.exec(`
        UPDATE messages SET media_state = 'done'
          WHERE type = 'audio' AND transcript IS NOT NULL AND transcript != '';
        UPDATE messages SET media_state = 'empty'
          WHERE type = 'audio' AND transcript = '';
      `);
    }

    // What an item declaration needs beyond the rendered text: the quoted
    // message's id, the mentioned JIDs and whether the text was edited; and the
    // id a message was addressed by. Rows stored before these columns existed
    // carry none of them.
    const itemCols: [string, string][] = [
      ["quoted_id", "TEXT"],
      ["mentioned_json", "TEXT"],
      ["edited", "INTEGER NOT NULL DEFAULT 0"],
      // The chat id WhatsApp used, on a message filed under the other one.
      ["address_jid", "TEXT"],
    ];
    for (const [name, decl] of itemCols) {
      if (!cols.has(name)) db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${decl}`);
    }

    const chatCols = new Set(
      (db.prepare(`PRAGMA table_info(chats)`).all() as { name: string }[]).map((c) => c.name),
    );
    // A roster stored before this column existed may have been built from
    // membership events alone, so it stays unconfirmed until the next full
    // roster WhatsApp delivers.
    if (!chatCols.has("roster_complete")) {
      db.exec(`ALTER TABLE chats ADD COLUMN roster_complete INTEGER`);
    }

    // Created here (not in the CREATE block above) because it references the
    // media columns, which on an upgraded DB exist only after the ALTERs run.
    db.exec(
      `CREATE INDEX IF NOT EXISTS messages_media_retry ON messages(media_state, media_next_attempt)`,
    );
    // Finds the replies to a message, so their days re-render when the quoted
    // message arrives or is deleted.
    db.exec(
      `CREATE INDEX IF NOT EXISTS messages_by_quoted ON messages(chat_jid, quoted_id)
         WHERE quoted_id IS NOT NULL`,
    );
  }

  private prepare(): void {
    this.stmts = {
      // `media_state` / `media_next_attempt` are set on INSERT (so new
      // downloadable media starts `pending`, due immediately) but deliberately
      // kept by the DO UPDATE SET clause: a re-delivery / edit of an existing
      // message must NOT reset its media lifecycle (that's owned by
      // `recordMediaOutcome` / `resetMediaForResync`), except when the stored
      // copy had no content to process. Re-sent history is often poorer than
      // what arrived live, so it fills gaps and never blanks a stored field,
      // nor undoes an edit or a deletion.
      insertMessage: this.db.prepare(`
        INSERT INTO messages (chat_jid, id, sender_jid, sender_name, from_me, ts, type, text,
          media_json, reaction_emoji, reaction_target_id, quoted_text, quoted_sender, quoted_id,
          mentioned_json, edited, deleted, media_state, media_next_attempt, address_jid)
        VALUES (@chat_jid, @id, @sender_jid, @sender_name, @from_me, @ts, @type, @text,
          @media_json, @reaction_emoji, @reaction_target_id, @quoted_text, @quoted_sender, @quoted_id,
          @mentioned_json, @edited, @deleted, @media_state, @media_next_attempt, @address_jid)
        ON CONFLICT(chat_jid, id) DO UPDATE SET
          sender_jid = excluded.sender_jid,
          sender_name = COALESCE(NULLIF(excluded.sender_name, ''), messages.sender_name),
          from_me = excluded.from_me, ts = excluded.ts,
          type = CASE WHEN ${CONTENTLESS("excluded")} THEN messages.type ELSE excluded.type END,
          text = CASE WHEN ${CONTENTLESS("excluded")}
            OR (messages.edited = 1 AND excluded.edited = 0)
            THEN messages.text ELSE excluded.text END,
          media_state = CASE WHEN ${CONTENTLESS("messages")}
            THEN excluded.media_state ELSE messages.media_state END,
          media_next_attempt = CASE WHEN ${CONTENTLESS("messages")}
            THEN excluded.media_next_attempt ELSE messages.media_next_attempt END,
          address_jid = CASE WHEN excluded.media_json IS NULL
            THEN messages.address_jid ELSE excluded.address_jid END,
          media_json = COALESCE(excluded.media_json, messages.media_json),
          reaction_emoji = CASE WHEN ${CONTENTLESS("excluded")}
            THEN messages.reaction_emoji ELSE excluded.reaction_emoji END,
          reaction_target_id = COALESCE(excluded.reaction_target_id, messages.reaction_target_id),
          quoted_text = COALESCE(excluded.quoted_text, messages.quoted_text),
          quoted_sender = COALESCE(excluded.quoted_sender, messages.quoted_sender),
          quoted_id = COALESCE(excluded.quoted_id, messages.quoted_id),
          mentioned_json = COALESCE(excluded.mentioned_json, messages.mentioned_json),
          edited = MAX(messages.edited, excluded.edited),
          deleted = MAX(messages.deleted, excluded.deleted)
      `),
      // Insert-if-absent for the backup import: a colliding id is left
      // untouched so a sparse imported row never clobbers a richer live row.
      insertMessageIfAbsent: this.db.prepare(`
        INSERT INTO messages (chat_jid, id, sender_jid, sender_name, from_me, ts, type, text,
          media_json, reaction_emoji, reaction_target_id, quoted_text, quoted_sender, quoted_id,
          mentioned_json, edited, deleted, media_state, media_next_attempt, address_jid)
        VALUES (@chat_jid, @id, @sender_jid, @sender_name, @from_me, @ts, @type, @text,
          @media_json, @reaction_emoji, @reaction_target_id, @quoted_text, @quoted_sender, @quoted_id,
          @mentioned_json, @edited, @deleted, @media_state, @media_next_attempt, @address_jid)
        ON CONFLICT(chat_jid, id) DO NOTHING
      `),
      markDeleted: this.db.prepare(`UPDATE messages SET deleted = 1 WHERE chat_jid = ? AND id = ?`),
      updateText: this.db.prepare(
        `UPDATE messages SET text = ?, edited = 1 WHERE chat_jid = ? AND id = ?`,
      ),
      messageTs: this.db.prepare(`SELECT ts FROM messages WHERE chat_jid = ? AND id = ?`),
      dayHasMessages: this.db.prepare(
        `SELECT 1 FROM messages WHERE chat_jid = ? AND ts >= ? AND ts < ? LIMIT 1`,
      ),
      chatHasMessages: this.db.prepare(`SELECT 1 FROM messages WHERE chat_jid = ? LIMIT 1`),
      quotingDays: this.db.prepare(`
        SELECT DISTINCT strftime('%Y-%m-%d', ts, 'unixepoch') AS date
        FROM messages WHERE chat_jid = ? AND quoted_id = ? AND deleted = 0
      `),
      upsertDirty: this.db.prepare(`
        INSERT INTO dirty_days (chat_jid, date, emit_seq) VALUES (?, ?, NULL)
        ON CONFLICT(chat_jid, date) DO UPDATE SET emit_seq = NULL
      `),
      markChatDaysDirty: this.db.prepare(`
        INSERT INTO dirty_days (chat_jid, date)
        SELECT DISTINCT chat_jid, strftime('%Y-%m-%d', ts, 'unixepoch')
        FROM messages WHERE chat_jid = ? AND deleted = 0
        ON CONFLICT(chat_jid, date) DO UPDATE SET emit_seq = NULL
      `),
      upsertChat: this.db.prepare(`
        INSERT INTO chats (jid, name, is_group, kind, parent_community_jid,
          participants_json, participants_fetched_at, roster_complete)
        VALUES (@jid, @name, @is_group, @kind, @parent_community_jid,
          @participants_json, @participants_fetched_at, @roster_complete)
        ON CONFLICT(jid) DO UPDATE SET
          name = excluded.name, is_group = excluded.is_group,
          kind = COALESCE(excluded.kind, chats.kind),
          parent_community_jid = COALESCE(excluded.parent_community_jid, chats.parent_community_jid),
          participants_json = excluded.participants_json,
          participants_fetched_at = excluded.participants_fetched_at,
          roster_complete = excluded.roster_complete
      `),
      upsertContact: this.db.prepare(`
        INSERT INTO contacts (jid, name, push_name, phone_number, lid, verified_name, username)
        VALUES (@jid, @name, @push_name, @phone_number, @lid, @verified_name, @username)
        ON CONFLICT(jid) DO UPDATE SET
          name = excluded.name, push_name = excluded.push_name, phone_number = excluded.phone_number,
          lid = excluded.lid, verified_name = excluded.verified_name, username = excluded.username
      `),
      upsertLid: this.db.prepare(`
        INSERT INTO lid_phone (lid, phone) VALUES (?, ?)
        ON CONFLICT(lid) DO UPDATE SET phone = excluded.phone
      `),
      deleteLid: this.db.prepare(`DELETE FROM lid_phone WHERE lid = ?`),
      insertContested: this.db.prepare(`INSERT OR IGNORE INTO lid_contested (lid) VALUES (?)`),
      setMeta: this.db.prepare(`
        INSERT INTO meta (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `),
      getMeta: this.db.prepare(`SELECT value FROM meta WHERE key = ?`),
    };
  }

  // ────────────────────────────── metadata RAM ──────────────────────────────

  private loadMetadata(): void {
    for (const row of this.db.prepare(`SELECT * FROM chats`).all() as Record<string, unknown>[]) {
      this.chats.set(row.jid as string, this.rowToChat(row));
      this.indexPhoneChat(row.jid as string);
    }
    for (const row of this.db.prepare(`SELECT * FROM contacts`).all() as Record<
      string,
      unknown
    >[]) {
      this.contacts.set(row.jid as string, {
        jid: row.jid as string,
        name: row.name as string,
        pushName: (row.push_name as string) ?? undefined,
        phoneNumber: (row.phone_number as string) ?? undefined,
        lid: (row.lid as string) ?? undefined,
        verifiedName: (row.verified_name as string) ?? undefined,
        username: (row.username as string) ?? undefined,
      });
    }
    for (const row of this.db.prepare(`SELECT lid FROM lid_contested`).all() as {
      lid: string;
    }[]) {
      this._contestedLids.add(row.lid);
    }
    for (const row of this.db.prepare(`SELECT lid, phone FROM lid_phone`).all() as {
      lid: string;
      phone: string;
    }[]) {
      if (this._contestedLids.has(row.lid)) continue; // untrusted — no phone
      this._lidPhoneMap.set(row.lid, row.phone);
      this.indexLid(row.lid, row.phone);
    }
  }

  private rowToChat(row: Record<string, unknown>): StoredChat {
    const participants = row.participants_json
      ? safeJsonParse<string[] | undefined>(row.participants_json as string, undefined)
      : undefined;
    return {
      jid: row.jid as string,
      name: row.name as string,
      isGroup: !!row.is_group,
      kind: (row.kind as ChatKind) ?? undefined,
      parentCommunityJid: (row.parent_community_jid as string) ?? undefined,
      participants,
      participantsFetchedAt: (row.participants_fetched_at as number) ?? undefined,
      rosterComplete: row.roster_complete ? true : undefined,
    };
  }

  private writeChat(chat: StoredChat): void {
    this.stmts.upsertChat.run({
      jid: chat.jid,
      name: chat.name,
      is_group: chat.isGroup ? 1 : 0,
      kind: chat.kind ?? null,
      parent_community_jid: chat.parentCommunityJid ?? null,
      participants_json: chat.participants ? JSON.stringify(chat.participants) : null,
      participants_fetched_at: chat.participantsFetchedAt ?? null,
      roster_complete: chat.rosterComplete ? 1 : null,
    });
  }

  private writeContact(c: StoredContact): void {
    this.stmts.upsertContact.run({
      jid: c.jid,
      name: c.name,
      push_name: c.pushName ?? null,
      phone_number: c.phoneNumber ?? null,
      lid: c.lid ?? null,
      verified_name: c.verifiedName ?? null,
      username: c.username ?? null,
    });
  }

  private getMeta(key: string): string | undefined {
    const row = this.stmts.getMeta.get(key) as { value: string } | undefined;
    return row?.value;
  }

  private setMeta(key: string, value: string): void {
    this.stmts.setMeta.run(key, value);
  }

  private computeEmitSeqHighWater(): number {
    const fromMeta = Number.parseInt(this.getMeta("emit_seq_counter") ?? "0", 10) || 0;
    const row = this.db.prepare(`SELECT COALESCE(MAX(emit_seq), 0) AS m FROM dirty_days`).get() as {
      m: number;
    };
    return Math.max(fromMeta, row.m);
  }

  // ───────────────────────────── change handler ─────────────────────────────

  /**
   * Stop notifying `handler`, if it is the one currently registered.
   *
   * Guarded on identity so a source torn down after another has taken over
   * cannot silence the live listener — the late teardown of a replaced
   * registration is exactly the case where an unguarded clear goes quiet.
   */
  offChange(handler: () => void): void {
    if (this.changeHandler === handler) this.changeHandler = null;
  }

  onChange(handler: () => void): void {
    this.changeHandler = handler;
    // A listener now exists, so retries that came due while the collector was
    // down (or before the source registered) can wake a sync.
    this.scheduleNextMediaRetry();
  }

  /**
   * Wake a sync without an underlying data change. Used to recover the source
   * out of an error state after the connection is restored: a quiet reconnect
   * may deliver no new message to fire the change handler on its own, so the
   * provider pokes it explicitly so the next sync flips the source back healthy.
   */
  wakeSync(): void {
    this.changeHandler?.();
  }

  setMediaRetryScope(scope: {
    voiceNotes: boolean;
    attachments: boolean;
    /** Videos, read only for the still saved of each; off unless said. */
    videos?: boolean;
    minTimestamp: number | null;
  }): void {
    // Disabled processing must not requeue old days or wake useless syncs.
    // Scope is runtime-only: pending media survives for a later config change.
    this.mediaRetryScope = {
      voiceNotes: Number(scope.voiceNotes),
      attachments: Number(scope.attachments),
      videos: Number(scope.videos === true),
      minTimestamp: scope.minTimestamp,
    };
    this.scheduleNextMediaRetry();
  }

  /**
   * Arm a single, coalesced, `unref()`'d timer to wake a sync (`changeHandler`)
   * when the earliest eligible media's backoff elapses — so retries fire on the
   * backoff clock rather than waiting for the next sync poll. The woken sync's
   * `markDueMediaDirty` re-dirties the due days and the drain retries them.
   * Self-reschedules; no-op without a listener or when disabled (tests).
   */
  private scheduleNextMediaRetry(): void {
    if (this.mediaRetryTimer) {
      clearTimeout(this.mediaRetryTimer);
      this.mediaRetryTimer = undefined;
    }
    if (!this.mediaRetryWakeEnabled || !this.changeHandler) return;
    const row = this.db
      .prepare(`SELECT MIN(media_next_attempt) AS m FROM messages WHERE ${MEDIA_RETRY_ELIGIBILITY}`)
      .get(this.mediaRetryScope) as { m: number | null };
    if (row.m == null) return; // nothing pending → leave the timer disarmed
    const dueMs = row.m * 1000;
    const delay =
      dueMs <= Date.now()
        ? MEDIA_RETRY_OVERDUE_RECHECK_MS
        : Math.min(
            Math.max(dueMs - Date.now(), MEDIA_RETRY_MIN_DELAY_MS),
            MEDIA_RETRY_MAX_DELAY_MS,
          );
    this.mediaRetryTimer = setTimeout(() => {
      this.mediaRetryTimer = undefined;
      this.changeHandler?.();
      // Backstop re-arm: the woken sync is async, so until it attempts and
      // updates `media_next_attempt` the row stays overdue → re-check cadence.
      this.scheduleNextMediaRetry();
    }, delay);
    // Never let the timer keep the process alive on its own.
    this.mediaRetryTimer.unref?.();
  }

  // ─────────────────────────── history sync state ───────────────────────────

  get historySyncState(): HistorySyncState {
    const v = this.getMeta("history_sync_state");
    return v === "complete" || v === "interrupted" ? v : "streaming";
  }

  setHistorySyncState(state: HistorySyncState): void {
    this.setMeta("history_sync_state", state);
  }

  /** Compat read used by the source's phase/hasMore logic. */
  get historySyncComplete(): boolean {
    return this.historySyncState === "complete";
  }

  // ───────────────────────────────── ingest ─────────────────────────────────

  private markDirtyRow(chatJid: string, date: string): void {
    this.stmts.upsertDirty.run(chatJid, date);
  }

  /**
   * Ensure a `chats` row exists for a JID, even when messages arrive before the
   * chat's metadata. A stub carries the JID as the name; a later `addChats`
   * upserts the real name/roster.
   */
  private ensureChat(jid: string): void {
    if (this.chats.has(jid)) return;
    const stub: StoredChat = { jid, name: jid, isGroup: jid.endsWith("@g.us") };
    this.chats.set(jid, stub);
    this.indexPhoneChat(jid);
    this.writeChat(stub);
  }

  /** Bind object for the message INSERT statements. */
  private messageParams(m: StoredMessage): Record<string, string | number | null> {
    // Downloadable media (has decryption keys + a CDN locator) starts its
    // lifecycle `pending`, due immediately (next_attempt = 0), so the first
    // sync after it arrives downloads + processes it while the CDN blob is
    // freshest. Non-media — and media that can never be fetched (no keys) —
    // stays NULL: not a candidate for the retry sweep.
    const downloadable = isDownloadableMedia(m);
    return {
      chat_jid: m.chatJid,
      address_jid: m.addressJid ?? null,
      id: m.id,
      sender_jid: m.senderJid,
      sender_name: m.senderName,
      from_me: m.fromMe ? 1 : 0,
      ts: m.timestamp,
      type: m.type,
      text: m.text,
      media_json: m.media ? JSON.stringify(m.media) : null,
      reaction_emoji: m.reactionEmoji ?? null,
      reaction_target_id: m.reactionTargetId ?? null,
      quoted_text: m.quotedText ?? null,
      quoted_sender: m.quotedSender ?? null,
      quoted_id: m.quotedId ?? null,
      mentioned_json:
        m.mentionedJids && m.mentionedJids.length > 0 ? JSON.stringify(m.mentionedJids) : null,
      edited: m.edited ? 1 : 0,
      deleted: m.deleted ? 1 : 0,
      media_state: downloadable ? "pending" : null,
      media_next_attempt: downloadable ? 0 : null,
    };
  }

  /**
   * Mark the days of the messages that quote `messageId` dirty. A reply names
   * its parent only while the parent is a message of the archive, so a parent
   * that arrives after its replies, or is deleted, changes what their days
   * declare. Caller owns the transaction.
   */
  private markQuotingDaysDirty(chatJid: string, messageId: string): void {
    for (const jid of this.chatIdentities(chatJid)) {
      const rows = this.stmts.quotingDays.all(jid, messageId) as { date: string }[];
      for (const { date } of rows) this.markDirtyRow(jid, date);
    }
  }

  // ───────────────────────── one person, two chat ids ────────────────────────

  private indexPhoneChat(jid: string): void {
    if (!jid.endsWith("@s.whatsapp.net")) return;
    const phone = pnToE164(jid);
    if (!phone) return;
    const chats = this.phoneChatsByPhone.get(phone);
    if (chats) chats.add(jid);
    else this.phoneChatsByPhone.set(phone, new Set([jid]));
  }

  private indexLid(lid: string, phone: string): void {
    const lids = this.lidsByPhone.get(phone);
    if (lids) lids.add(lid);
    else this.lidsByPhone.set(phone, new Set([lid]));
  }

  /**
   * Every id the chat behind `chatJid` can be filed under, `chatJid` first. A
   * one-to-one chat's LID and phone JID are linked by the LID-to-phone map,
   * comparing phones in E.164 because a phone JID can spell a number
   * differently. Nothing is linked for a contested LID, or for a phone with two
   * LIDs: a reassigned number must not put two people in one conversation.
   */
  private chatIdentities(chatJid: string): string[] {
    const isLid = chatJid.endsWith("@lid");
    if (!isLid && !chatJid.endsWith("@s.whatsapp.net")) return [chatJid];
    const phone = isLid ? this._lidPhoneMap.get(bareLid(chatJid)) : pnToE164(chatJid);
    const lids = phone ? this.lidsByPhone.get(phone) : undefined;
    if (!phone || lids?.size !== 1) return [chatJid];
    const [lid] = lids;
    return [...new Set([chatJid, `${lid}@lid`, ...(this.phoneChatsByPhone.get(phone) ?? [])])];
  }

  /** The id a stored message is filed under, whichever of its chat's ids is asked with. */
  private storedChatJid(chatJid: string, id: string): string | undefined {
    return this.chatIdentities(chatJid).find((jid) => this.stmts.messageTs.get(jid, id));
  }

  /**
   * The chat id to file an arriving message under: where the message already
   * is, else the id its day is under, else an id the conversation already
   * uses, the one WhatsApp addressed first.
   */
  private filedChatJid(m: StoredMessage): string {
    const identities = this.chatIdentities(m.chatJid);
    if (identities.length === 1) return m.chatJid;
    const [start, end] = dayRange(messageDate(m.timestamp));
    return (
      identities.find((jid) => this.stmts.messageTs.get(jid, m.id)) ??
      identities.find((jid) => this.stmts.dayHasMessages.get(jid, start, end)) ??
      identities.find((jid) => this.stmts.chatHasMessages.get(jid)) ??
      m.chatJid
    );
  }

  /** `m` as it is stored: under its filed chat id, remembering the id WhatsApp used. */
  private filed(m: StoredMessage): StoredMessage {
    const chatJid = this.filedChatJid(m);
    if (chatJid === m.chatJid) return m;
    return {
      ...m,
      chatJid,
      // In a one-to-one chat the sender is given as the chat itself.
      senderJid: m.senderJid === m.chatJid ? chatJid : m.senderJid,
      addressJid: m.chatJid,
    };
  }

  /**
   * One pass over an archive written before messages were filed by person.
   * Later splits can only come from a mapping learned after its messages, which
   * `recordLidPhone` handles.
   */
  private mergeStoredSplitDays(): void {
    if (this.getMeta("split_days_merged") === "1") return;
    this.db.transaction(() => {
      let merged = 0;
      for (const lid of this._lidPhoneMap.keys()) merged += this.mergeSplitDays(`${lid}@lid`);
      this.setMeta("split_days_merged", "1");
      if (merged > 0) log.info(`Merged ${merged} chat days stored under two ids of one person`);
    })();
  }

  /**
   * Bring every day stored under more than one id of a chat under one of them.
   * The id whose copy was stored first stays: its document is the one other
   * records point at, and its attachments are extracted. The other id's day is
   * marked dirty and, now empty, drains as a deletion. Returns the days merged.
   */
  private mergeSplitDays(chatJid: string): number {
    const [first, ...others] = this.chatIdentities(chatJid);
    let merged = 0;
    others.forEach((other, index) => {
      for (const jid of [first, ...others.slice(0, index)])
        merged += this.mergeSharedDays(jid, other);
    });
    return merged;
  }

  private mergeSharedDays(a: string, b: string): number {
    if (!this.stmts.chatHasMessages.get(a) || !this.stmts.chatHasMessages.get(b)) return 0;
    const days = this.db
      .prepare(
        `SELECT strftime('%Y-%m-%d', ts, 'unixepoch') AS date FROM messages WHERE chat_jid = ?
         INTERSECT
         SELECT strftime('%Y-%m-%d', ts, 'unixepoch') FROM messages WHERE chat_jid = ?`,
      )
      .all(a, b) as { date: string }[];
    const oldest = this.db.prepare(
      `SELECT chat_jid FROM messages
       WHERE chat_jid IN (?, ?) AND ts >= ? AND ts < ? ORDER BY rowid LIMIT 1`,
    );
    for (const { date } of days) {
      const row = oldest.get(a, b, ...dayRange(date)) as { chat_jid: string };
      this.moveDay(row.chat_jid === a ? b : a, row.chat_jid, date);
    }
    return days.length;
  }

  private moveDay(from: string, to: string, date: string): void {
    const read = this.db.prepare(`SELECT * FROM messages WHERE chat_jid = ? AND id = ?`);
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE chat_jid = ? AND ts >= ? AND ts < ?`)
      .all(from, ...dayRange(date)) as MessageRow[];
    for (const row of rows) {
      const kept = read.get(to, row.id) as MessageRow | undefined;
      if (kept) {
        this.foldDuplicate(kept, row);
        this.markDirtyRow(to, messageDate(kept.ts));
      } else this.moveMessage(row, to);
      this.markQuotingDaysDirty(to, row.id);
    }
    this.markDirtyRow(from, date);
    this.markDirtyRow(to, date);
  }

  private moveMessage(row: MessageRow, to: string): void {
    this.db
      .prepare(
        `UPDATE messages SET chat_jid = @to, address_jid = COALESCE(address_jid, chat_jid),
           sender_jid = CASE WHEN sender_jid = chat_jid THEN @to ELSE sender_jid END
         WHERE chat_jid = @from AND id = @id`,
      )
      .run({ to, from: row.chat_jid, id: row.id });
    // The document of an attachment, holding its text or describing a picture
    // without any, hangs under the day that is going away and goes with it, so
    // the attachment is read again under this one.
    if (this.hasAttachmentDocument(row)) this.requeueMedia(to, row.id);
  }

  /** Whether a document holds the text of a row's file, or describes it. */
  private hasAttachmentDocument(row: MessageRow): boolean {
    if (row.type === "audio") return false;
    if (row.media_state === "done") return true;
    // A file without text has one only when it is a picture that was described.
    return (
      row.media_state === "empty" &&
      this.db
        .prepare(
          `SELECT 1 FROM attachment_documents
           WHERE chat_jid = ? AND date = ? AND message_id = ? LIMIT 1`,
        )
        .get(row.chat_jid, messageDate(row.ts), row.id) !== undefined
    );
  }

  /**
   * Fold a second copy of a message into the one that stays. Each fills what
   * the other lacks: content, a sender's name, the message quoted. A
   * transcript, an edit and a deletion survive from either copy; media still
   * unread on the copy that stays takes the other's outcome or its fresher keys.
   */
  private foldDuplicate(kept: MessageRow, copy: MessageRow): void {
    const key = { chat: kept.chat_jid, id: kept.id };
    const content = isContentless(kept) ? copy : kept;
    this.db
      .prepare(
        `UPDATE messages SET type = @type, text = @text, edited = @edited, deleted = @deleted,
           sender_name = @sender_name, media_json = @media_json,
           reaction_emoji = @reaction_emoji, reaction_target_id = @reaction_target_id,
           quoted_text = @quoted_text, quoted_sender = @quoted_sender, quoted_id = @quoted_id,
           mentioned_json = @mentioned_json
         WHERE chat_jid = @chat AND id = @id`,
      )
      .run({
        ...key,
        type: content.type,
        text: copy.edited && !kept.edited ? copy.text : content.text,
        edited: Math.max(kept.edited, copy.edited),
        deleted: Math.max(kept.deleted, copy.deleted),
        sender_name: kept.sender_name || copy.sender_name,
        media_json: kept.media_json ?? copy.media_json,
        reaction_emoji: content.reaction_emoji,
        reaction_target_id: content.reaction_target_id,
        quoted_text: kept.quoted_text ?? copy.quoted_text,
        quoted_sender: kept.quoted_sender ?? copy.quoted_sender,
        quoted_id: kept.quoted_id ?? copy.quoted_id,
        mentioned_json: kept.mentioned_json ?? copy.mentioned_json,
      });
    const copyHasDocument = this.hasAttachmentDocument(copy);
    const settled =
      kept.transcript !== null || kept.media_state === "done" || kept.media_state === "empty";
    if (
      !settled &&
      (copy.transcript !== null || (copy.media_state === "empty" && !copyHasDocument))
    ) {
      this.db
        .prepare(
          `UPDATE messages SET transcript = @transcript, media_state = @state,
             media_next_attempt = NULL, media_last_error = NULL
           WHERE chat_jid = @chat AND id = @id`,
        )
        .run({
          ...key,
          transcript: copy.transcript,
          state: copy.media_state === "empty" || copy.transcript === "" ? "empty" : "done",
        });
    } else if (
      !settled &&
      kept.media_state !== "pending" &&
      (copy.media_state === "pending" || copyHasDocument)
    ) {
      this.db
        .prepare(
          `UPDATE messages SET media_json = @media, address_jid = @address
           WHERE chat_jid = @chat AND id = @id`,
        )
        .run({ ...key, media: copy.media_json, address: copy.address_jid ?? copy.chat_jid });
      this.requeueMedia(kept.chat_jid, kept.id);
    }
    this.db
      .prepare(`DELETE FROM messages WHERE chat_jid = ? AND id = ?`)
      .run(copy.chat_jid, copy.id);
  }

  private requeueMedia(chatJid: string, id: string): void {
    this.db
      .prepare(
        `UPDATE messages SET media_state = 'pending', media_attempts = 0,
           media_next_attempt = 0, media_last_error = NULL
         WHERE chat_jid = ? AND id = ?`,
      )
      .run(chatJid, id);
  }

  /**
   * Upsert one message row and mark its day dirty. A message stored under
   * another day leaves that day too, so that day is marked as well and stops
   * rendering it. Returns the message as filed. Caller owns the transaction.
   */
  private writeMessage(received: StoredMessage): StoredMessage {
    const m = this.filed(received);
    this.ensureChat(m.chatJid);
    const before = this.stmts.messageTs.get(m.chatJid, m.id) as { ts: number } | undefined;
    this.stmts.insertMessage.run(this.messageParams(m));
    const date = messageDate(m.timestamp);
    if (before && messageDate(before.ts) !== date) {
      this.markDirtyRow(m.chatJid, messageDate(before.ts));
    }
    this.markDirtyRow(m.chatJid, date);
    this.markQuotingDaysDirty(m.chatJid, m.id);
    return m;
  }

  /** Store messages, returning each as it was filed (see `filedChatJid`). */
  addMessages(msgs: StoredMessage[]): StoredMessage[] {
    if (msgs.length === 0) return [];
    const tx = this.db.transaction((batch: StoredMessage[]) =>
      batch.map((m) => this.writeMessage(m)),
    );
    const filed = tx(msgs);
    log.debug(`Stored ${msgs.length} messages`);
    this.changeHandler?.();
    // New downloadable media enters `pending` due now — arm the wake timer as a
    // backstop in case the push-triggered sync is delayed behind a long drain.
    this.scheduleNextMediaRetry();
    return filed;
  }

  /**
   * Bulk-import messages from an external archive (the backup import),
   * reporting how many were new (`imported`) vs already present (`merged`),
   * keyed on the message id within its chat, whichever id the chat goes by.
   * Uses insert-if-absent so an imported row **never overwrites** a richer
   * live-synced row (live carries media keys the backup lacks); a colliding id is left untouched and counted as `merged`.
   * Only newly-inserted rows mark their day dirty. Idempotent: re-importing the
   * same archive yields `imported: 0`.
   */
  importMessages(msgs: StoredMessage[]): { imported: number; merged: number } {
    if (msgs.length === 0) return { imported: 0, merged: 0 };
    let imported = 0;
    let merged = 0;
    const tx = this.db.transaction((batch: StoredMessage[]) => {
      for (const received of batch) {
        const m = this.filed(received);
        this.ensureChat(m.chatJid);
        const info = this.stmts.insertMessageIfAbsent.run(this.messageParams(m));
        if (info.changes > 0) {
          imported++;
          this.markDirtyRow(m.chatJid, messageDate(m.timestamp));
          this.markQuotingDaysDirty(m.chatJid, m.id);
        } else {
          merged++;
        }
      }
    });
    tx(msgs);
    log.info(`Imported ${imported} new + ${merged} already-present messages`);
    this.changeHandler?.();
    this.scheduleNextMediaRetry();
    return { imported, merged };
  }

  addChats(chats: StoredChat[]): void {
    if (chats.length === 0) return;
    const tx = this.db.transaction((batch: StoredChat[]) => {
      for (const chat of batch) {
        // Preserve roster fields if already populated and the incoming record
        // omits them (chats.upsert events carry no participant list).
        const existing = this.chats.get(chat.jid);
        // Keep a real name when the incoming record carries none: an upsert
        // without a name arrives as the JID, and WhatsApp sends a masked
        // phone number for people whose number it keeps private.
        const name =
          !usableName(chat.name) && usableName(existing?.name) ? existing!.name : chat.name;
        const next: StoredChat =
          existing && chat.participants === undefined && existing.participants !== undefined
            ? {
                ...chat,
                name,
                participants: existing.participants,
                participantsFetchedAt: existing.participantsFetchedAt,
                rosterComplete: existing.rosterComplete,
                kind: chat.kind ?? existing.kind,
                parentCommunityJid: chat.parentCommunityJid ?? existing.parentCommunityJid,
              }
            : {
                ...chat,
                name,
                kind: chat.kind ?? existing?.kind,
                parentCommunityJid: chat.parentCommunityJid ?? existing?.parentCommunityJid,
              };
        this.chats.set(chat.jid, next);
        this.indexPhoneChat(chat.jid);
        this.writeChat(next);
      }
    });
    tx(chats);
  }

  /**
   * Replace a group's full participant roster, as WhatsApp's group metadata
   * gives it; the roster then names every member. Does NOT mark days dirty — a
   * roster change alone re-renders lazily on the next message for that chat.
   */
  updateGroupRoster(jid: string, participants: string[]): void {
    const existing = this.chats.get(jid);
    const next: StoredChat = existing
      ? {
          ...existing,
          participants: [...participants],
          participantsFetchedAt: nowSeconds(),
          rosterComplete: true,
        }
      : {
          jid,
          name: jid,
          isGroup: jid.endsWith("@g.us"),
          participants: [...participants],
          participantsFetchedAt: nowSeconds(),
          rosterComplete: true,
        };
    this.chats.set(jid, next);
    this.writeChat(next);
  }

  updateGroupRosters(rosters: Map<string, string[]> | Record<string, string[]>): void {
    const entries = rosters instanceof Map ? [...rosters.entries()] : Object.entries(rosters);
    const tx = this.db.transaction((items: [string, string[]][]) => {
      for (const [jid, participants] of items) this.updateGroupRoster(jid, participants);
    });
    tx(entries);
    if (entries.length > 0) log.debug(`Updated rosters for ${entries.length} groups`);
  }

  addGroupParticipants(jid: string, participantJids: string[]): void {
    const existing = this.chats.get(jid);
    const set = new Set(existing?.participants ?? []);
    for (const p of participantJids) set.add(p);
    const next: StoredChat = {
      jid,
      name: existing?.name ?? jid,
      isGroup: existing?.isGroup ?? jid.endsWith("@g.us"),
      kind: existing?.kind,
      parentCommunityJid: existing?.parentCommunityJid,
      participants: [...set],
      participantsFetchedAt: nowSeconds(),
      // Adding to a whole roster keeps it whole; adding to none does not make one.
      rosterComplete: existing?.rosterComplete,
    };
    this.chats.set(jid, next);
    this.writeChat(next);
  }

  removeGroupParticipants(jid: string, participantJids: string[]): void {
    const existing = this.chats.get(jid);
    if (!existing?.participants) return;
    const remove = new Set(participantJids);
    const next: StoredChat = {
      ...existing,
      participants: existing.participants.filter((p) => !remove.has(p)),
      participantsFetchedAt: nowSeconds(),
    };
    this.chats.set(jid, next);
    this.writeChat(next);
  }

  /**
   * Merge contacts into the store. When a merge changes how a person is
   * shown — the name Omnesis would pick for them, or the LID or phone that
   * links that name to a chat — every day of that person's one-to-one chats
   * is marked dirty so its title and sender labels re-render in place.
   * WhatsApp re-sends unchanged contacts on every connection; those change
   * nothing and mark nothing.
   */
  addContacts(contacts: StoredContact[]): void {
    if (contacts.length === 0) return;
    const tx = this.db.transaction((batch: StoredContact[]) => {
      const changed: StoredContact[] = [];
      for (const contact of batch) {
        const existing = this.contacts.get(contact.jid);
        const merged: StoredContact = existing
          ? {
              ...existing,
              ...contact,
              // Prefer non-empty values so a later partial event (e.g. a
              // pushName-only update) doesn't wipe a saved address-book name.
              name: contact.name || existing.name,
              pushName: contact.pushName ?? existing.pushName,
              phoneNumber: contact.phoneNumber ?? existing.phoneNumber,
              lid: contact.lid ?? existing.lid,
              verifiedName: contact.verifiedName ?? existing.verifiedName,
              username: contact.username ?? existing.username,
            }
          : contact;
        this.contacts.set(contact.jid, merged);
        this.writeContact(merged);

        const mapping = deriveLidMapping(merged);
        if (mapping) this.recordLidPhone(mapping[0], mapping[1]);

        if (bestContactName([merged]) && presentationKey(existing) !== presentationKey(merged)) {
          changed.push(merged);
        }
      }
      if (changed.length === 0) return;

      // The chats to re-render are every identity of the person, found the
      // same way the normalizer finds their name: through each stored contact
      // for them, not only the one that changed.
      const index = buildContactIndex(this.contacts, this._lidPhoneMap);
      const chatJids = new Set<string>();
      for (const contact of changed) {
        for (const jid of index.identitiesOf.get(contact) ?? []) {
          for (const sameParty of contactsForJid(jid, this.contacts, index)) {
            for (const identity of index.identitiesOf.get(sameParty) ?? []) chatJids.add(identity);
          }
        }
      }
      let marked = 0;
      for (const chatJid of chatJids) {
        marked += this.stmts.markChatDaysDirty.run(chatJid).changes;
      }
      if (marked > 0) {
        log.info(`Names changed for ${changed.length} contacts: ${marked} chat days to re-render`);
      }
    });
    tx(contacts);
  }

  // ───────────────────────────── lid → phone map ────────────────────────────

  /**
   * Conflict-aware LID→phone write. If the LID is already mapped to a DIFFERENT
   * phone, WhatsApp's unstable mapping has given two answers — mark the LID
   * contested (drop its mapping, never derive a phone for it again) instead of
   * trusting either. The downstream resolver then sees a LID-only mention and
   * can't fuse a stranger's phone onto a person. First write or an idempotent
   * re-write of the same phone just sets the map.
   */
  private recordLidPhone(lidUser: string, phone: string): void {
    if (!lidUser || !phone) return;
    if (this._contestedLids.has(lidUser)) return;
    const existing = this._lidPhoneMap.get(lidUser);
    if (existing !== undefined && existing !== phone) {
      this._contestedLids.add(lidUser);
      this._lidPhoneMap.delete(lidUser);
      this.lidsByPhone.get(existing)?.delete(lidUser);
      this.stmts.deleteLid.run(lidUser);
      this.stmts.insertContested.run(lidUser);
      log.warn(`Contested WhatsApp LID ${lidUser}: maps to >1 phone — emitting LID-only`);
      return;
    }
    this._lidPhoneMap.set(lidUser, phone);
    this.stmts.upsertLid.run(lidUser, phone);
    if (existing === phone) return;
    this.indexLid(lidUser, phone);
    // Messages may have been stored under both ids before the link was known.
    const merged = this.db.transaction(() => this.mergeSplitDays(`${lidUser}@lid`))();
    if (merged > 0) {
      log.info(`Merged ${merged} chat days stored under two ids of one person`);
      // The caller may hold a transaction; a woken sync must read after it.
      queueMicrotask(() => this.changeHandler?.());
    }
  }

  setLIDPhone(lid: string, phone: string): void {
    this.recordLidPhone(bareLid(lid), phone);
  }

  setLIDPhoneFromPn(lid: string, pn: string): void {
    const e164 = pnToE164(pn);
    if (!e164) return;
    this.recordLidPhone(bareLid(lid), e164);
  }

  hasLIDPhone(lid: string): boolean {
    return this._lidPhoneMap.has(bareLid(lid));
  }

  collectUnmappedLidJids(): string[] {
    const out = new Set<string>();
    const consider = (raw: string | undefined): void => {
      if (!raw || !raw.endsWith("@lid")) return;
      if (this._lidPhoneMap.has(bareLid(raw))) return;
      if (this._contestedLids.has(bareLid(raw))) return; // untrusted — don't re-map
      out.add(`${bareLid(raw)}@lid`);
    };
    for (const chat of this.chats.values()) {
      consider(chat.jid);
      for (const member of chat.participants ?? []) consider(member);
    }
    for (const contact of this.contacts.values()) {
      consider(contact.lid);
      consider(contact.jid);
    }
    return [...out];
  }

  get lidPhoneMap(): Map<string, string> {
    return this._lidPhoneMap;
  }

  /** Whether WhatsApp has given this LID more than one phone, so that none is trusted. */
  isLidContested(lid: string): boolean {
    return this._contestedLids.has(bareLid(lid));
  }

  /** Every chat WhatsApp has told this account about, with or without messages. */
  get allChats(): ReadonlyMap<string, StoredChat> {
    return this.chats;
  }

  get allContacts(): Map<string, StoredContact> {
    return this.contacts;
  }

  // ───────────────────────────── edits / deletes ────────────────────────────

  markDeleted(addressedJid: string, messageId: string, timestamp: number): void {
    const chatJid = this.storedChatJid(addressedJid, messageId) ?? addressedJid;
    const tx = this.db.transaction(() => {
      const row = this.db
        .prepare(`SELECT ts FROM messages WHERE chat_jid = ? AND id = ?`)
        .get(chatJid, messageId) as { ts: number } | undefined;
      this.stmts.markDeleted.run(chatJid, messageId);
      if (row) this.markDirtyRow(chatJid, messageDate(row.ts));
      this.markQuotingDaysDirty(chatJid, messageId);
      // Mark the day implied by the event timestamp too, in case the message
      // itself never arrived (belt-and-suspenders for clock skew).
      this.markDirtyRow(chatJid, messageDate(timestamp));
    });
    tx();
    this.changeHandler?.();
  }

  updateMessage(addressedJid: string, messageId: string, newText: string): void {
    const chatJid = this.storedChatJid(addressedJid, messageId) ?? addressedJid;
    const row = this.db
      .prepare(`SELECT ts FROM messages WHERE chat_jid = ? AND id = ?`)
      .get(chatJid, messageId) as { ts: number } | undefined;
    if (!row) return;
    const tx = this.db.transaction(() => {
      this.stmts.updateText.run(newText, chatJid, messageId);
      this.markDirtyRow(chatJid, messageDate(row.ts));
    });
    tx();
    this.changeHandler?.();
  }

  /**
   * Where messages of a chat sit in the archive: the UTC day each was written
   * and whether the account wrote it. An id the archive does not hold, a
   * deleted message and a reaction are absent from the result, because none of
   * them is rendered as a message of a day. Days filed under the chat's other
   * id are searched too, and a message found there says so.
   */
  locateMessages(chatJid: string, ids: readonly string[]): Map<string, MessageLocation> {
    const found = new Map<string, MessageLocation>();
    for (const jid of ids.length > 0 ? this.chatIdentities(chatJid) : []) {
      for (let offset = 0; offset < ids.length; offset += LOCATE_CHUNK) {
        const chunk = ids.slice(offset, offset + LOCATE_CHUNK);
        const rows = this.db
          .prepare(
            `SELECT id, ts, from_me FROM messages
             WHERE chat_jid = ? AND id IN (${chunk.map(() => "?").join(", ")})
               AND deleted = 0 AND type != 'reaction'`,
          )
          .all(jid, ...chunk) as { id: string; ts: number; from_me: number }[];
        for (const row of rows) {
          if (found.has(row.id)) continue;
          found.set(row.id, {
            date: messageDate(row.ts),
            timestamp: row.ts,
            fromMe: !!row.from_me,
            ...(jid === chatJid ? {} : { chatJid: jid }),
          });
        }
      }
    }
    return found;
  }

  /**
   * Record that a day went out as `parts` documents. Only a day that has ever
   * needed more than one is kept, at the most it ever needed: a count taken
   * from a page the gateway then refused must still cover what it stored.
   */
  recordDayParts(chatJid: string, date: string, parts: number): void {
    if (parts <= 1) return;
    this.db
      .prepare(
        `INSERT INTO day_parts (chat_jid, date, parts) VALUES (?, ?, ?)
         ON CONFLICT(chat_jid, date) DO UPDATE SET parts = MAX(parts, excluded.parts)`,
      )
      .run(chatJid, date, parts);
  }

  /** The most documents a day has gone out as; 1 for a day never split. */
  dayParts(chatJid: string, date: string): number {
    const row = this.db
      .prepare(`SELECT parts FROM day_parts WHERE chat_jid = ? AND date = ?`)
      .get(chatJid, date) as { parts: number } | undefined;
    return row?.parts ?? 1;
  }

  /** Record the documents a message's attachment went out as. */
  recordAttachmentDocuments(
    chatJid: string,
    date: string,
    messageId: string,
    externalIds: readonly string[],
  ): void {
    const upsert = this.db.prepare(
      `INSERT INTO attachment_documents (chat_jid, date, message_id, external_id)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(chat_jid, date, message_id, external_id) DO UPDATE SET retired_seq = NULL`,
    );
    this.db.transaction(() => {
      for (const externalId of externalIds) upsert.run(chatJid, date, messageId, externalId);
    })();
  }

  /** The documents a day's files went out as, and the messages each came from. */
  attachmentDocuments(chatJid: string, date: string): Map<string, Set<string>> {
    const rows = this.db
      .prepare(
        `SELECT external_id, message_id FROM attachment_documents
         WHERE chat_jid = ? AND date = ?`,
      )
      .all(chatJid, date) as { external_id: string; message_id: string }[];
    const documents = new Map<string, Set<string>>();
    for (const row of rows) {
      const messages = documents.get(row.external_id) ?? new Set();
      documents.set(row.external_id, messages.add(row.message_id));
    }
    return documents;
  }

  /**
   * A day's messages whose file may have a document that was never recorded:
   * those whose text was read, and the deleted ones, whatever became of theirs.
   */
  unrecordedAttachments(chatJid: string, date: string): StoredMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM messages m
         WHERE chat_jid = ? AND ts >= ? AND ts < ? AND (deleted = 1 OR media_state = 'done')
           AND type IN ('document', 'image') AND media_json IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM attachment_documents a
             WHERE a.chat_jid = m.chat_jid AND a.date = ? AND a.message_id = m.id)`,
      )
      .all(chatJid, ...dayRange(date), date) as MessageRow[];
    return rows.map((row) => this.rowToMessage(row));
  }

  /**
   * The recorded attachment documents of a day that no message still there
   * carries, to be deleted on page `emitSeq`. Two messages with the same file
   * can share a document, which goes with the last of them. One is named again
   * on every later page until `committedSeq` shows a page naming it landed, so
   * a refused page loses no deletion.
   */
  retireAttachmentDocuments(
    chatJid: string,
    date: string,
    emitSeq: number,
    committedSeq: number,
  ): string[] {
    const gone = this.db
      .prepare(
        `SELECT external_id, MAX(retired_seq) AS retired_seq, COUNT(*) AS n, COUNT(retired_seq) AS retired
         FROM attachment_documents a
         WHERE chat_jid = ? AND date = ?
         GROUP BY external_id
         HAVING SUM(EXISTS (SELECT 1 FROM messages m
           WHERE m.chat_jid = a.chat_jid AND m.id = a.message_id AND m.deleted = 0)) = 0`,
      )
      .all(chatJid, date) as {
      external_id: string;
      retired_seq: number | null;
      n: number;
      retired: number;
    }[];
    const due = gone.filter((row) => row.retired < row.n || row.retired_seq! > committedSeq);
    const retire = this.db.prepare(
      `UPDATE attachment_documents SET retired_seq = ?
       WHERE chat_jid = ? AND date = ? AND external_id = ?`,
    );
    this.db.transaction(() => {
      for (const row of due) retire.run(emitSeq, chatJid, date, row.external_id);
    })();
    return due.map((row) => row.external_id);
  }

  // ────────────────────────────────── drain ─────────────────────────────────

  /**
   * Drain up to `limit` pending dirty day-chats and return their messages
   * (queried from the durable archive — the complete day, not just new
   * arrivals). Non-destructive: stamps the drained rows with a fresh
   * `emit_seq` and returns it as `emitSeq`. The caller threads `emitSeq` into
   * the cursor's `committedSeq`; the NEXT drain (with the gateway-confirmed
   * `committedSeq`) clears the rows that landed. See the class doc for the
   * commit-gating contract.
   */
  drain(opts?: { limit?: number; committedSeq?: number }): {
    dirtyKeys: Set<string>;
    messagesByKey: Map<string, StoredMessage[]>;
    chats: Map<string, StoredChat>;
    contacts: Map<string, StoredContact>;
    lidPhoneMap: Map<string, string>;
    emitSeq: number;
    morePending: boolean;
  } {
    const candidate = opts?.committedSeq ?? 0;
    const committedSeq =
      Number.isSafeInteger(candidate) && candidate >= 0 && candidate <= this.emitSeqCounter
        ? candidate
        : 0;
    const limit = opts?.limit ?? DEFAULT_DRAIN_LIMIT;

    // 1. Clear rows the gateway has confirmed committed (emit_seq advanced past
    //    on the prior page). Idempotent; safe to run every cycle.
    this.db
      .prepare(`DELETE FROM dirty_days WHERE emit_seq IS NOT NULL AND emit_seq <= ?`)
      .run(committedSeq);

    // 2. Select this page's pending rows (+1 to detect more) and detect overflow.
    const pendingRows = this.db
      .prepare(
        `SELECT chat_jid, date FROM dirty_days
         WHERE emit_seq IS NULL OR emit_seq > ?
         ORDER BY date ASC LIMIT ?`,
      )
      .all(committedSeq, limit + 1) as { chat_jid: string; date: string }[];
    const morePending = pendingRows.length > limit;
    const page = pendingRows.slice(0, limit);

    // 3. Stamp the page with a fresh emit_seq (persist the counter).
    const emitSeq = ++this.emitSeqCounter;
    const stamp = this.db.prepare(
      `UPDATE dirty_days SET emit_seq = ? WHERE chat_jid = ? AND date = ?`,
    );
    const selectDay = this.db.prepare(SELECT_DAY);

    const dirtyKeys = new Set<string>();
    const messagesByKey = new Map<string, StoredMessage[]>();

    const tx = this.db.transaction(() => {
      for (const { chat_jid, date } of page) {
        stamp.run(emitSeq, chat_jid, date);
        const key = `${chat_jid}:${date}`;
        dirtyKeys.add(key);
        const [start, end] = dayRange(date);
        const rows = selectDay.all(chat_jid, start, end) as MessageRow[];
        if (rows.length > 0)
          messagesByKey.set(
            key,
            rows.map((r) => this.rowToMessage(r)),
          );
      }
      this.setMeta("emit_seq_counter", String(this.emitSeqCounter));
    });
    tx();

    return {
      dirtyKeys,
      messagesByKey,
      chats: this.chats,
      contacts: this.contacts,
      lidPhoneMap: this._lidPhoneMap,
      emitSeq,
      morePending,
    };
  }

  /** What `drain` names chats and people with. */
  names(): {
    chats: Map<string, StoredChat>;
    contacts: Map<string, StoredContact>;
    lidPhoneMap: Map<string, string>;
  } {
    return { chats: this.chats, contacts: this.contacts, lidPhoneMap: this._lidPhoneMap };
  }

  /** The surviving messages of one day, without publishing it. */
  readDay(chatJid: string, date: string): StoredMessage[] {
    const rows = this.db.prepare(SELECT_DAY).all(chatJid, ...dayRange(date)) as MessageRow[];
    return rows.map((row) => this.rowToMessage(row));
  }

  /**
   * Surviving pictures and documents, chat by chat and newest first, after the
   * one at `after`.
   */
  attachmentsAfter(
    after: ArchivedPosition | undefined,
    opts: { minTimestamp: number; limit: number },
  ): StoredMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE ${after ? "(chat_jid, ts, id) < (@chatJid, @timestamp, @id) AND" : ""}
           deleted = 0 AND ts >= @minTimestamp
           AND type IN ('image', 'document') AND media_json IS NOT NULL
         ORDER BY chat_jid DESC, ts DESC, id DESC LIMIT @limit`,
      )
      .all({ ...after, ...opts }) as MessageRow[];
    return rows.map((row) => this.rowToMessage(row));
  }

  private rowToMessage(r: MessageRow): StoredMessage {
    return {
      id: r.id,
      chatJid: r.chat_jid,
      addressJid: r.address_jid ?? undefined,
      senderJid: r.sender_jid,
      senderName: r.sender_name,
      fromMe: !!r.from_me,
      timestamp: r.ts,
      type: r.type,
      text: r.text,
      media: r.media_json ? safeJsonParse(r.media_json, undefined) : undefined,
      reactionEmoji: r.reaction_emoji ?? undefined,
      reactionTargetId: r.reaction_target_id ?? undefined,
      quotedText: r.quoted_text ?? undefined,
      quotedSender: r.quoted_sender ?? undefined,
      quotedId: r.quoted_id ?? undefined,
      mentionedJids: storedJidList(r.mentioned_json),
      edited: r.edited ? true : undefined,
      deleted: !!r.deleted,
      transcript: r.transcript ?? undefined,
      mediaState: (r.media_state as StoredMessage["mediaState"]) ?? undefined,
      mediaNextAttempt: r.media_next_attempt ?? undefined,
      mediaLastError: r.media_last_error ?? undefined,
    };
  }

  /**
   * Enroll one indexed archive page for a metadata-only normalization revision.
   * Dirty-day acknowledgements remain owned by drain(), so a failed gateway
   * POST cannot lose work. Media lifecycle state is never reset.
   */
  enrollSelfAuthoredTextNormalization(): boolean {
    const versionKey = "self_authored_text_normalization";
    const cursorKey = "self_authored_text_normalization_cursor_v2";
    if (this.getMeta(versionKey) === SELF_AUTHORED_TEXT_NORMALIZATION_VERSION) return false;
    this.setMeta("self_authored_text_normalization_active_v2", "1");
    const saved = safeJsonParse(this.getMeta(cursorKey) ?? "[]", []) as unknown;
    const after =
      Array.isArray(saved) && saved.length === 2 && saved.every((part) => typeof part === "string")
        ? (saved as [string, string])
        : ["", ""];
    const rows = this.db
      .prepare(
        `SELECT chat_jid, id, ts, deleted FROM messages
       WHERE (chat_jid, id) > (?, ?) ORDER BY chat_jid, id LIMIT ?`,
      )
      .all(after[0], after[1], DEFAULT_DRAIN_LIMIT + 1) as Array<{
      chat_jid: string;
      id: string;
      ts: number;
      deleted: number;
    }>;
    const page = rows.slice(0, DEFAULT_DRAIN_LIMIT);
    const more = rows.length > DEFAULT_DRAIN_LIMIT;
    this.db.transaction(() => {
      for (const row of page) {
        if (!row.deleted) this.markDirtyRow(row.chat_jid, messageDate(row.ts));
      }
      const last = page.at(-1);
      if (last) this.setMeta(cursorKey, JSON.stringify([last.chat_jid, last.id]));
      if (!more) this.setMeta(versionKey, SELF_AUTHORED_TEXT_NORMALIZATION_VERSION);
    })();
    return more;
  }

  /**
   * Completed enrollment is durable only after its final enabled page lands.
   * If disabled while a page is unacknowledged, replay may omit the projection;
   * restart that interrupted enrollment on enable without repeating settled work.
   */
  reconcileSelfAuthoredTextNormalization(committedSeq: number, enabled: boolean): void {
    if (this.getMeta("self_authored_text_normalization_active_v2") !== "1") return;
    const emitted = Number(this.getMeta("self_authored_text_normalization_emit_seq_v2") ?? "0");
    const settled =
      this.getMeta("self_authored_text_normalization") ===
        SELF_AUTHORED_TEXT_NORMALIZATION_VERSION &&
      emitted > 0 &&
      Number.isSafeInteger(committedSeq) &&
      committedSeq >= emitted &&
      committedSeq <= this.emitSeqCounter;
    if (!settled && enabled) return;
    this.db.transaction(() => {
      this.setMeta("self_authored_text_normalization_active_v2", "0");
      this.setMeta("self_authored_text_normalization_emit_seq_v2", "0");
      if (!settled) {
        this.setMeta("self_authored_text_normalization", "0");
        this.setMeta("self_authored_text_normalization_cursor_v2", "[]");
      }
    })();
  }

  recordSelfAuthoredTextNormalizationEmission(emitSeq: number, allPagesEmitted: boolean): void {
    if (this.getMeta("self_authored_text_normalization_active_v2") === "1")
      this.setMeta(
        "self_authored_text_normalization_emit_seq_v2",
        allPagesEmitted ? String(emitSeq) : "0",
      );
  }

  /**
   * Re-mark every day that has messages as dirty, so a forced resync re-emits
   * the whole archive. Paginated by drain() like any other dirty set.
   */
  markAllDirty(): void {
    this.db
      .prepare(
        `INSERT INTO dirty_days (chat_jid, date)
         SELECT DISTINCT chat_jid, strftime('%Y-%m-%d', ts, 'unixepoch')
         FROM messages WHERE deleted = 0
         ON CONFLICT(chat_jid, date) DO UPDATE SET emit_seq = NULL`,
      )
      .run();
    log.info(`Marked all days dirty for resync (${this.dirtyCount} pending)`);
  }

  /**
   * Mark the days holding a transcribed voice note dirty when they were
   * published under an earlier {@link TRANSCRIPT_RENDER_VERSION}. Nothing is
   * downloaded or transcribed again: the days render from the archive.
   */
  private enrollTranscriptRendering(): void {
    const versionKey = "transcript_render_version";
    if (this.getMeta(versionKey) === TRANSCRIPT_RENDER_VERSION) return;
    this.db.transaction(() => {
      const { changes } = this.db
        .prepare(
          `INSERT INTO dirty_days (chat_jid, date)
           SELECT DISTINCT chat_jid, strftime('%Y-%m-%d', ts, 'unixepoch')
           FROM messages WHERE type = 'audio' AND deleted = 0 AND transcript <> ''
           ON CONFLICT(chat_jid, date) DO UPDATE SET emit_seq = NULL`,
        )
        .run();
      this.setMeta(versionKey, TRANSCRIPT_RENDER_VERSION);
      if (changes > 0) log.info(`Marked ${changes} days with voice notes to publish again`);
    })();
  }

  /**
   * Re-enroll every media message into the retry lifecycle (`pending`, due now),
   * so a resync reprocesses the whole archive — re-transcribing voice notes with
   * the current model and re-extracting attachments. Existing transcripts are
   * preserved by `recordMediaOutcome` if a re-download fails, so a resync never
   * loses data. No-key media that can't be fetched self-resolves to
   * `unavailable` on its first attempt (see the source's attempt guard). A
   * video archived without a key was never enrolled, and stays a placeholder.
   */
  resetMediaForResync(): void {
    const info = this.db
      .prepare(
        `UPDATE messages
         SET media_state = 'pending', media_attempts = 0,
             media_next_attempt = 0, media_last_error = NULL
         WHERE media_json IS NOT NULL AND deleted = 0
           AND (type IN ('audio', 'image', 'document')
             OR (type = 'video' AND media_state IS NOT NULL))`,
      )
      .run();
    log.info(`Reset ${info.changes} media messages for resync reprocessing`);
    this.scheduleNextMediaRetry();
  }

  /**
   * Record the outcome of one media download/processing attempt and advance the
   * lifecycle (see {@link MediaOutcome}): a success caches the result and clears
   * the retry; a transient failure backs off (or, once attempts are exhausted,
   * becomes terminal); a terminal failure marks the media `unavailable`. State
   * changes that affect rendering re-dirty the message's day so the result (or
   * the `unavailable` placeholder) propagates even if the day was already
   * emitted. A transient failure does NOT re-dirty — the retry sweep re-dirties
   * it when its backoff elapses, which avoids a tight re-emit loop.
   *
   * @param now Unix seconds; injectable so tests don't depend on wall-clock.
   */
  recordMediaOutcome(
    drainedJid: string,
    id: string,
    outcome: MediaOutcome,
    now: number = nowSeconds(),
  ): void {
    // The day may have moved to the chat's other id while its media was read.
    const chatJid = this.storedChatJid(drainedJid, id) ?? drainedJid;
    const tx = this.db.transaction(() => {
      const prior = this.db
        .prepare(
          `SELECT media_state AS s, media_attempts AS a FROM messages WHERE chat_jid = ? AND id = ?`,
        )
        .get(chatJid, id) as { s: string | null; a: number } | undefined;
      if (!prior) return; // message gone (e.g. deleted mid-sync)

      let newState: MediaState;
      // Whether the result must reach a re-emit. Inline-rendered results
      // (an attachment extracted during this same drain) are already in the
      // emitted doc, so re-dirtying would only spin a wasteful re-extract;
      // a transcript may be persisted out-of-band, and an `unavailable`
      // placeholder isn't reflected until a re-render, so those re-dirty.
      let needsReemit: boolean;
      switch (outcome.kind) {
        case "transcribed": {
          newState = outcome.text === "" ? "empty" : "done";
          this.db
            .prepare(
              `UPDATE messages SET media_state = ?, transcript = ?,
                 media_next_attempt = NULL, media_last_error = NULL
               WHERE chat_jid = ? AND id = ?`,
            )
            .run(newState, outcome.text, chatJid, id);
          needsReemit = newState !== prior.s;
          break;
        }
        case "extracted": {
          // Attachment text is rendered inline in this same drain, so the
          // result never needs a re-emit and `newState` isn't read here.
          this.db
            .prepare(
              `UPDATE messages SET media_state = 'done',
                 media_next_attempt = NULL, media_last_error = NULL
               WHERE chat_jid = ? AND id = ?`,
            )
            .run(chatJid, id);
          needsReemit = false; // attachment text is rendered inline this drain
          break;
        }
        case "empty": {
          this.db
            .prepare(
              `UPDATE messages SET media_state = 'empty',
                 media_next_attempt = NULL, media_last_error = NULL
               WHERE chat_jid = ? AND id = ?`,
            )
            .run(chatJid, id);
          needsReemit = false; // no-text status is rendered inline this drain
          break;
        }
        case "transient":
        case "process-failed":
        case "terminal": {
          const attempts = prior.a + 1;
          // `terminal` gives up now; `transient` (a download failure) gives up
          // once the backoff is exhausted (CDN media truly expires);
          // `process-failed` (bytes in hand, capability missing) retries
          // forever at the capped interval and never becomes unavailable.
          const delay =
            outcome.kind === "terminal"
              ? null
              : outcome.kind === "process-failed"
                ? this.cappedRetryDelaySec(attempts)
                : computeMediaRetryDelaySec(attempts, this.retryPolicy);
          const giveUp = delay === null;
          newState = giveUp ? "unavailable" : "pending";
          this.db
            .prepare(
              `UPDATE messages SET media_state = ?, media_attempts = ?,
                 media_last_attempt = ?, media_next_attempt = ?, media_last_error = ?
               WHERE chat_jid = ? AND id = ?`,
            )
            .run(newState, attempts, now, giveUp ? null : now + delay!, outcome.error, chatJid, id);
          if (giveUp) {
            log.warn(
              `Media for ${chatJid}/${id} marked unavailable after ${attempts} attempt(s): ${outcome.error}`,
            );
          }
          // Surface the `unavailable` placeholder on the next render; a
          // still-`pending` backoff doesn't re-dirty (the retry sweep re-dirties
          // it when its backoff elapses, which avoids a tight re-emit loop).
          needsReemit = newState === "unavailable" && prior.s !== "unavailable";
          break;
        }
        default:
          assertNever(outcome);
      }

      if (needsReemit) this.dirtyDayForMessage(chatJid, id);
    });
    tx();
    // A new/changed `media_next_attempt` may move the earliest due time.
    this.scheduleNextMediaRetry();
  }

  /**
   * Whether any in-scope durable media other than `excluding` is due for an
   * attempt now.
   */
  hasDueMedia(
    excluding: readonly { chatJid: string; id: string }[] = [],
    now: number = nowSeconds(),
  ): boolean {
    const skip = new Set(excluding.map((m) => `${m.chatJid}\u0000${m.id}`));
    const due = this.db
      .prepare(
        `SELECT chat_jid, id FROM messages
         WHERE ${MEDIA_RETRY_ELIGIBILITY} AND media_next_attempt <= @now
         LIMIT @limit`,
      )
      .all({ ...this.mediaRetryScope, now, limit: skip.size + 1 }) as {
      chat_jid: string;
      id: string;
    }[];
    return due.some((r) => !skip.has(`${r.chat_jid}\u0000${r.id}`));
  }

  /** Backoff delay that never gives up — used for `process-failed` retries. */
  private cappedRetryDelaySec(attempts: number): number {
    const sched = this.retryPolicy.backoffSec;
    return sched[Math.min(Math.max(attempts - 1, 0), sched.length - 1)];
  }

  /**
   * Persist a voice note's transcript. Thin wrapper over `recordMediaOutcome`;
   * `""` is a valid value (transcribed, no speech detected → `empty`).
   */
  setTranscript(chatJid: string, id: string, transcript: string): void {
    this.recordMediaOutcome(chatJid, id, { kind: "transcribed", text: transcript });
  }

  /** Re-dirty a message's day (no-op if the message is gone). */
  private dirtyDayForMessage(chatJid: string, id: string): void {
    const row = this.db
      .prepare(`SELECT ts FROM messages WHERE chat_jid = ? AND id = ?`)
      .get(chatJid, id) as { ts: number } | undefined;
    if (row) this.markDirtyRow(chatJid, messageDate(row.ts));
  }

  /**
   * The retry sweep: re-dirty the days of `pending` media whose backoff window
   * has elapsed, so the next `drain()` re-renders them and the source retries
   * the download. This is what decouples retries from chat activity — a failed
   * voice note on a past day gets retried on schedule, not only if someone
   * happens to message that day again. Returns how many days were re-dirtied.
   *
   * The most recent days go first, and a caller that can only process a few
   * items per page re-arms only that many: re-dirtying a whole backlog at once
   * would fill the oldest-first drain with media days and crowd out the
   * primary messages that arrived meanwhile.
   *
   * @param now Unix seconds (injectable for tests).
   * @param limit Max due day-chats to re-arm per sweep, bounding the re-emit burst.
   */
  markDueMediaDirty(now: number = nowSeconds(), limit = DEFAULT_DRAIN_LIMIT): number {
    const due = this.db
      .prepare(
        `SELECT chat_jid, strftime('%Y-%m-%d', ts, 'unixepoch') AS date
         FROM messages
         WHERE ${MEDIA_RETRY_ELIGIBILITY} AND media_next_attempt <= @now
         GROUP BY chat_jid, date
         ORDER BY MAX(ts) DESC
         LIMIT @limit`,
      )
      .all({ ...this.mediaRetryScope, now, limit }) as { chat_jid: string; date: string }[];
    if (due.length === 0) return 0;
    const tx = this.db.transaction(() => {
      for (const { chat_jid, date } of due) this.markDirtyRow(chat_jid, date);
    });
    tx();
    return due.length;
  }

  /**
   * Pull every `pending` media's next attempt forward to now, so the next sweep
   * retries it immediately. Called when the WhatsApp socket (re)connects: the
   * phone is freshly reachable, which is the best moment to recover media that
   * needs a device to re-upload it. Returns how many were pulled forward.
   */
  pullForwardMediaRetries(): number {
    const info = this.db
      .prepare(`UPDATE messages SET media_next_attempt = 0 WHERE media_state = 'pending'`)
      .run();
    // Wake a sync so the sweep picks them up now rather than at the next poll.
    if (info.changes > 0) this.changeHandler?.();
    this.scheduleNextMediaRetry();
    return info.changes;
  }

  /**
   * Counts of media still to process or gone for good, voice notes apart from
   * attachments, for the source's sync report. Only media inside the retry
   * scope's date range counts: media before the source's cutoff is never
   * attempted, so it is never reported as waiting. A pending voice note whose
   * last attempt found no transcriber is counted again under
   * `transcriberUnavailable`, which is what turns the report into a warning
   * with the fix attached. A voice note given up on because its audio could
   * not be decoded is counted under `unreadable` rather than `unavailable`.
   * Videos count only while the source reads them.
   * Rows from before the media lifecycle existed carry no state and are not
   * counted; a resync enrolls them.
   */
  mediaHealthStats(): MediaHealthStats {
    const rows = this.db
      .prepare(
        `SELECT media_state AS s,
                (type = 'audio' AND json_extract(CASE WHEN json_valid(media_json) THEN media_json ELSE '{}' END, '$.isVoiceNote') = 1) AS voice,
                (media_last_error = @noTranscriberError) AS noTranscriber,
                (media_last_error = @unreadableError) AS unreadable,
                COUNT(*) AS n
         FROM messages
         WHERE media_state IN ('pending', 'unavailable') AND deleted = 0
           AND (@minTimestamp IS NULL OR ts >= @minTimestamp)
           AND (@videos = 1 OR type != 'video')
         GROUP BY s, voice, noTranscriber, unreadable`,
      )
      .all({
        noTranscriberError: TRANSCRIBER_UNAVAILABLE,
        unreadableError: AUDIO_UNREADABLE,
        minTimestamp: this.mediaRetryScope.minTimestamp,
        videos: this.mediaRetryScope.videos,
      }) as {
      s: "pending" | "unavailable";
      voice: 0 | 1;
      noTranscriber: 0 | 1 | null;
      unreadable: 0 | 1 | null;
      n: number;
    }[];
    const stats: MediaHealthStats = {
      voiceNotes: { pending: 0, transcriberUnavailable: 0, unavailable: 0, unreadable: 0 },
      attachments: { pending: 0, unavailable: 0 },
    };
    for (const row of rows) {
      if (row.voice && row.s === "unavailable" && row.unreadable) {
        stats.voiceNotes.unreadable += row.n;
        continue;
      }
      const bucket = row.voice ? stats.voiceNotes : stats.attachments;
      bucket[row.s] += row.n;
      if (row.voice && row.s === "pending" && row.noTranscriber) {
        stats.voiceNotes.transcriberUnavailable += row.n;
      }
    }
    return stats;
  }

  // ──────────────────────────────── lookups ─────────────────────────────────

  /**
   * Fetch a single stored message by its id within a chat, given by either of
   * the chat's ids. Backs the
   * Baileys `getMessage` hook so the socket can answer message-retry and
   * decryption requests from our durable archive.
   */
  getMessageById(chatJid: string, id: string): StoredMessage | undefined {
    const row = this.db
      .prepare(`SELECT * FROM messages WHERE chat_jid = ? AND id = ?`)
      .get(this.storedChatJid(chatJid, id) ?? chatJid, id) as MessageRow | undefined;
    return row ? this.rowToMessage(row) : undefined;
  }

  getChat(jid: string): StoredChat | undefined {
    return this.chats.get(jid);
  }

  getContact(jid: string): StoredContact | undefined {
    return this.contacts.get(jid);
  }

  /** Total messages in the durable archive (debug / tests). */
  get totalMessages(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS c FROM messages`).get() as { c: number }).c;
  }

  /**
   * Chats WhatsApp has told us about, whether or not their messages arrived.
   *
   * The chat list reaches a linked device long before message history does, so
   * this separates "the account is empty" from "the history push has not
   * delivered". Sealing a history sync complete on silence is only honest for
   * the first.
   */
  get totalChats(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS c FROM chats`).get() as { c: number }).c;
  }

  /** Pending (never-drained) dirty day-chats — used for logging only. */
  get dirtyCount(): number {
    return (
      this.db.prepare(`SELECT COUNT(*) AS c FROM dirty_days WHERE emit_seq IS NULL`).get() as {
        c: number;
      }
    ).c;
  }

  setChatKind(jid: string, kind: ChatKind, parentCommunityJid?: string): void {
    const existing = this.chats.get(jid) ?? { jid, name: jid, isGroup: true };
    const next: StoredChat = {
      ...existing,
      kind,
      parentCommunityJid: parentCommunityJid ?? existing.parentCommunityJid,
    };
    this.chats.set(jid, next);
    this.writeChat(next);
  }

  // ────────────────────────────── lifecycle ─────────────────────────────────

  /** Force a WAL checkpoint (e.g. before a long idle period). */
  flush(): void {
    try {
      this.db.pragma("wal_checkpoint(PASSIVE)");
    } catch {
      /* best-effort */
    }
  }

  /** Close the DB handle. MUST run before the account dir is removed. */
  close(): void {
    if (this.mediaRetryTimer) {
      clearTimeout(this.mediaRetryTimer);
      this.mediaRetryTimer = undefined;
    }
    try {
      this.db.close();
    } catch (err) {
      log.warn(`store.db close failed: ${toErrorMessage(err)}`);
    }
  }

  // ────────────────────────────── migration ─────────────────────────────────

  /**
   * One-shot import of the legacy `message-store.json` blob, then delete it.
   * Imports chats, contacts AND the residue messages (marked dirty so they
   * re-emit — residue can be never-emitted messages that exist only in the
   * JSON; dropping them would be silent loss). Maps the legacy
   * `historySyncComplete` boolean to the tri-state (true→complete,
   * false→interrupted — never silently `complete`, which would wrongly re-seal).
   * Gated on an absent `meta.user_version`, so it's a permanent no-op after the
   * first run and the branch is safely removable in a later release.
   */
  private maybeMigrateFromJson(): void {
    if (!this.dir) return;
    if (this.getMeta("user_version")) return; // already migrated / fresh-stamped
    const jsonPath = join(this.dir, "message-store.json");
    if (!existsSync(jsonPath)) {
      this.setMeta("user_version", String(SCHEMA_VERSION));
      return;
    }
    try {
      const state: LegacyPersistedState = JSON.parse(readFileSync(jsonPath, "utf-8"));
      const tx = this.db.transaction(() => {
        for (const chat of Object.values(state.chats ?? {})) this.writeChat(chat);
        for (const contact of Object.values(state.contacts ?? {})) {
          this.writeContact(contact);
          const mapping = deriveLidMapping(contact);
          if (mapping) this.stmts.upsertLid.run(mapping[0], mapping[1]);
        }
        // RAM maps aren't loaded yet during migration, so ensure chat rows and
        // backfill anchors directly via SQL — INSERT OR IGNORE never clobbers a
        // real chat row already written from state.chats above.
        const ensureChatStub = this.db.prepare(
          `INSERT OR IGNORE INTO chats (jid, name, is_group) VALUES (?, ?, ?)`,
        );
        let imported = 0;
        for (const byId of Object.values(state.messages ?? {})) {
          for (const m of Object.values(byId)) {
            ensureChatStub.run(m.chatJid, m.chatJid, m.chatJid.endsWith("@g.us") ? 1 : 0);
            this.stmts.insertMessage.run(this.messageParams(m));
            if (!m.deleted) this.markDirtyRow(m.chatJid, messageDate(m.timestamp));
            imported++;
          }
        }
        this.setMeta("history_sync_state", state.historySyncComplete ? "complete" : "interrupted");
        this.setMeta("user_version", String(SCHEMA_VERSION));
        log.info(`Migrated legacy message-store.json: ${imported} residue messages imported`);
      });
      tx();
      rmSync(jsonPath, { force: true });
    } catch (err) {
      log.warn(`Legacy JSON migration failed, starting fresh: ${toErrorMessage(err)}`);
      this.setMeta("user_version", String(SCHEMA_VERSION));
    }
  }
}
