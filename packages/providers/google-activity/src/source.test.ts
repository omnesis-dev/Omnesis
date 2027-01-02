// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, expect, test } from "vitest";
import { SyncError } from "@omnesis/types";
import { ROWS_PER_READ } from "./itemized.js";
import { PortabilityClient } from "./portability-api.js";
import { GoogleActivitySource } from "./source.js";
import { STAGE_CHUNK_EVENTS } from "./staging.js";
import {
  ACCOUNT,
  CLIENT_ID,
  FakeAnalytics,
  FakeGoogle,
  record,
  removeTempDirs,
  tempDir,
  writeClient,
  writeTestGrant,
  zipOf,
} from "./testing/fakes.js";
import { AccessTokenSource } from "./tokens.js";
import type { Resource } from "./resources.js";
import type { GoogleActivityCursor } from "./state.js";
import type { Consent } from "./tokens.js";
import type { StructuredSyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId, SyncIssue } from "@omnesis/types";

afterEach(removeTempDirs);

const HOUR = 60 * 60 * 1000;

type Page = StructuredSyncResult<GoogleActivityCursor>;

async function setup(
  options: { resources?: Resource[]; grant?: Partial<Consent>; dataCutoff?: string } = {},
) {
  const configDir = tempDir();
  const stateDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir, { resources: options.resources ?? ["search"], ...options.grant });
  const google = new FakeGoogle();
  const table = new FakeAnalytics();
  const clock = { now: new Date("2026-12-20T12:00:00.000Z") };
  const now = (): Date => new Date(clock.now);
  const build = (accountId = ACCOUNT): GoogleActivitySource => {
    const tokens = new AccessTokenSource({ configDir, accountId, fetch: google.fetch, now });
    return new GoogleActivitySource({
      accountId,
      sourceId: `google-activity:${accountId}` as SourceId,
      providerId: "google-activity" as ProviderId,
      stateDir,
      configDir,
      ...(options.dataCutoff ? { dataCutoff: options.dataCutoff } : {}),
      clientId: CLIENT_ID,
      now,
      fetch: google.fetch,
      apiFor: (resource) =>
        new PortabilityClient({
          fetch: google.fetch,
          accessToken: (signal) => tokens.accessToken(resource, signal),
          now,
        }),
      tokens,
      analytics: table,
    });
  };
  const source = build();
  let cursor: GoogleActivityCursor | null = null;

  /** One sync cycle: pages until the source says there is nothing more. */
  const cycle = async (from: GoogleActivitySource = source) => {
    const pages: Page[] = [];
    for (let guard = 0; guard < 200; guard++) {
      // Through JSON, as the host stores it between pages.
      const page = await from.syncStructured(
        cursor ? (JSON.parse(JSON.stringify(cursor)) as GoogleActivityCursor) : null,
      );
      table.write(page.analytics);
      cursor = page.cursor;
      pages.push(page);
      if (!page.hasMore) break;
    }
    const last = pages[pages.length - 1] as Page;
    expect(last.hasMore).toBe(false);
    return {
      pages,
      last,
      documents: pages.flatMap((page) => page.documents ?? []) as DocumentInput[],
      issues: pages.flatMap((page) => page.issues ?? []) as SyncIssue[],
    };
  };
  const advance = (ms: number): void => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  return {
    configDir,
    stateDir,
    google,
    table,
    clock,
    source,
    build,
    cycle,
    advance,
    cursor: () => cursor as GoogleActivityCursor,
    setCursor: (next: GoogleActivityCursor | null) => {
      cursor = next;
    },
  };
}

test("a first sync asks for a full export and waits for it", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  const first = await t.cycle();
  const requests = t.google.requests(":initiate");
  expect(requests.map((call) => call.body)).toEqual([
    { resources: ["myactivity.search"] },
    { resources: ["myactivity.youtube"] },
  ]);
  expect(first.documents).toEqual([]);
  expect(first.last.fullReadComplete).toBe(false);
  expect(first.last.progress).toMatchObject({ phase: "bootstrap", coverage: "unknown" });
  expect(first.last.frontier).toEqual({ upstreamRead: false });
  expect(first.last.consentExpiresAt).toBe("2027-06-01T00:00:00.000Z");
  expect(t.cursor().resources.search?.job).toMatchObject({ id: "job-1", retries: 0 });

  // A sync a minute later neither asks again nor polls: Google is given time.
  const calls = t.google.calls.length;
  t.advance(60_000);
  await t.cycle();
  expect(t.google.calls.length).toBe(calls);

  // Half an hour on it asks after the jobs, and nothing more.
  t.advance(30 * 60_000);
  await t.cycle();
  expect(t.google.requests("portabilityArchiveState")).toHaveLength(2);
  expect(t.google.requests(":initiate")).toHaveLength(2);
});

test("a finished export becomes rows and one document per day", async () => {
  const t = await setup();
  await t.cycle();
  t.google.complete(
    "search",
    [
      record("2026-12-18T09:00:00Z", "Searched for trail maps", {
        titleUrl: "https://www.google.com/search?q=trail+maps",
      }),
      record("2026-12-18T09:05:00Z", "Visited the riverside trails page", {
        titleUrl: "https://www.google.com/url?q=https://example.org/trails",
      }),
      record("2026-12-19T20:00:00Z", "Searched for ferry times"),
      // Not a record: no time.
      { title: "Searched for nothing" },
    ],
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);
  const done = await t.cycle();

  expect(t.table.rows.size).toBe(3);
  expect([...t.table.rows.values()].map((row) => row.title_url)).toContain(
    "https://example.org/trails",
  );
  expect(done.documents.map((doc) => doc.externalId).sort()).toEqual([
    "search:2026-12-18",
    "search:2026-12-19",
  ]);
  const day = done.documents.find((doc) => doc.externalId === "search:2026-12-18");
  expect(day?.content).toContain("- 09:00 Searched for trail maps");
  expect(day?.items?.items).toHaveLength(2);
  expect(day?.sourceId).toBe(`google-activity:${ACCOUNT}`);

  expect(done.issues).toEqual([
    expect.objectContaining({ scope: "item", count: 1, subject: "Google Search" }),
  ]);
  expect(done.last.fullReadComplete).toBe(true);
  expect(done.last.progress).toMatchObject({ phase: "incremental", processed: 3 });
  const state = t.cursor().resources.search;
  expect(state).toMatchObject({ storedThrough: "2026-12-20T12:30:00.000Z" });
  expect(state?.job).toBeUndefined();
  expect(state?.staged).toBeUndefined();
  expect(t.cursor().pendingDocuments).toEqual([]);
  // Nothing of the export is left on disk.
  expect(existsSync(join(t.stateDir, "downloads"))).toBe(false);
  expect(readdirSync(join(t.stateDir, "staging"))).toEqual([]);
});

test("the next export starts shortly before the last one ended, a day later", async () => {
  const t = await setup();
  await t.cycle();
  t.google.complete(
    "search",
    [record("2026-12-19T20:00:00Z", "Searched for ferry times")],
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);
  const read = await t.cycle();
  // Current to the moment Google took the export, not to when it was read.
  expect(read.last.frontier).toEqual({ cycleStartedAt: "2026-12-20T12:30:00.000Z" });

  // Within the day nothing is asked of Google at all.
  const calls = t.google.calls.length;
  t.advance(10 * HOUR);
  const idle = await t.cycle();
  expect(t.google.calls.length).toBe(calls);
  expect(idle.pages).toHaveLength(1);
  expect(idle.last.frontier).toEqual({ upstreamRead: false });
  expect(idle.last.fullReadComplete).toBe(true);

  t.advance(14 * HOUR);
  await t.cycle();
  expect(t.google.requests(":initiate")[1]?.body).toEqual({
    resources: ["myactivity.search"],
    startTime: "2026-12-13T12:30:00.000Z",
  });

  // The overlap delivers a record again, with a new one on the same day.
  t.google.complete(
    "search",
    [
      record("2026-12-19T20:00:00Z", "Searched for ferry times"),
      record("2026-12-19T23:10:00Z", "Searched for night bus"),
    ],
    "2026-12-21T13:00:00Z",
  );
  t.advance(HOUR);
  const second = await t.cycle();
  expect(second.last.frontier).toEqual({ cycleStartedAt: "2026-12-21T13:00:00.000Z" });
  expect(t.table.rows.size).toBe(2);
  expect(second.documents).toHaveLength(1);
  expect(second.documents[0]?.items?.items).toHaveLength(2);
  expect(second.documents[0]?.content).toContain("**Total:** 2 activities");
});

test("the source is only as current as the resource read longest ago", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  await t.cycle();
  t.google.complete("search", [], "2026-12-20T12:30:00Z");
  t.advance(HOUR);
  expect((await t.cycle()).last.frontier).toEqual({ upstreamRead: false });

  t.google.complete("youtube", [], "2026-12-20T14:00:00Z");
  t.advance(HOUR);
  expect((await t.cycle()).last.frontier).toEqual({ cycleStartedAt: "2026-12-20T12:30:00.000Z" });
});

test("a failed export is a gap until it is read, and the claim moves once it is", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  await t.cycle();
  t.google.complete("search", [], "2026-12-20T12:30:00Z");
  t.google.jobFor("youtube").job.state = "CANCELLED";
  t.advance(HOUR);
  const failed = await t.cycle();
  const gap = { cycleStartedAt: "2026-12-20T12:30:00.000Z", gaps: ["YouTube"] };
  expect(failed.last.frontier).toEqual(gap);
  expect(t.cursor().reportedThrough).toBeUndefined();

  // A failure recorded with no kind counts as a failed export too.
  delete t.cursor().resources.youtube!.lastFailureKind;
  t.advance(HOUR);
  expect((await t.cycle()).last.frontier).toEqual(gap);

  t.advance(23 * HOUR);
  await t.cycle();
  t.google.complete("youtube", [], "2026-12-21T14:30:00Z");
  t.advance(HOUR);
  const read = await t.cycle();
  expect(read.last.frontier).toEqual({ cycleStartedAt: "2026-12-20T12:30:00.000Z" });
  expect(t.cursor().resources.youtube).not.toHaveProperty("lastFailureKind");
});

test("a resource Google says was never shared is outside the claim", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  t.google.initiateFor = "myactivity.youtube";
  t.google.initiateResponse = { status: 403, body: { error: { status: "PERMISSION_DENIED" } } };
  await t.cycle();
  t.google.complete("search", [], "2026-12-20T12:30:00Z");
  t.advance(HOUR);
  expect((await t.cycle()).last.frontier).toEqual({ cycleStartedAt: "2026-12-20T12:30:00.000Z" });
  expect(t.cursor().resources.youtube?.lastFailureKind).toBe("not-shared");
});

test("an export with no new activity moves the window and writes nothing", async () => {
  const t = await setup();
  await t.cycle();
  t.google.complete("search", [], "2026-12-20T12:30:00Z");
  t.advance(HOUR);
  const done = await t.cycle();
  expect(done.documents).toEqual([]);
  expect(done.pages.every((page) => page.analytics === undefined)).toBe(true);
  expect(t.cursor().resources.search).toMatchObject({ storedThrough: "2026-12-20T12:30:00.000Z" });
  expect(done.last.fullReadComplete).toBe(true);
});

test("a large export is stored a page at a time and resumes where it stopped", async () => {
  const t = await setup();
  await t.cycle();
  const count = STAGE_CHUNK_EVENTS * 2 + 10;
  t.google.complete(
    "search",
    Array.from({ length: count }, (_, index) =>
      record(new Date(Date.UTC(2026, 10, 1, 0, 0, index)).toISOString(), `Searched for ${index}`),
    ),
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);

  // Download, then one page; a restart picks the staged export up again
  // without asking Google for anything.
  const page = async (): Promise<Page> => {
    const next = await t.build().syncStructured(t.cursor());
    t.table.write(next.analytics);
    t.setCursor(next.cursor);
    return next;
  };
  await page();
  expect(t.cursor().resources.search?.staged).toMatchObject({ chunks: 3, next: 0 });
  await page();
  expect(t.table.rows.size).toBe(STAGE_CHUNK_EVENTS);
  const calls = t.google.calls.length;
  const rest = await t.cycle(t.build());
  expect(t.google.calls.length).toBe(calls);
  expect(t.table.rows.size).toBe(count);
  expect(rest.last.progress?.processed).toBe(count);
  expect(rest.documents).toHaveLength(1);
});

test("staged files that go missing are downloaded again", async () => {
  const t = await setup();
  await t.cycle();
  t.google.complete(
    "search",
    [record("2026-12-19T20:00:00Z", "Searched for ferry times")],
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);
  const staged = await t.source.syncStructured(t.cursor());
  t.setCursor(staged.cursor);
  rmSync(join(t.stateDir, "staging"), { recursive: true, force: true });

  t.advance(HOUR);
  const done = await t.cycle();
  expect(t.google.requests("storage.example.com")).toHaveLength(2);
  expect(t.table.rows.size).toBe(1);
  expect(done.last.fullReadComplete).toBe(true);
});

test("a failed export is run again, and given up on after three tries", async () => {
  const t = await setup();
  await t.cycle();
  for (let attempt = 1; attempt <= 3; attempt++) {
    t.google.jobFor("search").job.state = "FAILED";
    t.advance(HOUR);
    await t.cycle();
    expect(t.cursor().resources.search?.job).toMatchObject({
      id: `job-${attempt + 1}`,
      retries: attempt,
    });
  }
  t.google.jobFor("search").job.state = "FAILED";
  t.advance(HOUR);
  const gaveUp = await t.cycle();
  expect(t.google.requests(":retry")).toHaveLength(3);
  expect(t.cursor().resources.search?.job).toBeUndefined();
  expect(gaveUp.issues).toEqual([
    expect.objectContaining({ scope: "partition", subject: "Google Search", count: 1 }),
  ]);
  expect(gaveUp.last.fullReadComplete).toBe(false);
  expect(gaveUp.last.frontier).toEqual({ upstreamRead: false });

  // A day later it asks for a new export, and a success clears the report.
  t.advance(24 * HOUR);
  await t.cycle();
  expect(t.google.requests(":initiate")).toHaveLength(2);
  t.google.complete("search", [], "2026-12-22T00:00:00Z");
  t.advance(HOUR);
  const recovered = await t.cycle();
  expect(recovered.issues).toEqual([]);
  expect(recovered.last.fullReadComplete).toBe(true);
});

test("an export Google never finishes is abandoned after a week", async () => {
  const t = await setup();
  await t.cycle();
  t.advance(9 * 24 * HOUR);
  const late = await t.cycle();
  expect(t.cursor().resources.search?.job).toBeUndefined();
  expect(late.issues[0]?.message).toContain("within a week");
});

test("an export this version cannot read is reported and not counted as read", async () => {
  const t = await setup();
  await t.cycle();
  const { id, job } = t.google.jobFor("search");
  const url = `https://storage.example.com/${id}.zip`;
  t.google.downloads.set(url, Buffer.from("<html>My Activity</html>"));
  job.state = "COMPLETE";
  job.urls = [url];
  t.advance(HOUR);
  const done = await t.cycle();
  expect(t.cursor().resources.search?.storedThrough).toBeUndefined();
  expect(done.issues[0]?.message).toContain("no file Omnesis can read (it held: export.html)");
  expect(done.last.fullReadComplete).toBe(false);
});

test("Google refusing an export as too soon is waited out", async () => {
  const t = await setup();
  t.google.initiateResponse = {
    status: 429,
    body: {
      error: {
        details: [
          {
            reason: "RESOURCE_EXHAUSTED_TIME_BASED",
            metadata: { timestamp_after_24hrs: "2026-12-21T03:00:00Z" },
          },
        ],
      },
    },
  };
  await t.cycle();
  expect(t.cursor().resources.search).toEqual({ nextExportAt: "2026-12-21T03:00:00.000Z" });
  t.advance(10 * HOUR);
  await t.cycle();
  expect(t.google.requests(":initiate")).toHaveLength(1);
  t.advance(6 * HOUR);
  await t.cycle();
  expect(t.google.requests(":initiate")).toHaveLength(2);
});

test("a single-use consent that is spent, and one Google ended, ask for a new sign-in", async () => {
  const t = await setup();
  t.google.initiateResponse = {
    status: 429,
    body: { error: { details: [{ reason: "RESOURCE_EXHAUSTED_ONE_TIME" }] } },
  };
  const spent = await t.cycle().catch((err: unknown) => err);
  expect(spent).toBeInstanceOf(SyncError);
  expect((spent as SyncError).kind).toBe("auth");
  expect((spent as SyncError).message).toContain("180 days");

  const expired = await setup({ grant: { accessToken: undefined } });
  expired.google.tokenResponse = { status: 400, body: { error: "invalid_grant" } };
  const failure = await expired.cycle().catch((err: unknown) => err);
  expect((failure as SyncError).kind).toBe("auth");

  const disconnected = await setup();
  rmSync(join(disconnected.configDir, "google-activity"), { recursive: true, force: true });
  expect(((await disconnected.cycle().catch((err: unknown) => err)) as SyncError).kind).toBe(
    "auth",
  );
});

test("an outage fails the sync without losing the export already requested", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  // Search's export is requested, then Google goes away before YouTube's.
  const first = await t.source.syncStructured(null);
  t.setCursor(first.cursor);
  expect(first.cursor.resources.search?.job?.id).toBe("job-1");
  t.google.apiFailure = { status: 503, body: {} };
  const outage = await t.cycle().catch((err: unknown) => err);
  expect((outage as SyncError).kind).toBe("transient");
  expect(t.cursor().resources.search?.job?.id).toBe("job-1");

  t.google.apiFailure = undefined;
  await t.cycle();
  expect(t.google.requests(":initiate").map((call) => call.body)).toEqual([
    { resources: ["myactivity.search"] },
    { resources: ["myactivity.youtube"] },
    { resources: ["myactivity.youtube"] },
  ]);
});

test("an interrupted download keeps the job and is fetched again", async () => {
  const t = await setup();
  await t.cycle();
  t.google.complete("search", [record("2026-12-19T20:00:00Z", "x")], "2026-12-20T12:30:00Z");
  const { id } = t.google.jobFor("search");
  const url = `https://storage.example.com/${id}.zip`;
  const archive = t.google.downloads.get(url) as Buffer;
  t.google.downloads.set(url, { status: 403 });
  t.advance(HOUR);
  const failure = await t.cycle().catch((err: unknown) => err);
  expect((failure as SyncError).kind).toBe("transient");
  expect(t.cursor().resources.search?.job?.id).toBe(id);

  t.google.downloads.set(url, archive);
  t.advance(HOUR);
  await t.cycle();
  expect(t.table.rows.size).toBe(1);
});

test("activity before the import cutoff is left out", async () => {
  const t = await setup({ dataCutoff: "2026-06-01T00:00:00.000Z" });
  await t.cycle();
  expect(t.google.requests(":initiate")[0]?.body).toEqual({
    resources: ["myactivity.search"],
    startTime: "2026-06-01T00:00:00.000Z",
  });
  t.google.complete(
    "search",
    [
      record("2026-05-31T23:59:59Z", "Searched for something old"),
      record("2026-06-01T00:00:01Z", "Searched for something new"),
    ],
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);
  const done = await t.cycle();
  expect([...t.table.rows.values()].map((row) => row.title)).toEqual([
    "Searched for something new",
  ]);
  expect(done.issues).toEqual([]);
});

test("the owner is told ahead of the consent's end, with where to renew it", async () => {
  const t = await setup({ grant: { consentExpiresAt: "2027-01-10T00:00:00.000Z" } });
  const near = await t.cycle();
  expect(near.last.consentExpiresAt).toBe("2027-01-10T00:00:00.000Z");
  const notice = near.issues.find((issue) => issue.code === "consent-expiring");
  expect(notice).toMatchObject({ kind: "auth", scope: "partition" });
  expect(notice?.message).toContain("2027-01-10");
  expect(notice?.remediation?.steps[0]).toContain(
    "https://myaccount.google.com/connections/link?project_number=123456789012",
  );

  const far = await setup({ grant: { consentExpiresAt: "2027-06-01T00:00:00.000Z" } });
  expect((await far.cycle()).issues).toEqual([]);
});

test("two accounts keep their own rows, documents and state", async () => {
  const t = await setup();
  const other = "jamie.lopez@example.com";
  await writeTestGrant(t.configDir, { resources: ["search"] }, other);
  await t.cycle();
  t.google.complete(
    "search",
    [record("2026-12-19T20:00:00Z", "Searched for ferry times")],
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);
  await t.cycle();

  // The second account reads the same record from its own export.
  const second = t.build(other);
  t.setCursor(null);
  await t.cycle(second);
  t.google.complete(
    "search",
    [record("2026-12-19T20:00:00Z", "Searched for ferry times")],
    "2026-12-20T13:30:00Z",
  );
  t.advance(HOUR);
  const done = await t.cycle(second);
  expect(t.table.rows.size).toBe(2);
  expect(new Set([...t.table.rows.values()].map((row) => row.account))).toEqual(
    new Set([ACCOUNT, other]),
  );
  expect(done.documents).toHaveLength(1);
  expect(done.documents[0]?.items?.items).toHaveLength(1);
  expect(done.documents[0]?.sourceId).toBe(`google-activity:${other}`);
});

test("an export left by an earlier connection is read at once, and the rest go on", async () => {
  const t = await setup({ resources: ["chrome_bookmarks", "search"] });
  // The earlier connection's export, which Google still has.
  await t.cycle();
  t.google.completeWith(
    "chrome_bookmarks",
    {
      "Portability/Chrome/Bookmarks.html":
        '<DL><p><DT><A HREF="https://example.com/ferries">Ferry times</A></DL><p>',
    },
    "2026-12-20T11:00:00Z",
  );
  const { id } = t.google.jobFor("chrome_bookmarks");
  t.setCursor(null);
  t.google.initiateResponse = {
    status: 409,
    body: {
      error: {
        details: [
          {
            reason: "ALREADY_EXISTS_TIME_BASED",
            metadata: { job_id: id, timestamp_after_24hrs: "2026-12-21T10:50:00Z" },
          },
        ],
      },
    },
  };
  t.google.initiateFor = "chrome.bookmarks";
  const done = await t.cycle();
  expect(done.issues).toEqual([]);
  expect([...t.table.rows.values()].map((row) => row.title)).toEqual(["Ferry times"]);
  expect(t.google.jobFor("search").job.state).toBe("IN_PROGRESS");
  expect(done.last.cursor?.resources.chrome_bookmarks).toMatchObject({
    nextExportAt: "2026-12-21T10:50:00.000Z",
  });
});

test("an export Google already had, with no time of its own, moves no date", async () => {
  const t = await setup();
  await t.cycle();
  t.google.complete("search", [record("2026-12-19T20:00:00Z", "x")], "2026-12-20T09:00:00Z");
  const { id, job } = t.google.jobFor("search");
  job.exportTime = undefined;
  t.setCursor(null);
  t.google.initiateResponse = {
    status: 409,
    body: {
      error: {
        details: [
          {
            reason: "ALREADY_EXISTS_TIME_BASED",
            metadata: { job_id: id, timestamp_after_24hrs: "2026-12-21T10:50:00Z" },
          },
        ],
      },
    },
  };
  const done = await t.cycle();
  expect(t.table.rows.size).toBe(1);
  expect(done.last.frontier).toEqual({ upstreamRead: false });
  expect(t.cursor().resources.search?.storedThrough).toBeUndefined();

  // What it covered is not known, so the next export leaves nothing out.
  t.advance(24 * HOUR);
  await t.cycle();
  expect(t.google.requests(":initiate").at(-1)?.body).toEqual({
    resources: ["myactivity.search"],
  });
});

test("each export is asked for under the consent that covers it", async () => {
  const t = await setup();
  await writeTestGrant(t.configDir, { consentExpiresAt: "2027-06-01T00:00:00.000Z" }, ACCOUNT, [
    {
      refreshToken: "refresh-2",
      accessToken: "access-2",
      accessTokenExpiresAt: Date.parse("2031-01-01T00:00:00Z"),
      consentExpiresAt: "2027-05-01T00:00:00.000Z",
      resources: ["mymaps"],
    },
  ]);
  const { last } = await t.cycle();
  expect(
    t.google
      .requests(":initiate")
      .map((call) => [(call.body as { resources: string[] }).resources[0], call.token]),
  ).toEqual([
    ["myactivity.search", "access-1"],
    ["mymaps.maps", "access-2"],
  ]);
  // The first to end is the one the owner has to act on.
  expect(last.consentExpiresAt).toBe("2027-05-01T00:00:00.000Z");
});

test("a renewal at Google is noticed at the next token refresh", async () => {
  const t = await setup({
    grant: { consentExpiresAt: "2027-01-10T00:00:00.000Z", accessToken: undefined },
  });
  t.google.tokenResponse = {
    status: 200,
    body: {
      access_token: "access-2",
      expires_in: 3600,
      refresh_token_expires_in: 180 * 24 * 60 * 60,
    },
  };
  const renewed = await t.cycle();
  expect(renewed.last.consentExpiresAt).toBe("2027-06-18T12:00:00.000Z");
  expect(renewed.issues).toEqual([]);
});

test("a list is exported whole each day, stored as rows, and shown as one document per list", async () => {
  const t = await setup({ resources: ["chrome_bookmarks"] });
  await t.cycle();
  // Google cannot filter bookmarks by time, so no start is asked for.
  expect(t.google.jobFor("chrome_bookmarks").job.startTime).toBeUndefined();
  const bookmarks = (links: string): string =>
    `<DL><p><DT><H3>Reading</H3><DL><p>${links}</DL><p></DL><p>`;
  t.google.completeWith(
    "chrome_bookmarks",
    {
      "Chrome/Bookmarks.html": bookmarks(
        '<DT><A HREF="https://example.org/long" ADD_DATE="1767261600">Long read</A>' +
          '<DT><A HREF="https://example.com/short">Short read</A>',
      ),
    },
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);
  const first = await t.cycle();

  expect(t.table.table("google_saved_items")).toHaveLength(2);
  expect(first.documents).toHaveLength(1);
  const [list] = first.documents;
  expect(list).toMatchObject({
    title: "Chrome bookmarks: Reading",
    metadata: {
      documentType: "saved-list",
      tags: ["Chrome bookmarks"],
      extra: { resource: "chrome_bookmarks", itemCount: 2, collection: "Reading" },
    },
    sourceCreatedAt: "2026-01-01T10:00:00.000Z",
  });
  expect(list?.content).toContain("- Long read https://example.org/long · saved 2026-01-01");
  expect(list?.content).toContain("- Short read https://example.com/short");
  expect(first.last.fullReadComplete).toBe(true);

  // A day later one bookmark is gone at Google and one is new. The whole list
  // is asked for again; the removed bookmark stays.
  t.advance(24 * HOUR);
  await t.cycle();
  expect(t.google.jobFor("chrome_bookmarks").job.startTime).toBeUndefined();
  t.google.completeWith(
    "chrome_bookmarks",
    {
      "Chrome/Bookmarks.html": bookmarks(
        '<DT><A HREF="https://example.com/short">Short read</A>' +
          '<DT><A HREF="https://example.io/new">New read</A>',
      ),
    },
    "2026-12-21T13:30:00Z",
  );
  t.advance(HOUR);
  const second = await t.cycle();
  expect(t.table.table("google_saved_items")).toHaveLength(3);
  expect(second.documents).toHaveLength(1);
  expect(second.documents[0]?.externalId).toBe(list?.externalId);
  expect(second.documents[0]?.content).toContain("Long read");
  expect(second.documents[0]?.content).toContain("New read");
});

test("a review is one document, and purchases are one document per month", async () => {
  const t = await setup({ resources: ["maps_reviews", "play_purchases"] });
  await t.cycle();
  t.google.completeWith(
    "maps_reviews",
    {
      "Maps/Reviews.json": JSON.stringify({
        type: "FeatureCollection",
        features: [
          {
            geometry: { type: "Point", coordinates: [11.5, 48.1] },
            properties: {
              date: "2025-08-10T18:30:00Z",
              five_star_rating_published: 4,
              review_text_published: "Good coffee, slow service.",
              google_maps_url: "https://maps.google.com/?cid=3",
              location: { name: "northstar studio", address: "1 Example Road" },
            },
          },
        ],
      }),
    },
    "2026-12-20T12:30:00Z",
  );
  t.google.completeWith(
    "play_purchases",
    {
      "Play/purchases.json": JSON.stringify([
        {
          purchaseHistory: {
            invoicePrice: "€3.49",
            purchaseTime: "2025-11-02T14:00:00Z",
            doc: { documentType: "Android Apps", title: "trail maps pro" },
          },
        },
        { purchaseHistory: { purchaseTime: "2025-11-20T09:00:00Z", doc: { title: "A Reader" } } },
        { purchaseHistory: { purchaseTime: "2025-12-24T08:00:00Z", doc: { title: "A Game" } } },
      ]),
    },
    "2026-12-20T12:31:00Z",
  );
  t.advance(HOUR);
  const done = await t.cycle();

  expect(t.table.table("google_place_reviews")).toMatchObject([
    {
      account: ACCOUNT,
      place: "northstar studio",
      rating: 4,
      review: "Good coffee, slow service.",
    },
  ]);
  expect(t.table.table("google_play_purchases")).toHaveLength(3);

  const review = done.documents.find((doc) => doc.metadata.documentType === "review");
  expect(review).toMatchObject({
    title: "Review of northstar studio",
    sourceCreatedAt: "2025-08-10T18:30:00.000Z",
    metadata: { tags: ["Maps reviews"], extra: { resource: "maps_reviews", rating: 4 } },
  });
  expect(review?.content).toContain("**Rating:** 4 of 5");
  expect(review?.content).toContain("Good coffee, slow service.");
  expect(review?.items?.items).toHaveLength(1);

  const months = done.documents.filter((doc) => doc.metadata.documentType === "purchase-log");
  expect(months.map((doc) => doc.title).sort()).toEqual([
    "Google Play purchases — 2025-11",
    "Google Play purchases — 2025-12",
  ]);
  const november = months.find((doc) => doc.title.endsWith("2025-11"));
  expect(november?.content).toContain("- 2025-11-02 trail maps pro (Android Apps) €3.49");
  expect(november?.items?.items).toHaveLength(2);
  // Purchases can be asked for by time, so the next export starts where this one ended.
  t.advance(24 * HOUR);
  await t.cycle();
  expect(t.google.jobFor("play_purchases").job.startTime).toBe("2026-12-13T12:31:00.000Z");
  expect(t.google.jobFor("maps_reviews").job.startTime).toBeUndefined();
});

test("Chrome history lands beside the other activity, a document per day", async () => {
  const t = await setup({ resources: ["chrome"], dataCutoff: "2026-01-01T10:30:00.000Z" });
  await t.cycle();
  t.google.completeWith(
    "chrome",
    {
      "Chrome/History.json": JSON.stringify({
        "Browser History": [
          { title: "Too old", url: "https://example.com/old", time_usec: 1_767_261_600_000_000 },
          {
            title: "ferry times",
            url: "https://example.org/ferry",
            time_usec: 1_767_265_200_000_000,
          },
        ],
      }),
    },
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);
  const done = await t.cycle();
  expect(t.table.table("google_activity")).toMatchObject([
    { product: "chrome", title: "Visited ferry times", title_url: "https://example.org/ferry" },
  ]);
  expect(done.documents.map((doc) => doc.title)).toEqual(["Chrome activity — 2026-01-01"]);
});

test("an export of files this version does not know says what it held", async () => {
  const t = await setup({ resources: ["saved_collections"] });
  await t.cycle();
  t.google.completeWith(
    "saved_collections",
    { "Saved/Favourites.json": "{}", "Saved/readme.txt": "hello" },
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);
  const done = await t.cycle();
  expect(done.issues[0]?.message).toContain("(it held: Favourites.json, readme.txt)");
  expect(t.cursor().resources.saved_collections?.storedThrough).toBeUndefined();
});

test("an export Google no longer has is asked for again, and the rest go on", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  await t.cycle();
  const { id } = t.google.jobFor("search");
  t.google.jobAnswers.set(id, { status: 404, body: {} });
  t.google.complete("youtube", [record("2026-12-20T10:00:00Z", "y")], "2026-12-20T12:30:00Z");
  t.advance(HOUR);
  const done = await t.cycle();
  expect(done.issues).toEqual([]);
  expect(t.table.rows.size).toBe(1);
  expect(t.cursor().resources.search?.job).toBeUndefined();
  // Asked for again once Google's spacing allows.
  t.advance(24 * HOUR);
  await t.cycle();
  expect(t.cursor().resources.search?.job?.id).toBe(t.google.jobFor("search").id);
  expect(t.google.jobFor("search").id).not.toBe(id);
});

test("an export left longer than Google keeps one is not asked after", async () => {
  const t = await setup();
  await t.cycle();
  t.advance(15 * 24 * HOUR);
  const polls = t.google.requests("portabilityArchiveState").length;
  await t.cycle();
  expect(t.google.requests("portabilityArchiveState")).toHaveLength(polls);
  expect(t.google.requests(":initiate")).toHaveLength(2);
});

test("a kind of data Google will not serve does not hold up the others", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  await t.cycle();
  t.google.jobAnswers.set(t.google.jobFor("search").id, { status: 418, body: {} });
  t.google.complete("youtube", [record("2026-12-20T10:00:00Z", "y")], "2026-12-20T12:30:00Z");
  t.advance(HOUR);
  const failure = await t.cycle().catch((err: unknown) => err);
  expect((failure as SyncError).message).toContain("418");
  expect(t.table.rows.size).toBe(1);
  expect(t.cursor().resources.youtube?.storedThrough).toBe("2026-12-20T12:30:00.000Z");
});

test.each([
  ["gzip", (): Buffer => gzipSync(Buffer.from("[]"))],
  [
    "a broken archive",
    (): Buffer => {
      const whole = zipOf({ "MyActivity.json": "[]" });
      return whole.subarray(0, whole.length - 10);
    },
  ],
])("an export that cannot be read (%s) is given up on, not retried for ever", async (_, bytes) => {
  const t = await setup();
  await t.cycle();
  const { job } = t.google.jobFor("search");
  const url = "https://storage.example.com/broken";
  t.google.downloads.set(url, bytes());
  job.state = "COMPLETE";
  job.urls = [url];
  t.advance(HOUR);
  const done = await t.cycle();
  expect(done.issues[0]?.message).toContain("could not be read");
  expect(t.cursor().resources.search).toMatchObject({ lastFailureKind: "export" });
  expect(t.cursor().resources.search?.storedThrough).toBeUndefined();
  t.advance(HOUR);
  await t.cycle();
  expect(t.google.requests(url)).toHaveLength(1);
  expect(
    existsSync(join(t.stateDir, "staging")) ? readdirSync(join(t.stateDir, "staging")) : [],
  ).toEqual([]);
});

const INDEX = JSON.stringify({ serviceStatus: [{ service: { name: "MY_ACTIVITY" } }] });

test.each<[string, Resource, Record<string, string>]>([
  ["another format", "search", { "MyActivity.html": "<html></html>" }],
  ["another member", "chrome", { "History.json": JSON.stringify({ Visits: [{ a: 1 }] }) }],
  ["records of another shape", "search", { "MyActivity.json": JSON.stringify([{ a: 1 }]) }],
])(
  "an export holding only %s beside Google's index is not counted as read",
  async (_, resource, files) => {
    const t = await setup({ resources: [resource] });
    await t.cycle();
    t.google.completeWith(
      resource,
      { ...files, "archive_browser.json": INDEX },
      "2026-12-20T12:30:00Z",
    );
    t.advance(HOUR);
    const done = await t.cycle();
    expect(done.issues[0]?.message).toContain("Omnesis can read");
    expect(t.cursor().resources[resource]?.storedThrough).toBeUndefined();
    expect(done.last.fullReadComplete).toBe(false);
  },
);

test.each<Resource>(["shopping", "chrome_bookmarks", "mymaps"])(
  "an export of %s holding only Google's index is read, and empty",
  async (resource) => {
    const t = await setup({ resources: [resource] });
    await t.cycle();
    t.google.completeWith(resource, { "archive_browser.json": INDEX }, "2026-12-20T12:30:00Z");
    t.advance(HOUR);
    const done = await t.cycle();
    expect(done.issues).toEqual([]);
    expect(done.last.fullReadComplete).toBe(true);
  },
);

test("a finished export with nowhere to download it is not counted as read", async () => {
  const t = await setup();
  await t.cycle();
  t.google.jobFor("search").job.state = "COMPLETE";
  t.advance(HOUR);
  const done = await t.cycle();
  expect(done.issues[0]?.message).toContain("without saying where");
  expect(t.cursor().resources.search?.storedThrough).toBeUndefined();
});

test("an older activity export Google still had does not stand in for the whole history", async () => {
  const t = await setup();
  await t.cycle();
  t.google.complete("search", [record("2026-12-19T20:00:00Z", "x")], "2026-12-20T09:00:00Z");
  const { id } = t.google.jobFor("search");
  t.setCursor(null);
  t.google.initiateResponse = {
    status: 409,
    body: {
      error: { details: [{ reason: "ALREADY_EXISTS_TIME_BASED", metadata: { job_id: id } }] },
    },
  };
  await t.cycle();
  expect(t.table.rows.size).toBe(1);
  t.advance(25 * HOUR);
  await t.cycle();
  expect(t.google.requests(":initiate").at(-1)?.body).toEqual({
    resources: ["myactivity.search"],
  });
});

test("a page that was not saved is stored again without another download", async () => {
  const t = await setup();
  await t.cycle();
  t.google.complete("search", [record("2026-12-20T10:00:00Z", "x")], "2026-12-20T12:30:00Z");
  t.advance(HOUR);
  const staged = await t.source.syncStructured(t.cursor());
  const before = JSON.parse(JSON.stringify(staged.cursor)) as GoogleActivityCursor;
  const lost = await t.source.syncStructured(staged.cursor);
  expect(lost.analytics).toBeDefined();
  t.setCursor(before);
  await t.cycle();
  expect(t.table.rows.size).toBe(1);
  expect(t.google.requests("storage.example.com")).toHaveLength(1);
  expect(readdirSync(join(t.stateDir, "staging"))).toEqual([]);
});

test("access extended after its old end date is picked up by the next sync", async () => {
  const t = await setup({ grant: { consentExpiresAt: "2026-12-19T00:00:00.000Z" } });
  t.google.refreshResponse = {
    status: 200,
    body: {
      access_token: "access-2",
      expires_in: 3600,
      refresh_token_expires_in: 180 * 24 * 60 * 60,
    },
  };
  const back = await t.cycle();
  expect(back.last.consentExpiresAt).toBe("2027-06-18T12:00:00.000Z");
  expect(t.cursor().resources.search?.job).toBeDefined();

  const ended = await setup({ grant: { consentExpiresAt: "2026-12-19T00:00:00.000Z" } });
  ended.google.ended.add("refresh-1");
  const failure = await ended.cycle().catch((err: unknown) => err);
  expect((failure as SyncError).kind).toBe("auth");
});

test("a list longer than one read keeps every item", async () => {
  const t = await setup({ resources: ["chrome_bookmarks"] });
  await t.cycle();
  const count = ROWS_PER_READ + 25;
  const links = Array.from(
    { length: count },
    (_, i) =>
      `<DT><A HREF="https://example.com/${i}" ADD_DATE="${1_600_000_000 + i}">Page ${i}</A>`,
  );
  t.google.completeWith(
    "chrome_bookmarks",
    { "Bookmarks.html": `<DL><p>${links.join("")}</DL><p>` },
    "2026-12-20T12:30:00Z",
  );
  t.advance(HOUR);
  const done = await t.cycle();
  const items = done.documents.reduce((sum, doc) => sum + (doc.items?.items.length ?? 0), 0);
  expect(items).toBe(count);
  expect(done.documents.at(-1)?.content).toContain(`https://example.com/${count - 1}`);
});

/** Two consents: search under the first, YouTube under the second. */
async function twoConsents(ends: string) {
  const t = await setup();
  await writeTestGrant(t.configDir, { consentExpiresAt: "2027-06-01T00:00:00.000Z" }, ACCOUNT, [
    { refreshToken: "refresh-2", consentExpiresAt: ends, resources: ["youtube"] },
  ]);
  t.google.ended.add("refresh-2");
  return t;
}

test.each([
  ["at its date", "2026-12-19T00:00:00.000Z"],
  ["before its date", "2027-06-01T00:00:00.000Z"],
])("a consent that ended %s leaves the others syncing, and says so", async (_, ends) => {
  const t = await twoConsents(ends);
  // Ending early is first met as a failure, which the owner sees once.
  await t.cycle().catch((err: unknown) => {
    expect((err as SyncError).kind).toBe("auth");
  });
  t.google.complete("search", [record("2026-12-20T10:00:00Z", "x")], "2026-12-20T12:30:00Z");
  t.advance(HOUR);
  const done = await t.cycle();
  expect(t.table.rows.size).toBe(1);
  expect(done.issues).toMatchObject([{ code: "consent-ended", kind: "auth" }]);
  expect(done.last.frontier).toMatchObject({ gaps: ["YouTube"] });
  const refreshes = t.google.calls.filter((call) => String(call.body).includes("refresh-2"));
  expect(refreshes).toHaveLength(1);
});

test("a cancelled export is given up on even while another kind of data fails", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  await t.cycle();
  t.google.jobFor("search").job.state = "CANCELLED";
  t.google.jobAnswers.set(t.google.jobFor("youtube").id, { status: 418, body: {} });
  t.advance(HOUR);
  await expect(t.cycle()).rejects.toThrow(/418/u);
  expect(t.cursor().resources.search).toMatchObject({ lastFailureKind: "export" });
  expect(t.cursor().resources.search?.job).toBeUndefined();
});

test("staged exports do not pile up while another kind of data fails", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  await t.cycle();
  t.google.jobAnswers.set(t.google.jobFor("youtube").id, { status: 418, body: {} });
  for (let day = 0; day < 3; day++) {
    t.google.complete(
      "search",
      [record("2026-12-20T10:00:00Z", `x${day}`)],
      new Date(Date.parse("2026-12-20T12:30:00Z") + day * 24 * HOUR).toISOString(),
    );
    t.advance(HOUR);
    await expect(t.cycle()).rejects.toThrow(/418/u);
    expect(readdirSync(join(t.stateDir, "staging"))).toEqual([]);
    t.advance(24 * HOUR);
    await expect(t.cycle()).rejects.toThrow(/418/u);
  }
  expect(t.table.rows.size).toBe(3);
});

test("a download that fails is asked for once a cycle, and fails that cycle", async () => {
  const t = await setup({ resources: ["search", "youtube"] });
  await t.cycle();
  const { job } = t.google.jobFor("search");
  const url = "https://storage.example.com/down";
  t.google.downloads.set(url, { status: 500 });
  job.state = "COMPLETE";
  job.urls = [url];
  t.google.complete("youtube", [record("2026-12-20T10:00:00Z", "y")], "2026-12-20T12:30:00Z");
  t.advance(HOUR);
  const failure = await t.cycle().catch((err: unknown) => err);
  expect((failure as SyncError).kind).toBe("transient");
  expect(t.table.rows.size).toBe(1);
  expect(t.google.requests(url)).toHaveLength(1);
});

test("a job Google names and then does not have is not asked for in a loop", async () => {
  const t = await setup();
  t.google.initiateResponse = {
    status: 409,
    body: {
      error: {
        details: [
          {
            reason: "ALREADY_EXISTS_TIME_BASED",
            // Already past by this computer's clock.
            metadata: { job_id: "job-old", timestamp_after_24hrs: "2026-12-20T11:00:00Z" },
          },
        ],
      },
    },
  };
  t.google.jobAnswers.set("job-old", { status: 404, body: {} });
  await t.cycle();
  expect(t.google.requests(":initiate")).toHaveLength(1);
});

test("an older export Google builds again still does not stand in for the whole history", async () => {
  const t = await setup();
  await t.cycle();
  const { id, job } = t.google.jobFor("search");
  job.state = "FAILED";
  t.setCursor(null);
  t.google.initiateResponse = {
    status: 409,
    body: {
      error: { details: [{ reason: "ALREADY_EXISTS_TIME_BASED", metadata: { job_id: id } }] },
    },
  };
  await t.cycle();
  expect(t.cursor().resources.search?.job).toMatchObject({ retries: 1, existing: true });
});

test("a download that keeps breaking off, or is cut off, does not hold up the others", async () => {
  const SLOW = "https://storage.example.com/slow";
  const ready = async () => {
    const t = await setup({ resources: ["search", "youtube"] });
    await t.cycle();
    const { job } = t.google.jobFor("search");
    job.state = "COMPLETE";
    job.urls = [SLOW];
    t.google.complete("youtube", [record("2026-12-20T10:00:00Z", "y")], "2026-12-20T12:30:00Z");
    t.advance(HOUR);
    return t;
  };

  const broken = await ready();
  broken.google.downloads.set(SLOW, () => {
    throw new TypeError("terminated");
  });
  const failure = await broken.cycle().catch((err: unknown) => err);
  expect((failure as SyncError).kind).toBe("transient");
  expect(broken.table.rows.size).toBe(1);

  // The host stops a run that takes too long; the next one starts elsewhere.
  const slow = await ready();
  const stop = new AbortController();
  slow.google.downloads.set(SLOW, () => {
    stop.abort();
    throw new DOMException("stopped", "AbortError");
  });
  await expect(slow.source.syncStructured(slow.cursor(), stop.signal)).rejects.toThrow("stopped");
  const next = await slow.source.syncStructured(slow.cursor());
  expect(next.cursor.resources.youtube?.staged).toBeDefined();
});
