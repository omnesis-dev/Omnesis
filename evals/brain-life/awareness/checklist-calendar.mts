// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnalyticsDb } from "@omnesis/gateway/src/analytics-db.js";
import type { AnalyticsTableSchema } from "@omnesis/source-sdk";
import type Database from "better-sqlite3";

const schema: AnalyticsTableSchema = {
  tableName: "lending_calendar",
  displayName: "Visitor sessions",
  description: "Appointments and invitations at the lending desk",
  columns: [
    { name: "id", type: "VARCHAR", description: "Event" },
    { name: "title", type: "VARCHAR", description: "Label" },
    { name: "starts", type: "TIMESTAMPTZ", description: "Start" },
    { name: "ends", type: "TIMESTAMPTZ", description: "Exclusive end" },
    { name: "status", type: "VARCHAR", description: "Organizer's status" },
  ],
  primaryKey: ["id"],
  semanticTimeColumn: "starts",
  record: { titleColumns: ["title"], keyColumns: ["starts", "ends"] },
  boundDocument: { externalIdColumns: ["id"] },
  temporalProjection: {
    slot: "calendar",
    start: "$semanticTime",
    end: "ends",
    label: "title",
    kind: "appointment",
    modality: "scheduled",
    status: { from: "status", map: { cancelled: "cancelled" }, default: "active" },
  },
};

// Only the live document knows the owner's RSVP. Reconstruct the corresponding
// analytics feed for this stage and let DuckDB materialize its own projections.
export async function openSchedule(sqlite: Database.Database, sourceId: string, expected: number) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-test-lending-"));
  const db = new AnalyticsDb(join(dir, "calendar.db"), {
    maxPoolSize: 1,
    threads: 1,
    memoryLimitMiB: 256,
  });
  const close = async () => {
    try {
      await db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  try {
    const records = sqlite
      .prepare<[string], Record<string, unknown>>(
        `
   SELECT external_id id,title,json_extract(metadata,'$.extra.start') starts,
   json_extract(metadata,'$.extra.end') ends,json_extract(metadata,'$.extra.status') status
   FROM documents WHERE source_id=?
  `,
      )
      .all(sourceId);
    if (records.length !== expected) throw Error("Calendar document count mismatch");
    await db.open();
    await db.ingestPage({ tableName: schema.tableName, sourceId, schema, records });
    const all = await db.queryTemporalProjections({
      fromMs: Date.parse("2026-04-01"),
      toMs: Date.parse("2026-05-01"),
    });
    if (all.length !== expected || all.some((row) => !row.documentExternalId))
      throw Error("Missing calendar bindings");
    return { db, close };
  } catch (error) {
    await close();
    throw error;
  }
}
