// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test } from "vitest";
import {
  AccountId,
  SCOPE_ADMIN,
  SCOPE_READ,
  SCOPE_WRITE_ALL,
  SourceType,
  type DeviceKind,
  type Scope,
} from "@omnesis/types";
import { createDatabase } from "../../db.js";
import { createDevice, revokeDevice } from "../../data/repositories/DeviceRepository.js";
import { listSourceFrontiers } from "../../data/repositories/SourceFrontierRepository.js";
import { addSourceMember, createSource } from "../../data/repositories/SourceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { createServer } from "../../server.js";
import { SyncStatusRegistry } from "../../sync-status.js";

let db: ReturnType<typeof createDatabase>;
let app: ReturnType<typeof createServer>;
beforeEach(() => {
  db = createDatabase(":memory:");
  app = createServer(db, undefined, { syncStatus: new SyncStatusRegistry() });
});
afterEach(() => db.close());

let made = 0;
function client(kind: DeviceKind, scopes: Scope[], capabilities: object = {}) {
  const device = createDevice(db, {
    name: `Example ${kind} ${++made}`,
    kind,
    capabilities: capabilities as never,
  });
  const { token } = createToken(db, device.id, scopes);
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as never };
  };
  return { id: device.id, call };
}

const phoneClient = () =>
  client("ios", [SCOPE_WRITE_ALL], { multiDeviceModes: { steps: "partitioned" } });

const source = (type: string, deviceId: never, multiDeviceMode?: "partitioned") =>
  createSource(db, {
    type: SourceType(type),
    accountId: AccountId("local"),
    deviceId,
    multiDeviceMode,
  }).id;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function page(sourceId: string, extra: object) {
  return {
    providerId: "example",
    sourceId,
    documents: [],
    cursor: { position: 1 },
    hasMore: false,
    ...extra,
  };
}

async function statusOf(admin: ReturnType<typeof client>, sourceId: string) {
  const path = `/admin/sync/status/${encodeURIComponent(sourceId)}`;
  return (await admin.call("GET", path)).body as {
    state: string;
    currency?: Record<string, unknown>;
    notices?: Array<{ kind: string }>;
    members?: Array<{ deviceId: string; notices?: Array<{ kind: string }> }>;
  };
}

test("a page's report is stored with the page and served as the source's date", async () => {
  const laptop = client("collector", [SCOPE_WRITE_ALL], {
    sourceFrontiers: { mail: { vouches: true } },
  });
  const admin = client("cli", [SCOPE_ADMIN]);
  const id = source("mail", laptop.id as never);
  const started = ago(3);
  const stored = await laptop.call(
    "POST",
    "/documents/with-cursor",
    page(id, {
      frontier: { readStartedAt: started, sentAt: ago(0), vouchedThrough: started },
    }),
  );
  expect(stored.status).toBe(200);
  expect((await statusOf(admin, id)).currency).toMatchObject({
    standard: "vouched",
    checkedThrough: started,
    vouchedThrough: started,
  });
});

test("a collector that knows nothing of reports works as it did", async () => {
  const laptop = client("collector", [SCOPE_WRITE_ALL]);
  const admin = client("cli", [SCOPE_ADMIN]);
  const id = source("mail", laptop.id as never);
  expect((await laptop.call("POST", "/documents/with-cursor", page(id, {}))).status).toBe(200);
  expect(listSourceFrontiers(db)).toEqual([]);
  const status = await statusOf(admin, id);
  expect(status.currency).toEqual({ standard: "clock" });
  expect(status.notices ?? []).toEqual([]);
});

test("a phone reports beside its pages, and a backlog holds the date back", async () => {
  const phone = phoneClient();
  const id = source("steps", phone.id as never, "partitioned");
  const report = (minutes: number, queued?: object) =>
    phone.call("POST", `/sync-state/${encodeURIComponent(id)}/frontier`, {
      readStartedAt: ago(minutes),
      sentAt: ago(0),
      ...(queued ? { queued } : {}),
    });
  expect(await report(30)).toEqual({ status: 200, body: { ok: true } });
  const first = listSourceFrontiers(db, id)[0]!.checkedThrough;
  await report(1, { count: 4, oldestAt: ago(20) });
  expect(listSourceFrontiers(db, id)[0]).toMatchObject({ checkedThrough: first, queuedCount: 4 });
});

test("reports are refused without the right to write the source, and for unknown ones", async () => {
  const phone = phoneClient();
  const id = source("steps", phone.id as never, "partitioned");
  const report = { readStartedAt: ago(1), sentAt: ago(0) };
  const path = `/sync-state/${encodeURIComponent(id)}/frontier`;
  expect((await client("cli", [SCOPE_READ]).call("POST", path, report)).status).toBe(403);
  const other = client("browser", ["write:web" as Scope]);
  expect((await other.call("POST", path, report)).status).toBe(403);
  expect((await phone.call("POST", path, { readStartedAt: "yesterday" })).status).toBe(400);
  expect(await phone.call("POST", "/sync-state/unknown%3Alocal/frontier", report)).toEqual({
    status: 200,
    body: { ok: false },
  });
  expect(listSourceFrontiers(db)).toEqual([]);
});

test("the owner decides whether a device is waited for", async () => {
  const admin = client("cli", [SCOPE_ADMIN]);
  const [a, b] = [phoneClient(), phoneClient()];
  const id = source("steps", a.id as never, "partitioned");
  addSourceMember(db, id, b.id, Date.now());
  const path = `/sync-state/${encodeURIComponent(id)}/frontier`;
  for (const phone of [a, b]) {
    await phone.call("POST", path, { readStartedAt: ago(1), sentAt: ago(0) });
  }
  db.prepare("UPDATE source_frontiers SET reported_at = ? WHERE device_id = ?").run(
    Date.now() - 15 * 86_400_000,
    b.id,
  );
  const kinds = async () => {
    const status = await statusOf(admin, id);
    return status.members
      ?.find((member) => member.deviceId === b.id)
      ?.notices?.map((notice) => notice.kind);
  };
  expect(await kinds()).toEqual(["quiet-device"]);
  const decide = (decision: string, who = admin) =>
    who.call("POST", `/admin/sources/${encodeURIComponent(id)}/devices/${b.id}/waiting`, {
      decision,
    });
  expect((await decide("stop-waiting", a)).status).toBe(403);
  expect((await decide("maybe")).status).toBe(400);
  expect((await decide("stop-waiting")).status).toBe(200);
  expect(await kinds()).toEqual(["set-aside"]);
  expect((await decide("keep-waiting")).status).toBe(200);
  expect((await kinds()) ?? []).not.toContain("set-aside");
  expect((await kinds()) ?? []).not.toContain("quiet-device");
});

test("a source whose only device was unpaired no longer reads as synced", async () => {
  const laptop = client("collector", [SCOPE_WRITE_ALL], {
    sourceFrontiers: { mail: { vouches: true } },
  });
  const admin = client("cli", [SCOPE_ADMIN]);
  const id = source("mail", laptop.id as never);
  await laptop.call(
    "POST",
    "/documents/with-cursor",
    page(id, { frontier: { readStartedAt: ago(1), sentAt: ago(0), vouchedThrough: ago(1) } }),
  );
  expect((await statusOf(admin, id)).state).toBe("synced");
  revokeDevice(db, laptop.id);
  expect((await statusOf(admin, id)).state).not.toBe("synced");
});

test("clients can tell that reports are understood", async () => {
  const response = await app.request("/health");
  expect(((await response.json()) as never as Record<string, object>).capabilities).toMatchObject({
    sourceFrontiers: { min: 1, max: 1 },
  });
});

test("only a device that brings the source's data may say how current it is", async () => {
  const laptop = client("collector", [SCOPE_WRITE_ALL]);
  const mail = source("mail", laptop.id as never);
  const first = client("browser", ["write:web" as Scope]);
  const web = source("web", first.id as never);
  const report = { readStartedAt: ago(1), sentAt: ago(0) };
  const send = async (from: ReturnType<typeof client>, id: string) =>
    (await from.call("POST", `/sync-state/${encodeURIComponent(id)}/frontier`, report)).status;
  expect(await send(laptop, mail)).toBe(200);
  expect(await send(client("collector", [SCOPE_WRITE_ALL]), mail)).toBe(403);
  expect(await send(client("cli", [SCOPE_WRITE_ALL]), mail)).toBe(403);
  expect(await send(client("ios", [SCOPE_WRITE_ALL]), mail)).toBe(403);
  // Every browser pushes its own pages into the one source.
  expect(await send(first, web)).toBe(200);
  expect(await send(client("browser", ["write:web" as Scope]), web)).toBe(200);
});

test("a list published in the middle of a walk does not spoil the walk's date", async () => {
  const laptop = client("collector", [SCOPE_WRITE_ALL], {
    sourceFrontiers: { mail: { vouches: true } },
  });
  const id = source("mail", laptop.id as never);
  const started = ago(3);
  const frontier = { readStartedAt: started, sentAt: ago(0) };
  const send = async (extra: object) =>
    expect((await laptop.call("POST", "/documents/with-cursor", page(id, extra))).status).toBe(200);
  await send({ hasMore: true, frontier });
  await send({
    hasMore: true,
    filterLists: [{ field: "folder", digest: "a".repeat(64), part: 0, final: true, items: [] }],
  });
  await send({ frontier: { ...frontier, vouchedThrough: started } });
  expect(listSourceFrontiers(db, id)[0]).toMatchObject({
    checkedThrough: Date.parse(started),
    vouchedThrough: Date.parse(started),
  });
});
