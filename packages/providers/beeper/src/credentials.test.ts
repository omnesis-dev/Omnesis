// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { SyncError } from "@omnesis/types";
import { BeeperClient } from "./client.js";
import { grantFromTokens, grantState, readGrant, StoredTokens, writeGrant } from "./credentials.js";
import { BASE_URL, FakeBeeper } from "./testing/fake-beeper.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function configDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-beeper-"));
  dirs.push(dir);
  return dir;
}

const ACCOUNT = "nova-beeper.example";

describe("Beeper credentials", () => {
  test("an account with nothing stored has never connected", async () => {
    expect(await grantState(ACCOUNT, await configDir())).toEqual({ status: "never-connected" });
  });

  test("a stored grant round-trips and reads as connected", async () => {
    const dir = await configDir();
    const grant = grantFromTokens(
      { accessToken: "tok-a", scope: "read" },
      { base_url: BASE_URL, client_id: "client-1", label: "@nova" },
    );
    await writeGrant(ACCOUNT, grant, dir);
    expect(await readGrant(ACCOUNT, dir)).toEqual({
      base_url: BASE_URL,
      access_token: "tok-a",
      client_id: "client-1",
      scope: "read",
      label: "@nova",
    });
    expect(await grantState(ACCOUNT, dir)).toEqual({ status: "connected" });
    expect(await new StoredTokens(ACCOUNT, dir).credential()).toEqual({
      token: "tok-a",
      baseUrl: BASE_URL,
    });
  });

  test("an expiry the server named is honoured without a request", async () => {
    const dir = await configDir();
    const expiresAt = Date.parse("2026-03-10T00:00:00.000Z");
    await writeGrant(
      ACCOUNT,
      grantFromTokens({ accessToken: "tok-a", expiresAt }, { base_url: BASE_URL }),
      dir,
    );
    expect(await grantState(ACCOUNT, dir, () => expiresAt - 1)).toEqual({ status: "connected" });
    expect(await grantState(ACCOUNT, dir, () => expiresAt + 1)).toEqual({
      status: "expired",
      at: "2026-03-10T00:00:00.000Z",
    });
    const err = await new StoredTokens(ACCOUNT, dir, () => expiresAt + 1).credential().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SyncError);
    expect((err as SyncError).kind).toBe("auth");
  });

  test("a 401 marks the grant refused, so the state changes without another request", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    const token = fake.issueToken();
    await writeGrant(ACCOUNT, grantFromTokens({ accessToken: token }, { base_url: BASE_URL }), dir);
    const client = new BeeperClient(new StoredTokens(ACCOUNT, dir), { fetchImpl: fake.fetch });
    await client.listAccounts();
    expect(await grantState(ACCOUNT, dir)).toEqual({ status: "connected" });

    fake.revoke(token);
    await expect(client.listAccounts()).rejects.toMatchObject({ kind: "auth" });
    expect(await grantState(ACCOUNT, dir)).toMatchObject({ status: "revoked" });

    const before = fake.requests.length;
    await expect(client.listAccounts()).rejects.toMatchObject({ kind: "auth" });
    expect(fake.requests.length).toBe(before);
  });

  test("Beeper being closed never changes the stored state", async () => {
    const dir = await configDir();
    const fake = new FakeBeeper();
    await writeGrant(
      ACCOUNT,
      grantFromTokens({ accessToken: fake.issueToken() }, { base_url: BASE_URL }),
      dir,
    );
    fake.down = true;
    const client = new BeeperClient(new StoredTokens(ACCOUNT, dir), { fetchImpl: fake.fetch });
    await expect(client.listAccounts()).rejects.toMatchObject({ kind: "transient" });
    expect(await grantState(ACCOUNT, dir)).toEqual({ status: "connected" });
  });

  test("a refusal of an old token does not mark a newer sign-in", async () => {
    const dir = await configDir();
    await writeGrant(ACCOUNT, grantFromTokens({ accessToken: "new" }, { base_url: BASE_URL }), dir);
    await new StoredTokens(ACCOUNT, dir).rejected("old");
    expect(await grantState(ACCOUNT, dir)).toEqual({ status: "connected" });
  });

  test("two accounts keep separate grants", async () => {
    const dir = await configDir();
    await writeGrant("a", grantFromTokens({ accessToken: "tok-a" }, { base_url: BASE_URL }), dir);
    await writeGrant("b", grantFromTokens({ accessToken: "tok-b" }, { base_url: BASE_URL }), dir);
    await new StoredTokens("a", dir).rejected("tok-a");
    expect(await grantState("a", dir)).toMatchObject({ status: "revoked" });
    expect(await grantState("b", dir)).toEqual({ status: "connected" });
  });
});
