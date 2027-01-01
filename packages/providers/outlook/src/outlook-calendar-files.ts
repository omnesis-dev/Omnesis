// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files attached to Outlook events.
 *
 * Graph says only that an event has attachments; their names take one request
 * and their bytes one each. An occurrence has the attachments of its series,
 * so they are asked of the series master, once, and their documents hang from
 * one occurrence, the carrier; the others show the names.
 *
 * The names are asked for while events are listed. The bytes are read
 * afterwards, a few files per page and a bounded number per sync, and what is
 * left waits for the next one. The sync cursor records what was read.
 */

import {
  createLogger,
  deriveAttachmentStableId,
  isInlineDecorationImage,
  isTransientSyncError,
  resolveEffectiveMimeType,
  shouldExtractAttachment,
  toErrorMessage,
  type AttachmentExtractFn,
  type AttachmentExtractionConfig,
  type AttachmentInfo,
} from "@omnesis/core";
import { encodedJsonBytes, type SourcePictures } from "@omnesis/source-sdk";
import { SyncError, type DocumentInput } from "@omnesis/types";
import { AuthError, isAboutOneItem, type GraphRequestOptions } from "./graph-client.js";
import {
  attachmentDocuments,
  isFileAttachment,
  isReferenceAttachment,
  listAttachments,
  readAttachments,
  type OutlookFile,
} from "./outlook-normalizer.js";
import type { CalendarGraphClientLike, GraphEvent } from "./outlook-calendar-types.js";
import type { GraphReferenceAttachment } from "./outlook-types.js";

const log = createLogger("source:outlook-calendar:files");

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Files read in one sync page, and in one sync. */
const FILES_PER_PAGE = 10;
const FILES_PER_SYNC = 60;
/** A page stops reading files once their documents weigh this much. */
const PAGE_BYTES = 8 * 1024 * 1024;
/** The longest one attempt at a request for attachments may take. */
const REQUEST_TIMEOUT_MS = 2 * MINUTE_MS;
/** The waits after the first, second, … failed attempt at an event's files; the last one repeats. */
const RETRY_WAITS_MS = [10 * MINUTE_MS, HOUR_MS, 6 * HOUR_MS, DAY_MS, 7 * DAY_MS];
/** Other occurrences remembered as able to carry a series' files. */
const SPARE_CARRIERS = 8;

/** What can come out otherwise when it is tried again. */
const RETRIED: ReadonlySet<AttachmentInfo["reason"]> = new Set([
  "download-failed",
  "extraction-failed",
  "unavailable",
]);

/** What an attachment list is asked for: everything but the bytes. */
const LIST_SELECT = "id,name,contentType,size,isInline";

/** What the frontier calls the files that are still to be read. */
export const UNREAD_FILES_GAP = "Files attached to events";

/** One attachment of an event, as the cursor records it. */
export interface RecordedFile {
  /** Graph's id for the attachment, which serves only to ask for it. */
  ref: string;
  name: string;
  type: string;
  size: number | null;
  url?: string;
  inline?: true;
  /** Set once its text was read. */
  read?: true;
  why?: NonNullable<AttachmentInfo["reason"]>;
  /** Attachment id of the document that describes it, when it holds no text. */
  described?: string;
}

/** The attachments of an event of its own, or of a series. */
export interface RecordedAttachments {
  /** For an edited occurrence, the key of its series. A file both have is read for the series. */
  series?: string;
  /** `lastModifiedDateTime` of that event or master when the names were asked for. */
  stamp?: string;
  files: RecordedFile[];
  /** External id of the event their documents hang from. */
  on?: string;
  /** Other events of the series, which can take over. */
  spare?: string[];
  /** What their documents' ids add to the carrier's. */
  children?: string[];
  /** When to go on reading them, in epoch milliseconds; absent once nothing is left. */
  due?: number;
  /** Failed attempts in a row. */
  tries?: number;
}

/** What the calendar cursor carries for the files of events. Every field is optional. */
export interface EventFilesState {
  /** By `calendarId:eventId`, or `calendarId:masterId` for a series. */
  attachments?: Record<string, RecordedAttachments>;
  /** Set from the full enumeration on that first noted the files of events. */
  filesListed?: true;
  /** Files read so far in this sync; the whole allowance once Graph was busy or out of reach. */
  filesRead?: number;
}

export interface EventFilesOptions {
  graph: CalendarGraphClientLike;
  attachmentConfig?: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  pictures?: SourcePictures;
  now: () => number;
}

/** An event as its document, given what to say of its files. */
export type EventDocument = (attachments: AttachmentInfo[]) => DocumentInput;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The recorded attachments; an entry that is not one is left out and asked for again. */
function readEntries(stored: unknown): Map<string, RecordedAttachments> {
  const entries = new Map<string, RecordedAttachments>();
  if (!isRecord(stored)) return entries;
  for (const [key, entry] of Object.entries(stored)) {
    if (!isRecord(entry) || !Array.isArray(entry.files)) continue;
    const files = entry.files.every(
      (file) =>
        isRecord(file) &&
        typeof file.ref === "string" &&
        typeof file.name === "string" &&
        typeof file.type === "string",
    );
    const lists = [entry.spare, entry.children].every(
      (list) =>
        list === undefined || (Array.isArray(list) && list.every((id) => typeof id === "string")),
    );
    if (files && lists) entries.set(key, structuredClone(entry) as unknown as RecordedAttachments);
  }
  return entries;
}

/**
 * Ask Graph for something of one event. `/me/events` addresses the account's
 * own mailbox, so an event on a calendar shared in from another one is not
 * there; the calendar-scoped route reaches it. Second rather than first
 * because the mailbox route works for every calendar the account owns.
 */
export async function askOfEvent<T>(
  calendarId: string,
  eventId: string,
  ask: (path: string) => Promise<T>,
): Promise<T> {
  const event = `events/${encodeURIComponent(eventId)}`;
  try {
    return await ask(`/me/${event}`);
  } catch (error) {
    if (isTransientSyncError(error) || error instanceof AuthError) throw error;
    return ask(`/me/calendars/${encodeURIComponent(calendarId)}/${event}`);
  }
}

/** What files with one name, size and type share; their documents' ids start with it. */
const baseIdOf = ({ name, size, type }: RecordedFile): string =>
  deriveAttachmentStableId(name, size, type);

/** The files of one account's events, as one sync page finds and leaves them. */
export class EventFiles {
  private readonly entries: Map<string, RecordedAttachments>;
  private listed: boolean;
  private filesRead: number;
  private readonly deleted = new Set<string>();
  /** Undefined when files are not read. What is recorded is then kept as it is. */
  private readonly reader?: {
    attachmentConfig: AttachmentExtractionConfig;
    extractAttachment: AttachmentExtractFn;
    pictures?: SourcePictures;
  };
  private readonly request: GraphRequestOptions;

  constructor(
    private readonly options: EventFilesOptions,
    state: EventFilesState,
    private readonly signal: AbortSignal | undefined,
  ) {
    const { attachmentConfig, extractAttachment, pictures } = options;
    if (attachmentConfig?.enabled && extractAttachment) {
      this.reader = { attachmentConfig, extractAttachment, pictures };
    }
    this.entries = readEntries(state.attachments);
    this.listed = state.filesListed === true;
    this.filesRead = typeof state.filesRead === "number" ? state.filesRead : 0;
    this.request = { signal, timeoutMs: REQUEST_TIMEOUT_MS };
  }

  /** The fields the cursor keeps. */
  state(): EventFilesState {
    return {
      ...(this.entries.size > 0 ? { attachments: Object.fromEntries(this.entries) } : {}),
      ...(this.listed && this.reader ? { filesListed: true as const } : {}),
      ...(this.filesRead > 0 ? { filesRead: this.filesRead } : {}),
    };
  }

  /** The ids of the documents this page took back. */
  deletedExternalIds(): string[] {
    return [...this.deleted];
  }

  /** Whether events were indexed before their files were noted, which takes a full enumeration. */
  needsListing(): boolean {
    return this.reader !== undefined && !this.listed;
  }

  /** A full enumeration begins, which notes the files of every event. */
  startedOver(): void {
    this.listed = true;
  }

  /** Whether files still have a page to read in this sync. */
  hasWork(): boolean {
    return (
      this.reader !== undefined && this.filesRead < FILES_PER_SYNC && this.dueKeys().length > 0
    );
  }

  /** The sync is over: what it could not read yet, and the count starts again. */
  finish(): string[] {
    this.filesRead = 0;
    const waiting = [...this.entries.values()].some(
      (entry) =>
        entry.stamp === undefined ||
        entry.files.some(
          (file) => this.isUnread(entry, file) && (!file.why || file.why === "download-failed"),
        ),
    );
    return this.reader && waiting ? [UNREAD_FILES_GAP] : [];
  }

  /**
   * Note the attachments of an event just listed, and take back the documents
   * of those it lost. `master` is the series master of an occurrence.
   */
  async note(
    calendarId: string,
    event: GraphEvent,
    master: GraphEvent | null,
  ): Promise<AttachmentInfo[]> {
    if (!this.reader) return [];
    const on = `${calendarId}:${event.id}`;
    // An occurrence has the attachments of its series. One that was edited
    // says for itself, and may have files of its own.
    const inherits =
      master !== null &&
      (event.hasAttachments === undefined ||
        (event.type === "occurrence" && master.hasAttachments === true));
    const entry = await this.noteOwner(calendarId, inherits ? master : event, on);
    if (entry && !inherits && event.seriesMasterId) {
      entry.series = `${calendarId}:${event.seriesMasterId}`;
    }
    for (const [key, other] of [...this.entries]) {
      if (other !== entry) this.withdraw(key, other, on);
    }
    return this.infos(calendarId, event, entry);
  }

  /** Note what a listed series master says of files already recorded for its occurrences. */
  async noteSeries(calendarId: string, master: GraphEvent): Promise<void> {
    const before = this.entries.get(`${calendarId}:${master.id}`);
    if (!this.reader || !before) return;
    const { files } = before;
    const entry = await this.noteOwner(calendarId, master);
    // The occurrence that carries them is written again with their new names.
    if (entry && entry.files !== files) entry.due ??= 0;
  }

  /** The event is gone, and the gateway removes its files' documents with it. */
  cancelled(on: string): void {
    for (const [key, entry] of [...this.entries]) {
      if (entry.on === on) delete entry.children;
      this.withdraw(key, entry, on);
    }
  }

  /**
   * Forget the events a finished enumeration did not find. `calendars` are the
   * ones it read in full. The gateway deletes what the snapshot leaves out.
   */
  reconcile(present: ReadonlySet<string>, calendars: readonly string[]): void {
    for (const [key, entry] of [...this.entries]) {
      if (!calendars.some((id) => key.startsWith(`${id}:`))) continue;
      entry.spare = entry.spare?.filter((id) => present.has(id));
      if (entry.on !== undefined && !present.has(entry.on)) {
        delete entry.children;
        this.replaceCarrier(key, entry);
      }
    }
  }

  /** The ids of the documents hanging from these events, for a snapshot that names the events. */
  childIds(events: readonly string[]): string[] {
    const present = new Set(events);
    return [...this.entries.values()].flatMap(({ on, children }) =>
      on !== undefined && present.has(on) ? (children ?? []).map((id) => `${on}/att/${id}`) : [],
    );
  }

  /**
   * Read a page of files. `find` gives an event as Graph has it now: null when
   * its calendar left the account. Each event is returned again, saying what
   * its files came to, followed by their documents.
   */
  async readPage(
    find: (
      calendarId: string,
      eventId: string,
      request: GraphRequestOptions,
    ) => Promise<EventDocument | null>,
  ): Promise<DocumentInput[]> {
    const documents: DocumentInput[] = [];
    const limit = Math.min(this.filesRead + FILES_PER_PAGE, FILES_PER_SYNC);
    let bytes = 0;
    for (const key of this.dueKeys()) {
      if (this.filesRead >= limit || bytes > PAGE_BYTES) break;
      const entry = this.entries.get(key)!;
      try {
        const read = await this.readEntry(key, entry, find);
        for (const document of read) bytes += encodedJsonBytes(document);
        documents.push(...read);
      } catch (error) {
        this.signal?.throwIfAborted();
        if (error instanceof AuthError) throw error;
        log.debug(`The files of an event were not read: ${toErrorMessage(error)}`);
        this.retryLater(entry, error);
        // Graph is busy or out of reach, as it would be for the next one.
        if (isTransientSyncError(error)) this.filesRead = FILES_PER_SYNC;
      }
    }
    for (const { externalId } of documents) this.deleted.delete(externalId);
    return documents;
  }

  // ── Names ──────────────────────────────────────────────────────────

  /**
   * The entry of an event that has attachments of its own, or of a series,
   * with `on` noted as able to carry them; null when it has none.
   */
  private async noteOwner(
    calendarId: string,
    owner: GraphEvent,
    on?: string,
  ): Promise<RecordedAttachments | null> {
    const key = `${calendarId}:${owner.id}`;
    let entry = this.entries.get(key);
    // A change can arrive without the fields it did not touch.
    const has = owner.hasAttachments ?? entry !== undefined;
    if (!has) {
      if (entry) {
        this.takeBack(entry);
        this.entries.delete(key);
      }
      return null;
    }
    if (!entry) {
      entry = { files: [] };
      this.entries.set(key, entry);
    }
    if (on !== undefined) {
      entry.on ??= on;
      if (entry.on !== on && !entry.spare?.includes(on)) {
        entry.spare = [...(entry.spare ?? []), on].slice(-SPARE_CARRIERS);
      }
    }
    // A listing that failed is asked for again in its turn, not once per occurrence.
    const waits = entry.stamp === undefined && entry.due !== undefined;
    if (waits || entry.stamp === (owner.lastModifiedDateTime ?? "")) {
      // The names are known, or wait for their turn.
    } else if (this.filesRead >= FILES_PER_SYNC) {
      delete entry.stamp;
      entry.due ??= 0;
    } else {
      try {
        await this.listFiles(calendarId, owner, entry);
      } catch (error) {
        this.signal?.throwIfAborted();
        if (error instanceof AuthError) throw error;
        log.debug(`The attachments of an event were not listed: ${toErrorMessage(error)}`);
        delete entry.stamp;
        this.retryLater(entry, error);
        if (isTransientSyncError(error)) this.filesRead = FILES_PER_SYNC;
      }
    }
    for (const file of entry.files) {
      // The settings that left it out may have changed since.
      if (file.why !== "type-excluded" && file.why !== "too-large") continue;
      if (!shouldExtractAttachment(file.type, file.size, this.reader!.attachmentConfig).extract) {
        continue;
      }
      delete file.why;
    }
    if (entry.files.some((file) => this.isUnread(entry, file))) entry.due ??= 0;
    return entry;
  }

  /** Ask Graph for the names of an event's attachments, keeping what was read of each. */
  private async listFiles(
    calendarId: string,
    owner: GraphEvent,
    entry: RecordedAttachments,
  ): Promise<void> {
    const listed = await askOfEvent(calendarId, owner.id, async (path) => {
      const attachments = await listAttachments(
        this.options.graph,
        path,
        `?$select=${LIST_SELECT}`,
        this.request,
      );
      const files: RecordedFile[] = [];
      for (const attachment of attachments) {
        const { id: ref, name, size = null } = attachment;
        if (isReferenceAttachment(attachment)) {
          files.push({
            ref,
            name,
            type: attachment.contentType ?? "application/x-onedrive-reference",
            size,
            why: "reference-only",
            ...(await this.linkOf(`${path}/attachments/${encodeURIComponent(ref)}`)),
          });
        } else if (isFileAttachment(attachment)) {
          const inline = attachment.isInline === true;
          const type = resolveEffectiveMimeType(name, attachment.contentType);
          // A logo in the signature of an invitation is nobody's attachment.
          if (isInlineDecorationImage({ mimeType: type, size, inline }, undefined)) continue;
          files.push({ ref, name, type, size, ...(inline ? { inline } : {}) });
        }
      }
      return files;
    });

    const countOf = (files: readonly RecordedFile[], base: string): number =>
      files.filter((file) => baseIdOf(file) === base).length;
    const before = entry.files;
    const kept = new Set(
      listed.map(baseIdOf).filter((base) => countOf(before, base) === countOf(listed, base)),
    );
    this.takeBack(entry, (base) => !kept.has(base));
    const known = before.filter((file) => kept.has(baseIdOf(file)));
    entry.files = listed.map((file) => {
      const at = known.findIndex((other) => baseIdOf(other) === baseIdOf(file));
      if (at < 0) return file;
      const [{ read, why, described }] = known.splice(at, 1) as [RecordedFile];
      return {
        ...file,
        ...(read ? { read } : {}),
        ...(why ? { why } : {}),
        ...(described ? { described } : {}),
      };
    });
    entry.stamp = owner.lastModifiedDateTime ?? "";
    delete entry.tries;
    if (entry.files.some((file) => this.isUnread(entry, file))) entry.due = 0;
    else delete entry.due;
  }

  /** Where a linked file is, when Graph says. */
  private async linkOf(path: string): Promise<{ url?: string }> {
    try {
      const { sourceUrl } = await this.options.graph.get<Partial<GraphReferenceAttachment>>(
        path,
        undefined,
        undefined,
        this.request,
      );
      return sourceUrl && /^https?:/i.test(sourceUrl) ? { url: sourceUrl } : {};
    } catch (error) {
      if (!isAboutOneItem(error)) throw error;
      return {};
    }
  }

  /** What an event's document says of each of its files. */
  private infos(
    calendarId: string,
    event: GraphEvent,
    entry: RecordedAttachments | null,
  ): AttachmentInfo[] {
    const carries = entry?.on === `${calendarId}:${event.id}`;
    return (entry?.files ?? []).map(({ name, type, size, url, read, why, described }) => ({
      filename: name,
      mimeType: type,
      size,
      extracted: read === true,
      ...(why ? { reason: why } : {}),
      ...(url ? { url } : {}),
      ...(carries && described ? { attachmentId: described } : {}),
    }));
  }

  // ── Bytes ──────────────────────────────────────────────────────────

  /** Whether the same file is recorded for the series of an edited occurrence. */
  private inSeries(entry: RecordedAttachments, file: RecordedFile): boolean {
    const series = entry.series === undefined ? undefined : this.entries.get(entry.series);
    return series?.files.some((other) => baseIdOf(other) === baseIdOf(file)) === true;
  }

  /** Whether a file is still to be read for this entry, or to be tried again. */
  private isUnread(entry: RecordedAttachments, file: RecordedFile): boolean {
    if (file.read || (file.why && !RETRIED.has(file.why))) return false;
    return !this.inSeries(entry, file);
  }

  private dueKeys(): string[] {
    const now = this.options.now();
    return [...this.entries]
      .filter(([, { on, due }]) => on !== undefined && due !== undefined && due <= now)
      .sort(([, a], [, b]) => (a.tries ?? 0) - (b.tries ?? 0) || a.due! - b.due!)
      .map(([key]) => key);
  }

  private async readEntry(
    key: string,
    entry: RecordedAttachments,
    find: (
      calendarId: string,
      eventId: string,
      request: GraphRequestOptions,
    ) => Promise<EventDocument | null>,
  ): Promise<DocumentInput[]> {
    const { attachmentConfig } = this.reader!;
    // Neither a Graph calendar id nor an event id holds a colon.
    const [calendarId, ownerId] = key.split(":") as [string, string];
    const carrierId = entry.on!.slice(calendarId.length + 1);
    if (entry.stamp === undefined) {
      this.filesRead++;
      const owner = await askOfEvent(calendarId, ownerId, (path) =>
        this.options.graph.get<GraphEvent>(path, undefined, undefined, this.request),
      );
      await this.listFiles(calendarId, owner, entry);
    }
    const event = await find(calendarId, carrierId, this.request);
    if (!event) {
      this.entries.delete(key);
      return [];
    }

    // Files that share a base id are numbered together, so they are read together.
    const bases = new Set(entry.files.filter((file) => this.isUnread(entry, file)).map(baseIdOf));
    const wanted = entry.files.filter((file) => bases.has(baseIdOf(file)));
    const downloads: { file: RecordedFile; data: Uint8Array | null }[] = [];
    for (const file of wanted) {
      this.filesRead++;
      const { extract, reason } = shouldExtractAttachment(file.type, file.size, attachmentConfig);
      if (!extract) {
        file.why = reason;
        continue;
      }
      try {
        const data = await askOfEvent(calendarId, ownerId, (path) =>
          this.options.graph.getBytes(
            `${path}/attachments/${encodeURIComponent(file.ref)}/$value`,
            attachmentConfig.maxSizeBytes,
            this.request,
          ),
        );
        downloads.push({ file, data });
      } catch (error) {
        if (!isAboutOneItem(error)) {
          if (!file.read) file.why = "download-failed";
          throw error;
        }
        if (!file.read) file.why = "unavailable";
        // What was read of its namesakes stays until they can all be had.
        if (wanted.some((other) => other.read && baseIdOf(other) === baseIdOf(file))) {
          bases.delete(baseIdOf(file));
        }
      }
    }
    const fetched = downloads.filter(({ file }) => bases.has(baseIdOf(file)));
    const read = await readAttachments(
      entry.on!,
      fetched.map(({ file, data }): OutlookFile => ({
        name: file.name,
        contentType: file.type,
        size: file.size ?? 0,
        inline: file.inline === true,
        data: () => data,
      })),
      this.reader!,
      false,
    );
    for (const [index, info] of read.infos.entries()) {
      const { file } = fetched[index]!;
      delete file.why;
      delete file.read;
      delete file.described;
      if (info.extracted) file.read = true;
      if (info.reason) file.why = info.reason;
      if (info.attachmentId) file.described = info.attachmentId;
    }

    const infos = this.infos(calendarId, { id: carrierId }, entry);
    const document = event(infos);
    const children = attachmentDocuments(document, read);
    this.takeBack(entry, (base) => bases.has(base));
    const prefix = `${entry.on!}/att/`;
    const ids = children.map(({ externalId }) => externalId.slice(prefix.length));
    entry.children = [...(entry.children ?? []), ...ids];
    if (entry.files.some((file) => this.isUnread(entry, file))) this.retryLater(entry);
    else {
      delete entry.due;
      delete entry.tries;
    }
    return [document, ...children];
  }

  private retryLater(entry: RecordedAttachments, error?: unknown): void {
    const wait = RETRY_WAITS_MS[Math.min(entry.tries ?? 0, RETRY_WAITS_MS.length - 1)]!;
    const asked = error instanceof SyncError ? (error.retryAfterMs ?? 0) : 0;
    entry.tries = (entry.tries ?? 0) + 1;
    entry.due = this.options.now() + Math.max(wait, asked);
  }

  // ── Which event carries the files ──────────────────────────────────

  /** The event `on` no longer has these files. */
  private withdraw(key: string, entry: RecordedAttachments, on: string): void {
    if (entry.spare?.includes(on)) entry.spare = entry.spare.filter((id) => id !== on);
    if (entry.on === on) this.replaceCarrier(key, entry);
  }

  /** Hang the files from another event of the series, or forget them when there is none. */
  private replaceCarrier(key: string, entry: RecordedAttachments): void {
    this.takeBack(entry);
    const [next, ...spare] = entry.spare ?? [];
    if (next === undefined) {
      this.entries.delete(key);
      return;
    }
    entry.on = next;
    entry.spare = spare;
    for (const file of entry.files) {
      if (file.why === "reference-only") continue;
      delete file.read;
      delete file.why;
      delete file.described;
    }
    if (entry.files.some((file) => this.isUnread(entry, file))) entry.due = 0;
  }

  /** Delete the documents made of the files `which` names by their base id; of all without it. */
  private takeBack(entry: RecordedAttachments, which: (baseId: string) => boolean = () => true) {
    const left: string[] = [];
    for (const id of entry.children ?? []) {
      if (which(id.split(/[:#]/)[0]!)) this.deleted.add(`${entry.on}/att/${id}`);
      else left.push(id);
    }
    entry.children = left;
  }
}
