// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, describe, expect, test, vi } from "vitest";
import { resolveAttachmentConfig, type AttachmentExtractFn } from "@omnesis/core";
import { SyncError, type DocumentInput } from "@omnesis/types";
import { AuthError, type GraphRequestOptions } from "./graph-client.js";
import { UNREAD_FILES_GAP } from "./outlook-calendar-files.js";
import { OutlookCalendarSource } from "./outlook-calendar.js";
import { outlookCalendarStateSpec } from "./state.js";
import type {
  CalendarGraphClientLike,
  GraphEvent,
  OutlookCalendarCursor,
} from "./outlook-calendar-types.js";
import type { SourcePictures, StructuredSyncResult, SyncCursor } from "@omnesis/source-sdk";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FILE = "#microsoft.graph.fileAttachment";
const REFERENCE = "#microsoft.graph.referenceAttachment";

interface FakeAttachment {
  "@odata.type": string;
  id: string;
  name: string;
  contentType: string;
  size: number;
  isInline?: boolean;
  sourceUrl?: string;
  body?: string;
}

const fileOf = (
  id: string,
  name: string,
  body: string,
  more: Partial<FakeAttachment> = {},
): FakeAttachment => ({
  "@odata.type": FILE,
  id,
  name,
  contentType: "application/pdf",
  size: body.length,
  body,
  ...more,
});

const notFound = (): Error => new Error("Graph API error: 404 Not Found");

/** One account: its calendars as Graph serves them, with what is attached to each event. */
class FakeGraph implements CalendarGraphClientLike {
  now = Date.parse("2026-06-01T09:00:00.000Z");
  readonly calendars = new Map<string, GraphEvent[]>([["work", []]]);
  /** Events only `/events/{id}` serves: series masters out of the window. */
  readonly masters = new Map<string, GraphEvent>();
  /** What the next delta of a calendar returns. */
  readonly changes = new Map<string, GraphEvent[]>();
  readonly attachments = new Map<string, FakeAttachment[]>();
  readonly failures = new Map<string, Error>();
  /** Calendars that only their own route reaches. */
  readonly shared = new Set<string>();
  /** Every request made, as `method id`. */
  readonly requests: string[] = [];
  onBytes?: () => void;

  async get<T>(
    path: string,
    _params?: Record<string, string>,
    _headers?: Record<string, string>,
    options: GraphRequestOptions = {},
  ): Promise<T> {
    options.signal?.throwIfAborted();
    return this.answer(path) as T;
  }

  async getBytes(
    path: string,
    maxBytes: number,
    options: GraphRequestOptions = {},
  ): Promise<Uint8Array | null> {
    const { eventId, attachmentId } = this.locate(path);
    this.requests.push(`bytes ${attachmentId}`);
    expect(path.endsWith("/$value")).toBe(true);
    expect(options.timeoutMs).toBeGreaterThan(0);
    this.onBytes?.();
    options.signal?.throwIfAborted();
    this.fail(`bytes ${attachmentId}`);
    const body = this.attachments.get(eventId)?.find(({ id }) => id === attachmentId)?.body;
    if (body === undefined) throw notFound();
    const bytes = new TextEncoder().encode(body);
    return bytes.byteLength > maxBytes ? null : bytes;
  }

  take(kind: string): string[] {
    return this.requests.filter((request) => request.startsWith(kind));
  }

  private answer(path: string): unknown {
    if (path.startsWith("/me/calendars?")) {
      return { value: [...this.calendars.keys()].map((id) => ({ id, name: id })) };
    }
    const delta = /^(?:\/me\/calendars\/([^/]+)\/calendarView\/delta|delta:(.+))$/.exec(path);
    if (delta) {
      const id = (delta[1] ?? delta[2])!;
      this.requests.push(`${delta[1] ? "list" : "changes"} ${id}`);
      const value = delta[1] ? this.calendars.get(id)! : (this.changes.get(id) ?? []);
      this.changes.delete(id);
      return { value, "@odata.deltaLink": `delta:${id}` };
    }
    const { eventId, attachmentId, list } = this.locate(path);
    if (list) {
      this.requests.push(`names ${eventId}`);
      this.fail(`names ${eventId}`);
      return {
        value: (this.attachments.get(eventId) ?? []).map(
          ({ body: _body, sourceUrl: _url, ...listed }) => listed,
        ),
      };
    }
    if (attachmentId) {
      return this.attachments.get(eventId)!.find(({ id }) => id === attachmentId);
    }
    this.requests.push(`event ${eventId}`);
    this.fail(`event ${eventId}`);
    const event =
      this.masters.get(eventId) ??
      [...this.calendars.values()].flat().find(({ id }) => id === eventId);
    if (!event) throw notFound();
    return event;
  }

  private locate(path: string): { eventId: string; attachmentId?: string; list: boolean } {
    const match =
      /^\/me\/(?:calendars\/([^/]+)\/)?events\/([^/?]+)(\/attachments)?(?:\/([^/?]+))?/.exec(path)!;
    const [, calendarId, eventId, attachments, attachmentId] = match;
    const held = [...this.calendars].find(([, events]) => events.some(({ id }) => id === eventId));
    if (!calendarId && held && this.shared.has(held[0])) throw notFound();
    return {
      eventId: eventId!,
      attachmentId,
      list: attachments !== undefined && attachmentId === undefined,
    };
  }

  private fail(what: string): void {
    const failure = this.failures.get(what);
    if (failure) throw failure;
  }
}

function makeEvent(id: string, overrides: Partial<GraphEvent> = {}): GraphEvent {
  return {
    id,
    subject: `Event ${id}`,
    body: { contentType: "text", content: "Bring the draft" },
    start: { dateTime: "2026-06-02T10:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-06-02T11:00:00.0000000", timeZone: "UTC" },
    type: "singleInstance",
    organizer: { emailAddress: { name: "Maya Reeves", address: "maya@example.com" } },
    attendees: [],
    createdDateTime: "2026-05-01T00:00:00Z",
    lastModifiedDateTime: "2026-05-02T00:00:00Z",
    hasAttachments: false,
    ...overrides,
  };
}

const occurrence = (day: number, more: Partial<GraphEvent> = {}): GraphEvent => ({
  id: `occ-${day}`,
  type: "occurrence",
  seriesMasterId: "series",
  start: { dateTime: `2026-06-0${day}T10:00:00.0000000`, timeZone: "UTC" },
  end: { dateTime: `2026-06-0${day}T11:00:00.0000000`, timeZone: "UTC" },
  ...more,
});

/** What the gateway would hold after every page so far. */
class Corpus {
  readonly documents = new Map<string, DocumentInput>();

  apply(page: StructuredSyncResult): void {
    for (const id of page.deletedExternalIds ?? []) {
      for (const held of [...this.documents.keys()]) {
        if (held === id || held.startsWith(`${id}/att/`)) this.documents.delete(held);
      }
    }
    for (const doc of page.documents ?? []) this.documents.set(doc.externalId, doc);
    if (page.presentExternalIds) {
      const present = new Set(page.presentExternalIds);
      for (const id of [...this.documents.keys()]) if (!present.has(id)) this.documents.delete(id);
    }
    for (const claim of page.presentClaims ?? []) {
      const present = new Set(claim.ids);
      for (const [id, doc] of [...this.documents]) {
        if (doc.partitionKey === claim.partition && !present.has(id)) this.documents.delete(id);
      }
    }
  }

  files(): string[] {
    return [...this.documents.values()]
      .filter((doc) => doc.metadata.documentType === "attachment")
      .map((doc) => doc.content);
  }

  event(id: string): DocumentInput {
    return this.documents.get(`work:${id}`)!;
  }
}

describe("files attached to Outlook events", () => {
  let graph: FakeGraph;
  let corpus: Corpus;
  let extractAttachment: ReturnType<typeof vi.fn<AttachmentExtractFn>>;
  let cursor: SyncCursor | null;

  beforeEach(() => {
    graph = new FakeGraph();
    corpus = new Corpus();
    extractAttachment = vi.fn<AttachmentExtractFn>((data) =>
      Promise.resolve({ text: new TextDecoder().decode(data), truncated: false }),
    );
    cursor = null;
  });

  function source(
    options: {
      enabled?: boolean;
      maxSizeBytes?: number;
      extractor?: false;
      pictures?: SourcePictures;
    } = {},
  ): OutlookCalendarSource {
    return new OutlookCalendarSource(
      async () => "token",
      "outlook-calendar:user@example.com",
      "microsoft:user@example.com",
      undefined,
      {
        graph,
        attachmentConfig: resolveAttachmentConfig(
          { extractAttachments: options.enabled, attachmentMaxSizeBytes: options.maxSizeBytes },
          { defaultEnabled: true },
        ),
        ...(options.extractor === false ? {} : { extractAttachment }),
        pictures: options.pictures,
        now: () => graph.now,
      },
    );
  }

  /** Run one sync to its last page, which is returned. */
  async function sync(
    from = source(),
    onPage?: (page: StructuredSyncResult) => void,
  ): Promise<StructuredSyncResult> {
    graph.requests.length = 0;
    for (let pages = 0; pages < 100; pages++) {
      const page = await from.syncStructured(cursor);
      corpus.apply(page);
      // The host stores the cursor as JSON and decodes it before the next page.
      cursor = outlookCalendarStateSpec.decode(JSON.parse(JSON.stringify(page.cursor)));
      expect(cursor).not.toBeNull();
      onPage?.(page);
      if (!page.hasMore) return page;
    }
    throw new Error("the sync never ended");
  }

  const state = (): OutlookCalendarCursor => cursor as OutlookCalendarCursor;

  function seed(...events: GraphEvent[]): void {
    graph.calendars.set("work", events);
  }

  function attach(eventId: string, ...files: FakeAttachment[]): void {
    graph.attachments.set(eventId, files);
  }

  /** A weekly series whose master is outside the window, as a standing meeting's is. */
  function seedSeries(...days: number[]): void {
    graph.masters.set(
      "series",
      makeEvent("series", { type: "seriesMaster", hasAttachments: true }),
    );
    attach("series", fileOf("a1", "Notes.pdf", "Decisions so far"));
    seed(...days.map((day) => occurrence(day)));
  }

  test("an event names its files, and each file's content is a document of it", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach(
      "evt-1",
      fileOf("a1", "Agenda.pdf", "Launch checklist"),
      fileOf("a2", "Plan.pdf", "Plan"),
    );

    const pages: StructuredSyncResult[] = [];
    const last = await sync(source(), (page) => pages.push(page));

    expect(corpus.event("evt-1").content).toContain(
      "**Attachments:** Agenda.pdf (PDF, 16B), Plan.pdf (PDF, 4B)",
    );
    expect(corpus.files()).toEqual(["Launch checklist", "Plan"]);
    const child = [...corpus.documents.values()].find((doc) => doc.content === "Plan")!;
    expect(child.externalId).toMatch(/^work:evt-1\/att\/[0-9a-f]{16}$/);
    expect(child.partitionKey).toBe("work");
    // The event comes before its files are read, with the text it keeps.
    const versions = pages.flatMap((page) => page.documents ?? []);
    const texts = versions.filter(({ externalId }) => externalId === "work:evt-1");
    expect(new Set(texts.map(({ contentHash }) => contentHash)).size).toBe(1);
    // The snapshot vouches for the documents of files, and for event rows alone.
    expect(last.presentExternalIds).toContain(child.externalId);
    expect(last.analytics).toHaveProperty("presentIds", ["work:evt-1"]);
  });

  test("events without files, and every event when files are not read, stay as they were", async () => {
    seed(makeEvent("evt-1"), makeEvent("evt-2", { hasAttachments: true }));
    attach("evt-2", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    for (const options of [{ enabled: false }, { extractor: false as const }]) {
      cursor = null;
      await sync(source(options));
      expect(corpus.event("evt-2").content).not.toContain("Attachments");
      expect(corpus.event("evt-2").metadata.extra).not.toHaveProperty("attachments");
      expect(graph.take("names")).toEqual([]);
      expect(state()).not.toHaveProperty("attachments");
      expect(state()).not.toHaveProperty("filesListed");
    }
    const before = corpus.event("evt-1");
    cursor = null;
    await sync();
    expect(corpus.event("evt-1")).toEqual(before);
    expect(graph.take("names")).toEqual(["names evt-2"]);
  });

  test("a series' file is read once, for one occurrence; the others name it", async () => {
    seedSeries(2, 3, 4);
    await sync();
    expect(graph.take("names")).toEqual(["names series"]);
    expect(graph.take("bytes")).toEqual(["bytes a1"]);
    expect(corpus.files()).toEqual(["Decisions so far"]);
    for (const day of [2, 3, 4]) {
      expect(corpus.event(`occ-${day}`).content).toContain("**Attachments:** Notes.pdf");
    }
  });

  test("an occurrence reads the same whether listed or read on its own", async () => {
    seedSeries(2);
    const listed: DocumentInput[] = [];
    await sync(source(), (page) =>
      listed.push(
        ...(page.documents ?? []).filter(({ externalId }) => externalId === "work:occ-2"),
      ),
    );
    expect(listed).toHaveLength(2);
    const [first, second] = listed.map(({ metadata, ...doc }) => ({
      ...doc,
      extra: { ...metadata.extra, attachments: undefined },
    }));
    expect(second).toEqual(first);
  });

  test("when the occurrence holding the file goes, another one takes it over", async () => {
    seedSeries(2, 3);
    await sync();
    expect([...corpus.documents.keys()].some((id) => id.startsWith("work:occ-2/att/"))).toBe(true);
    graph.calendars.get("work")!.shift();
    graph.changes.set("work", [{ id: "occ-2", "@removed": { reason: "deleted" } }]);
    await sync();
    expect(corpus.documents.has("work:occ-2")).toBe(false);
    expect(corpus.files()).toEqual(["Decisions so far"]);
    expect([...corpus.documents.keys()].some((id) => id.startsWith("work:occ-3/att/"))).toBe(true);
  });

  test("an edited occurrence reads only the files its series does not have", async () => {
    seedSeries(2);
    graph.calendars
      .get("work")!
      .push(occurrence(3, { type: "exception", hasAttachments: true, subject: "Moved" }));
    attach(
      "occ-3",
      fileOf("b1", "Notes.pdf", "Decisions so far"),
      fileOf("b2", "Extra.pdf", "Only this week"),
    );
    await sync();
    expect(graph.take("bytes").sort()).toEqual(["bytes a1", "bytes b2"]);
    expect(corpus.files().sort()).toEqual(["Decisions so far", "Only this week"]);
    expect(corpus.event("occ-3").content).toContain("Notes.pdf (PDF, 16B), Extra.pdf");
  });

  test("nothing is asked for again while an event is unchanged", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    await sync();
    await sync();
    expect(graph.requests).toEqual(["changes work"]);
    // A full enumeration asks for neither names nor bytes, and deletes nothing.
    cursor = { ...state(), calendarLinks: {} };
    await sync();
    expect(graph.requests).toEqual(["list work"]);
    expect(corpus.files()).toEqual(["Launch checklist"]);
  });

  test("an edit reads the files added and takes back the ones removed", async () => {
    const event = makeEvent("evt-1", { hasAttachments: true });
    seed(event);
    attach(
      "evt-1",
      fileOf("a1", "Agenda.pdf", "Launch checklist"),
      fileOf("a2", "Plan.pdf", "Plan"),
    );
    await sync();

    const edited = { ...event, lastModifiedDateTime: "2026-06-01T10:00:00Z" };
    seed(edited);
    attach("evt-1", fileOf("a2-again", "Plan.pdf", "Plan"), fileOf("a3", "Map.pdf", "Way in"));
    graph.changes.set("work", [edited]);
    await sync();
    expect(graph.take("bytes")).toEqual(["bytes a3"]);
    expect(corpus.files().sort()).toEqual(["Plan", "Way in"]);

    const bare = { ...edited, hasAttachments: false, lastModifiedDateTime: "2026-06-01T11:00:00Z" };
    seed(bare);
    graph.changes.set("work", [bare]);
    await sync();
    expect(corpus.files()).toEqual([]);
    expect(corpus.event("evt-1").content).not.toContain("Attachments");
    expect(state()).not.toHaveProperty("attachments");
  });

  test("a series that lost a file loses its document though no occurrence is sent", async () => {
    seedSeries(2, 3);
    await sync();
    const master = {
      ...graph.masters.get("series")!,
      lastModifiedDateTime: "2026-06-01T10:00:00Z",
    };
    graph.masters.set("series", master);
    attach("series", fileOf("a9", "Budget.pdf", "Numbers"));
    graph.changes.set("work", [master]);
    await sync();
    expect(corpus.files()).toEqual(["Numbers"]);
    expect(corpus.event("occ-2").content).toContain("Budget.pdf");
  });

  test("a cancelled event takes the documents of its files with it", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    await sync();
    graph.changes.set("work", [makeEvent("evt-1", { isCancelled: true })]);
    await sync();
    expect(corpus.documents.size).toBe(0);
    expect(state()).not.toHaveProperty("attachments");
  });

  test("files with one name, size and type each keep a document", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "Scan.pdf", "Front"), fileOf("a2", "Scan.pdf", "Verso"));
    await sync();
    expect(corpus.files()).toEqual(["Front", "Verso"]);
  });

  test("events indexed before their files were read get them from one full listing", async () => {
    seed(makeEvent("evt-1"), makeEvent("evt-2", { hasAttachments: true }));
    attach("evt-2", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    await sync(source({ extractor: false }));
    const { windowStart } = state();

    await sync();
    expect(graph.take("list")).toEqual(["list work"]);
    expect(corpus.files()).toEqual(["Launch checklist"]);
    expect(state().windowStart).toBe(windowStart);
    await sync();
    expect(graph.take("list")).toEqual([]);
  });

  test("a sync reads a bounded number of files and the next goes on", async () => {
    const events = Array.from({ length: 70 }, (_, i) =>
      makeEvent(`evt-${i}`, { hasAttachments: true }),
    );
    seed(...events);
    for (const { id } of events) attach(id, fileOf(`a-${id}`, `${id}.pdf`, `Text of ${id}`));
    const sizes: number[] = [];
    const first = await sync(source(), (page) => sizes.push(page.documents?.length ?? 0));
    expect(corpus.files()).toHaveLength(60);
    expect(Math.max(...sizes.slice(1))).toBe(20);
    expect(first.frontier?.gaps).toEqual([UNREAD_FILES_GAP]);
    const second = await sync();
    expect(corpus.files()).toHaveLength(70);
    expect(second.frontier?.gaps).toBeUndefined();
  });

  test("a build that does not know the recorded files ends the cycle they were being read in", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    const first = await source().syncStructured(null);
    const { attachments, filesListed, filesRead, ...known } = first.cursor as OutlookCalendarCursor;
    expect(attachments).toBeDefined();
    expect(filesListed).toBe(true);
    expect(filesRead).toBeUndefined();
    const page = await source({ extractor: false }).syncStructured(known);
    expect(page.hasMore).toBe(false);
    expect(page.presentExternalIds).toEqual(["work:evt-1"]);
  });

  test("turning the reading of files off deletes none of their documents", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    await sync();
    cursor = { ...state(), calendarLinks: {} };
    await sync(source({ enabled: false }));
    expect(graph.take("list")).toEqual(["list work"]);
    expect(corpus.files()).toEqual(["Launch checklist"]);
  });

  test("a busy Graph ends the reading for this sync, and it goes on after the pause asked for", async () => {
    seed(
      makeEvent("evt-1", { hasAttachments: true }),
      makeEvent("evt-2", { hasAttachments: true }),
    );
    attach("evt-1", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    attach("evt-2", fileOf("a2", "Plan.pdf", "Plan"));
    graph.failures.set(
      "bytes a1",
      new SyncError("transient", "Too many requests", { retryAfterMs: 2 * HOUR }),
    );
    const first = await sync();
    expect(graph.take("bytes")).toEqual(["bytes a1"]);
    expect(corpus.event("evt-1").content).toContain("Agenda.pdf");
    expect(first.frontier?.gaps).toEqual([UNREAD_FILES_GAP]);

    graph.failures.clear();
    graph.now += HOUR;
    await sync();
    expect(corpus.files()).toEqual(["Plan"]);
    graph.now += HOUR;
    await sync();
    expect(corpus.files().sort()).toEqual(["Launch checklist", "Plan"]);
  });

  test("a file Graph refuses keeps its name, leaves the others alone and is tried again", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach(
      "evt-1",
      fileOf("a1", "Agenda.pdf", "Launch checklist"),
      fileOf("a2", "Plan.pdf", "Plan"),
    );
    graph.failures.set("bytes a1", new Error("Graph API error: 403 Forbidden"));
    const last = await sync();
    expect(last.issues).toEqual([]);
    expect(corpus.files()).toEqual(["Plan"]);
    expect(corpus.event("evt-1").metadata.extra?.attachments).toEqual([
      expect.objectContaining({ extracted: false, reason: "unavailable" }),
      expect.objectContaining({ extracted: true }),
    ]);
    graph.failures.clear();
    await sync();
    expect(graph.take("bytes")).toEqual([]);
    graph.now += DAY;
    await sync();
    expect(graph.take("bytes")).toEqual(["bytes a1"]);
    expect(corpus.files().sort()).toEqual(["Launch checklist", "Plan"]);
  });

  test("an extractor that fails or throws does not fail the sync, and is tried again", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    extractAttachment.mockResolvedValueOnce(null);
    await sync();
    extractAttachment.mockRejectedValueOnce(new Error("the extractor stopped"));
    graph.now += HOUR;
    await sync();
    expect(corpus.files()).toEqual([]);
    graph.now += DAY;
    await sync();
    expect(corpus.files()).toEqual(["Launch checklist"]);
  });

  test("names that cannot be listed keep the event, and are asked for again once", async () => {
    seedSeries(2, 3, 4);
    graph.failures.set("names series", new SyncError("transient", "no answer"));
    const first = await sync();
    expect(graph.take("names")).toEqual(["names series"]);
    expect(corpus.documents.size).toBe(3);
    expect(first.frontier?.gaps).toEqual([UNREAD_FILES_GAP]);
    graph.failures.clear();
    graph.now += HOUR;
    await sync();
    expect(corpus.files()).toEqual(["Decisions so far"]);
  });

  test("once Graph is busy, no other event's names are asked for in this sync", async () => {
    const events = [1, 2, 3].map((n) => makeEvent(`evt-${n}`, { hasAttachments: true }));
    seed(...events);
    for (const { id } of events) attach(id, fileOf(`a-${id}`, `${id}.pdf`, `Text of ${id}`));
    graph.failures.set("names evt-1", new SyncError("transient", "no answer"));
    await sync();
    expect(graph.take("names")).toEqual(["names evt-1"]);
    graph.failures.clear();
    await sync();
    expect(corpus.files()).toEqual(["Text of evt-2", "Text of evt-3"]);
    graph.now += HOUR;
    await sync();
    expect(corpus.files()).toHaveLength(3);
  });

  test("a file over the limit is named, and read once the limit allows it", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    await sync(source({ maxSizeBytes: 8 }));
    expect(graph.take("bytes")).toEqual([]);
    expect(corpus.event("evt-1").content).toContain("Agenda.pdf");
    cursor = { ...state(), calendarLinks: {} };
    await sync();
    expect(corpus.files()).toEqual(["Launch checklist"]);
  });

  test("a signature image is left out, and a linked file is named with its link", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach(
      "evt-1",
      fileOf("a1", "logo.png", "px", { contentType: "image/png", isInline: true }),
      {
        "@odata.type": REFERENCE,
        id: "a2",
        name: "Budget",
        contentType: "application/octet-stream",
        size: 0,
        sourceUrl: "https://onedrive.live.com/?id=ITEM",
      },
      {
        "@odata.type": "#microsoft.graph.itemAttachment",
        id: "a3",
        name: "Other event",
        contentType: "",
        size: 1,
      },
    );
    await sync();
    expect(graph.take("bytes")).toEqual([]);
    expect(corpus.event("evt-1").content).not.toMatch(/logo|Other event/);
    expect(corpus.event("evt-1").metadata.extra?.attachments).toEqual([
      expect.objectContaining({
        filename: "Budget",
        reason: "reference-only",
        url: "https://onedrive.live.com/?id=ITEM",
      }),
    ]);
  });

  test("a picture without text has a document and is offered for its small copy", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "venue.png", "x".repeat(100_000), { contentType: "image/png" }));
    extractAttachment.mockResolvedValue({ text: "", truncated: false });
    const consider = vi.fn(() => Promise.resolve(true));
    await sync(source({ pictures: { consider, isDescribed: () => false } }));
    expect(consider).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: expect.stringMatching(/^work:evt-1\/att\//) }),
    );
  });

  test("an event on a calendar shared in from another mailbox is reached through it", async () => {
    graph.shared.add("work");
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    await sync();
    expect(corpus.files()).toEqual(["Launch checklist"]);
  });

  test("a dead sign-in and an abort stop the sync", async () => {
    seed(makeEvent("evt-1", { hasAttachments: true }));
    attach("evt-1", fileOf("a1", "Agenda.pdf", "Launch checklist"));
    graph.failures.set("bytes a1", new AuthError("expired"));
    await expect(sync()).rejects.toMatchObject({ kind: "auth" });

    graph.failures.clear();
    const controller = new AbortController();
    graph.onBytes = () => controller.abort();
    await expect(
      source().syncStructured(cursor, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
