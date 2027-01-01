// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it } from "vitest";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { ownerDispatchStamp, ownerOrientationVersion } from "../../agent/returning-store.js";
import { prepareTurnContext } from "../../agent/turn-context.js";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { resolveTemporalRange } from "../../enrichment/temporal/temporal-range.js";
import { calendarCandidates } from "./orientation-calendar.js";
import { captureOwnerOrientation } from "./owner-orientation.js";
import { orientationWindow } from "./orientation-clock.js";
import { KNOWLEDGE_DOCUMENT_TYPE } from "./source-meta.js";
import { ledgerScans, queryPlan, recordStatements } from "./test-utils.js";
import type Database from "better-sqlite3";
import type { OrientationWindow } from "./orientation-types.js";
import type { DocumentTemporalProjectionSpec } from "@omnesis/source-sdk";

let db: Database.Database;
beforeEach(() => {
  db = createFreshTestMemoryDatabase();
});
afterEach(() => db.close());

const specs: DocumentTemporalProjectionSpec[] = [
  {
    slot: "booking",
    start: "scheduledAt",
    end: "endsAt",
    kind: "appointment",
    modality: "scheduled",
    status: {
      from: "status",
      map: { withdrawn: "cancelled", finished: "completed" },
      default: "active",
    },
  },
  { slot: "due", start: "dueAt", kind: "deadline", modality: "asserted" },
];

function put(
  title: string,
  metadata: DocumentInput["metadata"],
  options: { source?: string; slots?: DocumentTemporalProjectionSpec[]; externalId?: string } = {},
) {
  const sourceId = SourceId(options.source ?? "fixture:board");
  const externalId = options.externalId ?? title;
  const at = "2026-01-01T01:00:00.000Z";
  upsertDocuments(
    db,
    [
      {
        providerId: ProviderId("fixture"),
        sourceId,
        externalId,
        title,
        content: "Invented source record.",
        contentHash: "fixture-content",
        metadata,
        sourceCreatedAt: at,
        sourceUpdatedAt: at,
      },
    ],
    { documentTemporalProjection: { sourceId, specs: options.slots ?? specs } },
  );
  return db
    .prepare<[string, string], { id: string }>(
      "SELECT id FROM documents WHERE source_id=? AND external_id=?",
    )
    .get(sourceId, externalId)!.id;
}

function week(timeZone = "UTC", today = "2026-03-08"): OrientationWindow {
  const localDay = resolveTemporalRange({ from: today, timeZone });
  return orientationWindow({
    timeZone,
    now: localDay.fromMs + 10 * 3600000,
    query: "",
    tasks: false,
    excludedSources: [],
    rootMaxChars: 0,
  });
}
function read(window = week()) {
  return calendarCandidates(db, window, () => {});
}

it("keeps preview rows and overlap hints in the exact order admitted to the neutral chat prompt", () => {
  put("Glaze demonstration", {
    scheduledAt: "2026-03-08T11:00:00Z",
    endsAt: "2026-03-08T12:00:00Z",
  });
  put("Workshop lunch", { scheduledAt: "2026-03-08T11:45:00Z", endsAt: "2026-03-08T13:00:00Z" });
  put("Return the key", { dueAt: "2026-03-06T14:00:00Z" });
  put("Withdrawn booking", { scheduledAt: "2026-03-08T11:15:00Z", status: "withdrawn" });
  const request = { ...week(), rootMaxChars: 8000 };
  const chat = captureOwnerOrientation(db, request);
  const view = captureOwnerOrientation(db, { ...request, preview: true });
  const { today, week: other, timing, timeZone, date } = view.excerpts!.preview!;
  expect(view.text).toBe(chat.text);
  expect(today).toHaveLength(2);
  expect(other).toMatchObject([{ status: "asserted deadline", text: "Return the key" }]);
  expect(timing).toEqual(["Today rows 1 & 2 overlap by 15 min"]);
  const lines = (rows: typeof today) =>
    rows.map(({ when, status, text, refs }) => [when, status, text, ...refs]);
  expect(chat.text.split("\n").at(-1)).toBe(
    JSON.stringify({
      zone: timeZone,
      date,
      Today: lines(today),
      "This week": lines(other),
      Timing: timing,
    }),
  );
  expect(JSON.stringify(view.excerpts!.preview)).not.toMatch(
    /Withdrawn booking|priority|subject|source record/,
  );
});

it("keeps a planned slot and a separate deadline with the same live original, never inferring attendance", () => {
  const id = put("Workshop layout", {
    scheduledAt: "2026-03-06T11:00:00+03:00",
    endsAt: "2026-03-06T12:30:00+03:00",
    dueAt: "2026-03-08T15:00:00-04:00",
  });
  const rows = read();
  expect(rows).toMatchObject([
    {
      kind: "scheduled",
      text: "Workshop layout",
      at: Date.parse("2026-03-06T08:00:00Z"),
      until: Date.parse("2026-03-06T09:30:00Z"),
      allDay: false,
      status: "scheduled",
      priority: 65,
      refs: [`source:${id}`],
    },
    {
      kind: "deadline",
      text: "Workshop layout",
      at: Date.parse("2026-03-08T19:00:00Z"),
      status: "asserted",
      priority: 85,
      refs: [`source:${id}`],
    },
  ]);
  expect(rows[1]).not.toHaveProperty("until");
  expect(rows[0]?.subject).not.toBe(rows[1]?.subject);
});

it.each([
  ["2026-03-08", "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z"],
  ["2026-11-01", "2026-11-01T04:00:00Z", "2026-11-02T05:00:00Z"],
])(
  "resolves both midnights of a day-only deadline in the reader zone during %s",
  (sunday, start, end) => {
    put("Send parts list", { dueAt: sunday });
    expect(read(week("America/New_York", sunday))).toMatchObject([
      { at: Date.parse(start), until: Date.parse(end), allDay: true, kind: "deadline" },
    ]);
  },
);

it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])(
  "treats points and exclusive ends at both local week boundaries in %s",
  (zone) => {
    const local = week(zone);
    const stamp = (ms: number) => new Date(ms).toISOString();
    put("Cutoff", { dueAt: stamp(local.weekStart) });
    put("Next week", { dueAt: stamp(local.weekEnd) });
    put("Before", { scheduledAt: "2026-02-01", endsAt: "2026-03-02" });
    put("Return", { scheduledAt: "2026-02-26", endsAt: "2026-03-03" });
    put("Unanchored year", { scheduledAt: "2026-01-01", endsAt: "2027-01-01" });
    put("Fair", { scheduledAt: "2026-03-08", endsAt: "2026-03-09" });
    put("Next day", { scheduledAt: "2026-03-09" });
    put("Previous day", { scheduledAt: "2026-03-01" });
    const rows = read(local);
    expect(rows.map((item) => item.text)).toEqual(["Return", "Cutoff", "Fair"]);
    expect(rows[2]).toMatchObject({ at: local.todayStart, until: local.weekEnd, allDay: true });
  },
);

it("honors slot replacement, retraction, completion and cancellation even with an unchanged body", () => {
  const id = put("Room A", { scheduledAt: "2026-03-03" }, { externalId: "one" });
  expect(read()[0]?.text).toBe("Room A");
  expect(put("Room B", { scheduledAt: "2026-03-06" }, { externalId: "one" })).toBe(id);
  expect(read()).toMatchObject([{ text: "Room B", at: Date.parse("2026-03-06") }]);
  for (const status of ["withdrawn", "finished"]) {
    put("Room B", { scheduledAt: "2026-03-06", status }, { externalId: "one" });
    expect(read()).toEqual([]);
  }
  put("Room B", { scheduledAt: "2026-03-06" }, { externalId: "one" });
  expect(read()).toHaveLength(1);
  put("Room B", {}, { externalId: "one" });
  expect(read()).toEqual([]);
});

it("omits unsupported modalities, unverified interpretations and partial labels", () => {
  for (const modality of ["inferred", "observed"] as const)
    put(
      modality,
      { scheduledAt: "2026-03-03" },
      { slots: [{ slot: "item", start: "scheduledAt", kind: "event", modality }] },
    );
  put("Long ".repeat(40) + "withdrawn", { dueAt: "2026-03-03" });
  put("Hidden\u202Edate", { dueAt: "2026-03-03" });
  db.exec(`INSERT INTO temporal_annotations
    (id,interval_start_ms,interval_end_ms,precision,canonical,sentence,kind,created_by_run,created_at,updated_at)
    VALUES ('first',${week().now},${week().now},'instant','2026-03-08T10:00:00Z','A possible deadline','deadline','test',0,0)`);
  expect(read()).toEqual([]);
});

it("checks exclusions, removed sources, generated documents, changed identity and deletion before exposing labels", () => {
  const date = { dueAt: "2026-03-08" };
  put("Type", date, { source: "omitted:one" });
  put("Account", date, { source: "board:hidden" });
  const kept = put("Included", date, { source: "board:visible" });
  const removed = put("Removed", date, { source: "pending:erase" });
  put("Mirror", { ...date, documentType: KNOWLEDGE_DOCUMENT_TYPE });
  const moved = put("Moved", date);
  const erased = put("Erased", date);
  const edited = put("Changed", date);
  const old = put("Old projection", date);
  put("Tombstone", date);
  db.exec(`INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
    VALUES ('fixture','fixture:board','Tombstone','',1),
           ('fixture','board:visible','Included','sibling',1)`);
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES ('pending:erase',1)");
  db.prepare("UPDATE documents SET source_id='board:visible' WHERE id=?").run(moved);
  db.prepare("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id=?").run(erased);
  db.prepare("UPDATE documents SET source_updated_at='2026-02-15' WHERE id=?").run(edited);
  db.prepare(
    "UPDATE document_temporal_projections SET projected_at='2025-01-01' WHERE document_id=?",
  ).run(old);
  const local = { ...week(), excludedSources: ["omitted", "board:hidden"] };
  expect(read(local).map((item) => item.refs)).toEqual([[`source:${kept}`]]);
  db.prepare("DELETE FROM documents WHERE id IN (?,?)").run(removed, kept);
  expect(read(local)).toEqual([]);
});

it("bounds work before filtering dense rows and keeps the next appointment even after a busy morning", () => {
  put("Before crowd", { scheduledAt: "2026-03-08T07:00:00Z" });
  for (let i = 0; i < 70; i++) put(`Early ${i}`, { scheduledAt: "2026-03-08T08:00:00Z" });
  put("Next", { scheduledAt: "2026-03-08T11:00:00Z" });
  const recording = recordStatements(db);
  try {
    const rows = read();
    expect(rows.at(-1)?.text).toBe("Next");
    expect(rows.length).toBeLessThan(40);
  } finally {
    recording.stop();
  }
  const plans = [...recording.statements].map(([sql, params]) =>
    queryPlan(db, sql, params).join(" "),
  );
  expect(plans.filter((plan) => plan.includes("knowledge_brief_slots"))).toHaveLength(2);
  for (const plan of plans.filter((plan) => plan.includes("knowledge_brief_slots"))) {
    expect(plan).toMatch(
      /SEARCH document_temporal_projections USING (?:COVERING )?INDEX knowledge_brief_slots \(start_ms>\? AND start_ms<\?\)/u,
    );
  }
  expect(plans.join(" ")).toContain("SEARCH p USING INTEGER PRIMARY KEY");
  expect(plans.join(" ")).not.toContain("TEMP B-TREE");
  expect(
    ledgerScans(db, recording.statements, [
      "document_temporal_projections",
      "documents",
      "knowledge_source_revisions",
      "removed_sources",
      "removed_documents",
    ]),
  ).toEqual([]);
  db.exec("UPDATE document_temporal_projections SET status='cancelled' WHERE label LIKE 'Early %'");
  expect(read().map((item) => item.text)).toEqual(["Before crowd", "Next"]);
});

function rsvpCrowd(
  stamp: string,
  n: number,
  state: "no" | "cancelled" | "accepted" = "no",
  source = "fixture:board",
) {
  for (let i = 0; i < n; i++)
    put(
      "Guest " + stamp + "-" + i,
      {
        documentType: "event",
        scheduledAt: stamp,
        extra:
          state === "cancelled"
            ? { status: "cancelled" }
            : { selfResponseStatus: state === "no" ? "declined" : state },
      },
      { source },
    );
}

it.each(["no", "cancelled"] as const)(
  "borrows unused space for a saturated invitation window (%s) without losing the other side of now",
  (status) => {
    rsvpCrowd("2026-03-08T12:00:00Z", 32, status);
    put("Kiln shift", { scheduledAt: "2026-03-08T15:30:00Z" });
    put("Open studio", { scheduledAt: "2026-03-08T07:30:00Z" });
    put("Wheel repair", { scheduledAt: "2026-03-04T07:30:00Z" });
    expect(read().map((row) => row.text)).toEqual(["Wheel repair", "Open studio", "Kiln shift"]);
  },
);

it("recovers from previous and later crowded days, including equal starts at the edge of a sample", () => {
  rsvpCrowd("2026-03-03T11:45:00Z", 8);
  rsvpCrowd("2026-03-06T10:30:00Z", 8, "cancelled");
  put("Paper samples", { scheduledAt: "2026-03-03T08:30:00Z" });
  put("Cloth samples", { scheduledAt: "2026-03-06T15:30:00Z" });
  const w = week("UTC", "2026-03-04");
  expect(read(w).map((row) => row.text)).toEqual(["Paper samples", "Cloth samples"]);
  put("Cloth samples", {
    documentType: "event",
    scheduledAt: "2026-03-06T15:30:00Z",
    extra: { selfResponseStatus: "declined" },
  });
  expect(read(w).map((row) => row.text)).toEqual(["Paper samples"]);
});

it("never spends excluded or live appointments as missed invitations", () => {
  rsvpCrowd("2026-03-08T12:00:00Z", 24, "no", "excluded:board");
  put("Beyond", { scheduledAt: "2026-03-08T17:00:00Z" });
  expect(read({ ...week(), excludedSources: ["excluded"] })).toEqual([]);
  rsvpCrowd("2026-03-08T11:00:00Z", 24, "accepted");
  const full = read();
  expect(full).toHaveLength(24);
  expect(full.some((row) => row.text === "Beyond")).toBe(false);
});

it("can only refill the places that declined invitations spent", () => {
  rsvpCrowd("2026-03-08T10:30:00Z", 23, "accepted");
  rsvpCrowd("2026-03-08T11:00:00Z", 1);
  put("Near", { scheduledAt: "2026-03-08T12:00:00Z" });
  put("Far", { scheduledAt: "2026-03-08T13:00:00Z" });
  const rows = read();
  expect(rows).toHaveLength(24);
  expect(rows.at(-1)?.text).toBe("Near");
});

it("resumes at the exact next slot while sharing spare capacity between crowded ranges", () => {
  rsvpCrowd("2026-03-08T12:00:00Z", 96);
  rsvpCrowd("2026-03-06T12:00:00Z", 12, "cancelled");
  put("Last class", { scheduledAt: "2026-03-06T09:00:00Z" });
  put("Proof copies", { scheduledAt: "2026-03-08T12:00:00Z" });
  // The last copy has an adjacent rowid beyond the exact Number range.
  db.exec("UPDATE document_temporal_projections SET rowid=rowid+(1 << 53)");
  expect(read().map((row) => row.text)).toEqual(["Last class", "Proof copies"]);
});

it.each([119, 120])("reaches the edge of the global sample after %i declines", (count) => {
  rsvpCrowd("2026-03-08T11:00:00Z", count);
  put("Follow-up", { scheduledAt: "2026-03-08T12:00:00Z" });
  expect(read().map((row) => row.text)).toEqual(count === 119 ? ["Follow-up"] : []);
});

it("cannot grow its index work when every day and padding window is full", () => {
  for (let day = 1; day <= 9; day++) {
    rsvpCrowd("2026-03-0" + day + "T10:30:00Z", day === 8 ? 24 : 8);
  }
  rsvpCrowd("2026-03-08T02:30:00Z", 24);
  rsvpCrowd("2026-02-27T10:00:00Z", 8);
  put("Past the limit", { scheduledAt: "2026-03-08T16:00:00Z" });
  expect(read()).toEqual([]);
});

it("unwinds the snapshot on cancellation without returning a partial result", () => {
  put("Sketching class", { scheduledAt: "2026-03-04" });
  rsvpCrowd("2026-03-08T10:30:00Z", 30);
  let checks = 0;
  expect(() =>
    calendarCandidates(db, week(), () => {
      if (++checks === 23) throw new Error("cancelled");
    }),
  ).toThrow("cancelled");
  expect(db.inTransaction).toBe(false);
  // An unclosed SQLite iterator would keep the connection busy.
  db.exec("DELETE FROM document_temporal_projections WHERE label LIKE 'Guest %'");
  expect(read()).toHaveLength(1);
});

it("keeps a later day visible when a busy day fills the front or back of the week", () => {
  for (let i = 0; i < 32; i++) {
    put("Early crowd " + i, { scheduledAt: "2026-03-03T09:00:00Z" });
    put("Late crowd " + i, { scheduledAt: "2026-03-07T09:00:00Z" });
  }
  put("Check kiln", { dueAt: "2026-03-05T11:00:00Z" });
  for (const today of ["2026-03-02", "2026-03-08"]) {
    const rows = read(week("America/New_York", today));
    expect(rows.filter((row) => row.text === "Check kiln")).toHaveLength(1);
    expect(rows.length).toBeLessThanOrEqual(120);
  }
});

it.each(["rsvp", "projection"] as const)(
  "keeps a live brief during indexing but withdraws it on a late %s change",
  async (mutation) => {
    const title = "Ceramics demonstration";
    put(title, {
      documentType: "event",
      scheduledAt: "2026-03-08T15:30:00Z",
      extra: { selfResponseStatus: "accepted" },
    });
    const dataVersion = ownerOrientationVersion(db);
    const dispatchStamp = ownerDispatchStamp(db);
    const now = week().now;
    let reads = 0;
    const context = await prepareTurnContext(
      {
        ownerClock: () => now,
        ownerOrientation: {
          dataVersion,
          dispatchStamp,
          settings: () => ({ excludedSources: [], rootMaxChars: 8000 }),
          read: async (request) => {
            reads++;
            const { text, excerpts, directoryRefs } = captureOwnerOrientation(db, request);
            // Even a second read would see another benign commit.
            db.exec("UPDATE documents SET vocabulary_revision=vocabulary_revision+1");
            return { content: excerpts ?? text, directoryRefs };
          },
        },
      },
      { kind: "operator" },
      "Hello",
      () => true,
      "UTC",
    )!(new AbortController().signal);
    await context.refresh?.();
    const guard = context.guardStart!();
    expect(guard.readSections!().systemPromptSection).toContain(title);
    expect(reads).toBe(1);
    expect(guard()).toBe(true);
    if (mutation === "rsvp")
      db.exec(
        "UPDATE documents SET metadata=json_set(metadata,'$.extra.selfResponseStatus','declined')",
      );
    else db.exec("UPDATE document_temporal_projections SET status='cancelled'");
    expect(read()).toEqual([]);
    expect(guard()).toBe(false);
    expect(await guard.revalidate!()).toBeUndefined();
    expect(context.systemPromptSection).not.toContain(title);
    expect(guard.withoutOptional?.()?.readSections?.().systemPromptSection).not.toContain(title);
  },
);

it("honors a changed RSVP and cancellation on an otherwise active document projection", () => {
  const slot = { documentType: "event", scheduledAt: "2026-03-08T15:30:00Z" };
  for (const [response, expected] of [
    ["accepted", "scheduled"],
    ["needsAction", "invitation"],
    ["tentative", "tentative"],
    ["declined", undefined],
  ] as const) {
    put("Trial", { ...slot, extra: { selfResponseStatus: response } });
    expect(read()[0]?.status).toBe(expected);
  }
  put("Trial", { ...slot, extra: { status: "tentative" } });
  expect(read()[0]?.status).toBe("tentative");
  put("Trial", { ...slot, extra: { status: "cancelled" } });
  expect(read()).toEqual([]);
});

it.each([
  ["active", "observed", "visit"],
  ["active", "inferred", "appointment"],
  ["active", "asserted", "episode"],
  ["completed", "scheduled", "appointment"],
  ["cancelled", "scheduled", "appointment"],
])(
  "ignores a crowded import of %s %s %s slots before sampling each horizon",
  (status, modality, kind) => {
    const appointment = put("Tool fair", { scheduledAt: "2026-03-08T15:30:00Z" });
    const deadline = put("Print labels", { dueAt: "2026-03-06T16:00:00Z" });
    const classify = db.prepare(
      "UPDATE document_temporal_projections SET status=?,modality=?,kind=? WHERE document_id=?",
    );
    for (let i = 0; i < 24; i++) {
      const id = put(`Import ${i}`, {
        scheduledAt: "2026-03-08T11:00:00Z",
        dueAt: "2026-03-06T18:00:00Z",
      });
      classify.run(status, modality, kind, id);
    }
    expect(read().map((r) => r.refs)).toEqual([[`source:${deadline}`], [`source:${appointment}`]]);
  },
);

it("keeps the 120-slot ceiling with a separate local date and no repeated padding rows", () => {
  const w = { ...week(), query: "When is poster lesson tomorrow?" };
  const requested = put("Poster lesson", { scheduledAt: "2026-03-09T14:00:00Z" });
  put(
    "Poster lesson",
    { scheduledAt: "2026-03-09T14:00:00Z", status: "withdrawn" },
    { externalId: "cancelled" },
  );
  put("Studio dinner", { scheduledAt: "2026-03-09T14:00:00Z" });
  put(
    "Poster lesson",
    { scheduledAt: "2026-03-09T22:00:00Z", endsAt: "2026-03-10T03:00:00Z" },
    { externalId: "long" },
  );
  put("Poster lesson", { dueAt: "2026-03-09T17:00:00Z" }, { externalId: "due" });
  expect(read(w).map((row) => row.refs)).toEqual([["source:" + requested]]);
  expect(read()).toEqual([]);
  for (let i = 0; i < 135; i++) put("Print queue " + i, { scheduledAt: "2026-03-08T12:00:00Z" });
  const rows = read(w);
  expect(rows).toHaveLength(13);
  expect(rows.filter((r) => r.text === "Poster lesson")).toHaveLength(1);
  expect(read()).toHaveLength(24);
});

it("reserves timed sessions after local midnight even with many late bookings the previous evening", () => {
  const zone = "America/New_York";
  const w = { ...week(zone), query: "Poster lesson on 2026-03-16" };
  put("Poster lesson", { scheduledAt: "2026-03-16" }, { externalId: "daily" });
  const timed = put("Poster lesson", { scheduledAt: "2026-03-16T04:30:00Z" });
  for (let i = 0; i < 60; i++) put("Printing event " + i, { scheduledAt: "2026-03-16T01:00:00Z" });
  const rows = read(w);
  expect(rows.map((r) => r.text)).toEqual(["Poster lesson", "Poster lesson"]);
  expect(rows[0]?.allDay).toBe(true);
  expect(rows[1]?.refs).toEqual(["source:" + timed]);
});
