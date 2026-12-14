// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { syncPage } from "@omnesis/source-sdk";
import { computeContentHash } from "@omnesis/core";
import { continuationExternalIds, SyncError } from "@omnesis/types";
import { QUO_PAGE_LIMIT } from "./client.js";
import { callIsPending, expectsTranscript, normalizeCall } from "./calls-normalizer.js";
import { contactName, QuoContactNames } from "./contact-names.js";
import { canonicalPhone } from "./normalizer.js";
import { advance, extend, iso, within } from "./walk.js";
import type { SourceHost, SyncOptions, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId } from "@omnesis/types";
import type { QuoCallInclude, QuoClient } from "./client.js";
import type { QuoTranscripts } from "./calls-normalizer.js";
import type { QuoCallsCursor, QuoPendingCall } from "./calls-state.js";
import type { QuoLine } from "./normalizer.js";
import type { QuoCall } from "./schemas.js";
import type { Recent } from "./state.js";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/**
 * Calls one sync call aims to return. Each answered call costs one more
 * request for its transcript, so this is lower than quo-messages' target.
 */
const TARGET_CALLS_PER_CALL = 50;
/** List requests one sync call may spend, so a call always returns. */
const MAX_REQUESTS_PER_CALL = 20;
/** Pending calls one sync call reads again; the rest wait for the next one. */
const MAX_RECHECKS_PER_CALL = 10;
/** Most calls kept pending; the oldest are given up first. */
const MAX_PENDING = 2_000;
/** How far below the watermark each walk re-reads, as quo-messages does. */
export const CALLS_OVERLAP_MS = 10 * 60_000;
/** How long the number and member lists are reused before they are read again. */
const DIRECTORY_TTL_MS = 10 * 60_000;
/** How long a part Quo refuses to serve (a plan-gated section) stays off. */
const REFUSED_BACKOFF_MS = HOUR_MS;

const ALL_INCLUDES: readonly QuoCallInclude[] = ["summary", "voicemail"];

export interface QuoCallsSourceOptions {
  client: QuoClient;
  providerId: ProviderId;
  sourceId: SourceId;
  organizationId: string;
  host: SourceHost;
  /** How far back the first sync reads. */
  historyDays: number;
  /** How long after a call its summary and transcripts are still looked for. */
  lookbackHours: number;
  /** ISO 8601; nothing older is read, whatever `historyDays` says. */
  dataCutoff?: string;
  targetCallsPerCall?: number;
  pageLimit?: number;
}

/**
 * The organization's calls, every number and both directions, one document
 * per call.
 *
 * Calls are walked exactly as quo-messages walks texts (see its source for
 * the boundaries and the overlap re-read), with two differences. The call
 * list's `createdAt` bounds are inclusive, so each request reaches the
 * boundary instant itself. And a call is not finished when it is first
 * listed: its summary, transcript and voicemail transcript are written after
 * it ends. A call indexed while any of them is still being written is kept
 * pending and read again — once the walk is caught up, a few per sync — and
 * re-emitted onto its own id when what Quo returns has changed, until nothing
 * is pending or `lookbackHours` have passed since the call.
 *
 * Summaries and transcripts depend on the workspace's plan. A refusal (403)
 * leaves the call indexed without them and turns that part off for an hour;
 * a transcript Quo has nothing to list for (404) is no transcript. Neither
 * fails the sync.
 *
 * Quo exposes no deletion signal in the call list, so the walk sends no
 * snapshot. A pending call Quo no longer has (404) is reported deleted.
 */
export class QuoCallsSource {
  private readonly opts: QuoCallsSourceOptions;
  private readonly names: QuoContactNames;
  private lines: { at: number; byId: Map<string, QuoLine> } | undefined;
  private users: { at: number; byId: Map<string, string> } | undefined;
  private readonly refusedUntil = new Map<QuoCallInclude | "transcripts" | "users", number>();

  constructor(opts: QuoCallsSourceOptions) {
    this.opts = opts;
    this.names = new QuoContactNames(
      opts.client,
      () => this.now(),
      opts.host.log,
      opts.host.ingestion?.phoneRegion,
    );
  }

  async sync(
    cursor: QuoCallsCursor | null,
    opts?: SyncOptions,
  ): Promise<SyncResult<QuoCallsCursor>> {
    try {
      return await this.runSync(cursor, opts?.signal);
    } catch (err) {
      if (err instanceof SyncError || opts?.signal?.aborted) throw err;
      throw new SyncError("unknown", err instanceof Error ? err.message : String(err), {
        cause: err,
      });
    }
  }

  private now(): number {
    return this.opts.host.now().getTime();
  }

  private async runSync(
    cursor: QuoCallsCursor | null,
    signal: AbortSignal | undefined,
  ): Promise<SyncResult<QuoCallsCursor>> {
    const log = this.opts.host.log;
    const watermark = cursor?.watermark;
    const walk = cursor?.walk ?? (watermark ? {} : { floor: this.floor() });
    const floorMs = walk.floor ? Date.parse(walk.floor) : undefined;
    const watermarkMs = watermark ? Date.parse(watermark.at) : undefined;
    const lowerMs = watermarkMs !== undefined ? watermarkMs - CALLS_OVERLAP_MS : floorMs;
    const emitted = new Set([
      ...(watermark?.ids ?? []),
      ...(cursor?.recent ?? []).map((r) => r.id),
    ]);
    const belowIds = new Set(walk.below?.ids ?? []);
    const belowMs = walk.below ? Date.parse(walk.below.at) : undefined;

    const target = this.opts.targetCallsPerCall ?? TARGET_CALLS_PER_CALL;
    const fresh: QuoCall[] = [];
    const freshIds = new Set<string>();
    let top = walk.top;
    let below = walk.below;
    const recent: Recent = [...(walk.recent ?? [])];
    let after: string | undefined;
    const seenPageCursors = new Set<string>();
    let exhausted = false;
    let malformed = 0;

    for (let requests = 0; requests < MAX_REQUESTS_PER_CALL; requests++) {
      const page = await this.listCalls(
        {
          createdFrom: lowerMs !== undefined ? iso(lowerMs) : undefined,
          createdTo: belowMs !== undefined ? iso(belowMs) : undefined,
          after,
          limit: this.opts.pageLimit ?? QUO_PAGE_LIMIT,
        },
        signal,
      );
      malformed += page.malformed;
      for (const call of page.calls) {
        const ms = Date.parse(call.createdAt);
        if (lowerMs !== undefined && ms < lowerMs) continue;
        if (watermarkMs !== undefined && ms <= watermarkMs && emitted.has(call.id)) continue;
        if (belowMs !== undefined && (ms > belowMs || (ms === belowMs && belowIds.has(call.id))))
          continue;
        if (freshIds.has(call.id)) continue;
        freshIds.add(call.id);
        fresh.push(call);
        top = extend(top, ms, call.id, (a, b) => a > b);
        below = extend(below, ms, call.id, (a, b) => a < b);
        recent.push({ id: call.id, at: iso(ms) });
      }
      if (!page.nextCursor) {
        exhausted = true;
        break;
      }
      if (seenPageCursors.has(page.nextCursor)) {
        throw new SyncError(
          "unknown",
          "Quo returned the same call page twice; stopping this sync.",
        );
      }
      seenPageCursors.add(page.nextCursor);
      after = page.nextCursor;
      if (fresh.length >= target) break;
    }

    if (!exhausted && fresh.length === 0) {
      throw new SyncError(
        "unknown",
        `Quo listed only already-indexed or unreadable calls (${malformed} unreadable) for ${MAX_REQUESTS_PER_CALL} requests; the sync cannot move past them.`,
      );
    }
    if (malformed > 0) {
      log.warn(`Skipped ${malformed} Quo call record(s) that did not match the expected shape`);
    }

    const cutoff = this.now() - this.opts.lookbackHours * HOUR_MS;
    let pending: QuoPendingCall[] = [...(cursor?.pending ?? [])];
    const documents: DocumentInput[] = [];
    const deleted: string[] = [];

    const transcriptsByCall = new Map<string, QuoTranscripts>();
    for (const call of fresh) transcriptsByCall.set(call.id, await this.transcripts(call, signal));
    const normalized = await this.normalizeAll(fresh, transcriptsByCall, undefined, signal);
    for (const [index, call] of fresh.entries()) {
      const parts = normalized[index]!;
      documents.push(...parts);
      const transcripts = transcriptsByCall.get(call.id)!;
      // A call read while Quo refused part of it is filled in once access is back.
      if (
        Date.parse(call.createdAt) >= cutoff &&
        (callIsPending(call, transcripts) || this.degraded(transcripts))
      ) {
        pending = pending.filter((p) => p.id !== call.id);
        pending.push(pendingEntry(call.id, iso(Date.parse(call.createdAt)), parts));
      }
    }

    if (!exhausted) {
      return syncPage(
        documents,
        {
          v: 1,
          watermark,
          ...(cursor?.recent ? { recent: cursor.recent } : {}),
          walk: { ...walk, top, below, recent: within(recent, top, CALLS_OVERLAP_MS) },
          ...(pending.length ? { pending: bound(pending) } : {}),
        },
        { hasMore: true },
      );
    }

    // Caught up: read a few pending calls again for parts written since. While
    // Quo is refusing any part of a call, a re-read could only see less than
    // was indexed, so none is spent until the refusal's hour is over.
    const fresher = new Set(fresh.map((c) => c.id));
    const waiting = this.refusing();
    const stillPending: QuoPendingCall[] = [];
    const due: QuoPendingCall[] = [];
    for (const entry of pending) {
      if (Date.parse(entry.at) < cutoff) continue;
      if (waiting || fresher.has(entry.id) || due.length >= MAX_RECHECKS_PER_CALL) {
        stillPending.push(entry);
      } else due.push(entry);
    }
    const reread = await this.recheck(due, signal);
    documents.push(...reread.documents);
    deleted.push(...reread.deleted);
    // Calls read again go to the back of the queue, so every pending call gets its turn.
    const nextPending = bound([...stillPending, ...reread.pending]);

    const next = advance(watermark, top) ?? (walk.floor ? { at: walk.floor, ids: [] } : undefined);
    const kept = within([...(cursor?.recent ?? []), ...recent], next, CALLS_OVERLAP_MS);
    if (fresh.length > 0 || reread.documents.length > 0) {
      log.info(
        `Quo calls sync caught up: ${fresh.length} new call(s), ${reread.documents.length} updated; watermark ${next?.at}`,
      );
    }
    return syncPage(
      documents,
      {
        v: 1,
        watermark: next,
        ...(kept.length ? { recent: kept } : {}),
        ...(nextPending.length ? { pending: nextPending } : {}),
      },
      { hasMore: false, deletedExternalIds: deleted },
    );
  }

  /** Read pending calls again; re-emit those that changed and keep those still incomplete. */
  private async recheck(
    due: QuoPendingCall[],
    signal: AbortSignal | undefined,
  ): Promise<{ documents: DocumentInput[]; deleted: string[]; pending: QuoPendingCall[] }> {
    const documents: DocumentInput[] = [];
    const deleted: string[] = [];
    const pending: QuoPendingCall[] = [];
    if (due.length === 0) return { documents, deleted, pending };
    const calls: QuoCall[] = [];
    const transcriptsByCall = new Map<string, QuoTranscripts>();
    for (const entry of due) {
      const call = await this.getCall(entry.id, signal);
      if (!call) {
        deleted.push(...continuationExternalIds(entry.id, entry.parts ?? 1));
        continue;
      }
      calls.push(call);
      transcriptsByCall.set(call.id, await this.transcripts(call, signal));
    }
    // Quo stamps no time on a summary, so a call that changed is dated by this read.
    const observedAt = iso(this.now());
    const byId = new Map(due.map((d) => [d.id, d]));
    const normalized = await this.normalizeAll(calls, transcriptsByCall, observedAt, signal);
    for (const [index, call] of calls.entries()) {
      const parts = normalized[index]!;
      const entry = byId.get(call.id)!;
      const transcripts = transcriptsByCall.get(call.id)!;
      if (this.degraded(transcripts)) {
        // Quo refused part of this read: what is indexed stays as it is, and
        // the call is read again once the refusal's hour is over.
        pending.push(entry);
        continue;
      }
      const reread = pendingEntry(entry.id, entry.at, parts);
      // A call that takes fewer documents than it did is emitted again too:
      // its hash covers every part, and the gateway drops the parts past the
      // count the first one declares.
      if (reread.hash !== entry.hash) documents.push(...parts);
      if (callIsPending(call, transcripts)) pending.push(reread);
    }
    return { documents, deleted, pending };
  }

  private async normalizeAll(
    calls: QuoCall[],
    transcriptsByCall: ReadonlyMap<string, QuoTranscripts>,
    observedAt: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<DocumentInput[][]> {
    if (calls.length === 0) return [];
    const phoneRegion = this.opts.host.ingestion?.phoneRegion;
    const lines = await this.loadLines(signal);
    const users = await this.loadUsers(signal);
    const ownNumbers = new Set(
      [...lines.values()].map((l) => canonicalPhone(l.number, phoneRegion) ?? l.number),
    );
    const counterparts = calls
      .flatMap((c) => c.participants.map((p) => p.phoneNumber))
      .map((raw) => canonicalPhone(raw, phoneRegion))
      .filter((p): p is string => Boolean(p) && !ownNumbers.has(p!));
    const names = await this.names.namesFor(counterparts, signal);
    return calls.map((call) =>
      normalizeCall(call, transcriptsByCall.get(call.id) ?? "skipped", {
        providerId: this.opts.providerId,
        sourceId: this.opts.sourceId,
        organizationId: this.opts.organizationId,
        lines,
        phoneRegion,
        names,
        users,
        ...(observedAt ? { observedAt } : {}),
      }),
    );
  }

  /**
   * One page of calls with every optional section Quo will serve. A section
   * the workspace's plan does not include is refused (403); the page is read
   * again without it, and it stays off for an hour. A refusal of the bare
   * list is the sync's.
   */
  private async listCalls(
    params: Omit<Parameters<QuoClient["listCalls"]>[0], "include">,
    signal: AbortSignal | undefined,
  ) {
    for (;;) {
      const include = this.includes();
      try {
        return await this.opts.client.listCalls({ ...params, include }, signal);
      } catch (err) {
        if (!this.refuseSection(err, include)) throw err;
      }
    }
  }

  private async getCall(id: string, signal: AbortSignal | undefined): Promise<QuoCall | null> {
    for (;;) {
      const include = this.includes();
      try {
        return await this.opts.client.getCall(id, include, signal);
      } catch (err) {
        if (!this.refuseSection(err, include)) throw err;
      }
    }
  }

  /**
   * Whether a read is missing a part Quo refused rather than one that does not
   * exist: a section left out of the call, its transcripts, the workspace's
   * members, or its contacts' names.
   */
  private degraded(transcripts: QuoTranscripts): boolean {
    return transcripts === "unavailable" || this.refusing();
  }

  /** Whether any optional part of a call is being refused right now. */
  private refusing(): boolean {
    const now = this.now();
    return [...this.refusedUntil.values()].some((until) => now < until) || this.names.refusing();
  }

  private includes(): QuoCallInclude[] {
    const now = this.now();
    return ALL_INCLUDES.filter((part) => now >= (this.refusedUntil.get(part) ?? 0));
  }

  /** Turn off the most optional section after a refusal; false when there is none left to drop. */
  private refuseSection(err: unknown, include: QuoCallInclude[]): boolean {
    if (!(err instanceof SyncError) || err.kind !== "permission" || include.length === 0) {
      return false;
    }
    const part = include.includes("summary") ? "summary" : include[0]!;
    this.refusedUntil.set(part, this.now() + REFUSED_BACKOFF_MS);
    this.opts.host.log.warn(
      `Quo would not include call ${part === "summary" ? "summaries" : "voicemails"}, so calls are indexed without them for now: ${err.message}`,
    );
    return true;
  }

  private async transcripts(
    call: QuoCall,
    signal: AbortSignal | undefined,
  ): Promise<QuoTranscripts> {
    if (!expectsTranscript(call)) return "skipped";
    if (this.now() < (this.refusedUntil.get("transcripts") ?? 0)) return "unavailable";
    try {
      return (await this.opts.client.listCallTranscripts(call.id, signal)) ?? "none";
    } catch (err) {
      if (!(err instanceof SyncError) || err.kind !== "permission") throw err;
      this.refusedUntil.set("transcripts", this.now() + REFUSED_BACKOFF_MS);
      this.opts.host.log.warn(
        `Quo would not serve call transcripts, so calls are indexed without them for now: ${err.message}`,
      );
      return "unavailable";
    }
  }

  /** The first walk's inclusive lower bound: the history window, or the data cutoff if later. */
  private floor(): string {
    const now = this.now();
    const window = now - this.opts.historyDays * DAY_MS;
    const cutoff = this.opts.dataCutoff ? Date.parse(this.opts.dataCutoff) : Number.NaN;
    return iso(Number.isFinite(cutoff) ? Math.max(window, cutoff) : window);
  }

  private async loadLines(signal: AbortSignal | undefined): Promise<Map<string, QuoLine>> {
    const now = this.now();
    if (this.lines && now - this.lines.at < DIRECTORY_TTL_MS) return this.lines.byId;
    const numbers = await this.opts.client.listPhoneNumbers(signal);
    const byId = new Map<string, QuoLine>();
    for (const n of numbers) {
      byId.set(n.id, { id: n.id, number: n.phoneNumber, ...(n.name ? { name: n.name } : {}) });
    }
    this.lines = { at: now, byId };
    return byId;
  }

  /**
   * The workspace's members by id, to say who answered or placed a call. A
   * key that may not list members gets no names, and calls are indexed as
   * before.
   */
  private async loadUsers(signal: AbortSignal | undefined): Promise<Map<string, string>> {
    const now = this.now();
    if (this.users && now - this.users.at < DIRECTORY_TTL_MS) return this.users.byId;
    const byId = new Map<string, string>();
    if (now >= (this.refusedUntil.get("users") ?? 0)) {
      try {
        for (const user of await this.opts.client.listUsers(signal)) {
          const name = contactName({ ...user, company: null, properties: [] });
          if (name) byId.set(user.id, name);
        }
      } catch (err) {
        if (!(err instanceof SyncError) || !refuses(err)) throw err;
        this.refusedUntil.set("users", now + REFUSED_BACKOFF_MS);
        this.opts.host.log.warn(
          `Quo would not list workspace members, so calls name no one who answered them: ${err.message}`,
        );
      }
    }
    this.users = { at: now, byId };
    return byId;
  }
}

/** A refusal a retry would only repeat: no permission, or no such endpoint. */
function refuses(err: SyncError): boolean {
  return err.kind === "permission" || (err.kind === "unknown" && /HTTP 40[04]/.test(err.message));
}

/** Keep the newest pending calls under the cap. */
function bound(pending: QuoPendingCall[]): QuoPendingCall[] {
  if (pending.length <= MAX_PENDING) return pending;
  return [...pending].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, MAX_PENDING);
}

/**
 * What the cursor keeps of a call still being written: a hash of everything
 * emitted for it, and how many documents that was when more than one. A call
 * of one document keeps that document's own hash.
 */
function pendingEntry(id: string, at: string, parts: readonly DocumentInput[]): QuoPendingCall {
  const hash =
    parts.length === 1
      ? parts[0]!.contentHash
      : computeContentHash(parts.map((part) => part.contentHash).join("\n"));
  return { id, at, hash, ...(parts.length > 1 ? { parts: parts.length } : {}) };
}
