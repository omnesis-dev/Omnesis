// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { SyncError } from "@omnesis/types";
import { AppleAccountResolver, withVerifiedAppleAccount } from "./account-resolver.js";
import type { AppleAccountsRead } from "./db-helpers/accounts-db.js";

const owner = "owner@example.com";
const signedIn = (accountId = owner): AppleAccountsRead => ({
  kind: "ok",
  path: "/fixture/Accounts4.sqlite",
  accounts: [{ accountId, uuid: "A", active: true, authenticated: true, topLevel: true }],
});

function resolverFor(read: () => AppleAccountsRead): AppleAccountResolver {
  const resolver = new AppleAccountResolver();
  vi.spyOn(resolver, "resolveMobileMeAccounts").mockReturnValue(new Map());
  vi.spyOn(resolver, "readAccountsDatabase").mockImplementation(read);
  return resolver;
}

describe("named Apple sync account verification", () => {
  test.each<AppleAccountsRead>([
    { kind: "ok", path: "/fixture/Accounts4.sqlite", accounts: [] },
    { kind: "denied", message: "Operation not permitted" },
    { kind: "unreadable", message: "unsupported schema" },
    { kind: "absent" },
    signedIn("other@example.com"),
  ])("an unavailable or different identity starts no store read: $kind", async (state) => {
    const read = vi.fn(async () => ({
      documents: [],
      cursor: { offset: 2 },
      presentExternalIds: [],
    }));
    await expect(
      withVerifiedAppleAccount(
        `apple-notes:${owner}`,
        read,
        resolverFor(() => state),
      ),
    ).rejects.toThrow(/Apple sync paused:.*retained/);
    expect(read).not.toHaveBeenCalled();
  });

  test("a denied identity carries the full disk access remedy", async () => {
    const error = await withVerifiedAppleAccount(
      `apple-notes:${owner}`,
      async () => null,
      resolverFor(() => ({ kind: "denied", message: "Operation not permitted" })),
    ).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(SyncError);
    expect(error).toMatchObject({
      kind: "permission",
      scope: "connection",
      remediation: { restartRequired: true },
    });
    expect((error as Error).message).toMatch(/full disk access/i);
  });

  test("a page read across an account switch is discarded, and a later page can resume", async () => {
    let state = signedIn();
    const resolver = resolverFor(() => state);
    const cursor = { offset: 9 };
    await expect(
      withVerifiedAppleAccount(
        `apple-call-log:${owner}`,
        async () => {
          state = signedIn("other@example.com");
          return { documents: [], cursor, presentExternalIds: [] };
        },
        resolver,
      ),
    ).rejects.toThrow(/different apple account/i);
    state = signedIn();
    const page = { documents: [], cursor, hasMore: false };
    await expect(
      withVerifiedAppleAccount(`apple-call-log:${owner}`, async () => page, resolver),
    ).resolves.toBe(page);
  });

  test("local sources continue without querying a named identity", async () => {
    const resolver = resolverFor(() => {
      throw new Error("must not look up identity");
    });
    const page = { rows: [], cursor: { offset: 9 } };
    await expect(
      withVerifiedAppleAccount("apple-calendar:local", async () => page, resolver),
    ).resolves.toBe(page);
  });
});
