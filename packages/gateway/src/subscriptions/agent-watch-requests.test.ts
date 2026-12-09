// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../data/schema.js";
import { listAgentWatchRequests, NOT_COMPILED_VISIBLE_MS } from "./agent-watch-requests.js";
import type { Db } from "../data/types.js";

const NOW = 1_800_000_000_000;
let db: Db;

function compileRun(
  id: string,
  at: number,
  status: "completed" | "failed",
  failureCode: string | null,
  payload: Record<string, unknown>,
) {
  db.prepare(
    `INSERT INTO cognition_runs (id, kind, payload_json, status, attempts, failure_code, next_attempt_at, enqueued_at, completed_at)
     VALUES (?, 'subscription_compile', ?, ?, 1, ?, ?, ?, ?)`,
  ).run(id, JSON.stringify(payload), status, failureCode, at, at, at + 1000);
}

beforeEach(() => {
  db = new Database(":memory:");
  runSchemaSetup(db);
  db.pragma("foreign_keys = OFF");
  db.prepare(
    "INSERT INTO access_principals (id, name, kind, created_at, updated_at, revoked_at) VALUES ('principal-a', 'Assistant', 'interactive', ?, ?, NULL)",
  ).run(NOW, NOW);
  db.prepare(
    "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at, revoked_at) VALUES ('grant-a', 'principal-a', 'Assistant level', ?, ?, NULL)",
  ).run(NOW, NOW);
});

afterEach(() => db.close());

describe("agents' watch requests that are not a watch yet", () => {
  const requester = { kind: "connection", grantId: "grant-a" };

  it("lists compiling requests first, then recent refusals with their fixed sentences", () => {
    compileRun("run_refused", NOW - 60_000, "failed", "refused", {
      request: "An email from a fictional supplier arrives.",
      authoredBy: "integration",
      path: "session",
      requester,
      refusalCodes: ["ambiguous_request"],
    });
    compileRun("run_timeout", NOW - 30_000, "failed", "timed_out", {
      request: "A fictional invoice arrives.",
      authoredBy: "integration",
      path: "session",
      requester,
    });
    const requests = listAgentWatchRequests(
      db,
      [
        {
          grantId: "grant-a",
          requestId: "req-1",
          watchId: "watch-parcel",
          condition: "A fictional parcel ships.",
          label: "Parcel",
          startedAt: NOW - 5_000,
        },
      ],
      NOW,
    );
    expect(requests.map((request) => [request.id, request.status])).toEqual([
      ["req-1", "compiling"],
      ["run_timeout", "failed"],
      ["run_refused", "refused"],
    ]);
    expect(requests[0]).toMatchObject({
      // The page the compiling request opens: its watch's, under the id it will keep.
      watchId: "watch-parcel",
      compileRunId: null,
      label: "Parcel",
      externalAgent: { displayName: "Assistant" },
    });
    expect(requests[2]).toMatchObject({
      compileRunId: "run_refused",
      condition: "An email from a fictional supplier arrives.",
      refusals: [{ code: "ambiguous_request", sentence: expect.any(String) }],
      externalAgent: { displayName: "Assistant" },
    });
  });

  it("leaves out a compile stopped because its watch was deleted", () => {
    compileRun("run_withdrawn", NOW - 10_000, "failed", "withdrawn", {
      request: "A fictional parcel ships.",
      authoredBy: "integration",
      path: "session",
      requester,
    });
    expect(listAgentWatchRequests(db, [], NOW)).toEqual([]);
  });

  it("lists every compile of one connection, each by its own watch id, and which ones wait", () => {
    const conversationKey = "conversation-a";
    const requests = listAgentWatchRequests(
      db,
      [
        {
          grantId: "grant-a",
          requestId: "req-1",
          watchId: "watch-1",
          condition: "A fictional parcel ships.",
          label: null,
          startedAt: NOW - 3_000,
          conversationKey,
        },
        {
          grantId: "grant-a",
          requestId: "req-2",
          watchId: "watch-2",
          condition: "A fictional invoice arrives.",
          label: null,
          startedAt: NOW - 2_000,
          conversationKey,
        },
        {
          grantId: "grant-a",
          requestId: "req-3",
          watchId: "watch-3",
          condition: "A fictional receipt arrives.",
          label: null,
          startedAt: NOW - 1_000,
          conversationKey,
          queuedAhead: 0,
        },
      ],
      NOW,
    );
    expect(
      requests.map((request) => [request.watchId, request.status, request.queuedAhead]),
    ).toEqual([
      ["watch-1", "compiling", undefined],
      ["watch-2", "compiling", undefined],
      ["watch-3", "compiling", 0],
    ]);
    expect(requests[0]).not.toHaveProperty("queuedAhead");
  });

  it("leaves out compiles that made a watch, the operator's own, and old refusals", () => {
    const base = { authoredBy: "integration", path: "session", requester };
    compileRun("run_ok", NOW - 1_000, "completed", null, { ...base, request: "Compiled." });
    compileRun("run_operator", NOW - 1_000, "failed", "refused", {
      request: "The operator's own.",
      authoredBy: "operator",
      path: "session",
      refusalCodes: ["ambiguous_request"],
    });
    compileRun("run_old", NOW - NOT_COMPILED_VISIBLE_MS - 1, "failed", "refused", {
      ...base,
      request: "Too old.",
      refusalCodes: ["ambiguous_request"],
    });
    expect(listAgentWatchRequests(db, [], NOW)).toEqual([]);
  });
  it("shows only the latest outcome of a conversation and hides failures after success", () => {
    const base = {
      authoredBy: "integration",
      path: "session",
      requester,
      conversationKey: "opaque-thread-a",
    };
    compileRun("first", NOW - 90_000, "failed", "refused", {
      ...base,
      request: "A status update arrives.",
      refusalCodes: ["ambiguous_request"],
    });
    compileRun("second", NOW - 60_000, "failed", "refused", {
      ...base,
      request: "A project status update arrives.",
      refusalCodes: ["ambiguous_request"],
      refusalReasons: ["Name the project to watch."],
    });
    expect(listAgentWatchRequests(db, [], NOW).map((r) => r.id)).toEqual(["second"]);
    expect(listAgentWatchRequests(db, [], NOW)[0]?.reasons).toEqual(["Name the project to watch."]);
    compileRun("success", NOW - 30_000, "completed", null, {
      ...base,
      request: "A project status update arrives.",
      backtest: { days: 7, events: 30, firings: 1, totalReaches: 1 },
    });
    expect(listAgentWatchRequests(db, [], NOW)).toEqual([]);
  });

  it("does not collapse unrelated requests or let another connection hide a refusal", () => {
    const base = { authoredBy: "integration", path: "session", requester };
    compileRun("refused-a", NOW - 90_000, "failed", "refused", {
      ...base,
      request: "A status update arrives.",
      refusalCodes: ["ambiguous_request"],
    });
    compileRun("success-b", NOW - 30_000, "completed", null, {
      ...base,
      requester: { kind: "connection", grantId: "grant-b" },
      request: "A status update arrives.",
    });
    compileRun("other-request", NOW - 10_000, "completed", null, {
      ...base,
      request: "An appointment changes.",
    });
    expect(listAgentWatchRequests(db, [], NOW).map((r) => r.id)).toEqual(["refused-a"]);
    expect(
      listAgentWatchRequests(
        db,
        [
          {
            grantId: "grant-a",
            requestId: "retry",
            watchId: "watch-retry",
            condition: "A status update arrives.",
            label: null,
            startedAt: NOW - 1000,
          },
        ],
        NOW,
      ).map((r) => r.id),
    ).toEqual(["retry"]);
  });
});
