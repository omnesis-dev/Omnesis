// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chatFileBudget, syncPage } from "@omnesis/source-sdk";
import { SyncError } from "@omnesis/types";
import { QUO_PAGE_LIMIT } from "./client.js";
import { QuoContactNames } from "./contact-names.js";
import { messageFiles, recordingLines, utcDay } from "./media.js";
import { canonicalPhone, normalizeMessage } from "./normalizer.js";
import { advance, extend, iso, within } from "./walk.js";
import type { ChatFileBudget, SourceHost, SyncOptions, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId } from "@omnesis/types";
import type { QuoClient } from "./client.js";
import type { QuoMedia } from "./media.js";
import type { QuoLine } from "./normalizer.js";
import type { QuoMessage } from "./schemas.js";
import type { QuoCursor, Recent } from "./state.js";

const DAY_MS = 86_400_000;
/** Documents one sync call aims to return before handing the page to the gateway. */
const TARGET_DOCUMENTS_PER_CALL = 200;
/** Requests one sync call may spend, so a call always returns. */
const MAX_REQUESTS_PER_CALL = 20;
/**
 * How far below the watermark each walk re-reads. Quo can make a message
 * listable after newer ones (a delivery that settles late), and a read
 * strictly above the watermark would skip it for good. Ids already emitted in
 * the overlap are remembered in the cursor, so a re-read emits only those.
 */
export const OVERLAP_MS = 10 * 60_000;
/** How long the organization's number list is reused before it is read again. */
const LINES_TTL_MS = 10 * 60_000;
/** Files of each kind one sync call reads, and how many a cycle does. */
const DEFAULT_FILES_PER_CALL = 10;
const DEFAULT_FILES_PER_CYCLE = 200;
/**
 * How long texts wait to be emitted again while Quo refuses contact names.
 * After that the key is taken to have no access to contacts.
 */
const NAMES_WAIT_MS = DAY_MS;

export interface QuoMessagesSourceOptions {
  client: QuoClient;
  providerId: ProviderId;
  sourceId: SourceId;
  organizationId: string;
  host: SourceHost;
  /** How far back the first sync reads. */
  historyDays: number;
  /** ISO 8601; nothing older is read, whatever `historyDays` says. */
  dataCutoff?: string;
  targetDocumentsPerCall?: number;
  pageLimit?: number;
  /** Reads the files sent with texts; without it a text only counts them. */
  media?: QuoMedia;
  filesPerCall?: number;
  filesPerCycle?: number;
}

/** Texts as documents, with those of their files. */
interface Rendered {
  documents: DocumentInput[];
  /** Ids of the documents of files a text no longer has. */
  deleted: string[];
}

/**
 * The organization's text messages, every number and both directions, one
 * document per message.
 *
 * Quo lists messages newest first, filtered by an exclusive `createdAt`
 * range. A sync is therefore a *walk*: a newest-first read of everything
 * newer than the watermark (or, the first time, newer than the history
 * floor, less an overlap re-read for messages Quo lists late). A walk that
 * does not fit one call persists the oldest instant it
 * reached and resumes strictly below it on the next call; Quo's own page
 * cursor is only followed within one call, as its documentation asks. When a
 * walk reaches the bottom of its range, the newest message it saw becomes the
 * watermark and the next walk reads only what came after it.
 *
 * Both instants carry the ids emitted at exactly that millisecond, and every
 * request reaches one millisecond past the instant, so messages created in the
 * same millisecond are neither lost at a page edge nor emitted twice.
 *
 * Quo exposes no deletion signal for messages and a full re-listing would cost
 * the whole history every cycle, so this source sends no tombstones and no
 * snapshot: a message deleted in Quo stays indexed.
 *
 * Files follow texts. The first walk only notes the files its texts carry, so
 * the whole history is searchable before any is downloaded. Once a walk is
 * done, the cycle reads the files that are due, newest first, each with its
 * text read again by id, and emits that text anew. Texts emitted before their
 * files were noted are listed once more to find the files, and only the ones
 * that have any are emitted again. While Quo refuses contact names, which would
 * drop the names a text was indexed with, files wait for up to a day.
 */
export class QuoMessagesSource {
  private readonly opts: QuoMessagesSourceOptions;
  private readonly names: QuoContactNames;
  private lines: { at: number; byId: Map<string, QuoLine> } | undefined;

  constructor(opts: QuoMessagesSourceOptions) {
    this.opts = opts;
    this.names = new QuoContactNames(
      opts.client,
      () => opts.host.now().getTime(),
      opts.host.log,
      opts.host.ingestion?.phoneRegion,
    );
  }

  async sync(cursor: QuoCursor | null, opts?: SyncOptions): Promise<SyncResult<QuoCursor>> {
    try {
      return await this.runSync(cursor, opts);
    } catch (err) {
      if (err instanceof SyncError || opts?.signal?.aborted) throw err;
      throw new SyncError("unknown", err instanceof Error ? err.message : String(err), {
        cause: err,
      });
    }
  }

  private async runSync(
    cursor: QuoCursor | null,
    opts: SyncOptions | undefined,
  ): Promise<SyncResult<QuoCursor>> {
    // A resync reads every file again; what was read before stands until then.
    if (cursor) await this.opts.media?.store.open();
    else await this.opts.media?.store.readAgain();
    const media = this.opts.media?.reader.active ? this.opts.media : undefined;
    if (media && cursor?.filesPass) return this.noteFiles(cursor, cursor.filesPass, media, opts);
    if (media && cursor?.files && !cursor.walk && !this.waitsForNames(cursor.unnamedSince)) {
      return this.readFiles(cursor, cursor.files, media, opts);
    }
    return this.walk(cursor, media, opts);
  }

  /** Read on through the texts newer than the watermark. */
  private async walk(
    cursor: QuoCursor | null,
    media: QuoMedia | undefined,
    opts: SyncOptions | undefined,
  ): Promise<SyncResult<QuoCursor>> {
    const signal = opts?.signal;
    const log = this.opts.host.log;
    const watermark = cursor?.watermark;
    const walk = cursor?.walk ?? (watermark ? {} : { floor: this.floor() });
    const floorMs = walk.floor ? Date.parse(walk.floor) : undefined;
    const watermarkMs = watermark ? Date.parse(watermark.at) : undefined;
    const lowerMs = watermarkMs !== undefined ? watermarkMs - OVERLAP_MS : floorMs;
    const emitted = new Set([
      ...(watermark?.ids ?? []),
      ...(cursor?.recent ?? []).map((r) => r.id),
    ]);
    const belowIds = new Set(walk.below?.ids ?? []);
    const belowMs = walk.below ? Date.parse(walk.below.at) : undefined;

    // A first walk notes the files of every text it emits.
    const filesFrom = cursor?.watermark || cursor?.walk ? cursor.filesFrom : walk.floor;
    const noted = {
      ...(media && filesFrom ? { filesFrom } : {}),
      // Files that wait for contact names keep their place.
      ...(media && cursor?.files ? { files: cursor.files } : {}),
      ...(cursor?.unnamedSince ? { unnamedSince: cursor.unnamedSince } : {}),
    };

    const target = this.opts.targetDocumentsPerCall ?? TARGET_DOCUMENTS_PER_CALL;
    const fresh: QuoMessage[] = [];
    const freshIds = new Set<string>();
    let top = walk.top;
    let below = walk.below;
    const recent: Recent = [...(walk.recent ?? [])];
    let after: string | undefined;
    const seenPageCursors = new Set<string>();
    let exhausted = false;
    let malformed = 0;

    for (let requests = 0; requests < MAX_REQUESTS_PER_CALL; requests++) {
      const page = await this.opts.client.listMessages(
        {
          createdAfter: lowerMs !== undefined ? iso(lowerMs - 1) : undefined,
          createdBefore: belowMs !== undefined ? iso(belowMs + 1) : undefined,
          after,
          limit: this.opts.pageLimit ?? QUO_PAGE_LIMIT,
        },
        signal,
      );
      malformed += page.malformed;
      for (const message of page.messages) {
        const ms = Date.parse(message.createdAt);
        // Below the overlap, or already emitted at or below the watermark.
        if (lowerMs !== undefined && ms < lowerMs) continue;
        if (watermarkMs !== undefined && ms <= watermarkMs && emitted.has(message.id)) continue;
        if (belowMs !== undefined && (ms > belowMs || (ms === belowMs && belowIds.has(message.id))))
          continue;
        if (freshIds.has(message.id)) continue;
        freshIds.add(message.id);
        fresh.push(message);
        top = extend(top, ms, message.id, (a, b) => a > b);
        below = extend(below, ms, message.id, (a, b) => a < b);
        recent.push({ id: message.id, at: iso(ms) });
      }
      if (!page.nextCursor) {
        exhausted = true;
        break;
      }
      if (seenPageCursors.has(page.nextCursor)) {
        throw new SyncError(
          "unknown",
          "Quo returned the same message page twice; stopping this sync.",
        );
      }
      seenPageCursors.add(page.nextCursor);
      after = page.nextCursor;
      if (fresh.length >= target) break;
    }

    if (!exhausted && fresh.length === 0) {
      // Every request of the call was spent on messages already emitted: more
      // messages share one millisecond than a call can read past.
      throw new SyncError(
        "unknown",
        `Quo listed only already-indexed or unreadable messages (${malformed} unreadable) for ${MAX_REQUESTS_PER_CALL} requests; the sync cannot move past them.`,
      );
    }
    if (malformed > 0) {
      log.warn(`Skipped ${malformed} Quo message record(s) that did not match the expected shape`);
    }

    // Every text of the history comes before any file.
    const budget = chatFileBudget(watermark ? this.filesPerCall : 0, opts?.run?.deadline);
    const rendered = await this.render(fresh, media, budget, signal);

    if (!exhausted) {
      return syncPage(
        rendered.documents,
        {
          v: 2,
          ...noted,
          watermark,
          ...(cursor?.recent ? { recent: cursor.recent } : {}),
          walk: { ...walk, top, below, recent: within(recent, top, OVERLAP_MS) },
        },
        { hasMore: true, deletedExternalIds: rendered.deleted },
      );
    }
    const next = advance(watermark, top) ?? (walk.floor ? { at: walk.floor, ids: [] } : undefined);
    const kept = within([...(cursor?.recent ?? []), ...recent], next, OVERLAP_MS);
    if (fresh.length > 0) {
      log.info(`Quo sync caught up: ${fresh.length} new message(s); watermark ${next?.at}`);
    }
    const settled = { v: 2 as const, ...noted, watermark: next };
    return this.endPage(
      rendered,
      kept.length ? { ...settled, recent: kept } : settled,
      media,
      budget.halted ? this.filesPerCycle : budget.attempted,
      opts?.run?.deadline,
    );
  }

  private get filesPerCall(): number {
    return this.opts.filesPerCall ?? DEFAULT_FILES_PER_CALL;
  }

  private get filesPerCycle(): number {
    return this.opts.filesPerCycle ?? DEFAULT_FILES_PER_CYCLE;
  }

  /**
   * Hand over a page after which no text waits to be listed. The cycle goes
   * on while files are still to be noted or read, `read` of its share being
   * spent, and otherwise ends with its report. It ends too when the cursor
   * still names texts, whose files then wait for a later cycle.
   */
  private endPage(
    { documents, deleted }: Rendered,
    { filesPass: _pass, ...settled }: QuoCursor,
    media: QuoMedia | undefined,
    read: number,
    deadline: number | undefined,
  ): SyncResult<QuoCursor> {
    const more = { hasMore: true, deletedExternalIds: deleted };
    if (media && !settled.filesFrom) {
      return syncPage(documents, { ...settled, filesPass: { from: this.floor() } }, more);
    }
    const left = this.filesPerCycle - read;
    if (
      media &&
      !settled.files &&
      left > 0 &&
      !(deadline !== undefined && media.reader.endsSoon(deadline))
    ) {
      const next = media.store
        .dueDays(this.opts.host.now().getTime(), Math.min(left, this.filesPerCall))
        .map(({ chatId, day }) => ({ id: chatId, day }));
      if (next.length > 0) return syncPage(documents, { ...settled, files: { read, next } }, more);
    }
    return syncPage(documents, settled, {
      hasMore: false,
      deletedExternalIds: deleted,
      ...(this.opts.media ? { issues: this.opts.media.reader.issues() } : {}),
    });
  }

  /** List texts already emitted, newest first, for the files they carry. */
  private async noteFiles(
    cursor: QuoCursor,
    pass: NonNullable<QuoCursor["filesPass"]>,
    media: QuoMedia,
    opts: SyncOptions | undefined,
  ): Promise<SyncResult<QuoCursor>> {
    const fromMs = Date.parse(pass.from);
    let oldestMs: number | undefined;
    let after: string | undefined;
    for (let requests = 0; requests < MAX_REQUESTS_PER_CALL; requests++) {
      const page = await this.opts.client.listMessages(
        {
          createdAfter: iso(fromMs - 1),
          createdBefore: pass.before,
          after,
          limit: this.opts.pageLimit ?? QUO_PAGE_LIMIT,
        },
        opts?.signal,
      );
      for (const message of page.messages) {
        oldestMs = Math.min(oldestMs ?? Infinity, Date.parse(message.createdAt));
        if (message.media?.length) {
          await media.reader.note(messageFiles(this.opts.client, message));
        }
      }
      after = page.nextCursor ?? undefined;
      if (!after) break;
    }
    if (after && oldestMs !== undefined) {
      // One millisecond wide of the oldest text, as others may share its instant,
      // but always below where this call began.
      const before = Math.min(oldestMs + 1, pass.before ? Date.parse(pass.before) - 1 : Infinity);
      return syncPage(
        [],
        { ...cursor, filesPass: { from: pass.from, before: iso(before) } },
        { hasMore: true },
      );
    }
    return this.endPage(
      { documents: [], deleted: [] },
      { ...cursor, filesFrom: pass.from },
      media,
      0,
      opts?.run?.deadline,
    );
  }

  /** Emit again the texts whose files are due, with the files read. */
  private async readFiles(
    cursor: QuoCursor,
    { read, next }: NonNullable<QuoCursor["files"]>,
    media: QuoMedia,
    opts: SyncOptions | undefined,
  ): Promise<SyncResult<QuoCursor>> {
    const signal = opts?.signal;
    const deadline = opts?.run?.deadline;
    const messages: QuoMessage[] = [];
    for (const text of next) {
      const message = await this.readAgain(text, cursor.filesFrom, media, signal);
      if (message) messages.push(message);
    }
    let unnamedSince = cursor.unnamedSince;
    if (messages.length > 0) {
      await this.namesOf(messages, signal);
      unnamedSince = this.names.refusing()
        ? (unnamedSince ?? iso(this.opts.host.now().getTime()))
        : undefined;
      if (this.waitsForNames(unnamedSince)) {
        return this.walk({ ...cursor, unnamedSince }, media, opts);
      }
    }
    const budget = chatFileBudget(this.filesPerCall, deadline);
    const rendered = await this.render(messages, media, budget, signal);
    for (const message of messages) {
      const files = messageFiles(this.opts.client, message);
      await media.reader.settle(files, Boolean(message.media), budget);
    }
    if (budget.attempted > 0) {
      this.opts.host.log.info(`Read ${budget.attempted} file(s) sent with Quo texts`);
    }
    // At least one, so a step that finds nothing to read still counts.
    const spent = budget.halted ? this.filesPerCycle : read + Math.max(1, budget.attempted);
    const settled = { ...cursor, files: undefined, unnamedSince };
    return this.endPage(rendered, settled, media, spent, deadline);
  }

  /** Whether texts wait to be emitted again until Quo gives contact names. */
  private waitsForNames(unnamedSince: string | undefined): boolean {
    if (!unnamedSince || !this.names.refusing()) return false;
    return this.opts.host.now().getTime() - Date.parse(unnamedSince) < NAMES_WAIT_MS;
  }

  /**
   * A text whose files are due, as Quo has it now. Undefined when it is not to
   * be emitted again; its files then wait, or are no longer waited for.
   *
   * An error that concerns Quo as a whole is thrown: the cursor still names
   * the text for the next sync.
   */
  private async readAgain(
    { id, day }: { id: string; day: string },
    filesFrom: string | undefined,
    media: QuoMedia,
    signal: AbortSignal | undefined,
  ): Promise<QuoMessage | undefined> {
    const from = Math.max(
      ...[filesFrom, this.opts.dataCutoff]
        .map((at) => (at ? Date.parse(at) : Number.NaN))
        .filter(Number.isFinite),
      0,
    );
    let message: QuoMessage | null = null;
    // Before the span this source reads: left from before it was added again.
    if (day >= utcDay(iso(from))) {
      try {
        message = await this.opts.client.getMessage(id, signal);
      } catch (err) {
        const concernsText =
          err instanceof SyncError && (err.kind === "unknown" || err.kind === "transient");
        if (signal?.aborted || !concernsText) throw err;
        this.opts.host.log.warn(`A Quo text could not be read again for its files: ${err.message}`);
        await media.reader.postpone(id, [day], "text not read");
        return undefined;
      }
    }
    if (message && Date.parse(message.createdAt) >= from) return message;
    // A text deleted in Quo stays indexed, and its files can no longer be had.
    const nothing = { chatId: id, day, files: [], knows: () => false };
    await media.reader.settle(nothing, true, chatFileBudget(0));
    return undefined;
  }

  /** The names Quo's contacts give the other parties of these texts, by number. */
  private async namesOf(
    messages: readonly QuoMessage[],
    signal: AbortSignal | undefined,
  ): Promise<ReadonlyMap<string, string>> {
    const lines = await this.loadLines(signal);
    const phoneRegion = this.opts.host.ingestion?.phoneRegion;
    const ownNumbers = new Set(
      [...lines.values()].map((l) => canonicalPhone(l.number, phoneRegion) ?? l.number),
    );
    const counterparts = messages
      .flatMap((m) => [m.from, ...m.to])
      .map((raw) => canonicalPhone(raw, phoneRegion))
      .filter((p): p is string => Boolean(p) && !ownNumbers.has(p!));
    return this.names.namesFor(counterparts, signal);
  }

  /** Texts as documents, with the words of their recordings and the documents of their files. */
  private async render(
    messages: readonly QuoMessage[],
    media: QuoMedia | undefined,
    budget: ChatFileBudget,
    signal: AbortSignal | undefined,
  ): Promise<Rendered> {
    const rendered: Rendered = { documents: [], deleted: [] };
    const lines = await this.loadLines(signal);
    const phoneRegion = this.opts.host.ingestion?.phoneRegion;
    const names = await this.namesOf(messages, signal);

    for (const message of messages) {
      const files = messageFiles(this.opts.client, message, { names, phoneRegion });
      const heard =
        (await media?.reader.transcribe(files, budget, signal)) ?? new Map<string, never>();
      const parts = normalizeMessage(
        message,
        {
          providerId: this.opts.providerId,
          sourceId: this.opts.sourceId,
          organizationId: this.opts.organizationId,
          lines,
          phoneRegion,
          names,
        },
        recordingLines(files, heard),
      );
      rendered.documents.push(...parts);
      if (!media) continue;
      // The text's first document is the parent of all its attachments.
      const read = await media.reader.attachments(files, parts[0]!, budget, signal);
      rendered.documents.push(...read.documents);
      rendered.deleted.push(...read.retired);
    }
    return rendered;
  }

  /** The first walk's inclusive lower bound: the history window, or the data cutoff if later. */
  private floor(): string {
    const now = this.opts.host.now().getTime();
    const window = now - this.opts.historyDays * DAY_MS;
    const cutoff = this.opts.dataCutoff ? Date.parse(this.opts.dataCutoff) : Number.NaN;
    return iso(Number.isFinite(cutoff) ? Math.max(window, cutoff) : window);
  }

  private async loadLines(signal: AbortSignal | undefined): Promise<Map<string, QuoLine>> {
    const now = this.opts.host.now().getTime();
    if (this.lines && now - this.lines.at < LINES_TTL_MS) return this.lines.byId;
    const numbers = await this.opts.client.listPhoneNumbers(signal);
    const byId = new Map<string, QuoLine>();
    for (const n of numbers) {
      byId.set(n.id, { id: n.id, number: n.phoneNumber, ...(n.name ? { name: n.name } : {}) });
    }
    this.lines = { at: now, byId };
    return byId;
  }
}
