// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isAbort } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import {
  readDirectSessions,
  readExchanges,
  readWatchActivity,
  readWatchReviews,
  type DirectSession,
  type Exchange,
  type Page,
  type WatchActivity,
  type WatchReview,
} from "./audit.js";
import { callerName, sessionCaller } from "./audit-wording.js";
import type { Library } from "../../library/library.js";

export type AuditKind = "answer" | "direct" | "watches";

interface EntryOf<S extends string, T> {
  readonly source: S;
  readonly id: string;
  readonly at: number;
  readonly agent: string;
  /** The application the assistant reports, which its logo follows. */
  readonly client: string | undefined;
  readonly value: T;
}
export type AuditEntry =
  | EntryOf<"answer", Exchange>
  | EntryOf<"direct", DirectSession>
  | EntryOf<"review", WatchReview>
  | EntryOf<"activity", WatchActivity>;
type Source = AuditEntry["source"];

const kindOf: { readonly [K in Source]: AuditKind } = {
  answer: "answer",
  direct: "direct",
  review: "watches",
  activity: "watches",
};

const answerEntry = (value: Exchange): AuditEntry => ({
  source: "answer",
  id: value.taskId,
  at: value.createdAt,
  agent: callerName(value.externalAgent),
  client: value.externalAgent.clientName ?? value.externalAgent.integrationSlug ?? undefined,
  value,
});
const directEntry = (value: DirectSession): AuditEntry => ({
  source: "direct",
  id: value.id,
  at: value.lastEventAt ?? value.createdAt,
  agent: sessionCaller(value),
  client: value.clientName ?? undefined,
  value,
});
const reviewEntry = (value: WatchReview): AuditEntry => ({
  source: "review",
  id: value.id,
  at: value.createdAt,
  agent: callerName(value.integration),
  client: value.integration.clientName ?? value.integration.integrationSlug ?? undefined,
  value,
});
const activityEntry = (value: WatchActivity): AuditEntry => ({
  source: "activity",
  id: `${value.kind}:${value.id}`,
  at: value.at,
  agent: callerName(value.connection.externalAgent),
  client:
    value.connection.externalAgent.clientName ??
    value.connection.externalAgent.integrationSlug ??
    undefined,
  value,
});

const readEntries = <T>(
  read: (library: Library, cursor?: string) => Promise<Page<T>>,
  entry: (value: T) => AuditEntry,
) => {
  return async (library: Library, cursor?: string): Promise<Page<AuditEntry>> => {
    const { items, next } = await read(library, cursor);
    return { items: items.map(entry), next };
  };
};
const readers: {
  readonly [K in Source]: (library: Library, cursor?: string) => Promise<Page<AuditEntry>>;
} = {
  answer: readEntries(readExchanges, answerEntry),
  direct: readEntries(readDirectSessions, directEntry),
  review: readEntries(readWatchReviews, reviewEntry),
  activity: readEntries(readWatchActivity, activityEntry),
};
const sources = Object.keys(readers) as Source[];

interface Stream {
  readonly entries: readonly AuditEntry[];
  /** Reads what is older than these entries. */
  readonly next: string | undefined;
}

export interface AuditWindow {
  /** Newest first. */
  readonly entries: readonly AuditEntry[];
  /** The lists to read further before anything older can be shown. */
  readonly next: readonly Source[];
}

const newestFirst = (left: AuditEntry, right: AuditEntry): number =>
  right.at - left.at || (left.id < right.id ? -1 : 1);

/**
 * Lists of different lengths as one: an entry shows only once every list is known that far back,
 * so that nothing appears later between entries already read.
 */
export function auditWindow(streams: ReadonlyMap<Source, Stream>): AuditWindow {
  const oldest = ({ entries }: Stream): number =>
    Math.min(Infinity, ...entries.map(({ at }) => at));
  const partial = [...streams].filter(([, { next }]) => next !== undefined);
  const boundary = Math.max(-Infinity, ...partial.map(([, stream]) => oldest(stream)));
  return {
    entries: [...streams.values()]
      .flatMap(({ entries }) => entries)
      .filter(({ at }) => at > boundary)
      .sort(newestFirst),
    next: partial.filter(([, stream]) => oldest(stream) >= boundary).map(([source]) => source),
  };
}

/** What assistants asked, read and watched, from the library's separate records of each. */
export class AuditFeed extends Model {
  readonly #library: Library;
  readonly #streams = new Map<Source, Stream>();
  readonly #failures = new Map<Source, unknown>();
  #turn = 0;
  #older = false;
  #reading = false;
  #readingOlder = false;

  constructor(library: Library) {
    super();
    this.#library = library;
  }

  /** The lists to show: watches only while the library keeps them. */
  #sources(kind: AuditKind | undefined): Source[] {
    const { watches } = this.#library.approvals.features;
    return sources.filter(
      (source) =>
        (kind === undefined || kindOf[source] === kind) &&
        (watches || kindOf[source] !== "watches"),
    );
  }

  window(kind: AuditKind | undefined): AuditWindow {
    const wanted = this.#sources(kind);
    return auditWindow(new Map([...this.#streams].filter(([source]) => wanted.includes(source))));
  }

  /** Nothing arrived yet and nothing failed. */
  waiting(kind: AuditKind | undefined): boolean {
    return this.#sources(kind).some(
      (source) => !this.#streams.has(source) && !this.#failures.has(source),
    );
  }

  failure(kind: AuditKind | undefined): unknown {
    return this.#sources(kind)
      .map((source) => this.#failures.get(source))
      .find((error) => error !== undefined);
  }

  /** Older pages show, so the list keeps still under the reader. */
  get showsOlder(): boolean {
    return this.#older;
  }

  get reading(): boolean {
    return this.#reading;
  }

  get readingOlder(): boolean {
    return this.#readingOlder;
  }

  /** Something in the list is about to change by itself. */
  get isMoving(): boolean {
    return (this.#streams.get("answer")?.entries ?? []).some(
      ({ source, value }) =>
        source === "answer" && ["checking", "needs_review", "ready"].includes(value.outcome),
    );
  }

  /** Reads again what failed: the newest page of a list, or the older one that was asked for. */
  retry(kind: AuditKind | undefined): Promise<void> {
    return this.#older ? this.readOlder(kind) : this.refresh();
  }

  async refresh(): Promise<void> {
    if (this.#older || this.#reading) return;
    const turn = ++this.#turn;
    this.#reading = true;
    try {
      await Promise.all(
        this.#sources(undefined).map((source) =>
          this.#read(source, turn, async () => {
            const { items, next } = await readers[source](this.#library);
            return { entries: items, next };
          }),
        ),
      );
    } finally {
      this.#reading = false;
      if (!this.disposed) this.changed();
    }
  }

  async readOlder(kind: AuditKind | undefined): Promise<void> {
    const { next } = this.window(kind);
    if (this.#readingOlder || next.length === 0) return;
    // A refresh under way would replace the pages this adds to.
    const turn = ++this.#turn;
    this.#older = true;
    this.#readingOlder = true;
    this.changed();
    try {
      await Promise.all(
        next.map((source) =>
          this.#read(source, turn, async () => {
            const shown = this.#streams.get(source)!;
            const page = await readers[source](this.#library, shown.next);
            const known = new Set(shown.entries.map(({ id }) => id));
            return {
              entries: [...shown.entries, ...page.items.filter(({ id }) => !known.has(id))],
              next: page.next === shown.next ? undefined : page.next,
            };
          }),
        ),
      );
    } finally {
      this.#readingOlder = false;
      if (!this.disposed) this.changed();
    }
  }

  async showNewest(): Promise<void> {
    this.#older = false;
    this.changed();
    await this.refresh();
  }

  async #read(source: Source, turn: number, work: () => Promise<Stream>): Promise<void> {
    try {
      const stream = await work();
      if (this.disposed || turn !== this.#turn) return;
      this.#streams.set(source, stream);
      this.#failures.delete(source);
    } catch (error) {
      if (this.disposed || turn !== this.#turn || isAbort(error)) return;
      this.#failures.set(source, error);
    }
    this.changed();
  }
}
