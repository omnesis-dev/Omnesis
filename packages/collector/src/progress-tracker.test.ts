// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { ProgressTracker } from "./progress-tracker.js";
import type { SourceStatus } from "./source-lifecycle.js";

function syncingStatus(): SourceStatus {
  return {
    sourceId: "claude-code:local",
    providerId: "claude-code",
    sourceName: "Sessions",
    state: "syncing",
  };
}

describe("ProgressTracker.reportPage", () => {
  test("a page with a total keeps the source's own position, even when it wrote nothing", () => {
    const status = syncingStatus();
    const tracker = new ProgressTracker(() => {}, 0);

    // A pass re-checking files that hold no new content walks them all and
    // writes no document; its position still advances.
    tracker.reportPage(status, { phase: "incremental", total: 40, processed: 10 }, 0);
    expect(status.progress).toMatchObject({ processed: 10, total: 40, percentComplete: 25 });

    tracker.reportPage(status, { phase: "incremental", total: 40, processed: 40 }, 0);
    expect(status.progress).toMatchObject({ processed: 40, total: 40, percentComplete: 100 });
  });

  test("a page with a total is not completed early by items that write several documents", () => {
    const status = syncingStatus();
    const tracker = new ProgressTracker(() => {}, 0);

    // Ten files of forty, each written as several day documents.
    tracker.reportPage(status, { phase: "bootstrap", total: 40, processed: 10 }, 55);
    expect(status.progress).toMatchObject({ processed: 10, total: 40, percentComplete: 25 });
  });

  test("the percentage is derived from the position, never taken from a stale source value", () => {
    const status = syncingStatus();
    const tracker = new ProgressTracker(() => {}, 0);

    tracker.reportPage(
      status,
      { phase: "incremental", total: 200, processed: 50, percentComplete: 90 },
      0,
    );
    expect(status.progress?.percentComplete).toBe(25);
  });

  test("a position past the total is held at the total", () => {
    const status = syncingStatus();
    const tracker = new ProgressTracker(() => {}, 0);

    tracker.reportPage(status, { phase: "incremental", total: 10, processed: 12 }, 0);
    expect(status.progress).toMatchObject({ processed: 10, total: 10, percentComplete: 100 });

    tracker.reportPage(status, { phase: "incremental", total: 10, processed: -3 }, 0);
    expect(status.progress).toMatchObject({ processed: 0, percentComplete: 0 });
  });

  test("a page without a total counts the documents the pass has written", () => {
    const status = syncingStatus();
    const tracker = new ProgressTracker(() => {}, 0);

    tracker.reportPage(status, { phase: "bootstrap", processed: 3 }, 120);
    expect(status.progress?.processed).toBe(120);
    expect(status.progress?.percentComplete).toBeUndefined();
  });

  test("a zero total has no percentage", () => {
    const status = syncingStatus();
    const tracker = new ProgressTracker(() => {}, 0);

    tracker.reportPage(status, { phase: "incremental", total: 0, processed: 0 }, 0);
    expect(status.progress).toMatchObject({ processed: 0, total: 0 });
    expect(status.progress?.percentComplete).toBeUndefined();
  });
});

test("a persisted cumulative position survives a new attempt without a total", () => {
  const status = syncingStatus();
  new ProgressTracker(() => {}, 0).reportPage(
    status,
    { phase: "bootstrap", processed: 410, cumulative: true },
    10,
  );
  expect(status.progress?.processed).toBe(410);
});
