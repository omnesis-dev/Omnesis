// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a Google calendar event record carries for a filter to match on, and
 * the list the source publishes of the calendars that exist.
 *
 * Every test drives the real source over a mocked API. All addresses and ids
 * are invented.
 */

import { describe, test, expect, vi } from "vitest";
import { collectFilterList, validateDocumentEventProfile } from "@omnesis/source-sdk";
import {
  createCalendarSource,
  createMockCalendar,
  makeCalendarEvent,
  makeCalendarListEntry,
} from "./testing/mock-google.js";
import {
  GOOGLE_CALENDAR_FIELD,
  GOOGLE_CALENDAR_OUTPUT_REVISION,
  googleCalendarDocumentEventProfile,
} from "./document-event-profiles.js";
import googleProvider from "./index.js";
import type { calendar_v3 } from "googleapis";
import type { DocumentInput } from "@omnesis/types";

const signal = new AbortController().signal;

const CALENDARS = [
  { ...makeCalendarListEntry("maya.reeves@example.com"), summary: "maya.reeves@example.com" },
  makeCalendarListEntry("team-cal@group.calendar.example", { summary: "Team" }),
  {
    ...makeCalendarListEntry("club-cal@group.calendar.example", { summary: "Club" }),
    summaryOverride: "Running club",
  },
];

/** A calendar list over two pages, and `events` read from each calendar. */
function account(events: Record<string, calendar_v3.Schema$Event[]> = {}) {
  const calendar = createMockCalendar();
  calendar.calendarList.list = vi.fn(({ pageToken }: { pageToken?: string } = {}) =>
    Promise.resolve({
      data: pageToken
        ? { items: CALENDARS.slice(2) }
        : { items: CALENDARS.slice(0, 2), nextPageToken: "page-2" },
    }),
  );
  calendar.events.list = vi.fn(({ calendarId }: { calendarId: string }) =>
    Promise.resolve({ data: { items: events[calendarId] ?? [], nextSyncToken: "sync-1" } }),
  );
  return calendar;
}

async function readAll(calendar: ReturnType<typeof createMockCalendar>): Promise<DocumentInput[]> {
  const source = createCalendarSource(calendar, { accountId: "maya.reeves@example.com" });
  const docs: DocumentInput[] = [];
  let cursor = null;
  for (let i = 0; i < 20; i++) {
    const page = await source.sync(cursor);
    docs.push(...page.documents);
    if (!page.hasMore) return docs;
    cursor = page.cursor;
  }
  throw new Error("cycle did not finish");
}

describe("google-calendar: the calendar of every event record", () => {
  test("every event carries the id of its calendar, and the list names each one", async () => {
    const calendar = account({
      "maya.reeves@example.com": [makeCalendarEvent("e-1")],
      "team-cal@group.calendar.example": [makeCalendarEvent("e-2")],
      "club-cal@group.calendar.example": [makeCalendarEvent("e-3")],
    });
    const docs = await readAll(calendar);
    const carried = docs.map((doc) => (doc.metadata.extra as Record<string, unknown>).calendarId);

    expect([...carried].sort()).toEqual(CALENDARS.map((c) => c.id).sort());
    const listed = new Set(
      (await createCalendarSource(calendar).listCalendarItems()).map((item) => item.id),
    );
    expect(carried.filter((id) => !listed.has(id as string))).toEqual([]);
  });
});

describe("google-calendar: the list of calendars", () => {
  test("lists every calendar over every page, by the name the owner sees", async () => {
    const items = await collectFilterList(
      () => createCalendarSource(account()).listCalendarItems(),
      { signal },
    );

    expect(items).toEqual([
      { id: "club-cal@group.calendar.example", label: "Running club" },
      { id: "maya.reeves@example.com", label: "maya.reeves@example.com" },
      { id: "team-cal@group.calendar.example", label: "Team" },
    ]);
  });

  test("a failed page throws instead of publishing part of the list", async () => {
    const calendar = account();
    calendar.calendarList.list = vi.fn(({ pageToken }: { pageToken?: string } = {}) =>
      pageToken
        ? Promise.reject(new Error("unavailable"))
        : Promise.resolve({ data: { items: CALENDARS.slice(0, 2), nextPageToken: "page-2" } }),
    );

    await expect(createCalendarSource(calendar).listCalendarItems()).rejects.toThrow();
  });

  test("the source attaches the producer under the field its profile declares", async () => {
    const entry = googleProvider.sources.find((s) => s.id === "google-calendar");
    const instance = await entry!.create(
      { accountId: "maya.reeves@example.com" } as never,
      { auth: {}, accountId: "maya.reeves@example.com" } as never,
    );
    expect(Object.keys(instance.filterLists ?? {})).toEqual([GOOGLE_CALENDAR_FIELD]);
  });
});

describe("google-calendar: the people of an event", () => {
  test("the organizer and every guest are listed by lowercased address", async () => {
    const docs = await readAll(
      account({
        "maya.reeves@example.com": [
          makeCalendarEvent("e-1", {
            organizer: { email: "Jamie@Example.org" },
            attendees: [{ email: "DAVID@example.org" }, { email: "jamie@example.org" }],
            description: "Dial-in questions to ops@example.io",
          }),
        ],
      }),
    );

    expect(docs[0]?.metadata.people?.map((person) => [person.role, person.emails])).toEqual([
      ["author", ["jamie@example.org"]],
      ["attendee", ["david@example.org"]],
      ["mentioned", ["ops@example.io"]],
    ]);
  });

  test("an event Google left guests out of ends with an unaddressed attendee", async () => {
    const omitted: calendar_v3.Schema$Event = {
      ...makeCalendarEvent("e-big", {
        organizer: { email: "jamie@example.org" },
        attendees: [{ email: "maya.reeves@example.com", self: true }],
      }),
      attendeesOmitted: true,
    };
    const docs = await readAll(account({ "maya.reeves@example.com": [omitted] }));
    const people = docs[0]?.metadata.people ?? [];

    // A person filter reads a mention in a role it considers that carries no
    // address as someone it cannot identify, which makes the record unknown.
    expect(people.at(-1)).toEqual({ role: "attendee", allowPersonCreation: false });
    expect(googleCalendarDocumentEventProfile.personFilter?.roles).toContain("attendee");
  });
});

describe("google-calendar: what the source declares", () => {
  test("the calendar is a membership field every stored event carries; people need revision 2", () => {
    const entry = googleProvider.sources.find((s) => s.id === "google-calendar");
    expect(entry?.contract?.outputRevision).toBe(GOOGLE_CALENDAR_OUTPUT_REVISION);
    expect(entry?.resyncCost).toBeTruthy();
    expect(googleCalendarDocumentEventProfile.personFilter?.minVersion).toBe(2);
    expect(() =>
      validateDocumentEventProfile(googleCalendarDocumentEventProfile, "google-calendar", {
        outputRevision: GOOGLE_CALENDAR_OUTPUT_REVISION,
        partitioned: false,
      }),
    ).not.toThrow();
    expect(googleCalendarDocumentEventProfile.metadataFields?.filter((f) => f.filter)).toEqual([
      expect.objectContaining({
        path: GOOGLE_CALENDAR_FIELD,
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
    expect(googleCalendarDocumentEventProfile.personFilter).toEqual({
      minVersion: 2,
      roles: ["author", "attendee"],
      identifiers: ["email", "domain"],
    });
  });
});

describe("google-calendar: an event with every guest", () => {
  test("names no unaddressed attendee", async () => {
    const docs = await readAll(
      account({
        "maya.reeves@example.com": [
          makeCalendarEvent("e-1", { attendees: [{ email: "david@example.org" }] }),
        ],
      }),
    );
    for (const person of docs[0]?.metadata.people ?? []) {
      expect(person.emails?.length ?? 0).toBeGreaterThan(0);
    }
  });
});

describe("google-calendar: what its host kept from before a reset", () => {
  test("is read before a source starting over lists anything", async () => {
    const readSyncState = vi.fn(() => Promise.reject(new Error("unreachable")));
    const entry = googleProvider.sources.find((s) => s.id === "google-calendar")!;
    const instance = await entry.create(
      {
        sourceId: "google-calendar:maya.reeves@example.com",
        host: { now: () => new Date(), readSyncState },
      } as never,
      { auth: {}, accountId: "maya.reeves@example.com" } as never,
    );
    await expect(instance.sync(null)).rejects.toThrow("unreachable");
    expect(readSyncState).toHaveBeenCalledOnce();
  });
});
