// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  describeMessagePicture,
  isFileOfContent,
  isShownInline,
  computeContentHash,
  createLogger,
  deriveAttachmentStableId,
  extractSchemaOrgDatesFromHtml,
  formatAttachmentMarkers,
  htmlToMarkdown,
  isAutomatedSenderAddress,
  isAutoSubmittedGenerated,
  mailHeaderRelevancePenalty,
  mailPeopleMentions,
  resolveAttachmentConfig,
  resolveEffectiveMimeType,
  shouldExtractAttachment,
} from "@omnesis/core";
import {
  makeCursorValidator,
  openReadCycle,
  readCycleFrontier,
  SnapshotEnumeration,
  readAttachmentWithPicture,
  canReadContent,
} from "@omnesis/source-sdk";
import {
  SourceId,
  ProviderId,
  SyncError,
  DOCUMENT_CONTINUATION_MAX_PARTS,
  continuationExternalIds,
  isTransientSyncError,
  renderTextParts,
} from "@omnesis/types";
import type {
  AttachmentExtractionConfig,
  AttachmentExtractFn,
  AttachmentInfo,
  ExtractionResult,
} from "@omnesis/core";
import type {
  ContentPassPage,
  ReadCycle,
  SyncCursor,
  SyncOptions,
  SyncProgress,
  SyncResult,
  SourcePictures,
} from "@omnesis/source-sdk";
import type {
  DocumentInput,
  ProviderId as ProviderIdType,
  ResyncContent,
  SourceId as SourceIdType,
  SyncIssue,
  TextPart,
} from "@omnesis/types";

const log = createLogger("source:imap");
const PAGE_SIZE = 50;
const METADATA_PAGE_SIZE = 500;
/**
 * The most body text one document carries. A longer body continues in
 * further documents, so nothing of it is left out of the index.
 */
export const MAX_BODY_CHARS = 512 * 1024;
/**
 * The most of one message's text the collector downloads. A page's bodies are
 * held in memory together, so the read has a ceiling; it sits sixteen
 * documents' worth above {@link MAX_BODY_CHARS} so that mail a person wrote
 * or reads is never cut, and a message that does reach it is reported.
 */
export const MAX_BODY_FETCH_BYTES = 8 * 1024 * 1024;
/**
 * The most of a message's text a resync limited to some content downloads. It
 * reads the text only to tell an attached picture from one the message shows
 * inline, and to name the people an attachment came with.
 */
const CONTENT_PASS_BODY_BYTES = 256 * 1024;
const RETAINED_CLIENT_IDLE_MS = 30_000;
const MAX_MAILBOXES = 500;
const MAX_MAILBOX_LIST_BYTES = 8 * 1024 * 1024;
const MAX_UIDS_PER_MAILBOX = 250_000;
const MAX_SCANNED_UIDS = 500_000;
const MAX_PRESENT_IDS = 500_000;
const MAX_PEOPLE_PER_MESSAGE = 1_000;
const SKIPPED_SPECIAL_USES = new Set(["\\drafts", "\\junk", "\\trash"]);

export interface ImapAddress {
  name?: string;
  address: string;
}

export interface ImapEnvelope {
  subject?: string;
  date?: Date;
  from?: ImapAddress[];
  to?: ImapAddress[];
  cc?: ImapAddress[];
  bcc?: ImapAddress[];
  messageId?: string;
  inReplyTo?: string;
}

/**
 * One attachment part from BODYSTRUCTURE — metadata only, no bytes. `size` is
 * the encoded body size the server declares (null when it declares none);
 * it feeds both the extraction gate and the stable child id, so the paged
 * read and the snapshot enumeration agree without downloading anything.
 */
export interface ImapAttachmentPart {
  part: string;
  filename: string;
  mimeType: string;
  size: number | null;
  /** The part's `Content-ID`, which the HTML names it by when it shows it. */
  contentId?: string;
}

export interface ImapMessage {
  uid: number;
  envelope: ImapEnvelope;
  internalDate?: Date;
  references?: string[];
  /** Raw `List-Unsubscribe` header value, when the message carries one. */
  listUnsubscribe?: string;
  /** Raw RFC 3834 `Auto-Submitted` header value, when the message carries one. */
  autoSubmitted?: string;
  /** Raw `Precedence` header value, when the message carries one. */
  precedence?: string;
  /** Attachment parts discovered in BODYSTRUCTURE, deduplicated by (filename, size). */
  attachments?: ImapAttachmentPart[];
  text?: string;
  html?: string;
  truncated?: boolean;
}

export interface ImapMailbox {
  path: string;
  flags: ReadonlySet<string>;
  specialUse?: string;
}

export interface ImapMailboxState {
  uidValidity: string;
  uidNext: number;
}

export interface ImapMessageMetadata {
  uid: number;
  date?: Date;
  /** Present when metadata was fetched with `attachments: true`. */
  attachments?: ImapAttachmentPart[];
}

export interface ImapClient {
  connect(): Promise<void>;
  list(maxEntries: number, maxBytes: number): Promise<ImapMailbox[]>;
  open(path: string): Promise<ImapMailboxState>;
  search(query: { since?: Date; uid?: string }): Promise<number[]>;
  fetch(uids: number[], maxBytes: number): Promise<ImapMessage[]>;
  fetchMetadata(uids: number[], opts?: { attachments?: boolean }): Promise<ImapMessageMetadata[]>;
  /** Download one attachment part's decoded bytes, failing on truncation. */
  fetchAttachment(uid: number, part: string, maxBytes: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

export type ImapClientFactory = () => ImapClient;

export interface ImapEmailSourceOptions {
  attachmentConfig?: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies; see `SourcePictures`. */
  pictures?: SourcePictures;
  /**
   * The most ids one account's enumeration may name, across every mailbox.
   *
   * A runaway guard on the single `presentExternalIds` array this source
   * emits, not a capacity estimate — the default sits well above what any real
   * account produces. Overridable so the guard itself can be exercised: a
   * ceiling that no test can afford to reach is a guard nobody has watched
   * fire.
   */
  maxPresentIds?: number;
}

/**
 * What the cursor remembers about a message that is not one ordinary
 * document: how many documents its body took when more than one, whether
 * its text reached the download ceiling, and how many documents each
 * attachment's text took when more than one, by the attachment's stable id.
 */
export interface ImapLargeMessage {
  parts?: number;
  cut?: true;
  attachmentParts?: Record<string, number>;
}

export interface ImapEmailCursor extends SyncCursor {
  phase: "bootstrap" | "incremental";
  mailboxes: Record<string, { uidValidity: string; lastUid: number }>;
  /**
   * The messages that are not one ordinary document, by external id. The UID
   * cursor never reads a synced message again, so this is the only record of
   * the further documents a long body took; the snapshot names them from it.
   */
  largeMessages?: Record<string, ImapLargeMessage>;
  pendingMailboxPaths?: string[];
  /** When the walk or cycle this cursor is part-way through began, and what it could not read. */
  cycle?: ReadCycle;
  /**
   * When the last completed cycle began. The claim of completeness reaches
   * only this far: a message moved between two mailboxes while a cycle
   * reads them can be seen in neither, and the next cycle finds it.
   */
  lastCycleStartedAt?: string;
  activeMailbox?: {
    path: string;
    uidValidity: string;
    highWaterUid: number;
    afterUid: number;
  };
}

/**
 * Where a resync limited to some content stands. Mailboxes are walked by name
 * and messages newest first, so the mailbox and the last UID read say what is
 * left.
 */
interface ImapContentCursor {
  path: string;
  uidValidity?: string;
  beforeUid?: number;
}

/** One attachment that became a document. */
interface ImapAttachmentChild {
  filename: string;
  /** Absent for a picture that has a document though it holds no text. */
  extractionResult?: ExtractionResult;
  mimeType: string;
  sizeBytes: number | null;
}

export const validateImapEmailCursor = makeCursorValidator(isImapEmailCursor);

export class ImapEmailSource {
  readonly id: SourceIdType;
  readonly providerId: ProviderIdType;
  private readonly cutoff?: Date;
  private client?: ImapClient;
  private readonly closingClients = new WeakMap<ImapClient, Promise<void>>();
  private readonly pendingCloses = new Set<Promise<void>>();
  private pendingClient?: Promise<ImapClient>;
  private retainedCloseTimer?: ReturnType<typeof setTimeout>;
  private lifecycleGeneration = 0;
  private syncInFlight = false;

  private readonly attachmentConfig: AttachmentExtractionConfig;
  private readonly extractAttachment?: AttachmentExtractFn;
  private readonly pictures?: SourcePictures;
  private readonly maxPresentIds: number;

  constructor(
    sourceId: string,
    providerId: string,
    private readonly createClient: ImapClientFactory,
    dataCutoff?: string,
    options?: ImapEmailSourceOptions,
  ) {
    this.id = SourceId(sourceId);
    this.providerId = ProviderId(providerId);
    this.cutoff = dataCutoff ? new Date(dataCutoff) : undefined;
    this.attachmentConfig = options?.attachmentConfig ?? resolveAttachmentConfig();
    this.extractAttachment = options?.extractAttachment;
    this.pictures = options?.pictures;
    this.maxPresentIds = options?.maxPresentIds ?? MAX_PRESENT_IDS;
  }

  private attachmentsEnabled(): boolean {
    return this.attachmentConfig.enabled && this.extractAttachment !== undefined;
  }

  /**
   * A mail provider can prune messages under its own retention or mailbox-
   * expiry policy at any time, including before this account was ever
   * connected. IMAP gives no signal that this happened — a purged message
   * looks identical to one that never existed — so this source can never
   * vouch for holding a mailbox's full history back to its true beginning,
   * in bootstrap or in steady-state incremental sync alike.
   */
  private historyCoverage(phase: ImapEmailCursor["phase"], processed: number): SyncProgress {
    return {
      phase,
      processed,
      coverage: "unknown",
      detail:
        "Mail providers can delete old mail under their own retention rules, and the mail " +
        "protocol does not say whether they have. Omnesis removes what the mailbox removes, so older mail may not be here.",
    };
  }

  async sync(
    cursor: ImapEmailCursor | null,
    opts?: SyncOptions,
  ): Promise<SyncResult<ImapEmailCursor>> {
    opts?.signal?.throwIfAborted();
    if (this.syncInFlight) throw new Error("IMAP sync is already in progress");
    this.syncInFlight = true;
    try {
      const result = await this.syncOnce(cursor);
      opts?.signal?.throwIfAborted();
      return result;
    } finally {
      this.syncInFlight = false;
    }
  }

  /**
   * One page of a resync limited to pictures or PDFs. The server names every
   * message's attachments without sending them, so only messages holding one
   * asked for are fetched, and only those attachments are downloaded.
   */
  async syncContent(
    cursor: SyncCursor | null,
    { content, signal }: { content: ResyncContent; signal: AbortSignal },
  ): Promise<ContentPassPage> {
    const readable = canReadContent(content, {
      attachmentConfig: this.attachmentConfig,
      extractAttachment: this.extractAttachment,
      pictures: this.pictures,
    });
    if (!readable) return { documents: [], cursor: {}, hasMore: false, seen: 0, failed: 0 };
    signal.throwIfAborted();
    if (this.syncInFlight) throw new Error("IMAP sync is already in progress");
    this.syncInFlight = true;
    const client = await this.connectedClient().catch((error: unknown) => {
      this.syncInFlight = false;
      throw error;
    });
    let keepOpen = false;
    try {
      const page = await this.contentPage(client, cursor, content, signal);
      keepOpen = page.hasMore;
      return page;
    } finally {
      if (keepOpen) this.armRetainedClose(client);
      else await this.closeClient(client);
      this.syncInFlight = false;
    }
  }

  private async contentPage(
    client: ImapClient,
    cursor: SyncCursor | null,
    content: ResyncContent,
    signal: AbortSignal,
  ): Promise<ContentPassPage> {
    const page: ContentPassPage = { documents: [], cursor: {}, hasMore: false, seen: 0, failed: 0 };
    const at = typeof cursor?.path === "string" ? (cursor as unknown as ImapContentCursor) : null;
    const listed = (await client.list(MAX_MAILBOXES, MAX_MAILBOX_LIST_BYTES))
      .filter(isSelectableMailbox)
      .filter((mailbox) => at === null || mailbox.path >= at.path)
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    const [mailbox, next] = listed;
    if (!mailbox) return page;
    const { path } = mailbox;
    const goOn = (from: ImapContentCursor | undefined): ContentPassPage => ({
      ...page,
      hasMore: from !== undefined,
      cursor: { ...from },
    });

    const state = await client.open(path);
    const resumed = at?.path === path && at.uidValidity === state.uidValidity;
    const newest = Math.min(
      mailboxHighWaterUid(state),
      resumed && at.beforeUid !== undefined ? at.beforeUid - 1 : Number.MAX_SAFE_INTEGER,
    );
    const uids =
      newest > 0
        ? sortedBoundedUids(
            await client.search({
              ...(this.cutoff ? { since: serverSearchSince(this.cutoff) } : {}),
              uid: `1:${newest}`,
            }),
            0,
            newest,
          )
        : [];
    const looked = uids.slice(-METADATA_PAGE_SIZE);
    const metadata = uniqueMetadataByUid(
      looked.length > 0 ? await client.fetchMetadata(looked, { attachments: true }) : [],
    );
    const holding = looked.filter((uid) => {
      const row = metadata.get(uid);
      if (this.cutoff && !(row?.date && row.date.getTime() >= this.cutoff.getTime())) return false;
      return attachmentsOf(row?.attachments, content).length > 0;
    });
    const wanted = holding.slice(-PAGE_SIZE);
    const rows = wanted.length > 0 ? await client.fetch(wanted, CONTENT_PASS_BODY_BYTES) : [];
    for (const row of rows) {
      signal.throwIfAborted();
      const date = messageDate(row);
      if (!date) continue;
      const message = { ...row, attachments: attachmentsOf(row.attachments, content) };
      const messageId = externalId(path, state.uidValidity, row.uid);
      const read = await this.readAttachments(client, messageId, message, content === "pictures");
      page.seen += message.attachments.length;
      page.failed = (page.failed ?? 0) + read.failed;
      if (read.children.length === 0) continue;
      const [email] = this.messageDocuments(path, state.uidValidity, message, date, false, []);
      page.documents.push(...attachmentDocuments(email, read.children));
    }

    const beforeUid = holding.length > wanted.length ? wanted[0] : looked[0];
    return beforeUid !== undefined && beforeUid > uids[0]!
      ? goOn({ path, uidValidity: state.uidValidity, beforeUid })
      : goOn(next && { path: next.path });
  }

  private async syncOnce(cursor: ImapEmailCursor | null): Promise<SyncResult<ImapEmailCursor>> {
    const cycle = openReadCycle(
      cursor?.cycle,
      cursor?.pendingMailboxPaths !== undefined || cursor?.activeMailbox !== undefined,
    );
    const midCycle = { cycle, lastCycleStartedAt: cursor?.lastCycleStartedAt };
    const client = await this.connectedClient();
    let keepOpen = false;

    try {
      const listed = (await client.list(MAX_MAILBOXES, MAX_MAILBOX_LIST_BYTES)).filter(
        isSelectableMailbox,
      );
      if (listed.length > MAX_MAILBOXES) {
        throw new Error(`IMAP account exceeds safe mailbox limit (${MAX_MAILBOXES})`);
      }
      const listedByPath = new Map(listed.map((mailbox) => [mailbox.path, mailbox]));
      const mailboxes = Object.fromEntries(
        Object.entries(cursor?.mailboxes ?? {}).filter(([path]) => listedByPath.has(path)),
      );
      let pendingMailboxPaths = cursor?.pendingMailboxPaths
        ? cursor.pendingMailboxPaths.filter((path) => listedByPath.has(path))
        : listed.map((mailbox) => mailbox.path);
      let activeMailbox =
        cursor?.activeMailbox && listedByPath.has(cursor.activeMailbox.path)
          ? cursor.activeMailbox
          : undefined;
      if (cursor?.pendingMailboxPaths) {
        const represented = new Set([
          ...Object.keys(mailboxes),
          ...pendingMailboxPaths,
          ...(activeMailbox ? [activeMailbox.path] : []),
        ]);
        for (const mailbox of listed) {
          if (!represented.has(mailbox.path)) pendingMailboxPaths.push(mailbox.path);
        }
      }
      const documents: DocumentInput[] = [];
      const largeMessages: Record<string, ImapLargeMessage> = { ...cursor?.largeMessages };
      const large = (): Pick<ImapEmailCursor, "largeMessages"> =>
        Object.keys(largeMessages).length > 0 ? { largeMessages } : {};
      const path = activeMailbox?.path ?? pendingMailboxPaths[0];

      if (path) {
        const state = await client.open(path);
        const currentHighWaterUid = mailboxHighWaterUid(state);
        if (!activeMailbox || activeMailbox.uidValidity !== state.uidValidity) {
          const previous = mailboxes[path];
          const afterUid = previous?.uidValidity === state.uidValidity ? previous.lastUid : 0;
          if (afterUid > currentHighWaterUid) {
            throw new Error("IMAP cursor exceeds mailbox high-water UID");
          }
          activeMailbox = {
            path,
            uidValidity: state.uidValidity,
            highWaterUid: currentHighWaterUid,
            afterUid,
          };
        } else if (activeMailbox.highWaterUid > currentHighWaterUid) {
          throw new Error("IMAP active cursor exceeds mailbox high-water UID");
        }

        const { uidValidity, highWaterUid, afterUid } = activeMailbox;
        const uids =
          highWaterUid > afterUid
            ? await client.search(
                afterUid > 0
                  ? { uid: `${afterUid + 1}:${highWaterUid}` }
                  : {
                      ...(this.cutoff ? { since: serverSearchSince(this.cutoff) } : {}),
                      uid: `1:${highWaterUid}`,
                    },
              )
            : [];
        const remainingUids = sortedBoundedUids(uids, afterUid, highWaterUid);
        const pageUids = remainingUids.slice(0, PAGE_SIZE);
        const rows = pageUids.length > 0 ? await client.fetch(pageUids, MAX_BODY_FETCH_BYTES) : [];
        const rowsByUid = new Map<number, ImapMessage>();
        for (const row of rows) {
          if (rowsByUid.has(row.uid)) throw new Error("IMAP server returned duplicate fetched UID");
          rowsByUid.set(row.uid, row);
        }

        const sentMailbox = isSentMailbox(listedByPath.get(path));
        for (const uid of pageUids) {
          const row = rowsByUid.get(uid);
          if (!row) throw new Error(`IMAP server omitted requested UID ${uid} from ${path}`);
          const date = messageDate(row);
          if (!date) throw new Error("IMAP message has no valid date");
          if (this.cutoff && date.getTime() < this.cutoff.getTime()) continue;
          const normalized = await this.normalize(
            client,
            path,
            uidValidity,
            row,
            date,
            sentMailbox,
          );
          documents.push(...normalized);
          recordLargeMessage(largeMessages, normalized);
        }

        if (remainingUids.length > pageUids.length) {
          keepOpen = true;
          return {
            documents,
            deletedExternalIds: [],
            cursor: {
              phase: cursor?.phase ?? "bootstrap",
              mailboxes,
              pendingMailboxPaths,
              activeMailbox: {
                ...activeMailbox,
                afterUid: pageUids.at(-1) ?? afterUid,
              },
              ...midCycle,
              ...large(),
            },
            hasMore: true,
            progress: this.historyCoverage(cursor?.phase ?? "bootstrap", documents.length),
          };
        }

        mailboxes[path] = { uidValidity, lastUid: highWaterUid };
        pendingMailboxPaths = pendingMailboxPaths.filter((pending) => pending !== path);
        activeMailbox = undefined;
        if (pendingMailboxPaths.length > 0) {
          keepOpen = true;
          return {
            documents,
            deletedExternalIds: [],
            cursor: {
              phase: cursor?.phase ?? "bootstrap",
              mailboxes,
              pendingMailboxPaths,
              ...midCycle,
              ...large(),
            },
            hasMore: true,
            progress: this.historyCoverage(cursor?.phase ?? "bootstrap", documents.length),
          };
        }
      }

      const snapshot = await this.listPresentExternalIds(client, listed, mailboxes, largeMessages);
      const renumbered = snapshot.gaps.map((gap) => gap.partition);
      if (renumbered.length > 0) {
        // Every mailbox that moved has to be walked again from UID 1, so this
        // cycle is not over and nothing it found may be asserted: a claim, like
        // a snapshot, is only valid when the enumeration it describes is
        // complete, and the host refuses one on a page that says there is more.
        // The gain over aborting on the first mismatch is that every moved
        // mailbox is found in one pass and re-queued together, instead of one
        // per cycle.
        for (const path of renumbered) delete mailboxes[path];
        keepOpen = true;
        log.warn(snapshot.withheldReason() ?? "Snapshot withheld");
        return {
          documents,
          deletedExternalIds: [],
          cursor: {
            phase: "bootstrap",
            mailboxes,
            pendingMailboxPaths: renumbered,
            ...midCycle,
            ...large(),
          },
          hasMore: true,
          progress: this.historyCoverage("bootstrap", documents.length),
        };
      }
      const issue = snapshot.withheldIssue();
      const presentExternalIds = snapshot.result();
      // A complete enumeration is also the list of messages that still
      // exist: what it does not name is forgotten here, as the gateway
      // forgets its documents.
      if (presentExternalIds !== undefined && Object.keys(largeMessages).length > 0) {
        const present = new Set(presentExternalIds);
        for (const id of Object.keys(largeMessages)) {
          if (!present.has(id)) delete largeMessages[id];
        }
      }
      return {
        documents,
        deletedExternalIds: [],
        presentExternalIds,
        issues: [...(issue ? [issue] : []), ...cutIssues(largeMessages)],
        cursor: {
          phase: "incremental",
          mailboxes,
          lastCycleStartedAt: cycle?.startedAt,
          ...large(),
        },
        hasMore: false,
        // Every mailbox was asked for the messages above its last UID, in this
        // cycle and in the one before it, and a server that will not answer
        // fails the cycle instead of ending it.
        frontier: readCycleFrontier(cycle, cursor?.lastCycleStartedAt),
        progress: this.historyCoverage("incremental", documents.length),
      };
    } finally {
      if (keepOpen) this.armRetainedClose(client);
      else await this.closeClient(client);
    }
  }

  async suspend(): Promise<void> {
    await this.dispose();
  }

  resume(): Promise<void> {
    return Promise.resolve();
  }

  async dispose(): Promise<void> {
    this.lifecycleGeneration += 1;
    this.clearRetainedCloseTimer();
    const pending = this.pendingClient;
    await this.closeClient();
    if (pending) await pending.catch(() => undefined);
    await Promise.all(this.pendingCloses);
  }

  private async connectedClient(): Promise<ImapClient> {
    this.clearRetainedCloseTimer();
    if (this.client) return this.client;
    const generation = this.lifecycleGeneration;
    const client = this.createClient();
    const pending = (async () => {
      await client.connect();
      if (generation !== this.lifecycleGeneration) {
        throw new Error("IMAP source lifecycle changed during connect");
      }
      this.client = client;
      return client;
    })();
    this.pendingClient = pending;
    try {
      return await pending;
    } catch (error) {
      await this.closeClient(client);
      throw error;
    } finally {
      if (this.pendingClient === pending) this.pendingClient = undefined;
    }
  }

  private armRetainedClose(client: ImapClient): void {
    this.clearRetainedCloseTimer();
    this.retainedCloseTimer = setTimeout(() => {
      void this.closeClient(client);
    }, RETAINED_CLIENT_IDLE_MS);
    this.retainedCloseTimer.unref?.();
  }

  private clearRetainedCloseTimer(): void {
    if (this.retainedCloseTimer) clearTimeout(this.retainedCloseTimer);
    this.retainedCloseTimer = undefined;
  }

  private async closeClient(client = this.client): Promise<void> {
    if (!client) return;
    const existing = this.closingClients.get(client);
    if (existing) return existing;
    if (this.client === client) {
      this.client = undefined;
      this.clearRetainedCloseTimer();
    }
    const closing = (async () => {
      try {
        await client.close();
      } catch {
        log.warn("Failed to close IMAP connection");
      }
    })();
    this.closingClients.set(client, closing);
    this.pendingCloses.add(closing);
    try {
      await closing;
    } finally {
      this.pendingCloses.delete(closing);
    }
  }

  /**
   * Enumerate every selectable mailbox, one partition each.
   *
   * A mailbox whose UIDVALIDITY has moved since the paged read renumbered
   * every message in it, so the ids this cycle holds for it name nothing that
   * still exists. It is a declared gap, which withholds the account-wide
   * snapshot and tells the caller to walk it again from UID 1.
   *
   * The enumeration is what decides that, rather than an early return on the
   * first mismatch: a partition is vouched for only by being covered, so a
   * mailbox that returns early cannot be claimed by forgetting to exclude it,
   * and every mailbox that moved is found in one pass and re-queued together.
   *
   * There is no claim to make here. A moved mailbox has to be re-read before
   * this cycle can say anything, so the page that reports it is not the last
   * one — and an assertion about what exists is only valid on a page that ends
   * the enumeration it describes.
   */
  private async listPresentExternalIds(
    client: ImapClient,
    mailboxes: ImapMailbox[],
    expected: ImapEmailCursor["mailboxes"],
    largeMessages: Readonly<Record<string, ImapLargeMessage>>,
  ): Promise<SnapshotEnumeration> {
    // Every document a message's body took: the message's own id, then one
    // per further part the cursor recorded for it.
    const bodyIds = (messageId: string): string[] =>
      continuationExternalIds(messageId, largeMessages[messageId]?.parts ?? 1);
    const snapshot = new SnapshotEnumeration(mailboxes.map((mailbox) => mailbox.path));
    let scannedUids = 0;
    for (const mailbox of mailboxes) {
      const ids: string[] = [];
      // Read once per mailbox, not once per id: `size` rebuilds a set over every
      // id already covered, so consulting it inside the id loop is quadratic in
      // the account's message count — hours of blocked event loop on an account
      // anywhere near the caps below.
      const alreadyCovered = snapshot.size;
      const state = await client.open(mailbox.path);
      if (expected[mailbox.path]?.uidValidity !== state.uidValidity) {
        snapshot.gap(
          mailbox.path,
          expected[mailbox.path] === undefined
            ? "not in the cursor, so this cycle never read it"
            : "UIDVALIDITY moved since the paged read, so its messages are renumbered",
        );
        continue;
      }
      const highWaterUid = mailboxHighWaterUid(state);
      const uids =
        highWaterUid === 0
          ? []
          : await client.search({
              ...(this.cutoff ? { since: serverSearchSince(this.cutoff) } : {}),
              uid: `1:${highWaterUid}`,
            });
      const bounded = sortedBoundedUids(uids, 0, highWaterUid);
      scannedUids += bounded.length;
      if (scannedUids > MAX_SCANNED_UIDS) {
        throw new Error(`IMAP account exceeds safe scanned-UID limit (${MAX_SCANNED_UIDS})`);
      }
      // The snapshot must name every attachment child document or the
      // gateway sweeps it: the metadata pass reconstructs child ids from
      // BODYSTRUCTURE alone, through the same eligibility predicate the
      // paged read extracts with, without downloading any bytes. Two costs
      // are accepted deliberately: the pass re-fetches BODYSTRUCTURE for
      // every message each full cycle (the price of the deletion contract —
      // metadata only, no bodies), and child ids share the MAX_PRESENT_IDS
      // budget with message ids (they consume the same memory). Disabling
      // extraction stops naming children, so the sweep removes them; a later
      // re-enable needs a resync to rebuild them, since the UID cursor never
      // revisits synced messages.
      const wantAttachments = this.attachmentsEnabled();
      if (!this.cutoff && !wantAttachments) {
        for (const uid of bounded) {
          for (const id of bodyIds(externalId(mailbox.path, state.uidValidity, uid))) {
            ids.push(id);
            assertPresentIdLimit(alreadyCovered + ids.length, this.maxPresentIds);
          }
        }
        snapshot.cover(mailbox.path, ids);
        continue;
      }
      for (let offset = 0; offset < bounded.length; offset += METADATA_PAGE_SIZE) {
        const page = bounded.slice(offset, offset + METADATA_PAGE_SIZE);
        const metadata = await client.fetchMetadata(page, { attachments: wantAttachments });
        const byUid = uniqueMetadataByUid(metadata);
        for (const uid of page) {
          const row = byUid.get(uid);
          if (!row) throw new Error("IMAP server omitted requested metadata");
          if (this.cutoff) {
            if (!row.date || !Number.isFinite(row.date.getTime())) {
              throw new Error("IMAP message metadata has no valid date");
            }
            if (row.date.getTime() < this.cutoff.getTime()) continue;
          }
          const messageId = externalId(mailbox.path, state.uidValidity, uid);
          for (const id of bodyIds(messageId)) {
            ids.push(id);
            assertPresentIdLimit(alreadyCovered + ids.length, this.maxPresentIds);
          }
          for (const childId of this.attachmentChildIds(
            messageId,
            row.attachments,
            largeMessages[messageId]?.attachmentParts,
          )) {
            ids.push(childId);
            assertPresentIdLimit(alreadyCovered + ids.length, this.maxPresentIds);
          }
        }
      }
      // Covered only here, after the last page of this mailbox. Every earlier
      // exit — a renumbered mailbox, a server that omitted metadata, a cap —
      // leaves before it, so it cannot be claimed on a partial read.
      snapshot.cover(mailbox.path, ids);
    }
    return snapshot;
  }

  /**
   * Split the message's attachment parts into the ones the config extracts
   * and marker-only skips. The same predicate runs in the snapshot
   * enumeration, so a child document can never exist that the snapshot
   * would fail to name. Parts arrive deduplicated by (filename, size), so
   * `deriveAttachmentStableId`'s tie-group `seq` is always 0 here.
   */
  private classifyAttachments(parts: ImapAttachmentPart[] | undefined): {
    eligible: Array<{ part: ImapAttachmentPart; mimeType: string }>;
    skipped: AttachmentInfo[];
  } {
    const eligible: Array<{ part: ImapAttachmentPart; mimeType: string }> = [];
    const skipped: AttachmentInfo[] = [];
    if (!this.attachmentsEnabled() || !parts?.length) return { eligible, skipped };
    for (const part of parts) {
      // Recover the real type when the server sent a generic Content-Type.
      const mimeType = resolveEffectiveMimeType(part.filename, part.mimeType);
      const check = shouldExtractAttachment(mimeType, part.size, this.attachmentConfig);
      if (check.extract) {
        eligible.push({ part, mimeType });
      } else {
        skipped.push({
          filename: part.filename,
          mimeType,
          size: part.size,
          extracted: false,
          reason: check.reason,
        });
      }
    }
    return { eligible, skipped };
  }

  /**
   * The child documents of a message's eligible attachments: every part of
   * each, from the part counts the cursor recorded when it read them.
   */
  private attachmentChildIds(
    messageExternalId: string,
    parts: ImapAttachmentPart[] | undefined,
    recordedParts: Readonly<Record<string, number>> | undefined,
  ): string[] {
    return this.classifyAttachments(parts).eligible.flatMap(({ part, mimeType }) => {
      const stableId = deriveAttachmentStableId(part.filename, part.size, mimeType);
      // Read as an own property: the id is derived from a sender's filename.
      const count =
        recordedParts && Object.hasOwn(recordedParts, stableId) ? recordedParts[stableId] : 1;
      return attachmentDocumentIds(messageExternalId, stableId, count);
    });
  }

  private async normalize(
    client: ImapClient,
    mailbox: string,
    uidValidity: string,
    message: ImapMessage,
    date: Date,
    sentMailbox: boolean,
  ): Promise<DocumentInput[]> {
    const { infos, children } = await this.readAttachments(
      client,
      externalId(mailbox, uidValidity, message.uid),
      message,
    );
    if (message.truncated) {
      log.warn(
        `The text of UID ${message.uid} in ${mailbox} reached the ${MAX_BODY_FETCH_BYTES}-byte download limit; what follows it is not indexed`,
      );
    }
    const documents = this.messageDocuments(
      mailbox,
      uidValidity,
      message,
      date,
      sentMailbox,
      infos,
    );
    return [...documents, ...attachmentDocuments(documents[0], children)];
  }

  /**
   * Download a message's attachments and read them: what each came to, and
   * those that become documents. With `copyOnly`, a picture is handed over for
   * its small copy and its text is not read.
   */
  private async readAttachments(
    client: ImapClient,
    messageId: string,
    message: ImapMessage,
    copyOnly = false,
  ): Promise<{ infos: AttachmentInfo[]; children: ImapAttachmentChild[]; failed: number }> {
    const { eligible, skipped } = this.classifyAttachments(message.attachments);
    const infos: AttachmentInfo[] = [...skipped];
    const children: ImapAttachmentChild[] = [];
    let failed = skipped.length;
    for (const { part, mimeType } of eligible) {
      try {
        const data = await client.fetchAttachment(
          message.uid,
          part.part,
          this.attachmentConfig.maxSizeBytes,
        );
        const attachmentId = deriveAttachmentStableId(part.filename, part.size, mimeType);
        const { result, describe } = await readAttachmentWithPicture(
          { extractAttachment: this.extractAttachment!, pictures: this.pictures },
          {
            externalId: attachmentDocumentIds(messageId, attachmentId)[0]!,
            data,
            mimeType,
            maxTextLength: this.attachmentConfig.maxTextLength,
            inline: isShownInline(part.contentId, message.html),
            copyOnly,
          },
        );
        if (describe) {
          children.push({ filename: part.filename, mimeType, sizeBytes: part.size });
        }
        if (result?.noText) {
          // A successful extraction that found no text (a photo with nothing
          // to OCR) — a marker, and never an empty child document: a picture
          // worth keeping has one that says what it is.
          infos.push({
            filename: part.filename,
            mimeType,
            size: part.size,
            extracted: false,
            reason: "no-text",
            ...(describe ? { attachmentId } : {}),
          });
        } else if (result) {
          infos.push({
            filename: part.filename,
            mimeType,
            size: part.size,
            extracted: true,
          });
          children.push({
            filename: part.filename,
            extractionResult: result,
            mimeType,
            sizeBytes: part.size,
          });
        } else {
          if (!copyOnly) failed++;
          infos.push({
            filename: part.filename,
            mimeType,
            size: part.size,
            extracted: false,
            reason: "extraction-failed",
            ...(describe ? { attachmentId } : {}),
          });
        }
      } catch (error) {
        // A typed SyncError from the client is infrastructure — auth, network,
        // rate limit — and must fail the page so it retries, not get recorded
        // as a permanent per-attachment failure that advances the cursor past
        // the message forever (the Gmail lesson).
        if (error instanceof SyncError || isTransientSyncError(error)) throw error;
        log.warn(
          `Failed to extract attachment ${part.filename} from UID ${message.uid}: ${error instanceof Error ? error.message : String(error)}`,
        );
        failed++;
        infos.push({
          filename: part.filename,
          mimeType,
          size: part.size,
          extracted: false,
          reason: "download-failed",
        });
      }
    }
    return { infos, children, failed };
  }

  /** The documents of a message itself: one, or the parts of a long text. */
  private messageDocuments(
    mailbox: string,
    uidValidity: string,
    message: ImapMessage,
    date: Date,
    sentMailbox: boolean,
    attachmentInfos: AttachmentInfo[],
  ): [DocumentInput, ...DocumentInput[]] {
    const title = message.envelope.subject || "(no subject)";
    const body = message.text || (message.html ? htmlToMarkdown(message.html) : "");
    // Generic mail markers (see DocumentMetadata.bulkMail / .automatedSender):
    // shared consumers read these instead of re-deriving mail headers.
    const automatedSender =
      isAutoSubmittedGenerated(message.autoSubmitted) ||
      isAutomatedSenderAddress(message.envelope.from?.[0]?.address ?? "");
    // Typed scheduled/due promotion, shared with Gmail. The client
    // downloads the HTML sibling of a preferred plain part exactly so this
    // scan sees the markup transactional multipart/alternative mail carries.
    const schemaDates = message.html ? extractSchemaOrgDatesFromHtml(message.html) : {};
    const createdAt = date.toISOString();
    const stableId = externalId(mailbox, uidValidity, message.uid);
    const threadId =
      message.references?.[0] ??
      message.envelope.inReplyTo ??
      message.envelope.messageId ??
      stableId;
    const people = mailPeopleMentions(message.envelope, body, MAX_PEOPLE_PER_MESSAGE);
    const format = (addresses: ImapAddress[] | undefined) =>
      addresses?.map((address) =>
        address.name ? `${address.name} <${address.address}>` : address.address,
      );
    const from = format(message.envelope.from);
    const to = format(message.envelope.to);
    const cc = format(message.envelope.cc);

    const truncated = message.truncated ?? false;
    const partTitle = (part: number, parts: number): string =>
      part === 1 ? title : `${title} (part ${part} of ${parts})`;
    const rendered = renderTextParts({
      externalId: stableId,
      maxChars: MAX_BODY_CHARS,
      body,
      header: (part, parts) =>
        [
          `# ${partTitle(part, parts)}`,
          from?.length ? `**From:** ${from.join(", ")}` : "",
          to?.length ? `**To:** ${to.join(", ")}` : "",
          cc?.length ? `**Cc:** ${cc.join(", ")}` : "",
          `**Date:** ${createdAt}`,
          "---",
          // A message without a body ends at the rule.
          ...(body ? [""] : []),
        ]
          .filter((line, index, lines) => line !== "" || index === lines.length - 1)
          .join("\n"),
      // The attachment markers belong to the message once, with the list in
      // the first part's metadata.
      footer: (part) =>
        part === 1 && attachmentInfos.length > 0 ? formatAttachmentMarkers(attachmentInfos) : "",
    });
    const partDoc = ({ externalId: id, content, continuation, part, parts }: TextPart) => ({
      providerId: this.providerId,
      sourceId: this.id,
      externalId: id,
      ...(continuation ? { continuation } : {}),
      // The mailbox this message lives in. The path alone, without the
      // UIDVALIDITY the external id also carries: a renumbered mailbox is still
      // the same mailbox, and the next full read of it is what removes the
      // messages under the old numbering.
      //
      // Nothing narrows a snapshot to one mailbox today — this source's
      // enumeration runs only when every mailbox has drained, so a cycle that
      // cannot vouch for one of them has more work to do and may assert
      // nothing. The key is here because the day that changes, a claim can only
      // reach documents that already say which mailbox they are in, and a key
      // that appears on the day it is first needed reaches none of them.
      partitionKey: mailbox,
      title: partTitle(part, parts),
      content,
      contentHash: computeContentHash(content),
      metadata: {
        tags: [mailbox],
        documentType: "email",
        relevanceScore: computeRelevanceScore(message, sentMailbox),
        ...(message.listUnsubscribe ? { bulkMail: true } : {}),
        ...(automatedSender ? { automatedSender: true } : {}),
        ...(schemaDates.scheduledAt ? { scheduledAt: schemaDates.scheduledAt } : {}),
        ...(schemaDates.dueAt ? { dueAt: schemaDates.dueAt } : {}),
        people,
        extra: {
          mailbox,
          uid: message.uid,
          uidValidity,
          internetMessageId: message.envelope.messageId,
          inReplyTo: message.envelope.inReplyTo,
          references: message.references,
          threadId,
          truncated,
          ...(part === 1 && attachmentInfos.length > 0 ? { attachments: attachmentInfos } : {}),
        },
      },
      sourceCreatedAt: createdAt,
      sourceUpdatedAt: createdAt,
    });
    return rendered.map((part): DocumentInput => partDoc(part)) as [
      DocumentInput,
      ...DocumentInput[],
    ];
  }
}

/** The documents of a message's attachments: their text, or a picture's description. */
function attachmentDocuments(
  email: DocumentInput,
  children: readonly ImapAttachmentChild[],
): DocumentInput[] {
  return children.flatMap(({ filename, extractionResult, ...meta }) =>
    extractionResult
      ? buildAttachmentDocuments(email, filename, extractionResult, meta)
      : [
          buildMediaAttachmentDocument(email, filename, {
            ...meta,
            description: describeMessagePicture(email, meta.mimeType),
          }),
        ],
  );
}

/** Those of a message's attachments that are pictures, or PDFs. */
function attachmentsOf(
  parts: readonly ImapAttachmentPart[] | undefined,
  content: ResyncContent,
): ImapAttachmentPart[] {
  return (parts ?? []).filter((part) =>
    isFileOfContent(resolveEffectiveMimeType(part.filename, part.mimeType), content),
  );
}

export function isImapEmailCursor(value: unknown): value is ImapEmailCursor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const cursor = value as Record<string, unknown>;
  if (cursor.phase !== "bootstrap" && cursor.phase !== "incremental") return false;
  if (
    !cursor.mailboxes ||
    typeof cursor.mailboxes !== "object" ||
    Array.isArray(cursor.mailboxes)
  ) {
    return false;
  }
  for (const entry of Object.values(cursor.mailboxes)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const mailbox = entry as Record<string, unknown>;
    if (typeof mailbox.uidValidity !== "string" || mailbox.uidValidity.length === 0) return false;
    if (!isUid(mailbox.lastUid)) return false;
  }
  if (cursor.largeMessages !== undefined) {
    if (
      !cursor.largeMessages ||
      typeof cursor.largeMessages !== "object" ||
      Array.isArray(cursor.largeMessages)
    ) {
      return false;
    }
    for (const entry of Object.values(cursor.largeMessages)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
      const { parts, cut, attachmentParts } = entry as Record<string, unknown>;
      if (parts !== undefined && !isPartCount(parts)) return false;
      if (cut !== undefined && cut !== true) return false;
      if (attachmentParts !== undefined) {
        if (
          !attachmentParts ||
          typeof attachmentParts !== "object" ||
          Array.isArray(attachmentParts) ||
          !Object.values(attachmentParts).every(isPartCount)
        ) {
          return false;
        }
      }
    }
  }
  if (cursor.pendingMailboxPaths !== undefined) {
    if (
      !Array.isArray(cursor.pendingMailboxPaths) ||
      cursor.pendingMailboxPaths.some((path) => typeof path !== "string" || path.length === 0)
    ) {
      return false;
    }
  }
  if (cursor.activeMailbox !== undefined) {
    if (!cursor.activeMailbox || typeof cursor.activeMailbox !== "object") return false;
    const active = cursor.activeMailbox as Record<string, unknown>;
    if (typeof active.path !== "string" || active.path.length === 0) return false;
    if (typeof active.uidValidity !== "string" || active.uidValidity.length === 0) return false;
    if (!isUid(active.highWaterUid) || !isUid(active.afterUid)) return false;
    if (active.afterUid > active.highWaterUid) return false;
  }
  return true;
}

function mailboxHighWaterUid(state: ImapMailboxState): number {
  if (
    typeof state.uidValidity !== "string" ||
    state.uidValidity.length > 128 ||
    !/^(?:[a-f0-9]{16}:)?[1-9]\d*$/.test(state.uidValidity)
  ) {
    throw new Error("IMAP server returned invalid UIDVALIDITY");
  }
  if (!Number.isSafeInteger(state.uidNext) || state.uidNext < 1) {
    throw new Error("IMAP server returned invalid UIDNEXT");
  }
  return state.uidNext - 1;
}

function isUid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSelectableMailbox(mailbox: ImapMailbox): boolean {
  if ([...mailbox.flags].some((flag) => flag.toLowerCase() === "\\noselect")) return false;
  return !mailbox.specialUse || !SKIPPED_SPECIAL_USES.has(mailbox.specialUse.toLowerCase());
}

/**
 * Widen a cutoff into the SINCE a server search may safely prefilter with.
 *
 * RFC 3501 SINCE compares only the INTERNALDATE's calendar day — in the
 * server's own timezone, ignoring time — so passing the cutoff instant
 * verbatim can NARROW the search: a message stored at 23:00 the previous
 * server-local day whose instant is past the cutoff would be excluded, and
 * on the snapshot path an exclusion is a deletion order for a message the
 * page loop ingested. Two days of slack covers every timezone plus the day
 * truncation in both directions; the exact instant filter always runs
 * client-side against the fetched date.
 */
function serverSearchSince(cutoff: Date): Date {
  return new Date(cutoff.getTime() - 48 * 60 * 60 * 1000);
}

function isSentMailbox(mailbox: ImapMailbox | undefined): boolean {
  return mailbox?.specialUse?.toLowerCase() === "\\sent";
}

/**
 * Mirror of the Gmail header-signal weights. IMAP has no label taxonomy; the
 * sent mailbox is the one positive signal taken. `\Flagged` (Gmail's STARRED,
 * +0.15) is deliberately skipped, not unavailable: the UID cursor never
 * revisits a synced message, so a flag set after sync would go stale anyway.
 */
function computeRelevanceScore(message: ImapMessage, sentMailbox: boolean): number {
  let score = 0.5;
  if (sentMailbox) score += 0.4;
  score += mailHeaderRelevancePenalty(message);
  return Math.max(0, Math.min(1, score));
}

function uniqueMetadataByUid(rows: ImapMessageMetadata[]): Map<number, ImapMessageMetadata> {
  const byUid = new Map<number, ImapMessageMetadata>();
  for (const row of rows) {
    if (byUid.has(row.uid)) throw new Error("IMAP server returned duplicate metadata UID");
    byUid.set(row.uid, row);
  }
  return byUid;
}

function sortedBoundedUids(uids: number[], afterUid: number, highWaterUid: number): number[] {
  if (uids.length > MAX_UIDS_PER_MAILBOX) {
    throw new Error(`IMAP mailbox exceeds safe UID limit (${MAX_UIDS_PER_MAILBOX})`);
  }
  const seen = new Set<number>();
  for (const uid of uids) {
    if (!Number.isSafeInteger(uid) || uid <= 0) {
      throw new Error("IMAP server returned invalid UID");
    }
    if (seen.has(uid)) throw new Error("IMAP server returned duplicate UID");
    if (uid <= afterUid || uid > highWaterUid) {
      throw new Error("IMAP server returned UID outside requested range");
    }
    seen.add(uid);
  }
  return [...seen].sort((a, b) => a - b);
}

function assertPresentIdLimit(count: number, limit: number): void {
  if (count > limit) {
    throw new Error(`IMAP account exceeds safe snapshot limit (${limit})`);
  }
}

/** Whether a stored value is the part count of something that took more than one document. */
function isPartCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 2 &&
    value <= DOCUMENT_CONTINUATION_MAX_PARTS
  );
}

// Known bug: #96 — a message moved between folders gets a new id, so a move reads as a create plus a delete.
/**
 * Record what a message's documents say the cursor must remember, or forget
 * the message when it and each of its attachments is one ordinary document.
 * The first document is the message; an attachment whose text took several
 * documents is counted from its first part.
 */
function recordLargeMessage(
  largeMessages: Record<string, ImapLargeMessage>,
  documents: readonly DocumentInput[],
): void {
  const emailDoc = documents[0];
  if (!emailDoc) return;
  const parts = emailDoc.continuation?.parts ?? 1;
  const cut = emailDoc.metadata.extra?.truncated === true;
  const childPrefix = `${emailDoc.externalId}/att/`;
  const attachmentParts: Record<string, number> = {};
  for (const doc of documents) {
    const split = doc.continuation;
    if (!split || split.part !== 1 || split.parts === 1) continue;
    if (!doc.externalId.startsWith(childPrefix)) continue;
    attachmentParts[doc.externalId.slice(childPrefix.length)] = split.parts;
  }
  const splitAttachments = Object.keys(attachmentParts).length > 0;
  if (parts > 1 || cut || splitAttachments) {
    largeMessages[emailDoc.externalId] = {
      ...(parts > 1 ? { parts } : {}),
      ...(cut ? { cut: true as const } : {}),
      ...(splitAttachments ? { attachmentParts } : {}),
    };
  } else {
    delete largeMessages[emailDoc.externalId];
  }
}

/** The messages whose text reached the download ceiling, as the issue an operator sees. */
function cutIssues(largeMessages: Readonly<Record<string, ImapLargeMessage>>): SyncIssue[] {
  const count = Object.values(largeMessages).filter((entry) => entry.cut).length;
  if (count === 0) return [];
  return [
    {
      scope: "item",
      kind: "unknown",
      code: "imap-oversized-message",
      count,
      message: `${count} message${count === 1 ? " has" : "s have"} more than ${MAX_BODY_FETCH_BYTES / (1024 * 1024)} MiB of text. ${count === 1 ? "Its" : "Their"} text is indexed up to that point; the rest is not.`,
    },
  ];
}

function externalId(mailbox: string, uidValidity: string, uid: number): string {
  return `${Buffer.from(mailbox).toString("base64url")}:${uidValidity}:${uid}`;
}

function messageDate(message: ImapMessage): Date | undefined {
  const date = message.internalDate ?? message.envelope.date;
  return date && Number.isFinite(date.getTime()) ? date : undefined;
}
