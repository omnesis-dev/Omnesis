// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { createLogger, computeContentHash } from "@omnesis/core";
import { FilterListNotReadyError, chatFileBudget, syncPage } from "@omnesis/source-sdk";
import { continuationExternalId, SyncError } from "@omnesis/types";
import { SlackClient, AUTH_REMEDIATION } from "./client.js";
import { slackConversationItems } from "./conversation-list.js";
import {
  completeFiles,
  filesRefused,
  hasBareFile,
  slackDayFiles,
  withHeardVoices,
} from "./media.js";
import { dayExternalId, messageDay, normalizeDay, referencedUsers } from "./normalizer.js";
import { readPositions } from "./read-positions.js";
import { schemasFor } from "./schemas.js";
import {
  accountKey,
  conversationSchema,
  DAY,
  messageSchema,
  permalink,
  slackTs,
  tsMs,
  userSchema,
} from "./types.js";
import type {
  ChatDayFiles,
  ChatFileBudget,
  ChatFileReader,
  ChatFileStore,
  SourceHost,
  SyncOptions,
  StructuredSyncResult,
  TableWrite,
} from "@omnesis/source-sdk";
import type {
  DocumentInput,
  FilterListItem,
  SourceId,
  ProviderId,
  SyncErrorKind,
} from "@omnesis/types";
import type { SlackCursor } from "./state.js";
import type { Conversation, Credential, Identity, Message, SlackUser } from "./types.js";

const log = createLogger("source:slack");
const sql = (s: string): string => `'${s.replaceAll("'", "''")}'`;
const midnight = (ms: number): number => Math.floor(ms / DAY) * DAY;
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const isRoot = (m: Message): boolean => !m.thread_ts || m.thread_ts === m.ts;
const byTs = (a: Message, b: Message): number => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);
const storedMessage = (row: Record<string, unknown>): Message =>
  messageSchema.parse(typeof row.raw === "string" ? JSON.parse(row.raw) : row.raw);
/** A conversation failing the same way this many attempts in a row is skipped for the cycle. */
const STRIKES = 3;
const QUERY_ROW_LIMIT = 10_000;
/** Files of each kind one `sync()` call reads, and how many a cycle does. */
const DEFAULT_FILES_PER_CALL = 10;
const DEFAULT_FILES_PER_CYCLE = 200;
/** Files looked up, and stored days gone over, in one call that searches history for files. */
const LOOKUPS_PER_CALL = 25;
const WALK_DAYS_PER_CALL = 25;
const STRIKE_KINDS: ReadonlySet<SyncErrorKind> = new Set(["transient", "network", "unknown"]);
/**
 * How long the workspace's people listing is reused. users.list is Tier 2 and
 * pages 200 people at a time, so re-reading it every cycle would spend the
 * method's budget on a list that rarely changes; someone it does not know
 * yet triggers an earlier refresh.
 */
export const USERS_TTL_MS = DAY;
type Pending = NonNullable<SlackCursor["pending"]>;
type FilesPass = NonNullable<Pending["files"]>;
type Page = StructuredSyncResult<SlackCursor>;
/** One day of a conversation as it is to be written. */
interface RenderedDay {
  /** The day's documents, then those of its files. */
  documents: DocumentInput[];
  dropped: string[];
  analytics: TableWrite[];
  changed: boolean;
  files: ChatDayFiles;
}
export interface SlackSourceOptions {
  accountId: string;
  sourceId: SourceId;
  providerId: ProviderId;
  session: boolean;
  historyDays: number;
  host: Pick<SourceHost, "now" | "analytics">;
  dataCutoff?: string;
  acquire(signal?: AbortSignal): Promise<Credential>;
  clientOptions?: ConstructorParameters<typeof SlackClient>[1];
  /** Reads the files shared in conversations; without it a message shows their names alone. */
  media?: { reader: ChatFileReader; store: ChatFileStore };
  filesPerCall?: number;
  filesPerCycle?: number;
}
export class SlackSource {
  get analyticsSchemas() {
    return schemasFor(this.options.session);
  }
  private runtime?: { client: SlackClient; identity: Identity };
  /**
   * The people listing, kept across cycles for this process's lifetime. `absent`
   * holds ids the latest listing did not contain (external or deactivated
   * people), so they do not trigger another refresh before the listing expires.
   */
  private people?: { at: number; users: SlackUser[]; ids: Set<string>; absent: Set<string> };
  /**
   * Every conversation the account is a member of, archived ones included,
   * as the latest cycle start listed them. Kept for the conversation list a
   * filter offers.
   */
  private conversations?: Conversation[];
  private strike?: { key: string; count: number };
  private workspace?: string;
  constructor(private readonly options: SlackSourceOptions) {}
  dispose(): void {
    this.runtime = undefined;
  }
  /** The workspace's current name, once a cycle has signed in. */
  get workspaceName(): string | undefined {
    return this.workspace;
  }
  /**
   * The conversations of the account, for the list published for
   * `extra.channelId`. Built from the listing a cycle makes when it starts and
   * the people listing it keeps, so it costs no request of its own. Before a
   * cycle has started in this process there is nothing whole to publish.
   */
  listConversations(): FilterListItem[] {
    if (!this.conversations || !this.people) {
      throw new FilterListNotReadyError("Slack conversations are listed when a sync cycle starts");
    }
    return slackConversationItems(this.conversations, this.people.users);
  }

  async sync(cursor: SlackCursor | null, opts?: SyncOptions) {
    const r = await this.syncStructured(cursor, opts);
    return syncPage(r.documents ?? [], r.cursor, {
      hasMore: r.hasMore,
      deletedExternalIds: r.deletedExternalIds,
      progress: r.progress,
      issues: r.issues,
    });
  }

  async syncStructured(prior: SlackCursor | null, opts?: SyncOptions): Promise<Page> {
    const deadline = opts?.run?.deadline;
    try {
      const result = this.close(await this.run(prior, opts?.signal, deadline), deadline);
      this.strike = undefined;
      this.runtime?.client.settle();
      if (this.options.session && result.analytics) {
        const writes = Array.isArray(result.analytics)
          ? result.analytics
          : [result.analytics as TableWrite];
        result.analytics = writes.map((w) => ({
          ...w,
          tableName: w.tableName.replace("slack_", "slack_session_"),
        }));
      }
      if (!result.hasMore) this.dispose();
      return result;
    } catch (err) {
      // A rate limit keeps the client, so the retry replays this page's completed reads.
      if (!(err instanceof SyncError && err.kind === "rate-limit")) this.dispose();
      opts?.signal?.throwIfAborted();
      const failure =
        err instanceof SyncError
          ? err
          : new SyncError("transient", "Slack sync could not complete; checkpoint preserved");
      const head = prior?.pending?.queue[0];
      if (!prior?.pending || !head) throw failure;
      if (failure.kind === "permission" && failure.scope === "partition")
        return this.close(
          skipHead(prior, "permission", "Conversation unreadable; its prior history was preserved"),
          deadline,
        );
      if (!STRIKE_KINDS.has(failure.kind)) throw failure;
      const key = JSON.stringify([
        head.id,
        prior.pending.day ?? null,
        failure.kind,
        failure.message,
      ]);
      const count = this.strike?.key === key ? this.strike.count + 1 : 1;
      if (count < STRIKES) {
        this.strike = { key, count };
        throw failure;
      }
      this.strike = undefined;
      return this.close(
        skipHead(
          prior,
          failure.kind,
          `Conversation failed ${STRIKES} times in a row; skipped this cycle and its prior history was preserved`,
        ),
        deadline,
      );
    }
  }

  /** The reader, when the host offers anything to read files with. */
  private get media(): SlackSourceOptions["media"] {
    return this.options.media?.reader.active ? this.options.media : undefined;
  }

  /** End the cycle on the page that leaves no conversation and no file to read, with its report. */
  private close(page: Page, deadline: number | undefined): Page {
    const files = page.cursor.pending?.files;
    if (files && page.cursor.pending?.queue.length === 0) {
      if (!this.filesLeft(files, deadline)) delete page.cursor.pending;
      else if (!files.walk?.length) files.next = this.nextDue();
    }
    page.hasMore = !!page.cursor.pending;
    if (page.hasMore || !this.media) return page;
    const found = this.media.reader.issues();
    if (files?.refused && !found.some((issue) => issue.kind === "permission"))
      found.push(filesRefused(this.options.session));
    if (found.length) page.issues = [...(page.issues ?? []), ...found];
    return page;
  }

  private get filesPerCall(): number {
    return this.options.filesPerCall ?? DEFAULT_FILES_PER_CALL;
  }

  private get filesPerCycle(): number {
    return this.options.filesPerCycle ?? DEFAULT_FILES_PER_CYCLE;
  }

  private nextDue(): { chatId: string; days: string[] } | undefined {
    return this.media?.store.nextDue(this.options.host.now().getTime(), this.filesPerCall);
  }

  private filesLeft(files: FilesPass, deadline: number | undefined): boolean {
    // The conversations are unknown after a restart, until the next cycle lists them.
    if (!this.media || !this.conversations) return false;
    if (deadline !== undefined && this.media.reader.endsSoon(deadline)) return false;
    if (files.walk?.length) return true;
    return files.read < this.filesPerCycle && this.nextDue() !== undefined;
  }

  /** What one call may read of the cycle's share. */
  private fileBudget(files: FilesPass | undefined, deadline: number | undefined): ChatFileBudget {
    const left = files ? this.filesPerCycle - files.read : 0;
    return chatFileBudget(Math.max(0, Math.min(this.filesPerCall, left)), deadline);
  }

  private countRead(files: FilesPass | undefined, budget: ChatFileBudget, atLeast = 0): void {
    if (!files) return;
    files.read = budget.halted
      ? this.filesPerCycle
      : files.read + Math.max(atLeast, budget.attempted);
  }
  /**
   * Read the people listing. A refresh for `unseen` ids keeps the listing's
   * age and its known absences, so absent ids are remembered until the
   * listing expires; an expiry refresh starts both afresh.
   */
  private async refreshPeople(
    client: SlackClient,
    now: number,
    signal?: AbortSignal,
    unseen?: string[],
  ): Promise<void> {
    const users = await listUsers(client, signal);
    const ids = new Set(users.map((u) => u.id));
    const prior = unseen && this.people;
    const absent = new Set(
      [...(prior ? prior.absent : []), ...(unseen ?? [])].filter((id) => !ids.has(id)),
    );
    this.people = { at: prior ? prior.at : now, users, ids, absent };
  }
  private async query(query: string): Promise<Record<string, unknown>[] | null> {
    if (!this.options.host.analytics)
      throw new SyncError("unknown", "Slack requires a source-scoped analytics host");
    const result = await this.options.host.analytics.query(
      this.options.session
        ? query.replace(/slack_(messages|days|read_positions|usergroups)/g, "slack_session_$1")
        : query,
      { limit: QUERY_ROW_LIMIT },
    );
    return result.rows.length >= QUERY_ROW_LIMIT ? null : result.rows;
  }
  private async rows(query: string): Promise<Record<string, unknown>[]> {
    const rows = await this.query(query);
    if (!rows)
      throw new SyncError(
        "transient",
        "Slack day exceeds the safe reconciliation row limit; checkpoint preserved",
      );
    return rows;
  }

  /** One history read proves a conversation unchanged across the per-cycle reconciliation window. */
  private async quiet(
    client: SlackClient,
    conversation: string,
    newest: string,
    from: number,
    cut: number,
    floor: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const inWindow = (m: Message): boolean =>
      isRoot(m) && tsMs(m.ts) >= Math.max(from, floor) && tsMs(m.ts) < cut;
    // History arrives newest first, so a new root ends the read on its first page.
    const fresh = parseMessages(
      await client.list(
        "conversations.history",
        "messages",
        { channel: conversation, oldest: slackTs(from), latest: slackTs(cut), inclusive: "true" },
        signal,
        (page) =>
          page.some((v) => {
            const m = messageSchema.safeParse(v);
            return m.success && inWindow(m.data) && m.data.ts > newest;
          }),
      ),
    )
      .filter(inWindow)
      .sort(byTs);
    const window = await this.query(
      `SELECT raw FROM slack_messages WHERE source_account_id=${sql(this.options.accountId)} AND conversation_id=${sql(conversation)} AND day>=${sql(utcDay(from))} ORDER BY ts`,
    );
    if (!window) return false;
    const kept = window.map(storedMessage).filter(inWindow).sort(byTs);
    return JSON.stringify(fresh) === JSON.stringify(kept);
  }

  /**
   * Render one day of a conversation from `messages`, the rows its thread
   * roots keep (each root written on the day and every reply it has), and
   * say what to write when the result differs from what the day last wrote.
   *
   * A reply is rendered on the day it was written. The rows of a thread stay
   * under its root's day, so the replies this day received to threads begun
   * earlier are read back from there, with each such thread's root and
   * whatever followed. A cycle visits days oldest first, so the rows of an
   * earlier root's day are the ones it just reconciled.
   *
   * Files due on the day are read while `budget` lasts. They are known by the
   * rows, so the day's rendering is whole without them.
   */
  private async renderDay(
    client: SlackClient,
    identity: Identity,
    c: Conversation,
    day: string,
    messages: Message[],
    floor: number,
    now: number,
    budget: ChatFileBudget,
    signal?: AbortSignal,
  ): Promise<RenderedDay> {
    const o = this.options;
    const owner = o.accountId;
    const ownerWhere = `source_account_id=${sql(owner)}`;
    const dayStart = Date.parse(day);
    const scope = `${ownerWhere} AND conversation_id=${sql(c.id)} AND day=${sql(day)}`;
    const earlier = `${ownerWhere} AND conversation_id=${sql(c.id)} AND day>=${sql(utcDay(floor))} AND day<${sql(day)}`;
    const opened = `TIMESTAMPTZ ${sql(new Date(dayStart).toISOString())}`;
    const closed = `TIMESTAMPTZ ${sql(new Date(dayStart + DAY).toISOString())}`;
    const answered = (
      await this.rows(
        `SELECT raw FROM slack_messages WHERE ${earlier} AND (ts=thread_ts OR posted_at>=${opened}) AND thread_ts IN (SELECT thread_ts FROM slack_messages WHERE ${earlier} AND posted_at>=${opened} AND posted_at<${closed}) ORDER BY ts`,
      )
    ).map(storedMessage);
    const rendered = [...answered, ...messages];
    const people = this.people!;
    const unseen = referencedUsers(c, rendered).filter(
      (id) => !people.ids.has(id) && !people.absent.has(id),
    );
    if (unseen.length) await this.refreshPeople(client, now, signal, unseen);
    const { users } = this.people!;
    const reader = o.media?.reader;
    const files = slackDayFiles(client, c, day, rendered, users, identity);
    const heard = (await reader?.transcribe(files, budget, signal)) ?? new Map<string, never>();
    const documents = normalizeDay(c, day, withHeardVoices(rendered, heard), users, identity, {
      providerId: o.providerId,
      sourceId: o.sourceId,
      session: o.session,
    });
    // The day's first document is the parent of all its files.
    const read = documents.length
      ? await reader?.attachments(files, documents[0], budget, signal)
      : undefined;
    if (!documents.length) await reader?.forget(files);
    const attached = read?.documents ?? [];
    const days = await this.rows(`SELECT hash, parts FROM slack_days WHERE ${scope}`);
    // The message rows are part of the signature, so a change to a thread
    // that only its later days render still updates the rows kept here.
    const hash =
      messages.length || documents.length
        ? computeContentHash(
            JSON.stringify(messages) +
              JSON.stringify(
                documents.map((d) => [d.externalId, d.contentHash, d.items, d.metadata]),
              ) +
              (attached.length
                ? JSON.stringify(attached.map((d) => [d.externalId, d.contentHash]))
                : ""),
          )
        : "";
    const changed = days[0]?.hash !== hash;
    // A day that was rendered is known by its row's signature; a row that
    // states no part count stands for a single document.
    const storedParts = days[0]?.hash ? Math.max(1, Number(days[0].parts ?? 1) || 1) : 0;
    const dropped: string[] = [...(read?.retired ?? [])];
    for (let part = documents.length + 1; part <= storedParts; part++)
      dropped.push(continuationExternalId(dayExternalId(c.id, day), part));
    const analytics: TableWrite[] = [];
    if (changed) {
      analytics.push({
        tableName: "slack_messages",
        deletedKeys: [{ source_account_id: owner, conversation_id: c.id, day }],
      });
      if (messages.length)
        analytics.push({
          tableName: "slack_messages",
          records: messages.map((m) => ({
            source_account_id: owner,
            conversation_id: c.id,
            day,
            ts: m.ts,
            thread_ts: m.thread_ts ?? m.ts,
            user_id: m.user ?? null,
            text: m.text,
            raw: JSON.stringify(m),
            posted_at: new Date(tsMs(m.ts)).toISOString(),
            source_url: permalink(identity, c.id, m.ts, m.thread_ts),
            self_id: identity.user_id,
          })),
        });
      analytics.push({
        tableName: "slack_days",
        records: [
          {
            source_account_id: owner,
            conversation_id: c.id,
            day,
            hash,
            parts: documents.length,
          },
        ],
      });
    }
    return { documents: [...documents, ...attached], dropped, analytics, changed, files };
  }

  /**
   * The days of a conversation to render again so that no reply stays in the
   * document of its root's day, newest first.
   *
   * An earlier build rendered every day it stored; its day rows state no part
   * count. Such a day whose rows include a reply written on another day
   * carries that reply's words in its document. It is rendered again, and so
   * is every day such a reply was written on that the current layout has not
   * rendered yet, since that day is where the reply's words then live. Newest
   * first, so a reply is in its own day's document before its root's day lets
   * go of it.
   */
  private async legacyDays(conversation: string, floor: number): Promise<string[]> {
    const where = `source_account_id=${sql(this.options.accountId)} AND conversation_id=${sql(conversation)}`;
    const rows = await this.rows(
      `SELECT day, parts FROM slack_days WHERE ${where} AND day>=${sql(utcDay(floor))}`,
    );
    const current = new Set(rows.filter((r) => r.parts != null).map((r) => String(r.day)));
    const legacy = rows
      .filter((r) => r.parts == null)
      .map((r) => String(r.day))
      .sort();
    const affected = new Set<string>();
    for (const day of legacy) {
      const kept = (
        await this.rows(
          `SELECT raw FROM slack_messages WHERE ${where} AND day=${sql(day)} ORDER BY ts`,
        )
      ).map(storedMessage);
      const elsewhere = new Set(kept.map((m) => messageDay(m.ts)).filter((d) => d !== day));
      if (!elsewhere.size) continue;
      affected.add(day);
      for (const d of elsewhere) if (!current.has(d)) affected.add(d);
    }
    return [...affected].sort().reverse();
  }

  /**
   * Where a conversation's history starts. A first import is bounded once, from
   * the cycle that first sees the conversation, in whole UTC days. It never
   * becomes a retention deadline; the data cutoff applies at day granularity
   * throughout.
   */
  private floorOf(state: SlackCursor["channels"][string] | undefined, cut: number): number {
    const ms = this.options.dataCutoff ? Date.parse(this.options.dataCutoff) : NaN;
    const cutoff = Number.isFinite(ms) ? midnight(ms) : 0;
    return state?.complete
      ? cutoff
      : Math.max(cutoff, midnight(cut - this.options.historyDays * DAY));
  }

  /** The rows stored under one day: its thread roots and every reply they have. */
  private async storedDay(conversation: string, day: string): Promise<Message[]> {
    const rows = await this.rows(
      `SELECT raw FROM slack_messages WHERE source_account_id=${sql(this.options.accountId)} AND conversation_id=${sql(conversation)} AND day=${sql(day)} ORDER BY ts`,
    );
    return rows.map(storedMessage);
  }

  /** One step of the work on files: look for them in stored days, or read the ones due. */
  private async filesStep(
    runtime: { client: SlackClient; identity: Identity },
    cur: SlackCursor,
    now: number,
    deadline: number | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Page> {
    const p = cur.pending!;
    const files = p.files!;
    const page: Page = { documents: [], cursor: cur, hasMore: true };
    const write = (day: RenderedDay): void => {
      if (!day.changed) return;
      page.documents = [...(page.documents ?? []), ...day.documents];
      page.deletedExternalIds = [...(page.deletedExternalIds ?? []), ...day.dropped];
      page.analytics = [...((page.analytics as TableWrite[] | undefined) ?? []), ...day.analytics];
    };
    const { client, identity } = runtime;
    if (files.walk?.length) {
      try {
        await this.walkStep(client, identity, cur, files, now, write, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        if (err instanceof SyncError && (err.kind === "rate-limit" || err.kind === "auth"))
          throw err;
        log.warn(
          `Looking for a stored conversation's files stopped: ${err instanceof Error ? err.message : String(err)}`,
        );
        // The next cycle goes over this conversation again, and when Slack
        // refuses file reads altogether, over all of them.
        delete files.days;
        files.walk.shift();
        if (err instanceof SyncError && err.kind === "permission") {
          files.refused = true;
          delete files.walk;
        } else if (!files.walk.length) delete files.walk;
      }
      return page;
    }
    const due = files.next ?? this.nextDue();
    delete files.next;
    if (!due) return page;
    const reader = this.media!.reader;
    const budget = this.fileBudget(files, deadline);
    const c = this.conversations?.find(({ id }) => id === due.chatId);
    if (!c) await reader.postpone(due.chatId, due.days, "conversation not listed");
    else
      try {
        for (const day of due.days) {
          const stored = await this.storedDay(c.id, day);
          const floor = this.floorOf(cur.channels[c.id], p.cut);
          const rendered = await this.renderDay(
            client,
            identity,
            c,
            day,
            stored,
            floor,
            now,
            budget,
            signal,
          );
          write(rendered);
          await reader.settle(rendered.files, !stored.some(hasBareFile), budget);
        }
      } catch (err) {
        if (signal?.aborted || (err instanceof SyncError && err.kind === "auth")) throw err;
        log.warn(
          `The files of a conversation could not be read this cycle: ${err instanceof Error ? err.message : String(err)}`,
        );
        await reader.postpone(due.chatId, due.days, "conversation not read");
        budget.halted = true;
      }
    // At least one, so a step that finds nothing to read still counts.
    this.countRead(files, budget, 1);
    return page;
  }

  /**
   * Go over the stored days of one conversation that hold files, for the
   * reader to know them. A row stored before files were read names a file
   * without saying where it is, which is looked up and kept. Oldest first: a
   * reply is rendered on its own day from the row its thread's day keeps.
   */
  private async walkStep(
    client: SlackClient,
    identity: Identity,
    cur: SlackCursor,
    files: FilesPass,
    now: number,
    write: (day: RenderedDay) => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const walk = files.walk!;
    const id = walk[0];
    const c = this.conversations?.find((known) => known.id === id);
    const state = cur.channels[id];
    const done = (): void => {
      walk.shift();
      delete files.days;
      if (!walk.length) delete files.walk;
    };
    if (!c || !state) return done();
    const floor = this.floorOf(state, cur.pending!.cut);
    files.days ??= await this.daysWithFiles(id, floor);
    for (let seen = 0; seen < WALK_DAYS_PER_CALL && files.days.length; seen++) {
      const day = files.days[0];
      const { messages, left } = await completeFiles(
        client,
        await this.storedDay(id, day),
        LOOKUPS_PER_CALL,
        signal,
      );
      const rendered = await this.renderDay(
        client,
        identity,
        c,
        day,
        messages,
        floor,
        now,
        chatFileBudget(0),
        signal,
      );
      if (!left) files.days.shift();
      write(rendered);
      // A later day can read the rows this one writes.
      if (rendered.changed) return;
    }
    if (files.days.length) return;
    cur.channels[id] = { ...state, files: true };
    done();
  }

  /** The days a conversation's files are on or are stored under, oldest first. */
  private async daysWithFiles(conversation: string, floor: number): Promise<string[]> {
    const rows = await this.rows(
      `SELECT DISTINCT day, floor(CAST(ts AS DOUBLE)/86400) AS written FROM slack_messages WHERE source_account_id=${sql(this.options.accountId)} AND conversation_id=${sql(conversation)} AND day>=${sql(utcDay(floor))} AND contains(CAST(raw AS VARCHAR), '"files"')`,
    );
    const days = rows.flatMap((r) => [String(r.day), utcDay(Number(r.written) * DAY)]);
    return [...new Set(days)].sort();
  }

  /** Every conversation the account is in, archived ones too. */
  private async listed(
    client: SlackClient,
    signal: AbortSignal | undefined,
  ): Promise<Conversation[]> {
    const rows = await client.list(
      "users.conversations",
      "channels",
      { types: "public_channel,private_channel,im,mpim", exclude_archived: "false" },
      signal,
    );
    this.conversations = rows.map((v) => conversationSchema.parse(v));
    return this.conversations;
  }

  private async run(
    prior: SlackCursor | null,
    signal: AbortSignal | undefined,
    deadline: number | undefined,
  ): Promise<Page> {
    const o = this.options;
    signal?.throwIfAborted();
    // A resync reads every file again; what was read before stands until then.
    if (prior) await o.media?.store.open();
    else await o.media?.store.readAgain();
    const now = o.host.now().getTime();
    const cur: SlackCursor = prior
      ? structuredClone(prior)
      : { v: 1, startedAt: now, channels: {} };
    // Acquired once each cycle (and after a collector restart or a failed page). Nothing durable holds it.
    if (!this.runtime) {
      const credential = await o.acquire(signal);
      const client = new SlackClient(credential, o.clientOptions);
      const auth = await client.call("auth.test", {}, signal);
      if (
        auth.team_id !== credential.identity.team_id ||
        auth.user_id !== credential.identity.user_id ||
        accountKey(credential.identity) !== o.accountId
      )
        throw new SyncError("auth", "Slack account identity changed", {
          remediation: AUTH_REMEDIATION,
        });
      this.runtime = { client, identity: credential.identity };
      if (typeof auth.team === "string" && auth.team.trim()) this.workspace = auth.team.trim();
    }
    const runtime = this.runtime;
    const { client, identity } = runtime;
    if (!this.people || now - this.people.at >= USERS_TTL_MS)
      await this.refreshPeople(client, now, signal);
    const owner = o.accountId;
    if (!cur.pending) {
      // Archived conversations are listed too: nothing new is read from them,
      // but their days stay in the index, so a filter must be able to name them.
      const listed = await this.listed(client, signal);
      const conversations = listed.filter((c) => !c.is_archived);
      const active = new Set(
        Object.entries(cur.channels)
          .filter(([, s]) => s.newest && tsMs(s.newest) >= now - 30 * DAY)
          .map(([id]) => id),
      );
      const markers = await readPositions(
        client,
        o.session,
        conversations,
        identity,
        owner,
        now,
        active,
        signal,
      );
      // A guest, or a workspace without user groups, may not list them; that only means no memberships.
      const groups = await client
        .call("usergroups.list", { include_users: "true" }, signal)
        .catch((err: unknown) => {
          if (err instanceof SyncError && err.kind === "permission") return { usergroups: [] };
          throw err;
        });
      if (!Array.isArray(groups.usergroups))
        throw new SyncError("transient", "Slack group membership listing was incomplete");
      const memberships: Record<string, unknown>[] = [];
      for (const raw of groups.usergroups) {
        if (!raw || typeof raw !== "object")
          throw new SyncError("transient", "Slack group membership listing was malformed");
        const g = raw as Record<string, unknown>;
        if (
          typeof g.id !== "string" ||
          !Array.isArray(g.users) ||
          !g.users.every((u) => typeof u === "string")
        )
          throw new SyncError("transient", "Slack group membership listing was incomplete");
        if (g.users.includes(identity.user_id))
          memberships.push({ source_account_id: owner, group_id: g.id });
      }
      cur.pending = {
        cut: now,
        deep: !cur.lastDeepAt || now - cur.lastDeepAt >= DAY,
        queue: conversations,
      };
      if (this.media) {
        const walk = listed
          .map(({ id }) => id)
          .filter((id) => {
            const state = cur.channels[id];
            return state?.complete && state.repliesOnOwnDay && !state.files;
          });
        cur.pending.files = { read: 0, ...(walk.length ? { walk } : {}) };
      }
      const analytics: TableWrite[] = [
        ...(markers.length ? [{ tableName: "slack_read_positions", records: markers }] : []),
        { tableName: "slack_usergroups", deletedKeys: [{ source_account_id: owner }] },
        ...(memberships.length ? [{ tableName: "slack_usergroups", records: memberships }] : []),
      ];
      log.info(`Cycle started for ${o.accountId}: ${conversations.length} conversations`);
      if (!conversations.length) {
        if (cur.pending.deep) cur.lastDeepAt = now;
        delete cur.pending;
      }
      return {
        analytics,
        cursor: cur,
        hasMore: !!cur.pending,
        documents: [],
        progress: {
          phase: prior ? "incremental" : "bootstrap",
          processed: 0,
          total: conversations.length,
        },
      };
    }
    const p = cur.pending;
    const c = p.queue[0];
    // Unknown after a restart, and needed for the days named to be read.
    if (!c && p.files?.next && this.media && !this.conversations) await this.listed(client, signal);
    if (!c && p.files && this.media && (p.files.next || this.filesLeft(p.files, deadline)))
      return this.filesStep(runtime, cur, now, deadline, signal);
    if (!c) {
      delete cur.pending;
      return { cursor: cur, hasMore: false, documents: [] };
    }
    // A conversation's first import reads no file, so every message comes first.
    const budget = cur.channels[c.id]?.complete
      ? this.fileBudget(p.files, deadline)
      : chatFileBudget(0);
    let previous = cur.channels[c.id];
    const floor = this.floorOf(previous, p.cut);
    const through = previous?.through ? Date.parse(previous.through) : 0;
    if (!p.day && previous?.complete && !previous.repliesOnOwnDay) {
      // A conversation an earlier build stored kept each reply in its root's
      // day document. Days inside the reconciliation windows are rendered
      // again in the current layout as they come round; older ones are not,
      // so they are rebuilt here once from the rows they keep, one per page.
      const queue = previous.relayout ?? (await this.legacyDays(c.id, floor));
      if (queue.length) {
        const day = queue[0];
        const stored = await this.storedDay(c.id, day);
        const { documents, dropped, analytics, changed } = await this.renderDay(
          client,
          identity,
          c,
          day,
          stored,
          floor,
          now,
          chatFileBudget(0),
          signal,
        );
        cur.channels[c.id] = { ...previous, relayout: queue.slice(1) };
        return {
          documents: changed ? documents : [],
          deletedExternalIds: changed ? dropped : [],
          analytics,
          cursor: cur,
          hasMore: true,
          progress: {
            phase: "incremental",
            processed: Object.keys(cur.channels).length,
            detail: `${c.id} · ${day}`,
          },
        };
      }
      const { relayout: _done, ...settled } = previous;
      previous = cur.channels[c.id] = { ...settled, repliesOnOwnDay: true };
    }
    const reconciliationStart = midnight(p.cut - (p.deep ? 30 : 14) * DAY);
    if (
      !p.day &&
      previous?.complete &&
      !p.deep &&
      through >= reconciliationStart &&
      (await this.quiet(
        client,
        c.id,
        previous.newest ?? "",
        reconciliationStart,
        p.cut,
        floor,
        signal,
      ))
    ) {
      cur.channels[c.id] = {
        ...previous,
        through: new Date(Math.max(through, p.cut)).toISOString(),
      };
      finish(cur, p);
      return {
        documents: [],
        cursor: cur,
        hasMore: !!cur.pending,
        progress: {
          phase: "incremental",
          processed: Object.keys(cur.channels).length,
          detail: c.id,
        },
      };
    }
    const start = previous?.complete ? midnight(Math.min(through, reconciliationStart)) : floor;
    const dayStart = Math.max(p.day ? Date.parse(p.day) : start, floor);
    const day = utcDay(dayStart);
    const end = Math.min(dayStart + DAY, p.cut);
    const stored = await this.storedDay(c.id, day);
    // Stored rows stand in for a day only when an earlier cycle fetched that whole day.
    const threadOnly =
      previous?.complete &&
      !p.deep &&
      dayStart + DAY <= midnight(p.cut - 7 * DAY) &&
      dayStart + DAY <= through;
    // Fetch a full day so a trailing-window boundary never replaces a partial daily rollup.
    const raw = threadOnly
      ? stored
      : await client.list(
          "conversations.history",
          "messages",
          { channel: c.id, oldest: slackTs(dayStart), latest: slackTs(end), inclusive: "true" },
          signal,
        );
    const roots = parseMessages(raw)
      .filter((m) => tsMs(m.ts) < end && tsMs(m.ts) >= dayStart && isRoot(m))
      .sort(byTs);
    const messages: Message[] = [];
    for (const root of roots) {
      messages.push(root);
      const oldRoot = stored.find((m) => m.ts === root.ts);
      if (
        (root.reply_count ?? 0) > 0 ||
        stored.some((m) => m.thread_ts === root.ts && m.ts !== root.ts)
      ) {
        if (
          tsMs(root.ts) >= p.cut - 14 * DAY ||
          root.latest_reply !== oldRoot?.latest_reply ||
          !previous?.complete ||
          p.deep
        ) {
          const replies = parseMessages(
            await client.list(
              "conversations.replies",
              "messages",
              {
                channel: c.id,
                ts: root.ts,
                oldest: slackTs(floor),
                latest: slackTs(p.cut),
                inclusive: "true",
              },
              signal,
            ),
          );
          messages.push(
            ...replies
              .filter((m) => m.ts !== root.ts && tsMs(m.ts) >= floor && tsMs(m.ts) <= p.cut)
              .map((m) => ({ ...m, thread_ts: root.ts })),
          );
        } else messages.push(...stored.filter((m) => m.thread_ts === root.ts && m.ts !== root.ts));
      }
    }
    // Roots aged 7–14 days also need reply checks between daily deep reads.
    // They are scheduled below as complete day reads, avoiding partial rollups.
    const { documents, dropped, analytics, changed } = await this.renderDay(
      client,
      identity,
      c,
      day,
      messages,
      floor,
      now,
      budget,
      signal,
    );
    this.countRead(p.files, budget);
    const newest = roots.reduce((max, m) => (m.ts > max ? m.ts : max), previous?.newest ?? "");
    cur.channels[c.id] = {
      ...previous,
      // Every day from the first one on is rendered with its files known.
      ...(!previous && this.media ? { files: true } : {}),
      ...(newest ? { newest } : {}),
      through: new Date(Math.max(through, end)).toISOString(),
    };
    if (dayStart + DAY < p.cut) p.day = new Date(dayStart + DAY).toISOString();
    else {
      cur.channels[c.id].complete = true;
      finish(cur, p);
    }
    return {
      // During a full read, the stored hash proves the analytics rows are
      // current, but an older gateway may have received only the first part.
      documents: changed || !previous?.complete ? documents : [],
      deletedExternalIds: changed ? dropped : [],
      analytics,
      cursor: cur,
      hasMore: !!cur.pending,
      progress: {
        phase: previous ? "incremental" : "bootstrap",
        processed: Object.keys(cur.channels).length,
        detail: `${c.id} · ${day}`,
      },
    };
  }
}
async function listUsers(client: SlackClient, signal?: AbortSignal): Promise<SlackUser[]> {
  try {
    return (await client.list("users.list", "members", {}, signal)).map((v) => userSchema.parse(v));
  } catch (err) {
    if (err instanceof SyncError) throw err;
    throw new SyncError("transient", "Slack people listing was incomplete");
  }
}
function finish(cur: SlackCursor, p: Pending): void {
  p.queue.shift();
  delete p.day;
  if (p.queue.length) return;
  if (p.deep) cur.lastDeepAt = p.cut;
  if (!p.files) delete cur.pending;
}
function skipHead(
  prior: SlackCursor,
  kind: SyncErrorKind,
  message: string,
): StructuredSyncResult<SlackCursor> {
  const cursor = structuredClone(prior);
  const pending = cursor.pending!;
  const skipped = pending.queue.shift();
  delete pending.day;
  if (!pending.queue.length && !pending.files) delete cursor.pending;
  log.warn(`Conversation ${skipped?.id ?? "unknown"} skipped this cycle; preserving its history`);
  return {
    cursor,
    hasMore: !!cursor.pending,
    documents: [],
    issues: [
      {
        scope: "partition",
        kind,
        count: 1,
        subject: skipped?.name ? `#${skipped.name}` : skipped?.id,
        message,
      },
    ],
  };
}
function parseMessages(raw: unknown[]): Message[] {
  const out: Message[] = [];
  for (const v of raw) {
    const r = messageSchema.safeParse(v);
    // Malformed reads are not evidence of deletion; retry the complete day.
    if (!r.success)
      throw new SyncError("transient", "Slack message page was malformed; reconciliation withheld");
    if (
      r.data.subtype === "message_deleted" ||
      r.data.subtype === "channel_join" ||
      r.data.subtype === "channel_leave"
    )
      continue;
    out.push(r.data);
  }
  return out;
}
