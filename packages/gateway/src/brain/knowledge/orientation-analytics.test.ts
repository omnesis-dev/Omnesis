// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { canonicalizeInterval } from "@omnesis/core";
import { ProviderId, SourceId } from "@omnesis/types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { MAX_SCHEDULE_ENTRIES, readAnalyticsSchedule } from "./orientation-analytics.js";
import { renderOrientationBriefs } from "./orientation-briefs.js";
import { calendarCandidates } from "./orientation-calendar.js";
import { orientationWindow } from "./orientation-clock.js";
import { ledgerScans, queryPlan, recordStatements } from "./test-utils.js";
import type Database from "better-sqlite3";
import type { AnalyticsDb } from "../../analytics-db.js";
import type { AnalyticsTemporalProjectionRow as Row } from "../../analytics/temporal-projection-store.js";
import type { OrientationScheduleEntry } from "./orientation-types.js";

const sourceId = SourceId("fixture:studio");
const externalId = "workshop:lane-18";
const title = "Glaze colour consultation";
const start = "2026-03-08T14:00:00+01:00";
const end = "2026-03-08T15:00:00+01:00";
const updated = "2026-03-01T09:00:00.000Z";
const request = {
  now: Date.parse("2026-03-08T14:00:00Z"),
  timeZone: "America/New_York",
  tasks: false,
  query: "",
  excludedSources: ["excluded"],
  rootMaxChars: 0,
};
function projection(overrides: Partial<Row> = {}): Row {
  return {
    id: "tp_art",
    sourceId,
    tableName: "studio_inventory",
    recordKey: "private-key",
    slot: "schedule",
    documentExternalId: externalId,
    ...canonicalizeInterval({ start, end }),
    timeZone: null,
    label: title,
    kind: "appointment",
    modality: "scheduled",
    status: "active",
    sourceUpdatedAt: null,
    correlationKeys: "private-correlation",
    projectedAt: "2026-03-03T11:00:00.000Z",
    ...overrides,
  };
}
function schedule(rows: Row[]) {
  return readAnalyticsSchedule(
    { queryTemporalProjections: async () => rows },
    request,
    new AbortController().signal,
  );
}

it("skips unconfigured and cancelled reads, releasing the turn if a query stalls or fails", async () => {
  const controller = new AbortController();
  const pending = Promise.withResolvers<Row[]>();
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue([projection()]);
  const reader = { queryTemporalProjections };
  expect(await readAnalyticsSchedule(undefined, request, controller.signal)).toEqual([]);
  const result = readAnalyticsSchedule(reader, request, controller.signal);
  controller.abort();
  expect(await result).toEqual([]);
  expect(await readAnalyticsSchedule(reader, request, controller.signal)).toEqual([]);
  const fresh = new AbortController().signal;
  expect(await readAnalyticsSchedule(reader, request, fresh)).toEqual([]);
  expect(queryTemporalProjections).toHaveBeenCalledTimes(1);
  pending.resolve([]);
  await pending.promise;
  expect(await readAnalyticsSchedule(reader, request, fresh)).toHaveLength(1);
  expect(
    await readAnalyticsSchedule(
      {
        queryTemporalProjections: async () => {
          throw new Error("unavailable");
        },
      },
      request,
      new AbortController().signal,
    ),
  ).toEqual([]);
});

it("lets a full schedule finish its second page without restarting the overall deadline", async () => {
  const first = new AbortController();
  const total = new AbortController();
  const timer = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    if (ms === 50) return first.signal;
    if (ms === 100) return total.signal;
    throw Error("Unexpected calendar budget");
  });
  try {
    const page = Array.from({ length: MAX_SCHEDULE_ENTRIES }, (_, i) =>
      projection({ id: "old-" + i, documentExternalId: null }),
    );
    const queryTemporalProjections = vi
      .fn<AnalyticsDb["queryTemporalProjections"]>()
      .mockResolvedValueOnce(page)
      .mockImplementationOnce(async () => {
        first.abort();
        return [projection(), ...page.slice(1)];
      })
      .mockImplementationOnce(async () => {
        total.abort();
        return [projection({ documentExternalId: "late" })];
      });
    const rows = await readAnalyticsSchedule(
      { queryTemporalProjections },
      request,
      new AbortController().signal,
    );
    expect(queryTemporalProjections).toHaveBeenCalledTimes(3);
    expect(rows.map((row) => row.externalId)).toEqual([externalId]);
    expect(timer).toHaveBeenCalledTimes(2);
  } finally {
    timer.mockRestore();
  }
});

it("removes the padded days, non-scheduled, inaccessible and unbound rows before worker transfer", async () => {
  const rows = await schedule([
    projection(),
    projection(),
    projection({ status: "cancelled" }),
    projection({ status: "completed" }),
    projection({ modality: "inferred" }),
    projection({ kind: "visit" }),
    projection({ documentExternalId: null }),
    projection({ sourceId: "excluded:studio" }),
    projection({ documentExternalId: "older", ...canonicalizeInterval({ start: "2026-03-01" }) }),
    projection({ documentExternalId: "later", ...canonicalizeInterval({ start: "2026-03-09" }) }),
  ]);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ sourceId, externalId });
  expect(JSON.stringify(rows)).not.toMatch(/consultation|studio_inventory|private-|2026-03/);
  expect(await schedule([projection(), projection({ label: "A newer schedule" })])).toEqual([]);
});

it("gives local today an independent bounded seek when the week is full, including a day-only UTC key", async () => {
  const crowded = Array.from({ length: MAX_SCHEDULE_ENTRIES }, (_, i) =>
    projection({
      documentExternalId: "early-" + i,
      ...canonicalizeInterval({ start: "2026-03-02T18:00:00Z" }),
    }),
  );
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(crowded)
    .mockResolvedValueOnce([projection({ ...canonicalizeInterval({ start: "2026-03-08" }) })]);
  const rows = await readAnalyticsSchedule(
    { queryTemporalProjections },
    request,
    new AbortController().signal,
  );
  const filter = {
    excludedSources: request.excludedSources,
    kinds: ["appointment", "event"],
    statuses: ["active"],
    modalities: ["scheduled"],
    limit: MAX_SCHEDULE_ENTRIES,
  };
  expect(queryTemporalProjections).toHaveBeenCalledTimes(2);
  expect(queryTemporalProjections).toHaveBeenNthCalledWith(1, {
    ...filter,
    fromMs: Date.parse("2026-03-02T05:00:00Z"),
    toMs: Date.parse("2026-03-09T04:00:00Z"),
  });
  expect(queryTemporalProjections).toHaveBeenNthCalledWith(2, {
    ...filter,
    fromMs: Date.parse("2026-03-08T05:00:00Z"),
    toMs: Date.parse("2026-03-09T04:00:00Z"),
    after: expect.objectContaining({ startMs: Date.parse("2026-03-08T00:00:00Z"), originRank: -1 }),
  });
  expect(rows).toHaveLength(MAX_SCHEDULE_ENTRIES);
  expect(rows[0]?.externalId).toBe(externalId);
  const wide = await schedule(
    crowded.map((row, i) => ({ ...row, documentExternalId: "v".repeat(960) + i })),
  );
  expect(wide.length).toBeGreaterThan(0);
  expect(Buffer.byteLength(JSON.stringify(wide))).toBeLessThanOrEqual(12 * 1024);
});

it("preserves the next appointment after both a full week page and a full local morning", async () => {
  const crowd = (day: string) =>
    Array.from({ length: MAX_SCHEDULE_ENTRIES }, (_, i) =>
      projection({
        documentExternalId: day + "-" + i,
        ...canonicalizeInterval({ start: day + "T12:00:00Z" }),
      }),
    );
  const next = projection({
    documentExternalId: "later",
    ...canonicalizeInterval({ start: "2026-03-08T15:15:00Z" }),
  });
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(crowd("2026-03-03"))
    .mockResolvedValueOnce(crowd("2026-03-08"))
    .mockResolvedValueOnce([next]);
  const rows = await readAnalyticsSchedule(
    { queryTemporalProjections },
    request,
    new AbortController().signal,
  );
  expect(queryTemporalProjections).toHaveBeenCalledTimes(3);
  expect(queryTemporalProjections).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({
      fromMs: request.now,
      after: expect.objectContaining({ startMs: request.now, originRank: -1 }),
      limit: MAX_SCHEDULE_ENTRIES,
    }),
  );
  expect(rows).toHaveLength(MAX_SCHEDULE_ENTRIES);
  expect(rows.map((r) => r.externalId)).toEqual(
    expect.arrayContaining(["later", "2026-03-03-0", "2026-03-08-0"]),
  );
});

it("seeks through Sunday when the first page omits tomorrow entirely", async () => {
  const wednesday = { ...request, now: Date.parse("2026-03-04T16:30:00Z") };
  const crowded = Array.from({ length: MAX_SCHEDULE_ENTRIES }, (_, i) =>
    projection({
      documentExternalId: "older-" + i,
      ...canonicalizeInterval({ start: "2026-03-02" }),
    }),
  );
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(crowded)
    .mockResolvedValueOnce([
      projection({ ...canonicalizeInterval({ start: "2026-03-05" }) }),
      projection({
        documentExternalId: "following-week",
        ...canonicalizeInterval({ start: "2026-03-09" }),
      }),
    ]);
  const rows = await readAnalyticsSchedule(
    { queryTemporalProjections },
    wednesday,
    new AbortController().signal,
  );
  expect(queryTemporalProjections).toHaveBeenCalledTimes(2);
  expect(queryTemporalProjections).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      fromMs: Date.parse("2026-03-04T05:00:00Z"),
      toMs: Date.parse("2026-03-09T04:00:00Z"),
    }),
  );
  expect(rows[0]?.externalId).toBe(externalId);
  expect(rows.some((r) => r.externalId === "following-week")).toBe(false);
});

// A full query page can continue well past today or the current instant.
// Rewind to neither boundary in that case, even halfway through a tie.
it("continues through repeated starts and keeps a distinct meeting in the transfer", async () => {
  const start = "2026-03-08T15:15:00Z";
  const invites = Array.from({ length: 60 }, (_, i) => {
    const key = "invite-" + String(i).padStart(2, "0");
    return projection({ id: key, documentExternalId: key, ...canonicalizeInterval({ start }) });
  });
  const last = projection({
    id: "last",
    documentExternalId: "later",
    ...canonicalizeInterval({ start: "2026-03-08T16:00:00Z" }),
  });
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(invites.slice(0, 24))
    .mockResolvedValueOnce(invites.slice(24, 48))
    .mockResolvedValueOnce([...invites.slice(48), last]);
  const rows = await readAnalyticsSchedule(
    { queryTemporalProjections },
    request,
    new AbortController().signal,
  );
  expect(rows).toHaveLength(MAX_SCHEDULE_ENTRIES);
  expect(rows.some((row) => row.externalId === "later")).toBe(true);
  expect(queryTemporalProjections).toHaveBeenCalledTimes(3);
  for (const [i, tail] of [invites[23]!, invites[47]!].entries()) {
    expect(queryTemporalProjections).toHaveBeenNthCalledWith(
      i + 2,
      expect.objectContaining({
        after: {
          startMs: tail.startMs,
          endExclusiveMs: tail.endExclusiveMs,
          originRank: 0,
          id: tail.id,
        },
        limit: MAX_SCHEDULE_ENTRIES,
      }),
    );
  }
});

it("keeps both sides of now and another day even with distinct crowded start times", async () => {
  const page = (hour: number) =>
    Array.from({ length: MAX_SCHEDULE_ENTRIES }, (_, i) => {
      const key = hour + "-" + i;
      return projection({
        id: key,
        documentExternalId: key,
        ...canonicalizeInterval({ start: `2026-03-04T${hour}:${String(i).padStart(2, "0")}:00Z` }),
      });
    });
  const next = projection({
    documentExternalId: "handover",
    ...canonicalizeInterval({ start: "2026-03-05T11:00:00Z" }),
  });
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(page(12))
    .mockResolvedValueOnce(page(15))
    .mockResolvedValueOnce([...page(16).slice(0, -1), next]);
  const now = Date.parse("2026-03-04T14:00:00Z");
  const rows = await readAnalyticsSchedule(
    { queryTemporalProjections },
    { ...request, now },
    new AbortController().signal,
  );
  expect(rows.map((row) => row.externalId)).toEqual(
    expect.arrayContaining(["12-23", "15-0", "handover"]),
  );
  expect(JSON.stringify(rows)).not.toMatch(/starts|2026-03-|startMs|rank/u);
});

it("drops a changed booking seen on a later page before choosing representatives", async () => {
  const group = Array.from({ length: MAX_SCHEDULE_ENTRIES }, (_, i) =>
    projection({ id: "row-" + i, documentExternalId: "meeting-" + i }),
  );
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(group)
    .mockResolvedValueOnce([
      projection({
        id: "new",
        documentExternalId: "meeting-0",
        ...canonicalizeInterval({ start: "2026-03-08T16:00:00Z" }),
      }),
    ]);
  const rows = await readAnalyticsSchedule(
    { queryTemporalProjections },
    request,
    new AbortController().signal,
  );
  expect(rows).toHaveLength(MAX_SCHEDULE_ENTRIES - 1);
  expect(rows.some((row) => row.externalId === "meeting-0")).toBe(false);
});

async function busyAgenda(query: string, copies = 2) {
  const now = Date.parse("2026-03-04T14:00:00Z");
  const events = Array.from({ length: 3 * MAX_SCHEDULE_ENTRIES }, (_, i) => {
    const named = i >= 42 && i < 42 + copies;
    const id = (named ? "class-" : "table-") + i;
    return projection({
      id,
      documentExternalId: id,
      label: named ? "Screen printing clinic" : "Equipment table " + i,
      ...canonicalizeInterval({
        start: new Date(now + ((named ? 42 : i) - 21) * 60000).toISOString(),
      }),
    });
  });
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(events.slice(0, 24))
    .mockResolvedValueOnce(events.slice(24, 48))
    .mockResolvedValueOnce(events.slice(48));
  const keys = await readAnalyticsSchedule(
    { queryTemporalProjections },
    { ...request, now, query },
    new AbortController().signal,
  );
  return keys.map((k) => k.externalId);
}
it("retains the nearest upcoming time when the first page already contains it", async () => {
  expect(await busyAgenda("What is coming up?")).toContain("table-21");
});
it("reserves a named booking with both possible originals before cutting a busy schedule", async () => {
  const keys = await busyAgenda("Which room is the screen printing clinic in?");
  expect(keys).toHaveLength(MAX_SCHEDULE_ENTRIES);
  expect(keys).toEqual(expect.arrayContaining(["class-42", "class-43", "table-21"]));
});
it("does not make a single named copy look unique when the group exceeds the whole transfer", async () => {
  const keys = await busyAgenda("Which room is the screen printing clinic in?", 25);
  expect(keys.some((key) => key.startsWith("class-"))).toBe(false);
  expect(keys).toContain("table-21");
});

// The first page ends on the first member of a same-time pair. A
// transfer split there would make the surviving copy look unambiguous.
async function edgeAgenda(query: string, subject: string, pair: [string, string]) {
  const rows = Array.from({ length: MAX_SCHEDULE_ENTRIES - 1 }, (_, i) =>
    projection({
      id: "lead-" + i,
      documentExternalId: "lead-" + i,
      label: subject,
      ...canonicalizeInterval({ start: new Date(request.now + (i + 1) * 60000).toISOString() }),
    }),
  );
  const twins = pair.map((label, i) =>
    projection({
      id: "twin-" + i,
      documentExternalId: "twin-" + i,
      label,
      ...canonicalizeInterval({ start: "2026-03-08T15:00:00Z" }),
    }),
  );
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce([...rows, twins[0]!])
    .mockResolvedValueOnce(twins.slice(1));
  const keys = await readAnalyticsSchedule(
    { queryTemporalProjections },
    { ...request, query },
    new AbortController().signal,
  );
  return keys.map((key) => key.externalId);
}

it.each(["Which room for ZX-1208?", "Where is the enamel workshop ZX-1208?"])(
  "keeps both originals of an explicitly referenced booking at the page boundary (%s)",
  async (query) => {
    const label = "Enamel workshop ZX-1208";
    const keys = await edgeAgenda(query, "Enamel workshop", [label, label]);
    expect(keys).toHaveLength(MAX_SCHEDULE_ENTRIES);
    expect(keys).toEqual(expect.arrayContaining(["twin-0", "twin-1"]));
  },
);

it("never splits a named pair the brief displays with the same spacing", async () => {
  const keys = await edgeAgenda("Where is the enamel workshop?", "Enamel workshop", [
    "Enamel workshop",
    "Enamel    workshop",
  ]);
  expect(keys).toHaveLength(MAX_SCHEDULE_ENTRIES - 1);
  expect(keys.some((key) => key.startsWith("twin-"))).toBe(false);
});

it("keeps a meeting under way while the doorway fills with shorter appointments", async () => {
  const now = Date.parse("2026-03-04T14:00:00Z");
  const long = projection({
    id: "long",
    documentExternalId: "open-studio",
    ...canonicalizeInterval({ start: "2026-03-04T09:00:00Z", end: "2026-03-04T17:00:00Z" }),
  });
  const agenda = Array.from({ length: 42 }, (_, i) =>
    projection({
      id: "lesson-" + i,
      documentExternalId: "lesson-" + i,
      ...canonicalizeInterval({ start: new Date(now - (42 - i) * 60000).toISOString() }),
    }),
  );
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce([long, ...agenda.slice(0, 23)])
    .mockResolvedValueOnce(agenda.slice(23));
  const keys = await readAnalyticsSchedule(
    { queryTemporalProjections },
    { ...request, now },
    new AbortController().signal,
  );
  expect(keys.map((row) => row.externalId)).toContain("open-studio");
});
it.each([
  ["Badge repairs", "Friday"],
  ["Badge    repairs", "Friday"],
  ["Weaving", "Friday"],
  ["Weaving", "2026-03-06"],
])(
  "reaches a named date among several days of appointments with the same title (%s on %s)",
  async (label, day) => {
    const now = Date.parse("2026-03-04T14:00:00Z");
    const booking = label.replace(/\s+/g, " ");
    const meetings = Array.from({ length: 36 }, (_, i) =>
      projection({
        id: "repair-" + i,
        documentExternalId: "repair-" + i,
        label: i === 35 ? "Open studio" : booking,
        ...canonicalizeInterval({
          start: i === 35 ? "2026-03-06T12:00:00Z" : new Date(now + i * 600000).toISOString(),
        }),
      }),
    );
    const friday = projection({
      id: "friday",
      documentExternalId: "friday",
      label,
      ...canonicalizeInterval({ start: "2026-03-06T13:00:00Z" }),
    });
    const queryTemporalProjections = vi
      .fn<AnalyticsDb["queryTemporalProjections"]>()
      .mockResolvedValueOnce(meetings.slice(0, 24))
      .mockResolvedValueOnce([...meetings.slice(24), friday]);
    const keys = await readAnalyticsSchedule(
      { queryTemporalProjections },
      { ...request, now, query: `${booking} on ${day}` },
      new AbortController().signal,
    );
    expect(keys.map((row) => row.externalId)).toContain("friday");
  },
);

it("transfers a dated full title ahead of a busy series with a shorter name", async () => {
  const now = Date.parse("2026-03-04T14:00:00Z");
  const meetings = Array.from({ length: 31 }, (_, i) =>
    projection({
      id: "course-" + i,
      documentExternalId: "course-" + i,
      label: i === 30 ? "Beginners weaving" : "Weaving",
      ...canonicalizeInterval({
        start: new Date(Date.parse("2026-03-06T13:00:00Z") + i * 600000).toISOString(),
      }),
    }),
  );
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(meetings.slice(0, 24))
    .mockResolvedValueOnce(meetings.slice(24));
  const keys = await readAnalyticsSchedule(
    { queryTemporalProjections },
    { ...request, now, query: "Beginners weaving on Friday" },
    new AbortController().signal,
  );
  expect(keys[0]?.externalId).toBe("course-30");
});

let db: Database.Database;
beforeEach(() => {
  db = createFreshTestMemoryDatabase();
});
afterEach(() => db.close());
function put(
  extra: Record<string, unknown> = {},
  options: {
    name?: string;
    account?: string;
    updatedAt?: string;
    stream?: string;
    dual?: boolean;
  } = {},
) {
  const source = SourceId(options.account ?? sourceId);
  upsertDocuments(
    db,
    [
      {
        providerId: ProviderId("fictional"),
        sourceId: source,
        externalId,
        title: options.name ?? title,
        content: "Invented event details",
        contentHash: "body",
        metadata: {
          documentType: "event",
          extra: { status: "confirmed", start, end, ...extra },
          ...(options.dual ? { scheduledAt: start, endsAt: end } : {}),
        },
        sourceCreatedAt: updated,
        sourceUpdatedAt: options.updatedAt ?? updated,
      },
    ],
    {
      streams: { [source]: options.stream ?? "" },
      ...(options.dual
        ? {
            documentTemporalProjection: {
              sourceId: source,
              specs: [
                {
                  slot: "slot",
                  start: "scheduledAt",
                  end: "endsAt",
                  kind: "appointment",
                  modality: "scheduled",
                } as const,
              ],
            },
          }
        : {}),
    },
  );
  return db
    .prepare<[string, string], { id: string }>(
      "SELECT id FROM documents WHERE source_id=? AND stream_id=?",
    )
    .get(source, options.stream ?? "")!.id;
}
function read(rows: OrientationScheduleEntry[], excludedSources: string[] = []) {
  return calendarCandidates(
    db,
    orientationWindow({ ...request, excludedSources, schedule: structuredClone(rows) }),
    () => {},
  );
}

it("checks the original spacing before treating two matching headings as alternatives", async () => {
  const other = "fixture:sibling";
  const label = "Badge repairs ZX-1208";
  const spaced = "Badge    repairs ZX-1208";
  const originalId = put({}, { name: label });
  const secondId = put({}, { account: other, name: label });
  const rows = await schedule([
    projection({ label }),
    projection({ id: "tp_two", sourceId: other, label: spaced }),
  ]);
  expect(read(rows).map((row) => row.refs)).toEqual([["source:" + originalId]]);
  put({}, { account: other, name: spaced });
  const brief = renderOrientationBriefs(
    read(rows),
    orientationWindow({ ...request, query: "ZX-1208?", proposeExcerpts: true }),
  );
  expect(brief.ambiguousBooking).toBe(true);
  expect(brief.proposals.map((item) => item.alternativeId).sort()).toEqual(
    [originalId, secondId].sort(),
  );
});

it("resolves a single account-scoped live document and rechecks its bounds, label and lifecycle on each read", async () => {
  const rows = await schedule([projection()]);
  put({}, { account: "fixture:sibling" });
  expect(read(rows)).toEqual([]);
  const id = put();
  expect(read(rows)).toMatchObject([
    {
      text: title,
      refs: [`source:${id}`],
      at: Date.parse(start),
      until: Date.parse(end),
      status: "scheduled",
    },
  ]);
  expect(read(rows, ["fixture"])).toEqual([]);
  expect(read(rows, [sourceId])).toEqual([]);
  put({}, { name: "Updated plan" });
  expect(read(rows)).toEqual([]);
  for (const change of [
    { start: "2026-03-08T12:00:00Z" },
    { end: "2026-03-08T17:00:00Z" },
    { status: "cancelled" },
    { selfResponseStatus: "declined" },
    { recurrence: "weekly" },
  ]) {
    put(change);
    expect(read(rows)).toEqual([]);
  }
  put({ status: "tentative" });
  expect(read(rows)[0]?.status).toBe("tentative");
  put({ selfResponseStatus: "needsAction" });
  expect(read(rows)[0]?.status).toBe("invitation");
  put({}, { updatedAt: "2026-03-05T12:00:00Z" });
  expect(read(rows)).toEqual([]);
  put();
  expect(read(await schedule([projection({ sourceUpdatedAt: updated })]))).toHaveLength(1);
  expect(read(await schedule([projection({ sourceUpdatedAt: "2026-03-02T12:00:00Z" })]))).toEqual(
    [],
  );
  put({}, { stream: "other" });
  expect(read(rows)).toEqual([]);
});

it("treats all-day events as local calendar days and never duplicates the document projection", async () => {
  const day = { start: "2026-03-08", end: "2026-03-09" };
  const rows = await schedule([projection({ ...canonicalizeInterval(day), kind: "event" })]);
  put({ ...day, allDay: true });
  expect(read(rows)).toMatchObject([
    {
      allDay: true,
      at: Date.parse("2026-03-08T05:00:00Z"),
      until: Date.parse("2026-03-09T04:00:00Z"),
    },
  ]);
  put({}, { dual: true });
  expect(read(await schedule([projection()]))).toHaveLength(1);
});

it("checks the indexed binding and suppresses in-flight cross-store writes, erasure and deletion", async () => {
  const rows = await schedule([projection()]);
  const id = put();
  const recording = recordStatements(db);
  try {
    expect(read(rows)).toHaveLength(1);
  } finally {
    recording.stop();
  }
  const plans = [...recording.statements].flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans.join(" ")).toContain(
    "idx_documents_source_external_id (source_id=? AND external_id=?)",
  );
  expect(
    ledgerScans(db, recording.statements, [
      "documents",
      "pending_source_pages",
      "removed_sources",
      "removed_documents",
      "knowledge_source_revisions",
      "document_temporal_projections",
    ]),
  ).toEqual([]);
  db.exec(`INSERT INTO devices(id,name,kind,paired_at) VALUES ('fixture','studio','desktop',1);
    INSERT INTO sources(id,type,account_id,device_id,created_at,updated_at) VALUES ('fixture:studio','fixture','studio','fixture',1,1);
    INSERT INTO pending_source_pages(source_id,cursor_row,prepared_by,page_id,payload_json,created_at) VALUES ('fixture:studio','','fixture','page','{}',1)`);
  expect(read(rows)).toEqual([]);
  db.exec("DELETE FROM pending_source_pages");
  expect(read(rows)).toHaveLength(1);
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES ('fixture:studio',1)");
  expect(read(rows)).toEqual([]);
  db.exec("DELETE FROM removed_sources");
  db.prepare("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id=?").run(id);
  expect(read(rows)).toEqual([]);
  db.prepare("DELETE FROM documents WHERE id=?").run(id);
  expect(read(rows)).toEqual([]);
});

it("uses one of the three seeks for tomorrow's booking and still requires a current matching document", async () => {
  const appointment = { start: "2026-03-09T04:30:00Z", end: "2026-03-09T05:30:00Z" };
  const booked = projection(canonicalizeInterval(appointment));
  const unrelated = projection({
    ...booked,
    label: "Art supply order",
    documentExternalId: "other",
  });
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce([booked, unrelated])
    .mockResolvedValueOnce([]);
  const q = { ...request, query: "Where is " + title + " tomorrow?", proposeExcerpts: true };
  const items = await readAnalyticsSchedule(
    { queryTemporalProjections },
    q,
    new AbortController().signal,
  );
  expect(queryTemporalProjections).toHaveBeenCalledTimes(2);
  expect(queryTemporalProjections).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      fromMs: Date.parse("2026-03-09T04:00Z"),
      toMs: Date.parse("2026-03-10T04:00Z"),
      after: expect.objectContaining({ startMs: Date.parse("2026-03-09T00:00Z") }),
      limit: MAX_SCHEDULE_ENTRIES,
    }),
  );
  expect(items.map((i) => i.externalId)).toEqual([externalId]);
  const window = orientationWindow({ ...q, schedule: items });
  const load = () =>
    renderOrientationBriefs(
      calendarCandidates(db, window, () => {}),
      window,
    );
  expect(load().text).toBe("");
  const id = put(appointment);
  expect(load().proposals).toMatchObject([{ documentId: id, namedDay: true }]);
  expect(load().text).toContain('"Requested date":[["2026-03-09 00:30');
  expect(load().briefs).toEqual({ today: [], week: [] });
  put({ ...appointment, selfResponseStatus: "declined" });
  expect(load().text).toBe("");
  put({ ...appointment, start: "2026-03-09T04:50Z" });
  expect(load().text).toBe("");
  put({ ...appointment, status: "cancelled" });
  expect(load().text).toBe("");
});

it("moves the second page to a busy requested date and stops at three seeks", async () => {
  const page = Array.from({ length: MAX_SCHEDULE_ENTRIES }, (_, i) =>
    projection({
      id: "event" + i,
      documentExternalId: "session" + i,
      label: "Practice",
      ...canonicalizeInterval({ start: "2026-03-09T05:10:00Z" }),
    }),
  );
  const target = projection(canonicalizeInterval({ start: "2026-03-09T08:20Z" }));
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce([target])
    .mockResolvedValueOnce(page);
  const rows = await readAnalyticsSchedule(
    { queryTemporalProjections },
    { ...request, query: title + " on 2026-03-09" },
    new AbortController().signal,
  );
  expect(queryTemporalProjections).toHaveBeenCalledTimes(3);
  expect(queryTemporalProjections).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      after: expect.objectContaining({ id: page.at(-1)!.id, originRank: 0 }),
      fromMs: Date.parse("2026-03-09T04:00Z"),
    }),
  );
  expect(rows.map((i) => i.externalId)).toEqual([externalId]);
});

it.each([24, 30, 48])(
  "reads a requested day with a common start in one seek (%i rows), reserving the week",
  async (count) => {
    const page = Array.from({ length: count - 1 }, (_, i) =>
      projection({
        id: "event" + i,
        documentExternalId: "session" + i,
        label: "Practice",
        ...canonicalizeInterval({ start: "2026-03-09T05:10:00Z" }),
      }),
    );
    const target = projection(canonicalizeInterval({ start: "2026-03-09T08:20Z" }));
    const queryTemporalProjections = vi
      .fn<AnalyticsDb["queryTemporalProjections"]>()
      .mockImplementationOnce(async ({ limit }) => [...page, target].slice(0, limit))
      .mockResolvedValue(page.slice(0, MAX_SCHEDULE_ENTRIES));
    const rows = await readAnalyticsSchedule(
      { queryTemporalProjections },
      { ...request, timeZone: "UTC", query: title + " on 2026-03-09" },
      new AbortController().signal,
    );
    expect(rows.map((i) => i.externalId)).toEqual([externalId]);
    expect(queryTemporalProjections).toHaveBeenCalledTimes(2);
    expect(queryTemporalProjections).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        after: expect.objectContaining({ startMs: Date.parse("2026-03-09T00:00Z") }),
        excludedSources: request.excludedSources,
        limit: 2 * MAX_SCHEDULE_ENTRIES,
      }),
    );
    expect(queryTemporalProjections).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        fromMs: Date.parse("2026-03-02T00:00Z"),
        limit: MAX_SCHEDULE_ENTRIES,
      }),
    );
  },
);

it("skips past last night's full page in the next seek", async () => {
  const crowd = Array.from({ length: MAX_SCHEDULE_ENTRIES }, (_, i) =>
    projection({
      documentExternalId: "earlier" + i,
      ...canonicalizeInterval({ start: "2026-03-16T00:30:00Z" }),
    }),
  );
  const queryTemporalProjections = vi
    .fn<AnalyticsDb["queryTemporalProjections"]>()
    .mockResolvedValueOnce(crowd)
    .mockResolvedValue([]);
  await readAnalyticsSchedule(
    { queryTemporalProjections },
    { ...request, query: title + " on 2026-03-16" },
    new AbortController().signal,
  );
  expect(queryTemporalProjections).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      excludedSources: request.excludedSources,
      after: expect.objectContaining({
        startMs: Date.parse("2026-03-16T04:00:00Z"),
        originRank: -1,
      }),
    }),
  );
});
