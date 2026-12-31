// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Model } from "../runtime/model.js";
import { isAbort, LibraryRefusal, pathPart, query, type LibraryApi } from "./api.js";

const conversationRow = z.looseObject({
  id: z.string(),
  title: z.string().nullish(),
  pinned: z.boolean().nullish(),
  unread: z.boolean().nullish(),
  origin: z.looseObject({ kind: z.string() }).nullish(),
});
export type ConversationRow = z.infer<typeof conversationRow>;

const page = z.object({
  conversations: z.array(conversationRow),
  nextCursor: z.string().nullish(),
});

const REFRESH_MS = 30_000;
const WORKING_CHECK_MS = 3_000;
const SEARCH_DELAY_MS = 250;
const PAGE_SIZE = 50;

/** An answer the owner was shown: where a conversation opened, or one they watched to its end. */
export type LastRead = { readonly answer: string } | { readonly watched: string };

/** What the owner wrote and has not sent. It outlives a connection that was lost. */
export class Unsent {
  /** By conversation. The one being started is "". */
  readonly drafts = new Map<string, string>();
  /** A question for a new conversation that no model could answer yet. The next one sends it. */
  held: string | undefined;
  /** For Tell Omnesis. */
  note = "";
}

export const conversationTitle = (row: ConversationRow): string =>
  row.title?.trim() || "New conversation";

/** The conversations of a library, newest first, as the sidebar lists and searches them. */
export class Conversations extends Model {
  readonly #api: LibraryApi;
  readonly unsent: Unsent;
  /** The answer the owner was last shown, which decides where the next conversation opens. */
  lastRead: LastRead | undefined;
  #rows: readonly ConversationRow[] | undefined;
  #matches: readonly ConversationRow[] | undefined;
  #cursor: string | undefined;
  #query = "";
  #searching = false;
  #loadingMore = false;
  #failed = false;
  #moreFailed = false;
  #changeFailed = false;
  #searchTimer: NodeJS.Timeout | undefined;
  #search: AbortController | undefined;
  #open: string | undefined;
  /** Conversations with an answer under way, as far as this computer knows. */
  readonly #working = new Set<string>();
  /** Goes up with every change made here, so an answer from before it is not shown. */
  #revision = 0;

  constructor(api: LibraryApi, unsent = new Unsent()) {
    super();
    this.#api = api;
    this.unsent = unsent;
    this.own(() => {
      clearTimeout(this.#searchTimer);
      this.#search?.abort();
    });
  }

  start(): void {
    this.every(REFRESH_MS, () => this.refresh());
    this.every(WORKING_CHECK_MS, () => this.#checkWorking());
  }

  /** What the sidebar shows: the matches while searching. Undefined until first read. */
  get rows(): readonly ConversationRow[] | undefined {
    return this.#query.trim() ? this.#matches : this.#rows;
  }

  get query(): string {
    return this.#query;
  }

  get busy(): boolean {
    return this.#searching || this.#loadingMore;
  }

  /** The conversations could not be read, and none are known. */
  get failed(): boolean {
    return this.#failed && this.rows === undefined;
  }

  /** The next older ones could not be read. */
  get moreFailed(): boolean {
    return this.#moreFailed && !this.#query.trim();
  }

  /** The last pin or deletion was not saved. */
  get changeFailed(): boolean {
    return this.#changeFailed;
  }

  /** The conversation on the page in front. Undefined for a new one that has no question yet. */
  get open(): string | undefined {
    return this.#open;
  }

  setOpen(id: string | undefined): void {
    if (id === this.#open) return;
    this.#open = id;
    this.changed();
  }

  /** An answer is being written in this conversation, open or not. */
  isWorking(id: string): boolean {
    return this.#working.has(id);
  }

  setWorking(id: string, working: boolean): void {
    if (working === this.#working.has(id)) return;
    if (working) this.#working.add(id);
    else this.#working.delete(id);
    this.changed();
  }

  title(id: string): string | undefined {
    const row = this.#find(id);
    return row && conversationTitle(row);
  }

  async refresh(): Promise<void> {
    const revision = this.#revision;
    try {
      const answer = await this.#read({ limit: PAGE_SIZE });
      if (revision !== this.#revision) return;
      const fresh = new Set(answer.conversations.map((row) => row.id));
      const last = answer.conversations.at(-1);
      const known = this.#rows ?? [];
      // Pages read before stay below the first one, from where it ends, while there are more.
      const more = answer.nextCursor != null;
      const end = more ? known.findIndex((row) => row.id === last?.id) : -1;
      const older = end < 0 ? [] : known.slice(end + 1).filter((row) => !fresh.has(row.id));
      this.#rows = [...answer.conversations, ...older];
      if (older.length === 0) this.#cursor = answer.nextCursor ?? undefined;
      this.#failed = false;
      this.changed();
      if (this.#query.trim()) await this.#runSearch();
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#failed = true;
      this.changed();
    }
  }

  search(text: string): void {
    const changed = text.trim() !== this.#query.trim();
    this.#query = text;
    this.changed();
    if (!changed) return;
    clearTimeout(this.#searchTimer);
    this.#search?.abort();
    this.#searching = text.trim() !== "";
    if (this.#searching) {
      this.#searchTimer = setTimeout(() => void this.#runSearch(), SEARCH_DELAY_MS);
    } else {
      this.#matches = undefined;
    }
  }

  async loadMore(): Promise<void> {
    if (this.#query.trim() || this.#cursor === undefined || this.#loadingMore) return;
    this.#loadingMore = true;
    this.#moreFailed = false;
    this.changed();
    try {
      const answer = await this.#read({ limit: PAGE_SIZE, cursor: this.#cursor });
      const known = new Set(this.#rows?.map((row) => row.id));
      const older = answer.conversations.filter((row) => !known.has(row.id));
      this.#rows = [...(this.#rows ?? []), ...older];
      const next = answer.nextCursor ?? undefined;
      this.#cursor = next === this.#cursor ? undefined : next;
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#moreFailed = true;
    } finally {
      this.#loadingMore = false;
      this.changed();
    }
  }

  /** Shows a new conversation at once, before the next refresh lists it. */
  add(id: string, title: string): void {
    if (this.#rows === undefined || this.#find(id)) return;
    this.#revision++;
    const at = this.#rows.findIndex((row) => !row.pinned);
    const rows = [...this.#rows];
    rows.splice(at < 0 ? rows.length : at, 0, { id, title });
    this.#rows = rows;
    this.changed();
  }

  /** The owner is looking at the conversation, so its answers count as read, or has stopped looking. */
  async markSeen(id: string, viewing = true): Promise<void> {
    if (viewing && this.#find(id)?.unread) this.#update(id, { unread: false });
    await this.#api.send("POST", `/agent/conversations/${pathPart(id)}/seen`, {
      body: { viewing },
    });
  }

  async pin(id: string, pinned: boolean): Promise<void> {
    const before = this.#find(id)?.pinned ?? false;
    this.#changeFailed = false;
    this.#update(id, { pinned });
    try {
      await this.#api.send("PATCH", `/agent/conversations/${pathPart(id)}`, { body: { pinned } });
    } catch (error) {
      this.#changeFailed = true;
      this.#update(id, { pinned: before });
      throw error;
    }
    await this.refresh();
  }

  async delete(id: string): Promise<void> {
    this.#changeFailed = false;
    try {
      await this.#api.send("DELETE", `/agent/conversations/${pathPart(id)}`);
    } catch (error) {
      this.#changeFailed = true;
      this.changed();
      throw error;
    }
    this.#revision++;
    this.#rows = this.#rows?.filter((row) => row.id !== id);
    this.#matches = this.#matches?.filter((row) => row.id !== id);
    this.changed();
  }

  #find(id: string): ConversationRow | undefined {
    return [...(this.#rows ?? []), ...(this.#matches ?? [])].find((row) => row.id === id);
  }

  #update(id: string, change: Partial<ConversationRow>): void {
    const apply = (row: ConversationRow): ConversationRow =>
      row.id === id ? { ...row, ...change } : row;
    this.#revision++;
    this.#rows = this.#rows?.map(apply);
    this.#matches = this.#matches?.map(apply);
    this.changed();
  }

  /** An answer goes on after its page closed, so its end has to be asked for. */
  async #checkWorking(): Promise<void> {
    const left = [...this.#working].filter((id) => id !== this.#open);
    for (const id of left) {
      let working: boolean;
      try {
        const path = `/agent/sessions/${pathPart(id)}/controls`;
        const answer = await this.#api.json("GET", path, z.looseObject({ busy: z.boolean() }));
        working = answer.busy;
      } catch (error) {
        if (isAbort(error) || this.disposed) return;
        // A conversation the library let go of has no answer under way.
        working = !(error instanceof LibraryRefusal);
      }
      if (working || id === this.#open) continue;
      this.setWorking(id, false);
      await this.refresh();
    }
  }

  async #runSearch(): Promise<void> {
    this.#search?.abort();
    const search = new AbortController();
    this.#search = search;
    try {
      const answer = await this.#read({ q: this.#query.trim().slice(0, 200) }, search.signal);
      if (search.signal.aborted) return;
      this.#matches = answer.conversations;
      this.#failed = false;
    } catch (error) {
      if (isAbort(error) || search.signal.aborted || this.disposed) return;
      this.#failed = true;
    }
    this.#searching = false;
    this.changed();
  }

  #read(parameters: Record<string, string | number>, signal?: AbortSignal) {
    return this.#api.json("GET", `/agent/conversations${query(parameters)}`, page, {
      ...(signal ? { signal } : {}),
    });
  }
}
