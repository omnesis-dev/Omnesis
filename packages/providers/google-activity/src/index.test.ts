// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { createLogger } from "@omnesis/core";
import { buildDayDocuments } from "./documents.js";
import { googleActivityStateSpec } from "./state.js";
import { ACCOUNT, removeTempDirs, tempDir, writeClient, writeTestGrant } from "./testing/fakes.js";
import provider, { GOOGLE_ACTIVITY_SOURCE_ID, allSchemas } from "./index.js";
import type { ProviderHost } from "@omnesis/source-sdk";
import type { ProviderId, SourceId } from "@omnesis/types";

afterEach(removeTempDirs);

function host(configDir: string, now: Date): ProviderHost {
  return {
    log: createLogger("test:google-activity"),
    now: () => now,
    stateDir: join(configDir, "state"),
    configDir,
  };
}

async function contextFor(configDir: string, now: Date, accountId = ACCOUNT) {
  if (!provider.createContext) throw new Error("the provider creates a context");
  return provider.createContext({
    accountId,
    providerId: "google-activity" as ProviderId,
    host: host(configDir, now),
  });
}

test("declares one experimental source with its tables, cursor contract and icon", () => {
  expect(provider.provider).toEqual({ id: "google-activity", name: "Google Activity" });
  expect(provider.credentials?.fileKey).toBe("google-activity");
  expect(provider.sources).toHaveLength(1);
  const [source] = provider.sources;
  expect(source).toMatchObject({
    id: GOOGLE_ACTIVITY_SOURCE_ID,
    experimental: true,
    unitName: "records",
    primaryCount: "analytics",
    urlHub: true,
    contract: { outputRevision: 2, state: googleActivityStateSpec, requires: ["state-envelope"] },
  });
  expect(source?.analyticsSchemas).toBe(allSchemas);
  expect(source?.icon?.imageDataUri).toMatch(/^data:image\/svg\+xml;base64,/u);
  expect(source?.icon?.sfSymbol).toBeTruthy();
  expect(source?.icon?.color).toMatch(/^#[0-9A-F]{6}$/u);
  expect(source?.icon?.bgColor).toMatch(/^#[0-9A-F]{6}$/u);
});

test("the documents it writes are the ones its profile declares", () => {
  const profile = provider.sources[0]?.documentEventProfile;
  const [doc] = buildDayDocuments({
    product: "maps",
    day: "2026-03-01",
    ctx: {
      sourceId: "google-activity:test" as SourceId,
      providerId: "google-activity" as ProviderId,
    },
    activities: [
      {
        id: "a1",
        time: "2026-03-01T09:05:00.000Z",
        title: "Searched for a recording studio",
        titleUrl: null,
        subtitle: null,
        detail: null,
      },
    ],
  });
  expect(profile?.documentTypes).toContain(doc?.metadata.documentType);
  expect(doc?.metadata.people).toEqual([]);
  const tags = profile?.metadataFields?.find((field) => field.path === "tags");
  expect(tags?.canonicalValues).toContain(doc?.metadata.tags?.[0]);
  for (const field of profile?.metadataFields ?? []) {
    if (!field.path.startsWith("extra.")) continue;
    expect(doc?.metadata.extra).toHaveProperty(field.path.slice("extra.".length));
  }
  expect(profile?.items).toEqual({
    noun: "entry",
    authored: false,
    threaded: false,
    flags: [],
  });
  expect(doc?.items?.items[0]?.author).toBeUndefined();
});

test("the connection state is read offline from the stored consent date", async () => {
  const configDir = tempDir();
  await writeClient(configDir);
  const state = async (now: string, accountId = ACCOUNT) => {
    const ctx = await contextFor(configDir, new Date(now), accountId);
    return provider.credentialState?.(ctx);
  };
  expect(await state("2026-12-20T00:00:00Z")).toEqual({ status: "never-connected" });

  await writeTestGrant(configDir);
  expect(await state("2026-12-20T00:00:00Z")).toEqual({
    status: "connected",
    since: "2026-12-01T00:00:00.000Z",
    expiresAt: "2027-06-01T00:00:00.000Z",
  });
  // Past the date the access may have been extended at Google, so the next
  // sync is let through to find out.
  expect(await state("2027-06-01T00:00:00Z")).toEqual({
    status: "connected",
    since: "2026-12-01T00:00:00.000Z",
  });

  // Once Google has refused it, only a new sign-in helps.
  const endedAt = "2027-06-01T00:10:00.000Z";
  await writeTestGrant(configDir, { endedAt });
  expect(await state("2027-06-02T00:00:00Z")).toEqual({ status: "expired", at: endedAt });
  // While another consent still works, the source goes on and asks for the rest.
  await writeTestGrant(configDir, { endedAt }, ACCOUNT, [
    { refreshToken: "refresh-2", resources: ["youtube"] },
  ]);
  expect(await state("2027-06-02T00:00:00Z")).toEqual({
    status: "scope-insufficient",
    missing: ["https://www.googleapis.com/auth/dataportability.myactivity.search"],
  });

  // A grant with no known end date is connected, with nothing to warn about.
  await writeTestGrant(configDir, { consentExpiresAt: undefined }, "jamie.lopez@example.com");
  expect(await state("2030-01-01T00:00:00Z", "jamie.lopez@example.com")).toEqual({
    status: "connected",
    since: "2026-12-01T00:00:00.000Z",
  });
});

test("accounts are discovered from disk and removed with their credentials", async () => {
  const configDir = tempDir();
  expect(await provider.discover?.({ configDir })).toEqual([]);
  await writeTestGrant(configDir);
  expect(await provider.discover?.({ configDir })).toEqual([ACCOUNT]);
  await provider.cleanupCredentials?.(ACCOUNT, { configDir });
  expect(existsSync(join(configDir, "google-activity", ACCOUNT))).toBe(false);
  expect(await provider.discover?.({ configDir })).toEqual([]);
});

test("a source cannot be created before the install has an OAuth client", async () => {
  const configDir = tempDir();
  await writeTestGrant(configDir);
  await expect(contextFor(configDir, new Date("2026-12-20T00:00:00Z"))).rejects.toThrow(
    /Google Activity/u,
  );
});
