// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
import { GoogleContactsSource } from "./contacts.js";
import { GMAIL_MAX_DRAFTS } from "./constants.js";
import {
  createCalendarSource,
  createDriveSource,
  createGmailSource,
  createMockCalendar,
  createMockDrive,
  createMockGmail,
  makeCalendarListEntry,
  makeDriveChange,
  makeDriveFile,
  makeGmailMessage,
} from "./testing/mock-google.js";
import googleProvider from "./index.js";

const NOW = new Date("2026-03-01T10:00:00.000Z");
const EARLIER = "2026-02-28T22:00:00.000Z";
const EARLIER_STILL = "2026-02-28T21:00:00.000Z";

afterEach(() => {
  vi.useRealTimers();
});

test("every Google source declares that it can vouch", () => {
  expect(googleProvider.sources.map((source) => [source.id, source.frontier])).toEqual([
    ["gmail", { vouches: true }],
    ["google-calendar", { vouches: true }],
    ["google-drive", { vouches: true }],
    ["google-contacts", { vouches: true }],
  ]);
});

describe("Gmail", () => {
  const incremental = { phase: "incremental" as const, historyId: "h-1" };

  test("a history read to its end vouches from its first page, new mail or none", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const gmail = createMockGmail();
    gmail.users.history.list = vi
      .fn()
      .mockResolvedValueOnce({ data: { history: [], nextPageToken: "p-2", historyId: "h-2" } })
      .mockResolvedValueOnce({ data: { history: [], historyId: "h-2" } });
    const source = createGmailSource(gmail);

    const first = await source.sync(incremental);
    expect(first.hasMore).toBe(true);
    expect(first.frontier).toBeUndefined();

    vi.setSystemTime(NOW.getTime() + 60_000);
    const last = await source.sync(first.cursor);
    expect(last.hasMore).toBe(false);
    expect(last.frontier).toEqual({
      cycleStartedAt: NOW.toISOString(),
      vouchedThrough: "read-start",
    });
  });

  test("a history resumed with no recorded start moves no date and no watermark", async () => {
    const gmail = createMockGmail();
    gmail.users.history.list = vi
      .fn()
      .mockResolvedValueOnce({ data: { history: [], nextPageToken: "p-3", historyId: "h-2" } })
      .mockResolvedValueOnce({ data: { history: [], historyId: "h-2" } });
    const source = createGmailSource(gmail);
    const middle = await source.sync({
      ...incremental,
      historyPageToken: "p-2",
      lastSyncAt: EARLIER,
    });
    const last = await source.sync(middle.cursor);
    expect(last.hasMore).toBe(false);
    expect(last.frontier).toEqual({ upstreamRead: false });
    expect(last.cursor.lastSyncAt).toBe(EARLIER);
  });

  test("the first walk of the mailbox vouches for nothing", async () => {
    const gmail = createMockGmail();
    gmail.users.messages.get = vi.fn((params: { id: string }) =>
      Promise.resolve({ data: makeGmailMessage(params.id) }),
    );
    gmail.users.messages.list = vi.fn(() => Promise.resolve({ data: { messages: [{ id: "a" }] } }));
    const source = createGmailSource(gmail);
    let page = await source.sync(null);
    expect(page.frontier?.vouchedThrough).toBeUndefined();
    while (page.hasMore) {
      page = await source.sync(page.cursor);
      expect(page.frontier?.vouchedThrough).toBeUndefined();
    }
  });

  test("a sync paused with history left to read is not a finished read", async () => {
    const gmail = createMockGmail();
    gmail.users.history.list = vi.fn(() =>
      Promise.resolve({ data: { history: [], nextPageToken: "more", historyId: "h-2" } }),
    );
    let clock = NOW.getTime();
    const now = vi.spyOn(Date, "now").mockImplementation(() => (clock += 20 * 60_000));
    try {
      const page = await createGmailSource(gmail).sync(incremental);
      expect(page.hasMore).toBe(false);
      expect(page.frontier).toEqual({ upstreamRead: false });
    } finally {
      now.mockRestore();
    }
  });

  test("drafts that could not be listed are named as unread", async () => {
    const gmail = createMockGmail();
    gmail.users.drafts.list = vi.fn(() =>
      Promise.reject(Object.assign(new Error("Backend error"), { code: 500 })),
    );
    const page = await createGmailSource(gmail).sync(incremental);
    expect(page.hasMore).toBe(false);
    expect(page.frontier?.gaps).toEqual(["Drafts"]);
  });

  const draftsRefused = Object.assign(new Error("Forbidden"), { code: 403 });

  test("drafts the account never gave access to are outside the claim", async () => {
    const gmail = createMockGmail();
    gmail.users.drafts.list = vi.fn(() => Promise.reject(draftsRefused));
    const page = await createGmailSource(gmail).sync(incremental);
    expect(page.frontier?.gaps).toBeUndefined();
    expect(page.frontier?.vouchedThrough).toBe("read-start");
  });

  test("losing access to drafts that were indexed is a gap", async () => {
    const gmail = createMockGmail();
    gmail.users.drafts.list = vi.fn(() => Promise.reject(draftsRefused));
    const page = await createGmailSource(gmail).sync({ ...incremental, drafts: { "r-1": "m-1" } });
    expect(page.frontier?.gaps).toEqual(["Drafts"]);
  });

  test("a draft Gmail fails to serve is a gap; one with nothing readable in it is not", async () => {
    const gmail = createMockGmail();
    gmail.users.drafts.list = vi.fn(() =>
      Promise.resolve({ data: { drafts: [{ id: "r-1", message: { id: "m-1" } }] } }),
    );
    gmail.users.drafts.get = vi.fn(() =>
      Promise.reject(Object.assign(new Error("Backend error"), { code: 500 })),
    );
    const failed = await createGmailSource(gmail).sync(incremental);
    expect(failed.frontier?.gaps).toEqual(["Drafts"]);

    gmail.users.drafts.get = vi.fn(() => Promise.resolve({ data: {} }));
    const malformed = await createGmailSource(gmail).sync(incremental);
    expect(malformed.frontier?.gaps).toBeUndefined();
  });

  test("more drafts than the limit do not block the claim", async () => {
    const gmail = createMockGmail();
    const drafts = Array.from({ length: GMAIL_MAX_DRAFTS }, (_, i) => ({
      id: `r-${i}`,
      message: { id: `m-${i}` },
    }));
    gmail.users.drafts.list = vi.fn(() =>
      Promise.resolve({ data: { drafts, nextPageToken: "more" } }),
    );
    const page = await createGmailSource(gmail).sync(incremental);
    expect(page.frontier?.gaps).toBeUndefined();
  });
});

describe("Drive", () => {
  test("vouches on the page that ends the change log, not before it", async () => {
    const drive = createMockDrive();
    drive.changes.list = vi
      .fn()
      .mockResolvedValueOnce({ data: { changes: [], nextPageToken: "t-2" } })
      .mockResolvedValueOnce({ data: { changes: [], newStartPageToken: "t-3" } });
    const source = createDriveSource(drive);
    const first = await source.sync({ phase: "incremental", startPageToken: "t-1" });
    expect(first.hasMore).toBe(true);
    expect(first.frontier).toBeUndefined();
    const last = await source.sync(first.cursor);
    expect(last.hasMore).toBe(false);
    expect(last.frontier).toEqual({
      cycleStartedAt: expect.any(String),
      vouchedThrough: "read-start",
    });
  });

  test("the first listing of every file vouches for nothing", async () => {
    const page = await createDriveSource(createMockDrive()).sync(null);
    expect(page.frontier).toEqual({ cycleStartedAt: expect.any(String) });
  });

  test("a listing finished by another run or device keeps the start and the gaps it had", async () => {
    const source = createDriveSource(createMockDrive());
    const cycle = { startedAt: EARLIER, gaps: ["Files that could not be read"] };
    const changes = await source.sync({ phase: "incremental", startPageToken: "t-1", cycle });
    expect(changes.frontier).toMatchObject({ cycleStartedAt: EARLIER, gaps: cycle.gaps });
    expect(changes.cursor.cycle).toBeUndefined();

    const walk = { phase: "bootstrap", startPageToken: "t-1", pageToken: "p-2" };
    expect((await source.sync({ ...walk, cycle: { startedAt: EARLIER } })).frontier).toEqual({
      cycleStartedAt: EARLIER,
    });
    expect((await source.sync(walk)).frontier).toEqual({ upstreamRead: false });
  });

  test("a changed file that cannot be read is a gap in the cycle that met it", async () => {
    const drive = createMockDrive();
    drive.files.export = vi.fn(() => Promise.reject(new Error("Export failed")));
    drive.changes.list = vi
      .fn()
      .mockResolvedValueOnce({
        data: { changes: [makeDriveChange("file-1")], nextPageToken: "t-2" },
      })
      .mockResolvedValue({ data: { changes: [], newStartPageToken: "t-3" } });
    const source = createDriveSource(drive);
    const first = await source.sync({ phase: "incremental", startPageToken: "t-1" });
    const last = await source.sync(first.cursor);
    expect(last.frontier?.gaps).toEqual(["Files that could not be read"]);
    const next = await source.sync(last.cursor);
    expect(next.frontier?.gaps).toBeUndefined();
  });

  test("a file of a type Drive does not give text for is no gap", async () => {
    const drive = createMockDrive();
    drive.changes.list = vi.fn(() =>
      Promise.resolve({
        data: {
          changes: [
            makeDriveChange("film", {
              file: makeDriveFile({ id: "film", name: "film.mp4", mimeType: "video/mp4" }),
            }),
          ],
          newStartPageToken: "t-2",
        },
      }),
    );
    const page = await createDriveSource(drive).sync({
      phase: "incremental",
      startPageToken: "t-1",
    });
    expect(page.documents).toEqual([]);
    expect(page.frontier?.gaps).toBeUndefined();
  });
});

describe("Contacts", () => {
  function contacts(list: ReturnType<typeof vi.fn>): GoogleContactsSource {
    const source = new GoogleContactsSource({} as never, "u@example.com");
    Object.defineProperty(source, "people", { value: { people: { connections: { list } } } });
    return source;
  }

  test("the first listing vouches for nothing and the changes after it do", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: { connections: [], nextSyncToken: "s-1" } })
      .mockResolvedValueOnce({ data: { connections: [], nextPageToken: "p-2" } })
      .mockResolvedValueOnce({ data: { connections: [], nextSyncToken: "s-2" } });
    const source = contacts(list);
    const full = await source.sync(null);
    expect(full.frontier).toEqual({ cycleStartedAt: NOW.toISOString() });
    const first = await source.sync(full.cursor);
    expect(first.hasMore).toBe(true);
    expect(first.frontier).toBeUndefined();
    vi.setSystemTime(NOW.getTime() + 60_000);
    const last = await source.sync(first.cursor);
    // Google documents that a write takes minutes to reach a sync request.
    expect(last.frontier).toEqual({
      cycleStartedAt: NOW.toISOString(),
      vouchedThrough: "2026-03-01T09:45:00.000Z",
    });
  });

  test("changes resumed with no recorded start move no date", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: { connections: [], nextSyncToken: "s-1" } })
      .mockResolvedValueOnce({ data: { connections: [], nextSyncToken: "s-2" } });
    const source = contacts(list);
    const full = await source.sync(null);
    const resumed = await source.sync({ ...full.cursor, pageToken: "p-2" });
    expect(resumed.frontier).toEqual({ upstreamRead: false });
  });
});

describe("Calendar", () => {
  const twoCalendars = () => {
    const calendar = createMockCalendar();
    calendar.calendarList.list = vi.fn(() =>
      Promise.resolve({
        data: { items: [makeCalendarListEntry("cal-1"), makeCalendarListEntry("cal-2")] },
      }),
    );
    return calendar;
  };
  const cursor = {
    calendarSyncTokens: { "cal-1": "a", "cal-2": "b" },
    occurrenceExpansion: true as const,
    lastCycleStartedAt: EARLIER,
  };

  test("vouches through the cycle before, once every calendar was followed to its end", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const calendar = twoCalendars();
    calendar.events.list = vi.fn(() =>
      Promise.resolve({ data: { items: [], nextSyncToken: "next" } }),
    );
    const source = createCalendarSource(calendar);
    const first = await source.syncStructured(cursor);
    expect(first.hasMore).toBe(true);
    expect(first.frontier).toBeUndefined();
    const last = await source.syncStructured(first.cursor);
    expect(last.hasMore).toBe(false);
    expect(last.frontier).toEqual({
      cycleStartedAt: NOW.toISOString(),
      vouchedThrough: EARLIER,
    });
    expect(last.cursor.lastCycleStartedAt).toBe(NOW.toISOString());
  });

  test("a cycle finished by another device keeps its start and its gaps", async () => {
    const calendar = twoCalendars();
    calendar.events.list = vi.fn(() =>
      Promise.resolve({ data: { items: [], nextSyncToken: "next" } }),
    );
    const source = createCalendarSource(calendar);
    const midway = {
      ...cursor,
      lastCycleStartedAt: EARLIER_STILL,
      pendingCalendars: ["cal-2"],
    };
    const cycle = { startedAt: EARLIER, gaps: ["Team rota"] };
    expect((await source.sync({ ...midway, cycle })).frontier).toEqual({
      cycleStartedAt: EARLIER,
      vouchedThrough: EARLIER_STILL,
      gaps: ["Team rota"],
    });
    const undated = await source.sync(midway);
    expect(undated.frontier).toEqual({ upstreamRead: false });
    expect(undated.cursor.lastCycleStartedAt).toBeUndefined();
  });

  test("a calendar whose changes could not be followed is named and blocks the vouch", async () => {
    const calendar = twoCalendars();
    calendar.events.list = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("Gone"), { code: 410 }))
      .mockResolvedValueOnce({ data: { items: [], nextSyncToken: "next" } });
    const source = createCalendarSource(calendar);
    const first = await source.sync(cursor);
    expect(first.frontier?.gaps).toHaveLength(1);
    const last = await source.sync(first.cursor);
    expect(last.hasMore).toBe(false);
    expect(last.frontier?.vouchedThrough).toBeUndefined();
    expect(last.frontier?.gaps).toEqual(first.frontier?.gaps);
  });

  test("an empty calendar list vouches for nothing", async () => {
    const calendar = createMockCalendar();
    calendar.calendarList.list = vi.fn(() => Promise.resolve({ data: { items: [] } }));
    const page = await createCalendarSource(calendar).sync(cursor);
    expect(page.hasMore).toBe(false);
    expect(page.frontier).toEqual({ cycleStartedAt: expect.any(String) });
  });
});
