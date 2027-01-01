// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The morning brief's input packet: ranked item lines rendered from the day's
 * list, and `hasInputs`, which is true only when the horizon, the ranked
 * observations or loops coming due have something in them.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { upsertDocuments } from "../../db.js";
import { deleteDocumentsByIds } from "../../data/repositories/DocumentRepository.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { advanceKnowledgeOwnerSync } from "../knowledge/owner-sync.js";
import { getKnowledgeNode } from "../knowledge/storage.js";
import { createObservation } from "../storage/observations.js";
import { markMorningBriefSent, replaceMorningBriefItems } from "../storage/morning-brief-items.js";
import { applyTaskCommand, autoApplyTaskChange, readTaskAuthorship } from "../storage/tasks.js";
import { createOpenLoop } from "../storage/open-loops.js";
import { cognitionSpendDay } from "../storage/spend.js";
import { resolveBrainSettings } from "../config.js";
import { morningTaskLinesCurrent } from "./delta-prime.js";
import {
  readDigestInputs,
  renderAutoAppliedTaskLines,
  renderMorningBriefItemLines,
} from "./digest-inputs.js";
import type { DigestHorizon } from "./digest-horizon.js";
import type { TemporalItem } from "@omnesis/core";
import type Database from "better-sqlite3";

const NOW = Date.parse("2026-07-02T10:00:00.000Z");
const DAY = 86_400_000;
const TODAY = "2026-07-02";

let path: string;
let db: Database.Database;

const EMPTY_HORIZON: DigestHorizon = { items: [], timeZone: "UTC", truncated: false };

function horizonWith(label: string): DigestHorizon {
  const item: TemporalItem = {
    id: "proj_1",
    origin: "projection",
    start: new Date(NOW + DAY).toISOString(),
    endExclusive: new Date(NOW + DAY + 3_600_000).toISOString(),
    precision: "instant",
    allDay: false,
    label,
    kind: "appointment",
    modality: "scheduled",
    status: "active",
    projection: {
      sourceId: "calendar:test",
      slot: "calendar",
      projectedAt: new Date(NOW).toISOString(),
      revision: "r1",
    },
  };
  return { items: [item], timeZone: "UTC", truncated: false };
}

function insertDoc(externalId: string, title: string): string {
  upsertDocuments(db, [
    {
      providerId: ProviderId("google"),
      sourceId: SourceId("gmail-test"),
      externalId,
      title,
      content: `Body of ${title}`,
      contentHash: `h-${externalId}`,
      sourceCreatedAt: "2026-07-01T09:00:00.000Z",
      sourceUpdatedAt: "2026-07-01T09:00:00.000Z",
      metadata: { documentType: "email" },
    },
  ]);
  return db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
    .get(externalId)!.id;
}

const settings = () => resolveBrainSettings();

beforeEach(() => {
  path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
});

describe("renderMorningBriefItemLines", () => {
  test("is empty when the day has no list", () => {
    expect(renderMorningBriefItemLines(db, TODAY)).toEqual([]);
  });

  test("renders rank, id, summary, why, window and titled sources in rank order", () => {
    const doc = insertDoc("m1", "Studio Northstar renewal");
    createObservation(
      db,
      {
        id: "obs_a",
        createdByRun: "run_note",
        summary: "The studio lease renewal form is due Friday.",
        why: "Missing it ends the lease.",
        windowStart: Date.parse("2026-07-03T00:00:00.000Z"),
        relevantUntil: Date.parse("2026-07-04T00:00:00.000Z"),
        citations: [doc, "doc_missing"],
      },
      NOW,
    );
    createObservation(
      db,
      { id: "obs_b", createdByRun: "run_note", summary: "A parcel is waiting." },
      NOW,
    );
    replaceMorningBriefItems(db, TODAY, "run_morning", ["obs_b", "obs_a"]);
    expect(renderMorningBriefItemLines(db, TODAY)).toEqual([
      "1. [obs_b] A parcel is waiting.",
      `2. [obs_a] The studio lease renewal form is due Friday. — why: Missing it ends the lease. — from 2026-07-03T00:00:00.000Z, until 2026-07-04T00:00:00.000Z — sources: Studio Northstar renewal (${doc}); untitled (doc_missing)`,
    ]);
  });

  test("leaves out a citation of a source excluded from the Brain", () => {
    const doc = insertDoc("m2", "Studio Northstar invoice");
    createObservation(
      db,
      { id: "obs_c", createdByRun: "r", summary: "Invoice due.", citations: [doc] },
      NOW,
    );
    replaceMorningBriefItems(db, TODAY, "r", ["obs_c"]);
    expect(renderMorningBriefItemLines(db, TODAY, ["gmail-test"])).toEqual([
      "1. [obs_c] Invoice due.",
    ]);
  });

  test("renders a one-sided window", () => {
    createObservation(
      db,
      {
        id: "obs_until",
        createdByRun: "r",
        summary: "Until only.",
        relevantUntil: Date.parse("2026-07-05T00:00:00.000Z"),
      },
      NOW,
    );
    createObservation(
      db,
      {
        id: "obs_from",
        createdByRun: "r",
        summary: "From only.",
        windowStart: Date.parse("2026-07-06T00:00:00.000Z"),
      },
      NOW,
    );
    replaceMorningBriefItems(db, TODAY, "r", ["obs_until", "obs_from"]);
    expect(renderMorningBriefItemLines(db, TODAY)).toEqual([
      "1. [obs_until] Until only. — until 2026-07-05T00:00:00.000Z",
      "2. [obs_from] From only. — from 2026-07-06T00:00:00.000Z",
    ]);
  });

  test("skips an item whose observation no longer exists", () => {
    createObservation(db, { id: "obs_kept", createdByRun: "r", summary: "Kept." }, NOW);
    replaceMorningBriefItems(db, TODAY, "r", ["obs_gone", "obs_kept"]);
    expect(renderMorningBriefItemLines(db, TODAY)).toEqual(["2. [obs_kept] Kept."]);
  });

  test("reads only the requested day", () => {
    createObservation(db, { id: "obs_y", createdByRun: "r", summary: "Yesterday." }, NOW);
    replaceMorningBriefItems(db, "2026-07-01", "r", ["obs_y"]);
    expect(renderMorningBriefItemLines(db, TODAY)).toEqual([]);
  });
});

describe("readDigestInputs", () => {
  test("disabled Tasks contribute neither due work nor task-linked observations", () => {
    createOpenLoop(
      db,
      {
        id: "loop_hidden",
        createdByRun: "run_seed",
        title: "Hidden task title",
        confidence: 1,
        importance: 1,
        deadline: { type: "on_day", date: TODAY },
      },
      NOW,
    );
    createObservation(
      db,
      {
        id: "obs_hidden",
        createdByRun: "run_seed",
        summary: "Hidden task update",
        relatedLoopIds: ["loop_hidden"],
      },
      NOW,
    );
    replaceMorningBriefItems(db, TODAY, "run_seed", ["obs_hidden"]);
    const inputs = readDigestInputs(db, NOW, settings(), EMPTY_HORIZON, TODAY, false);
    expect(inputs.hasInputs).toBe(false);
    expect(inputs.deltaPrime).toBe("");
    expect(inputs.itemLines).toEqual([]);
    expect(inputs.autoAppliedLines).toEqual([]);
  });

  test("nothing anywhere: no inputs", () => {
    const inputs = readDigestInputs(db, NOW, settings(), EMPTY_HORIZON, TODAY);
    expect(inputs).toMatchObject({ horizonLines: [], itemLines: [], hasInputs: false });
  });

  test("a horizon entry alone is an input", () => {
    const inputs = readDigestInputs(db, NOW, settings(), horizonWith("Dentist visit"), TODAY);
    expect(inputs.horizonLines).toHaveLength(1);
    expect(inputs.horizonLines[0]).toContain("Dentist visit");
    expect(inputs.hasInputs).toBe(true);
  });

  test("a ranked observation alone is an input", () => {
    createObservation(db, { id: "obs_1", createdByRun: "r", summary: "Ranked." }, NOW);
    replaceMorningBriefItems(db, TODAY, "r", ["obs_1"]);
    const inputs = readDigestInputs(db, NOW, settings(), EMPTY_HORIZON, TODAY);
    expect(inputs.itemLines).toEqual(["1. [obs_1] Ranked."]);
    expect(inputs.hasInputs).toBe(true);
  });

  test("an open observation not on today's list is not an input", () => {
    createObservation(db, { id: "obs_unranked", createdByRun: "r", summary: "Held back." }, NOW);
    expect(readDigestInputs(db, NOW, settings(), EMPTY_HORIZON, TODAY).hasInputs).toBe(false);
    const packet = readDigestInputs(db, NOW, settings(), horizonWith("Workshop"), TODAY);
    expect(packet.hasInputs).toBe(true);
    expect(packet.deltaPrime).not.toContain("Held back.");
  });

  test("a loop coming due alone is an input", () => {
    createOpenLoop(
      db,
      {
        id: "loop_due",
        createdByRun: "r",
        title: "Return the library books",
        confidence: 0.8,
        importance: 0.5,
        deadline: cognitionSpendDay(NOW),
      },
      NOW - 20 * DAY,
    );
    const inputs = readDigestInputs(db, NOW, settings(), EMPTY_HORIZON, TODAY);
    expect(inputs.deltaPrime).toContain("Return the library books");
    expect(inputs.hasInputs).toBe(true);
  });

  test("a deleted original removes a suggestion from the brief throughout review", () => {
    const doc = insertDoc("notice", "Return the telescope");
    const task = {
      id: "suggestion",
      createdByRun: "r",
      title: "Return the telescope",
      confidence: 0.8,
      importance: 1,
      deadline: TODAY,
      docs: [doc],
    };
    createOpenLoop(db, task, NOW);
    const cfg = { ...settings(), primeMaxLoops: 1 };
    const read = () => readDigestInputs(db, NOW, cfg, EMPTY_HORIZON, TODAY);
    const draft = read();
    expect(draft.hasInputs).toBe(true);
    expect(draft.deltaPrime).toContain(task.title);
    const excluded = { ...cfg, excludedSources: ["gmail-test"] };
    expect(readDigestInputs(db, NOW, excluded, EMPTY_HORIZON, TODAY).hasInputs).toBe(false);
    expect(morningTaskLinesCurrent(db, draft.taskLines!, excluded)).toBe(false);
    db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES(?,?)").run("gmail-test", NOW);
    expect(read().hasInputs).toBe(false);
    expect(morningTaskLinesCurrent(db, draft.taskLines!, cfg)).toBe(false);
    db.prepare("DELETE FROM removed_sources WHERE id=?").run("gmail-test");
    expect(deleteDocumentsByIds(db, [doc])).toEqual([doc]);
    expect(read().hasInputs).toBe(false);
    expect(read().deltaPrime).not.toContain(task.title);
    expect(morningTaskLinesCurrent(db, draft.taskLines!, cfg)).toBe(false);

    createOpenLoop(
      db,
      {
        ...task,
        id: "current",
        title: "Post the ballot",
        docs: [],
        deadline: cognitionSpendDay(NOW + DAY),
        importance: 0.1,
      },
      NOW,
    );
    const checkSelection = () => {
      const packet = read();
      expect(packet.hasInputs).toBe(true);
      expect(packet.deltaPrime).toContain("Post the ballot");
      expect(packet.deltaPrime).not.toContain("additional due");
      expect(packet.deltaPrime).not.toContain(task.title);
    };
    checkSelection();
    advanceKnowledgeOwnerSync(db, 10, NOW);
    expect(getKnowledgeNode(db, task.id)?.validity).toBe("stale");
    checkSelection();
  });

  test("source review keeps deadlines the owner created or accepted", () => {
    const doc = insertDoc("permit", "Update the permit");
    const task = {
      createdByRun: "r",
      title: "Update the permit",
      confidence: 0.8,
      importance: 1,
      deadline: TODAY,
      docs: [doc],
    };
    createOpenLoop(db, { ...task, id: "created", origin: "user" }, NOW);
    createOpenLoop(db, { ...task, id: "accepted" }, NOW);
    const accept = {
      surface: "tasks",
      runId: "user:tasks",
      kind: "accept",
      id: "accepted",
    } as const;
    expect(applyTaskCommand(db, accept, NOW).ok).toBe(true);
    expect(deleteDocumentsByIds(db, [doc])).toEqual([doc]);
    const read = () => readDigestInputs(db, NOW, settings(), EMPTY_HORIZON, TODAY);
    const draft = read();
    expect(draft.hasInputs).toBe(true);
    expect(draft.taskLines!.lines.map(({ id }) => id)).toEqual(["accepted", "created"]);
    advanceKnowledgeOwnerSync(db, 10, NOW);
    expect(read().taskLines).toEqual(draft.taskLines);
    expect(morningTaskLinesCurrent(db, draft.taskLines!, settings())).toBe(true);
  });

  test("a loop merely touched recently is context, never a reason to send", () => {
    createOpenLoop(
      db,
      {
        id: "loop_touched",
        createdByRun: "r",
        title: "Compare insurance quotes",
        confidence: 0.8,
        importance: 0.5,
      },
      NOW - 3_600_000,
    );
    const inputs = readDigestInputs(db, NOW, settings(), EMPTY_HORIZON, TODAY);
    expect(inputs.deltaPrime).toContain("Compare insurance quotes");
    expect(inputs.hasInputs).toBe(false);
  });
});

describe("renderAutoAppliedTaskLines", () => {
  function userTask(id: string, title: string, at: number): void {
    applyTaskCommand(
      db,
      { surface: "tasks", runId: "user:tasks", kind: "create", id, origin: "user", title },
      at,
    );
  }

  function autoComplete(id: string, reason: string, at: number): number {
    const result = autoApplyTaskChange(
      db,
      id,
      {
        kind: "complete",
        reason,
        evidence: [],
        runId: "run_1",
        basedOnSeq: readTaskAuthorship(db, id).latestEventSeq,
      },
      at,
    );
    if (!result.applied) throw new Error(`not applied: ${result.reason}`);
    return result.seq;
  }

  test("lists the changes since the last brief, leaving out undone ones", () => {
    userTask("loop_old", "Renew the bike insurance", NOW - 3 * DAY);
    autoComplete("loop_old", "The insurer confirmed the renewal.", NOW - 2 * DAY);
    markMorningBriefSent(
      db,
      { day: "2026-07-01", runId: "r", conversationId: "c", messageId: "m" },
      NOW - DAY,
    );
    userTask("loop_paid", "Pay the window cleaner", NOW - 3 * DAY);
    autoComplete("loop_paid", "The receipt says it was paid in full.", NOW - 3_600_000);
    userTask("loop_undone", "Return the hedge trimmer", NOW - 3 * DAY);
    const seq = autoComplete("loop_undone", "The library logged the return.", NOW - 1_800_000);
    applyTaskCommand(
      db,
      { surface: "tasks", runId: "user:tasks", kind: "undo", seq },
      NOW - 900_000,
    );

    expect(renderAutoAppliedTaskLines(db, NOW)).toEqual([
      "- Marked done: Pay the window cleaner — The receipt says it was paid in full.",
    ]);
    // Context for the brief, never a reason to send one.
    const inputs = readDigestInputs(db, NOW, settings(), EMPTY_HORIZON, TODAY);
    expect(inputs.autoAppliedLines).toHaveLength(1);
    expect(inputs.hasInputs).toBe(false);
  });

  test("only displayed automatic changes invalidate a draft when undone", () => {
    const changes = Array.from({ length: 11 }, (_, index) => {
      const id = `entry-${index}`;
      userTask(id, `Archive entry ${index}`, NOW);
      return autoComplete(id, "Filed.", NOW);
    });
    const inputs = readDigestInputs(db, NOW, settings(), horizonWith("Workshop"), TODAY);
    expect(inputs.autoAppliedLines).toHaveLength(11);
    expect(inputs.autoAppliedLines.at(-1)).toBe("- … and 1 more");
    expect(inputs.autoAppliedLines.join("\n")).not.toContain("Archive entry 0");
    const current = () => morningTaskLinesCurrent(db, inputs.taskLines!, settings());
    const undo = (seq: number) =>
      applyTaskCommand(db, { surface: "tasks", runId: "user:tasks", kind: "undo", seq }, NOW);
    expect(current()).toBe(true);
    expect(undo(changes[0]!).ok).toBe(true);
    expect(current()).toBe(true);
    expect(undo(changes[1]!).ok).toBe(true);
    expect(current()).toBe(false);
  });

  test("before the first brief, looks back one day", () => {
    userTask("loop_a", "Book the bike service", NOW - 3 * DAY);
    autoComplete("loop_a", "The shop confirmed the booking.", NOW - 2 * DAY);
    userTask("loop_b", "Send the Q4 budget review", NOW - 3 * DAY);
    autoComplete("loop_b", "The review was sent.", NOW - 3_600_000);
    expect(renderAutoAppliedTaskLines(db, NOW)).toEqual([
      "- Marked done: Send the Q4 budget review — The review was sent.",
    ]);
  });
});
