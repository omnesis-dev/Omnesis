// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { createLogger, describeSqlGrantRefusal } from "@omnesis/core";
import { scopeSatisfies, SCOPE_WRITE_ALL } from "@omnesis/types";
import { analyticsSchemaUsesDynamicColumns, type AnalyticsTableSchema } from "@omnesis/source-sdk";
import {
  getSqliteCatalog,
  getSqliteTableInfo,
  getSqliteTableActivity,
  readSqliteQuery,
} from "../../sqlite-catalog.js";
import { enforceBroadWriteScope, enforceWriteScopeForSource, scope } from "../scope.js";
import { ANALYTICS_INGEST_BODY_LIMIT_BYTES, ingestBodyLimit } from "../body-limits.js";
import { ScopedSqlDeniedError } from "../../analytics/sandbox-tables.js";
import { validateJson } from "../validate.js";
import { analyticsIngestBody, sqlBody } from "../schemas/index.js";
import {
  BadRequestError,
  GatewayTimeoutError,
  HttpError,
  NotFoundError,
  ServiceUnavailableError,
} from "../errors.js";
import {
  SqlQueryBusyError,
  SqlQueryRunnerClosedError,
  SqlQueryTimeoutError,
  type SqlQueryRunner,
} from "../../sql-query-runner.js";
import {
  ANALYTICS_TABLE_NOT_SHAREABLE,
  type AnalyticsService,
} from "../services/AnalyticsService.js";
import { filterCapturableVisits, redactWebVisitRecords } from "../../sources/web/ingest.js";
import type { WebCapturePolicy } from "@omnesis/provider-web/capture-policy";
import type { RouteApp } from "./types.js";
import type { SourceService } from "../services/SourceService.js";

type Db = Database.Database;

const log = createLogger("gateway:http").child("routes:analytics");

export interface AnalyticsRoutesDeps {
  db: Db;
  analyticsService: AnalyticsService | null;
  /** Authoritative push gate — rejects ingest for a removed/paused source. */
  sourceService: SourceService;
  /**
   * The worker threads `/sql` runs on, under its time limit. The gateway always
   * passes one; absent (route tests), the query runs on the calling thread, on
   * a read-only handle of the route's own, with no time limit.
   */
  sqlQueryRunner?: Pick<SqlQueryRunner, "run">;
  /** The capture policy web visit rows are judged by on ingest. */
  webCapturePolicy?: () => WebCapturePolicy | null;
}

/** What to try when a query runs out of time. */
const SQL_TIMEOUT_HINT =
  "Narrow the query: filter on an indexed column, such as an exact source_id = '...' and a time " +
  "range, instead of scanning whole tables with LIKE or json_each. The limit is gateway.sql.timeout " +
  "(at most 60s).";

/**
 * /sql + /analytics/* + /sqlite/* + /analytics/activity/:table.
 * Mirrors the original block at server.ts:3213-3421.
 */
export function mountAnalyticsRoutes(
  app: RouteApp,
  deps: AnalyticsRoutesDeps,
): { close(): Promise<void> } {
  const { db, analyticsService, sourceService, webCapturePolicy } = deps;

  // `/sql` runs the caller's query on a worker thread of its own, on a
  // read-only connection (`sql-query-runner.ts`): a scan of a large store takes
  // seconds, and on the main thread those seconds would stop every request,
  // timer and task the gateway has. The worker is stopped when the query runs
  // past its time limit. The engine is the read-only gate: an INSERT / UPDATE /
  // DELETE / DROP / ALTER / CREATE, however smuggled, fails with "attempt to
  // write a readonly database"; see `runSqliteQuery`. Without a runner the
  // query runs here on a read-only handle of the route's own, so a test
  // harness's writable database cannot accept a write through `/sql` either.
  let fallbackDb: Db | null = null;
  let closed = false;
  const readOnlyFallback = (): Db => {
    if (closed) throw new ServiceUnavailableError("Analytics routes are closed");
    if (db.readonly) return db;
    if (!fallbackDb) {
      const candidate = new Database(db.name, { readonly: true, fileMustExist: true });
      try {
        candidate.exec("PRAGMA busy_timeout = 5000");
        candidate.exec("PRAGMA mmap_size = 0");
      } catch (error) {
        const failures = [error];
        try {
          candidate.close();
        } catch (cleanup) {
          failures.push(cleanup);
        }
        if (failures.length > 1)
          throw new AggregateError(failures, "Analytics fallback initialization failed", {
            cause: error,
          });
        throw error;
      }
      fallbackDb = candidate;
    }
    return fallbackDb;
  };

  // `validateJson(sqlBody)` enforces shape (sql: required string, limit:
  // optional number) and surfaces the uniform validation envelope. The read
  // returns the body already serialized, or the engine's refusal, which
  // answers 400 with its message. A query past its time limit answers 504, and
  // one refused because too many are running or waiting answers 503 with
  // Retry-After, as a full io queue does.
  app.post("/sql", scope.admin(), validateJson(sqlBody), async (c) => {
    if (closed) throw new ServiceUnavailableError("Analytics routes are closed");
    const body = c.req.valid("json");
    const request = { sql: body.sql, limit: body.limit };
    let read;
    try {
      read = deps.sqlQueryRunner
        ? await deps.sqlQueryRunner.run(request)
        : readSqliteQuery(readOnlyFallback(), request);
    } catch (err) {
      if (err instanceof SqlQueryTimeoutError) {
        throw new GatewayTimeoutError(
          err.queued ? `${err.message}. Retry shortly.` : `${err.message}. ${SQL_TIMEOUT_HINT}`,
          { timeoutMs: err.timeoutMs },
        );
      }
      if (err instanceof SqlQueryBusyError) {
        c.header("Retry-After", "1");
        throw new HttpError(503, "QUEUE_FULL", err.message);
      }
      if (err instanceof SqlQueryRunnerClosedError) throw new ServiceUnavailableError(err.message);
      throw err;
    }
    if ("error" in read) throw new BadRequestError(read.error);
    return c.body(read.json, 200, { "Content-Type": "application/json" });
  });

  app.post(
    "/analytics/ingest",
    scope.writeAny(),
    ingestBodyLimit(ANALYTICS_INGEST_BODY_LIMIT_BYTES),
    validateJson(analyticsIngestBody),
    async (c) => {
      const raw = c.req.valid("json") as {
        tableName: string;
        records: Record<string, unknown>[];
        schema?: AnalyticsTableSchema;
        sourceId?: string;
        deletedIds?: string[];
        deletedKeys?: Record<string, unknown>[];
        deleteKeyColumn?: string;
        snapshotParamsFingerprint?: string;
        presentIds?: string[];
        presentKeys?: Record<string, unknown>[];
        writeEpoch?: number;
        observationId?: string;
        pendingPageId?: string;
        writeOrdinal?: number;
      };
      const auth = c.get("auth");
      // Scope first: a caller with no right to write the source is refused
      // before any of its records are read.
      if (raw.sourceId) enforceWriteScopeForSource(auth.scopes, raw.sourceId);
      else enforceBroadWriteScope(auth.scopes);
      // Web visit rows are judged against the capture policy, by the address
      // they arrived with, and then redacted here, as the backstop to the
      // extension's own rules (see sources/web/ingest.ts).
      const body = {
        ...raw,
        records: await redactWebVisitRecords(
          raw.sourceId,
          raw.tableName,
          filterCapturableVisits(raw.sourceId, raw.tableName, raw.records, webCapturePolicy?.()),
        ),
      };

      const broadWriter = scopeSatisfies(auth.scopes, SCOPE_WRITE_ALL);
      if (body.schema && analyticsSchemaUsesDynamicColumns(body.schema) && !broadWriter) {
        throw new BadRequestError("Dynamic analytics schemas require write:* scope");
      }

      // Reject records for a removed (tombstoned) or paused push source before
      // anything else — the rejection is the actionable signal that tells the
      // client to stop, so it must fire even when analytics is unavailable.
      // Health (Apple Health, Health Connect) and the browser extension's
      // page_visits all land here, one source per call. Broad collector tokens
      // bypass pause checks but not durable removal tombstones.
      if (body.sourceId) {
        const { rejected } = sourceService.gatePush([body.sourceId], auth);
        if (rejected.length) {
          return c.json({ ingested: 0, deleted: 0, rejected });
        }
      }

      if (!analyticsService) {
        throw new ServiceUnavailableError("Analytics DB not available");
      }

      let cursorRow = "";
      try {
        // A scoped writer's epoch is read from its own cursor row, so its write
        // is fenced by the claim it holds and not by a sibling member's.
        cursorRow = body.sourceId ? sourceService.cursorRowFor(body.sourceId, auth) : "";
        // A handoff source accepts no part of a page from a non-holder. Records,
        // schema evolution and explicit tombstones are just as authoritative as
        // its snapshot, so reject before anything reaches DuckDB.
        const gate = body.sourceId ? await sourceService.pageLeaseGate(body.sourceId, auth) : null;
        if (gate?.rejected) {
          log.warn(
            `Analytics ingest for ${body.sourceId}: rejected — the sync lease is held by device ${gate.holder}`,
          );
          return c.json({
            ingested: 0,
            deleted: 0,
            rejected: true,
            reason: "lease",
            holder: gate.holder,
          });
        }
        // A hosting member of a replicated source keeps its deletion channels:
        // the replica deletion ledger judges its tombstones and its snapshot
        // against the other members' verdicts. Any other identity on a
        // replicated source — an operator or legacy token that hosts nothing —
        // fails closed: its rows remain useful, but neither an explicit
        // tombstone nor a snapshot of theirs may remove shared data.
        const member = !!gate?.replicated && !!auth.deviceId ? auth.deviceId : undefined;
        const replicatedWithoutDeletionAuthority =
          !!body.sourceId && sourceService.isReplicated(body.sourceId) && member === undefined;
        // Both spellings are set aside together: a member without deletion
        // authority makes no claim about what is gone, whichever shape it
        // made it in.
        const presentIds = replicatedWithoutDeletionAuthority ? undefined : body.presentIds;
        const presentKeys = replicatedWithoutDeletionAuthority ? undefined : body.presentKeys;
        const deletionDeferred =
          replicatedWithoutDeletionAuthority &&
          ((body.deletedIds?.length ?? 0) > 0 || (body.deletedKeys?.length ?? 0) > 0);
        const deletedIds = deletionDeferred ? undefined : body.deletedIds;
        const deletedKeys = deletionDeferred ? undefined : body.deletedKeys;
        const replica =
          member !== undefined
            ? { replicaClaimDeviceId: member, deletionAuthority: !!gate?.resetReplicaCursors }
            : {};
        const streamId = body.sourceId ? sourceService.streamFor(body.sourceId, auth) : "";
        const ingestBody =
          body.sourceId && !broadWriter
            ? {
                ...body,
                presentIds,
                presentKeys,
                deletedIds,
                deletedKeys,
                streamId,
                cursorRow,
                ...replica,
                // Preserve an attempt epoch supplied by a collector. Replacing a
                // stale value with the live one would let a page fetched before
                // a wipe write into the new generation. Legacy push clients
                // omit the field and inherit the current epoch as before.
                writeEpoch:
                  body.writeEpoch ?? sourceService.getWriteEpoch(body.sourceId, cursorRow),
              }
            : {
                ...body,
                presentIds,
                presentKeys,
                deletedIds,
                deletedKeys,
                streamId,
                cursorRow,
                ...replica,
              };
        const result = await analyticsService.ingest(
          { ...ingestBody, snapshotDeviceId: auth.deviceId ?? "" },
          () => {
            if (body.writeOrdinal !== undefined && !body.pendingPageId)
              throw new BadRequestError("A write ordinal requires its pending page identity");
            sourceService.sourceWireAuthority(body.sourceId ? [body.sourceId] : null, auth)();
            if (body.pendingPageId) {
              if (!body.sourceId || body.writeOrdinal === undefined)
                throw new BadRequestError(
                  "A pending analytics page requires its source and write ordinal",
                );
              sourceService.assertPendingStructuredPage(body.sourceId, body.pendingPageId, auth);
            }
          },
          body.sourceId ? sourceService.pageWriteAuthority(body.sourceId, auth) : undefined,
        );
        // `rejected` omitted on the success path (none); see the reject branch
        // above. Push clients treat an absent field as "no rejections".
        return c.json({ ...result, ...(deletionDeferred ? { deletionDeferred: true } : {}) });
      } catch (err) {
        // A refusal that only the producer can resolve is the source's sync
        // error until it does, whichever client sent the page.
        if (
          err instanceof HttpError &&
          err.code === ANALYTICS_TABLE_NOT_SHAREABLE &&
          body.sourceId
        ) {
          await sourceService.recordPushRefusal(body.sourceId, cursorRow, auth, err.message);
          throw err;
        }
        log.error(
          `Analytics ingest failed for ${body.tableName}: ${err instanceof Error ? err.message : String(err)}`,
        );
        throw err;
      }
    },
  );

  app.post("/analytics/sql", scope.read(), validateJson(sqlBody), async (c) => {
    if (!analyticsService) {
      throw new ServiceUnavailableError("Analytics DB not available");
    }

    const body = c.req.valid("json");

    try {
      const result = await analyticsService.sql(body.sql, body.limit, body.sourceId);
      return c.json(result);
    } catch (err) {
      // A scope denial says what it refused, per category, so the source that
      // asked can drop those names rather than re-guess which of the ones it
      // wrote was outside its grant. The names ride along as fields too: the
      // caller here is a program, and a sentence is the weaker of the two.
      if (err instanceof ScopedSqlDeniedError) {
        const message = describeSqlGrantRefusal(err);
        log.error(`Analytics query failed: ${message}`);
        throw new BadRequestError(message, {
          tables: err.tables,
          tableFunctions: err.tableFunctions,
          shows: err.shows,
          macros: err.macros,
        });
      }
      const message = err instanceof Error ? err.message : String(err);
      log.error(`Analytics query failed: ${message}`);
      throw new BadRequestError(message);
    }
  });

  app.get("/analytics/catalog", scope.read(), async (c) => {
    if (!analyticsService) {
      return c.json({ tables: [] });
    }

    try {
      return c.json(await analyticsService.catalog());
    } catch (err) {
      log.error(`Analytics catalog failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  });

  app.get("/analytics/catalog/:table", scope.read(), async (c) => {
    if (!analyticsService) {
      throw new ServiceUnavailableError("Analytics DB not available");
    }

    const table = c.req.param("table");
    try {
      const info = await analyticsService.tableInfo(table);
      if (!info) {
        throw new NotFoundError("Table not found");
      }
      return c.json(info);
    } catch (err) {
      if (err instanceof NotFoundError) throw err;
      log.error(`Analytics table info failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  });

  // SQLite catalog endpoints (document store discoverability)
  app.get("/sqlite/catalog", scope.read(), (c) => {
    try {
      return c.json({ tables: getSqliteCatalog(db) });
    } catch (err) {
      log.error(`SQLite catalog failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  });

  app.get("/sqlite/catalog/:table", scope.read(), (c) => {
    const table = c.req.param("table");
    try {
      const info = getSqliteTableInfo(db, table);
      if (!info) throw new NotFoundError("Table not found");
      return c.json(info);
    } catch (err) {
      if (err instanceof NotFoundError) throw err;
      log.error(`SQLite table info failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  });

  app.get("/sqlite/activity/:table", scope.readBulk(), (c) => {
    const table = c.req.param("table");
    const days = Math.max(1, Math.min(Number(c.req.query("days") ?? 14), 90));
    try {
      return c.json({ days, points: getSqliteTableActivity(db, table, days) });
    } catch (err) {
      log.error(`SQLite activity failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  });

  // Analytics activity (row-creation sparkline).
  app.get("/analytics/activity/:table", scope.readBulk(), async (c) => {
    if (!analyticsService) {
      return c.json({ days: 0, points: [] });
    }
    const table = c.req.param("table");
    const days = Math.max(1, Math.min(Number(c.req.query("days") ?? 14), 90));
    try {
      const points = await analyticsService.tableActivity(table, days);
      return c.json({ days, points });
    } catch (err) {
      log.error(`Analytics activity failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  });

  return {
    close() {
      closed = true;
      return Promise.resolve().then(() => {
        if (fallbackDb?.open) fallbackDb.close();
        fallbackDb = null;
      });
    },
  };
}
