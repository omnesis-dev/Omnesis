// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LogLevel, setLogFile, setLogLevel } from "@omnesis/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createIndexDatabase, EMBEDDING_DIM, upsertChunks } from "../indexer/db.js";
import { bm25Search } from "./bm25.js";
import { LexicalIndex, type LexicalIndexAlert } from "./lexical-index.js";
import { LexicalIndexService } from "./lexical-index-service.js";
import { closeTempDb } from "./test-utils.js";
import type Database from "better-sqlite3";
import type { LexicalIndexData, LexicalIndexSource } from "./lexical-index-data.js";
import type { LexicalIndexBuild } from "../workers/lexical-index-build.js";

function fakeData(docCount: number, changeSeq: number, version = 0): LexicalIndexData {
  return {
    version,
    tokenize: "porter unicode61 remove_diacritics 2",
    docCount,
    changeSeq,
    avgLength: 10,
    rowids: new Uint32Array(0),
    lengthNorm: new Float64Array(0),
    termBytes: new Uint8Array(0),
    termStart: new Uint32Array(1),
    postingStart: new Uint32Array(1),
    postingDoc: new Uint32Array(0),
    postingFreq: new Uint16Array(0),
  };
}

function scriptedBuilds(results: Array<LexicalIndexData | Error>) {
  const started: number[] = [];
  const sources: LexicalIndexSource[] = [];
  const build = (source: LexicalIndexSource): LexicalIndexBuild => {
    started.push(Date.now());
    sources.push(source);
    const next = results.shift() ?? new Error("no more builds scripted");
    const done =
      next instanceof Error ? Promise.reject(next) : Promise.resolve({ data: next, ms: 1 });
    done.catch(() => {});
    return { done, terminate: async () => {} };
  };
  return { build, started, sources };
}

describe("LexicalIndexService", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("publishes the first build and rebuilds once the corpus has grown enough", async () => {
    const published: number[] = [];
    let newer = 0;
    const { build, started } = scriptedBuilds([fakeData(1000, 1000), fakeData(1030, 1030)]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => 0,
      countChanges: () => newer,
      publish: (d) => published.push(d.docCount),
      changeFraction: 0.02,
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toEqual([1000]);

    newer = 10; // 1% growth: not yet
    await vi.advanceTimersByTimeAsync(1000);
    expect(started).toHaveLength(1);

    newer = 30; // 3% growth: rebuild
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([1000, 1030]);
    await service.stop();
  });

  test("rebuilds an index past its maximum age even without growth", async () => {
    const published: number[] = [];
    const { build } = scriptedBuilds([fakeData(5, 5), fakeData(5, 5)]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => published.push(d.docCount),
      maxAgeMs: 5000,
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(4000);
    expect(published).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(published).toHaveLength(2);
    await service.stop();
  });

  test("a failed build publishes nothing and the next check retries", async () => {
    const published: number[] = [];
    const { build, started } = scriptedBuilds([new Error("disk went away"), fakeData(7, 7)]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => published.push(d.docCount),
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(started).toHaveLength(2);
    expect(published).toEqual([7]);
    await service.stop();
  });

  test("a stop while a build runs terminates it and publishes nothing", async () => {
    const published: number[] = [];
    let terminated = false;
    let finish!: (v: { data: LexicalIndexData; ms: number }) => void;
    const service = new LexicalIndexService({
      build: () => ({
        done: new Promise((resolve) => (finish = resolve)),
        terminate: async () => {
          terminated = true;
        },
      }),
      switchVersion: async () => true,
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => published.push(d.docCount),
    });
    service.start();
    await service.stop();
    finish({ data: fakeData(3, 3), ms: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(terminated).toBe(true);
    expect(published).toEqual([]);
  });

  test("never runs two builds at once", async () => {
    let builds = 0;
    const service = new LexicalIndexService({
      build: () => {
        builds++;
        return { done: new Promise(() => {}), terminate: async () => {} };
      },
      switchVersion: async () => true,
      activeVersion: () => 0,
      countChanges: () => 1_000_000,
      publish: () => {},
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(builds).toBe(1);
    await service.stop();
  });

  test("a change count that fails is logged and later checks continue", async () => {
    const published: number[] = [];
    let calls = 0;
    const { build } = scriptedBuilds([fakeData(100, 1), fakeData(100, 2)]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => 0,
      countChanges: () => {
        calls++;
        if (calls === 1) throw new Error("database is locked");
        return 50;
      },
      publish: (d) => published.push(d.changeSeq),
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toBe(2);
    expect(published).toEqual([1, 2]);
    await service.stop();
  });

  test("failed builds back off exponentially", async () => {
    const { build, started } = scriptedBuilds([
      new Error("first"),
      new Error("second"),
      new Error("third"),
    ]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: () => {},
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000); // retry after one interval
    expect(started).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000); // backing off: two intervals now
    expect(started).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(started).toHaveLength(3);
    await service.stop();
  });
});

describe("LexicalIndexService.prepareSwitch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("builds the new version's in-memory index first, then switches, then publishes it", async () => {
    const events: string[] = [];
    const { build, sources } = scriptedBuilds([fakeData(10, 10, 0), fakeData(10, 12, 1)]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async (version) => {
        events.push(`switch ${version}`);
        return true;
      },
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => events.push(`publish ${d.version}`),
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    await service.prepareSwitch(1);
    expect(sources).toEqual(["active", "building"]);
    expect(events).toEqual(["publish 0", "switch 1", "publish 1"]);
    await service.stop();
  });

  test("publishes nothing when the rebuild was superseded before its switch", async () => {
    const published: number[] = [];
    const { build } = scriptedBuilds([fakeData(10, 10, 0), fakeData(10, 12, 1)]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async () => false,
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => published.push(d.version),
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    await service.prepareSwitch(1);
    expect(published).toEqual([0]);
    await service.stop();
  });

  test("keeps the current index when the switch fails, and retries on the next report", async () => {
    const published: number[] = [];
    let attempts = 0;
    const { build } = scriptedBuilds([
      fakeData(10, 10, 0),
      fakeData(10, 12, 1),
      fakeData(10, 13, 1),
    ]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async () => {
        attempts++;
        if (attempts === 1) throw new Error("worker restarting");
        return true;
      },
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => published.push(d.version),
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    await service.prepareSwitch(1);
    expect(published).toEqual([0]);
    await service.prepareSwitch(1);
    expect(published).toEqual([0, 1]);
    await service.stop();
  });

  test("switches without the new in-memory index after repeated build failures", async () => {
    const events: string[] = [];
    const { build } = scriptedBuilds([
      fakeData(10, 10, 0),
      new Error("out of memory"),
      new Error("out of memory"),
      new Error("out of memory"),
      fakeData(10, 20, 1),
    ]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async (version) => {
        events.push(`switch ${version}`);
        return true;
      },
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => events.push(`publish ${d.version}`),
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    await service.prepareSwitch(1);
    await service.prepareSwitch(1);
    expect(events).toEqual(["publish 0"]);
    await service.prepareSwitch(1);
    await vi.advanceTimersByTimeAsync(0);
    // Switched without it; the regular build of the new active index follows.
    expect(events).toEqual(["publish 0", "switch 1", "publish 1"]);
    await service.stop();
  });

  test("a report that arrives while a switch is being prepared waits for it, then finds nothing to do", async () => {
    let active = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const builds: LexicalIndexSource[] = [];
    const service = new LexicalIndexService({
      build: (source) => {
        builds.push(source);
        const done = gate.then(() => ({
          data: fakeData(10, 10, source === "active" ? 0 : 1),
          ms: 1,
        }));
        return { done, terminate: async () => {} };
      },
      switchVersion: async (version) => {
        active = version;
        return true;
      },
      activeVersion: () => active,
      countChanges: () => 0,
      publish: () => {},
      checkIntervalMs: 1000,
    });
    const first = service.prepareSwitch(1);
    await service.prepareSwitch(1);
    expect(builds).toEqual(["building"]);
    release();
    await first;
    await vi.advanceTimersByTimeAsync(0);
    // The waiting report ran once the switch finished and found version 1 active.
    expect(builds).toEqual(["building"]);
    await service.stop();
  });

  test("a report that arrives during the startup build is prepared as soon as it finishes", async () => {
    const events: string[] = [];
    let finishStartup!: () => void;
    const startup = new Promise<void>((resolve) => (finishStartup = resolve));
    const service = new LexicalIndexService({
      build: (source) => {
        events.push(`build ${source}`);
        const done =
          source === "active"
            ? startup.then(() => ({ data: fakeData(10, 10, 0), ms: 1 }))
            : Promise.resolve({ data: fakeData(10, 10, 1), ms: 1 });
        return { done, terminate: async () => {} };
      },
      switchVersion: async (version) => {
        events.push(`switch ${version}`);
        return true;
      },
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => events.push(`publish ${d.version}`),
      checkIntervalMs: 60_000,
    });
    service.start();
    await service.prepareSwitch(1);
    expect(events).toEqual(["build active"]);
    finishStartup();
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual([
      "build active",
      "publish 0",
      "build building",
      "switch 1",
      "publish 1",
    ]);
    await service.stop();
  });

  test("ignores a report for a version that is already active", async () => {
    const { build, sources } = scriptedBuilds([fakeData(10, 10, 1)]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => 1,
      countChanges: () => 0,
      publish: () => {},
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    await service.prepareSwitch(1);
    expect(sources).toEqual(["active"]);
    await service.stop();
  });

  test("counts failed builds per version, so a new version gets every attempt", async () => {
    const events: string[] = [];
    const { build } = scriptedBuilds([
      fakeData(10, 10, 0),
      new Error("no building full-text index"),
      new Error("no building full-text index"),
      new Error("worker exited"),
      fakeData(10, 20, 2),
    ]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async (version) => {
        events.push(`switch ${version}`);
        return true;
      },
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => events.push(`publish ${d.version}`),
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    await service.prepareSwitch(1);
    await service.prepareSwitch(1);
    // Version 2's first failure is its first, not the third in a row.
    await service.prepareSwitch(2);
    expect(events).toEqual(["publish 0"]);
    await service.prepareSwitch(2);
    expect(events).toEqual(["publish 0", "switch 2", "publish 2"]);
    await service.stop();
  });

  test("builds the active version's index when a switch it lost track of went through", async () => {
    let active = 0;
    const published: number[] = [];
    const { build, sources } = scriptedBuilds([
      fakeData(10, 10, 0),
      fakeData(10, 12, 1),
      fakeData(10, 13, 1),
    ]);
    const service = new LexicalIndexService({
      build,
      switchVersion: async () => {
        // The switch completes, but the request times out before saying so.
        active = 1;
        throw new Error("keyword-index switch timed out");
      },
      activeVersion: () => active,
      countChanges: () => 0,
      publish: (d) => published.push(d.version),
      checkIntervalMs: 1000,
    });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    await service.prepareSwitch(1);
    expect(published).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sources).toEqual(["active", "building", "active"]);
    expect(published).toEqual([0, 1]);
    await service.stop();
  });
});

function deltaFull(
  changeSeq: number,
): Extract<LexicalIndexAlert, { reason: "delta-filling" | "delta-full" }> {
  return {
    reason: "delta-full",
    changeSeq,
    appliedSeq: changeSeq + 18_000,
    livePostings: 2_000_100,
    maxDeltaPostings: 2_000_000,
    deltaChunks: 18_010,
  };
}

describe("LexicalIndexService — a ranker that wants a rebuild", () => {
  let dir: string;
  let logPath: string;
  const serviceLog = () => readFileSync(logPath, "utf8");

  beforeEach(() => {
    vi.useFakeTimers();
    dir = mkdtempSync(join(tmpdir(), "omnesis-lexical-service-"));
    logPath = join(dir, "service.log");
    setLogLevel(LogLevel.INFO);
    setLogFile(logPath);
  });
  afterEach(() => {
    setLogFile(null);
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A service whose periodic checks never fire on their own during a test. */
  function service(results: Array<LexicalIndexData | Error>, extra = {}) {
    const published: number[] = [];
    const builds = scriptedBuilds(results);
    const svc = new LexicalIndexService({
      build: builds.build,
      switchVersion: async () => true,
      activeVersion: () => null,
      countChanges: () => 0,
      publish: (d) => published.push(d.changeSeq),
      checkIntervalMs: 60 * 60 * 1000,
      minRebuildGapMs: 60_000,
      ...extra,
    });
    return { svc, published, started: builds.started };
  }

  test("a ranker giving up on the published index logs one warning and rebuilds at once", async () => {
    const { svc, published, started } = service([
      fakeData(6_000_000, 100),
      fakeData(6_000_000, 200),
    ]);
    svc.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toEqual([100]);
    // Past the minimum gap after the first build, so nothing holds it back.
    await vi.advanceTimersByTimeAsync(60_000);

    svc.report(deltaFull(100), "search worker 0");
    svc.report(deltaFull(100), "search worker 1");
    svc.report(deltaFull(100), "main thread");
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveLength(2);
    expect(published).toEqual([100, 200]);
    const lines = serviceLog()
      .split("\n")
      .filter((l) => l.includes("WARN") && l.includes("gave up"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      "its delta holds 2000100 postings for 18010 changed chunks, past its cap of 2000000",
    );
    expect(lines[0]).toContain("search worker 0");
    await svc.stop();
  });

  test("a pruned change log is named with both positions and rebuilds too", async () => {
    const { svc, published } = service([fakeData(10, 7), fakeData(10, 9)]);
    svc.start();
    await vi.advanceTimersByTimeAsync(60_000);
    svc.report(
      { reason: "log-pruned", changeSeq: 7, appliedSeq: 7, oldestSeq: 500_123 },
      "main thread",
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toEqual([7, 9]);
    expect(serviceLog()).toMatch(
      /WARN.*change log was pruned past it \(index built at change 7, applied to 7; oldest kept change 500123\)/,
    );
    await svc.stop();
  });

  test("repeated give-ups start one rebuild, spaced after the last build ends", async () => {
    const { svc, published, started } = service([
      fakeData(10, 1),
      fakeData(10, 2),
      fakeData(10, 3),
      fakeData(10, 4),
    ]);
    svc.start();
    await vi.advanceTimersByTimeAsync(0);
    // The first build has only just ended: a give-up waits out the gap.
    svc.report(deltaFull(1), "search worker 0");
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
      svc.report(deltaFull(1), `search worker ${i % 2}`);
    }
    expect(started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(started).toHaveLength(2);
    expect(published).toEqual([1, 2]);

    // The new index overflows at once, again and again: still one rebuild per gap.
    for (let i = 0; i < 30; i++) {
      svc.report(deltaFull(2), "search worker 0");
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(started).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(started).toHaveLength(3);
    expect(published).toEqual([1, 2, 3]);
    await svc.stop();
  });

  test("the gap is at least as long as the last build took", async () => {
    let finish!: (v: { data: LexicalIndexData; ms: number }) => void;
    const started: number[] = [];
    const published: number[] = [];
    const svc = new LexicalIndexService({
      build: (source) => {
        started.push(Date.now());
        if (started.length === 1) return scriptedBuilds([fakeData(10, 1)]).build(source);
        return {
          done: new Promise((resolve) => (finish = resolve)),
          terminate: async () => {},
        };
      },
      switchVersion: async () => true,
      activeVersion: () => null,
      countChanges: () => 0,
      publish: (d) => published.push(d.changeSeq),
      checkIntervalMs: 60 * 60 * 1000,
      minRebuildGapMs: 1_000,
    });
    svc.start();
    await vi.advanceTimersByTimeAsync(5_000);
    svc.report(deltaFull(1), "search worker 0");
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveLength(2);
    // This build takes ten minutes.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    finish({ data: fakeData(10, 2), ms: 10 * 60_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toEqual([1, 2]);

    svc.report(deltaFull(2), "search worker 0");
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(started).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(started).toHaveLength(3);
    await svc.stop();
  });

  test("a report during a build is settled by that build, and one about a replaced index only logs", async () => {
    let finish!: (v: { data: LexicalIndexData; ms: number }) => void;
    let builds = 0;
    const published: number[] = [];
    const svc = new LexicalIndexService({
      build: (source) => {
        builds++;
        if (builds === 1) return scriptedBuilds([fakeData(10, 1)]).build(source);
        return {
          done: new Promise((resolve) => (finish = resolve)),
          terminate: async () => {},
        };
      },
      switchVersion: async () => true,
      activeVersion: () => null,
      countChanges: () => 0,
      publish: (d) => published.push(d.changeSeq),
      checkIntervalMs: 60 * 60 * 1000,
      minRebuildGapMs: 1_000,
    });
    svc.start();
    await vi.advanceTimersByTimeAsync(5_000);
    svc.report({ ...deltaFull(1), reason: "delta-filling" }, "search worker 0");
    await vi.advanceTimersByTimeAsync(0);
    expect(builds).toBe(2);
    svc.report(deltaFull(1), "search worker 1");
    finish({ data: fakeData(10, 2), ms: 1 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(published).toEqual([1, 2]);
    expect(builds).toBe(2);

    // The replaced index's ranker gives up while the new one catches up: no rebuild.
    svc.report({ reason: "log-pruned", changeSeq: 1, appliedSeq: 1, oldestSeq: 9 }, "main thread");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(builds).toBe(2);
    expect(serviceLog()).toContain("a newer index is already published");
    expect(serviceLog()).toMatch(
      /INFO.*delta holds .* of its cap .* rebuilding before it gives up/,
    );
    await svc.stop();
  });

  test("a rebuild that fails is retried after its backoff, without waiting for the age or change triggers", async () => {
    const { svc, published, started } = service(
      [fakeData(10, 1), new Error("out of memory"), fakeData(10, 2)],
      { checkIntervalMs: 10_000, minRebuildGapMs: 1_000 },
    );
    svc.start();
    await vi.advanceTimersByTimeAsync(2_000);
    svc.report(deltaFull(1), "search worker 0");
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveLength(2);
    expect(published).toEqual([1]);
    // One check interval of backoff, then the next check takes the request up again.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(started).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(started).toHaveLength(3);
    expect(published).toEqual([1, 2]);
    await svc.stop();
  });
});

describe("LexicalIndexService — a ranker's request beside a version switch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("spaces a requested rebuild five minutes after the last build by default", async () => {
    const { build, started } = scriptedBuilds([fakeData(10, 1), fakeData(10, 2)]);
    const svc = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => null,
      countChanges: () => 0,
      publish: () => {},
      checkIntervalMs: 60 * 60 * 1000,
    });
    svc.start();
    await vi.advanceTimersByTimeAsync(0);
    svc.report(deltaFull(1), "search worker 0");
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1_000);
    expect(started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(started).toHaveLength(2);
    await svc.stop();
  });

  test("a request during a switch is settled by the index the switch publishes", async () => {
    let releaseSwitch!: () => void;
    const switchGate = new Promise<void>((resolve) => (releaseSwitch = resolve));
    const { build, sources } = scriptedBuilds([fakeData(10, 1, 0), fakeData(10, 5, 1)]);
    const published: number[] = [];
    const svc = new LexicalIndexService({
      build,
      switchVersion: async () => {
        await switchGate;
        return true;
      },
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => published.push(d.changeSeq),
      checkIntervalMs: 60 * 60 * 1000,
      minRebuildGapMs: 0,
    });
    svc.start();
    await vi.advanceTimersByTimeAsync(0);
    const switching = svc.prepareSwitch(1);
    await vi.advanceTimersByTimeAsync(0);
    svc.report(deltaFull(1), "search worker 0");
    await vi.advanceTimersByTimeAsync(60_000);
    // Held while the switch runs.
    expect(sources).toEqual(["active", "building"]);
    releaseSwitch();
    await switching;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(published).toEqual([1, 5]);
    // The switch replaced the reported index: no further build.
    expect(sources).toEqual(["active", "building"]);
    await svc.stop();
  });

  test("a request during a switch that publishes nothing is taken up once the switch ends", async () => {
    let releaseSwitch!: () => void;
    const switchGate = new Promise<void>((resolve) => (releaseSwitch = resolve));
    const { build, sources } = scriptedBuilds([
      fakeData(10, 1, 0),
      fakeData(10, 5, 1),
      fakeData(10, 6, 0),
    ]);
    const published: number[] = [];
    const svc = new LexicalIndexService({
      build,
      switchVersion: async () => {
        await switchGate;
        return false;
      },
      activeVersion: () => 0,
      countChanges: () => 0,
      publish: (d) => published.push(d.changeSeq),
      checkIntervalMs: 60 * 60 * 1000,
      minRebuildGapMs: 0,
    });
    svc.start();
    await vi.advanceTimersByTimeAsync(0);
    const switching = svc.prepareSwitch(1);
    await vi.advanceTimersByTimeAsync(0);
    svc.report(deltaFull(1), "search worker 0");
    releaseSwitch();
    await switching;
    await vi.advanceTimersByTimeAsync(0);
    expect(sources).toEqual(["active", "building", "active"]);
    expect(published).toEqual([1, 6]);
    await svc.stop();
  });

  test("a report before any index is published is only logged", async () => {
    const { build, started } = scriptedBuilds([new Error("out of memory")]);
    const svc = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => null,
      countChanges: () => 0,
      publish: () => {},
      checkIntervalMs: 60 * 60 * 1000,
      minRebuildGapMs: 0,
    });
    svc.start();
    await vi.advanceTimersByTimeAsync(0);
    svc.report(deltaFull(1), "main thread");
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveLength(1);
    await svc.stop();
  });

  test("a report after stop is ignored", async () => {
    const { build, started } = scriptedBuilds([fakeData(10, 1)]);
    const svc = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => null,
      countChanges: () => 0,
      publish: () => {},
      checkIntervalMs: 60 * 60 * 1000,
      minRebuildGapMs: 0,
    });
    svc.start();
    await vi.advanceTimersByTimeAsync(0);
    await svc.stop();
    svc.report(deltaFull(1), "main thread");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(started).toHaveLength(1);
  });

  test("stop cancels a rebuild scheduled after the spacing", async () => {
    const { build, started } = scriptedBuilds([fakeData(10, 1), fakeData(10, 2)]);
    const svc = new LexicalIndexService({
      build,
      switchVersion: async () => true,
      activeVersion: () => null,
      countChanges: () => 0,
      publish: () => {},
      checkIntervalMs: 60 * 60 * 1000,
      minRebuildGapMs: 60_000,
    });
    svc.start();
    await vi.advanceTimersByTimeAsync(0);
    svc.report(deltaFull(1), "main thread");
    await svc.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(started).toHaveLength(1);
  });
});

describe("LexicalIndexService — rebuilding while queries are served", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = createIndexDatabase(join(tmpdir(), `omnesis-lexical-service-${randomUUID()}.db`));
  });
  afterEach(() => closeTempDb(db));

  const write = (id: string, content: string) =>
    upsertChunks(db, [
      {
        id,
        documentId: `doc-${id}`,
        chunkIndex: 0,
        content,
        embedding: new Float32Array(EMBEDDING_DIM),
        sourceId: "notes",
        documentType: "note",
        title: "",
        sourceCreatedAt: "2026-03-10T00:00:00Z",
      },
    ]);

  test("a ranker filling its delta gets a rebuild that attaches before it would have to give up", async () => {
    write("c1", "budget review");
    write("c2", "marathon training");

    let ranker: LexicalIndex | undefined;
    const alerts: LexicalIndexAlert[] = [];
    let releaseBuild!: () => void;
    let builds = 0;
    const svc = new LexicalIndexService({
      // An in-process build of the same index the build thread makes, held
      // until the test releases it so queries can run while it is pending.
      build: () => {
        builds++;
        const data = LexicalIndex.build(db).data;
        const gate =
          builds === 1 ? Promise.resolve() : new Promise<void>((r) => (releaseBuild = r));
        return { done: gate.then(() => ({ data, ms: 1 })), terminate: async () => {} };
      },
      switchVersion: async () => true,
      activeVersion: () => null,
      countChanges: () => 0,
      publish: (data) => {
        ranker = new LexicalIndex(data, {
          maxDeltaPostings: 8,
          rebuildAtDeltaFraction: 0.5,
          onAlert: (alert) => {
            alerts.push(alert);
            svc.report(alert, "test");
          },
        });
      },
      checkIntervalMs: 60 * 60 * 1000,
      minRebuildGapMs: 0,
    });
    const search = (text: string) => {
      const res = bm25Search(db, text, {}, 10, { ranker });
      return { ranker: res.ranker, ids: res.candidates.map((c) => c.documentId) };
    };

    svc.start();
    await vi.waitFor(() => expect(ranker).toBeDefined());
    const first = ranker!;
    expect(search("budget")).toEqual({ ranker: "memory", ids: ["doc-c1"] });

    write("c3", "zephyr quokka invoice studio northstar");
    expect(search("zephyr")).toEqual({ ranker: "memory", ids: ["doc-c3"] });
    expect(alerts.map((a) => a.reason)).toEqual(["delta-filling"]);
    expect(builds).toBe(2);

    // The rebuild is pending; the first index keeps answering, writes included.
    write("c4", "café");
    expect(ranker).toBe(first);
    expect(search("café")).toEqual({ ranker: "memory", ids: ["doc-c4"] });
    expect(search("budget")).toEqual({ ranker: "memory", ids: ["doc-c1"] });

    releaseBuild();
    await vi.waitFor(() => expect(ranker).not.toBe(first));
    // Built as of its start, before the last write, which it follows from the log.
    expect(ranker!.data.docCount).toBe(3);
    expect(search("café")).toEqual({ ranker: "memory", ids: ["doc-c4"] });
    expect(search("zephyr")).toEqual({ ranker: "memory", ids: ["doc-c3"] });
    expect(first.declined).toBe(false);
    expect(alerts.map((a) => a.reason)).toEqual(["delta-filling"]);
    await svc.stop();
  });
});
