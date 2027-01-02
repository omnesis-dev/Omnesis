// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Both sources against a workspace that changes the way Notion's does: putting
 * a page in the trash, taking it out or moving it leaves its edit time alone,
 * an edit time names only the minute, and a listing says nothing of what it
 * leaves out.
 */

import { APIErrorCode, APIResponseError } from "@notionhq/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { NotionDatabasesSource } from "./databases.js";
import { NotionPagesSource } from "./pages.js";
import { skipQuietSteps } from "./quiet-steps.js";
import type { DocumentInput } from "@omnesis/types";
import type { StructuredSyncResult, SyncResult } from "@omnesis/source-sdk";
import type { NotionClient } from "./client.js";
import type { NotionDatabasesCursor, NotionPagesCursor, UserMap } from "./types.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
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
          ? { type: "page_id", page_id: page.parent }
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
      return { markdown: page.body, links: [], mentionedUserIds: [], files: [], complete: true };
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
/** What a gateway would hold after the passes so far. */
let stored: Map<string, DocumentInput>;
let tables: Map<string, Map<string, Record<string, unknown>>>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  notion = new Workspace();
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
const pages = (initial: NotionPagesCursor | null = null) => {
  const source = new NotionPagesSource(
    notion.client,
    SourceId("notion-pages:ws1"),
    providerId,
    undefined,
    users,
  );
  return runner<NotionPagesCursor, SyncResult>((cursor) => source.sync(cursor), initial);
};
const databases = (initial: NotionDatabasesCursor | null = null) => {
  const source = new NotionDatabasesSource(
    notion.client,
    SourceId("notion-databases:ws1"),
    providerId,
    undefined,
    users,
  );
  return runner<NotionDatabasesCursor, StructuredSyncResult>(
    (cursor) => source.syncStructured(cursor),
    initial,
  );
};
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
    expect(notion.lookups).toEqual(["lost"]);

    // It is shared again.
    notion.pages.get("lost")!.gone = false;
    stored.delete("page-lost");
    await source.pass();
    expect(ids()).toEqual(["page-a", "page-lost"]);
    expect(source.state.cursor).not.toHaveProperty("missing");

    notion.pages.get("lost")!.gone = true;
    await source.pass();
    later(8 * DAY);
    await source.pass();
    expect(Object.keys(source.state.cursor!.known!)).toEqual(["a"]);
  });

  it("looks up a limited number of absent pages in a pass and the rest in the next", async () => {
    for (let n = 0; n < 250; n++) notion.page(`p${n}`, { parent: "top" });
    notion.page("top");
    later(HOUR);
    const source = pages();
    await source.pass();
    notion.pages.get("top")!.trashed = true;
    await source.pass();
    expect(ids()).toHaveLength(51);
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

  it("concludes nothing from a listing Notion cut short", async () => {
    notion.page("a");
    notion.page("b");
    later(HOUR);
    const source = pages();
    await source.pass();
    const search = notion.client.searchPages.bind(notion.client);
    notion.client.searchPages = async () => {
      const all = await search();
      return { ...all, results: [], request_status: { type: "incomplete" } } as never;
    };
    notion.lookups = [];
    later(2 * DAY);
    const result = await source.pass();
    expect(result.presentExternalIds).toBeUndefined();
    expect(result.issues).toEqual([expect.objectContaining({ code: "snapshot-withheld" })]);
    expect(notion.lookups).toEqual([]);
    expect(Object.keys(source.state.cursor!.known!).sort()).toEqual(["a", "b"]);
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
    notion.database("tasks");
    for (let n = 0; n < 2_001; n++) notion.page(`t${n}`, { parent: "tasksds", body: "" });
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
});

describe("both sources", () => {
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
