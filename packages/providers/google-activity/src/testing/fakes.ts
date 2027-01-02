// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { writeProviderCredentials } from "@omnesis/core";
import { PORTABILITY_API } from "../portability-api.js";
import { FILE_KEY, TOKEN_ENDPOINT, writeGrant } from "../tokens.js";
import { resourceGroup } from "../resources.js";
import type { Resource } from "../resources.js";
import type { SourceAnalyticsAccess } from "@omnesis/source-sdk";
import type { Consent, FetchLike } from "../tokens.js";

export const ACCOUNT = "maya.reeves@example.com";
export const CLIENT_ID = "123456789012-abcdef.apps.googleusercontent.com";

const dirs: string[] = [];

/** A fresh directory, removed by {@link removeTempDirs}. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-google-activity-"));
  dirs.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export async function writeClient(
  configDir: string,
  extra: Record<string, string> = {},
): Promise<void> {
  await writeProviderCredentials(
    FILE_KEY,
    { client_id: CLIENT_ID, client_secret: "GOCSPX-invented", ...extra },
    configDir,
  );
}

export async function writeTestGrant(
  configDir: string,
  overrides: Partial<Consent> = {},
  account = ACCOUNT,
  others: Consent[] = [],
): Promise<void> {
  const consent: Consent = {
    refreshToken: "refresh-1",
    accessToken: "access-1",
    accessTokenExpiresAt: Date.parse("2031-01-01T00:00:00Z"),
    consentExpiresAt: "2027-06-01T00:00:00.000Z",
    resources: ["search"],
    ...overrides,
  };
  await writeGrant(configDir, account, {
    consents: [consent, ...others],
    connectedAt: "2026-12-01T00:00:00.000Z",
  });
}

/** A ZIP archive holding the given files, deflated, as Google's export is assumed to be. */
export function zipOf(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, "utf8");
    const raw = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const data = deflateRawSync(raw);
    const sum = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(sum, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** One exported record, in the shape Google documents for My Activity. */
export function record(time: string, title: string, extra: Record<string, unknown> = {}): unknown {
  return { header: "Search", title, time, products: ["Search"], ...extra };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface FakeJob {
  resource: string;
  startTime?: string;
  state: "IN_PROGRESS" | "COMPLETE" | "FAILED" | "CANCELLED";
  urls: string[];
  exportTime?: string;
}

/**
 * Google, as far as this provider talks to it: the token endpoint, the Data
 * Portability API and the storage an export is downloaded from. Every request
 * is answered from memory; nothing reaches the network.
 */
export class FakeGoogle {
  readonly calls: Array<{ method: string; url: string; body?: unknown; token?: string }> = [];
  readonly jobs = new Map<string, FakeJob>();
  readonly downloads = new Map<string, Buffer | { status: number } | (() => never)>();
  /** Answers the next token request; the default refreshes successfully. */
  tokenResponse: { status: number; body: Record<string, unknown> } = {
    status: 200,
    body: { access_token: "access-fresh", expires_in: 3600 },
  };
  /** Refresh tokens Google no longer honours. */
  readonly ended = new Set<string>();
  /** Answers a refresh while set; an exchange still gets `tokenResponse`. */
  refreshResponse?: { status: number; body: Record<string, unknown> };
  accessTypes: { oneTimeResources?: string[]; timeBasedResources?: string[] } = {};
  /** Answers the next `initiate` instead of starting a job, then is cleared. */
  initiateResponse?: { status: number; body: unknown };
  /** The one resource group {@link initiateResponse} waits for; any when unset. */
  initiateFor?: string;
  /** Answers every question about one job instead of the fake, by job id. */
  readonly jobAnswers = new Map<string, { status: number; body: unknown }>();
  /** Answers every Data Portability call instead of the fake, while set. */
  apiFailure?: { status: number; body: unknown };
  private nextJob = 1;

  readonly fetch: FetchLike = (input, init) =>
    new Promise((resolve) => resolve(this.answer(input, init)));

  private answer(input: string, init?: RequestInit): Response {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    const bearer = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "");
    this.calls.push({
      method,
      url: input,
      ...(bearer ? { token: bearer } : {}),
      ...(body ? { body: body.startsWith("{") ? JSON.parse(body) : body } : {}),
    });
    if (input === TOKEN_ENDPOINT) {
      const form = new URLSearchParams(body);
      const refreshing = form.get("refresh_token");
      if (refreshing && this.ended.has(refreshing)) return json(400, { error: "invalid_grant" });
      const { status, body: said } = (refreshing && this.refreshResponse) || this.tokenResponse;
      return json(status, said);
    }
    if (input.startsWith(PORTABILITY_API)) return this.api(method, input, body);
    const download = this.downloads.get(input);
    if (!download) return new Response("missing", { status: 404 });
    if (typeof download === "function") return download();
    if (!Buffer.isBuffer(download)) return new Response("refused", { status: download.status });
    return new Response(new Uint8Array(download), { status: 200 });
  }

  private api(method: string, url: string, body: string | undefined): Response {
    if (this.apiFailure) return json(this.apiFailure.status, this.apiFailure.body);
    const path = url.slice(PORTABILITY_API.length);
    if (path === "/portabilityArchive:initiate") {
      const asked = (JSON.parse(body ?? "{}") as { resources?: string[] }).resources?.[0];
      if (this.initiateResponse && (!this.initiateFor || this.initiateFor === asked)) {
        const answer = this.initiateResponse;
        this.initiateResponse = undefined;
        return json(answer.status, answer.body);
      }
      const request = JSON.parse(body ?? "{}") as { resources: string[]; startTime?: string };
      const id = `job-${this.nextJob++}`;
      this.jobs.set(id, {
        resource: request.resources[0] as string,
        ...(request.startTime ? { startTime: request.startTime } : {}),
        state: "IN_PROGRESS",
        urls: [],
      });
      return json(200, { archiveJobId: id, accessType: "ACCESS_TYPE_TIME_BASED" });
    }
    if (path === "/accessType:check") return json(200, this.accessTypes);
    const state = /^\/archiveJobs\/([^/]+)\/portabilityArchiveState$/u.exec(path);
    if (state && method === "GET") {
      const id = decodeURIComponent(state[1] as string);
      const said = this.jobAnswers.get(id);
      if (said) return json(said.status, said.body);
      const job = this.jobs.get(id);
      if (!job) return json(404, { error: { code: 404, message: "No such job" } });
      return json(200, {
        state: job.state,
        ...(job.urls.length > 0 ? { urls: job.urls } : {}),
        ...(job.exportTime ? { exportTime: job.exportTime } : {}),
      });
    }
    const retry = /^\/archiveJobs\/([^/:]+):retry$/u.exec(path);
    if (retry) {
      const failed = this.jobs.get(decodeURIComponent(retry[1] as string));
      const id = `job-${this.nextJob++}`;
      this.jobs.set(id, { resource: failed?.resource ?? "", state: "IN_PROGRESS", urls: [] });
      return json(200, { archiveJobId: id });
    }
    return json(404, { error: { code: 404, message: "Unknown method" } });
  }

  /** The job most recently started for a resource. */
  jobFor(resource: Resource): { id: string; job: FakeJob } {
    const group = resourceGroup(resource);
    const found = [...this.jobs].reverse().find(([, job]) => job.resource === group);
    if (!found) throw new Error(`No export was requested for ${resource}`);
    return { id: found[0], job: found[1] };
  }

  /** Finish a resource's running export with an archive of the given files. */
  completeWith(resource: Resource, files: Record<string, string>, exportTime: string): void {
    const { id, job } = this.jobFor(resource);
    const url = `https://storage.example.com/${id}.zip`;
    this.downloads.set(url, zipOf(files));
    job.state = "COMPLETE";
    job.urls = [url];
    job.exportTime = exportTime;
  }

  /** Finish an activity feed's running export with an archive of the given records. */
  complete(product: Resource, records: unknown[], exportTime: string): void {
    this.completeWith(
      product,
      {
        [`Portability/My Activity/${product}/MyActivity.json`]: JSON.stringify(records),
        [`Portability/My Activity/${product}/MyActivity.html`]: "<html></html>",
      },
      exportTime,
    );
  }

  requests(fragment: string): FakeGoogle["calls"] {
    return this.calls.filter((call) => call.url.includes(fragment));
  }
}

type AnalyticsWrite = { tableName: string; records?: ReadonlyArray<Record<string, unknown>> };

/**
 * The analytics tables, as far as this source writes them and reads them
 * back. A query is answered by the filters it names, not by running its SQL.
 */
export class FakeAnalytics implements SourceAnalyticsAccess {
  /** Every stored row, across tables. */
  readonly rows = new Map<string, Record<string, unknown>>();
  private readonly tables = new Map<string, Map<string, Record<string, unknown>>>();

  write(writes: AnalyticsWrite | readonly AnalyticsWrite[] | undefined): void {
    if (!writes) return;
    for (const write of Array.isArray(writes) ? writes : [writes]) {
      let table = this.tables.get(write.tableName);
      if (!table) this.tables.set(write.tableName, (table = new Map()));
      for (const row of write.records ?? []) {
        table.set(String(row.id), row);
        this.rows.set(`${write.tableName}:${String(row.id)}`, row);
      }
    }
  }

  table(name: string): Array<Record<string, unknown>> {
    return [...(this.tables.get(name)?.values() ?? [])];
  }

  query(sql: string, opts?: { limit?: number }) {
    const value = (column: string): string => {
      const match = new RegExp(`${column} = (?:DATE )?'((?:[^']|'')*)'`, "u").exec(sql);
      if (!match) throw new Error(`query does not filter on ${column}: ${sql}`);
      return (match[1] as string).replace(/''/gu, "'");
    };
    const ms = (time: unknown): bigint | null =>
      time === null || time === undefined ? null : BigInt(Date.parse(String(time)));
    const byTime = (a: Record<string, unknown>, b: Record<string, unknown>): number =>
      String(a.time).localeCompare(String(b.time));
    const name = /FROM (\w+)/u.exec(sql)?.[1] ?? "";
    const account = value("account");
    const mine = this.table(name).filter((row) => row.account === account);
    let rows: Array<Record<string, unknown>>;
    if (name === "google_activity") {
      const [product, day] = [value("product"), value("day")];
      rows = mine
        .filter((row) => row.product === product && row.day === day)
        .sort(byTime)
        .map((row) => ({ ...row, at_ms: ms(row.time) }));
    } else if (name === "google_saved_items") {
      const [kind, collection] = [value("kind"), value("collection")];
      rows = mine
        .filter((row) => row.kind === kind && row.collection === collection)
        .sort(
          (a, b) =>
            String(a.added_at ?? "9").localeCompare(String(b.added_at ?? "9")) ||
            String(a.title).localeCompare(String(b.title)),
        )
        .map((row) => ({ ...row, at_ms: ms(row.added_at) }));
    } else if (name === "google_place_reviews") {
      const id = value("id");
      rows = mine.filter((row) => row.id === id).map((row) => ({ ...row, at_ms: ms(row.time) }));
    } else if (name === "google_play_purchases") {
      const bounds =
        /time >= TIMESTAMPTZ '([\d-]+) 00:00:00\+00' AND time < TIMESTAMPTZ '([\d-]+) 00:00:00\+00' ORDER/u.exec(
          sql,
        );
      if (!bounds) throw new Error(`query does not name both ends of a month in UTC: ${sql}`);
      const [from, until] = [bounds[1] as string, bounds[2] as string];
      rows = mine
        .filter((row) => String(row.time) >= from && String(row.time) < until)
        .sort(byTime)
        .map((row) => ({ ...row, at_ms: ms(row.time) }));
    } else {
      throw new Error(`query reads an unknown table: ${sql}`);
    }
    const offset = Number(/ OFFSET (\d+)$/u.exec(sql)?.[1] ?? 0);
    return Promise.resolve({
      columns: [],
      rows: rows.slice(offset, opts?.limit === undefined ? undefined : offset + opts.limit),
    });
  }
}
