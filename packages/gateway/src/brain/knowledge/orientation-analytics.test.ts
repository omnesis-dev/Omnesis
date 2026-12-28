// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { canonicalizeInterval } from "@omnesis/core";
import { ProviderId, SourceId } from "@omnesis/types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { runSchemaSetup } from "../../data/schema.js";
import { MAX_SCHEDULE_ENTRIES, readAnalyticsSchedule } from "./orientation-analytics.js";
import { calendarCandidates } from "./orientation-calendar.js";
import { orientationWindow } from "./orientation-clock.js";
import { ledgerScans, queryPlan, recordStatements } from "./test-utils.js";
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

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  runSchemaSetup(db);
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
