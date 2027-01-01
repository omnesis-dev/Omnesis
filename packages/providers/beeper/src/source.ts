// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * The sync loop.
 *
 * Beeper is a conduit, not a source: each network connected in it (LinkedIn,
 * iMessage, Instagram) is a source of its own, created with the one Beeper
 * account it reads. A cycle walks that account's chat list, ordered by last
 * activity, newest first, and keeps the account's own watermark: a network
 * connected to Beeper later than the others arrives with history older than
 * theirs, so its sources never share one. A walk pages back until it reaches the
 * floor: on a first sync the start of the history window, afterwards the
 * newest activity the previous cycle covered less a late-arrival window (a
 * bridge can deliver a message late under its original timestamp). Chats
 * inside that window whose activity has not moved since the previous cycle are
 * skipped; every other chat above the floor is read, and its UTC days from the
 * floor's day onward are rendered whole, so a day that gained a message is
 * re-emitted complete: every document of it, when the day is long enough to
 * continue past one. The gateway removes the documents a day no longer needs
 * once it has shrunk; a day that renders nothing any more writes no document
 * for the gateway to learn that from, so the source names its documents as
 * deleted itself (see below). An account's watermark moves only when its walk has
 * read every chat it listed, and only while Beeper reports the account
 * connected.
 *
 * A chat's activity is not the whole story: Beeper leaves it where it was
 * when someone replies only in a thread (Slack, Discord, Matrix). So a walk
 * that starts from a watermark first searches the account's messages sent
 * after the floor, and a chat counts as active at its newest message there
 * when that is later than what the chat list says. A chat the search found
 * that the listing does not reach is read all the same.
 *
 * A reply names the message it answers. When that message is older than the
 * days a chat's read covers, it is fetched on its own, so the reply's parent
 * is named in that older day's document.
 *
 * One bounded step per `sync()` call (the account list, one page of the chat
 * list, or a few chats), with the cursor handed back in between, so a cycle
 * that stops (Beeper was closed) resumes where it was. Polling the list is the
 * source of truth; the API's WebSocket is at-most-once with no replay and is
 * not used.
 *
 * Files are read after the chats (`media.ts`), a few chat-days per call and a
 * capped number per cycle, so text is searchable first and a long backlog of
 * photos never holds back new messages. Only a walk from a watermark reads the
 * files of its chats at once, while they fit one call.
 *
 * Deliberately not done, and why:
 *  - No snapshot, and no deletion inferred from an absence. Beeper holds a
 *    window of each network's history, not an archive, and that window
 *    differs per network and per install; reporting an absence from it would
 *    delete documents whose messages still exist on the network. A message
 *    Beeper marks deleted is left out the next time its day is rendered. The
 *    one deletion reported is a day Beeper still lists, whole, with a message
 *    marked deleted and nothing left to render: every document of that day is
 *    named, the later ones from the count the cursor keeps for a day written
 *    as more than one.
 *  - Edits, reactions and deletions that leave a chat's last activity where it
 *    was are picked up the next time the chat has activity, or on a resync.
 *  - Contact lists are not read. A participant carries the same identifiers a
 *    contact does, and a contact nobody has talked to is not a conversation.
 */

import { setTimeout as pause } from "node:timers/promises";
import { createLogger } from "@omnesis/core";
import { applyDataCutoff, chatFileBudget, syncPage } from "@omnesis/source-sdk";
import { SyncError, continuationExternalIds } from "@omnesis/types";
import { beeperDayFiles, messagesByDay, withHeardVoices } from "./media.js";
import { emptiedDays, normalizeChat } from "./normalizer.js";
import {
  DAY_MS,
  DEFAULT_HISTORY_DAYS,
  DEFAULT_TUNING,
  HEALTHY_ACCOUNT_STATES,
  LATE_ARRIVAL_WINDOW_MS,
  chatDayExternalId,
  utcDay,
  utcDayStart,
} from "./types.js";
import type {
  ChatFileBudget,
  ChatFileReader,
  ChatFileStore,
  SyncOptions,
  SyncResult,
} from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId, SyncIssue } from "@omnesis/types";
import type { BeeperClient } from "./client.js";
import type { BeeperCursor, BeeperPass, BeeperWalk } from "./state.js";
import type { BeeperAccount, BeeperChat, BeeperMessage, BeeperTuning } from "./types.js";

const log = createLogger("source:beeper");

export interface BeeperSourceOptions {
  client: BeeperClient;
  providerId: ProviderId;
  sourceId: SourceId;
  /** The Beeper account (one connected network) this source reads. */
  account: string;
  historyDays?: number;
  dataCutoff?: string;
  /** Region hint for phone numbers that arrive without a country code. */
  phoneRegion?: string;
  now?: () => number;
  tuning?: Partial<BeeperTuning>;
  /** Reads the files sent in chats; without it a message shows their kind and name alone. */
  media?: { reader: ChatFileReader; store: ChatFileStore };
}

/** A chat's messages from some day on, as one read found them. */
interface ChatRead {
  chat: BeeperChat;
  messages: BeeperMessage[];
  /** Older messages that replies on the read days answer. */
  parents: BeeperMessage[];
  skipped: number;
  truncated: boolean;
  /** The first day to render. */
  fromDay: string;
  /** The oldest day read, when Beeper did not finish loading it. */
  partialDay?: string;
}

export class BeeperSource {
  private readonly opts: BeeperSourceOptions;
  private readonly tuning: BeeperTuning;
  private readonly cutoffMs: number | undefined;
  /** The account list of the running cycle, by account id. Re-read when absent. */
  private accounts: Map<string, BeeperAccount> | undefined;
  /** The chat whose files are being read, so its next days need no new read. */
  private open: { asked: string; read: ChatRead } | undefined;

  constructor(opts: BeeperSourceOptions) {
    this.opts = opts;
    this.tuning = { ...DEFAULT_TUNING, ...opts.tuning };
    const cutoff = opts.dataCutoff ? Date.parse(opts.dataCutoff) : NaN;
    this.cutoffMs = Number.isFinite(cutoff) ? cutoff : undefined;
  }

  async sync(cursor: BeeperCursor | null, opts?: SyncOptions): Promise<SyncResult<BeeperCursor>> {
    try {
      return await this.step(cursor, opts);
    } catch (err) {
      if (err instanceof SyncError || opts?.signal?.aborted) throw err;
      throw new SyncError("unknown", err instanceof Error ? err.message : String(err), {
        cause: err,
      });
    }
  }

  private async step(
    prior: BeeperCursor | null,
    opts: SyncOptions | undefined,
  ): Promise<SyncResult<BeeperCursor>> {
    const signal = opts?.signal;
    const media = this.opts.media;
    // A first sync and a resync alike start from no cursor.
    if (!prior) await media?.store.readAgain();
    else await media?.store.open();
    const cur: BeeperCursor = structuredClone(prior ?? { v: 1 });

    if (!cur.pass) {
      // Also the cycle's check that Beeper is running and the token still works.
      const skipped = await this.loadAccounts(signal);
      if (!this.accounts?.has(this.opts.account)) throw accountGoneError(this.opts.account);
      cur.pass = { skipped, truncated: 0 };
      log.info("Cycle start");
      return syncPage([], cur, { hasMore: true });
    }

    const pass = cur.pass;
    if (!pass.walk) {
      // A cursor written by an earlier build may carry a queue of accounts
      // still to walk; an empty one means the walk is done.
      if (pass.walked || pass.queue?.length === 0) {
        const page = await this.filesPage(cur, pass, opts);
        return page ?? this.finish(cur, pass, signal);
      }
      delete pass.queue;
      const account = this.opts.account;
      const known = cur.accounts?.[account];
      const watermark = known?.watermark;
      const files = media?.reader.active === true;
      // The files of days already indexed are found by walking them once more.
      const floor = this.floorFor(files && !known?.files ? undefined : watermark);
      pass.walk = {
        account,
        floor,
        target: watermark ?? floor,
        // A first walk reads every chat above the history window whole, so
        // only a walk from a watermark has replies to look for.
        ...(watermark !== undefined ? { searching: true, searched: {} } : {}),
        ...(files ? { files } : {}),
        listing: true,
        pending: [],
        seen: {},
      };
      return syncPage([], cur, { hasMore: true });
    }

    const walk = pass.walk;
    if (walk.pending.length > 0) {
      const { docs, deleted } = await this.readPending(cur, pass, walk, signal);
      return syncPage(applyDataCutoff(docs, this.cutoffDate(), log, "chat-days"), cur, {
        hasMore: true,
        ...(deleted.length > 0 ? { deletedExternalIds: deleted } : {}),
      });
    }

    if (walk.searching) {
      await this.searchPage(pass, walk, signal);
      return syncPage([], cur, { hasMore: true });
    }

    if (walk.listing) {
      await this.listPage(pass, walk, this.unchanged(cur, walk), signal);
      return syncPage([], cur, { hasMore: true });
    }

    if (!this.accounts) await this.loadAccounts(signal);
    // An account still connecting or backfilling, or one that needs attention,
    // can gain chats dated before anything it has shown so far. Its watermark
    // stays where it was until Beeper reports it connected, so the next cycle
    // lists it from the same floor again; unchanged days are a no-op downstream.
    if (this.accounts?.get(walk.account)?.status === "connected") {
      const before = cur.accounts?.[walk.account];
      const watermark = Math.max(before?.watermark ?? walk.target, walk.target);
      const keepAfter = watermark - LATE_ARRIVAL_WINDOW_MS;
      cur.accounts = {
        ...cur.accounts,
        [walk.account]: {
          watermark,
          recent: Object.fromEntries(
            Object.entries({ ...before?.recent, ...walk.seen }).filter(([, at]) => at > keepAfter),
          ),
          ...(before?.split ? { split: before.split } : {}),
          ...(walk.files ? { files: true } : {}),
        },
      };
    } else if (walk.files && cur.accounts?.[walk.account]?.watermark !== undefined) {
      // Its files were found all the same: a network that stays disconnected
      // must not have its whole history window walked again every cycle.
      cur.accounts = {
        ...cur.accounts,
        [walk.account]: { ...cur.accounts[walk.account]!, files: true },
      };
    }
    delete pass.walk;
    pass.walked = true;
    return syncPage([], cur, { hasMore: true });
  }

  /** The account is walked: report what the cycle survived and end it. */
  private async finish(
    cur: BeeperCursor,
    pass: BeeperPass,
    signal: AbortSignal | undefined,
  ): Promise<SyncResult<BeeperCursor>> {
    if (!this.accounts) await this.loadAccounts(signal);
    const issues = this.issuesFor(pass);
    // Beeper answers from its own copy. While it is cut off from the network, or
    // still catching up with it, that copy says nothing about the network itself.
    const status = this.accounts?.get(this.opts.account)?.status?.trim();
    const live = !status || status === "connected";
    delete cur.pass;
    this.accounts = undefined;
    this.open = undefined;
    log.info("Cycle complete");
    return syncPage([], cur, {
      hasMore: false,
      issues,
      ...(live ? {} : { frontier: { upstreamRead: false } }),
    });
  }

  /** Chats the last cycle read, by activity; none when this walk goes over them for their files. */
  private unchanged(cur: BeeperCursor, walk: BeeperWalk): Readonly<Record<string, number>> {
    const known = cur.accounts?.[walk.account];
    return walk.files && !known?.files ? {} : (known?.recent ?? {});
  }

  /**
   * One step of reading the files that are due, once the walk is done;
   * undefined when none is, or the cycle has read its share.
   */
  private async filesPage(
    cur: BeeperCursor,
    pass: BeeperPass,
    opts: SyncOptions | undefined,
  ): Promise<SyncResult<BeeperCursor> | undefined> {
    const media = this.opts.media;
    if (!media?.reader.active) return undefined;
    const signal = opts?.signal;
    const target = pass.filesOf;
    let docs: DocumentInput[] = [];
    let deleted: string[] = [];
    if (target) {
      const budget = chatFileBudget(this.tuning.filesPerCall, opts?.run?.deadline);
      try {
        ({ docs, deleted } = await this.readFiles(cur, target, budget, signal));
      } catch (err) {
        if (signal?.aborted || (err instanceof SyncError && err.kind === "auth")) throw err;
        // The chat could not be read again. Its files wait their turn; a
        // Beeper that is closed is reported by the next cycle's first request.
        log.warn(`The files of a chat could not be read this cycle: ${describe(err)}`);
        await media.reader.postpone(target.chatId, target.days, "chat not read");
        budget.halted = true;
      }
      delete pass.filesOf;
      // At least one, so a step that finds nothing to read still counts.
      pass.filesRead = budget.halted
        ? this.tuning.filesPerCycle
        : (pass.filesRead ?? 0) + Math.max(1, budget.attempted);
    }
    const deadline = opts?.run?.deadline;
    const more =
      (pass.filesRead ?? 0) < this.tuning.filesPerCycle &&
      (deadline === undefined || !media.reader.endsSoon(deadline));
    const next = more ? media.store.nextDue(this.now(), this.tuning.filesPerCall) : undefined;
    if (!target && !next) return undefined;
    if (next) pass.filesOf = next;
    // With nothing left to read, the next call closes the cycle.
    else pass.filesRead = this.tuning.filesPerCycle;
    return syncPage(applyDataCutoff(docs, this.cutoffDate(), log, "chat-days"), cur, {
      hasMore: true,
      ...(deleted.length > 0 ? { deletedExternalIds: deleted } : {}),
    });
  }

  /** Read the due files of some days of one chat, and render those days again. */
  private async readFiles(
    cur: BeeperCursor,
    target: { chatId: string; days: string[] },
    budget: ChatFileBudget,
    signal: AbortSignal | undefined,
  ): Promise<{ docs: DocumentInput[]; deleted: string[] }> {
    const { chatId, days } = target;
    if (!this.accounts) await this.loadAccounts(signal);
    const fromDay = days.reduce((min, day) => (day < min ? day : min));
    let read = this.open?.read;
    if (!read || read.chat.id !== chatId || this.open!.asked > fromDay) {
      // Back to the oldest day this cycle can reach in the chat, so the steps
      // that follow, each on older days, do not read it from the start again.
      const ahead = this.opts.media!.store.nextDue(this.now(), this.tuning.filesPerCycle, chatId);
      const asked = [fromDay, ...(ahead?.days ?? [])].reduce((a, b) => (a < b ? a : b));
      const fresh = await this.readChat(chatId, asked, signal);
      // The walk rendered every day; one read in part here would replace it.
      if (fresh?.partialDay) fresh.fromDay = dayAfter(fresh.partialDay);
      this.open = fresh ? { asked, read: fresh } : undefined;
      read = fresh ?? undefined;
    }
    if (!read) {
      await this.opts.media!.reader.postpone(chatId, days, "chat not listed");
      return { docs: [], deleted: [] };
    }
    const wanted = new Set(days);
    const { docs, retired } = await this.render(read, budget, signal, wanted);
    const whole = read.skipped === 0 && !read.truncated;
    const byDay = messagesByDay(read.messages, fromDay);
    for (const day of days) {
      await this.opts.media!.reader.settle(
        beeperDayFiles(this.opts.client, read.chat, day, byDay.get(day) ?? []),
        whole,
        budget,
      );
    }
    const account = this.opts.account;
    const split = { ...cur.accounts?.[account]?.split };
    noteSplit(split, docs);
    this.keepSplit(cur, account, split);
    if (budget.attempted > 0) log.info(`Read ${budget.attempted} files of a chat`);
    return { docs, deleted: retired };
  }

  /**
   * A chat's days as documents, with the transcripts and attachments of their
   * files; only the days in `only`, when given.
   */
  private async render(
    read: ChatRead,
    budget: ChatFileBudget,
    signal: AbortSignal | undefined,
    only?: ReadonlySet<string>,
  ): Promise<{ docs: DocumentInput[]; retired: string[] }> {
    const { chat, fromDay } = read;
    const media = this.opts.media?.reader;
    const cutoffDay = this.cutoffMs === undefined ? "" : utcDay(this.cutoffMs);
    const files = [...messagesByDay(read.messages, fromDay)]
      .filter(([day]) => media?.active && day >= cutoffDay && (!only || only.has(day)))
      // Newest first, as the days most likely to be looked for.
      .sort(([a], [b]) => (a < b ? 1 : -1))
      .map(([day, messages]) => ({
        day,
        messages,
        files: beeperDayFiles(this.opts.client, chat, day, messages),
      }));

    const spoken = new Map<string, BeeperMessage>();
    for (const day of files) {
      const heard = await media!.transcribe(day.files, budget, signal);
      for (const message of withHeardVoices(day.messages, heard)) spoken.set(message.id, message);
    }
    const docs = normalizeChat(
      chat,
      [...read.messages.map((message) => spoken.get(message.id) ?? message), ...read.parents],
      {
        providerId: this.opts.providerId,
        sourceId: this.opts.sourceId,
        account: this.accounts?.get(chat.accountID),
        phoneRegion: this.opts.phoneRegion,
      },
      fromDay,
    ).filter((doc) => !only || only.has(String(doc.metadata.extra?.date)));

    // The day's first document is the parent of all its attachments.
    const parents = new Map(docs.map((doc) => [doc.externalId, doc]));
    const retired: string[] = [];
    for (const day of files) {
      const parent = parents.get(chatDayExternalId(chat.id, day.day));
      if (!parent) {
        await media!.forget(day.files);
        continue;
      }
      const attached = await media!.attachments(day.files, parent, budget, signal);
      docs.push(...attached.documents);
      retired.push(...attached.retired);
    }
    return { docs, retired };
  }

  /** A chat and its messages from `fromDay` on; null when Beeper has no such chat. */
  private async readChat(
    chatId: string,
    fromDay: string,
    signal: AbortSignal | undefined,
  ): Promise<ChatRead | null> {
    const chat = await this.opts.client.getChat(chatId, this.tuning.maxParticipants, signal);
    if (!chat) return null;
    const read = await this.readMessages(chatId, fromDay, signal);
    const parents = await this.readParents(chatId, read.messages, read.fromDay, signal);
    return { chat, ...read, parents };
  }

  /** Remember how many documents each long day has; nothing when there is none. */
  private keepSplit(cur: BeeperCursor, account: string, split: Record<string, number>): void {
    const { split: before, ...state } = cur.accounts?.[account] ?? {};
    if (Object.keys(split).length > 0) {
      cur.accounts = { ...cur.accounts, [account]: { ...state, split } };
    } else if (before) {
      cur.accounts = { ...cur.accounts, [account]: state };
    }
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** Where a new cycle stops listing: never before the history window or the cutoff. */
  private floorFor(watermark: number | undefined): number {
    const window = this.now() - (this.opts.historyDays ?? DEFAULT_HISTORY_DAYS) * DAY_MS;
    const floor = watermark !== undefined ? watermark - LATE_ARRIVAL_WINDOW_MS : window;
    return this.cutoffMs !== undefined ? Math.max(floor, this.cutoffMs - 1) : floor;
  }

  private cutoffDate(): Date | undefined {
    return this.cutoffMs !== undefined ? new Date(this.cutoffMs) : undefined;
  }

  /** Read the account list; returns how many accounts were unreadable. */
  private async loadAccounts(signal: AbortSignal | undefined): Promise<number> {
    const { accounts, skipped } = await this.opts.client.listAccounts(signal);
    this.accounts = new Map(accounts.map((account) => [account.accountID, account]));
    if (skipped > 0) log.warn(`Skipped ${skipped} unreadable Beeper accounts`);
    return skipped;
  }

  /** One page of the account's messages sent after the floor; notes each chat's newest. */
  private async searchPage(
    pass: BeeperPass,
    walk: BeeperWalk,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const page = await this.opts.client.searchMessages(
      { accountId: walk.account, after: walk.floor, cursor: walk.searchCursor },
      signal,
    );
    // Not counted as skipped: an unreadable message is counted when its chat is read.
    if (page.skipped > 0)
      log.warn(`Skipped ${page.skipped} unreadable messages in the message search`);
    const searched = (walk.searched ??= {});
    for (const hit of page.items) {
      // The filter is the server's; a message of another account is never taken on trust.
      if (hit.accountId !== undefined && hit.accountId !== walk.account) continue;
      if (hit.time <= walk.floor) continue;
      searched[hit.chatId] = Math.max(searched[hit.chatId] ?? hit.time, hit.time);
    }
    walk.searchPages = (walk.searchPages ?? 0) + 1;

    const stuck = page.oldestCursor !== undefined && page.oldestCursor === walk.searchCursor;
    if (stuck) log.warn("Beeper returned the same message-search cursor twice; ending the search");
    const capped = walk.searchPages >= this.tuning.maxSearchPages;
    if (capped && page.hasMore) {
      log.info(
        `Searched ${walk.searchPages} pages of recent messages; older ones wait for their chat's next activity`,
      );
    }
    if (capped || !page.hasMore || !page.oldestCursor || stuck) {
      walk.searching = false;
      delete walk.searchCursor;
      delete walk.searchPages;
      return;
    }
    walk.searchCursor = page.oldestCursor;
  }

  /**
   * One page of the chat list; queues every changed chat above the floor.
   * Once the listing ends, queues the changed chats the search found that it
   * did not reach.
   */
  private async listPage(
    pass: BeeperPass,
    walk: BeeperWalk,
    recent: Readonly<Record<string, number>>,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const page = await this.opts.client.listChats(
      { limit: this.tuning.listPageSize, cursor: walk.listCursor, accountId: walk.account },
      signal,
    );
    if (page.skipped > 0) {
      pass.skipped += page.skipped;
      log.warn(`Skipped ${page.skipped} unreadable chats in the list`);
    }

    const queued = new Set(walk.pending.map((ref) => ref.chatId));
    let reachedFloor = false;
    for (const chat of page.items) {
      // The filter is the server's; a chat of another account is never taken on trust.
      if (chat.accountID !== walk.account) continue;
      const found = walk.searched?.[chat.id];
      if (found !== undefined) delete walk.searched![chat.id];
      const activity =
        found === undefined ? chat.lastActivity : Math.max(chat.lastActivity ?? found, found);
      // A chat with no activity has no message to place on a day.
      if (activity === undefined) continue;
      if (activity <= walk.floor) {
        reachedFloor = true;
        continue;
      }
      walk.target = Math.max(walk.target, activity);

      // A merged chat groups one person's chats across accounts and holds no
      // messages of its own; each member chat is listed under its own account.
      if (chat.memberChatIDs) continue;

      if (queued.has(chat.id)) continue;
      if (recent[chat.id] === activity) {
        // Unchanged since the last cycle: remembered, not read again.
        remember(walk, chat.id, activity);
        continue;
      }
      queued.add(chat.id);
      walk.pending.push({ chatId: chat.id, activityAt: activity });
    }

    const stuck = page.oldestCursor !== undefined && page.oldestCursor === walk.listCursor;
    if (stuck) log.warn("Beeper returned the same chat-list cursor twice; ending the listing");
    if (reachedFloor || !page.hasMore || !page.oldestCursor || stuck) {
      walk.listing = false;
      delete walk.listCursor;
      this.queueSearched(walk, recent, queued);
      return;
    }
    walk.listCursor = page.oldestCursor;
  }

  /** Queue the chats the search found and the listing did not reach, unless unchanged. */
  private queueSearched(
    walk: BeeperWalk,
    recent: Readonly<Record<string, number>>,
    queued: Set<string>,
  ): void {
    for (const [chatId, activity] of Object.entries(walk.searched ?? {})) {
      walk.target = Math.max(walk.target, activity);
      if (queued.has(chatId)) continue;
      if (recent[chatId] === activity) {
        remember(walk, chatId, activity);
        continue;
      }
      queued.add(chatId);
      walk.pending.push({ chatId, activityAt: activity });
    }
    delete walk.searched;
  }

  /**
   * Read the next few queued chats and render their days from the floor's day
   * on. Also names the documents of every day among them that Beeper lists
   * with a deleted message and nothing left to render.
   */
  private async readPending(
    cur: BeeperCursor,
    pass: BeeperPass,
    walk: BeeperWalk,
    signal: AbortSignal | undefined,
  ): Promise<{ docs: DocumentInput[]; deleted: string[] }> {
    if (!this.accounts) await this.loadAccounts(signal);
    const batch = walk.pending.slice(0, this.tuning.chatsPerCall);
    const fromDay = utcDay(walk.floor);
    const docs: DocumentInput[] = [];
    const deleted: string[] = [];
    const split: Record<string, number> = { ...cur.accounts?.[walk.account]?.split };
    let skipped = 0;
    let truncated = 0;
    const seen: Record<string, number> = {};
    // A walk of the whole window only notes its files, so every chat's text comes first.
    const watermark = cur.accounts?.[walk.account]?.watermark;
    const whole = watermark === undefined;
    const indexedTo = whole ? undefined : utcDay(watermark);
    const relisting = walk.files === true && !cur.accounts?.[walk.account]?.files;
    const budget = chatFileBudget(whole || relisting ? 0 : this.tuning.filesPerCall);

    for (const ref of batch) {
      const read = await this.readChat(ref.chatId, fromDay, signal);
      if (!read) {
        skipped++;
        log.warn("Beeper returned no readable chat for a listed chat; skipped this cycle");
        continue;
      }
      skipped += read.skipped;
      if (read.truncated) truncated++;
      // A day before the last one indexed is stored whole: one read in part must not
      // replace the whole one.
      if (indexedTo !== undefined && read.partialDay && read.partialDay < indexedTo) {
        read.fromDay = dayAfter(read.partialDay);
      }

      try {
        const { docs: rendered, retired } = await this.render(read, budget, signal);
        // A message that could not be read may be the one that still renders,
        // so a day is only called empty when every message of the chat parsed.
        const emptied = read.skipped === 0 ? emptiedDays(read.messages, read.fromDay) : [];
        docs.push(...rendered);
        deleted.push(...retired);
        noteSplit(split, rendered);
        for (const day of emptied) {
          const base = chatDayExternalId(read.chat.id, day);
          deleted.push(...continuationExternalIds(base, split[base] ?? 1));
          delete split[base];
        }
        seen[ref.chatId] = ref.activityAt;
      } catch (err) {
        if (signal?.aborted || (err instanceof SyncError && err.kind === "auth")) throw err;
        skipped++;
        log.warn(`A chat could not be rendered and was skipped: ${describe(err)}`);
      }
    }

    // Applied only once every chat of the batch is read, so a failure part-way
    // leaves the cursor exactly as it was handed in.
    walk.pending.splice(0, batch.length);
    for (const [chatId, activity] of Object.entries(seen)) remember(walk, chatId, activity);
    this.keepSplit(cur, walk.account, split);
    pass.skipped += skipped;
    pass.truncated += truncated;
    if (docs.length > 0) log.info(`Read ${batch.length} chats → ${docs.length} chat-day documents`);
    if (deleted.length > 0)
      log.info(`Named ${deleted.length} documents of emptied chat-days or removed files deleted`);
    return { docs, deleted };
  }

  /**
   * Every message of a chat from the start of `fromDay` on, read newest page
   * first. Stops one page past that day's start, so the day is whole.
   *
   * Beeper holds only part of a chat until its older messages are asked for,
   * most of all just after it is set up. Asked past that part, it answers with
   * an empty page that still says there is more and loads the rest in the
   * background, so such a page is asked for again rather than taken as the end.
   */
  private async readMessages(
    chatId: string,
    fromDay: string,
    signal: AbortSignal | undefined,
  ): Promise<Omit<ChatRead, "chat" | "parents">> {
    const dayStart = utcDayStart(fromDay);
    const messages: BeeperMessage[] = [];
    let skipped = 0;
    let truncated = false;
    let partialDay: string | undefined;
    let waits = 0;
    let cursor: string | undefined;
    for (let pages = 0; ; pages++) {
      if (pages >= this.tuning.maxMessagePagesPerChat) {
        // The oldest day read may be incomplete; render from the day after it.
        const firstWhole = dayAfter(oldestDay(messages));
        log.warn(`A chat has more history than one cycle reads; rendering from ${firstWhole}`);
        return {
          messages,
          skipped,
          truncated: true,
          fromDay: firstWhole > fromDay ? firstWhole : fromDay,
        };
      }
      const page = await this.opts.client.listMessages(chatId, { cursor }, signal);
      skipped += page.skipped;
      messages.push(...page.items);
      const empty = page.items.length + page.skipped === 0;
      if (empty && page.hasMore) {
        if (waits < this.tuning.maxHistoryWaits) {
          waits++;
          await pause(this.tuning.historyWaitMs, undefined, { signal });
          continue;
        }
        log.warn("Beeper did not finish loading a chat's older messages; rendering what it has");
        truncated = true;
        if (messages.length > 0) partialDay = oldestDay(messages);
        break;
      }
      waits = 0;
      const oldest = page.items.reduce((min, m) => Math.min(min, m.time), Infinity);
      const exhausted =
        !page.hasMore || !page.oldestCursor || page.oldestCursor === cursor || empty;
      if (exhausted || oldest < dayStart) break;
      cursor = page.oldestCursor;
    }
    if (skipped > 0) log.warn(`Skipped ${skipped} unreadable messages in a chat`);
    return { messages, skipped, truncated, fromDay, ...(partialDay ? { partialDay } : {}) };
  }

  /**
   * The messages that replies on the rendered days answer and that were not
   * read with them, because they are older than `fromDay`. They are never
   * rendered; they place each reply's parent on its own day.
   */
  private async readParents(
    chatId: string,
    messages: readonly BeeperMessage[],
    fromDay: string,
    signal: AbortSignal | undefined,
  ): Promise<BeeperMessage[]> {
    const dayStart = utcDayStart(fromDay);
    const have = new Set(messages.map((m) => m.id));
    const wanted = new Set<string>();
    for (const message of messages) {
      const linked = message.linkedMessageID;
      if (message.time < dayStart || !linked || have.has(linked)) continue;
      wanted.add(linked);
    }
    const parents: BeeperMessage[] = [];
    for (const id of [...wanted].slice(0, this.tuning.maxParentsPerChat)) {
      const parent = await this.opts.client.getMessage(chatId, id, signal);
      if (parent && parent.time < dayStart) parents.push(parent);
    }
    if (wanted.size > this.tuning.maxParentsPerChat) {
      log.warn(
        `A chat has ${wanted.size} replies to older messages; ${this.tuning.maxParentsPerChat} were looked up`,
      );
    }
    return parents;
  }

  /**
   * What the cycle survived. Always assessed, so an empty list reports that an
   * account reconnected in Beeper has recovered.
   */
  private issuesFor(pass: BeeperPass): SyncIssue[] {
    const issues: SyncIssue[] = [];
    const account = this.accounts?.get(this.opts.account);
    const status = account?.status?.trim();
    if (account && status && status !== "disabled" && !HEALTHY_ACCOUNT_STATES.has(status)) {
      const network = account.network?.trim() || account.accountID;
      issues.push({
        code: "beeper-account-not-connected",
        scope: "partition",
        kind: "auth",
        count: 1,
        subject: network,
        message: `${network} is not connected in Beeper (${status.replace(/_/g, " ")}); its chats are not updating.`,
        remediation: {
          summary: `Reconnect ${network} in Beeper`,
          steps: [
            `In Beeper Desktop, go to Settings, Accounts, and reconnect ${network}. With Beeper Server, run \`beeper accounts add\`.`,
            "Omnesis needs no new sign-in: the next sync reads the chats Beeper catches up on.",
          ],
          restartRequired: false,
        },
      });
    }
    if (pass.skipped > 0) {
      issues.push({
        code: "beeper-unreadable-items",
        scope: "item",
        kind: "unknown",
        count: pass.skipped,
        message: `${pass.skipped} chats, accounts or messages from Beeper could not be read and were skipped.`,
      });
    }
    issues.push(...(this.opts.media?.reader.issues() ?? []));
    if (pass.truncated > 0) {
      issues.push({
        code: "beeper-history-truncated",
        scope: "item",
        kind: "unknown",
        count: pass.truncated,
        severity: "info",
        message: `${pass.truncated} chats hold older messages this cycle could not read; their oldest days may be missing.`,
      });
    }
    return issues;
  }
}

function oldestDay(messages: readonly BeeperMessage[]): string {
  return utcDay(messages.reduce((min, message) => Math.min(min, message.time), Infinity));
}

function dayAfter(day: string): string {
  return utcDay(utcDayStart(day) + DAY_MS);
}

/**
 * The network this source reads is no longer connected in Beeper at all. It
 * does not clear on its own and no sign-in fixes it: the owner reconnects the
 * network in Beeper or removes the source.
 */
function accountGoneError(account: string): SyncError {
  return new SyncError(
    "permission",
    `Beeper no longer lists the account this source reads (${account}). Connect the network in Beeper again.`,
    {
      remediation: {
        summary: "Connect the network in Beeper again",
        steps: [
          "In Beeper Desktop, go to Settings, Accounts, and connect the network this source reads. With Beeper Server, run `beeper accounts add`.",
          "If you removed it on purpose, remove this source in Omnesis; what it indexed stays until you do.",
        ],
        restartRequired: false,
      },
    },
  );
}

/**
 * Note a chat's activity for the next cycle's "unchanged" check. Only chats
 * inside the late-arrival window are kept: the list is newest first, so the
 * cycle's target is known from its first page, and anything older can never be
 * listed again. That keeps the cursor small however many chats a first sync reads.
 */
function remember(walk: BeeperWalk, key: string, activity: number): void {
  if (activity > walk.target - LATE_ARRIVAL_WINDOW_MS) walk.seen[key] = activity;
}

/** Note how many documents each rendered day took; only a day of more than one is kept. */
function noteSplit(split: Record<string, number>, docs: readonly DocumentInput[]): void {
  for (const doc of docs) {
    // An attachment is no day, though a long one is split too.
    if (doc.metadata.documentType !== "conversation") continue;
    if (!doc.continuation || doc.continuation.parts === 1) delete split[doc.externalId];
    else if (doc.continuation.part === 1) split[doc.continuation.of] = doc.continuation.parts;
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
