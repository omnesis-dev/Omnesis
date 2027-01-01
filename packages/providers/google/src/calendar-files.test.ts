// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  BrokerCredentialError,
  computeContentHash,
  resolveAttachmentConfig,
  type AttachmentExtractFn,
} from "@omnesis/core";
import {
  createCalendarSource,
  makeCalendarEvent,
  makeCalendarListEntry,
} from "./testing/mock-google.js";
import { googleCalendarStateSpec } from "./state.js";
import { UNREAD_FILES_GAP } from "./calendar-files.js";
import type { GoogleCalendarSource, CalendarSyncCursor } from "./calendar.js";
import type { SourcePictures, StructuredSyncResult, SyncCursor } from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";
import type { calendar_v3 } from "googleapis";

const DOC = "application/vnd.google-apps.document";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface FakeFile {
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime: string;
  trashed?: boolean;
  body: string | Uint8Array;
}

/** A failure as the googleapis client throws one. */
function apiError(status: number, reason?: string): Error {
  return Object.assign(new Error(`HTTP ${status}`), {
    code: status,
    ...(reason ? { errors: [{ reason }] } : {}),
  });
}

/** One account: its calendars as Google serves them, and the files in Drive. */
class FakeGoogle {
  now = Date.parse("2026-06-01T09:00:00.000Z");
  readonly events = new Map<string, calendar_v3.Schema$Event[]>([["work", []]]);
  /** What the next incremental listing of a calendar returns. */
  readonly changes = new Map<string, calendar_v3.Schema$Event[]>();
  readonly files = new Map<string, FakeFile>();
  readonly failures = new Map<string, Error>();
  /** Every request made, as `method id`. */
  readonly requests: string[] = [];
  listPageSize = 250;

  readonly calendar = {
    calendarList: {
      list: () =>
        Promise.resolve({
          data: { items: [...this.events.keys()].map((id) => makeCalendarListEntry(id)) },
        }),
    },
    events: {
      list: (params: calendar_v3.Params$Resource$Events$List) => {
        const id = params.calendarId!;
        this.requests.push(`events.list ${id}${params.syncToken ? " changes" : ""}`);
        this.fail(`list ${id}`);
        if (params.syncToken) {
          const items = this.changes.get(id) ?? [];
          this.changes.delete(id);
          return Promise.resolve({ data: { items, nextSyncToken: "tok" } });
        }
        const start = Number(params.pageToken ?? 0);
        const all = this.events.get(id) ?? [];
        const end = start + this.listPageSize;
        return Promise.resolve({
          data: {
            items: all.slice(start, end),
            ...(end < all.length ? { nextPageToken: String(end) } : { nextSyncToken: "tok" }),
          },
        });
      },
      get: ({ calendarId, eventId }: { calendarId: string; eventId: string }) => {
        this.requests.push(`events.get ${eventId}`);
        this.fail(`event ${eventId}`);
        const event = this.events.get(calendarId)?.find(({ id }) => id === eventId);
        return event ? Promise.resolve({ data: event }) : Promise.reject(apiError(404));
      },
      instances: ({ calendarId, eventId }: { calendarId: string; eventId: string }) => {
        this.requests.push(`events.instances ${eventId}`);
        const items = this.events
          .get(calendarId)!
          .filter((event) => event.recurringEventId === eventId);
        return Promise.resolve({ data: { items } });
      },
    },
  };

  readonly drive = {
    files: {
      get: (
        { fileId, alt }: { fileId: string; alt?: string },
        { signal }: { signal: AbortSignal },
      ) => {
        this.requests.push(`files.${alt === "media" ? "download" : "get"} ${fileId}`);
        signal.throwIfAborted();
        if (alt !== "media") this.fail("drive");
        this.fail(alt === "media" ? `download ${fileId}` : fileId);
        const file = this.files.get(fileId);
        if (!file) return Promise.reject(apiError(404, "notFound"));
        const { body, ...meta } = file;
        return Promise.resolve({ data: alt === "media" ? body : meta });
      },
      export: ({ fileId }: { fileId: string }) => {
        this.requests.push(`files.export ${fileId}`);
        this.fail(`download ${fileId}`);
        return Promise.resolve({ data: this.files.get(fileId)!.body });
      },
    },
  };

  private fail(what: string): void {
    const failure = this.failures.get(what);
    if (failure) throw failure;
  }

  addDoc(fileId: string, name: string, body: string): void {
    this.files.set(fileId, {
      name,
      mimeType: DOC,
      modifiedTime: "2026-05-01T08:00:00.000Z",
      body,
    });
  }

  /** The requests of one kind made since the last sync began. */
  take(kind: string): string[] {
    return this.requests.filter((request) => request.startsWith(kind));
  }
}

function attached(fileId: string, title = fileId): calendar_v3.Schema$EventAttachment {
  return {
    fileId,
    title,
    mimeType: DOC,
    fileUrl: `https://docs.google.com/document/d/${fileId}/edit`,
  };
}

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

const extractText: AttachmentExtractFn = (data) =>
  Promise.resolve({ text: new TextDecoder().decode(data), truncated: false });

describe("files attached to Google Calendar events", () => {
  let google: FakeGoogle;
  let corpus: Corpus;
  let extractAttachment: ReturnType<typeof vi.fn<AttachmentExtractFn>>;
  let cursor: SyncCursor | null;

  beforeEach(() => {
    google = new FakeGoogle();
    corpus = new Corpus();
    extractAttachment = vi.fn(extractText);
    cursor = null;
  });

  function source(
    options: {
      enabled?: boolean;
      maxSizeBytes?: number;
      extractor?: false;
      cutoff?: string;
      pictures?: SourcePictures;
    } = {},
  ): GoogleCalendarSource {
    return createCalendarSource(google.calendar, {
      dataCutoff: options.cutoff,
      files: {
        drive: google.drive,
        attachmentConfig: resolveAttachmentConfig(
          {
            extractAttachments: options.enabled,
            attachmentMaxSizeBytes: options.maxSizeBytes,
          },
          { defaultEnabled: true },
        ),
        ...(options.extractor === false ? {} : { extractAttachment }),
        pictures: options.pictures,
        now: () => google.now,
      },
    });
  }

  /** Run one sync to its last page, which is returned. */
  async function sync(
    from = source(),
    onPage?: (page: StructuredSyncResult) => void,
  ): Promise<StructuredSyncResult> {
    google.requests.length = 0;
    for (let pages = 0; pages < 100; pages++) {
      const page = await from.syncStructured(cursor);
      corpus.apply(page);
      // The host stores the cursor as JSON and decodes it before the next page.
      cursor = googleCalendarStateSpec.decode(JSON.parse(JSON.stringify(page.cursor)));
      expect(cursor).not.toBeNull();
      onPage?.(page);
      if (!page.hasMore) return page;
    }
    throw new Error("the sync never ended");
  }

  const state = (): CalendarSyncCursor => cursor as CalendarSyncCursor;

  function seed(...events: calendar_v3.Schema$Event[]): void {
    google.events.set("work", events);
  }

  test("an event names its files with their links, and each file's content is a document of it", async () => {
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    google.files.set("pdf-1", {
      name: "Plan.pdf",
      mimeType: "application/pdf",
      size: "12",
      modifiedTime: "2026-05-01T08:00:00.000Z",
      body: new TextEncoder().encode("Floor layout"),
    });
    seed(
      makeCalendarEvent("evt-1", {
        attachments: [attached("doc-1", "Agenda"), attached("pdf-1", "Plan.pdf")],
      }),
    );

    const pages: StructuredSyncResult[] = [];
    await sync(source(), (page) => pages.push(page));

    const event = corpus.event("evt-1");
    expect(event.content).toMatch(
      /---\n\*\*Attachments:\*\*\n- Agenda: https:\/\/docs\.google\.com\/document\/d\/doc-1\/edit\n- Plan\.pdf: https:\S+$/,
    );
    expect(corpus.files()).toEqual(["Review the launch checklist", "Floor layout"]);
    const child = [...corpus.documents.values()].find((doc) => doc.title === "Agenda")!;
    expect(child.externalId).toMatch(/^work:evt-1\/att\/[0-9a-f]{16}$/);
    expect(child.metadata.extra?.parentExternalId).toBe("work:evt-1");
    // The key that matches the file to the Drive source's document of it.
    expect(child.extractedContentHash).toBe(computeContentHash("Review the launch checklist"));
    expect(event.metadata.extra?.attachments).toEqual([
      expect.objectContaining({ filename: "Agenda", extracted: true }),
      expect.objectContaining({ filename: "Plan.pdf", extracted: true }),
    ]);

    // The event comes before its files are read, and only the last page
    // closes the occurrence snapshot.
    expect(pages[0]!.documents).toHaveLength(1);
    expect(pages[0]!.hasMore).toBe(true);
    expect(pages[0]!.analytics).not.toHaveProperty("presentIds");
    expect(pages.at(-1)!.analytics).toHaveProperty("presentIds", ["work:evt-1"]);
  });

  test("an event's text does not change with what its files came to", async () => {
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
    const contents = new Set<string>();
    await sync(source(), (page) => {
      for (const doc of page.documents ?? []) {
        if (doc.externalId === "work:evt-1") contents.add(doc.contentHash);
      }
    });
    expect(contents.size).toBe(1);
  });

  test("events without files, and every event when files are not read, stay as they were", async () => {
    const plain = makeCalendarEvent("evt-1", { description: "Bring the draft" });
    const withFile = makeCalendarEvent("evt-2", { attachments: [attached("doc-1")] });
    seed(plain, withFile);
    await sync(createCalendarSource(google.calendar));
    const before = new Map(corpus.documents);

    for (const options of [{ enabled: false }, { extractor: false as const }]) {
      cursor = null;
      await sync(source(options));
      expect(corpus.documents).toEqual(before);
      expect(state()).not.toHaveProperty("files");
    }
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    cursor = null;
    await sync();
    expect(corpus.event("evt-1")).toEqual(before.get("work:evt-1"));
    expect(corpus.event("evt-1").content).not.toContain("Attachments");
  });

  test("a series' file is read once, for one instance; the others name it", async () => {
    google.addDoc("doc-1", "Standing notes", "Decisions so far");
    seed(
      ...[1, 2, 3].map((day) =>
        makeCalendarEvent(`series_2026060${day}`, {
          recurringEventId: "series",
          attachments: [attached("doc-1", "Standing notes")],
        }),
      ),
    );
    await sync();
    expect(google.take("files.export")).toHaveLength(1);
    expect(corpus.files()).toEqual(["Decisions so far"]);
    for (const day of [1, 2, 3]) {
      expect(corpus.event(`series_2026060${day}`).content).toContain("- Standing notes: https://");
    }
  });

  test("an unchanged file is asked about once a week and not downloaded; a changed one is", async () => {
    google.addDoc("doc-1", "Agenda", "First draft");
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
    await sync();

    google.now += DAY;
    await sync();
    expect(google.take("files.")).toEqual([]);

    google.now += 7 * DAY;
    await sync();
    expect(google.take("files.")).toEqual(["files.get doc-1"]);

    google.files.set("doc-1", {
      ...google.files.get("doc-1")!,
      modifiedTime: "2026-06-09T08:00:00.000Z",
      body: "Second draft",
    });
    google.now += 7 * DAY;
    await sync();
    expect(corpus.files()).toEqual(["Second draft"]);
  });

  test("a file that fails keeps its event, and is read again after a pause", async () => {
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    google.failures.set("download doc-1", apiError(503));
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));

    const first = await sync();
    expect(corpus.files()).toEqual([]);
    expect(corpus.event("evt-1").metadata.extra?.attachments).toEqual([
      expect.objectContaining({ extracted: false, reason: "download-failed" }),
    ]);
    expect(first.issues).toEqual([]);
    expect(first.frontier?.gaps).toEqual([UNREAD_FILES_GAP]);

    google.failures.clear();
    await sync();
    expect(google.take("files.")).toEqual([]);

    google.now += HOUR;
    const last = await sync();
    expect(corpus.files()).toEqual(["Review the launch checklist"]);
    expect(last.frontier?.gaps).toBeUndefined();
  });

  test("an extractor that fails or throws does not fail the sync, and is tried again", async () => {
    google.files.set("pdf-1", {
      name: "Plan.pdf",
      mimeType: "application/pdf",
      size: "4",
      modifiedTime: "2026-05-01T08:00:00.000Z",
      body: new TextEncoder().encode("Plan"),
    });
    seed(makeCalendarEvent("evt-1", { attachments: [attached("pdf-1")] }));
    extractAttachment.mockResolvedValueOnce(null);
    await sync();
    expect(corpus.files()).toEqual([]);
    extractAttachment.mockRejectedValueOnce(new Error("the extractor stopped"));
    google.now += HOUR;
    await sync();
    expect(corpus.files()).toEqual([]);
    google.now += DAY;
    await sync();
    expect(corpus.files()).toEqual(["Plan"]);
  });

  test("a rate limit stops reading files for this sync and waits", async () => {
    for (const id of ["doc-1", "doc-2"]) google.addDoc(id, id, `Text of ${id}`);
    google.failures.set("doc-1", apiError(403, "userRateLimitExceeded"));
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1"), attached("doc-2")] }));
    await sync();
    expect(google.take("files.")).toEqual(["files.get doc-1"]);
    google.failures.clear();
    google.now += HOUR;
    await sync();
    expect(corpus.files().sort()).toEqual(["Text of doc-1", "Text of doc-2"]);
  });

  test.each([
    ["403", apiError(403, "insufficientFilePermissions")],
    ["404", apiError(404, "notFound")],
  ])("a file Drive answers %s for keeps its name and link, with no issue", async (_, failure) => {
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    google.failures.set("doc-1", failure);
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1", "Agenda")] }));
    const last = await sync();
    expect(last.issues).toEqual([]);
    expect(last.frontier?.gaps).toBeUndefined();
    expect(corpus.event("evt-1").content).toContain("- Agenda: https://docs.google.com/");
    expect(corpus.event("evt-1").metadata.extra?.attachments).toEqual([
      expect.objectContaining({ extracted: false, reason: "unavailable" }),
    ]);

    // Shared with the account later, it is read without the event changing.
    google.failures.clear();
    google.now += 7 * DAY;
    await sync();
    expect(corpus.files()).toEqual(["Review the launch checklist"]);
  });

  test("what was read of a file stays when access ends, and goes when the file is deleted", async () => {
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
    await sync();
    google.failures.set("doc-1", apiError(403, "insufficientFilePermissions"));
    google.now += 7 * DAY;
    await sync();
    expect(corpus.files()).toHaveLength(1);

    google.failures.clear();
    google.files.get("doc-1")!.trashed = true;
    google.now += 7 * DAY;
    await sync();
    expect(corpus.files()).toEqual([]);
    expect(corpus.event("evt-1").content).toContain("doc-1");
  });

  test.each([
    ["the Drive permission was not granted", apiError(403, "insufficientPermissions"), /again/],
    ["the Drive API is off", apiError(403, "accessNotConfigured"), /Enable the Google Drive API/],
    [
      "no Drive connection is linked",
      new BrokerCredentialError("unbound", "no Google Drive connection linked"),
      /credential broker/,
    ],
  ])("when %s, one issue says what to do and events still sync", async (_, failure, step) => {
    for (const id of ["doc-1", "doc-2"]) google.addDoc(id, id, `Text of ${id}`);
    google.failures.set("drive", failure);
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1"), attached("doc-2")] }));

    const first = await sync();
    expect(google.take("files.")).toHaveLength(1);
    expect(corpus.event("evt-1").content).toContain("- doc-1: https://");
    expect(first.issues).toEqual([
      expect.objectContaining({
        code: "calendar-drive-refused",
        severity: "info",
        count: 2,
        remediation: expect.objectContaining({ steps: [expect.stringMatching(step)] }),
      }),
    ]);

    // Drive is left alone for an hour, and the issue stays up meanwhile.
    const second = await sync();
    expect(google.take("files.")).toEqual([]);
    expect(second.issues).toHaveLength(1);

    google.failures.clear();
    google.now += HOUR;
    const third = await sync();
    expect(third.issues).toEqual([]);
    expect(corpus.files()).toHaveLength(2);
  });

  test("a file past the size limit is not kept, by its listed size or by its bytes", async () => {
    const pdf = { mimeType: "application/pdf", modifiedTime: "2026-05-01T08:00:00.000Z" };
    const body = new Uint8Array(200);
    google.files.set("big", { ...pdf, name: "Big.pdf", size: "200", body });
    google.files.set("grown", { ...pdf, name: "Grown.pdf", size: "50", body });
    seed(makeCalendarEvent("evt-1", { attachments: [attached("big"), attached("grown")] }));
    await sync(source({ maxSizeBytes: 100 }));
    expect(google.take("files.download")).toEqual(["files.download grown"]);
    expect(corpus.event("evt-1").metadata.extra?.attachments).toEqual([
      expect.objectContaining({ reason: "too-large" }),
      expect.objectContaining({ reason: "too-large" }),
    ]);
    expect(extractAttachment).not.toHaveBeenCalled();
  });

  test("an add-on's file and a file on another host are named and never fetched", async () => {
    seed(
      makeCalendarEvent("evt-1", {
        attachments: [
          { title: "Board", fileUrl: "https://boards.example.com/b/1" },
          { title: "Odd", fileId: "x1", fileUrl: "https://google.com.example.org/d/x1" },
          { title: "Script", fileId: "x2", fileUrl: "javascript:alert(1)" },
        ],
      }),
    );
    await sync();
    expect(google.take("files.")).toEqual([]);
    const { content, metadata } = corpus.event("evt-1");
    expect(content).toContain("- Board: https://boards.example.com/b/1");
    expect(content).not.toContain("javascript:");
    expect(metadata.extra?.attachments).toEqual(
      ["Board", "Odd", "Script"].map((filename) =>
        expect.objectContaining({ filename, reason: "reference-only" }),
      ),
    );
  });

  test("a picture without text is a document that says what it is", async () => {
    google.files.set("img-1", {
      name: "Venue.jpg",
      mimeType: "image/jpeg",
      size: "3",
      modifiedTime: "2026-05-01T08:00:00.000Z",
      body: new Uint8Array([1, 2, 3]),
    });
    seed(makeCalendarEvent("evt-1", { summary: "Site visit", attachments: [attached("img-1")] }));
    extractAttachment.mockResolvedValue({ text: "", truncated: false, noText: true });
    const consider = vi.fn(() => Promise.resolve(true));
    await sync(source({ pictures: { consider, isDescribed: () => false } }));

    const child = [...corpus.documents.values()].find(
      (doc) => doc.metadata.documentType === "attachment",
    )!;
    expect(consider).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: child.externalId, read: "no-text" }),
    );
    expect(child.content).toContain('Picture attached to "Site visit"');
    expect(child.metadata.contentState).toBe("description");
    google.now += 7 * DAY;
    await sync();
    expect(google.take("files.download")).toEqual([]);
  });

  test("two files with one name on an event are two documents", async () => {
    google.addDoc("doc-1", "Notes", "Morning session");
    google.addDoc("doc-2", "Notes", "Afternoon session");
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1"), attached("doc-2")] }));
    await sync();
    expect(corpus.files().sort()).toEqual(["Afternoon session", "Morning session"]);
  });

  describe("removal", () => {
    beforeEach(() => {
      google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    });

    test("a file taken off an event takes its document with it", async () => {
      seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
      await sync();
      const edited = makeCalendarEvent("evt-1", { updated: "2026-06-02T00:00:00Z" });
      seed(edited);
      google.changes.set("work", [edited]);
      await sync();
      expect(corpus.files()).toEqual([]);
      expect(corpus.event("evt-1").content).not.toContain("Attachments");
      expect(state().files).toBeUndefined();
    });

    test("a cancelled event takes its files' documents, and nothing of them is kept", async () => {
      seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
      await sync();
      seed();
      google.changes.set("work", [makeCalendarEvent("evt-1", { status: "cancelled" })]);
      await sync();
      expect(corpus.documents.size).toBe(0);
      expect(state().files).toBeUndefined();
    });

    test("when the instance carrying a series' file is cancelled, another takes the file", async () => {
      const instance = (day: number) =>
        makeCalendarEvent(`series_2026060${day}`, {
          recurringEventId: "series",
          attachments: [attached("doc-1")],
        });
      seed(instance(1), instance(2));
      await sync();
      expect(
        [...corpus.documents.keys()].some((id) => id.startsWith("work:series_20260601/")),
      ).toBe(true);
      seed(instance(2));
      google.changes.set("work", [{ ...instance(1), status: "cancelled" }]);
      await sync();
      expect(corpus.files()).toEqual(["Review the launch checklist"]);
      expect(
        [...corpus.documents.keys()].some((id) => id.startsWith("work:series_20260602/")),
      ).toBe(true);

      // The last one gone, so is the file.
      seed();
      google.changes.set("work", [{ ...instance(2), status: "cancelled" }]);
      await sync();
      expect(corpus.documents.size).toBe(0);
      expect(state().files).toBeUndefined();
    });

    test("a renamed file replaces its document", async () => {
      seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
      await sync();
      Object.assign(google.files.get("doc-1")!, {
        name: "Final agenda",
        modifiedTime: "2026-06-09T08:00:00.000Z",
      });
      google.now += 7 * DAY;
      await sync();
      expect(corpus.files()).toHaveLength(1);
      expect([...corpus.documents.values()].map((doc) => doc.title)).toContain("Final agenda");
    });
  });

  describe("events indexed before their files were read", () => {
    /** An account synced by a build that did not read files. */
    async function upgraded(): Promise<void> {
      await sync(createCalendarSource(google.calendar));
      google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    }

    test("are listed once more, for their files only, and keep their sync tokens", async () => {
      google.listPageSize = 2;
      seed(
        makeCalendarEvent("evt-1"),
        makeCalendarEvent("evt-2"),
        makeCalendarEvent("evt-3", { attachments: [attached("doc-1")] }),
      );
      await upgraded();
      const tokens = state().calendarSyncTokens;

      const written: string[] = [];
      await sync(source(), (page) => {
        written.push(...(page.documents ?? []).map((doc) => doc.externalId));
        expect(page.analytics).toBeUndefined();
      });
      expect(google.take("events.list")).toEqual([
        "events.list work changes",
        "events.list work",
        "events.list work",
      ]);
      expect(new Set(written.map((id) => id.split("/")[0]))).toEqual(new Set(["work:evt-3"]));
      expect(corpus.files()).toEqual(["Review the launch checklist"]);
      expect(state().calendarSyncTokens).toEqual(tokens);

      await sync();
      expect(google.take("events.list")).toEqual(["events.list work changes"]);
      expect(google.take("files.")).toEqual([]);
    });

    test("a sync token minted before occurrences were expanded is kept as it is", async () => {
      seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
      google.addDoc("doc-1", "Agenda", "Review the launch checklist");
      cursor = { calendarSyncTokens: { work: "old" }, occurrenceExpansion: false };
      const list = vi.spyOn(google.calendar.events, "list");
      const last = await sync();
      expect(corpus.files()).toEqual(["Review the launch checklist"]);
      for (const [params] of list.mock.calls) expect(params.singleEvents).toBeUndefined();
      expect(last.analytics).toBeUndefined();
      expect(state().occurrenceExpansion).toBe(false);
    });

    test("many files are spread over several syncs", async () => {
      seed(
        ...Array.from({ length: 70 }, (_, i) => {
          google.addDoc(`f-${i}`, `File ${i}`, `Text ${i}`);
          return makeCalendarEvent(`evt-${i}`, { attachments: [attached(`f-${i}`)] });
        }),
      );
      await sync(createCalendarSource(google.calendar));
      const first = await sync();
      expect(corpus.files()).toHaveLength(60);
      expect(first.frontier?.gaps).toEqual([UNREAD_FILES_GAP]);
      const second = await sync();
      expect(corpus.files()).toHaveLength(70);
      expect(second.frontier?.gaps).toBeUndefined();
    });

    test("a listing Google cannot serve does not stop new events, and goes on later", async () => {
      seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
      await upgraded();
      const list = google.calendar.events.list;
      google.calendar.events.list = (params) =>
        params.syncToken ? list(params) : Promise.reject(apiError(503));
      const last = await sync();
      expect(last.hasMore).toBe(false);
      expect(state().pendingCalendars).toBeUndefined();
      google.calendar.events.list = list;
      await sync();
      expect(corpus.files()).toEqual(["Review the launch checklist"]);
    });

    test("turning files off and on again finds what was attached meanwhile", async () => {
      seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
      await upgraded();
      await sync();
      google.addDoc("doc-2", "Minutes", "What was said");
      const added = makeCalendarEvent("evt-2", { attachments: [attached("doc-2")] });
      seed(...google.events.get("work")!, added);
      google.changes.set("work", [added]);
      await sync(source({ enabled: false }));
      expect(corpus.files()).toHaveLength(1);
      await sync();
      expect(corpus.files().sort()).toEqual(["Review the launch checklist", "What was said"]);
    });
  });

  test("a build that does not read files finishes a cycle left in the middle of them", async () => {
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
    const page = await source().syncStructured(null);
    cursor = page.cursor;
    expect(state().pendingCalendars).toEqual([]);
    const last = await sync(createCalendarSource(google.calendar));
    expect(last.hasMore).toBe(false);
    expect(last.analytics).toHaveProperty("presentIds", ["work:evt-1"]);
    expect(state().calendarSyncTokens).toEqual({ work: "tok" });
  });

  test("the files of events out of the window are forgotten when the window moves on", async () => {
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
    await sync();
    expect(Object.keys(state().files!)).toEqual(["work:evt-1:doc-1"]);
    seed();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * DAY });
    try {
      await sync();
    } finally {
      vi.useRealTimers();
    }
    expect(state().files).toBeUndefined();
    // Events are never deleted for having left the window, nor are their files.
    expect(corpus.files()).toHaveLength(1);
  });

  test("a stop while files are read ends the page", async () => {
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    seed(makeCalendarEvent("evt-1", { attachments: [attached("doc-1")] }));
    const first = await source().syncStructured(null);
    const stop = new Error("stopped");
    await expect(
      source().syncStructured(first.cursor, { signal: AbortSignal.abort(stop) }),
    ).rejects.toThrow("stopped");
  });

  test("events before the cutoff are left out of the listing for files", async () => {
    const at = (day: string) => ({ dateTime: `${day}T10:00:00Z` });
    const old = makeCalendarEvent("evt-old", {
      start: at("2025-01-10"),
      end: at("2025-01-10"),
      attachments: [attached("doc-1")],
    });
    google.addDoc("doc-1", "Agenda", "Review the launch checklist");
    seed(old);
    const cutoff = "2026-01-01T00:00:00.000Z";
    await sync(createCalendarSource(google.calendar, { dataCutoff: cutoff }));
    await sync(source({ cutoff }));
    expect(corpus.documents.size).toBe(0);
  });
});
