// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SCOPE_ADMIN, SCOPE_READ, type Scope } from "@omnesis/types";
import { createFreshTestDatabase } from "../../../testing/fresh-database.js";
import { electSelf, type SelfChoice } from "../../../domain/SelfIdentity.js";
import { HttpError, errorResponse } from "../../errors.js";
import { mountSelfRoutes } from "./self.js";
import type { OmnesisConfig } from "@omnesis/config";
import type Database from "better-sqlite3";
import type { AdminRoutesDeps } from "./internals.js";
import type { AppEnv } from "../types.js";

type Db = Database.Database;

let tmpDir: string;
let db: Db;
let config: OmnesisConfig;

function buildApp(scopes: Scope[] = [SCOPE_ADMIN]): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((error, c) => {
    if (error instanceof HttpError) return errorResponse(c, error);
    throw error;
  });
  app.use("*", async (c, next) => {
    c.set("auth", { authMethod: "bearer", deviceId: null, tokenId: null, scopes });
    await next();
  });
  const deps = {
    db,
    getConfig: () => config,
    updateConfig: async (transform: (current: OmnesisConfig) => OmnesisConfig) => {
      config = transform(config);
      return { ok: true, version: 2, config, changedPaths: ["/self"] };
    },
    // The real writer runs this op on the writer worker against the same database.
    writeGate: { electSelf: async (choice: SelfChoice) => electSelf(db, choice) },
  } as unknown as AdminRoutesDeps;
  mountSelfRoutes(app, deps);
  return app;
}

function put(app: Hono<AppEnv>, body: unknown) {
  return app.request("/admin/self", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "omnesis-self-route-test-"));
  db = createFreshTestDatabase(join(tmpDir, "test.db"));
  config = { self: { emails: ["old@example.com"], phones: [] } } as unknown as OmnesisConfig;
  db.prepare(
    `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
     VALUES ('maya', 'Maya', 'test', FALSE, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, source_id, created_at)
     VALUES ('a1', 'maya', 'maya@example.com', 'email', 'test', '2026-01-01')`,
  ).run();
});

afterEach(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("PUT /admin/self", () => {
  test("a chosen person becomes self at once and replaces config.self", async () => {
    const res = await put(buildApp(), { personId: "maya" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      personId: "maya",
      self: { name: "Maya", emails: ["maya@example.com"], phones: [] },
    });
    expect(config.self).toEqual({ name: "Maya", emails: ["maya@example.com"], phones: [] });
    const self = db.prepare("SELECT id FROM people WHERE is_self = TRUE").all();
    expect(self).toEqual([{ id: "maya" }]);
  });

  test("an address answers the suggestion the same way", async () => {
    const res = await put(buildApp(), { email: "maya@example.com" });
    expect(((await res.json()) as { personId: string }).personId).toBe("maya");
  });

  test("a choice that names nothing, or more than one thing, is refused and changes nothing", async () => {
    const app = buildApp();
    expect((await put(app, { personId: "missing" })).status).toBe(404);
    expect((await put(app, { email: "not-an-address" })).status).toBe(400);
    expect((await put(app, { phone: "abc" })).status).toBe(400);
    expect((await put(app, { email: "maya@example.com", personId: "maya" })).status).toBe(400);
    expect((await put(app, {})).status).toBe(400);
    expect(config.self).toEqual({ emails: ["old@example.com"], phones: [] });
    expect(db.prepare("SELECT id FROM people WHERE is_self = TRUE").all()).toEqual([]);
  });

  test("only an admin may say who the owner is", async () => {
    expect((await put(buildApp([SCOPE_READ]), { personId: "maya" })).status).toBe(403);
  });
});
