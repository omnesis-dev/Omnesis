// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createLogger } from "@omnesis/core";
import { createDatabase, deleteDocumentForUser } from "../../db.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { purgeKnowledgeOwner } from "../knowledge/storage-owner-purge.js";
import { isKnowledgeEvidenceReadable } from "../knowledge/storage-source-fence.js";
import { ledgerScans, recordStatements } from "../knowledge/test-utils.js";
import {
  createObservation,
  getObservation,
  pruneClosedObservations,
} from "../storage/observations.js";
import {
  getSentMorningBrief,
  listMorningBriefReferences,
  markMorningBriefSent,
  replaceMorningBriefItems,
} from "../storage/morning-brief-items.js";
import { pendingMorningDeliveries, prepareMorningDelivery } from "../storage/morning-delivery.js";
import { readDailyBriefDetail } from "./brief-detail.js";
import { recoverMorningDeliveries } from "./morning-brief.js";
import { redactTaintedMorningBriefs } from "./redaction.js";
import type Database from "better-sqlite3";

const NOW = Date.parse("2026-03-10T07:00:00Z");
const log = createLogger("test").child("redaction");
let path: string;
let db: Database.Database;

beforeEach(() => {
  path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
  const iso = new Date(NOW - 86_400_000).toISOString();
  for (const id of ["doc_kept", "doc_gone"])
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
         source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES (?, 'p', 's', ?, 'Club newsletter', 'body', 'h', ?, ?, ?, ?)`,
    ).run(id, id, iso, iso, iso, iso);
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
});

function sendBrief(day: string, messageId: string, observations: Array<[string, string]>) {
  for (const [id, doc] of observations)
    createObservation(
      db,
      { id, createdByRun: "run_1", summary: `About ${doc}`, citations: [doc] },
      NOW - 3_600_000,
    );
  replaceMorningBriefItems(
    db,
    day,
    "run_d",
    observations.map(([id]) => id),
  );
  markMorningBriefSent(db, { day, runId: "run_d", conversationId: "conv_brief", messageId }, NOW);
}

function sweep(redact = async () => true) {
  const redacted: string[] = [];
  const result = redactTaintedMorningBriefs({
    db,
    writeGate: directWriteGate(db),
    getConversations: () => ({
      redactMorningBrief: async (_conversation, messageId) => {
        redacted.push(messageId);
        return redact();
      },
    }),
    log,
  });
  return { result, redacted };
}

test("a brief whose observation was privacy-deleted is redacted once", async () => {
  sendBrief("2026-03-10", "msg_1", [
    ["obs_kept", "doc_kept"],
    ["obs_gone", "doc_gone"],
  ]);
  sendBrief("2026-03-11", "msg_2", [["obs_other", "doc_kept"]]);
  purgeKnowledgeOwner(db, "observation", "obs_gone");
  const first = sweep();
  expect(await first.result).toBe(1);
  expect(first.redacted).toEqual(["msg_1"]);
  const second = sweep();
  expect(await second.result).toBe(0);
});

test("an observation retired by age does not taint its brief", async () => {
  sendBrief("2026-03-10", "msg_1", [["obs_old", "doc_kept"]]);
  expect(pruneClosedObservations(db, NOW + 1, NOW + 2, 10).ids).toEqual(["obs_old"]);
  expect(await sweep().result).toBe(0);
});

test("nothing happens while the conversation side is not running", async () => {
  sendBrief("2026-03-10", "msg_1", [["obs_gone", "doc_gone"]]);
  purgeKnowledgeOwner(db, "observation", "obs_gone");
  const result = await redactTaintedMorningBriefs({
    db,
    writeGate: directWriteGate(db),
    getConversations: () => null,
    log,
  });
  expect(result).toBe(0);
  expect(await sweep().result).toBe(1);
});

const delivery = {
  day: "2026-03-10",
  runId: "run_original",
  conversationId: "conv_brief",
  messageId: "msg_original",
};

function interruptDelivery(omitted: boolean) {
  const rankedObservationIds = ["obs_erased", "obs_shown"];
  for (const id of [...rankedObservationIds, "obs_replacement"])
    createObservation(db, { id, createdByRun: "run_note", summary: id }, NOW - 1);
  replaceMorningBriefItems(db, delivery.day, delivery.runId, rankedObservationIds);
  expect(
    prepareMorningDelivery(
      db,
      {
        ...delivery,
        rankedObservationIds,
        omittedObservationIds: omitted ? ["obs_erased"] : [],
        referenceDocumentIds: ["doc_kept"],
      },
      NOW,
    ),
  ).toBe(true);
  purgeKnowledgeOwner(db, "observation", "obs_erased");
  replaceMorningBriefItems(db, delivery.day, "run_retry", ["obs_replacement"]);
}

test.each([false, true])(
  "erasure during interrupted delivery redacts the published message without another digest (omitted: %s)",
  async (omitted) => {
    interruptDelivery(omitted);
    db.close();
    db = createDatabase(path);
    const first = sweep();
    expect(await first.result).toBe(1);
    expect(first.redacted).toEqual([delivery.messageId]);
    expect(getSentMorningBrief(db, delivery.day)).toMatchObject({ ...delivery, sentAt: NOW });
    expect(pendingMorningDeliveries(db)).toEqual([]);
    expect(listMorningBriefReferences(db, delivery)).toEqual([]);
    expect(readDailyBriefDetail(db, delivery).items).toEqual([]);
    expect(getObservation(db, "obs_erased")).toBeNull();
    expect(getObservation(db, "obs_shown")?.shippedMessageId).toBe(delivery.messageId);
    expect(getObservation(db, "obs_replacement")?.state).toBe("live");
    expect(await sweep().result).toBe(0);
  },
);

test("a missing transcript stays pending and a failed edit after recovery is retried", async () => {
  interruptDelivery(false);
  expect(await sweep(async () => false).result).toBe(0);
  expect(getSentMorningBrief(db, delivery.day)).toBeNull();
  expect(pendingMorningDeliveries(db)).toHaveLength(1);
  expect(getObservation(db, "obs_shown")?.state).toBe("live");
  await recoverMorningDeliveries(
    db,
    {
      publishedMorningBriefs: async () => new Map([[delivery.day, delivery.messageId]]),
      appendMorningBrief: vi.fn(),
    },
    directWriteGate(db).markMorningBriefSent,
  );
  const warning = vi.spyOn(log, "warn").mockImplementation(() => {});
  try {
    const busy = sweep(async () => {
      throw new Error("conversation busy");
    });
    expect(await busy.result).toBe(0);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining(delivery.messageId));
    expect(listMorningBriefReferences(db, delivery)).toEqual(["doc_kept"]);
  } finally {
    warning.mockRestore();
  }
  expect(await sweep().result).toBe(1);
  expect(listMorningBriefReferences(db, delivery)).toEqual([]);
});

test("a failed writer leaves the original receipt for the next sweep", async () => {
  interruptDelivery(false);
  db.exec(`CREATE TRIGGER refuse_send BEFORE INSERT ON morning_briefs
    BEGIN SELECT RAISE(ABORT, 'send failed'); END`);
  const warning = vi.spyOn(log, "warn").mockImplementation(() => {});
  try {
    expect(await sweep().result).toBe(0);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("send failed"));
    expect(pendingMorningDeliveries(db)).toMatchObject([delivery]);
    expect(getSentMorningBrief(db, delivery.day)).toBeNull();
  } finally {
    warning.mockRestore();
  }
  db.exec("DROP TRIGGER refuse_send");
  expect(await sweep().result).toBe(1);
  expect(pendingMorningDeliveries(db)).toHaveLength(0);
  expect(getSentMorningBrief(db, delivery.day)).toMatchObject(delivery);
  expect(getObservation(db, "obs_replacement")?.state).toBe("live");
});

test("the sweep crosses intact pages and redacts each affected day once using indexed reads", async () => {
  interruptDelivery(false);
  db.transaction(() => {
    for (let day = 10; day <= 30; day++) {
      sendBrief(`2026-04-${day}`, `msg_${day}`, [
        [`obs_${day}`, "doc_kept"],
        [`other_${day}`, "doc_kept"],
      ]);
    }
    for (const id of ["obs_19", "other_19", "obs_30"]) purgeKnowledgeOwner(db, "observation", id);
  })();
  const trace = recordStatements(db);
  const first = sweep();
  try {
    expect(await first.result).toBe(3);
    expect(first.redacted.sort()).toEqual(["msg_19", "msg_30", delivery.messageId]);
  } finally {
    trace.stop();
  }
  expect(
    ledgerScans(db, trace.statements, [
      "morning_briefs",
      "morning_brief_items",
      "observations",
      "observation_outcomes",
    ]),
  ).toEqual([]);
  expect(await sweep().result).toBe(0);
});

test("deleting a direct source removes its evidence link and keeps the historical brief", async () => {
  markMorningBriefSent(db, { ...delivery, referenceDocumentIds: ["doc_gone"] }, NOW);
  expect(readDailyBriefDetail(db, delivery).references).toMatchObject([{ id: "doc_gone" }]);
  expect(deleteDocumentForUser(db, "p", "s", "doc_gone")).toEqual(["doc_gone"]);
  expect(isKnowledgeEvidenceReadable(db, "doc_gone")).toBe(false);
  expect(readDailyBriefDetail(db, delivery)).toEqual({
    sentAt: new Date(NOW).toISOString(),
    items: [],
  });
  const pass = sweep();
  expect(await pass.result).toBe(0);
  expect(pass.redacted).toEqual([]);
  expect(getSentMorningBrief(db, delivery.day)).toMatchObject(delivery);
});
