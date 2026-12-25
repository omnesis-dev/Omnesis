// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCOPE_ADMIN } from "@omnesis/types";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { createToken } from "../data/repositories/TokenRepository.js";
import { MetricsRegistry } from "../metrics.js";
import { createServer } from "../server.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";

let directory: string;
let dbPath: string;
let db: ReturnType<typeof createFreshTestDatabase>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "omnesis-route-template-"));
  dbPath = join(directory, `${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
});

afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

test("metrics name each request by its route's pattern, never by its URL", async () => {
  const metrics = new MetricsRegistry();
  const app = createServer(db, dbPath, { metrics });
  const device = createDevice(db, { name: "fictional-cli", kind: "cli" });
  const headers = {
    Authorization: `Bearer ${createToken(db, device.id, [SCOPE_ADMIN]).token}`,
  };
  const labelOf = async (path: string, init?: RequestInit): Promise<string[]> => {
    const before = new Set(metrics.snapshot(60).routes.map((r) => r.route));
    await app.request(path, init);
    return metrics
      .snapshot(60)
      .routes.map((r) => r.route)
      .filter((route) => !before.has(route));
  };

  expect(await labelOf("/documents/doc-zq81x", { headers })).toEqual(["/documents/:id"]);
  // Registered before the portal's `/portal/*` catch-all, which matches too.
  expect(await labelOf("/portal/api/session")).toEqual(["/portal/api/session"]);
  // An `all()` route has no method of its own.
  expect(await labelOf("/mcp/", { headers })).toEqual(["/mcp/"]);
  expect(await labelOf("/no/such/route-zq81x", { headers })).toEqual(["/*"]);
});

test("a request refused by its route's guard keeps that route's pattern", async () => {
  const metrics = new MetricsRegistry();
  const app = createServer(db, dbPath, { metrics });

  expect((await app.request("/documents/doc-zq81x")).status).toBe(401);

  expect(metrics.snapshot(60).routes.map((r) => r.route)).toEqual(["/documents/:id"]);
});
