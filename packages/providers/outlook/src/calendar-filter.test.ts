// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What an Outlook calendar event record carries for a filter to match on, and
 * the list the source publishes of the calendars that exist.
 *
 * Every test drives the real source over a mocked Graph. All names, addresses
 * and ids are invented.
 */

import { describe, test, expect, vi } from "vitest";
import { collectFilterList, validateDocumentEventProfile } from "@omnesis/source-sdk";
import {
  OUTLOOK_CALENDAR_FIELD,
  OUTLOOK_CALENDAR_OUTPUT_REVISION,
  outlookCalendarDocumentEventProfile,
} from "./document-event-profiles.js";
import { OutlookCalendarSource } from "./outlook-calendar.js";
import outlookProvider from "./index.js";
import type {
  CalendarDeltaResponse,
  CalendarGraphClientLike,
  GraphCalendar,
  GraphEvent,
} from "./outlook-calendar-types.js";
import type { DocumentInput } from "@omnesis/types";

const signal = new AbortController().signal;
const SOURCE_ID = "outlook-calendar:maya.reeves@example.com";

const CALENDARS: GraphCalendar[] = [
  { id: "cal-work", name: "Calendar", isDefaultCalendar: true },
  { id: "cal-club", name: "Running club", owner: { address: "maya.reeves@example.com" } },
  {
    id: "cal-shared",
    name: "Calendar",
    owner: { name: "Jamie", address: "jamie.lopez@example.org" },
  },
];

function event(id: string): GraphEvent {
  return {
    id,
    iCalUId: `ical-${id}`,
    subject: "Quarterly planning",
    start: { dateTime: "2026-03-04T10:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-03-04T11:00:00.0000000", timeZone: "UTC" },
    isAllDay: false,
    isCancelled: false,
    showAs: "busy",
    type: "singleInstance",
    organizer: { emailAddress: { address: "maya.reeves@example.com" } },
  } as GraphEvent;
}

/**
 * A Graph serving the calendar list over two pages, and one event per
 * calendar from each calendar's own delta.
 */
function graphServing(): CalendarGraphClientLike & { get: ReturnType<typeof vi.fn> } {
  const get = vi.fn((path: string) => {
    if (path.startsWith("/me/calendars?")) {
      return Promise.resolve({
        value: CALENDARS.slice(0, 2),
        "@odata.nextLink": "/me/calendars/page-2",
      });
    }
    if (path === "/me/calendars/page-2") return Promise.resolve({ value: CALENDARS.slice(2) });
    const calendar = CALENDARS.find((c) => path.includes(`/me/calendars/${c.id}/`));
    return Promise.resolve({
      value: calendar ? [event(`evt-${calendar.id}`)] : [],
      "@odata.deltaLink": `https://graph.microsoft.com/v1.0/delta?token=${calendar?.id}`,
    } as CalendarDeltaResponse);
  });
  return { get } as unknown as CalendarGraphClientLike & { get: ReturnType<typeof vi.fn> };
}

function source(graph: CalendarGraphClientLike): OutlookCalendarSource {
  return new OutlookCalendarSource(
    async () => "token",
    SOURCE_ID,
    "microsoft:maya.reeves@example.com",
    undefined,
    { graph },
  );
}

async function drain(calendarSource: OutlookCalendarSource): Promise<DocumentInput[]> {
  const docs: DocumentInput[] = [];
  let cursor = null;
  for (let i = 0; i < 12; i++) {
    const page = await calendarSource.sync(cursor);
    docs.push(...page.documents);
    if (!page.hasMore) return docs;
    cursor = page.cursor;
  }
  throw new Error("cycle did not finish");
}

describe("outlook-calendar: the calendar of every event record", () => {
  test("every event carries the id of the calendar it was read from, and the list names each", async () => {
    const graph = graphServing();
    const docs = await drain(source(graph));
    const carried = docs.map((doc) => (doc.metadata.extra as Record<string, unknown>).calendarId);

    expect(carried.sort()).toEqual(["cal-club", "cal-shared", "cal-work"]);
    const listed = new Set((await source(graph).listCalendarItems()).map((item) => item.id));
    expect(carried.filter((id) => !listed.has(id as string))).toEqual([]);
  });
});

describe("outlook-calendar: the list of calendars", () => {
  test("lists every calendar over every page, naming one shared in after its owner", async () => {
    const items = await collectFilterList(() => source(graphServing()).listCalendarItems(), {
      signal,
    });

    expect(items).toEqual([
      { id: "cal-club", label: "Running club" },
      { id: "cal-shared", label: "Calendar (Jamie)" },
      { id: "cal-work", label: "Calendar" },
    ]);
  });

  test("a failed page throws instead of publishing part of the list", async () => {
    const graph = graphServing();
    graph.get.mockImplementation((path: string) =>
      path === "/me/calendars/page-2"
        ? Promise.reject(new Error("unavailable"))
        : Promise.resolve({
            value: CALENDARS.slice(0, 2),
            "@odata.nextLink": "/me/calendars/page-2",
          }),
    );

    await expect(source(graph).listCalendarItems()).rejects.toThrow("unavailable");
  });

  test("the source attaches the producer under the field its profile declares", async () => {
    const entry = outlookProvider.sources.find((s) => s.id === "outlook-calendar");
    const instance = await entry!.create(
      { sourceId: SOURCE_ID, providerId: "microsoft:maya.reeves@example.com" } as never,
      { provider: { getAccessToken: async () => "token" } } as never,
    );
    expect(Object.keys(instance.filterLists ?? {})).toEqual([OUTLOOK_CALENDAR_FIELD]);
  });
});

describe("outlook-calendar: what the source declares", () => {
  test("the calendar is a membership field every stored event already carries", () => {
    const entry = outlookProvider.sources.find((s) => s.id === "outlook-calendar");
    expect(entry?.contract?.outputRevision).toBe(OUTLOOK_CALENDAR_OUTPUT_REVISION);
    expect(() =>
      validateDocumentEventProfile(outlookCalendarDocumentEventProfile, "outlook-calendar", {
        outputRevision: OUTLOOK_CALENDAR_OUTPUT_REVISION,
        partitioned: false,
      }),
    ).not.toThrow();
    const filterable = outlookCalendarDocumentEventProfile.metadataFields?.filter((f) => f.filter);
    expect(filterable).toEqual([
      expect.objectContaining({
        path: OUTLOOK_CALENDAR_FIELD,
        type: "string",
        filter: {
          capability: "membership",
          minVersion: 0,
          scope: "global",
          noun: { one: "calendar", many: "calendars" },
          picker: "search",
        },
      }),
    ]);
    expect(outlookCalendarDocumentEventProfile.personFilter).toBeUndefined();
  });
});

describe("outlook-calendar: what its host kept from before a reset", () => {
  test("is where a source starting over lists from", async () => {
    const windowStart = "2020-06-01T00:00:00.000Z";
    const asked: string[] = [];
    vi.stubGlobal("fetch", (url: string | URL) => {
      asked.push(String(url));
      const list = String(url).includes("/me/calendars?");
      return Promise.resolve(
        Response.json(
          list
            ? { value: CALENDARS.slice(0, 1) }
            : { value: [], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/delta?token=t" },
        ),
      );
    });
    try {
      const entry = outlookProvider.sources.find((s) => s.id === "outlook-calendar")!;
      const instance = await entry.create(
        {
          sourceId: SOURCE_ID,
          providerId: "microsoft:maya.reeves@example.com",
          host: {
            now: () => new Date(),
            readSyncState: () =>
              Promise.resolve({ e: 1, v: 2, s: SOURCE_ID, state: { windowStart } }),
          },
        } as never,
        { provider: { getAccessToken: () => Promise.resolve("token") } } as never,
      );
      await instance.sync(null);
    } finally {
      vi.unstubAllGlobals();
    }
    const listing = asked.find((url) => url.includes("calendarView"));
    expect(new URL(listing!).searchParams.get("startDateTime")).toBe(windowStart);
  });
});
