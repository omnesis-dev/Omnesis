// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `POST /sql` runs on worker threads of its own under a time limit, so a slow
 * query cannot freeze the gateway's event loop, and one that runs too long is
 * stopped without disturbing any other. These tests use a real on-disk store
 * and real workers: the property is about threads, which a stub cannot show.
 */

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { openEncryptedSqlite } from "../../sqlite-encryption.js";
import {
  resolveSqlTimeoutMs,
  SQL_ABANDONED_LIMIT,
  SQL_QUEUE_LIMIT,
  SQL_TIMEOUT_DEFAULT_MS,
  SQL_TIMEOUT_MAX_MS,
  SQL_WORKER_LIMIT,
  SqlQueryRunner,
  type SqlQueryRunnerOptions,
  SqlQueryTimeoutError,
} from "../../sql-query-runner.js";
import { errorResponse, HttpError } from "../errors.js";
import { scope, strictRoute } from "../scope.js";
import { mountAnalyticsRoutes } from "./analytics.js";
import type { AnalyticsRoutesDeps } from "./analytics.js";
import type { AppEnv } from "./types.js";

/** A query that keeps SQLite busy for a few seconds (no table needed). */
const slowSql = (rows: number) =>
  `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<${rows}) SELECT count(*) AS n FROM c`;

let dir: string;
let plainPath: string;
let encryptedPath: string;
const key = randomBytes(32);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-sql-worker-"));
  plainPath = join(dir, "plain.db");
  const plain = new Database(plainPath);
  plain.exec("CREATE TABLE probe (id INTEGER PRIMARY KEY, label TEXT)");
  plain.exec("INSERT INTO probe (label) VALUES ('alpha'), ('beta')");
  plain.close();

  encryptedPath = join(dir, "encrypted.db");
  const enc = openEncryptedSqlite(encryptedPath, { key });
  enc.exec("CREATE TABLE probe (id INTEGER PRIMARY KEY, label TEXT)");
  enc.exec("INSERT INTO probe (label) VALUES ('sealed')");
  enc.close();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const runners: SqlQueryRunner[] = [];
const handles: Database.Database[] = [];
const routes: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.close()));
  await Promise.all(routes.splice(0).map((r) => r.close()));
  for (const h of handles.splice(0)) h.close();
});

function runnerFor(path: string, extra: Partial<SqlQueryRunnerOptions> = {}): SqlQueryRunner {
  const runner = new SqlQueryRunner({
    dbPath: path,
    backgroundWorkerNice: 0,
    timeoutMs: () => SQL_TIMEOUT_DEFAULT_MS,
    ...extra,
  });
  runners.push(runner);
  return runner;
}

function appFor(
  path: string,
  runner: SqlQueryRunner | null,
  opts: { writable?: boolean } = {},
): Hono<AppEnv> {
  const db = opts.writable ? new Database(path) : new Database(path, { readonly: true });
  handles.push(db);
  const app = strictRoute(new Hono<AppEnv>());
  app.use("*", async (c, next) => {
    c.set("auth", { authMethod: "bearer", scopes: [SCOPE_ADMIN], tokenId: null, deviceId: null });
    await next();
  });
  app.get("/health", scope.public(), (c) => c.json({ status: "ok" }));
  routes.push(
    mountAnalyticsRoutes(app, {
      db: db as unknown as AnalyticsRoutesDeps["db"],
      analyticsService: null,
      sourceService: {} as AnalyticsRoutesDeps["sourceService"],
      ...(runner ? { sqlQueryRunner: runner } : {}),
    }),
  );
  app.onError((err, c) => {
    if (err instanceof HttpError) return errorResponse(c, err);
    throw err;
  });
  return app;
}

function post(app: Hono<AppEnv>, body: unknown): Promise<Response> {
  return Promise.resolve(
    app.request("/sql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("POST /sql in a worker thread", () => {
  test("a SELECT answers as it did on the main thread", async () => {
    const res = await post(appFor(plainPath, runnerFor(plainPath)), {
      sql: "SELECT id, label FROM probe ORDER BY id",
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.columns).toEqual(["id", "label"]);
    expect(data.columnTypes).toEqual(["INTEGER", "TEXT"]);
    expect(data.rows).toEqual([
      [1, "alpha"],
      [2, "beta"],
    ]);
    expect(data.rowCount).toBe(2);
    expect(typeof data.timing).toBe("number");
  }, 30_000);

  test("opens an encrypted store with the same key", async () => {
    // Only the worker reads the store, so it is the one that needs the key.
    const runner = runnerFor(encryptedPath, { keyHex: key.toString("hex") });
    const res = await runner.run({ sql: "SELECT label FROM probe" });
    expect("json" in res && JSON.parse(res.json).rows).toEqual([["sealed"]]);
  }, 30_000);

  test("a store the worker cannot open fails the query at once, not at the deadline", async () => {
    // Keyed store, no key: the worker reports it cannot open it, and the
    // waiting query fails then rather than waiting out its limit.
    const runner = runnerFor(encryptedPath, { timeoutMs: () => 30_000 });
    const started = Date.now();
    await expect(runner.run({ sql: "SELECT 1" })).rejects.toThrow(/could not open the store/);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(runner.threadCounts.live).toBe(0);
  }, 30_000);

  test("writes are refused by the worker's read-only handle", async () => {
    const runner = runnerFor(plainPath);
    const app = appFor(plainPath, runner, { writable: true });
    // The trailing comment keeps the route's LIMIT wrapper off, so the write
    // reaches the engine and is refused there.
    const res = await post(app, {
      sql: "INSERT INTO probe (label) VALUES ('nope') RETURNING id -- LIMIT",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "attempt to write a readonly database",
      code: "BAD_REQUEST",
    });
    const count = await post(app, { sql: "SELECT count(*) FROM probe" });
    expect(((await count.json()) as { rows: unknown[][] }).rows).toEqual([[2]]);
  }, 30_000);

  test("a bad query is a 400 and the worker stays usable", async () => {
    const app = appFor(plainPath, runnerFor(plainPath));
    const bad = await post(app, { sql: "SELECT * FROM no_such_table" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("no such table: no_such_table");
    const ok = await post(app, { sql: "SELECT 1 AS one" });
    expect(ok.status).toBe(200);
  }, 30_000);

  test("a slow query does not block the event loop or /health", async () => {
    const app = appFor(plainPath, runnerFor(plainPath));
    // Warm the worker so the measurement below is the query, not the spawn.
    expect((await post(app, { sql: "SELECT 1" })).status).toBe(200);

    let maxGap = 0;
    let last = Date.now();
    const ticker = setInterval(() => {
      const now = Date.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
    }, 20);
    try {
      const slow = post(app, { sql: slowSql(30_000_000) });
      await new Promise((r) => setTimeout(r, 200));
      const t0 = Date.now();
      const health = await app.request("/health");
      const healthMs = Date.now() - t0;
      expect(health.status).toBe(200);
      expect(healthMs).toBeLessThan(500);
      const res = await slow;
      expect(res.status).toBe(200);
      // The query ran for seconds; the main thread never stalled for anywhere near that.
      expect(((await res.json()) as { timing: number }).timing).toBeGreaterThan(1000);
    } finally {
      clearInterval(ticker);
    }
    expect(maxGap).toBeLessThan(500);
  }, 60_000);

  test("a query past the deadline is a 504 with a hint, its thread is stopped, and the next query starts a new one", async () => {
    // Starting a thread counts against the limit and can take longer than a
    // second on a loaded host, so only the runaway query gets 1 s.
    let limit = 30_000;
    const runner = runnerFor(plainPath, { timeoutMs: () => limit });
    const app = appFor(plainPath, runner);
    expect((await post(app, { sql: "SELECT 1" })).status).toBe(200);

    limit = 1_000;
    const started = Date.now();
    const slow = await post(app, { sql: slowSql(50_000_000) });
    const elapsed = Date.now() - started;
    limit = 30_000;
    expect(slow.status).toBe(504);
    expect(elapsed).toBeLessThan(3_000);
    const body = (await slow.json()) as { error: string; code: string; detail?: unknown };
    expect(body.code).toBe("GATEWAY_TIMEOUT");
    expect(body.error).toContain("stopped at the 1000 ms limit");
    expect(body.error).toContain("source_id =");
    expect(body.error).toContain("gateway.sql.timeout");
    expect(body.detail).toEqual({ timeoutMs: 1000 });
    // The stopped thread is no longer the runner's; it is winding down.
    expect(runner.threadCounts).toEqual({ live: 0, ready: 0, windingDown: 1 });

    const after = await post(app, { sql: "SELECT label FROM probe ORDER BY id" });
    expect(after.status).toBe(200);
    expect(((await after.json()) as { rows: unknown[][] }).rows).toEqual([["alpha"], ["beta"]]);
    // The stopped thread exits once SQLite's step returns.
    await expect.poll(() => runner.threadCounts.windingDown, { timeout: 30_000 }).toBe(0);
  }, 60_000);

  test("a query stopped at its deadline does not end a concurrent one", async () => {
    let limit = 30_000;
    const runner = runnerFor(plainPath, { timeoutMs: () => limit });
    const app = appFor(plainPath, runner);
    // A long query under a generous limit, then a runaway one under a short one.
    const long = post(app, { sql: slowSql(25_000_000) });
    await new Promise((r) => setTimeout(r, 100));
    limit = 1_000;
    const runaway = await post(app, { sql: slowSql(50_000_000) });
    expect(runaway.status).toBe(504);
    const res = await long;
    expect(res.status).toBe(200);
    expect(((await res.json()) as { rows: unknown[][] }).rows).toEqual([[25_000_000]]);
  }, 60_000);

  test("the limit covers waiting for a worker: a query that cannot start in time is a 504 saying so", async () => {
    let limit = 30_000;
    const runner = runnerFor(plainPath, { timeoutMs: () => limit });
    const app = appFor(plainPath, runner);
    const busy = Array.from({ length: SQL_WORKER_LIMIT }, () =>
      post(app, { sql: slowSql(25_000_000) }),
    );
    await new Promise((r) => setTimeout(r, 100));
    limit = 1_000;
    const waiting = await post(app, { sql: "SELECT 1" });
    expect(waiting.status).toBe(504);
    const body = (await waiting.json()) as { error: string };
    expect(body.error).toContain("before it started");
    for (const res of await Promise.all(busy)) expect(res.status).toBe(200);
  }, 60_000);

  test("past the waiting limit, a query is refused at once with 503 and Retry-After", async () => {
    const runner = runnerFor(plainPath, { timeoutMs: () => 30_000 });
    const app = appFor(plainPath, runner);
    // Start every worker first, so the burst below fills them and then the queue.
    await Promise.all(
      Array.from({ length: SQL_WORKER_LIMIT }, () => runner.run({ sql: "SELECT 1" })),
    );
    await expect.poll(() => runner.threadCounts.ready, { timeout: 20_000 }).toBe(SQL_WORKER_LIMIT);
    const running = Array.from({ length: SQL_WORKER_LIMIT + SQL_QUEUE_LIMIT }, () =>
      runner.run({ sql: slowSql(3_000_000) }),
    );
    const refused = await post(app, { sql: "SELECT 1" });
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("1");
    expect(((await refused.json()) as { code: string }).code).toBe("QUEUE_FULL");
    for (const read of await Promise.all(running)) expect("json" in read).toBe(true);
    expect(runner.threadCounts.live).toBeLessThanOrEqual(SQL_WORKER_LIMIT);
  }, 60_000);

  test("while stopped threads are still winding down, new queries are refused", async () => {
    // The limit covers starting a thread, which can take longer than a second
    // on a loaded host, and a query that runs out of time before its thread is
    // ready leaves nothing winding down. So threads start under a generous
    // limit, one per runaway query, and only the runaway queries get 1 s.
    expect(SQL_ABANDONED_LIMIT).toBeLessThanOrEqual(SQL_WORKER_LIMIT);
    let limit = 30_000;
    const runner = runnerFor(plainPath, { timeoutMs: () => limit });
    await Promise.all(
      Array.from({ length: SQL_ABANDONED_LIMIT }, () => runner.run({ sql: "SELECT 1" })),
    );
    await expect
      .poll(() => runner.threadCounts.ready, { timeout: 20_000 })
      .toBe(SQL_ABANDONED_LIMIT);
    // Run together, the runaway queries reach their limit at the same moment,
    // each while its thread is still inside its scan.
    limit = 1_000;
    const stopped = await Promise.allSettled(
      Array.from({ length: SQL_ABANDONED_LIMIT }, () => runner.run({ sql: slowSql(50_000_000) })),
    );
    limit = 30_000;
    for (const outcome of stopped) {
      expect(outcome.status).toBe("rejected");
      const reason = (outcome as PromiseRejectedResult).reason as unknown;
      expect(reason).toBeInstanceOf(SqlQueryTimeoutError);
      expect(reason).toMatchObject({ timeoutMs: 1_000, queued: false });
    }
    expect(runner.threadCounts).toEqual({ live: 0, ready: 0, windingDown: SQL_ABANDONED_LIMIT });
    await expect(runner.run({ sql: "SELECT 1" })).rejects.toThrow(/still winding down/);
    await expect.poll(() => runner.threadCounts.windingDown, { timeout: 30_000 }).toBe(0);
    expect("json" in (await runner.run({ sql: "SELECT 1" }))).toBe(true);
  }, 90_000);

  test("close() stops the workers and refuses later queries with 503", async () => {
    const runner = runnerFor(plainPath);
    const app = appFor(plainPath, runner);
    expect((await post(app, { sql: "SELECT 1" })).status).toBe(200);
    const inFlight = runner.run({ sql: slowSql(8_000_000) });
    await runner.close();
    await expect(inFlight).rejects.toThrow(/shutting down/);
    const res = await post(app, { sql: "SELECT 1" });
    expect(res.status).toBe(503);
    expect(runner.threadCounts.live).toBe(0);
  }, 30_000);

  test("without a runner (route tests), the query runs on a read-only handle of the route's own", async () => {
    const res = await post(appFor(plainPath, null, { writable: true }), {
      sql: "SELECT label FROM probe ORDER BY id",
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { rows: unknown[][] }).rows).toEqual([["alpha"], ["beta"]]);
  });
});

describe("POST /analytics/sql has no time limit", () => {
  // Sources query their own analytics tables through this route (a device
  // token, a `sourceId`), and a cut-off there would fail a sync with no retry,
  // so the limit belongs to `/sql` alone.
  test("a source's query that runs past the /sql limit still answers 200", async () => {
    vi.stubEnv("OMNESIS_SQL_TIMEOUT_MS", "1000");
    try {
      const sql = vi.fn(async (...args: unknown[]) => {
        await new Promise((r) => setTimeout(r, 1_500));
        return {
          columns: ["n"],
          rows: [[args.length]],
          rowCount: 1,
          timing: 1_500,
          columnTypes: [],
        };
      });
      const app = strictRoute(new Hono<AppEnv>());
      app.use("*", async (c, next) => {
        c.set("auth", {
          authMethod: "bearer",
          scopes: [SCOPE_READ],
          tokenId: null,
          deviceId: null,
        });
        await next();
      });
      const db = new Database(plainPath, { readonly: true });
      handles.push(db);
      routes.push(
        mountAnalyticsRoutes(app, {
          db: db as unknown as AnalyticsRoutesDeps["db"],
          analyticsService: { sql } as unknown as AnalyticsRoutesDeps["analyticsService"],
          sourceService: {} as AnalyticsRoutesDeps["sourceService"],
          sqlQueryRunner: runnerFor(plainPath, { timeoutMs: () => 1_000 }),
        }),
      );
      const started = Date.now();
      const res = await app.request("/analytics/sql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sql: "SELECT count(*) AS n FROM strava_activities",
          sourceId: "strava",
        }),
      });
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_400);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { rows: unknown[][] }).rows).toEqual([[3]]);
      // The service gets exactly what it got before: no time limit argument.
      expect(sql).toHaveBeenCalledWith(
        "SELECT count(*) AS n FROM strava_activities",
        undefined,
        "strava",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("resolveSqlTimeoutMs", () => {
  test("defaults to 15 s", () => {
    expect(resolveSqlTimeoutMs(undefined, {})).toBe(15_000);
    expect(resolveSqlTimeoutMs(undefined, { OMNESIS_SQL_TIMEOUT_MS: "" })).toBe(15_000);
    expect(resolveSqlTimeoutMs(undefined, { OMNESIS_SQL_TIMEOUT_MS: "soon" })).toBe(15_000);
  });

  test("clamps the environment value to 1 s .. 60 s", () => {
    expect(resolveSqlTimeoutMs(undefined, { OMNESIS_SQL_TIMEOUT_MS: "5" })).toBe(1_000);
    expect(resolveSqlTimeoutMs(undefined, { OMNESIS_SQL_TIMEOUT_MS: "20000" })).toBe(20_000);
    expect(resolveSqlTimeoutMs(undefined, { OMNESIS_SQL_TIMEOUT_MS: "999999" })).toBe(60_000);
  });

  test("takes gateway.sql.timeout, clamped the same way", () => {
    expect(resolveSqlTimeoutMs("30s", {})).toBe(30_000);
    expect(resolveSqlTimeoutMs("500ms", {})).toBe(1_000);
    expect(resolveSqlTimeoutMs("5m", {})).toBe(SQL_TIMEOUT_MAX_MS);
    // A bare number below 1000 is refused by parseDuration; the default stands.
    expect(resolveSqlTimeoutMs("500", {})).toBe(15_000);
  });

  test("the environment variable wins over the setting; an unusable one does not", () => {
    expect(resolveSqlTimeoutMs("30s", { OMNESIS_SQL_TIMEOUT_MS: "2000" })).toBe(2_000);
    expect(resolveSqlTimeoutMs("30s", { OMNESIS_SQL_TIMEOUT_MS: "soon" })).toBe(30_000);
    expect(resolveSqlTimeoutMs("30s", { OMNESIS_SQL_TIMEOUT_MS: " " })).toBe(30_000);
  });
});
