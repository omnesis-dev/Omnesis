// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Model } from "../../runtime/model.js";
import { isAbort } from "../../library/api.js";
import { plainFailure } from "../../app/plain-failure.js";

export interface ListPage<T> {
  readonly items: readonly T[];
  readonly next: string | undefined;
}

export interface ListRequest {
  readonly query: string;
  readonly filter: string;
  readonly cursor: string | undefined;
  readonly signal: AbortSignal;
}

const TYPING_MS = 250;

/** The query string of a request, without the parts that are empty. */
export function parameters(values: Readonly<Record<string, string | number | undefined>>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined && value !== "") query.set(name, String(value));
  }
  return query.size > 0 ? `?${query}` : "";
}

/**
 * A long list the library sends in pages, with a search field and one filter over it. It only ever
 * holds the items of the current query, so an answer to an earlier one is never taken for it.
 */
export class PagedSearch<T extends { readonly id: string }> extends Model {
  #query = "";
  #filter: string;
  #items: readonly T[] | undefined;
  #next: string | undefined;
  #failure: string | undefined;
  #reading: AbortController | undefined;
  #loadingMore = false;
  #moreFailed = false;
  #typing: NodeJS.Timeout | undefined;

  constructor(
    private readonly read: (request: ListRequest) => Promise<ListPage<T>>,
    private readonly failureText: string,
    filter = "",
  ) {
    super();
    this.#filter = filter;
    this.own(() => {
      clearTimeout(this.#typing);
      this.#reading?.abort();
    });
  }

  get query(): string {
    return this.#query;
  }

  get filter(): string {
    return this.#filter;
  }

  /** Undefined until the library answered the current query. */
  get items(): readonly T[] | undefined {
    return this.#items;
  }

  get hasMore(): boolean {
    return this.#next !== undefined;
  }

  get failure(): string | undefined {
    return this.#failure;
  }

  get loadingMore(): boolean {
    return this.#loadingMore;
  }

  get moreFailed(): boolean {
    return this.#moreFailed;
  }

  type(query: string): void {
    if (query === this.#query) return;
    this.#query = query;
    this.#restart();
    this.#typing = setTimeout(() => void this.reload(), query.trim() ? TYPING_MS : 0);
  }

  choose(filter: string): void {
    if (filter === this.#filter) return;
    this.#filter = filter;
    this.#restart();
    void this.reload();
  }

  #restart(): void {
    clearTimeout(this.#typing);
    this.#reading?.abort();
    this.#items = this.#next = this.#failure = undefined;
    this.#loadingMore = this.#moreFailed = false;
    this.changed();
  }

  #page(cursor: string | undefined, signal: AbortSignal): Promise<ListPage<T>> {
    return this.read({ query: this.#query.trim(), filter: this.#filter, cursor, signal });
  }

  /** Reads the list again, as far as it is showing. */
  async reload(): Promise<void> {
    clearTimeout(this.#typing);
    this.#reading?.abort();
    const reading = new AbortController();
    this.#reading = reading;
    this.#loadingMore = this.#moreFailed = false;
    const wanted = this.#items?.length ?? 0;
    try {
      let page = await this.#page(undefined, reading.signal);
      const items = [...page.items];
      while (page.next !== undefined && page.items.length > 0 && items.length < wanted) {
        page = await this.#page(page.next, reading.signal);
        items.push(...page.items);
      }
      if (this.disposed || this.#reading !== reading) return;
      this.#items = unique(items);
      this.#next = page.next;
      this.#failure = undefined;
    } catch (error) {
      if (isAbort(error) || this.disposed || this.#reading !== reading) return;
      this.#failure = plainFailure(error, this.failureText);
    }
    this.changed();
  }

  async more(): Promise<void> {
    if (this.#next === undefined || this.#loadingMore || !this.#items) return;
    const reading = this.#reading;
    this.#loadingMore = true;
    this.#moreFailed = false;
    this.changed();
    try {
      const page = await this.#page(this.#next, reading!.signal);
      if (this.disposed || this.#reading !== reading) return;
      this.#items = unique([...this.#items, ...page.items]);
      this.#next = page.next;
    } catch (error) {
      if (isAbort(error) || this.disposed || this.#reading !== reading) return;
      this.#moreFailed = true;
    }
    this.#loadingMore = false;
    this.changed();
  }

  /** Takes an item off the list once the owner dealt with it. */
  remove(id: string): void {
    this.#items = this.#items?.filter((item) => item.id !== id);
    this.changed();
    if (this.#items?.length === 0) void this.more();
  }
}

const unique = <T extends { readonly id: string }>(items: readonly T[]): T[] => [
  ...new Map(items.map((item) => [item.id, item])).values(),
];
