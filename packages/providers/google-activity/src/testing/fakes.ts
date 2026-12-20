// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { writeProviderCredentials } from "@omnesis/core";
import { PORTABILITY_API } from "../portability-api.js";
import { FILE_KEY, TOKEN_ENDPOINT, writeGrant } from "../tokens.js";
import type { Product } from "../products.js";
import type { FetchLike, StoredGrant } from "../tokens.js";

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

export async function writeClient(configDir: string): Promise<void> {
  await writeProviderCredentials(
    FILE_KEY,
    { client_id: CLIENT_ID, client_secret: "GOCSPX-invented" },
    configDir,
  );
}

export async function writeTestGrant(
  configDir: string,
  overrides: Partial<StoredGrant> = {},
  account = ACCOUNT,
): Promise<StoredGrant> {
  const grant: StoredGrant = {
    refreshToken: "refresh-1",
    accessToken: "access-1",
    accessTokenExpiresAt: Date.parse("2031-01-01T00:00:00Z"),
    consentExpiresAt: "2027-06-01T00:00:00.000Z",
    products: ["search"],
    connectedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
  await writeGrant(configDir, account, grant);
  return grant;
}

/** A ZIP archive holding the given files, deflated, as Google's export is assumed to be. */
export function zipOf(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, "utf8");
    const raw = Buffer.from(text, "utf8");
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
  readonly calls: Array<{ method: string; url: string; body?: unknown }> = [];
  readonly jobs = new Map<string, FakeJob>();
  readonly downloads = new Map<string, Buffer | { status: number }>();
  /** Answers the next token request; the default refreshes successfully. */
  tokenResponse: { status: number; body: Record<string, unknown> } = {
    status: 200,
    body: { access_token: "access-fresh", expires_in: 3600 },
  };
  accessTypes: { oneTimeResources?: string[]; timeBasedResources?: string[] } = {};
  /** Answers the next `initiate` instead of starting a job, then is cleared. */
  initiateResponse?: { status: number; body: unknown };
  /** Answers every Data Portability call instead of the fake, while set. */
  apiFailure?: { status: number; body: unknown };
  resets = 0;
  private nextJob = 1;

  readonly fetch: FetchLike = (input, init) => Promise.resolve(this.answer(input, init));

  private answer(input: string, init?: RequestInit): Response {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    this.calls.push({
      method,
      url: input,
      ...(body ? { body: body.startsWith("{") ? JSON.parse(body) : body } : {}),
    });
    if (input === TOKEN_ENDPOINT) return json(this.tokenResponse.status, this.tokenResponse.body);
    if (input.startsWith(PORTABILITY_API)) return this.api(method, input, body);
    const download = this.downloads.get(input);
    if (!download) return new Response("missing", { status: 404 });
    if (!Buffer.isBuffer(download)) return new Response("refused", { status: download.status });
    return new Response(new Uint8Array(download), { status: 200 });
  }

  private api(method: string, url: string, body: string | undefined): Response {
    if (this.apiFailure) return json(this.apiFailure.status, this.apiFailure.body);
    const path = url.slice(PORTABILITY_API.length);
    if (path === "/portabilityArchive:initiate") {
      if (this.initiateResponse) {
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
    if (path === "/authorization:reset") {
      this.resets++;
      return json(200, {});
    }
    const state = /^\/archiveJobs\/([^/]+)\/portabilityArchiveState$/u.exec(path);
    if (state && method === "GET") {
      const job = this.jobs.get(decodeURIComponent(state[1] as string));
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

  /** The job most recently started for a product. */
  jobFor(product: Product): { id: string; job: FakeJob } {
    const found = [...this.jobs].reverse().find(([, job]) => job.resource.endsWith(product));
    if (!found) throw new Error(`No export was requested for ${product}`);
    return { id: found[0], job: found[1] };
  }

  /** Finish a product's running export with an archive of the given records. */
  complete(product: Product, records: unknown[], exportTime: string): void {
    const { id, job } = this.jobFor(product);
    const url = `https://storage.example.com/${id}.zip`;
    this.downloads.set(
      url,
      zipOf({
        [`Portability/My Activity/${product}/MyActivity.json`]: JSON.stringify(records),
        [`Portability/My Activity/${product}/MyActivity.html`]: "<html></html>",
      }),
    );
    job.state = "COMPLETE";
    job.urls = [url];
    job.exportTime = exportTime;
  }

  requests(fragment: string): Array<{ method: string; url: string; body?: unknown }> {
    return this.calls.filter((call) => call.url.includes(fragment));
  }
}
