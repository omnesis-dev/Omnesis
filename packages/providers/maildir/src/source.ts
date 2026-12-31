// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Maildir sync cycle.
 *
 * Each cycle walks the tree, then works through three stages, as many pages
 * as each needs:
 *
 * 1. **Scan.** Files the index has not seen are opened far enough to read
 *    their headers, which names the message each holds. Scan pages carry no
 *    documents.
 * 2. **Emit.** Every message whose folders or flags differ from what was last
 *    emitted — a new message, a label added in Gmail, a message starred — is
 *    parsed in full and emitted.
 * 3. **Snapshot.** The final page names every message still on disk, which is
 *    how a deletion reaches the gateway: a Maildir records none, a message is
 *    simply no longer there.
 *
 * A message stored in several folders is one document tagged with all of
 * them, and is gone only when its last copy is.
 *
 * The walk and the list of messages to emit are kept in memory between the
 * pages of one cycle, so a cycle over a large tree lists it once rather than
 * once per page. They are rebuilt whenever the cursor a page receives is not
 * the one the previous page returned.
 */

import { randomUUID, createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "@omnesis/core";
import { SnapshotEnumeration, canReadContent, isCollectionBlocked } from "@omnesis/source-sdk";
import { SourceId, ProviderId, SyncError } from "@omnesis/types";
import { MaildirIndex } from "./index-store.js";
import { folderTag, tooLargeError, walkMaildir } from "./layout.js";
import { MAX_MESSAGE_BYTES, parseMessageFile, scanMessage } from "./message.js";
import {
  emittedDocumentIds,
  isAttachmentOf,
  normalizeMessage,
  readAttachmentsOfContent,
} from "./normalizer.js";
import type { AttachmentExtractionConfig, AttachmentExtractFn } from "@omnesis/core";
import type {
  ContentPassPage,
  SyncCursor,
  SyncOptions,
  SyncProgress,
  SyncResult,
  SourcePictures,
} from "@omnesis/source-sdk";
import type { DocumentInput, ResyncContent, SyncIssue } from "@omnesis/types";
import type { EmittedAttachment, EmittedRow, FileRow } from "./index-store.js";
import type { MaildirWalk, WalkLimits } from "./layout.js";
import type { MessagePlacement, NormalizeContext } from "./normalizer.js";

const log = createLogger("source:maildir");

/**
 * What the emitted documents mean. Part of every message's signature, so
 * raising it re-emits every message on the next cycle — reusing what its
 * attachments gave last time.
 */
const MAILDIR_OUTPUT_REVISION = 7;
/**
 * What attachment documents mean. Raising it, like changing the attachment
 * settings, re-extracts every attachment, which for images means OCR; raise it
 * only for a change to how attachments are read.
 */
const MAILDIR_ATTACHMENT_REVISION = 2;

const DEFAULT_LIMITS: MaildirLimits = {
  maxMailboxes: 2_000,
  maxFiles: 1_000_000,
  maxPresentIds: 1_000_000,
  emitPageSize: 50,
  scanPageSize: 500,
};
/**
 * The snapshot partition standing for files the cycle could not name. Not a
 * folder id: those are relative paths, and this cannot be one.
 */
const UNNAMED_FILES = "\0unnamed";
/** How long a cycle's walk may be reused between its pages. */
const PLAN_TTL_MS = 10 * 60 * 1000;
/**
 * How long one sync may run before it ends and leaves the rest to the next.
 * A first sync of a large tree reads every file and extracts every
 * attachment; the host stops a sync that runs too long, and a sync that ends
 * on its own instead keeps its committed pages and reports no error. The
 * index remembers what was read and emitted, so the next sync continues.
 */
const SYNC_BUDGET_MS = 20 * 60 * 1000;
/** Messages one page of a resync limited to some content parses. */
const PASS_MESSAGES_PER_PAGE = 20;

export interface MaildirLimits extends WalkLimits {
  /**
   * The most ids one snapshot may name. A runaway guard, overridable so a test
   * can watch it fire.
   */
  maxPresentIds: number;
  emitPageSize: number;
  scanPageSize: number;
}

/**
 * What the gateway stores for this source.
 *
 * `generation` names one run of the source from an empty corpus; `seq` counts
 * its pages. Together they say which rows of the local emission record the
 * gateway has committed — see `MaildirIndex`.
 */
export interface MaildirCursor extends SyncCursor {
  generation: string;
  seq: number;
}

export interface MaildirSourceOptions {
  sourceId: string;
  providerId: string;
  root: string;
  exclude: readonly string[];
  /** Where the local index lives; `:memory:` keeps it for this process only. */
  indexPath: string;
  dataCutoff?: string;
  attachmentConfig: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies; see `SourcePictures`. */
  pictures?: SourcePictures;
  limits?: Partial<MaildirLimits>;
  now?: () => number;
}

interface PlanEntry extends MessagePlacement {
  /** The copies to read, in order: the first that opens and parses is used. */
  paths: string[];
  signature: string;
  contentFingerprint: string;
  /** What was last emitted for its attachments, when the settings deciding them are unchanged. */
  reuse?: EmittedAttachment[];
  /** What was last emitted for its attachments, whatever the settings were then. */
  earlier?: EmittedAttachment[];
}

/** The folders of a walk, by mailbox id. */
interface Mailboxes {
  mailboxDirs: Map<string, string>;
  mailboxNames: Map<string, string>;
  sentMailboxes: Set<string>;
}

/** A message with attachments a resync limited to some content asks for. */
interface PassEntry extends MessagePlacement {
  paths: string[];
  attachments: EmittedAttachment[];
  wanted: number;
}

/** Where a resync limited to some content stands: the last message it read. */
interface PassPosition {
  dateMs: number;
  key: string;
}

interface CyclePlan extends Mailboxes {
  generation: string;
  /** The cursor seq the next page must arrive with for this plan to still apply. */
  seq: number;
  builtAt: number;
  walk: MaildirWalk;
  /** Files the index has not read yet, in the order the scan stage reads them. */
  unscanned: FileRow[];
  /** How many files this cycle could not read; reported once, on the final page. */
  unreadableFiles: number;
  permissionDenied?: true;
  /** Of those, how many the index could not name, because their headers never read. */
  unnamedFiles: number;
  pending?: PlanEntry[];
  cycleTotal?: number;
  bootstrap: boolean;
}

function fileKey(mailboxId: string, uniq: string): string {
  return `${mailboxId}\0${uniq}`;
}

function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function isAccessError(err: unknown): boolean {
  const code = errorCode(err);
  return code === "EACCES" || code === "EPERM";
}

function isGoneError(err: unknown): boolean {
  const code = errorCode(err);
  return code === "ENOENT" || code === "ENOTDIR";
}

function mailboxesOf(walk: MaildirWalk): Mailboxes {
  return {
    mailboxDirs: new Map(walk.mailboxes.map((m) => [m.id, m.dir])),
    mailboxNames: new Map(walk.mailboxes.map((m) => [m.id, m.name])),
    sentMailboxes: new Set(walk.mailboxes.filter((m) => m.sent).map((m) => m.id)),
  };
}

function passPosition(cursor: SyncCursor | null): PassPosition | undefined {
  const { dateMs, key } = cursor ?? {};
  return typeof dateMs === "number" && typeof key === "string" ? { dateMs, key } : undefined;
}

/** Newest first; a message sent at the same moment as another keeps one place. */
function comparePass(a: PassPosition, b: PassPosition): number {
  return b.dateMs - a.dateMs || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/** The files that hold each message, by its key. */
function byMessage(files: readonly FileRow[]): Map<string, FileRow[]> {
  const byKey = new Map<string, FileRow[]>();
  for (const file of files) {
    if (file.key === null) continue;
    const list = byKey.get(file.key);
    if (list) list.push(file);
    else byKey.set(file.key, [file]);
  }
  return byKey;
}

/** Everything that decides a message's emitted documents, beside its own text. */
function messageSignature(
  { folders, sent, flagged, answered }: MessagePlacement,
  fingerprint: string,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([MAILDIR_OUTPUT_REVISION, fingerprint, folders, sent, flagged, answered]),
    )
    .digest("hex")
    .slice(0, 32);
}

export function isMaildirCursor(value: unknown): value is MaildirCursor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const cursor = value as Record<string, unknown>;
  return (
    typeof cursor.generation === "string" &&
    cursor.generation.length > 0 &&
    cursor.generation.length <= 64 &&
    typeof cursor.seq === "number" &&
    Number.isSafeInteger(cursor.seq) &&
    cursor.seq >= 0
  );
}

export class MaildirSource {
  readonly id: SourceId;
  readonly providerId: ProviderId;
  private readonly limits: MaildirLimits;
  private readonly cutoffMs?: number;
  private readonly ctx: NormalizeContext;
  private readonly now: () => number;
  private index?: MaildirIndex;
  private plan?: CyclePlan;
  /** What a resync limited to some content still has to read, after the page that returned `at`. */
  private pass?: { content: ResyncContent; at: PassPosition; entries: PassEntry[] };
  /** Bumped by a resync, so a page still being built for the old run cannot record anything. */
  private epoch = 0;
  private syncInFlight = false;
  private pagePermissionDenied = false;
  /** When the current sync's first page began; unset between syncs. */
  private syncStartedAt: number | undefined;

  constructor(private readonly options: MaildirSourceOptions) {
    this.id = SourceId(options.sourceId);
    this.providerId = ProviderId(options.providerId);
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    const cutoffMs = options.dataCutoff ? new Date(options.dataCutoff).getTime() : Number.NaN;
    this.cutoffMs = Number.isFinite(cutoffMs) ? cutoffMs : undefined;
    this.ctx = {
      sourceId: this.id,
      providerId: this.providerId,
      attachmentConfig: options.attachmentConfig,
      extractAttachment: options.extractAttachment,
      pictures: options.pictures,
    };
    this.now = options.now ?? Date.now;
  }

  onResync(): void {
    this.epoch += 1;
    this.plan = undefined;
  }

  dispose(): Promise<void> {
    this.plan = undefined;
    this.pass = undefined;
    this.index?.close();
    this.index = undefined;
    return Promise.resolve();
  }

  private openIndex(): MaildirIndex {
    this.index ??= new MaildirIndex(this.options.indexPath);
    return this.index;
  }

  async sync(cursor: MaildirCursor | null, opts?: SyncOptions): Promise<SyncResult<MaildirCursor>> {
    opts?.signal?.throwIfAborted();
    if (this.syncInFlight) {
      throw new SyncError("transient", "A Maildir sync is already in progress for this source");
    }
    this.syncInFlight = true;
    this.pass = undefined;
    this.pagePermissionDenied = false;
    this.syncStartedAt ??= this.now();
    try {
      const page = await this.syncPage(cursor, opts?.signal);
      if (!page.hasMore) this.syncStartedAt = undefined;
      return this.pagePermissionDenied ? { ...page, permissionDenied: true } : page;
    } catch (err) {
      this.plan = undefined;
      this.syncStartedAt = undefined;
      throw err;
    } finally {
      this.syncInFlight = false;
    }
  }

  /**
   * One page of a resync limited to pictures or PDFs, newest first. The index
   * knows which messages carry one, so only their files are opened. What the
   * pass adds is noted with the message, whose own documents are not sent
   * again: its documents at once, so a snapshot names them, and that the file
   * was read once the page is committed. The source's cursor and its snapshot
   * are left to the ordinary syncs.
   */
  async syncContent(
    cursor: SyncCursor | null,
    { content, signal }: { content: ResyncContent; signal: AbortSignal },
  ): Promise<ContentPassPage> {
    const page: ContentPassPage = { documents: [], cursor: {}, hasMore: false, seen: 0, failed: 0 };
    if (!canReadContent(content, this.ctx)) return page;
    if (this.syncInFlight) {
      throw new SyncError("transient", "A Maildir sync is already in progress for this source");
    }
    this.syncInFlight = true;
    const { epoch } = this;
    try {
      const at = passPosition(cursor);
      const pass = this.pass;
      const entries =
        pass?.content === content && at && comparePass(pass.at, at) === 0
          ? pass.entries
          : this.passEntries(content, at);
      this.pass = undefined;
      const read = new Map<string, EmittedAttachment[]>();
      page.committed = () => {
        if (epoch !== this.epoch) return;
        for (const [key, attachments] of read) this.index?.recordAttachments(key, attachments);
      };
      for (const entry of entries.splice(0, PASS_MESSAGES_PER_PAGE)) {
        signal.throwIfAborted();
        const { documents, recorded, failed } = await this.readForPass(entry, content);
        if (epoch !== this.epoch) {
          throw new SyncError(
            "transient",
            "The Maildir source was restarted while this page was being built",
          );
        }
        if (recorded) {
          this.openIndex().recordAttachments(entry.key, recorded.named);
          read.set(entry.key, recorded.attachments);
        }
        page.documents.push(...documents);
        page.seen += entry.wanted;
        page.failed = (page.failed ?? 0) + failed;
        page.cursor = { dateMs: entry.dateMs, key: entry.key };
      }
      if (entries.length === 0) return { ...page, cursor: {} };
      this.pass = { content, at: passPosition(page.cursor)!, entries };
      return { ...page, hasMore: true };
    } finally {
      this.syncInFlight = false;
    }
  }

  /** The emitted messages that carry a picture, or a PDF, and come after `at`. */
  private passEntries(content: ResyncContent, at: PassPosition | undefined): PassEntry[] {
    const index = this.openIndex();
    const wanted = new Map<string, { attachments: EmittedAttachment[]; count: number }>();
    for (const { key, attachments } of index.allEmitted().values()) {
      const count = attachments.filter((a) => isAttachmentOf(a, content)).length;
      if (count > 0) wanted.set(key, { attachments, count });
    }
    if (wanted.size === 0) return [];
    const mailboxes = mailboxesOf(
      walkMaildir(this.options.root, this.options.exclude, this.limits),
    );
    const files = index
      .messageFiles()
      .filter(
        ({ key, mailboxId }) => wanted.has(key ?? "") && mailboxes.mailboxDirs.has(mailboxId),
      );
    const entries: PassEntry[] = [];
    for (const [key, copies] of byMessage(files)) {
      const { attachments, count } = wanted.get(key)!;
      const entry = { ...this.placement(mailboxes, key, copies), attachments, wanted: count };
      if (this.cutoffMs !== undefined && entry.dateMs < this.cutoffMs) continue;
      if (at === undefined || comparePass(at, entry) < 0) entries.push(entry);
    }
    return entries.sort(comparePass);
  }

  /** Read one message's pictures or PDFs from the first of its copies that opens and parses. */
  private async readForPass(
    entry: PassEntry,
    content: ResyncContent,
  ): ReturnType<typeof readAttachmentsOfContent> {
    for (const path of entry.paths) {
      let parsed;
      try {
        parsed = await parseMessageFile(path);
      } catch (err) {
        log.debug(
          `Cannot read a message file: ${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      return readAttachmentsOfContent(parsed, entry, this.ctx, content, entry.attachments);
    }
    return { documents: [], failed: entry.wanted };
  }

  private async syncPage(
    cursor: MaildirCursor | null,
    signal: AbortSignal | undefined,
  ): Promise<SyncResult<MaildirCursor>> {
    const epoch = this.epoch;
    const generation = cursor?.generation ?? randomUUID();
    const committedSeq = cursor?.seq ?? 0;
    const next: MaildirCursor = { generation, seq: committedSeq + 1 };
    const index = this.openIndex();
    index.alignWithCursor(generation, committedSeq);

    const plan = this.currentPlan(generation, committedSeq, cursor === null, index);
    this.pagePermissionDenied =
      plan.permissionDenied === true || plan.walk.permissionDenied === true;
    plan.seq = next.seq;
    this.plan = plan;

    // Stage 1: name every file the index has not seen.
    if (plan.unscanned.length > 0) {
      const batch = plan.unscanned.splice(0, this.limits.scanPageSize);
      await this.scan(batch, plan, index, signal);
      const progress: SyncProgress = {
        phase: plan.bootstrap ? "bootstrap" : "incremental",
        processed: 0,
        detail: `Reading message headers: ${plan.unscanned.length} left`,
      };
      if (this.budgetSpent()) return this.pauseCycle(next, [], progress);
      return { documents: [], deletedExternalIds: [], cursor: next, hasMore: true, progress };
    }

    // Stage 2: emit what changed.
    plan.pending ??= this.buildPending(plan, index);
    plan.cycleTotal ??= plan.pending.length;
    const batch = plan.pending.splice(0, this.limits.emitPageSize);
    const documents: DocumentInput[] = [];
    const rows: EmittedRow[] = [];
    for (const entry of batch) {
      signal?.throwIfAborted();
      const emitted = await this.emit(entry, next.seq, plan);
      if (!emitted) continue;
      documents.push(...emitted.documents);
      rows.push(emitted.row);
    }
    const hasMore = plan.pending.length > 0;

    // Stage 3, on the last page: name what is still there.
    let snapshot: SnapshotEnumeration | undefined;
    let oversized = 0;
    let forget: string[] = [];
    if (!hasMore) {
      const built = this.buildSnapshot(plan, index, rows);
      snapshot = built.snapshot;
      oversized = built.oversized;
      forget = built.forget;
    }

    signal?.throwIfAborted();
    if (epoch !== this.epoch) {
      throw new SyncError(
        "transient",
        "The Maildir source was restarted while this page was being built",
      );
    }
    index.recordEmissions(generation, rows, forget);
    if (!hasMore) this.plan = undefined;

    // The position in this cycle's queue, which a page past messages that
    // write nothing still advances.
    const progress: SyncProgress = {
      phase: plan.bootstrap ? "bootstrap" : "incremental",
      processed: plan.cycleTotal - plan.pending.length,
      total: plan.cycleTotal,
    };
    if (hasMore) {
      if (this.budgetSpent()) return this.pauseCycle(next, documents, progress);
      return { documents, deletedExternalIds: [], cursor: next, hasMore: true, progress };
    }
    const issue = snapshot!.withheldIssue();
    if (issue) log.warn(snapshot!.withheldReason() ?? "Snapshot withheld");
    if (plan.unreadableFiles > 0) {
      log.warn(
        `${plan.unreadableFiles} message file(s) under ${this.options.root} could not be read this cycle; they are retried on the next one`,
      );
    }
    return {
      documents,
      deletedExternalIds: [],
      presentExternalIds: snapshot!.result(),
      issues: [...(issue ? [issue] : []), ...oversizedIssues(oversized)],
      cursor: next,
      hasMore: false,
      ...(plan.unreadableFiles > 0
        ? { frontier: { gaps: ["Message files that could not be opened"] } }
        : {}),
      progress,
    };
  }

  private budgetSpent(): boolean {
    return this.syncStartedAt !== undefined && this.now() - this.syncStartedAt >= SYNC_BUDGET_MS;
  }

  /**
   * End this sync before its cycle is done: the page is committed as usual,
   * no snapshot is sent, and the next sync starts from a fresh walk and
   * carries on from what the index recorded.
   */
  private pauseCycle(
    next: MaildirCursor,
    documents: DocumentInput[],
    progress: SyncProgress,
  ): SyncResult<MaildirCursor> {
    this.plan = undefined;
    log.info(
      `Sync of ${this.options.root} paused after ${Math.round(SYNC_BUDGET_MS / 60_000)} minutes; the next sync continues it`,
    );
    progress.detail = `${progress.detail ?? "Syncing"}; continues on the next sync`;
    return {
      documents,
      deletedExternalIds: [],
      cursor: next,
      hasMore: false,
      frontier: { gaps: ["Messages still waiting to be read"] },
      progress,
    };
  }

  /** The plan this page continues, or a fresh one built from a new walk. */
  private currentPlan(
    generation: string,
    committedSeq: number,
    bootstrap: boolean,
    index: MaildirIndex,
  ): CyclePlan {
    const existing = this.plan;
    if (
      existing &&
      existing.generation === generation &&
      existing.seq === committedSeq &&
      this.now() - existing.builtAt < PLAN_TTL_MS
    ) {
      return existing;
    }
    const walk = walkMaildir(this.options.root, this.options.exclude, this.limits);
    const plan: CyclePlan = {
      generation,
      seq: committedSeq,
      builtAt: this.now(),
      walk,
      ...mailboxesOf(walk),
      unscanned: [],
      unreadableFiles: 0,
      unnamedFiles: 0,
      bootstrap,
    };
    this.reconcile(plan, index);
    plan.unscanned = index.unscannedFiles().filter((file) => plan.mailboxDirs.has(file.mailboxId));
    return plan;
  }

  /**
   * Whether a mailbox sits under a folder the walk could not list — the
   * folder itself, or anything inside it. A gap on the root mailbox (`""`)
   * covers that mailbox alone: the root itself always lists, or the walk
   * throws.
   */
  private isInGap(plan: CyclePlan, mailboxId: string): boolean {
    return plan.walk.gaps.some(
      (gap) =>
        gap.mailboxId === mailboxId ||
        (gap.mailboxId !== "" && mailboxId.startsWith(`${gap.mailboxId}/`)),
    );
  }

  /**
   * Bring the index's file table in line with the walk. A file under a gap is
   * kept as it was: the walk could not see it, which says nothing about
   * whether it is still there.
   */
  private reconcile(plan: CyclePlan, index: MaildirIndex): void {
    const known = new Map(index.allFiles().map((row) => [fileKey(row.mailboxId, row.uniq), row]));
    const upserts: MaildirWalk["files"] = [];
    const seen = new Set<string>();
    for (const file of plan.walk.files) {
      const id = fileKey(file.mailboxId, file.uniq);
      seen.add(id);
      const row = known.get(id);
      if (
        !row ||
        row.relPath !== file.relPath ||
        row.version !== file.version ||
        (file.flags !== null && row.flags !== file.flags)
      ) {
        upserts.push(file);
      }
    }
    const removals: Array<{ mailboxId: string; uniq: string }> = [];
    for (const [id, row] of known) {
      if (seen.has(id) || this.isInGap(plan, row.mailboxId)) continue;
      removals.push({ mailboxId: row.mailboxId, uniq: row.uniq });
    }
    index.applyListing(upserts, removals);
  }

  private filePath(plan: Mailboxes, file: Pick<FileRow, "mailboxId" | "relPath">): string {
    return join(plan.mailboxDirs.get(file.mailboxId)!, file.relPath);
  }

  private async scan(
    batch: FileRow[],
    plan: CyclePlan,
    index: MaildirIndex,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const scans: Array<{
      mailboxId: string;
      uniq: string;
      key: string;
      dateMs: number;
      flags?: string;
    }> = [];
    for (const file of batch) {
      signal?.throwIfAborted();
      const path = this.filePath(plan, file);
      try {
        const scanned = await scanMessage(
          path,
          file.mailboxId,
          file.uniq,
          () => lstatSync(path).mtimeMs,
          file.version !== "",
        );
        scans.push({ mailboxId: file.mailboxId, uniq: file.uniq, ...scanned });
      } catch (err) {
        if (isCollectionBlocked(err)) {
          plan.permissionDenied = true;
          this.pagePermissionDenied = true;
        }
        // A file that will not open stays unread in the index and is tried
        // again next cycle; one that moved since the walk is found where it
        // went by the next walk. Either could be the only copy left of a
        // message already emitted — the new copy of a message just moved to
        // another folder — which the snapshot must not read as deleted.
        plan.unnamedFiles += 1;
        if (!isGoneError(err)) {
          plan.unreadableFiles += 1;
          log.debug(
            `Cannot read a message in ${plan.mailboxNames.get(file.mailboxId) ?? file.mailboxId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
    index.recordScans(scans);
  }

  /** What decides a message's attachment documents: how they are read, and the settings. */
  private attachmentFingerprint(): string {
    return JSON.stringify({
      revision: MAILDIR_ATTACHMENT_REVISION,
      attachments: this.ctx.extractAttachment ? this.ctx.attachmentConfig : null,
    });
  }

  /** Group the indexed files by message and list the messages whose emitted form is out of date. */
  private buildPending(plan: CyclePlan, index: MaildirIndex): PlanEntry[] {
    const emitted = index.allEmitted();
    const fingerprint = this.attachmentFingerprint();
    const pending: PlanEntry[] = [];
    for (const [key, files] of byMessage(index.messageFiles())) {
      // A message with a copy under a gap is left as it was: its folder list
      // would be missing the one that could not be read.
      if (
        files.some(
          (file) => !plan.mailboxDirs.has(file.mailboxId) || this.isInGap(plan, file.mailboxId),
        )
      ) {
        continue;
      }
      const placement = this.placement(plan, key, files);
      const entry: PlanEntry = {
        ...placement,
        signature: messageSignature(placement, fingerprint),
        contentFingerprint: fingerprint,
      };
      if (this.cutoffMs !== undefined && entry.dateMs < this.cutoffMs) continue;
      const prior = emitted.get(key);
      if (prior?.signature === entry.signature) continue;
      if (prior?.contentFingerprint === fingerprint) entry.reuse = prior.attachments;
      entry.earlier = prior?.attachments;
      pending.push(entry);
    }
    // Oldest first, so an interrupted bootstrap has filled in history in order.
    pending.sort((a, b) => a.dateMs - b.dateMs || a.key.localeCompare(b.key));
    return pending;
  }

  /** Where a message's copies are and what their folders and flags say of it. */
  private placement(
    plan: Mailboxes,
    key: string,
    files: FileRow[],
  ): MessagePlacement & { paths: string[] } {
    const named = files
      .map((file) => ({ file, name: plan.mailboxNames.get(file.mailboxId)! }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.file.uniq.localeCompare(b.file.uniq));
    const sent = files.some((file) => plan.sentMailboxes.has(file.mailboxId));
    const flagged = files.some((file) => file.flags.includes("F"));
    const answered = files.some((file) => file.flags.includes("R"));
    const tags = new Set(
      named.map((n) => folderTag(n.name)).filter((tag): tag is string => tag !== null),
    );
    // A flag is the star wherever the folders do not already say so.
    if (flagged) tags.add("STARRED");
    const folders = [...tags].sort();
    const dateMs = Math.min(...files.map((file) => file.dateMs ?? Number.POSITIVE_INFINITY));
    return {
      key,
      folders,
      sent,
      flagged,
      answered,
      dateMs: Number.isFinite(dateMs) ? dateMs : 0,
      paths: named.map((n) => this.filePath(plan, n.file)),
    };
  }

  /**
   * Parse one message and build its documents.
   *
   * Tries each copy in turn and returns nothing when none opens and parses:
   * every copy moved since the walk, the process may not read them, or they
   * are not mail. Nothing is recorded then, so what was last emitted for the
   * message stands — the snapshot keeps naming it from the index while any
   * copy is on disk — and it is tried again next cycle.
   */
  private async emit(
    entry: PlanEntry,
    seq: number,
    plan: CyclePlan,
  ): Promise<{ documents: DocumentInput[]; row: EmittedRow } | undefined> {
    for (const path of entry.paths) {
      let parsed;
      try {
        parsed = await parseMessageFile(path);
      } catch (err) {
        if (isCollectionBlocked(err)) {
          plan.permissionDenied = true;
          this.pagePermissionDenied = true;
        }
        if (!isGoneError(err)) {
          plan.unreadableFiles += 1;
          log.debug(
            `Cannot read a message file${isAccessError(err) ? "" : " as mail"}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        continue;
      }
      const normalized = await normalizeMessage(
        parsed,
        entry,
        this.ctx,
        entry.reuse,
        entry.earlier,
      );
      return {
        documents: normalized.documents,
        row: {
          key: entry.key,
          signature: entry.signature,
          contentFingerprint: entry.contentFingerprint,
          seq,
          attachments: normalized.attachments,
          ...(normalized.parts > 1 ? { parts: normalized.parts } : {}),
          ...(normalized.oversized ? { oversized: true as const } : {}),
        },
      };
    }
    return undefined;
  }

  /**
   * Name every message still on disk, one partition per folder.
   *
   * A message is named when it has a copy in a folder that listed and was
   * ever emitted: one that a resync could not read again is still there.
   * Messages the index remembers emitting but that no file holds any more
   * are forgotten here; the snapshot's silence about them is what deletes
   * them.
   */
  private buildSnapshot(
    plan: CyclePlan,
    index: MaildirIndex,
    pageRows: EmittedRow[],
  ): { snapshot: SnapshotEnumeration; forget: string[]; oversized: number } {
    const emitted = index.allEmitted();
    for (const row of pageRows) emitted.set(row.key, row);
    const files = index.messageFiles().filter((file) => file.key !== null);
    // A message's date is its earliest copy's, as the emit stage decided it.
    const keyDates = new Map<string, number>();
    for (const file of files) {
      const date = file.dateMs ?? 0;
      keyDates.set(file.key!, Math.min(keyDates.get(file.key!) ?? date, date));
    }
    const vanished = [...emitted.keys()].filter((key) => !keyDates.has(key));
    // A message the index can no longer place may be in a file this cycle
    // could not name. Until every file is named, it is neither forgotten nor
    // left out.
    const unnamed = plan.unnamedFiles > 0 && vanished.length > 0;

    const gaps = [
      ...plan.walk.gaps,
      ...(unnamed
        ? [{ mailboxId: UNNAMED_FILES, reason: "some message files could not be read" }]
        : []),
    ];
    const partitions = [...plan.walk.mailboxes.map((m) => m.id), ...gaps.map((g) => g.mailboxId)];
    const snapshot = new SnapshotEnumeration(new Set(partitions));
    const gapped = new Set<string>();
    for (const gap of gaps) {
      if (gapped.has(gap.mailboxId)) continue;
      gapped.add(gap.mailboxId);
      snapshot.gap(gap.mailboxId, gap.reason);
    }

    const byMailbox = new Map<string, string[]>();
    const named = new Set<string>();
    const oversized = new Set<string>();
    for (const file of files) {
      const key = file.key!;
      if (!plan.mailboxDirs.has(file.mailboxId) || this.isInGap(plan, file.mailboxId)) continue;
      if (this.cutoffMs !== undefined && keyDates.get(key)! < this.cutoffMs) continue;
      const row = emitted.get(key);
      if (!row) continue;
      const ids = emittedDocumentIds(key, row);
      if (row.oversized) oversized.add(key);
      for (const id of ids) named.add(id);
      if (named.size > this.limits.maxPresentIds) {
        throw tooLargeError(
          `The Maildir at ${this.options.root} names more than ${this.limits.maxPresentIds} documents`,
        );
      }
      const list = byMailbox.get(file.mailboxId);
      if (list) list.push(...ids);
      else byMailbox.set(file.mailboxId, ids);
    }
    for (const mailbox of plan.walk.mailboxes) {
      if (gapped.has(mailbox.id)) continue;
      snapshot.cover(mailbox.id, byMailbox.get(mailbox.id) ?? []);
    }
    return { snapshot, forget: unnamed ? [] : vanished, oversized: oversized.size };
  }
}

/**
 * The messages whose files are larger than the parse reads, as the issue an
 * operator sees for as long as they are on disk.
 */
function oversizedIssues(count: number): SyncIssue[] {
  if (count === 0) return [];
  return [
    {
      scope: "item",
      kind: "unknown",
      code: "maildir-oversized-message",
      count,
      message: `${count} message${count === 1 ? " is" : "s are"} larger than ${MAX_MESSAGE_BYTES / (1024 * 1024)} MiB. ${count === 1 ? "Its" : "Their"} text is indexed from the part of the file that was read, and ${count === 1 ? "its" : "their"} attachments are not.`,
    },
  ];
}
