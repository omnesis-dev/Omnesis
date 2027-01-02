// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test } from "vitest";
import { SyncError } from "@omnesis/types";
import { PortabilityClient } from "./portability-api.js";
import {
  ACCOUNT,
  CLIENT_ID,
  FakeGoogle,
  removeTempDirs,
  tempDir,
  writeClient,
  writeTestGrant,
} from "./testing/fakes.js";
import {
  AccessTokenSource,
  discoverAccounts,
  projectNumberOf,
  readGrant,
  removeGrant,
  renewalUrl,
} from "./tokens.js";

const NOW = new Date("2026-12-20T12:00:00.000Z");

afterEach(removeTempDirs);

function client(google: FakeGoogle): PortabilityClient {
  return new PortabilityClient({
    fetch: google.fetch,
    accessToken: () => Promise.resolve("access-1"),
    now: () => NOW,
  });
}

async function kindOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (err) {
    if (err instanceof SyncError) return err.kind;
    throw err;
  }
  throw new Error("expected a failure");
}

test("starting an export sends one resource, the start time and the bearer token", async () => {
  const google = new FakeGoogle();
  const outcome = await client(google).initiate("myactivity.search", "2026-12-19T00:00:00.000Z");
  expect(outcome).toEqual({ kind: "started", jobId: "job-1" });
  expect(google.calls[0]?.body).toEqual({
    resources: ["myactivity.search"],
    startTime: "2026-12-19T00:00:00.000Z",
  });
  await client(google).initiate("myactivity.maps", undefined);
  expect(google.calls[1]?.body).toEqual({ resources: ["myactivity.maps"] });
});

test("an export asked for within 24 hours of the last names when to ask again", async () => {
  const google = new FakeGoogle();
  google.initiateResponse = {
    status: 429,
    body: {
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        details: [
          {
            reason: "RESOURCE_EXHAUSTED_TIME_BASED",
            metadata: { timestamp_after_24hrs: "2026-12-21T08:30:00Z", previous_job_ids: "job-9" },
          },
        ],
      },
    },
  };
  expect(await client(google).initiate("myactivity.search", undefined)).toEqual({
    kind: "too-soon",
    retryAt: "2026-12-21T08:30:00.000Z",
  });

  google.initiateResponse = {
    status: 429,
    body: { error: { details: [{ reason: "RESOURCE_EXHAUSTED_TIME_BASED" }] } },
  };
  expect(await client(google).initiate("myactivity.search", undefined)).toEqual({
    kind: "too-soon",
    retryAt: "2026-12-21T12:00:00.000Z",
  });
});

test("a spent single export and an ungranted resource are told apart from failures", async () => {
  const google = new FakeGoogle();
  google.initiateResponse = {
    status: 429,
    body: { error: { details: [{ reason: "RESOURCE_EXHAUSTED_ONE_TIME" }] } },
  };
  expect(await client(google).initiate("myactivity.search", undefined)).toEqual({
    kind: "one-time-spent",
  });
  google.initiateResponse = { status: 403, body: { error: { status: "PERMISSION_DENIED" } } };
  expect(await client(google).initiate("myactivity.search", undefined)).toEqual({
    kind: "not-granted",
  });
});

test("each status Google can answer with becomes the failure a sync can act on", async () => {
  const google = new FakeGoogle();
  const api = client(google);
  google.apiFailure = { status: 401, body: {} };
  expect(await kindOf(api.jobState("job-1"))).toBe("auth");
  google.apiFailure = { status: 403, body: { error: { message: "API not enabled" } } };
  expect(await kindOf(api.jobState("job-1"))).toBe("permission");
  google.apiFailure = { status: 429, body: {} };
  expect(await kindOf(api.accessTypes())).toBe("rate-limit");
  google.apiFailure = { status: 503, body: {} };
  expect(await kindOf(api.retry("job-1"))).toBe("transient");
  google.apiFailure = { status: 418, body: {} };
  expect(await kindOf(api.retry("job-1"))).toBe("unknown");

  const offline = new PortabilityClient({
    fetch: () => Promise.reject(new TypeError("fetch failed")),
    accessToken: () => Promise.resolve("access-1"),
    now: () => NOW,
  });
  expect(await kindOf(offline.jobState("job-1"))).toBe("network");
});

test("an export Google already built is named instead of started again", async () => {
  const google = new FakeGoogle();
  const refused = (reason: string) => ({
    status: 409,
    body: {
      error: {
        code: 409,
        status: "ALREADY_EXISTS",
        details: [
          {
            reason,
            metadata: { job_id: "job-9", timestamp_after_24hrs: "2026-12-21T08:30:00Z" },
          },
        ],
      },
    },
  });
  google.initiateResponse = refused("ALREADY_EXISTS_TIME_BASED");
  expect(await client(google).initiate("chrome.bookmarks", undefined)).toEqual({
    kind: "existing",
    jobId: "job-9",
    retryAt: "2026-12-21T08:30:00.000Z",
  });
  google.initiateResponse = refused("SOMETHING_ELSE");
  expect(await kindOf(client(google).initiate("chrome.bookmarks", undefined))).toBe("unknown");
});

test("a finished job reports its download addresses and the time it covers", async () => {
  const google = new FakeGoogle();
  const api = client(google);
  await api.initiate("myactivity.search", undefined);
  expect(await api.jobState("job-1")).toEqual({ state: "IN_PROGRESS", urls: [] });
  google.complete("search", [], "2026-12-20T11:00:00Z");
  expect(await api.jobState("job-1")).toEqual({
    state: "COMPLETE",
    urls: ["https://storage.example.com/job-1.zip"],
    exportTime: "2026-12-20T11:00:00.000Z",
  });
  expect(await api.retry("job-1")).toBe("job-2");
});

test("a stored access token is used until it is about to run out", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir, {
    accessTokenExpiresAt: NOW.getTime() + 10 * 60 * 1000,
  });
  const google = new FakeGoogle();
  const tokens = new AccessTokenSource({
    configDir,
    accountId: ACCOUNT,
    fetch: google.fetch,
    now: () => NOW,
  });
  expect(await tokens.accessToken("search")).toBe("access-1");
  expect(google.calls).toHaveLength(0);
});

test("a refresh stores the new token and the consent date Google reports", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir, { accessTokenExpiresAt: NOW.getTime() + 30_000 });
  const google = new FakeGoogle();
  google.tokenResponse = {
    status: 200,
    body: { access_token: "access-2", expires_in: 3600, refresh_token_expires_in: 86_400 * 180 },
  };
  const tokens = new AccessTokenSource({
    configDir,
    accountId: ACCOUNT,
    fetch: google.fetch,
    now: () => NOW,
  });
  expect(await tokens.accessToken("search")).toBe("access-2");
  expect(String(google.calls[0]?.body)).toContain("grant_type=refresh_token");
  expect(await readGrant(configDir, ACCOUNT)).toEqual({
    consents: [
      {
        refreshToken: "refresh-1",
        accessToken: "access-2",
        accessTokenExpiresAt: NOW.getTime() + 3_600_000,
        consentExpiresAt: "2027-06-18T12:00:00.000Z",
        resources: ["search"],
      },
    ],
    connectedAt: "2026-12-01T00:00:00.000Z",
  });
  // Nothing covers this, so there is no token to give.
  expect(await kindOf(tokens.accessToken("maps"))).toBe("auth");
});

test("a refresh Google refuses sends the owner to reconnect; an outage does not", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  await writeTestGrant(configDir, { accessToken: undefined });
  const google = new FakeGoogle();
  const tokens = new AccessTokenSource({
    configDir,
    accountId: ACCOUNT,
    fetch: google.fetch,
    now: () => NOW,
  });
  google.tokenResponse = { status: 400, body: { error: "invalid_grant" } };
  expect(await kindOf(tokens.accessToken("search"))).toBe("auth");
  // Recorded, so Google is not asked about it again.
  expect((await readGrant(configDir, ACCOUNT))?.consents[0]?.endedAt).toBe(NOW.toISOString());
  expect(await kindOf(tokens.grant())).toBe("auth");
  expect(google.calls).toHaveLength(1);

  await writeTestGrant(configDir, { accessToken: undefined });
  google.tokenResponse = { status: 401, body: { error: "invalid_client" } };
  expect(await kindOf(tokens.accessToken("search"))).toBe("auth");
  google.tokenResponse = { status: 503, body: {} };
  expect(await kindOf(tokens.accessToken("search"))).toBe("transient");
  google.tokenResponse = { status: 400, body: { error: "invalid_request" } };
  expect(await kindOf(tokens.accessToken("search"))).toBe("unknown");
  // None of these says the consent ended, so what is stored is unchanged.
  const [kept] = (await readGrant(configDir, ACCOUNT))?.consents ?? [];
  expect(kept?.refreshToken).toBe("refresh-1");
  expect(kept?.endedAt).toBeUndefined();

  const missing = new AccessTokenSource({
    configDir,
    accountId: "jamie.lopez@example.com",
    fetch: google.fetch,
    now: () => NOW,
  });
  expect(await kindOf(missing.accessToken("search"))).toBe("auth");
});

test("accounts are found from their stored grants and removed with them", async () => {
  const configDir = tempDir();
  expect(discoverAccounts(configDir)).toEqual([]);
  await writeTestGrant(configDir);
  await writeTestGrant(configDir, {}, "jamie.lopez@example.com");
  expect(discoverAccounts(configDir).sort()).toEqual(["jamie.lopez@example.com", ACCOUNT]);
  await removeGrant(configDir, ACCOUNT);
  expect(discoverAccounts(configDir)).toEqual(["jamie.lopez@example.com"]);
  expect(await readGrant(configDir, ACCOUNT)).toBeNull();
});

test("the renewal page is addressed by the client's project number", () => {
  expect(projectNumberOf(CLIENT_ID)).toBe("123456789012");
  expect(renewalUrl(CLIENT_ID)).toBe(
    "https://myaccount.google.com/connections/link?project_number=123456789012",
  );
  expect(renewalUrl("not-a-google-client")).toBe("https://myaccount.google.com/connections");
});

test("an answer that will not change ends the job instead of failing the sync", async () => {
  const google = new FakeGoogle();
  const api = client(google);
  for (const status of [400, 404, 410]) {
    google.apiFailure = { status, body: {} };
    expect(await api.jobState("job-1")).toEqual({ state: "GONE", urls: [] });
    expect(await api.retry("job-1")).toBeNull();
  }
  google.apiFailure = { status: 403, body: { error: { status: "PERMISSION_DENIED" } } };
  expect((await api.jobState("job-1")).state).toBe("GONE");
  google.apiFailure = { status: 200, body: { state: "ARCHIVED" } };
  expect((await api.jobState("job-1")).state).toBe("UNKNOWN");
});

test.each(["SERVICE_DISABLED", "BILLING_DISABLED"])(
  "%s is a problem with the project, not something the owner left unticked",
  async (reason) => {
    const google = new FakeGoogle();
    google.apiFailure = {
      status: 403,
      body: { error: { status: "PERMISSION_DENIED", details: [{ reason }] } },
    };
    expect(await kindOf(client(google).initiate("myactivity.search", undefined))).toBe(
      "permission",
    );
    expect(await kindOf(client(google).jobState("job-1"))).toBe("permission");
  },
);
