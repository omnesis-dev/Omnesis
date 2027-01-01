// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files attached to calendar events.
 *
 * Google attaches a Drive file to an event by reference: the event names it and
 * links to it, and its content is read from Drive. Reading a file costs a
 * download, and every instance of a recurring event repeats the series' files,
 * so the sync cursor records one entry per file and event, or per file and
 * series. The file's document hangs from one event of the series, its carrier;
 * the others show the name and the link.
 *
 * Events are listed first. The files they name are read afterwards, a few per
 * page and a bounded number per sync, and what is left waits for the next one.
 */

import {
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  createLogger,
  deriveAttachmentStableId,
  describeMessagePicture,
  resolveEffectiveMimeType,
  toErrorMessage,
} from "@omnesis/core";
import { encodedJsonBytes } from "@omnesis/source-sdk";
import { SyncError, type DocumentInput, type SyncIssue } from "@omnesis/types";
import { googleApiErrorReasons, googleApiStatus, mapGoogleApiError } from "./api-error.js";
import { CALENDAR_MAX_RESULTS, DRIVE_EXPORT_MAP } from "./constants.js";
import {
  isExportTooLargeError,
  isTextMimeType,
  readDriveFileContent,
  type DriveFileContent,
} from "./drive-content.js";
import type {
  AttachmentExtractFn,
  AttachmentExtractionConfig,
  AttachmentInfo,
} from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { calendar_v3, drive_v3 } from "googleapis";

const log = createLogger("source:calendar:files");

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Files read in one sync page, and in one sync. */
const FILES_PER_PAGE = 10;
const FILES_PER_SYNC = 60;
/** A page stops reading files once their documents weigh this much. */
const PAGE_BYTES = 8 * 1024 * 1024;
/** The longest one Drive request, body included, may take. */
const DRIVE_REQUEST_TIMEOUT_MS = 2 * MINUTE_MS;
/** Failures in one page after which the rest of the files wait for the next sync. */
const FAILURES_PER_PAGE = 3;
/** The waits after a file's first, second, … failed read; then {@link RECHECK_MS}. */
const RETRY_WAITS_MS = [10 * MINUTE_MS, HOUR_MS, 6 * HOUR_MS, DAY_MS];
/**
 * How often a file is asked about again. Editing a Drive file does not change
 * the event it is attached to, so nothing else says that it changed, or that
 * one the account could not open was shared since.
 */
const RECHECK_MS = 7 * DAY_MS;
/** How long Drive is left alone after it refused the account as a whole. */
const REFUSAL_WAIT_MS = HOUR_MS;

const DRIVE_FILE_ID = /^[\w-]+$/;

/** What the frontier calls the files that are still to be read. */
export const UNREAD_FILES_GAP = "Files attached to events";

type UnreadReason = NonNullable<AttachmentInfo["reason"]>;

/** What the cursor records of one file attached to an event or to a series. */
export interface EventFile {
  /** External id of the event its document hangs from. */
  on: string;
  /** `updated` of that event when its files were last noted. */
  updated?: string;
  /** Attachment id of its document, when it has one. */
  id?: string;
  /** Drive's `modifiedTime` of the content last read. */
  version?: string;
  /** Why it has no text. */
  why?: UnreadReason;
  /** When to look at it next, in epoch milliseconds. */
  due: number;
  /** Failed reads in a row. */
  tries?: number;
  /** The occurrence window of the last listing that named it. */
  window?: string;
  /** Its carrier is gone or dropped it; another event of the series may have it. */
  lost?: true;
}

/** Why Drive answers nothing for this account. */
type DriveRefusal = "not-granted" | "disabled" | "signed-out";

/** What the calendar cursor carries for the files of events. Every field is optional. */
export interface EventFilesState {
  /** By `calendarId:eventId:fileId`, with the series' id for a recurring event. */
  files?: Record<string, EventFile>;
  /** Set once every calendar has been listed with its events' files noted. */
  filesListed?: true;
  /** The listing that gets there, while it is under way. */
  fileListing?: { calendars: string[]; pageToken?: string; restarted?: true };
  /** Files looked at so far in this sync. */
  filesRead?: number;
  driveRefusal?: { reason: DriveRefusal; until: number };
}

export interface CalendarFilesOptions {
  attachmentConfig: AttachmentExtractionConfig;
  extractAttachment: AttachmentExtractFn;
  pictures?: SourcePictures;
  now: () => number;
  calendar: () => calendar_v3.Calendar;
  /** The account's Drive client; throws when the account has none. */
  drive: () => drive_v3.Drive;
  /** Whether the source indexes the event, given when it takes place. */
  indexes: (event: calendar_v3.Schema$Event) => boolean;
  /** The event as its document. */
  toDocument: (
    event: calendar_v3.Schema$Event,
    calendar: calendar_v3.Schema$CalendarListEntry,
    attachments: readonly AttachmentInfo[],
  ) => DocumentInput;
}

/** What one page of files reads from. */
export interface FilesPageContext {
  calendars: readonly (calendar_v3.Schema$CalendarListEntry & { id: string })[];
  /** The bounds and expansion the calendars are listed with. */
  listParams: Omit<calendar_v3.Params$Resource$Events$List, "calendarId">;
  /** The window `listParams` expands over, when it expands one. */
  window: { windowStart: string; windowEnd: string } | undefined;
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const optional = (value: unknown, type: "string" | "number"): boolean =>
  value === undefined || typeof value === type;

/** The recorded files; an entry that is not one is left out and noted again. */
function readFiles(stored: unknown): Map<string, EventFile> {
  const files = new Map<string, EventFile>();
  if (!isRecord(stored)) return files;
  for (const [key, entry] of Object.entries(stored)) {
    if (
      isRecord(entry) &&
      typeof entry.on === "string" &&
      typeof entry.due === "number" &&
      (["updated", "id", "version", "why", "window"] as const).every((field) =>
        optional(entry[field], "string"),
      ) &&
      optional(entry.tries, "number")
    ) {
      files.set(key, { ...(entry as unknown as EventFile) });
    }
  }
  return files;
}

function readListing(stored: unknown): EventFilesState["fileListing"] {
  if (!isRecord(stored) || !Array.isArray(stored.calendars)) return undefined;
  return {
    calendars: stored.calendars.filter((id): id is string => typeof id === "string"),
    ...(typeof stored.pageToken === "string" ? { pageToken: stored.pageToken } : {}),
    ...(stored.restarted === true ? { restarted: true as const } : {}),
  };
}

function readRefusal(stored: unknown): EventFilesState["driveRefusal"] {
  if (!isRecord(stored) || typeof stored.until !== "number") return undefined;
  const { reason, until } = stored;
  return reason === "not-granted" || reason === "disabled" || reason === "signed-out"
    ? { reason, until }
    : undefined;
}

/** One file an event names. `fileId` is set when it is a Drive file. */
interface NamedFile {
  title: string;
  mimeType: string;
  url?: string;
  fileId?: string;
}

function isGoogleHost(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" && (hostname === "google.com" || hostname.endsWith(".google.com"));
}

/** The files an event names, each once. */
function filesOf(event: calendar_v3.Schema$Event): NamedFile[] {
  const files: NamedFile[] = [];
  const seen = new Set<string>();
  for (const attachment of event.attachments ?? []) {
    const url =
      attachment.fileUrl && URL.canParse(attachment.fileUrl) ? attachment.fileUrl : undefined;
    const fileId = attachment.fileId || undefined;
    const key = fileId ?? url;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    files.push({
      title: attachment.title?.replace(/\s+/g, " ").trim() || url || key,
      mimeType: attachment.mimeType ?? "application/octet-stream",
      ...(url && /^https?:/.test(url) ? { url } : {}),
      // An add-on attaches files of its own service, which no Drive id names.
      ...(fileId && DRIVE_FILE_ID.test(fileId) && url && isGoogleHost(url) ? { fileId } : {}),
    });
  }
  return files;
}

/** The lines of an event's text that name its files; empty for an event with none. */
export function eventFilesText(attachments: readonly AttachmentInfo[]): string {
  if (attachments.length === 0) return "";
  return [
    "---",
    "**Attachments:**",
    ...attachments.map(({ filename, url }) => `- ${filename}${url ? `: ${url}` : ""}`),
  ].join("\n");
}

const keyPrefix = (calendarId: string, event: calendar_v3.Schema$Event): string =>
  `${calendarId}:${event.recurringEventId ?? event.id}`;

/** The parts of a file's key. A calendar id may hold a colon; the other two never do. */
function parseKey(key: string): { calendarId: string; eventId: string; fileId: string } {
  const last = key.lastIndexOf(":");
  const middle = key.lastIndexOf(":", last - 1);
  return {
    calendarId: key.slice(0, middle),
    eventId: key.slice(middle + 1, last),
    fileId: key.slice(last + 1),
  };
}

/** Whether Google says the event does not exist, or no longer. */
function isGone(error: unknown): boolean {
  const status = googleApiStatus(error);
  return status === 404 || status === 410;
}

/** Reasons that refuse the connection, where any other 403 is about one file. */
const REFUSAL_REASONS: Record<string, DriveRefusal> = {
  insufficientPermissions: "not-granted",
  insufficientScopes: "not-granted",
  ACCESS_TOKEN_SCOPE_INSUFFICIENT: "not-granted",
  accessNotConfigured: "disabled",
  SERVICE_DISABLED: "disabled",
  domainPolicy: "disabled",
};

function refusalOf(error: unknown): DriveRefusal | undefined {
  const mapped = mapGoogleApiError(error);
  if (mapped.kind === "auth") return "signed-out";
  if (googleApiStatus(error) !== 403) return undefined;
  return googleApiErrorReasons(error)
    .map((reason) => REFUSAL_REASONS[reason])
    .find((refusal) => refusal !== undefined);
}

const REFUSALS: Record<DriveRefusal, { summary: string; step: string }> = {
  "not-granted": {
    summary: "Omnesis may not read Google Drive with this account",
    step: "Sign in to the Google account again and leave the Google Drive permission ticked.",
  },
  disabled: {
    summary: "Google Drive is turned off for this account or its Google Cloud project",
    step: "Enable the Google Drive API in the Google Cloud project you sign in with, or ask the administrator of the account to allow Drive.",
  },
  "signed-out": {
    summary: "This account has no working Google Drive connection",
    step: "Sign in to the Google account again, or link its Google Drive connection at the credential broker.",
  },
};

/** The files of one account's events. It keeps no state between pages: the cursor does. */
export class CalendarFiles {
  constructor(private readonly options: CalendarFilesOptions) {}

  open(state: EventFilesState): CalendarFilesPage {
    return new CalendarFilesPage(this.options, state);
  }
}

/** The files as one sync page finds and leaves them. */
export class CalendarFilesPage {
  private readonly files: Map<string, EventFile>;
  /** The keys each event carries, by the event's external id. */
  private readonly carried = new Map<string, Set<string>>();
  private listed: boolean;
  private listing: EventFilesState["fileListing"];
  private filesRead: number;
  private refusal: EventFilesState["driveRefusal"];
  private readonly deleted = new Set<string>();

  constructor(
    private readonly options: CalendarFilesOptions,
    state: EventFilesState,
  ) {
    this.files = readFiles(state.files);
    for (const [key, file] of this.files) this.carry(key, file.on);
    this.listed = state.filesListed === true;
    this.listing = readListing(state.fileListing);
    this.filesRead = typeof state.filesRead === "number" ? state.filesRead : 0;
    this.refusal = readRefusal(state.driveRefusal);
  }

  /** The fields the cursor keeps. */
  state(): EventFilesState {
    return {
      ...(this.files.size > 0 ? { files: Object.fromEntries(this.files) } : {}),
      ...(this.listed ? { filesListed: true as const } : {}),
      ...(this.listing ? { fileListing: this.listing } : {}),
      ...(this.filesRead > 0 ? { filesRead: this.filesRead } : {}),
      ...(this.refusal ? { driveRefusal: this.refusal } : {}),
    };
  }

  /** The ids of the documents this page took back. */
  deletedExternalIds(): string[] {
    return [...this.deleted];
  }

  /** Every calendar is about to be listed in full, which notes every file. */
  startedOver(): void {
    this.listed = true;
    this.listing = undefined;
  }

  /** Whether files, or the listing that finds them, still have a page to read in this sync. */
  hasWork(): boolean {
    if (this.filesRead >= FILES_PER_SYNC) return false;
    return !this.listed || (this.mayRead() && this.dueKeys().length > 0);
  }

  /** The sync is over: what it says about files, and the count starts again. */
  finish(): { gaps: string[]; issues: SyncIssue[] } {
    this.filesRead = 0;
    const unread = [...this.files.values()].filter(
      (file) => file.version === undefined && (!file.why || file.why === "download-failed"),
    ).length;
    if (!this.refusal) {
      return { gaps: unread > 0 || !this.listed ? [UNREAD_FILES_GAP] : [], issues: [] };
    }
    const { summary, step } = REFUSALS[this.refusal.reason];
    return {
      gaps: [],
      issues: [
        {
          code: "calendar-drive-refused",
          scope: "item",
          kind: "permission",
          severity: "info",
          count: Math.max(1, unread),
          message: `${summary}, so the files attached to events show only their name and link.`,
          remediation: { summary, steps: [step], restartRequired: false },
        },
      ],
    };
  }

  /** Forget the files no event in `window` names, once every event in it was listed. */
  prune(window: string): void {
    for (const [key, file] of this.files) if (file.window !== window) this.forget(key);
  }

  /** Note the files of an event just listed, and take back the documents of those it lost. */
  note(
    event: calendar_v3.Schema$Event,
    calendarId: string,
    window: string | undefined,
  ): AttachmentInfo[] {
    const on = `${calendarId}:${event.id}`;
    const prefix = keyPrefix(calendarId, event);
    const named = filesOf(event);
    const keys = new Set<string>();
    for (const { fileId } of named) {
      if (!fileId) continue;
      const key = `${prefix}:${fileId}`;
      keys.add(key);
      let file = this.files.get(key);
      if (!file || file.lost) {
        this.place(key, on);
        file = this.files.get(key)!;
      }
      if (file.on === on && file.updated !== (event.updated ?? undefined)) {
        file.due = 0;
        if (event.updated) file.updated = event.updated;
      }
      if (window) file.window = window;
    }
    for (const key of [...(this.carried.get(on) ?? [])]) if (!keys.has(key)) this.dropped(key);
    return this.infos(event, calendarId);
  }

  /** The event is gone, and the gateway removes its files' documents with it. */
  cancelled(on: string): void {
    for (const key of [...(this.carried.get(on) ?? [])]) {
      delete this.files.get(key)!.id;
      this.lose(key);
    }
  }

  /** What an event's document says of each of its files. */
  infos(event: calendar_v3.Schema$Event, calendarId: string): AttachmentInfo[] {
    const on = `${calendarId}:${event.id}`;
    return filesOf(event).map(({ title, mimeType, url, fileId }) => {
      const file = fileId ? this.files.get(`${keyPrefix(calendarId, event)}:${fileId}`) : undefined;
      const reason = fileId ? file?.why : "reference-only";
      return {
        filename: title,
        mimeType,
        size: null,
        extracted: file?.id !== undefined && !reason,
        ...(reason ? { reason } : {}),
        ...(url ? { url } : {}),
        ...(file?.id && file.on === on ? { attachmentId: file.id } : {}),
      };
    });
  }

  /**
   * One page of work: a page of the listing that finds files on events indexed
   * before their files were read, then the files themselves.
   */
  async readPage(context: FilesPageContext): Promise<DocumentInput[]> {
    return this.listed ? this.readDueFiles(context) : this.listFiles(context);
  }

  // ── Finding files on events already indexed ────────────────────────

  /**
   * One `events.list` page over the window the calendars are synced with. It
   * leaves the calendars' sync tokens alone and returns only the events that
   * have files.
   */
  private async listFiles(context: FilesPageContext): Promise<DocumentInput[]> {
    if (!this.listing) {
      this.listing = { calendars: context.calendars.map((calendar) => calendar.id) };
      // A file noted earlier may have left its event while files were not read.
      for (const file of this.files.values()) file.due = 0;
    }
    const [calendarId, ...rest] = this.listing.calendars;
    const calendar = context.calendars.find((candidate) => candidate.id === calendarId);
    const documents: DocumentInput[] = [];
    let next: EventFilesState["fileListing"] = { calendars: rest };
    if (calendarId !== undefined && calendar) {
      const { pageToken, restarted } = this.listing;
      try {
        const res = await this.options.calendar().events.list(
          {
            ...context.listParams,
            calendarId,
            maxResults: CALENDAR_MAX_RESULTS,
            ...(pageToken ? { pageToken } : {}),
          },
          { signal: requestSignal(context.signal) },
        );
        for (const event of res.data.items ?? []) {
          if (!event.id || event.status === "cancelled" || !event.attachments?.length) continue;
          if (!this.options.indexes(event)) continue;
          const infos = this.note(event, calendarId, context.window?.windowEnd);
          documents.push(this.options.toDocument(event, calendar, infos));
        }
        if (res.data.nextPageToken) {
          next = {
            calendars: this.listing.calendars,
            pageToken: res.data.nextPageToken,
            ...(restarted ? { restarted } : {}),
          };
        }
      } catch (error) {
        context.signal?.throwIfAborted();
        const { kind } = mapGoogleApiError(error);
        if (kind === "auth") throw error;
        if (kind !== "unknown" && kind !== "permission") {
          // Google is busy or out of reach: the next sync goes on from here.
          log.debug(`Listing the files of events paused: ${toErrorMessage(error)}`);
          this.stopReading();
          return [];
        }
        // A page token Google no longer honours: this calendar once more, from its start.
        if (pageToken && !restarted) next = { calendars: this.listing.calendars, restarted: true };
        else log.warn(`Files on the events of a calendar not listed: ${toErrorMessage(error)}`);
      }
    }
    this.listing = next;
    if (next.calendars.length === 0) this.startedOver();
    return documents;
  }

  // ── Reading files ──────────────────────────────────────────────────

  private mayRead(): boolean {
    if (this.refusal && this.refusal.until > this.options.now()) return false;
    return this.filesRead < FILES_PER_SYNC;
  }

  /** The files to look at now: those never read first, then the longest due. */
  private dueKeys(): string[] {
    const now = this.options.now();
    return [...this.files]
      .filter(([, file]) => file.due <= now)
      .sort(
        ([, a], [, b]) =>
          Number(a.version !== undefined) - Number(b.version !== undefined) || a.due - b.due,
      )
      .map(([key]) => key);
  }

  private async readDueFiles(context: FilesPageContext): Promise<DocumentInput[]> {
    const page: ReadingPage = { context, events: new Map(), children: [], bytes: 0, failures: 0 };
    for (const key of this.dueKeys().slice(0, FILES_PER_PAGE)) {
      if (!this.mayRead() || page.bytes > PAGE_BYTES) break;
      context.signal?.throwIfAborted();
      this.filesRead++;
      await this.readFile(key, page);
      if (page.failures >= FAILURES_PER_PAGE) this.stopReading();
    }
    // A file can take the id another one gave up in this page.
    for (const { externalId } of page.children) this.deleted.delete(externalId);
    // Each event again, now that what its files came to is known.
    const events = [...page.events.values()].flatMap((found) =>
      found ? [this.document(found)] : [],
    );
    return [...events, ...page.children];
  }

  private async readFile(key: string, page: ReadingPage): Promise<void> {
    const { calendarId, fileId } = parseKey(key);
    // A calendar that left the account keeps its events as they are.
    if (!page.context.calendars.some(({ id }) => id === calendarId)) return this.forget(key);
    if (this.files.get(key)!.lost && !(await this.findCarrier(key, page))) return;
    const file = this.files.get(key)!;

    const meta = await this.fileDetails(key, fileId, page);
    if (!meta) return;
    if (
      typeof meta === "object" &&
      meta.modifiedTime &&
      meta.modifiedTime === file.version &&
      isSettled(file)
    ) {
      file.due = this.options.now() + RECHECK_MS;
      return;
    }
    const found = await this.carrier(key, page);
    if (!found) return;
    const outcome =
      typeof meta === "string" ? meta : await this.readContent(key, fileId, meta, found, page);
    if (!outcome) return;

    // What was read of a file while the account could open it stays.
    if (outcome === "refused") {
      file.why = "unavailable";
      delete file.version;
    } else {
      const read: FileRead = outcome === "gone" ? { why: "unavailable", documents: [] } : outcome;
      for (const document of read.documents) page.bytes += encodedJsonBytes(document);
      page.children.push(...read.documents);
      if (file.id !== read.id) this.takeBack(file);
      if (read.id) file.id = read.id;
      if (read.why) file.why = read.why;
      else delete file.why;
      if (read.version) file.version = read.version;
      else delete file.version;
    }
    delete file.tries;
    file.due = this.options.now() + RECHECK_MS;
  }

  /**
   * What Drive lists of a file. `"gone"` for one that was deleted or that this
   * account never had access to, which Drive does not tell apart; `"refused"`
   * for one it may not open; undefined when the question has to be put again.
   */
  private async fileDetails(
    key: string,
    fileId: string,
    page: ReadingPage,
  ): Promise<drive_v3.Schema$File | "gone" | "refused" | undefined> {
    try {
      const { data } = await this.options
        .drive()
        .files.get(
          { fileId, fields: "name,mimeType,size,modifiedTime,trashed", supportsAllDrives: true },
          { signal: requestSignal(page.context.signal) },
        );
      this.refusal = undefined;
      return data.trashed ? "gone" : data;
    } catch (error) {
      return this.settleFailure(key, error, page);
    }
  }

  /** Read a file's content for the event `found`, as the documents it makes. */
  private async readContent(
    key: string,
    fileId: string,
    meta: drive_v3.Schema$File,
    found: FoundEvent,
    page: ReadingPage,
  ): Promise<FileRead | "gone" | "refused" | undefined> {
    const file = this.files.get(key)!;
    const filename = meta.name || "Untitled";
    const mimeType = resolveEffectiveMimeType(filename, meta.mimeType ?? "");
    const sizeBytes = meta.size ? Number(meta.size) : null;
    const version = meta.modifiedTime ?? undefined;
    if (!this.isReadable(mimeType)) return { why: "type-excluded", version, documents: [] };

    const seq = this.seqOf(key, (place) =>
      deriveAttachmentStableId(filename, sizeBytes, mimeType, place),
    );
    const id = deriveAttachmentStableId(filename, sizeBytes, mimeType, seq);
    let content: DriveFileContent;
    try {
      content = await readDriveFileContent(
        {
          drive: this.options.drive(),
          attachmentConfig: this.options.attachmentConfig,
          extractAttachment: this.options.extractAttachment,
          pictures: this.options.pictures,
        },
        {
          fileId,
          mimeType,
          size: sizeBytes,
          externalId: attachmentDocumentIds(file.on, id)[0]!,
        },
        { signal: requestSignal(page.context.signal) },
      );
    } catch (error) {
      if (!isExportTooLargeError(error)) return this.settleFailure(key, error, page);
      content = "too-large";
    }
    if (content === "failed") {
      this.retryLater(file, "extraction-failed");
      return undefined;
    }
    if (content === "too-large") return { why: "too-large", version, documents: [] };
    if (content === null) return { why: "type-excluded", version, documents: [] };

    const parent = this.document(found);
    const about = { mimeType, sizeBytes, seq };
    if (content === "picture") {
      const description = describeMessagePicture(parent, mimeType);
      return {
        id,
        why: "no-text",
        version,
        documents: [buildMediaAttachmentDocument(parent, filename, { ...about, description })],
      };
    }
    if (content.noText || !content.text.trim()) return { why: "no-text", version, documents: [] };
    return {
      id,
      version,
      documents: buildAttachmentDocuments(parent, filename, content, about),
    };
  }

  /** Whether files of this type are read at all. */
  private isReadable(mimeType: string): boolean {
    return (
      mimeType in DRIVE_EXPORT_MAP ||
      isTextMimeType(mimeType) ||
      this.options.attachmentConfig.allowedTypes.includes(mimeType)
    );
  }

  /**
   * The place of a file among those of its event with the same name, size and
   * type: two documents of one title are otherwise one. A file keeps its place.
   */
  private seqOf(key: string, idAt: (seq: number) => string): number {
    const own = this.files.get(key)!;
    const taken = new Set(
      [...(this.carried.get(own.on) ?? [])]
        .filter((other) => other !== key)
        .map((other) => this.files.get(other)!.id),
    );
    for (let held = 0; own.id && held <= taken.size; held++) {
      if (idAt(held) === own.id) return held;
    }
    let seq = 0;
    while (taken.has(idAt(seq))) seq++;
    return seq;
  }

  /**
   * Account for a request to Drive that failed: an answer about this one file,
   * or undefined for a failure that says nothing of it, which waits.
   */
  private settleFailure(
    key: string,
    error: unknown,
    page: ReadingPage,
  ): "gone" | "refused" | undefined {
    page.context.signal?.throwIfAborted();
    const refusal = refusalOf(error);
    if (refusal) {
      log.warn(`Drive refused the files attached to events: ${toErrorMessage(error)}`);
      this.refusal = { reason: refusal, until: this.options.now() + REFUSAL_WAIT_MS };
      return undefined;
    }
    if (mapGoogleApiError(error).kind === "permission") return "refused";
    if (googleApiStatus(error) === 404) return "gone";
    this.postpone(key, error, page);
    return undefined;
  }

  /** Put a file off after a failure that is not about the file. */
  private postpone(key: string, error: unknown, page: ReadingPage): void {
    const file = this.files.get(key)!;
    const mapped = mapGoogleApiError(error);
    if (mapped.kind === "rate-limit") {
      file.due = this.options.now() + (mapped.retryAfterMs ?? MINUTE_MS);
      this.stopReading();
      return;
    }
    log.debug(`A file attached to an event was not read: ${toErrorMessage(error)}`);
    page.failures++;
    const byExtractor = error instanceof SyncError && error.kind !== "network";
    this.retryLater(file, byExtractor ? "extraction-failed" : "download-failed");
  }

  private retryLater(file: EventFile, why: UnreadReason): void {
    const wait = RETRY_WAITS_MS[file.tries ?? 0] ?? RECHECK_MS;
    file.tries = (file.tries ?? 0) + 1;
    file.due = this.options.now() + wait;
    file.why = why;
  }

  private stopReading(): void {
    this.filesRead = FILES_PER_SYNC;
  }

  // ── Which event carries a file ─────────────────────────────────────

  /** The event a file hangs from, as Google has it now; null when it no longer carries it. */
  private async carrier(key: string, page: ReadingPage): Promise<FoundEvent | null> {
    const { on } = this.files.get(key)!;
    const { calendarId, fileId } = parseKey(key);
    let found = page.events.get(on);
    if (found === undefined) {
      found = null;
      try {
        const { data } = await this.options
          .calendar()
          .events.get(
            { calendarId, eventId: on.slice(calendarId.length + 1) },
            { signal: requestSignal(page.context.signal) },
          );
        const calendar = page.context.calendars.find((candidate) => candidate.id === calendarId);
        if (data.id && data.status !== "cancelled" && calendar) {
          found = { event: data, calendar: { ...calendar, id: calendarId } };
        }
      } catch (error) {
        page.context.signal?.throwIfAborted();
        if (mapGoogleApiError(error).kind === "auth") throw error;
        if (!isGone(error)) {
          this.postpone(key, error, page);
          return null;
        }
      }
      page.events.set(on, found);
    }
    if (!found) {
      this.lose(key);
      return null;
    }
    if (filesOf(found.event).some((named) => named.fileId === fileId)) return found;
    this.dropped(key);
    return null;
  }

  /** Hang a file whose carrier went from another event of its series that has it. */
  private async findCarrier(key: string, page: ReadingPage): Promise<boolean> {
    const { calendarId, eventId, fileId } = parseKey(key);
    const { on } = this.files.get(key)!;
    const { window, calendars } = page.context;
    let instances: calendar_v3.Schema$Event[] = [];
    try {
      const res = await this.options.calendar().events.instances(
        {
          calendarId,
          eventId,
          maxResults: CALENDAR_MAX_RESULTS,
          ...(window ? { timeMin: window.windowStart, timeMax: window.windowEnd } : {}),
        },
        { signal: requestSignal(page.context.signal) },
      );
      instances = res.data.items ?? [];
    } catch (error) {
      page.context.signal?.throwIfAborted();
      if (mapGoogleApiError(error).kind === "auth") throw error;
      if (!isGone(error)) {
        this.postpone(key, error, page);
        return false;
      }
    }
    const event = instances.find(
      (instance) =>
        instance.id &&
        instance.status !== "cancelled" &&
        `${calendarId}:${instance.id}` !== on &&
        filesOf(instance).some((named) => named.fileId === fileId),
    );
    if (!event) {
      this.takeBack(this.files.get(key)!);
      this.forget(key);
      return false;
    }
    const calendar = calendars.find((candidate) => candidate.id === calendarId)!;
    this.place(key, `${calendarId}:${event.id}`);
    page.events.set(`${calendarId}:${event.id}`, { event, calendar });
    return true;
  }

  private document({ event, calendar }: FoundEvent): DocumentInput {
    return this.options.toDocument(event, calendar, this.infos(event, calendar.id));
  }

  /** Hang a file from the event `on`, to be read for it. */
  private place(key: string, on: string): void {
    const before = this.files.get(key);
    if (before) {
      this.takeBack(before);
      this.carried.get(before.on)?.delete(key);
    }
    this.files.set(key, { on, due: 0, ...(before?.window ? { window: before.window } : {}) });
    this.carry(key, on);
  }

  private carry(key: string, on: string): void {
    const keys = this.carried.get(on);
    if (keys) keys.add(key);
    else this.carried.set(on, new Set([key]));
  }

  /** The event no longer has the file. */
  private dropped(key: string): void {
    this.takeBack(this.files.get(key)!);
    this.lose(key);
  }

  /** The carrier is out: a file of a series looks for another, any other is forgotten. */
  private lose(key: string): void {
    const file = this.files.get(key)!;
    const { calendarId, eventId } = parseKey(key);
    if (file.on === `${calendarId}:${eventId}`) return this.forget(key);
    file.lost = true;
    file.due = 0;
  }

  private forget(key: string): void {
    this.carried.get(this.files.get(key)!.on)?.delete(key);
    this.files.delete(key);
  }

  /** Delete the document a file has, whose later parts go with it. */
  private takeBack(file: EventFile): void {
    if (file.id) this.deleted.add(attachmentDocumentIds(file.on, file.id)[0]!);
    delete file.id;
  }
}

interface FoundEvent {
  event: calendar_v3.Schema$Event;
  calendar: calendar_v3.Schema$CalendarListEntry & { id: string };
}

/** What reading a file's content came to. */
interface FileRead {
  /** Attachment id of its documents, when it makes any. */
  id?: string;
  why?: UnreadReason;
  version?: string;
  documents: DocumentInput[];
}

/** What a page that reads files has so far. */
interface ReadingPage {
  context: FilesPageContext;
  /** Events fetched for this page, by external id; null for one that is gone. */
  events: Map<string, FoundEvent | null>;
  children: DocumentInput[];
  bytes: number;
  failures: number;
}

/** Whether what was read of a file stands for as long as the file is unchanged. */
function isSettled(file: EventFile): boolean {
  return file.why ? file.why === "no-text" || file.why === "too-large" : file.id !== undefined;
}

function requestSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(DRIVE_REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
