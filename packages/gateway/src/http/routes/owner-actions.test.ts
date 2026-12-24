// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Who may take an owner decision with a device token, through the mounted
 * gateway: a phone the owner paired and nobody else. The body is empty on
 * purpose, so an admitted request stops at validation or a missing row and
 * only the guard answers 403.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Scope, type DeviceKind } from "@omnesis/types";
import { createDevice, revokeDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { createServer } from "../../server.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";

const ID = "00000000-0000-4000-8000-0000000000aa";
const OWNER_ACTIONS: Array<[string, string]> = [
  ["POST", "/admin/privacy/policies"],
  ["PATCH", `/admin/privacy/policies/${ID}`],
  ["DELETE", `/admin/privacy/policies/${ID}`],
  ["POST", `/admin/privacy/policies/${ID}/fork`],
  ["POST", `/admin/privacy/policies/${ID}/restore`],
  ["PUT", "/admin/privacy/policy"],
  ["POST", "/admin/access/levels"],
  ["PUT", `/admin/access/connections/${ID}/level`],
  ["PUT", `/admin/access/devices/${ID}/level`],
  ["POST", `/admin/access/connections/${ID}/host-agents`],
  ["POST", "/portal/api/access/revoke"],
  ["POST", "/admin/fleet/host-update"],
];

describe("owner decisions with a device token", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-owner-actions-"));
  const db = createFreshTestDatabase(join(dir, "gateway.db"));
  let app: ReturnType<typeof createServer>;

  beforeAll(() => {
    app = createServer(db, undefined, {});
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let paired = 0;
  function pair(kind: DeviceKind) {
    const device = createDevice(db, { kind, name: `Fixture ${kind} ${++paired}` });
    const { token } = createToken(db, device.id, [Scope("admin"), Scope("read")]);
    return { device, token };
  }
  async function attempt(token: string, method: string, path: string) {
    const res = await app.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(method === "DELETE" ? {} : { body: "{}" }),
    });
    return res.status;
  }

  test.each(["ios", "android"] as const)("a paired %s phone is admitted", async (kind) => {
    const { token } = pair(kind);
    for (const [method, path] of OWNER_ACTIONS) {
      expect([401, 403], `${method} ${path}`).not.toContain(await attempt(token, method, path));
    }
  });

  test.each(["cli", "collector", "portal", "browser"] as const)(
    "a %s token holding admin is refused",
    async (kind) => {
      const { token } = pair(kind);
      for (const [method, path] of OWNER_ACTIONS) {
        expect(await attempt(token, method, path), `${method} ${path}`).toBe(403);
      }
    },
  );

  test("a revoked phone is refused", async () => {
    const { device, token } = pair("ios");
    revokeDevice(db, device.id);
    for (const [method, path] of OWNER_ACTIONS) {
      expect([401, 403], `${method} ${path}`).toContain(await attempt(token, method, path));
    }
  });

  test("a phone cannot open a browser session for another browser", async () => {
    const { token } = pair("ios");
    expect(await attempt(token, "POST", "/portal/api/handoff")).toBe(403);
  });
});
