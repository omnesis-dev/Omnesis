// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { createLogger } from "@omnesis/core";
import { SyncError } from "@omnesis/types";
import { dayOf, normalizeActivity } from "./activity.js";
import { clearScratch, readArchiveFile } from "./archive.js";
import { buildDayDocuments } from "./documents.js";
import { PRODUCTS, isProduct, productLabel, productResource } from "./products.js";
import { GOOGLE_ACTIVITY_TABLE, activityRow } from "./schemas.js";
import { Staging } from "./staging.js";
import { emptyCursor } from "./state.js";
import { renewalUrl } from "./tokens.js";
import type { GoogleActivityCursor, ProductState } from "./state.js";
import type { Product } from "./products.js";
import type { PortabilityClient } from "./portability-api.js";
import type { DayActivity } from "./documents.js";
import type { ActivityEvent } from "./activity.js";
import type { DocumentInput, ProviderId, SourceId, SyncIssue } from "@omnesis/types";
import type { SourceAnalyticsAccess, StructuredSyncResult } from "@omnesis/source-sdk";
import type { AccessTokenSource, FetchLike, StoredGrant } from "./tokens.js";

const log = createLogger("source:google-activity");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Google accepts one export of a product per 24 hours. */
const EXPORT_SPACING_MS = DAY_MS;
/**
 * How far before the last export's end the next one starts. The two windows
 * overlap so a record Google filed late is not missed; a record read twice
 * lands on the same row.
 */
const EXPORT_OVERLAP_MS = HOUR_MS;
/** Google asks that a running export be asked after no more often than this. */
const POLL_SPACING_MS = 5 * 60 * 1000;
/** Google gives an export up to seven days; one still running after this is abandoned. */
const JOB_ABANDON_MS = 8 * DAY_MS;
/** How many times Google will run a failed export again. */
const MAX_RETRIES = 3;
/** Days whose documents one page rebuilds. */
const DAYS_PER_PAGE = 25;
/** The most records one day's documents carry. */
const DAY_RECORD_LIMIT = 5000;
/** The owner is told about the consent's end this long ahead. */
const CONSENT_NOTICE_MS = 30 * DAY_MS;

const COVERAGE_DETAIL =
  "Google exports the activity it still holds. Activity from before its history settings " +
  "were turned on, or that auto-delete has removed, is not here.";

export interface GoogleActivitySourceOptions {
  accountId: string;
  sourceId: SourceId;
  providerId: ProviderId;
  stateDir: string;
  configDir: string;
  /** Activity before this time is left out, ISO 8601. */
  dataCutoff?: string;
  /** The OAuth client the account was connected with; names Google's renewal page. */
  clientId: string;
  now: () => Date;
  fetch: FetchLike;
  api: PortabilityClient;
  tokens: AccessTokenSource;
  analytics?: SourceAnalyticsAccess;
}

type Page = StructuredSyncResult<GoogleActivityCursor>;

function sqlString(value: string): string {
  return `'${value.replace(/'/gu, "''")}'`;
}

function dayKey(product: Product, day: string): string {
  return `${product}|${day}`;
}

/**
 * One Google account's activity, read through Data Portability exports.
 *
 * Google has no call that lists activity. Reading it means asking for an
 * export, waiting hours for Google to build it, and downloading the result,
 * at most once a day per product. So a sync is rarely a read: most ticks only
 * ask how an export is going. The cursor carries each product through its
 * loop of request, wait, download and store, and every call to
 * {@link syncStructured} does the one step that is ready:
 *
 * 1. store the next page of a downloaded export as analytics rows;
 * 2. rebuild the day documents those rows changed, from the stored rows;
 * 3. ask after running exports, download one that finished, and request the
 *    next export of any product whose 24 hours have passed.
 *
 * Nothing is ever deleted: an export says what Google holds now, and activity
 * Google has since dropped stays in Omnesis.
 */
export class GoogleActivitySource {
  private readonly staging: Staging;

  constructor(private readonly options: GoogleActivitySourceOptions) {
    this.staging = new Staging(options.stateDir, options.configDir);
  }

  async syncStructured(cursor: GoogleActivityCursor | null, signal?: AbortSignal): Promise<Page> {
    const cur = structuredClone(cursor ?? emptyCursor());
    const grant = await this.options.tokens.grant();

    const stored = await this.storeStagedPage(cur, grant);
    if (stored) return stored;
    const documents = await this.rebuildDays(cur, grant);
    if (documents) return documents;
    return this.advanceExports(cur, grant, signal);
  }

  private page(
    cur: GoogleActivityCursor,
    grant: StoredGrant,
    rest: Omit<Page, "cursor" | "consentExpiresAt" | "progress">,
  ): Page {
    const complete = grant.products.every((p) => cur.products[p]?.storedThrough !== undefined);
    return {
      ...rest,
      cursor: cur,
      consentExpiresAt: grant.consentExpiresAt ?? null,
      progress: {
        phase: complete ? "incremental" : "bootstrap",
        processed: cur.stored,
        coverage: "unknown",
        detail: COVERAGE_DETAIL,
      },
      ...(rest.hasMore ? {} : { fullReadComplete: complete }),
    };
  }

  /** Step 1: one staged file becomes one page of rows. */
  private async storeStagedPage(
    cur: GoogleActivityCursor,
    grant: StoredGrant,
  ): Promise<Page | null> {
    for (const product of PRODUCTS) {
      const state = cur.products[product];
      const staged = state?.staged;
      if (!state || !staged) continue;

      let events: ActivityEvent[];
      try {
        events = await this.staging.readChunk(staged.stageId, staged.next);
      } catch {
        // The staged files are gone. The export job is still known, so the
        // next pass downloads it again.
        log.warn(`Staged ${product} export is unreadable; it will be downloaded again`);
        delete state.staged;
        return this.page(cur, grant, { hasMore: true });
      }

      // An overlapping window can carry a record twice; a page writes it once.
      const unique = new Map(events.map((event) => [event.id, event]));
      const days = new Set(cur.pendingDays);
      for (const event of unique.values()) days.add(dayKey(product, dayOf(event.time)));
      cur.pendingDays = [...days];
      cur.stored += unique.size;

      staged.next += 1;
      if (staged.next >= staged.chunks) {
        state.storedThrough = staged.coversThrough;
        delete state.staged;
        delete state.job;
        delete state.lastFailure;
        await this.staging.remove(staged.stageId);
        log.info(`Stored the ${product} export through ${state.storedThrough}`);
      }
      return this.page(cur, grant, {
        hasMore: true,
        analytics: {
          tableName: GOOGLE_ACTIVITY_TABLE,
          records: [...unique.values()].map((event) => activityRow(event, this.options.accountId)),
        },
      });
    }
    return null;
  }

  /** Step 2: the documents of days that gained records, rebuilt from the stored rows. */
  private async rebuildDays(cur: GoogleActivityCursor, grant: StoredGrant): Promise<Page | null> {
    if (cur.pendingDays.length === 0) return null;
    const analytics = this.options.analytics;
    if (!analytics) {
      throw new SyncError("unknown", "Google Activity needs to read back the rows it stored.");
    }
    const batch = cur.pendingDays.slice(0, DAYS_PER_PAGE);
    const documents: DocumentInput[] = [];
    for (const key of batch) {
      const [product, day] = key.split("|");
      if (!isProduct(product) || !day || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) continue;
      const { rows } = await analytics.query(
        `SELECT id, CAST(round(epoch(time) * 1000) AS BIGINT) AS at_ms, title, title_url, ` +
          `subtitle, detail FROM ${GOOGLE_ACTIVITY_TABLE} ` +
          `WHERE account = ${sqlString(this.options.accountId)} ` +
          `AND product = ${sqlString(product)} AND day = DATE ${sqlString(day)} ` +
          `ORDER BY time, id`,
        { limit: DAY_RECORD_LIMIT + 1 },
      );
      if (rows.length === 0) continue;
      const optional = (value: unknown): string | null =>
        typeof value === "string" && value.length > 0 ? value : null;
      const activities: DayActivity[] = rows.slice(0, DAY_RECORD_LIMIT).map((row) => ({
        id: String(row.id),
        time: new Date(Number(row.at_ms)).toISOString(),
        title: String(row.title ?? ""),
        titleUrl: optional(row.title_url),
        subtitle: optional(row.subtitle),
        detail: optional(row.detail),
      }));
      documents.push(
        ...buildDayDocuments({
          product,
          day,
          activities,
          sourceId: this.options.sourceId,
          providerId: this.options.providerId,
          truncated: rows.length > DAY_RECORD_LIMIT,
        }),
      );
    }
    cur.pendingDays = cur.pendingDays.slice(batch.length);
    return this.page(cur, grant, { hasMore: true, documents });
  }

  /** Step 3: move each product's export along by whatever is ready. */
  private async advanceExports(
    cur: GoogleActivityCursor,
    grant: StoredGrant,
    signal?: AbortSignal,
  ): Promise<Page> {
    const now = this.options.now();
    const nowIso = now.toISOString();

    for (const product of grant.products) {
      const state = (cur.products[product] ??= {});
      const job = state.job;
      if (job) {
        const checked = job.checkedAt ? Date.parse(job.checkedAt) : 0;
        if (now.getTime() - checked < POLL_SPACING_MS) continue;
        const status = await this.options.api.jobState(job.id, signal);
        job.checkedAt = nowIso;
        if (status.state === "COMPLETE") {
          const issues = await this.download(
            product,
            state,
            status.urls,
            status.exportTime,
            signal,
          );
          return this.page(cur, grant, { hasMore: true, issues });
        }
        if (status.state === "FAILED" && job.retries < MAX_RETRIES) {
          const id = await this.options.api.retry(job.id, signal);
          state.job = { id, requestedAt: nowIso, retries: job.retries + 1, checkedAt: nowIso };
          log.warn(`Google failed the ${product} export; asked for it again`);
          return this.page(cur, grant, { hasMore: true });
        }
        if (status.state === "FAILED" || status.state === "CANCELLED") {
          this.giveUp(state, now, `Google could not build the export (${status.state}).`);
          continue;
        }
        if (now.getTime() - Date.parse(job.requestedAt) > JOB_ABANDON_MS) {
          this.giveUp(state, now, "Google did not finish the export within a week.");
        }
        continue;
      }

      if (state.nextExportAt && Date.parse(state.nextExportAt) > now.getTime()) continue;
      const startTime = state.storedThrough
        ? new Date(Date.parse(state.storedThrough) - EXPORT_OVERLAP_MS).toISOString()
        : this.options.dataCutoff;
      const outcome = await this.options.api.initiate(productResource(product), startTime, signal);
      if (outcome.kind === "one-time-spent") {
        throw new SyncError(
          "auth",
          "Google was given access for a single export, and it has been used. Connect the " +
            "account again and choose 180 days.",
        );
      }
      if (outcome.kind === "started") {
        state.job = { id: outcome.jobId, requestedAt: nowIso, retries: 0, checkedAt: nowIso };
        state.nextExportAt = new Date(now.getTime() + EXPORT_SPACING_MS).toISOString();
        log.info(`Requested a ${product} export${startTime ? ` from ${startTime}` : ""}`);
      } else if (outcome.kind === "too-soon") {
        state.nextExportAt = outcome.retryAt;
      } else {
        this.giveUp(state, now, "Google says this product was not shared with Omnesis.");
      }
      // Returned at once, so a failure further down the list cannot lose the
      // job id Google just issued.
      return this.page(cur, grant, { hasMore: true });
    }

    // Reached once per cycle, with nothing in flight on disk.
    await clearScratch(this.options.stateDir);
    await this.staging.removeAllExcept(
      new Set(
        PRODUCTS.map((p) => cur.products[p]?.staged?.stageId).filter((id) => id !== undefined),
      ),
    );
    // Read again: a token refresh during this pass may have moved the
    // consent's end date, which is how a renewal at Google is noticed.
    const latest = await this.options.tokens.grant();
    return this.page(cur, latest, {
      hasMore: false,
      issues: [...this.failureIssues(cur, latest), ...this.consentIssue(latest, now)],
    });
  }

  private giveUp(state: ProductState, now: Date, reason: string): void {
    delete state.job;
    delete state.staged;
    state.lastFailure = reason;
    const soonest = now.getTime() + EXPORT_SPACING_MS;
    const planned = state.nextExportAt ? Date.parse(state.nextExportAt) : 0;
    state.nextExportAt = new Date(Math.max(soonest, planned)).toISOString();
  }

  /** Download a finished export and stage its records for the pages that follow. */
  private async download(
    product: Product,
    state: ProductState,
    urls: readonly string[],
    exportTime: string | undefined,
    signal?: AbortSignal,
  ): Promise<SyncIssue[]> {
    const { accountId, dataCutoff, stateDir } = this.options;
    const cutoff = dataCutoff ? Date.parse(dataCutoff) : Number.NEGATIVE_INFINITY;
    const stageId = randomUUID();
    const writer = await this.staging.writer(stageId);
    const totals = { records: 0, oversized: 0, jsonFiles: 0, otherFiles: 0 };
    let unreadable = 0;
    let kept = 0;
    try {
      for (const url of urls) {
        const read = await readArchiveFile({
          url,
          stateDir,
          fetch: this.options.fetch,
          signal,
          drain: () => writer.drain(),
          onRecord: (json) => {
            let raw: unknown;
            try {
              raw = JSON.parse(json);
            } catch {
              unreadable++;
              return;
            }
            const event = normalizeActivity(raw, product, accountId);
            if (!event) {
              unreadable++;
              return;
            }
            if (Date.parse(event.time) < cutoff) return;
            kept++;
            writer.add(event);
          },
        });
        totals.records += read.records;
        totals.oversized += read.oversized;
        totals.jsonFiles += read.jsonFiles;
        totals.otherFiles += read.otherFiles;
      }
    } catch (err) {
      await writer.drain();
      await this.staging.remove(stageId);
      throw err;
    }
    const chunks = await writer.finish();
    const job = state.job;
    const label = productLabel(product);
    log.info(
      `Read the ${product} export: ${kept} records kept of ${totals.records}, ` +
        `${totals.jsonFiles} JSON files, ${totals.otherFiles} other files`,
    );

    if (totals.jsonFiles === 0 && totals.otherFiles > 0) {
      // Google delivered something, and none of it was the JSON this reads.
      // The time covered is not advanced, so nothing is skipped over.
      await this.staging.remove(stageId);
      this.giveUp(state, this.options.now(), "The export held no activity file Omnesis can read.");
      return [];
    }

    const coversThrough = exportTime ?? job?.requestedAt ?? this.options.now().toISOString();
    if (chunks === 0) {
      await this.staging.remove(stageId);
      state.storedThrough = coversThrough;
      delete state.job;
      delete state.lastFailure;
    } else {
      state.staged = { stageId, chunks, next: 0, coversThrough };
    }

    const skipped = unreadable + totals.oversized;
    return skipped > 0
      ? [
          {
            scope: "item",
            kind: "unknown",
            count: skipped,
            subject: label,
            message:
              `${skipped} ${skipped === 1 ? "entry" : "entries"} in the ${label} export ` +
              `${skipped === 1 ? "was" : "were"} not an activity record Omnesis can read and ` +
              `${skipped === 1 ? "was" : "were"} left out.`,
          },
        ]
      : [];
  }

  private failureIssues(cur: GoogleActivityCursor, grant: StoredGrant): SyncIssue[] {
    return grant.products.flatMap((product) => {
      const state = cur.products[product];
      if (!state?.lastFailure) return [];
      const label = productLabel(product);
      return [
        {
          scope: "partition" as const,
          kind: "unknown" as const,
          count: 1,
          subject: label,
          message:
            `${label} activity is not up to date. ${state.lastFailure} Omnesis asks Google ` +
            "for a new export once a day.",
        },
      ];
    });
  }

  /**
   * A word ahead of the consent's end, with where to extend it. Google lets
   * the owner renew without signing in again, which keeps the connection and
   * moves the date; once the date passes only a new sign-in brings it back.
   */
  private consentIssue(grant: StoredGrant, now: Date): SyncIssue[] {
    if (!grant.consentExpiresAt) return [];
    const left = Date.parse(grant.consentExpiresAt) - now.getTime();
    if (!(left > 0 && left <= CONSENT_NOTICE_MS)) return [];
    const until = grant.consentExpiresAt.slice(0, 10);
    const link = renewalUrl(this.options.clientId);
    return [
      {
        scope: "partition",
        kind: "auth",
        count: 1,
        code: "consent-expiring",
        message: `Google ends this access on ${until}. Renew it before then to keep activity up to date.`,
        remediation: {
          summary: `Renew the access before ${until}`,
          steps: link
            ? [
                `Open ${link} while signed in to this Google account and extend the access.`,
                "Or connect the account again, choosing 180 days.",
              ]
            : ["Connect the account again, choosing 180 days."],
          restartRequired: false,
        },
      },
    ];
  }
}
