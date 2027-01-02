// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Both sources against a workspace that changes the way Notion's does: putting
 * a page in the trash, taking it out or moving it leaves its edit time alone,
 * an edit time names only the minute, and a listing says nothing of what it
 * leaves out.
 */

import { APIErrorCode, APIResponseError, RequestTimeoutError } from "@notionhq/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { Holders } from "./holders.js";
import { NotionDatabasesSource } from "./databases.js";
import { NotionPagesSource } from "./pages.js";
import { skipQuietSteps } from "./quiet-steps.js";
import type { DocumentInput } from "@omnesis/types";
import type { StructuredSyncResult, SyncResult } from "@omnesis/source-sdk";
import type { NotionClient } from "./client.js";
import type { NotionFileReader } from "./file-reader.js";
import type { NotionDatabasesCursor, NotionPagesCursor, UserMap } from "./types.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Rows of a database too large to be listed in full on every pass, under `lowerLimits`. */
const LARGE = 201;
const START = Date.parse("2026-06-01T08:00:10.000Z");

const error = (code: APIErrorCode, status: number) =>
  new APIResponseError({
    code: code as never,
    status,
    message: code,
    headers: new Headers(),
    rawBodyText: "",
    additional_data: undefined,
    request_id: undefined,
  });
const notFound = () => error(APIErrorCode.ObjectNotFound, 404);
const richText = (value: string) => (value ? [{ plain_text: value }] : []);
const toMinute = (time: number) => `${new Date(time).toISOString().slice(0, 16)}:00.000Z`;

interface FakePage {
  id: string;
  title: string;
  /** A page's id, a data source's id, or nothing at the top of the workspace. */
  parent?: string;
  /** It is in a column of that page, which Notion then names as its parent. */
  inColumn?: boolean;
  body: string;
  created: number;
  edited: number;
  trashed?: boolean;
  /** Deleted for good, or no longer shared. */
  gone?: boolean;
  /** Notion's search does not list it at the moment. */
  unlisted?: boolean;
  values: Record<string, unknown>;
}
interface FakeSource {
  id: string;
  databaseId: string;
  parent?: string;
  inColumn?: boolean;
  title: string;
  properties: Record<string, Record<string, unknown>>;
  trashed?: boolean;
  gone?: boolean;
}

class Workspace {
  pages = new Map<string, FakePage>();
  sources = new Map<string, FakeSource>();
  reads: string[] = [];
  lookups: string[] = [];
  filters: (string | undefined)[] = [];
  /** Listings started before this was raised no longer go on. */
  epoch = 0;
  pageSize = 100;
  /** Rows one query gives before it stops. */
  queryLimit = 10_000;

  /** Pages whose content Notion answers with an error, and its status. */
  refusals = new Map<string, number | "timeout">();
  refuse(id: string, status: 400 | 403 | 500 | "timeout") {
    this.refusals.set(id, status);
    return this;
  }

  page(id: string, over: Partial<FakePage> = {}): FakePage {
    const now = Date.now();
    const page = { id, title: id, body: `${id} body`, created: now, edited: now, values: {} };
    this.pages.set(id, { ...page, ...over });
    return this.pages.get(id)!;
  }
  database(id: string, over: Partial<FakeSource> = {}): FakeSource {
    const source = {
      id: `${id}ds`,
      databaseId: id,
      title: id,
      properties: { Name: { type: "title", title: {} } },
    };
    this.sources.set(over.id ?? source.id, { ...source, ...over });
    return this.sources.get(over.id ?? source.id)!;
  }
  edit(id: string, over: Partial<FakePage>) {
    Object.assign(this.pages.get(id)!, over, { edited: Date.now() });
  }

  private inTrash(item: FakePage | FakeSource | undefined): boolean {
    if (!item) return false;
    if (item.trashed) return true;
    return item.parent
      ? this.inTrash(this.pages.get(item.parent) ?? this.sources.get(item.parent))
      : false;
  }
  private placeOn({ parent, inColumn }: FakePage | FakeSource) {
    return inColumn
      ? { type: "block_id", block_id: `column:${parent}` }
      : { type: "page_id", page_id: parent };
  }
  private childrenOf(id: string) {
    return [
      ...[...this.pages.values()].map((page) => ({ ...page, kind: "page" })),
      ...[...this.sources.values()].map((db) => ({ ...db, id: db.databaseId, kind: "database" })),
    ].filter((item) => item.parent === id && !item.gone && !item.trashed);
  }
  private describePage(page: FakePage) {
    const source = page.parent ? this.sources.get(page.parent) : undefined;
    return {
      object: "page",
      id: page.id,
      url: `https://www.notion.so/${page.id}`,
      created_time: toMinute(page.created),
      last_edited_time: toMinute(page.edited),
      archived: this.inTrash(page),
      in_trash: this.inTrash(page),
      created_by: { object: "user", id: "u1" },
      last_edited_by: { object: "user", id: "u1" },
      parent: source
        ? { type: "data_source_id", data_source_id: source.id, database_id: source.databaseId }
        : page.parent
          ? this.placeOn(page)
          : { type: "workspace", workspace: true },
      properties: {
        Name: { id: "title", type: "title", title: richText(page.title) },
        ...page.values,
      },
    };
  }
  private describeSource(source: FakeSource) {
    return {
      object: "data_source",
      id: source.id,
      title: richText(source.title),
      description: [],
      properties: Object.fromEntries(
        Object.entries(source.properties).map(([name, property]) => [
          name,
          { id: name, name, ...property },
        ]),
      ),
      url: `https://www.notion.so/${source.databaseId}`,
      created_time: toMinute(START),
      last_edited_time: toMinute(START),
      archived: this.inTrash(source),
      in_trash: this.inTrash(source),
      parent: { type: "database_id", database_id: source.databaseId },
      database_parent: source.parent
        ? this.placeOn(source)
        : { type: "workspace", workspace: true },
      created_by: { object: "user", id: "u1" },
      last_edited_by: { object: "user", id: "u1" },
    };
  }
  private listing(all: unknown[], cursor: string | undefined, limit = Infinity) {
    const [epoch, offset] = (cursor ?? `${this.epoch}:0`).split(":").map(Number);
    if (epoch !== this.epoch) throw error(APIErrorCode.ValidationError, 400);
    const end = Math.min(offset! + this.pageSize, limit);
    const more = end < Math.min(all.length, limit);
    return {
      object: "list",
      results: all.slice(offset, end),
      has_more: more,
      next_cursor: more ? `${this.epoch}:${end}` : null,
      request_status:
        !more && all.length > limit
          ? { type: "incomplete", incomplete_reason: "query_result_limit_reached" }
          : { type: "complete" },
    };
  }

  client = {
    searchPages: async (cursor?: string) =>
      this.listing(
        [...this.pages.values()]
          .filter((page) => !page.gone && !page.unlisted && !this.inTrash(page))
          .sort((a, b) => b.edited - a.edited)
          .map((page) => this.describePage(page)),
        cursor,
      ),
    searchDatabases: async (cursor?: string) =>
      this.listing(
        [...this.sources.values()]
          .filter((source) => !source.gone && !this.inTrash(source))
          .map((source) => this.describeSource(source)),
        cursor,
      ),
    getPage: async (id: string) => {
      this.lookups.push(id);
      const page = this.pages.get(id);
      if (!page || page.gone) throw notFound();
      return this.describePage(page);
    },
    getPageContent: async (id: string) => {
      this.reads.push(id);
      const page = this.pages.get(id);
      if (!page || page.gone) throw notFound();
      const status = this.refusals.get(id);
      if (status === "timeout") throw new RequestTimeoutError();
      if (status === 400) throw error(APIErrorCode.ValidationError, status);
      if (status === 403) throw error(APIErrorCode.RestrictedResource, status);
      if (status === 500) throw error(APIErrorCode.InternalServerError, status);
      const children = this.childrenOf(id);
      return {
        markdown: [page.body, ...children.map((c) => `[child ${c.kind}: ${c.title}]`)].join("\n"),
        links: [],
        mentionedUserIds: [],
        files: [],
        children: children.map((child) => child.id),
        complete: true,
      };
    },
    // A column is in a list of columns, and that is on the page.
    getBlockParent: async (id: string) => {
      const [kind, page] = id.split(":");
      return kind === "column"
        ? { type: "block_id", block_id: `columns:${page}` }
        : { type: "page_id", page_id: page };
    },
    getDatabase: async (_id: string, dataSourceId: string) => {
      const source = this.sources.get(dataSourceId);
      if (!source || source.gone) throw notFound();
      return this.describeSource(source);
    },
    getDataSourceIds: async (databaseId: string) =>
      [...this.sources.values()].filter((s) => s.databaseId === databaseId).map(({ id }) => id),
    queryDatabase: async (
      _id: string,
      cursor: string | undefined,
      editedAfter: string | undefined,
      dataSourceId: string,
      createdFrom?: string,
    ) => {
      const source = this.sources.get(dataSourceId);
      if (!source || source.gone || this.inTrash(source)) throw notFound();
      this.filters.push(editedAfter);
      const rows = [...this.pages.values()]
        .filter((page) => page.parent === dataSourceId && !page.gone && !this.inTrash(page))
        .filter((page) => !editedAfter || toMinute(page.edited) > editedAfter)
        .filter((page) => !createdFrom || toMinute(page.created) >= createdFrom)
        .sort((a, b) => a.created - b.created);
      return this.listing(
        rows.map((row) => this.describePage(row)),
        cursor,
        this.queryLimit,
      );
    },
    completeProperties: async (page: { id: string; properties: Record<string, unknown> }) => ({
      ...page,
      properties: { ...page.properties, ...this.complete.get(page.id) },
    }),
  } as unknown as NotionClient;
  /** The whole values of properties a listing cuts short. */
  complete = new Map<string, Record<string, unknown>>();
}

let notion: Workspace;
/** The databases source's limits, where a test makes a small database a large one. */
let limits: { fullListingRows?: number; rereadsPerPass?: number };
const lowerLimits = () => (limits = { fullListingRows: LARGE - 1, rereadsPerPass: 10 });
/** What a gateway would hold after the passes so far. */
let stored: Map<string, DocumentInput>;
let tables: Map<string, Map<string, Record<string, unknown>>>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  notion = new Workspace();
  limits = {};
  stored = new Map();
  tables = new Map();
});
afterEach(() => {
  vi.useRealTimers();
});

const providerId = ProviderId("notion:ws1");
const users: UserMap = new Map([["u1", { name: "Maya Reeves", email: "maya@example.com" }]]);
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** Apply a step the way the gateway does, without what only repeated snapshots delete. */
function apply(result: SyncResult | StructuredSyncResult) {
  for (const id of result.deletedExternalIds ?? []) stored.delete(id);
  for (const document of result.documents ?? []) stored.set(document.externalId, document);
  const writes = "analytics" in result ? [result.analytics ?? []].flat() : [];
  for (const { tableName, records = [], deletedKeys = [] } of writes) {
    const table = tables.get(tableName) ?? new Map<string, Record<string, unknown>>();
    for (const { id } of deletedKeys) table.delete(String(id));
    for (const record of records) table.set(String(record.id), record);
    tables.set(tableName, table);
  }
}

/** A source that keeps its bookmark the way the host does. */
function runner<C extends object, R extends SyncResult | StructuredSyncResult>(
  step: (cursor: C | null) => Promise<R>,
  initial: C | null = null,
) {
  const state = { cursor: initial, last: undefined as R | undefined };
  const once = async () => {
    const result = await skipQuietSteps(step as never, state.cursor as never);
    state.cursor = JSON.parse(JSON.stringify(result.cursor)) as C;
    state.last = result as unknown as R;
    apply(result as unknown as R);
    return result as unknown as R;
  };
  const pass = async () => {
    let result = await once();
    while (result.hasMore) result = await once();
    return result;
  };
  return { state, once, pass };
}
/** A file reader with one file that waits for its turn on every pass. */
const waitingFile = (parentId: string, notionId: string) =>
  ({
    active: true,
    begin: async () => ({}),
    waiting: () => [{ parentId, notionId }],
    hasRoom: () => true,
    attach: async (parent: DocumentInput) => ({ parent, documents: [], deletedExternalIds: [] }),
    retain: async () => {},
    issues: () => [],
    presentIds: () => [],
    postpone: async () => {},
  }) as unknown as NotionFileReader;
const pages = (
  initial: NotionPagesCursor | null = null,
  databasesAreRead?: () => boolean,
  files?: NotionFileReader,
  {
    dataCutoff,
    movedIn,
    holders,
  }: { dataCutoff?: string; movedIn?: Set<string>; holders?: Holders } = {},
) => {
  const source = new NotionPagesSource(
    notion.client,
    SourceId("notion-pages:ws1"),
    providerId,
    dataCutoff,
    users,
    undefined,
    files,
    databasesAreRead,
    (id) => movedIn?.add(id),
    holders,
  );
  return runner<NotionPagesCursor, SyncResult>((cursor) => source.sync(cursor), initial);
};
const databases = (
  initial: NotionDatabasesCursor | null = null,
  files?: NotionFileReader,
  movedIn?: Set<string>,
  holders?: Holders,
) => {
  const source = new NotionDatabasesSource(
    notion.client,
    SourceId("notion-databases:ws1"),
    providerId,
    undefined,
    users,
    { files, movedIn, holders, ...limits },
  );
  return runner<NotionDatabasesCursor, StructuredSyncResult>(
    (cursor) => source.syncStructured(cursor),
    initial,
  );
};
/** Have one of Notion's calls do something else, or something first. */
function intercept<K extends keyof NotionClient>(
  call: K,
  replace: (original: NotionClient[K]) => unknown,
) {
  const client = notion.client as Record<K, unknown>;
  client[call] = replace(notion.client[call]);
}
/** Have a call take so long that a step ends before a page of the listing does. */
const slow = (call: "getPageContent" | "completeProperties" | "getDatabase") =>
  intercept(call, (original) => (...args: unknown[]) => {
    later(4000);
    return (original as (...args: unknown[]) => unknown)(...args);
  });
/** A property of which a listing may leave values out. */
const manyPeople = {
  Owner: {
    id: "Owner",
    type: "people",
    people: Array.from({ length: 25 }, (_, n) => ({ id: `x${n}`, name: `Person ${n}` })),
  },
};
/** Steps until a pass ends, or the limit. */
async function steps(source: { once: () => Promise<{ hasMore: boolean }> }, most: number) {
  for (let step = 1; step <= most; step++) if (!(await source.once()).hasMore) return step;
  return Infinity;
}
/** Passes every half hour; returns how often each page was read on each day. */
async function days(count: number, source: { pass: () => Promise<unknown> }) {
  const perDay: string[][] = [];
  for (let day = 0; day < count; day++) {
    notion.reads = [];
    for (let pass = 0; pass < 48; pass++) {
      later(30 * MINUTE);
      await source.pass();
    }
    perDay.push([...notion.reads].sort());
  }
  return perDay;
}
const ids = () => [...stored.keys()].sort();
const rowsOf = (table: string) => [...(tables.get(table)?.keys() ?? [])].sort();
const select = (name: string) => ({ id: "Stage", type: "select", select: { name } });

describe("pages", () => {
  it("reads a page once, and again only when it changes", async () => {
    notion.page("a");
    notion.page("b");
    later(HOUR);
    const source = pages();
    await source.pass();
    expect(ids()).toEqual(["page-a", "page-b"]);
    notion.reads = [];

    later(HOUR);
    const quiet = await source.pass();
    expect(quiet).toMatchObject({ documents: [], deletedExternalIds: [], hasMore: false });
    expect(notion.reads).toEqual([]);

    notion.edit("b", { body: "rewritten" });
    later(HOUR);
    await source.pass();
    expect(notion.reads).toEqual(["b"]);
    expect(stored.get("page-b")?.content).toBe("rewritten");
  });

  it("sees a second edit in the minute it read the first", async () => {
    notion.page("a", { body: "one" });
    const source = pages();
    await source.pass();
    later(20_000);
    notion.edit("a", { body: "two" });
    later(HOUR);
    await source.pass();
    expect(stored.get("page-a")?.content).toBe("two");
    notion.reads = [];
    later(HOUR);
    await source.pass();
    expect(notion.reads).toEqual([]);
  });

  it("deletes a page put in the trash with the pages under it, and brings them back", async () => {
    notion.page("parent");
    notion.page("child", { parent: "parent" });
    notion.page("other");
    later(HOUR);
    const source = pages();
    await source.pass();

    notion.pages.get("parent")!.trashed = true;
    later(30 * MINUTE);
    await source.pass();
    expect(ids()).toEqual(["page-other"]);

    notion.pages.get("parent")!.trashed = false;
    later(30 * MINUTE);
    await source.pass();
    expect(ids()).toEqual(["page-child", "page-other", "page-parent"]);
  });

  it("follows a page that is moved, though its edit time stays", async () => {
    notion.page("a");
    notion.page("b");
    later(HOUR);
    const source = pages();
    await source.pass();
    notion.pages.get("b")!.parent = "a";
    await source.pass();
    expect(stored.get("page-b")?.metadata.extra).toMatchObject({ parentId: "a" });
  });

  it("reads a page again when one under it is added, renamed or deleted", async () => {
    notion.page("top");
    notion.page("old", { parent: "top" });
    later(HOUR);
    const source = pages();
    await source.pass();
    const changes = [
      () => notion.page("new", { parent: "top" }),
      () => notion.edit("old", { title: "Renamed" }),
      () => (notion.pages.get("new")!.trashed = true),
    ];
    for (const change of changes) {
      notion.reads = [];
      change();
      later(HOUR);
      await source.pass();
      await source.pass();
      expect(notion.reads.filter((id) => id === "top")).toEqual(["top"]);
    }
  });

  it("keeps, and still reads, a page Notion's search leaves out", async () => {
    notion.page("a");
    later(HOUR);
    const source = pages();
    await source.pass();
    notion.edit("a", { body: "edited", unlisted: true });
    later(HOUR);
    await source.pass();
    expect(stored.get("page-a")?.content).toBe("edited");
    later(DAY);
    expect((await source.pass()).presentExternalIds).toEqual(["page-a"]);
  });

  it("leaves a page that is not found to the snapshots, and takes them more often", async () => {
    notion.page("a");
    notion.page("lost");
    later(HOUR);
    const source = pages();
    await source.pass();
    notion.pages.get("lost")!.gone = true;
    notion.lookups = [];
    const snapshots: (string[] | undefined)[] = [];
    for (let pass = 0; pass < 48; pass++) {
      later(30 * MINUTE);
      const result = await source.pass();
      expect(result.deletedExternalIds).toEqual([]);
      if (result.presentExternalIds) snapshots.push(result.presentExternalIds);
    }
    expect(snapshots).toEqual(Array.from({ length: 4 }, () => ["page-a"]));
    // Once when it is missed, and once more before every snapshot.
    expect(notion.lookups).toEqual(Array.from({ length: 5 }, () => "lost"));

    // It is shared again.
    notion.pages.get("lost")!.gone = false;
    stored.delete("page-lost");
    await source.pass();
    expect(ids()).toEqual(["page-a", "page-lost"]);
    expect(source.state.cursor).not.toHaveProperty("missing");

    notion.pages.get("lost")!.gone = true;
    await source.pass();
    later(8 * DAY);
    expect((await source.pass()).deletedExternalIds).toEqual(["page-lost"]);
    expect(Object.keys(source.state.cursor!.known!)).toEqual(["a"]);
  });

  it("settles a large deletion in one pass, in steps of a limited size", async () => {
    for (let n = 0; n < 700; n++) notion.page(`p${n}`, { parent: "top" });
    notion.page("top");
    later(HOUR);
    const source = pages();
    await source.pass();
    notion.pages.get("top")!.trashed = true;
    const first = await source.once();
    expect(first.hasMore).toBe(true);
    expect(first.deletedExternalIds).toHaveLength(300);
    await source.pass();
    expect(ids()).toEqual([]);
  });

  it("finds a deleted page among many that Notion's search never lists", async () => {
    for (let n = 0; n < 450; n++) notion.page(`p${n}`);
    later(HOUR);
    const source = pages();
    await source.pass();
    for (const page of notion.pages.values()) page.unlisted = true;
    // The last one in the order they are looked up.
    notion.pages.get("p99")!.trashed = true;
    const looked: number[] = [];
    for (let pass = 0; pass < 3; pass++) {
      notion.lookups = [];
      later(30 * MINUTE);
      await source.pass();
      looked.push(notion.lookups.length);
    }
    expect(Math.max(...looked)).toBeLessThanOrEqual(201);
    expect(ids()).toHaveLength(449);
    expect(stored.has("page-p99")).toBe(false);
  });

  it("goes on past pages Notion fails to serve, and tries them less and less", async () => {
    notion.pageSize = 3;
    for (const id of ["a", "b", "c", "d", "e", "f"]) notion.page(id);
    notion.refuse("b", 400).refuse("d", 403).refuse("e", 500);
    later(HOUR);
    const source = pages();
    await source.pass();
    expect(ids()).toEqual(["page-a", "page-c", "page-f"]);
    notion.reads = [];
    let end: SyncResult | undefined;
    for (let pass = 0; pass < 48; pass++) {
      later(30 * MINUTE);
      end = await source.pass();
    }
    expect(notion.reads.filter((id) => id === "b").length).toBeLessThan(8);
    expect(end?.issues).toEqual([
      expect.objectContaining({ code: "notion-pages-unreadable", count: 3 }),
    ]);

    notion.refusals.clear();
    later(DAY);
    await source.pass();
    expect(ids()).toHaveLength(6);
  });

  it("leaves the rest for later when Notion fails one page after another, and gets there", async () => {
    for (let n = 0; n < 12; n++) notion.page(`p${n}`);
    for (let n = 0; n < 9; n++) notion.refuse(`p${n}`, 500);
    later(HOUR);
    const source = pages();
    const first = await source.pass();
    expect(first).toMatchObject({ documents: [], hasMore: false });
    for (let pass = 0; pass < 12; pass++) {
      later(30 * MINUTE);
      await source.pass();
    }
    expect(ids()).toEqual(["page-p10", "page-p11", "page-p9"]);
  });

  it("does not read again what it read before the listing started over", async () => {
    notion.pageSize = 2;
    for (let n = 0; n < 8; n++) notion.page(`p${n}`);
    later(HOUR);
    const source = pages();
    for (let step = 0; step < 3; step++) await source.once();
    notion.epoch++;
    await source.pass();
    expect(notion.reads.toSorted()).toEqual(ids().map((id) => id.slice(5)));
  });

  it("gives up for now when Notion loses its place over and over, and recovers", async () => {
    notion.pageSize = 1;
    for (const id of ["a", "b", "c"]) notion.page(id);
    later(HOUR);
    const source = pages();
    const search = notion.client.searchPages.bind(notion.client);
    notion.client.searchPages = async (cursor?: string) => {
      if (cursor) throw error(APIErrorCode.ValidationError, 400);
      return search();
    };
    await source.pass();
    notion.client.searchPages = search;
    await source.pass();
    expect(ids()).toEqual(["page-a", "page-b", "page-c"]);
  });

  it("spreads the daily reading of a large workspace over passes, without starving the oldest", async () => {
    for (let n = 0; n < 1_200; n++) notion.page(`p${n}`, { edited: START - n * HOUR });
    later(HOUR);
    const source = pages();
    await source.pass();
    later(DAY);
    const read: number[] = [];
    for (let pass = 0; pass < 4; pass++) {
      notion.reads = [];
      await source.pass();
      read.push(notion.reads.length);
      later(30 * MINUTE);
    }
    expect(read).toEqual([500, 500, 200, 0]);
  });

  it("reads a row as a page when nothing else reads it", async () => {
    notion.database("tasks");
    notion.page("t1", { parent: "tasksds" });
    notion.page("shared", { parent: "hiddends" });
    notion.database("hidden").gone = true;
    later(HOUR);
    const withDatabases = pages();
    await withDatabases.pass();
    // Shared without the database it is in.
    expect(ids()).toEqual(["page-shared"]);

    notion.sources.get("hiddends")!.gone = false;
    later(HOUR);
    await withDatabases.pass();
    expect(ids()).toEqual([]);

    let databasesAreRead = false;
    const alone = pages(null, () => databasesAreRead);
    await alone.pass();
    expect(ids()).toEqual(["page-shared", "page-t1"]);
    databasesAreRead = true;
    later(HOUR);
    await alone.pass();
    expect(ids()).toEqual([]);
  });

  it("does not write a page back that moved into a database while its file waited", async () => {
    notion.database("tasks");
    notion.page("x");
    later(HOUR);
    const source = pages(null, undefined, waitingFile("page-x", "x"));
    await source.pass();
    notion.pages.get("x")!.parent = "tasksds";
    later(HOUR);
    await source.pass();
    expect(ids()).toEqual([]);
  });

  it("starts the listing over when Notion has forgotten its place", async () => {
    notion.pageSize = 2;
    for (const id of ["a", "b", "c", "d", "e"]) notion.page(id);
    later(HOUR);
    const source = pages();
    await source.once();
    expect(ids()).toHaveLength(2);
    notion.epoch++;
    const end = await source.pass();
    expect(ids()).toHaveLength(5);
    expect(end.presentExternalIds?.toSorted()).toEqual(ids());
  });

  it("sends no snapshot of a listing Notion cut short, and looks up what it left out", async () => {
    notion.page("a");
    notion.page("b");
    notion.page("c");
    later(HOUR);
    const source = pages();
    await source.pass();
    const search = notion.client.searchPages.bind(notion.client);
    notion.client.searchPages = async () => {
      const all = await search();
      return { ...all, results: [], request_status: { type: "incomplete" } } as never;
    };
    notion.pages.get("b")!.trashed = true;
    later(2 * DAY);
    const result = await source.pass();
    expect(result.presentExternalIds).toBeUndefined();
    expect(result.issues).toEqual([expect.objectContaining({ code: "snapshot-withheld" })]);
    expect(ids()).toEqual(["page-a", "page-c"]);
    // It does not read everything again on every pass for want of a whole one.
    notion.reads = [];
    later(HOUR);
    await source.pass();
    expect(notion.reads).toEqual([]);
  });

  it("deletes the copies of database rows an earlier version stored as pages", async () => {
    notion.database("tasks");
    notion.page("row", { parent: "tasksds" });
    notion.page("a");
    stored.set("page-row", {} as DocumentInput);
    const source = pages({ retireRowCopies: true });
    await source.pass();
    expect(ids()).toEqual(["page-a"]);
    expect(source.state.cursor).not.toHaveProperty("retireRowCopies");
    expect((await source.pass()).deletedExternalIds).toEqual([]);
  });

  it("reads every page again once a day", async () => {
    notion.page("a");
    notion.page("b");
    later(HOUR);
    const source = pages();
    await source.pass();
    notion.reads = [];
    later(25 * HOUR);
    await source.pass();
    expect(notion.reads.toSorted()).toEqual(["a", "b"]);
  });

  it("reads each of many slow pages that came back once", async () => {
    for (let n = 0; n < 100; n++) notion.page(`p${n}`);
    later(HOUR);
    const source = pages();
    await source.pass();
    for (const page of notion.pages.values()) page.gone = true;
    later(HOUR);
    await source.pass();
    for (const page of notion.pages.values()) page.gone = false;
    later(HOUR);
    notion.reads = [];
    slow("getPageContent");
    expect(await steps(source, 10)).toBeLessThan(5);
    expect(notion.reads).toHaveLength(100);
  });

  it("gets past pages that came back and cannot be read", async () => {
    for (let n = 0; n < 5; n++) notion.page(`p${n}`);
    later(HOUR);
    const source = pages();
    await source.pass();
    for (const id of ["p0", "p1", "p2"]) notion.pages.get(id)!.gone = true;
    later(HOUR);
    await source.pass();
    for (const id of ["p0", "p1", "p2"]) {
      notion.pages.get(id)!.gone = false;
      notion.refuse(id, 500);
    }
    notion.page("older", { created: START - DAY, edited: START - DAY });
    const [first] = await days(1, source);
    expect(ids()).toContain("page-older");
    expect(first!.filter((id) => id === "p0").length).toBeLessThan(10);
  });

  it("asks once for a database that does not answer, whatever rows it has", async () => {
    notion.database("bad");
    for (let n = 0; n < 100; n++) notion.page(`r${n}`, { parent: "badds" });
    notion.page("plain", { edited: START - DAY });
    later(HOUR);
    let asked = 0;
    intercept("getDatabase", () => async () => {
      asked++;
      throw error(APIErrorCode.InternalServerError, 500);
    });
    await pages().pass();
    expect(asked).toBe(1);
    expect(ids()).toEqual(["page-plain"]);
  });

  it.each([
    ["one database that takes very long to fail", 1, "timeout", 8 * MINUTE],
    ["three databases that fail", 3, 500, 0],
    ["three databases that answer with an error", 3, 400, 0],
  ] as const)("gets past the rows of %s", async (_what, count, status, takes) => {
    for (let n = 0; n < count; n++) {
      notion.database(`bad${n}`);
      notion.page(`r${n}`, { parent: `bad${n}ds` });
    }
    notion.page("plain", { edited: START - DAY });
    later(HOUR);
    intercept("getDatabase", () => async () => {
      later(takes);
      if (status === "timeout") throw new RequestTimeoutError();
      const code = status === 500 ? APIErrorCode.InternalServerError : APIErrorCode.ValidationError;
      throw error(code, status);
    });
    const source = pages();
    for (let sync = 0; sync < 2; sync++) expect(await steps(source, 5)).toBeLessThan(5);
    expect(ids()).toEqual(["page-plain"]);
  });

  it("goes on past a page that always takes too long", async () => {
    notion.page("bad");
    notion.page("good", { edited: START - DAY });
    notion.refuse("bad", "timeout");
    later(HOUR);
    await pages().pass();
    expect(ids()).toEqual(["page-good"]);
  });

  it("recovers once the connection may read content again", async () => {
    notion.pageSize = 2;
    notion.database("tasks");
    notion.page("a");
    notion.page("b");
    notion.page("row", { parent: "tasksds", edited: START - DAY });
    notion.refuse("a", 403).refuse("b", 403);
    later(HOUR);
    const source = pages();
    for (let pass = 0; pass < 2; pass++) {
      await expect(source.pass()).rejects.toMatchObject({ kind: "permission" });
      later(HOUR);
    }
    notion.refusals.clear();
    for (let pass = 0; pass < 2; pass++) {
      await source.pass();
      later(HOUR);
    }
    expect(ids()).toEqual(["page-a", "page-b"]);
  });

  it("names a page again that answers once more though search still omits it", async () => {
    notion.page("a");
    notion.page("x");
    later(HOUR);
    const source = pages();
    await source.pass();
    Object.assign(notion.pages.get("x")!, { unlisted: true, gone: true });
    later(HOUR);
    await source.pass();
    notion.pages.get("x")!.gone = false;
    // The collector was off for a while.
    later(3 * DAY);
    for (let pass = 0; pass < 8; pass++) {
      later(6 * HOUR);
      const { presentExternalIds } = await source.pass();
      if (presentExternalIds) expect(presentExternalIds).toContain("page-x");
    }
    expect(source.state.cursor).not.toHaveProperty("missing");
  });

  it("deletes a page that stays away though no snapshot can be taken", async () => {
    notion.page("a");
    notion.page("lost");
    later(HOUR);
    const source = pages();
    await source.pass();
    intercept("searchPages", (search) => async (cursor?: string) => ({
      ...(await search.call(notion.client, cursor)),
      request_status: { type: "incomplete" },
    }));
    notion.pages.get("lost")!.gone = true;
    await days(6, source);
    expect(ids()).toEqual(["page-a", "page-lost"]);
    await days(2, source);
    expect(ids()).toEqual(["page-a"]);
  });

  it("keeps reading the rest daily while a page is missing or too old", async () => {
    notion.page("a");
    notion.page("lost");
    notion.page("old", { created: START - 400 * DAY, edited: START - 400 * DAY });
    later(HOUR);
    const before = pages();
    await before.pass();
    notion.pages.get("lost")!.gone = true;
    const dataCutoff = new Date(START - 30 * DAY).toISOString();
    const source = pages(before.state.cursor, undefined, undefined, { dataCutoff });
    expect(await days(4, source)).toEqual(Array.from({ length: 4 }, () => ["a"]));
  });
});

describe("databases", () => {
  it("stores a row's properties and what is written on its page", async () => {
    notion.database("tasks", { title: "Tasks" });
    notion.page("t1", {
      parent: "tasksds",
      title: "Book venue",
      body: "Ask for a discount",
      values: { Stage: select("Open") },
    });
    later(HOUR);
    await databases().pass();
    expect(stored.get("row-t1")).toMatchObject({ title: "Tasks > Book venue" });
    expect(stored.get("row-t1")?.content).toMatch(/\| Stage \| Open \|[^]*Ask for a discount/);
    expect(stored.get("row-t1")?.metadata.people).toEqual([
      expect.objectContaining({ role: "author", name: "Maya Reeves" }),
    ]);
  });

  it("writes only the rows that changed", async () => {
    notion.database("tasks");
    notion.page("t1", { parent: "tasksds" });
    notion.page("t2", { parent: "tasksds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.reads = [];
    later(30 * MINUTE);
    const quiet = await source.pass();
    expect(quiet.documents).toEqual([]);
    expect(notion.reads).toEqual([]);
    notion.edit("t2", { body: "new words" });
    later(30 * MINUTE);
    await source.pass();
    expect(notion.reads).toEqual(["t2"]);
    expect(stored.get("row-t2")?.content).toContain("new words");
  });

  it("deletes a trashed row from both places at once, and brings it back", async () => {
    notion.database("tasks");
    notion.page("t1", { parent: "tasksds" });
    notion.page("t2", { parent: "tasksds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.pages.get("t1")!.trashed = true;
    await source.pass();
    expect(ids()).toEqual(["db-tasks", "row-t2"]);
    expect(rowsOf("notion_tasks")).toEqual(["t2"]);
    notion.pages.get("t1")!.trashed = false;
    await source.pass();
    expect(ids()).toEqual(["db-tasks", "row-t1", "row-t2"]);
    expect(rowsOf("notion_tasks")).toEqual(["t1", "t2"]);
  });

  it("finds a new database on the next pass", async () => {
    notion.database("tasks");
    const source = databases();
    await source.pass();
    notion.database("projects");
    notion.page("p1", { parent: "projectsds" });
    later(MINUTE);
    await source.pass();
    expect(ids()).toEqual(["db-projects", "db-tasks", "row-p1"]);
  });

  it("deletes a database that goes to the trash with the page it is on, and brings it back", async () => {
    notion.page("home");
    notion.database("tasks", { parent: "home" });
    notion.database("projects");
    notion.page("t1", { parent: "tasksds" });
    notion.page("p1", { parent: "projectsds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.pages.get("home")!.trashed = true;
    later(30 * MINUTE);
    await source.pass();
    expect(ids()).toEqual(["db-projects", "row-p1"]);
    expect(rowsOf("notion_tasks")).toEqual([]);
    expect(source.state.cursor?.missingDatabaseIds).toEqual([]);

    notion.pages.get("home")!.trashed = false;
    later(30 * MINUTE);
    await source.pass();
    expect(ids()).toEqual(["db-projects", "db-tasks", "row-p1", "row-t1"]);
    expect(rowsOf("notion_tasks")).toEqual(["t1"]);
  });

  it("deletes the only database when it goes to the trash", async () => {
    notion.database("tasks");
    notion.page("t1", { parent: "tasksds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.sources.get("tasksds")!.trashed = true;
    await source.pass();
    expect(ids()).toEqual([]);
    expect(rowsOf("notion_tasks")).toEqual([]);
  });

  it("leaves a database that is no longer shared to the snapshots", async () => {
    notion.database("tasks");
    notion.database("projects");
    notion.page("t1", { parent: "tasksds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.sources.get("tasksds")!.gone = true;
    later(30 * MINUTE);
    const result = await source.pass();
    expect(ids()).toEqual(["db-projects", "db-tasks", "row-t1"]);
    expect(result.presentExternalIds).toEqual(["db-projects"]);
    // Nothing is read again for it, and the next snapshot waits its turn.
    later(30 * MINUTE);
    expect((await source.pass()).presentExternalIds).toBeUndefined();
    later(6 * HOUR);
    expect((await source.pass()).presentExternalIds).toEqual(["db-projects"]);
  });

  it("writes a formula that changed though nobody edited the row", async () => {
    const formula = (value: number) => ({
      Double: { id: "Double", type: "formula", formula: { type: "number", number: value } },
    });
    notion.database("tasks", {
      properties: { Name: { type: "title", title: {} }, Double: { type: "formula", formula: {} } },
    });
    notion.page("t1", { parent: "tasksds", values: formula(2) });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.pages.get("t1")!.values = formula(42);
    await source.pass();
    expect(stored.get("row-t1")?.content).toContain("| Double | 42 |");
    expect(tables.get("notion_tasks")?.get("t1")?.double).toBe("42");
  });

  it("does not read every row's page for a formula that never stands still", async () => {
    const clock = () => ({
      Age: {
        id: "Age",
        type: "formula",
        formula: { type: "string", string: String(Date.now()) },
      },
    });
    notion.database("tasks", {
      properties: { Name: { type: "title", title: {} }, Age: { type: "formula", formula: {} } },
    });
    for (let n = 0; n < 60; n++) notion.page(`t${n}`, { parent: "tasksds", values: clock() });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.reads = [];
    later(HOUR);
    for (const page of notion.pages.values()) page.values = clock();
    await source.pass();
    expect(notion.reads).toHaveLength(25);
    // The table has every value all the same.
    const now = String(Date.now());
    expect([...tables.get("notion_tasks")!.values()].every((row) => row.age === now)).toBe(true);
  });

  it("writes every row again when the database is renamed or gains a property", async () => {
    const tasks = notion.database("tasks", { title: "Tasks" });
    for (let n = 0; n < 40; n++) notion.page(`t${n}`, { parent: "tasksds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    tasks.title = "Errands";
    await source.pass();
    expect(stored.get("db-tasks")?.title).toBe("[Db] Errands");
    expect([...stored.values()].filter((d) => d.title.startsWith("Errands > "))).toHaveLength(40);

    notion.reads = [];
    tasks.properties = { ...tasks.properties, Stage: { type: "select", select: { options: [] } } };
    const result = await source.pass();
    expect(stored.get("db-tasks")?.content).toContain("| Stage | select |");
    // The new column reaches the table, and no page is read for it.
    expect([result.analytics ?? []].flat()[0]?.records).toHaveLength(40);
    expect(notion.reads).toEqual([]);
  });

  it("goes on where Notion stops a long listing", async () => {
    notion.queryLimit = 30;
    notion.pageSize = 20;
    notion.database("tasks");
    for (let n = 0; n < 75; n++) {
      notion.page(`t${n}`, { parent: "tasksds", created: START + Math.floor(n / 3) * MINUTE });
    }
    later(2 * HOUR);
    const source = databases();
    const first = await source.pass();
    expect(rowsOf("notion_tasks")).toHaveLength(75);
    expect(new Set(first.presentExternalIds).size).toBe(76);
    notion.pages.get("t70")!.trashed = true;
    await source.pass();
    expect(rowsOf("notion_tasks")).toHaveLength(74);
  });

  it("deletes nothing when it cannot get past the limit", async () => {
    notion.database("tasks");
    for (let n = 0; n < 50; n++) notion.page(`t${n}`, { parent: "tasksds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.queryLimit = 30;
    notion.lookups = [];
    later(DAY);
    const result = await source.pass();
    expect(result.presentExternalIds).toBeUndefined();
    expect(result.issues).toEqual([expect.objectContaining({ code: "snapshot-withheld" })]);
    expect(notion.lookups).toEqual([]);
    expect(rowsOf("notion_tasks")).toHaveLength(50);
  });

  it("asks a large database only for what was edited, and lists it once a day", async () => {
    lowerLimits();
    notion.database("tasks");
    for (let n = 0; n < LARGE; n++) {
      notion.page(`t${n}`, { parent: "tasksds", body: "", created: START - n * 1_000 });
    }
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.filters = [];
    const passEnded = Date.now();
    notion.edit("t5", { body: "edited" });
    notion.pages.get("t6")!.trashed = true;
    later(HOUR);
    await source.pass();
    expect(notion.filters).toEqual([new Date(passEnded - 2 * MINUTE).toISOString()]);
    expect(stored.get("row-t5")?.content).toContain("edited");
    expect(stored.has("row-t6")).toBe(true);
    later(DAY);
    await source.pass();
    expect(stored.has("row-t6")).toBe(false);
  });

  it("lists a database from the start when Notion has forgotten its place", async () => {
    notion.pageSize = 2;
    notion.database("tasks");
    for (const id of ["a", "b", "c", "d", "e"]) notion.page(id, { parent: "tasksds" });
    later(HOUR);
    const source = databases();
    while (!stored.has("row-a")) await source.once();
    notion.epoch++;
    const end = await source.pass();
    expect(rowsOf("notion_tasks")).toEqual(["a", "b", "c", "d", "e"]);
    expect(new Set(end.presentExternalIds)).toEqual(new Set(ids()));
  });

  it("gives each data source of one database its own table", async () => {
    notion.database("hub", { id: "first", title: "Tasks" });
    notion.database("hub", { id: "second", title: "Vendors" });
    notion.page("t1", { parent: "first" });
    notion.page("v1", { parent: "second" });
    later(HOUR);
    const source = databases();
    const first = await source.pass();
    expect(ids()).toEqual(["db-hub", "db-second", "row-t1", "row-v1"]);
    expect(rowsOf("notion_hub")).toEqual(["t1"]);
    expect(rowsOf("notion_second")).toEqual(["v1"]);
    expect(first.presentExternalIds?.toSorted()).toEqual(ids());
    notion.pages.get("v1")!.trashed = true;
    await source.pass();
    expect(rowsOf("notion_second")).toEqual([]);
    expect(rowsOf("notion_hub")).toEqual(["t1"]);
  });

  it("names related rows, rolled-up values and people", async () => {
    notion.database("projects");
    notion.database("tasks");
    notion.page("p1", { parent: "projectsds", title: "Alder" });
    notion.page("t1", {
      parent: "tasksds",
      values: {
        Project: { id: "Project", type: "relation", relation: [{ id: "p1" }] },
        Budget: {
          id: "Budget",
          type: "rollup",
          rollup: { type: "number", number: 1500, function: "sum" },
        },
        Owner: { id: "Owner", type: "people", people: [{ object: "user", id: "u1" }] },
      },
    });
    later(HOUR);
    await databases().pass();
    const row = stored.get("row-t1")!;
    expect(row.content).toContain("| Project | Alder |");
    expect(row.content).toContain("| Budget | 1500 |");
    expect(row.content).toContain("| Owner | Maya Reeves |");
    expect(row.metadata.extra?.links).toEqual(["row-p1"]);
  });

  it("shows a row's new name at once in the rows related to it", async () => {
    notion.database("projects");
    notion.database("tasks");
    notion.page("p1", { parent: "projectsds", title: "Alder" });
    notion.page("p2", { parent: "projectsds", title: "Birch" });
    const project = (id: string) => ({
      Project: { id: "Project", type: "relation", relation: [{ id }] },
    });
    notion.page("t1", { parent: "tasksds", values: project("p1") });
    notion.page("t2", { parent: "tasksds", values: project("p2") });
    // In the same database as the row it names, and in one listed before it.
    notion.page("p3", { parent: "projectsds", values: project("p1") });
    notion.database("first");
    notion.page("f1", { parent: "firstds", values: project("p1") });
    later(HOUR);
    const source = databases();
    await source.pass();
    await source.pass();
    notion.edit("p1", { title: "Maple" });
    notion.reads = [];
    for (let pass = 0; pass < 2; pass++) {
      later(HOUR);
      await source.pass();
    }
    for (const id of ["t1", "p3", "f1"]) {
      expect(stored.get(`row-${id}`)?.content).toContain("| Project | Maple |");
    }
    expect([...notion.reads].sort()).toEqual(["f1", "p1", "p3", "t1"]);
  });

  it("shows a row's new name in the related rows of a large database", async () => {
    lowerLimits();
    notion.database("projects");
    notion.page("p1", { parent: "projectsds", title: "Alder" });
    notion.database("tasks");
    for (let n = 0; n < LARGE; n++) {
      notion.page(`t${n}`, { parent: "tasksds", body: "", created: START - n * 1000 });
    }
    notion.pages.get("t5")!.values = {
      Project: { id: "Project", type: "relation", relation: [{ id: "p1" }] },
    };
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.edit("p1", { title: "Maple" });
    for (let pass = 0; pass < 2; pass++) {
      later(HOUR);
      await source.pass();
    }
    expect(stored.get("row-t5")?.content).toContain("| Project | Maple |");
  });

  it("clears the table of a trashed database whose rows it has no record of", async () => {
    notion.database("tasks");
    notion.database("new");
    notion.page("n1", { parent: "newds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    // As the migration leaves a database that is newer than the last rewalk.
    source.state.cursor!.rows!.notion_new = {};
    notion.sources.get("newds")!.trashed = true;
    const named: unknown[] = [];
    for (let pass = 0; pass < 12; pass++) {
      later(6 * HOUR);
      const { analytics } = await source.pass();
      for (const write of [analytics ?? []].flat()) {
        if (write.tableName === "notion_new" && write.presentKeys) named.push(write.presentKeys);
      }
    }
    expect(stored.has("db-new")).toBe(false);
    expect(named.length).toBeGreaterThanOrEqual(3);
    expect(named.flat()).toEqual([]);
  });

  it("asks for the values a listing cuts short", async () => {
    const people = (count: number) => ({
      id: "Owner",
      type: "people",
      people: Array.from({ length: count }, (_, n) => ({ id: `x${n}`, name: `Person ${n}` })),
    });
    notion.database("tasks");
    notion.page("t1", { parent: "tasksds", values: { Owner: people(25) } });
    notion.complete.set("t1", { Owner: people(40) });
    later(HOUR);
    await databases().pass();
    expect(stored.get("row-t1")?.content).toContain("Person 39");
  });

  it("goes on past rows Notion fails to serve, keeping their properties", async () => {
    notion.pageSize = 2;
    notion.database("tasks");
    notion.database("vendors");
    for (const id of ["a", "b", "c", "d"]) notion.page(id, { parent: "tasksds" });
    notion.page("v", { parent: "vendorsds" });
    notion.refuse("b", 400).refuse("c", 500);
    later(HOUR);
    const source = databases();
    await source.pass();
    expect(ids()).toEqual(["db-tasks", "db-vendors", "row-a", "row-d", "row-v"]);
    expect(rowsOf("notion_tasks")).toEqual(["a", "b", "c", "d"]);
    notion.refusals.clear();
    later(HOUR);
    await source.pass();
    expect(stored.get("row-b")?.content).toContain("b body");
  });

  it("recovers when its place in the rows expires again and again", async () => {
    notion.pageSize = 2;
    notion.database("tasks");
    for (let n = 0; n < 10; n++) {
      notion.page(`t${n}`, { parent: "tasksds", created: START + n * MINUTE });
    }
    later(HOUR);
    const source = databases();
    for (let run = 0; run < 12; run++) {
      // Each run gets a little way before the collector stops.
      for (let step = 0; step < 3; step++) if (!(await source.once()).hasMore) break;
      notion.epoch++;
      later(HOUR);
    }
    await source.pass();
    expect(rowsOf("notion_tasks")).toHaveLength(10);
    expect(notion.reads).toHaveLength(10);
  });

  it("recovers when its place in the list of databases expires", async () => {
    notion.pageSize = 2;
    for (let n = 0; n < 6; n++) notion.database(`d${n}`);
    const source = databases({
      phase: "discover",
      databases: [],
      currentDbIndex: 0,
      discoveryCursor: "99:2",
    });
    await source.pass();
    expect(ids()).toHaveLength(6);
  });

  for (const what of ["trashed", "unlisted"] as const) {
    it(`keeps each data source's identity when the first of a database is ${what}`, async () => {
      notion.database("hub", { id: "first", title: "Tasks" });
      notion.database("hub", { id: "second", title: "Vendors" });
      notion.page("t", { parent: "first" });
      notion.page("v", { parent: "second" });
      later(HOUR);
      const source = databases();
      await source.pass();
      const everything = ids();
      expect(everything).toEqual(["db-hub", "db-second", "row-t", "row-v"]);

      const search = notion.client.searchDatabases.bind(notion.client);
      if (what === "trashed") notion.sources.get("first")!.trashed = true;
      else {
        notion.client.searchDatabases = async (cursor?: string) => {
          const all = await search(cursor);
          return { ...all, results: all.results.filter(({ id }) => id !== "first") } as never;
        };
      }
      for (let pass = 0; pass < 3; pass++) {
        later(30 * MINUTE);
        await source.pass();
        expect(ids()).toEqual(what === "trashed" ? ["db-second", "row-v"] : everything);
        expect(rowsOf("notion_second")).toEqual(["v"]);
        expect(rowsOf("notion_hub")).toEqual(what === "trashed" ? [] : ["t"]);
      }
      notion.client.searchDatabases = search;
      notion.sources.get("first")!.trashed = false;
      later(30 * MINUTE);
      await source.pass();
      expect(ids()).toEqual(everything);
      expect(rowsOf("notion_hub")).toEqual(["t"]);
    });
  }

  it("settles a large deletion in one pass", async () => {
    notion.database("tasks");
    for (let n = 0; n < 2_000; n++) notion.page(`t${n}`, { parent: "tasksds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    for (let n = 0; n < 1_500; n++) notion.pages.get(`t${n}`)!.trashed = true;
    later(30 * MINUTE);
    await source.pass();
    expect(rowsOf("notion_tasks")).toHaveLength(500);
    expect(ids()).toHaveLength(501);
  });

  it("keeps the document of a row that left a large database before it was trashed", async () => {
    lowerLimits();
    notion.database("big");
    notion.database("small");
    for (let n = 0; n < LARGE; n++) {
      notion.page(`t${n}`, { parent: "bigds", body: "", created: START - n * 1_000 });
    }
    notion.page("x", { parent: "bigds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.pages.get("x")!.parent = "smallds";
    later(HOUR);
    await source.pass();
    notion.sources.get("bigds")!.trashed = true;
    later(HOUR);
    await source.pass();
    expect(ids()).toEqual(["db-small", "row-x"]);
  });

  it("lists a large database in full when a row moves into it or it gains a property", async () => {
    lowerLimits();
    notion.database("small");
    const big = notion.database("big");
    for (let n = 0; n < LARGE; n++) {
      notion.page(`t${n}`, { parent: "bigds", body: "", created: START - n * 1_000 });
    }
    notion.page("x", { parent: "smallds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.pages.get("x")!.parent = "bigds";
    later(HOUR);
    await source.pass();
    expect(rowsOf("notion_small")).toEqual([]);
    expect(rowsOf("notion_big")).toContain("x");
    expect(source.state.cursor).not.toHaveProperty("relist");

    big.title = "Renamed";
    later(HOUR);
    await source.pass();
    const titles = [...stored.values()].filter(({ title }) => title.startsWith("Renamed >"));
    expect(titles).toHaveLength(LARGE + 1);
  });

  it("brings the only database back whole after the trash, and reports nothing meanwhile", async () => {
    notion.database("tasks");
    notion.page("t1", { parent: "tasksds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    const everything = ids();
    notion.sources.get("tasksds")!.trashed = true;
    for (let pass = 0; pass < 2; pass++) {
      later(30 * MINUTE);
      expect((await source.pass()).issues ?? []).toEqual([]);
      expect(ids()).toEqual([]);
    }
    notion.sources.get("tasksds")!.trashed = false;
    later(30 * MINUTE);
    await source.pass();
    expect(ids()).toEqual(everything);
  });

  it("keeps a cursor of constant size, and sees the trash, while one database is not described", async () => {
    for (let n = 0; n < 5; n++) notion.database(`d${n}`);
    const search = notion.client.searchDatabases.bind(notion.client);
    notion.client.searchDatabases = async (cursor?: string) => {
      const all = await search(cursor);
      const partial = { object: "data_source", id: "partial" };
      return { ...all, results: [...all.results, partial] } as never;
    };
    const source = databases();
    await source.pass();
    const size = JSON.stringify(source.state.cursor).length;
    notion.sources.get("d2ds")!.trashed = true;
    for (let pass = 0; pass < 6; pass++) {
      later(30 * MINUTE);
      await source.pass();
    }
    expect(JSON.stringify(source.state.cursor).length).toBeLessThanOrEqual(size);
    expect(ids()).toEqual(["db-d0", "db-d1", "db-d3", "db-d4"]);
  });

  it("forgets a database that stays out of reach, and its extra snapshots with it", async () => {
    notion.database("lost");
    notion.database("tasks");
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.sources.get("lostds")!.gone = true;
    let snapshots = 0;
    for (let pass = 0; pass < 30 * 4; pass++) {
      later(6 * HOUR);
      if ((await source.pass()).presentExternalIds) snapshots++;
    }
    expect(source.state.cursor?.missingDatabaseIds).toEqual([]);
    expect(snapshots).toBeLessThan(60);
  });

  it("keeps all of a long property when the row is read again for a waiting file", async () => {
    const people = (count: number) => ({
      id: "Owner",
      type: "people",
      people: Array.from({ length: count }, (_, n) => ({ id: `x${n}`, name: `Person ${n}` })),
    });
    notion.database("tasks");
    notion.page("t1", { parent: "tasksds", values: { Owner: people(25) } });
    notion.complete.set("t1", { Owner: people(40) });
    later(HOUR);
    const source = databases(null, waitingFile("row-t1", "t1"));
    await source.pass();
    later(HOUR);
    await source.pass();
    expect(stored.get("row-t1")?.content).toContain("Person 39");
  });

  it("leaves the cursor it was given as it was", async () => {
    notion.pageSize = 1;
    notion.database("hub", { id: "first" });
    notion.database("hub", { id: "second" });
    const source = new NotionDatabasesSource(
      notion.client,
      SourceId("notion-databases:ws1"),
      providerId,
    );
    let { cursor } = await source.syncStructured(null);
    for (let step = 0; step < 4; step++) {
      const before = JSON.stringify(cursor);
      const next = await source.syncStructured(cursor);
      expect(JSON.stringify(cursor)).toBe(before);
      cursor = next.cursor;
    }
  });

  it("reads each of many slow rows once, though a formula never stands still", async () => {
    notion.database("tasks");
    notion.database("zz");
    for (let n = 0; n < 100; n++) notion.page(`t${n}`, { parent: "tasksds", created: START + n });
    notion.page("z", { parent: "zzds" });
    intercept("queryDatabase", (query) => (...args: Parameters<NotionClient["queryDatabase"]>) => {
      const date = { start: toMinute(Date.now()), end: null };
      for (const page of notion.pages.values()) {
        if (page.parent !== "tasksds") continue;
        page.values = { Now: { id: "Now", type: "formula", formula: { type: "date", date } } };
      }
      return query.apply(notion.client, args);
    });
    later(HOUR);
    slow("getPageContent");
    expect(await steps(databases(), 10)).toBeLessThan(10);
    expect(notion.reads).toHaveLength(101);
    expect(rowsOf("notion_tasks")).toHaveLength(100);
  });

  it("completes the long properties of many rows over several steps", async () => {
    notion.database("tasks");
    for (let n = 0; n < 100; n++) {
      notion.page(`t${n}`, { parent: "tasksds", values: manyPeople });
    }
    later(HOUR);
    slow("completeProperties");
    const source = databases();
    expect(await steps(source, 10)).toBeLessThan(10);
    expect(rowsOf("notion_tasks")).toHaveLength(100);
    // Everything that was listed over those steps is in the snapshot.
    expect(source.state.last?.presentExternalIds).toHaveLength(101);
  });

  it("gets past rows whose long properties cannot be completed", async () => {
    notion.database("tasks");
    notion.database("zz");
    for (let n = 0; n < 20; n++) {
      const values = n >= 3 && n <= 5 ? manyPeople : {};
      notion.page(`t${n}`, { parent: "tasksds", created: START + n, values });
    }
    notion.page("z", { parent: "zzds" });
    intercept("completeProperties", () => async () => {
      throw error(APIErrorCode.InternalServerError, 500);
    });
    later(HOUR);
    await days(1, databases());
    expect(ids()).toEqual(expect.arrayContaining(["row-t19", "row-z"]));
    expect(rowsOf("notion_tasks")).toHaveLength(20);
  });

  it("goes on past a row that always takes too long, and keeps its table up to date", async () => {
    notion.database("tasks");
    notion.page("bad", { parent: "tasksds", values: { Stage: select("Idea") } });
    notion.page("good", { parent: "tasksds" });
    notion.sources.get("tasksds")!.properties.Stage = { type: "select", select: { options: [] } };
    notion.refuse("bad", "timeout");
    later(HOUR);
    const source = databases();
    await days(1, source);
    expect(ids()).toEqual(["db-tasks", "row-good"]);
    notion.edit("bad", { values: { Stage: select("Done") } });
    later(30 * MINUTE);
    await source.pass();
    expect(tables.get("notion_tasks")?.get("bad")).toMatchObject({ stage: "Done" });
  });

  it("does not take a list of databases Notion cut short for all there are", async () => {
    notion.database("a");
    notion.database("b");
    later(HOUR);
    intercept("searchDatabases", (search) => async (cursor?: string) => {
      const all = await search.call(notion.client, cursor);
      return { ...all, results: all.results.slice(0, 1), request_status: { type: "incomplete" } };
    });
    const result = await databases().pass();
    expect(result.presentExternalIds).toBeUndefined();
    expect(result.issues).toEqual([expect.objectContaining({ code: "snapshot-withheld" })]);
  });

  it("keeps what was stored of a row that cannot be read where it moved", async () => {
    notion.database("one");
    notion.database("two");
    notion.page("x", { parent: "oneds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.pages.get("x")!.parent = "twods";
    notion.refuse("x", 500);
    later(HOUR);
    await source.pass();
    expect(stored.get("row-x")?.content).toContain("x body");
    expect(rowsOf("notion_two")).toEqual(["x"]);
  });

  it("deletes a database that stays away though no discovery is complete", async () => {
    notion.database("a");
    notion.database("lost");
    notion.page("t", { parent: "lostds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    intercept("searchDatabases", (search) => async (cursor?: string) => ({
      ...(await search.call(notion.client, cursor)),
      request_status: { type: "incomplete" },
    }));
    notion.sources.get("lostds")!.gone = true;
    notion.pages.get("t")!.gone = true;
    await days(6, source);
    expect(ids()).toEqual(["db-a", "db-lost", "row-t"]);
    await days(2, source);
    expect(ids()).toEqual(["db-a"]);
    expect(rowsOf("notion_lost")).toEqual([]);
  });

  it("does not delete a large database's row for one answer that it is not there", async () => {
    lowerLimits();
    notion.database("big");
    for (let n = 0; n < LARGE + 1; n++) {
      const created = START - n * 1000;
      notion.page(`t${n}`, { parent: "bigds", body: "", created, edited: START - DAY });
    }
    later(HOUR);
    const source = databases();
    await source.pass();
    later(DAY);
    await source.pass();
    let refused = 0;
    intercept("getPage", (getPage) => async (id: string) => {
      if (refused++ === 0) throw notFound();
      return getPage.call(notion.client, id);
    });
    for (let pass = 0; pass < 2; pass++) {
      later(HOUR);
      expect((await source.pass()).deletedExternalIds ?? []).toEqual([]);
    }
    expect(refused).toBeGreaterThan(0);
    expect(rowsOf("notion_big")).toHaveLength(LARGE + 1);
  });

  it("keeps reading the rest daily while one database is out of reach", async () => {
    notion.database("bad");
    notion.database("people");
    notion.database("good");
    notion.page("b", { parent: "badds" });
    notion.page("p", { parent: "peopleds", title: "Alder" });
    const project = { id: "Project", type: "relation", relation: [{ id: "p" }] };
    notion.page("g", { parent: "goodds", values: { Project: project } });
    later(HOUR);
    const source = databases();
    await source.pass();
    intercept("queryDatabase", (query) => (...args: Parameters<NotionClient["queryDatabase"]>) => {
      if (args[0] === "bad") throw error(APIErrorCode.RestrictedResource, 403);
      return query.apply(notion.client, args);
    });
    await days(2, source);
    notion.edit("p", { title: "Birch" });
    await days(2, source);
    expect(stored.get("row-g")?.content).toContain("Birch");
  });

  it("reads a large database's rows again within days, and a small one's daily", async () => {
    lowerLimits();
    notion.database("big");
    notion.database("small");
    const old = { body: "", edited: START - DAY };
    for (let n = 0; n < LARGE; n++) {
      notion.page(`t${n}`, { ...old, parent: "bigds", created: START - n * 1000 });
    }
    notion.page("s", { parent: "smallds" });
    later(HOUR);
    const source = databases();
    await source.pass();
    notion.reads = [];
    for (let pass = 0; pass < 36; pass++) {
      later(2 * HOUR);
      await source.pass();
    }
    const times = (id: string) => notion.reads.filter((read) => read === id).length;
    expect(times("s")).toBe(3);
    expect(new Set(notion.reads).size).toBe(LARGE + 1);
  });
});

describe("a page that shows others by title", () => {
  const body = (id: string) => stored.get(id)?.content;
  const both = () => {
    const holders = new Holders();
    const pageSource = pages(null, undefined, undefined, { holders });
    const databaseSource = databases(null, undefined, undefined, holders);
    return async () => {
      later(30 * MINUTE);
      await pageSource.pass();
      await databaseSource.pass();
    };
  };

  it.each([false, true])("follows a database on it (in a column: %s)", async (inColumn) => {
    notion.page("home", { body: "" });
    notion.page("other", { body: "" });
    notion.database("ledger", { parent: "home", inColumn });
    const pass = both();
    await pass();
    await pass();
    expect(body("page-home")).toContain("[child database: ledger]");

    notion.sources.get("ledgerds")!.title = "Accounts";
    await pass();
    await pass();
    expect(body("page-home")).toContain("[child database: Accounts]");

    notion.sources.get("ledgerds")!.parent = "other";
    await pass();
    await pass();
    expect(body("page-home")).not.toContain("Accounts");
    expect(body("page-other")).toContain("[child database: Accounts]");

    notion.database("late", { parent: "home", inColumn });
    await pass();
    await pass();
    expect(body("page-home")).toContain("[child database: late]");

    notion.sources.get("ledgerds")!.trashed = true;
    await pass();
    await pass();
    expect(body("page-other")).not.toContain("Accounts");
  });

  it.each([false, true])("follows a page on it (in a column: %s)", async (inColumn) => {
    notion.page("home", { body: "" });
    notion.page("other", { body: "" });
    notion.page("kid", { parent: "home", inColumn });
    notion.database("tasks");
    const pass = both();
    await pass();
    await pass();

    notion.edit("kid", { title: "Grown" });
    await pass();
    await pass();
    expect(body("page-home")).toContain("[child page: Grown]");

    notion.pages.get("kid")!.parent = "other";
    await pass();
    await pass();
    expect(body("page-home")).not.toContain("Grown");
    expect(body("page-other")).toContain("[child page: Grown]");

    Object.assign(notion.pages.get("kid")!, { parent: "tasksds", inColumn: false });
    await pass();
    await pass();
    expect(body("page-other")).not.toContain("Grown");
  });

  it.each([1, LARGE])("follows a page on a row, in a database of %i", async (size) => {
    lowerLimits();
    notion.database("tasks");
    for (let n = 0; n < size; n++) {
      notion.page(`t${n}`, { parent: "tasksds", body: "", created: START - n * 1000 });
    }
    notion.page("kid", { parent: "t0" });
    const pass = both();
    await pass();
    await pass();
    notion.edit("kid", { title: "Grown" });
    await pass();
    await pass();
    expect(body("row-t0")).toContain("[child page: Grown]");
  });

  it("is not forgotten by a sync that fails", async () => {
    notion.page("home", { body: "" });
    notion.database("ledger", { parent: "home" });
    const holders = new Holders();
    const pageSource = pages(null, undefined, undefined, { holders });
    const databaseSource = databases(null, undefined, undefined, holders);
    later(HOUR);
    await pageSource.pass();
    await databaseSource.pass();
    notion.sources.get("ledgerds")!.title = "Accounts";
    later(30 * MINUTE);
    await databaseSource.pass();
    const read = notion.client.getPageContent;
    notion.client.getPageContent = () => Promise.reject(error(APIErrorCode.RateLimited, 429));
    await expect(pageSource.pass()).rejects.toMatchObject({ kind: "rate-limit" });
    notion.client.getPageContent = read;
    await pageSource.pass();
    expect(body("page-home")).toContain("[child database: Accounts]");
  });
});

describe("both sources", () => {
  it("find a page that moved into a large database at the next pass", async () => {
    lowerLimits();
    notion.database("big");
    for (let n = 0; n < LARGE; n++) {
      notion.page(`t${n}`, { parent: "bigds", body: "", created: START - n * 1000 });
    }
    notion.page("x");
    later(HOUR);
    const movedIn = new Set<string>();
    const pageSource = pages(null, undefined, undefined, { movedIn });
    const databaseSource = databases(null, undefined, movedIn);
    await pageSource.pass();
    await databaseSource.pass();
    notion.pages.get("x")!.parent = "bigds";
    later(30 * MINUTE);
    await pageSource.pass();
    // A sync that fails on the way does not forget about it.
    const { client } = notion;
    const query = client.queryDatabase;
    client.queryDatabase = () => Promise.reject(error(APIErrorCode.RateLimited, 429));
    await expect(databaseSource.pass()).rejects.toMatchObject({ kind: "rate-limit" });
    client.queryDatabase = query;
    await databaseSource.pass();
    expect(stored.has("page-x")).toBe(false);
    expect(stored.has("row-x")).toBe(true);
    expect(movedIn.size).toBe(0);
  });

  it("hand a page over when it moves into a database, between databases and out again", async () => {
    notion.database("tasks");
    notion.database("projects");
    notion.page("x");
    later(HOUR);
    const pageSource = pages();
    const databaseSource = databases();
    const pass = async () => {
      later(30 * MINUTE);
      await pageSource.pass();
      await databaseSource.pass();
    };
    await pass();
    const fixed = ["db-projects", "db-tasks"];
    expect(ids()).toEqual([...fixed, "page-x"]);

    notion.pages.get("x")!.parent = "tasksds";
    await pass();
    expect(ids()).toEqual([...fixed, "row-x"]);
    expect(rowsOf("notion_tasks")).toEqual(["x"]);

    notion.pages.get("x")!.parent = "projectsds";
    await pass();
    expect(ids()).toEqual([...fixed, "row-x"]);
    expect(stored.get("row-x")?.partitionKey).toBe("projects");
    expect(rowsOf("notion_tasks")).toEqual([]);
    expect(rowsOf("notion_projects")).toEqual(["x"]);

    notion.pages.get("x")!.parent = undefined;
    await pass();
    expect(ids()).toEqual([...fixed, "page-x"]);
    expect(rowsOf("notion_projects")).toEqual([]);
  });

  it("make one call of a pass that finds nothing new", async () => {
    notion.pageSize = 2;
    for (let n = 0; n < 9; n++) notion.page(`p${n}`);
    for (const id of ["a", "b", "c"]) notion.database(id);
    later(HOUR);
    const pageSource = pages();
    const databaseSource = databases();
    await pageSource.pass();
    await databaseSource.pass();
    expect((await pageSource.once()).hasMore).toBe(false);
    expect((await databaseSource.once()).hasMore).toBe(false);
  });
});
