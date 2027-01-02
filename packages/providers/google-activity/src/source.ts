// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { extname } from "node:path";
import { randomUUID } from "node:crypto";
import { createLogger } from "@omnesis/core";
import { SyncError } from "@omnesis/types";
import { clearScratch, localFault, readArchiveFile } from "./archive.js";
import { FAMILIES, pendingDocument, readPendingDocument } from "./families.js";
import { readerFor } from "./readers.js";
import {
  RESOURCES,
  isTimeFiltered,
  resourceFamily,
  resourceGroup,
  resourceLabel,
} from "./resources.js";
import { Staging } from "./staging.js";
import { emptyCursor } from "./state.js";
import { earliestEnd, endsSoon, renewalUrl, sharedResources } from "./tokens.js";
import type { DocumentContext } from "./itemized.js";
import type { GoogleActivityCursor, ResourceState } from "./state.js";
import type { Resource } from "./resources.js";
import type { PortabilityClient } from "./portability-api.js";
import type { StagedRecord } from "./families.js";
import type { DocumentInput, ProviderId, SourceId, SyncIssue } from "@omnesis/types";
import type {
  SourceAnalyticsAccess,
  StructuredSyncResult,
  SyncFrontier,
} from "@omnesis/source-sdk";
import type { AccessTokenSource, FetchLike, LiveGrant } from "./tokens.js";

const log = createLogger("source:google-activity");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Google accepts one export of a resource per 24 hours. */
const EXPORT_SPACING_MS = DAY_MS;
/**
 * How long this source ordinarily goes between two things to read: the spacing
 * of its exports, and the hours Google takes to build one.
 */
export const EXPORT_DELAY_MS = EXPORT_SPACING_MS + 12 * HOUR_MS;
/**
 * How far before the last export's end the next one starts. The two windows
 * overlap so a record Google filed late is not missed, such as what a device
 * did while offline and sent days afterwards; a record read twice lands on the
 * same row.
 */
const EXPORT_OVERLAP_MS = 7 * DAY_MS;
/** Google asks that a running export be asked after no more often than this. */
const POLL_SPACING_MS = 5 * 60 * 1000;
/** Google gives an export up to seven days; one still running after this is abandoned. */
const JOB_ABANDON_MS = 8 * DAY_MS;
/** Google deletes an export this long after building it. */
const ARCHIVE_KEPT_MS = 14 * DAY_MS;
/** How many times Google will run a failed export again. */
const MAX_RETRIES = 3;
/** Documents one page rebuilds. */
const DOCUMENTS_PER_PAGE = 25;

const COVERAGE_DETAIL =
  "Google exports what it still holds. Activity from before its history settings were " +
  "turned on, or that auto-delete has removed, is not here.";

/** Whether a failure is certain to be the same for every kind of data. */
function isAboutAll(err: unknown): boolean {
  return err instanceof SyncError && (err.kind === "network" || err.kind === "rate-limit");
}

/** When Google can be asked again: the time it named, and never at once. */
function notBefore(named: string, now: Date): string {
  return new Date(Math.max(Date.parse(named), now.getTime() + HOUR_MS)).toISOString();
}

export interface GoogleActivitySourceOptions {
  accountId: string;
  sourceId: SourceId;
  providerId: ProviderId;
  stateDir: string;
  configDir: string;
  /** Dated records before this time are left out, ISO 8601. */
  dataCutoff?: string;
  /** The OAuth client the account was connected with; names Google's renewal page. */
  clientId: string;
  now: () => Date;
  fetch: FetchLike;
  /** The API, under the consent that covers a resource. */
  apiFor: (resource: Resource) => PortabilityClient;
  tokens: AccessTokenSource;
  analytics?: SourceAnalyticsAccess;
}

type Page = StructuredSyncResult<GoogleActivityCursor>;

function clearFailure(state: ResourceState): void {
  delete state.lastFailure;
  delete state.lastFailureKind;
}

/**
 * One Google account's data, read through Data Portability exports.
 *
 * Google has no call that lists any of it. Reading a resource means asking
 * for an export, waiting hours for Google to build it, and downloading the
 * result, at most once a day per resource. So a sync is rarely a read: most
 * ticks only ask how an export is going. The cursor carries each resource
 * through its loop of request, wait, download and store, and every call to
 * {@link syncStructured} does the one step that is ready:
 *
 * 1. store the next page of a downloaded export as analytics rows;
 * 2. rebuild the documents those rows changed, from the stored rows;
 * 3. ask after running exports, download one that finished, and request the
 *    next export of any resource whose 24 hours have passed.
 *
 * Nothing is ever deleted: an export says what Google holds now, and what
 * Google has since dropped, or the owner has since removed there, stays in
 * Omnesis.
 */
export class GoogleActivitySource {
  private readonly staging: Staging;
  /**
   * What failed in this cycle. Each is left alone until the cycle ends, which
   * then fails with the first of them.
   */
  private readonly failed = new Map<Resource, { at: number; err: unknown }>();
  /** What the last cycle was cut off in, taken last by the next so it cannot hold up the rest. */
  private cutOffIn: Resource | undefined;

  constructor(private readonly options: GoogleActivitySourceOptions) {
    this.staging = new Staging(options.stateDir, options.configDir);
  }

  async syncStructured(cursor: GoogleActivityCursor | null, signal?: AbortSignal): Promise<Page> {
    const cur = structuredClone(cursor ?? emptyCursor());
    const grant = await this.options.tokens.current(signal);

    const stored = await this.storeStagedPage(cur, grant);
    if (stored) return stored;
    const documents = await this.rebuildDocuments(cur, grant);
    if (documents) return documents;
    return this.advanceExports(cur, grant, signal);
  }

  private page(
    cur: GoogleActivityCursor,
    grant: LiveGrant,
    rest: Omit<Page, "cursor" | "consentExpiresAt" | "progress">,
  ): Page {
    const complete = sharedResources(grant.consents).every(
      (p) => cur.resources[p]?.storedThrough !== undefined,
    );
    return {
      ...rest,
      cursor: cur,
      consentExpiresAt: earliestEnd(grant.consents) ?? null,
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
  private async storeStagedPage(cur: GoogleActivityCursor, grant: LiveGrant): Promise<Page | null> {
    for (const resource of RESOURCES) {
      const state = cur.resources[resource];
      const staged = state?.staged;
      if (!state || !staged) continue;

      let records: StagedRecord[];
      try {
        records = await this.staging.readChunk(staged.stageId, staged.next);
      } catch {
        // The staged files are gone. The export job is still known, so the
        // next pass downloads it again.
        log.warn(`Staged ${resource} export is unreadable; it will be downloaded again`);
        delete state.staged;
        return this.page(cur, grant, { hasMore: true });
      }

      const family = resourceFamily(resource);
      const handler = FAMILIES[family];
      // An overlapping window can carry a record twice; a page writes it once.
      const unique = new Map(records.map((record) => [record.id, record]));
      const pending = new Set(cur.pendingDocuments);
      for (const record of unique.values()) {
        for (const key of handler.documentKeys(record)) pending.add(pendingDocument(family, key));
      }
      cur.pendingDocuments = [...pending];
      cur.stored += unique.size;

      staged.next += 1;
      if (staged.next >= staged.chunks) {
        if (staged.coversThrough) state.storedThrough = staged.coversThrough;
        delete state.staged;
        delete state.job;
        clearFailure(state);
        // The files stay until the cycle ends: if this page is not saved, it
        // is stored again from them.
        log.info(
          `Stored the ${resource} export through ${staged.coversThrough || "an unknown time"}`,
        );
      }
      return this.page(cur, grant, {
        hasMore: true,
        analytics: {
          tableName: handler.tableName,
          records: [...unique.values()].map((record) =>
            handler.row(record, this.options.accountId),
          ),
        },
      });
    }
    return null;
  }

  /** Step 2: the documents that gained records, rebuilt from the stored rows. */
  private async rebuildDocuments(
    cur: GoogleActivityCursor,
    grant: LiveGrant,
  ): Promise<Page | null> {
    if (cur.pendingDocuments.length === 0) return null;
    const analytics = this.options.analytics;
    if (!analytics) {
      throw new SyncError("unknown", "Google Activity needs to read back the rows it stored.");
    }
    const ctx: DocumentContext = {
      account: this.options.accountId,
      sourceId: this.options.sourceId,
      providerId: this.options.providerId,
      undatedAt: grant.connectedAt,
      query: async (sql, limit) => (await analytics.query(sql, { limit })).rows,
    };
    const batch = cur.pendingDocuments.slice(0, DOCUMENTS_PER_PAGE);
    const documents: DocumentInput[] = [];
    for (const pending of batch) {
      const named = readPendingDocument(pending);
      if (named) documents.push(...(await FAMILIES[named.family].buildDocuments(named.key, ctx)));
    }
    cur.pendingDocuments = cur.pendingDocuments.slice(batch.length);
    return this.page(cur, grant, { hasMore: true, documents });
  }

  /** Step 3: move each resource's export along by whatever is ready. */
  private async advanceExports(
    cur: GoogleActivityCursor,
    grant: LiveGrant,
    signal?: AbortSignal,
  ): Promise<Page> {
    const now = this.options.now();

    const shared = sharedResources(grant.consents);
    const last = shared.filter((resource) => resource === this.cutOffIn);
    for (const resource of [...shared.filter((each) => !last.includes(each)), ...last]) {
      const earlier = this.failed.get(resource);
      if (earlier && now.getTime() - earlier.at < POLL_SPACING_MS) continue;
      this.failed.delete(resource);
      const before = structuredClone(cur.resources[resource] ?? {});
      try {
        const page = await this.advanceResource(resource, cur, grant, now, signal);
        if (page) return page;
      } catch (err) {
        if (signal?.aborted || isAboutAll(err)) {
          if (signal?.aborted) this.cutOffIn = resource;
          this.failed.clear();
          throw err;
        }
        // One kind of data Google will not serve must not hold up the rest.
        cur.resources[resource] = before;
        this.failed.set(resource, { at: now.getTime(), err });
      }
    }

    // Reached once per cycle, with nothing in flight on disk.
    await clearScratch(this.options.stateDir);
    await this.staging.removeAllExcept(
      new Set(
        RESOURCES.map((p) => cur.resources[p]?.staged?.stageId).filter((id) => id !== undefined),
      ),
    );
    const [failure] = this.failed.values();
    this.failed.clear();
    if (failure) throw failure.err;

    // Read again: a token refresh during this pass may have moved the
    // consent's end date, which is how a renewal at Google is noticed.
    const latest = await this.options.tokens.grant();
    return this.page(cur, latest, {
      hasMore: false,
      frontier: this.frontier(cur, latest),
      issues: [
        ...this.failureIssues(cur, latest),
        ...this.endedIssue(latest),
        ...this.consentIssue(latest, now),
      ],
    });
  }

  /** Move one resource's export along. Returns a page when something changed. */
  private async advanceResource(
    resource: Resource,
    cur: GoogleActivityCursor,
    grant: LiveGrant,
    now: Date,
    signal?: AbortSignal,
  ): Promise<Page | null> {
    const nowIso = now.toISOString();
    const state = (cur.resources[resource] ??= {});
    const api = this.options.apiFor(resource);
    const { job } = state;
    if (job) {
      const checked = job.checkedAt ? Date.parse(job.checkedAt) : 0;
      if (now.getTime() - checked < POLL_SPACING_MS) return null;
      const age = now.getTime() - Date.parse(job.requestedAt);
      const status =
        age > ARCHIVE_KEPT_MS
          ? { state: "GONE" as const, urls: [] }
          : await api.jobState(job.id, signal);
      job.checkedAt = nowIso;
      if (status.state === "GONE") {
        // The time covered is unmoved, so the next export starts where this
        // one did. It is asked for as soon as Google's spacing allows.
        log.warn(`Google no longer has the ${resource} export; asking for a new one`);
        delete state.job;
        delete state.staged;
        return this.page(cur, grant, { hasMore: true });
      }
      if (status.state === "COMPLETE") {
        let issues: SyncIssue[] = [];
        try {
          issues = await this.download(resource, state, status.urls, status.exportTime, signal);
        } catch (err) {
          if (signal?.aborted) throw err;
          // A failure to fetch or to store is tried again; an export that
          // cannot be read would fail the same way every time.
          if (localFault(err) || (err instanceof SyncError && err.kind !== "unknown")) throw err;
          const why = err instanceof Error ? err.message : String(err);
          log.warn(`The ${resource} export could not be read: ${why}`);
          this.giveUp(state, now, "export", `The export could not be read (${why}).`);
        }
        return this.page(cur, grant, { hasMore: true, issues });
      }
      if (status.state === "FAILED" && job.retries < MAX_RETRIES) {
        const id = await api.retry(job.id, signal);
        if (id) {
          state.job = {
            ...job,
            id,
            requestedAt: nowIso,
            retries: job.retries + 1,
            checkedAt: nowIso,
          };
          log.warn(`Google failed the ${resource} export; asked for it again`);
          return this.page(cur, grant, { hasMore: true });
        }
      }
      if (status.state === "FAILED" || status.state === "CANCELLED") {
        this.giveUp(state, now, "export", `Google could not build the export (${status.state}).`);
      } else if (age > JOB_ABANDON_MS) {
        this.giveUp(state, now, "export", "Google did not finish the export within a week.");
      } else {
        return null;
      }
      return this.page(cur, grant, { hasMore: true });
    }

    if (state.nextExportAt && Date.parse(state.nextExportAt) > now.getTime()) return null;
    // A resource Google cannot filter by time is exported whole every time.
    const startTime = !isTimeFiltered(resource)
      ? undefined
      : state.storedThrough
        ? new Date(Date.parse(state.storedThrough) - EXPORT_OVERLAP_MS).toISOString()
        : this.options.dataCutoff;
    const outcome = await api.initiate(resourceGroup(resource), startTime, signal);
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
      log.info(`Requested a ${resource} export${startTime ? ` from ${startTime}` : ""}`);
    } else if (outcome.kind === "existing") {
      // Asked for by an earlier connection of this account. It is read as if
      // this one had asked, and at once, since Google has already built it.
      state.job = { id: outcome.jobId, requestedAt: nowIso, retries: 0, existing: true };
      state.nextExportAt = notBefore(outcome.retryAt, now);
      log.info(`Google already has a ${resource} export; reading that one`);
    } else if (outcome.kind === "too-soon") {
      state.nextExportAt = notBefore(outcome.retryAt, now);
    } else {
      this.giveUp(state, now, "not-shared", "Google says this was not shared with Omnesis.");
    }
    // Returned at once, so a failure further down the list cannot lose the
    // job id Google just issued.
    return this.page(cur, grant, { hasMore: true });
  }

  /**
   * What a finished cycle says about how current the source is. An export holds
   * what Google had when it was taken, so the source reaches no further than the
   * resource read longest ago, and a cycle that did not move that time forward
   * has read nothing new. It is dated, never vouched for: Google can file
   * activity later than any overlap between exports reaches back.
   *
   * A resource Google says was never shared is not part of what this account
   * shares; its issue says so. Any other resource whose last export failed is a
   * gap for as long as it stays failed, and the source is then dated from what
   * it holds, not from a cycle that read nothing.
   */
  private frontier(cur: GoogleActivityCursor, grant: LiveGrant): SyncFrontier {
    let through = Infinity;
    const gaps: string[] = [];
    for (const resource of sharedResources(grant.consents)) {
      const state = cur.resources[resource];
      if (state?.storedThrough) through = Math.min(through, Date.parse(state.storedThrough));
      else if (!state?.lastFailure) return { upstreamRead: false };
      else if (state.lastFailureKind === "not-shared") continue;
      if (state.lastFailure) gaps.push(resourceLabel(resource));
    }
    gaps.push(...grant.ended.map(resourceLabel));
    if (!Number.isFinite(through)) return { upstreamRead: false };
    const cycleStartedAt = new Date(through).toISOString();
    if (gaps.length > 0) {
      delete cur.reportedThrough;
      return { cycleStartedAt, gaps };
    }
    if (cycleStartedAt === cur.reportedThrough) return { upstreamRead: false };
    cur.reportedThrough = cycleStartedAt;
    return { cycleStartedAt };
  }

  private giveUp(
    state: ResourceState,
    now: Date,
    kind: NonNullable<ResourceState["lastFailureKind"]>,
    reason: string,
  ): void {
    delete state.job;
    delete state.staged;
    state.lastFailure = reason;
    state.lastFailureKind = kind;
    const soonest = now.getTime() + EXPORT_SPACING_MS;
    const planned = state.nextExportAt ? Date.parse(state.nextExportAt) : 0;
    state.nextExportAt = new Date(Math.max(soonest, planned)).toISOString();
  }

  /** Download a finished export and stage its records for the pages that follow. */
  private async download(
    resource: Resource,
    state: ResourceState,
    urls: readonly string[],
    exportTime: string | undefined,
    signal?: AbortSignal,
  ): Promise<SyncIssue[]> {
    const { accountId, dataCutoff, stateDir } = this.options;
    const cutoff = dataCutoff ? Date.parse(dataCutoff) : Number.NEGATIVE_INFINITY;
    const stageId = randomUUID();
    const writer = await this.staging.writer(stageId);
    const totals = { kept: 0, tooOld: 0, unreadable: 0, readFiles: 0, otherFiles: 0 };
    const otherNames: string[] = [];
    const reader = readerFor(resource, accountId, {
      add: (record, at) => {
        if (at !== undefined && Date.parse(at) < cutoff) {
          totals.tooOld++;
          return;
        }
        totals.kept++;
        writer.add(record);
      },
      unreadable: () => {
        totals.unreadable++;
      },
    });
    let chunks: number;
    try {
      for (const url of urls) {
        const read = await readArchiveFile({
          url,
          stateDir,
          fetch: this.options.fetch,
          signal,
          drain: () => writer.drain(),
          route: (fileName) => reader.open(fileName),
        });
        totals.unreadable += read.oversized + read.damaged;
        totals.readFiles += read.readFiles;
        totals.otherFiles += read.otherFiles;
        otherNames.push(...read.otherNames);
      }
      reader.finish?.();
      chunks = await writer.finish();
    } catch (err) {
      await writer.drain();
      await this.staging.remove(stageId);
      throw err;
    }
    const job = state.job;
    const label = resourceLabel(resource);
    // Their types only: a map or a list can carry a private name.
    const types = [...new Set(otherNames.map((name) => extname(name) || "no extension"))].join(" ");
    log.info(
      `Read the ${resource} export: ${totals.kept} records kept, ${totals.readFiles} files ` +
        `read, ${totals.otherFiles} passed over${types ? ` (${types})` : ""}`,
    );

    const unread = this.nothingRead(urls, totals, otherNames);
    if (unread) {
      // The time covered is not advanced, so nothing is skipped over.
      await this.staging.remove(stageId);
      this.giveUp(state, this.options.now(), "export", unread);
      return [];
    }

    // An export reaches at least the moment it was asked for. One Google
    // already had was asked for earlier, at a time and from a start nothing
    // says: what it leaves out is unknown, so where a start matters it moves no
    // date and the next export begins where this one should have.
    const coversThrough = job?.existing
      ? isTimeFiltered(resource)
        ? ""
        : (exportTime ?? "")
      : (exportTime ?? job?.requestedAt ?? "");
    if (chunks === 0) {
      await this.staging.remove(stageId);
      if (coversThrough) state.storedThrough = coversThrough;
      delete state.job;
      clearFailure(state);
    } else {
      state.staged = { stageId, chunks, next: 0, coversThrough };
    }

    const skipped = totals.unreadable;
    return skipped > 0
      ? [
          {
            scope: "item",
            kind: "unknown",
            count: skipped,
            subject: label,
            message:
              `${skipped} ${skipped === 1 ? "entry" : "entries"} in the ${label} export ` +
              `${skipped === 1 ? "was" : "were"} not a record Omnesis can read and ` +
              `${skipped === 1 ? "was" : "were"} left out.`,
          },
        ]
      : [];
  }

  /**
   * Why an export counts as not read at all, or `null` for one that was. An
   * export with nothing in it but Google's index is a kind of data the account
   * has none of.
   */
  private nothingRead(
    urls: readonly string[],
    totals: {
      kept: number;
      tooOld: number;
      unreadable: number;
      readFiles: number;
      otherFiles: number;
    },
    otherNames: readonly string[],
  ): string | null {
    if (urls.length === 0) return "Google finished the export without saying where to download it.";
    if (totals.readFiles === 0 && totals.otherFiles > 0) {
      // The names say what the export did hold.
      const names = otherNames
        .slice(0, 5)
        .map((name) => name.split("/").pop())
        .join(", ");
      return `The export held no file Omnesis can read (it held: ${names}).`;
    }
    if (totals.kept === 0 && totals.tooOld === 0 && totals.unreadable > 0) {
      return "The export held nothing Omnesis can read.";
    }
    return null;
  }

  private failureIssues(cur: GoogleActivityCursor, grant: LiveGrant): SyncIssue[] {
    return sharedResources(grant.consents).flatMap((resource) => {
      const state = cur.resources[resource];
      if (!state?.lastFailure) return [];
      const label = resourceLabel(resource);
      return [
        {
          scope: "partition" as const,
          kind: "unknown" as const,
          count: 1,
          subject: label,
          // Never read, so nothing Omnesis holds has fallen behind.
          ...(state.storedThrough ? {} : { severity: "info" as const }),
          message:
            `${label} is not up to date. ${state.lastFailure} Omnesis asks Google ` +
            "for a new export once a day.",
        },
      ];
    });
  }

  /** What an ended consent covered, when others still keep the source going. */
  private endedIssue(grant: LiveGrant): SyncIssue[] {
    if (grant.ended.length === 0) return [];
    const labels = grant.ended.map(resourceLabel).join(", ");
    return [
      {
        scope: "partition",
        kind: "auth",
        count: grant.ended.length,
        code: "consent-ended",
        message: `Google ended the access to: ${labels}. What was imported stays, and is no longer updated.`,
        remediation: {
          summary: "Connect this account again",
          steps: ["Connect the account again, and leave these ticked on Google's screen."],
          restartRequired: false,
        },
      },
    ];
  }

  /**
   * A word ahead of the consent's end, with where to extend it. Google lets
   * the owner renew without signing in again, which keeps the connection and
   * moves the date; once the date passes only a new sign-in brings it back.
   */
  private consentIssue(grant: LiveGrant, now: Date): SyncIssue[] {
    const end = earliestEnd(grant.consents);
    if (!end || !endsSoon(grant.consents, now) || Date.parse(end) <= now.getTime()) return [];
    const until = end.slice(0, 10);
    return [
      {
        scope: "partition",
        kind: "auth",
        count: 1,
        code: "consent-expiring",
        // Nothing is missing yet: the access still works until that day.
        severity: "info",
        message: `Google ends this access on ${until}. Renew it before then to keep this source up to date.`,
        remediation: {
          summary: `Renew the access before ${until}`,
          steps: [
            `Open ${renewalUrl(this.options.clientId)} while signed in to this Google account ` +
              "and extend the access.",
          ],
          restartRequired: false,
        },
      },
    ];
  }
}
