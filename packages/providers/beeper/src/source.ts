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
 *  - Attachment files are not downloaded; a message carries each attachment's
 *    kind, name and, for a voice note, the transcription Beeper made.
 *  - Contact lists are not read. A participant carries the same identifiers a
 *    contact does, and a contact nobody has talked to is not a conversation.
 */

import { setTimeout as pause } from "node:timers/promises";
import { createLogger } from "@omnesis/core";
import { applyDataCutoff, syncPage } from "@omnesis/source-sdk";
import { SyncError, continuationExternalIds } from "@omnesis/types";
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
import type { SyncOptions, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId, SyncIssue } from "@omnesis/types";
import type { BeeperClient } from "./client.js";
import type { BeeperCursor, BeeperPass, BeeperWalk } from "./state.js";
import type { BeeperAccount, BeeperMessage, BeeperTuning } from "./types.js";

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
}

export class BeeperSource {
  private readonly opts: BeeperSourceOptions;
  private readonly tuning: BeeperTuning;
  private readonly cutoffMs: number | undefined;
  /** The account list of the running cycle, by account id. Re-read when absent. */
  private accounts: Map<string, BeeperAccount> | undefined;

  constructor(opts: BeeperSourceOptions) {
    this.opts = opts;
    this.tuning = { ...DEFAULT_TUNING, ...opts.tuning };
    const cutoff = opts.dataCutoff ? Date.parse(opts.dataCutoff) : NaN;
    this.cutoffMs = Number.isFinite(cutoff) ? cutoff : undefined;
  }

  async sync(cursor: BeeperCursor | null, opts?: SyncOptions): Promise<SyncResult<BeeperCursor>> {
    try {
      return await this.step(cursor, opts?.signal);
    } catch (err) {
      if (err instanceof SyncError || opts?.signal?.aborted) throw err;
      throw new SyncError("unknown", err instanceof Error ? err.message : String(err), {
        cause: err,
      });
    }
  }

  private async step(
    prior: BeeperCursor | null,
    signal: AbortSignal | undefined,
  ): Promise<SyncResult<BeeperCursor>> {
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
      if (pass.walked || pass.queue?.length === 0) return this.finish(cur, pass, signal);
      delete pass.queue;
      const account = this.opts.account;
      const watermark = cur.accounts?.[account]?.watermark;
      const floor = this.floorFor(watermark);
      pass.walk = {
        account,
        floor,
        target: watermark ?? floor,
        // A first walk reads every chat above the history window whole, so
        // only a walk from a watermark has replies to look for.
        ...(watermark !== undefined ? { searching: true, searched: {} } : {}),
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
      await this.listPage(pass, walk, cur.accounts?.[walk.account]?.recent ?? {}, signal);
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
        },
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
    log.info("Cycle complete");
    return syncPage([], cur, {
      hasMore: false,
      issues,
      ...(live ? {} : { frontier: { upstreamRead: false } }),
    });
  }

  /** Where a new cycle stops listing: never before the history window or the cutoff. */
  private floorFor(watermark: number | undefined): number {
    const now = (this.opts.now ?? Date.now)();
    const window = now - (this.opts.historyDays ?? DEFAULT_HISTORY_DAYS) * DAY_MS;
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

    for (const ref of batch) {
      const chat = await this.opts.client.getChat(ref.chatId, this.tuning.maxParticipants, signal);
      if (!chat) {
        skipped++;
        log.warn("Beeper returned no readable chat for a listed chat; skipped this cycle");
        continue;
      }
      const read = await this.readMessages(ref.chatId, fromDay, signal);
      skipped += read.skipped;
      if (read.truncated) truncated++;
      const parents = await this.readParents(ref.chatId, read.messages, read.fromDay, signal);
      try {
        const rendered = normalizeChat(
          chat,
          [...read.messages, ...parents],
          {
            providerId: this.opts.providerId,
            sourceId: this.opts.sourceId,
            account: this.accounts?.get(chat.accountID),
            phoneRegion: this.opts.phoneRegion,
          },
          read.fromDay,
        );
        // A message that could not be read may be the one that still renders,
        // so a day is only called empty when every message of the chat parsed.
        const emptied = read.skipped === 0 ? emptiedDays(read.messages, read.fromDay) : [];
        docs.push(...rendered);
        for (const doc of rendered) {
          // Only a day written as more than one document is remembered.
          if (!doc.continuation || doc.continuation.parts === 1) delete split[doc.externalId];
          else if (doc.continuation.part === 1) split[doc.continuation.of] = doc.continuation.parts;
        }
        for (const day of emptied) {
          const base = chatDayExternalId(chat.id, day);
          deleted.push(...continuationExternalIds(base, split[base] ?? 1));
          delete split[base];
        }
        seen[ref.chatId] = ref.activityAt;
      } catch (err) {
        skipped++;
        log.warn(`A chat could not be rendered and was skipped: ${describe(err)}`);
      }
    }

    // Applied only once every chat of the batch is read, so a failure part-way
    // leaves the cursor exactly as it was handed in.
    walk.pending.splice(0, batch.length);
    for (const [chatId, activity] of Object.entries(seen)) remember(walk, chatId, activity);
    const state = cur.accounts?.[walk.account];
    if (Object.keys(split).length > 0) {
      cur.accounts = { ...cur.accounts, [walk.account]: { ...state, split } };
    } else if (state?.split) {
      const { split: _none, ...rest } = state;
      cur.accounts = { ...cur.accounts, [walk.account]: rest };
    }
    pass.skipped += skipped;
    pass.truncated += truncated;
    if (docs.length > 0) log.info(`Read ${batch.length} chats → ${docs.length} chat-day documents`);
    if (deleted.length > 0)
      log.info(`Named ${deleted.length} documents of emptied chat-days deleted`);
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
  ): Promise<{ messages: BeeperMessage[]; skipped: number; truncated: boolean; fromDay: string }> {
    const dayStart = utcDayStart(fromDay);
    const messages: BeeperMessage[] = [];
    let skipped = 0;
    let truncated = false;
    let waits = 0;
    let cursor: string | undefined;
    for (let pages = 0; ; pages++) {
      if (pages >= this.tuning.maxMessagePagesPerChat) {
        // The oldest day read may be incomplete; render from the day after it.
        const oldest = Math.min(...messages.map((m) => m.time));
        const firstWhole = utcDay(utcDayStart(utcDay(oldest)) + DAY_MS);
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
    return { messages, skipped, truncated, fromDay };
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

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
