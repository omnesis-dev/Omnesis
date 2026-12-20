// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { SyncError } from "@omnesis/types";
import { PortabilityClient } from "./portability-api.js";
import { GOOGLE_ACTIVITY_TABLE } from "./schemas.js";
import { GoogleActivitySource } from "./source.js";
import { STAGE_CHUNK_EVENTS } from "./staging.js";
import {
  ACCOUNT,
  CLIENT_ID,
  FakeGoogle,
  record,
  removeTempDirs,
  tempDir,
  writeClient,
  writeTestGrant,
} from "./testing/fakes.js";
import { AccessTokenSource } from "./tokens.js";
import type { Product } from "./products.js";
import type { GoogleActivityCursor } from "./state.js";
import type { StoredGrant } from "./tokens.js";
import type { SourceAnalyticsAccess, StructuredSyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId, SyncIssue } from "@omnesis/types";

afterEach(removeTempDirs);

const HOUR = 60 * 60 * 1000;

type Page = StructuredSyncResult<GoogleActivityCursor>;

/** The analytics table, as far as this source reads it back. */
class FakeTable implements SourceAnalyticsAccess {
  readonly rows = new Map<string, Record<string, unknown>>();

  write(page: Page): void {
    const writes = page.analytics;
    if (!writes) return;
    for (const write of Array.isArray(writes) ? writes : [writes]) {
      expect(write.tableName).toBe(GOOGLE_ACTIVITY_TABLE);
      for (const row of write.records ?? []) this.rows.set(String(row.id), row);
    }
  }

  query(sql: string, opts?: { limit?: number }) {
    const value = (column: string): string => {
      const match = new RegExp(`${column} = (?:DATE )?'((?:[^']|'')*)'`, "u").exec(sql);
      if (!match) throw new Error(`query does not filter on ${column}: ${sql}`);
      return (match[1] as string).replace(/''/gu, "'");
    };
    const [account, product, day] = [value("account"), value("product"), value("day")];
    const rows = [...this.rows.values()]
      .filter((row) => row.account === account && row.product === product && row.day === day)
      .sort((a, b) => String(a.time).localeCompare(String(b.time)))
      .slice(0, opts?.limit)
      .map((row) => ({
        id: row.id,
        at_ms: BigInt(Date.parse(String(row.time))),
        title: row.title,
        title_url: row.title_url,
        subtitle: row.subtitle,
        detail: row.detail,
      }));
    return Promise.resolve({ columns: [], rows });
  }
}

async function setup(
  options: { products?: Product[]; grant?: Partial<StoredGrant>; dataCutoff?: string } = {},
) {
  const configDir = tempDir();
  const stateDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir, { products: options.products ?? ["search"], ...options.grant });
  const google = new FakeGoogle();
  const table = new FakeTable();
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
      api: new PortabilityClient({
        fetch: google.fetch,
        accessToken: (signal) => tokens.accessToken(signal),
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
      table.write(page);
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
  const t = await setup({ products: ["search", "youtube"] });
  const first = await t.cycle();
  const requests = t.google.requests(":initiate");
  expect(requests.map((call) => call.body)).toEqual([
    { resources: ["myactivity.search"] },
    { resources: ["myactivity.youtube"] },
  ]);
  expect(first.documents).toEqual([]);
  expect(first.last.fullReadComplete).toBe(false);
  expect(first.last.progress).toMatchObject({ phase: "bootstrap", coverage: "unknown" });
  expect(first.last.consentExpiresAt).toBe("2027-06-01T00:00:00.000Z");
  expect(t.cursor().products.search?.job).toMatchObject({ id: "job-1", retries: 0 });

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
  const state = t.cursor().products.search;
  expect(state).toMatchObject({ storedThrough: "2026-12-20T12:30:00Z" });
  expect(state?.job).toBeUndefined();
  expect(state?.staged).toBeUndefined();
  expect(t.cursor().pendingDays).toEqual([]);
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
  await t.cycle();

  // Within the day nothing is asked of Google at all.
  const calls = t.google.calls.length;
  t.advance(10 * HOUR);
  const idle = await t.cycle();
  expect(t.google.calls.length).toBe(calls);
  expect(idle.pages).toHaveLength(1);
  expect(idle.last.fullReadComplete).toBe(true);

  t.advance(14 * HOUR);
  await t.cycle();
  expect(t.google.requests(":initiate")[1]?.body).toEqual({
    resources: ["myactivity.search"],
    startTime: "2026-12-20T11:30:00.000Z",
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
  expect(t.table.rows.size).toBe(2);
  expect(second.documents).toHaveLength(1);
  expect(second.documents[0]?.items?.items).toHaveLength(2);
  expect(second.documents[0]?.content).toContain("**Total:** 2 activities");
});

test("an export with no new activity moves the window and writes nothing", async () => {
  const t = await setup();
  await t.cycle();
  t.google.complete("search", [], "2026-12-20T12:30:00Z");
  t.advance(HOUR);
  const done = await t.cycle();
  expect(done.documents).toEqual([]);
  expect(done.pages.every((page) => page.analytics === undefined)).toBe(true);
  expect(t.cursor().products.search).toMatchObject({ storedThrough: "2026-12-20T12:30:00Z" });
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
    t.table.write(next);
    t.setCursor(next.cursor);
    return next;
  };
  await page();
  expect(t.cursor().products.search?.staged).toMatchObject({ chunks: 3, next: 0 });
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
    expect(t.cursor().products.search?.job).toMatchObject({
      id: `job-${attempt + 1}`,
      retries: attempt,
    });
  }
  t.google.jobFor("search").job.state = "FAILED";
  t.advance(HOUR);
  const gaveUp = await t.cycle();
  expect(t.google.requests(":retry")).toHaveLength(3);
  expect(t.cursor().products.search?.job).toBeUndefined();
  expect(gaveUp.issues).toEqual([
    expect.objectContaining({ scope: "partition", subject: "Google Search", count: 1 }),
  ]);
  expect(gaveUp.last.fullReadComplete).toBe(false);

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
  expect(t.cursor().products.search?.job).toBeUndefined();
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
  expect(t.cursor().products.search?.storedThrough).toBeUndefined();
  expect(done.issues[0]?.message).toContain("no activity file Omnesis can read");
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
  expect(t.cursor().products.search).toEqual({ nextExportAt: "2026-12-21T03:00:00.000Z" });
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
  const t = await setup({ products: ["search", "youtube"] });
  // Search's export is requested, then Google goes away before YouTube's.
  const first = await t.source.syncStructured(null);
  t.setCursor(first.cursor);
  expect(first.cursor.products.search?.job?.id).toBe("job-1");
  t.google.apiFailure = { status: 503, body: {} };
  const outage = await t.cycle().catch((err: unknown) => err);
  expect((outage as SyncError).kind).toBe("transient");
  expect(t.cursor().products.search?.job?.id).toBe("job-1");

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
  expect(t.cursor().products.search?.job?.id).toBe(id);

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
  await writeTestGrant(t.configDir, { products: ["search"] }, other);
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
