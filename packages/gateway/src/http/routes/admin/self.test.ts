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
import { SelfIdentityService } from "../../services/SelfIdentityService.js";
import { TaskExecutionError } from "../../../scheduler/types.js";
import { mountSelfRoutes } from "./self.js";
import type { ConfigMutationResult } from "../../../config-store.js";
import type { OmnesisConfig } from "@omnesis/config";
import type Database from "better-sqlite3";
import type { AdminRoutesDeps } from "./internals.js";
import type { AppEnv } from "../types.js";

type Db = Database.Database;

let tmpDir: string;
let db: Db;
let config: OmnesisConfig;

function buildApp(
  scopes: Scope[] = [SCOPE_ADMIN],
  overrides: { check?: () => ConfigMutationResult; electSelf?: () => Promise<never> } = {},
): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((error, c) => {
    if (error instanceof HttpError) return errorResponse(c, error);
    throw error;
  });
  app.use("*", async (c, next) => {
    c.set("auth", { authMethod: "bearer", deviceId: null, tokenId: null, scopes });
    await next();
  });
  const accept = (transform: (current: OmnesisConfig) => OmnesisConfig): ConfigMutationResult => ({
    ok: true,
    version: 1,
    config: transform(config),
    changedPaths: ["/self"],
  });
  const selfIdentity = new SelfIdentityService({
    db,
    // The real writer runs this op on the writer worker against the same database.
    writeGate: {
      electSelf: overrides.electSelf ?? (async (choice: SelfChoice) => electSelf(db, choice)),
    },
    config: {
      get: () => config,
      check: (transform) => overrides.check?.() ?? accept(transform),
      update: async (transform) => {
        config = transform(config);
        return { ok: true, version: 2, config, changedPaths: ["/self"] };
      },
    },
  });
  mountSelfRoutes(app, { selfIdentity } as unknown as AdminRoutesDeps);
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
  test("a chosen person becomes self at once and joins config.self", async () => {
    const res = await put(buildApp(), { personId: "maya" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      personId: "maya",
      self: { name: "Maya", emails: ["maya@example.com"], phones: [] },
    });
    expect(config.self).toEqual({
      name: "Maya",
      emails: ["maya@example.com", "old@example.com"],
      phones: [],
    });
    const self = db.prepare("SELECT id FROM people WHERE is_self = TRUE").all();
    expect(self).toEqual([{ id: "maya" }]);
  });

  test("identifiers the owner added by hand stay in config.self beside the elected person's", async () => {
    config = {
      self: {
        name: "Rowan",
        emails: ["Hand.Added@Example.org", "MAYA@example.com"],
        phones: ["+1 (555) 010-0123"],
      },
    } as unknown as OmnesisConfig;
    db.prepare(
      `INSERT INTO person_aliases (id, person_id, alias, alias_type, source_id, created_at)
       VALUES ('a2', 'maya', '+15550100456', 'phone', 'test', '2026-01-02')`,
    ).run();
    expect((await put(buildApp(), { personId: "maya" })).status).toBe(200);
    expect(config.self).toEqual({
      name: "Maya",
      emails: ["maya@example.com", "Hand.Added@Example.org"],
      phones: ["+15550100456", "+1 (555) 010-0123"],
    });
  });

  test("identifiers another person holds, such as the previous self's, leave config.self", async () => {
    db.prepare(
      `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
       VALUES ('jamie', 'Jamie', 'test', TRUE, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run();
    db.prepare(
      `INSERT INTO person_aliases (id, person_id, alias, alias_type, source_id, created_at)
       VALUES ('a3', 'jamie', 'jamie@example.org', 'email', 'config', '2026-01-01')`,
    ).run();
    config = {
      self: { name: "Jamie", emails: ["jamie@example.org", "kept@example.net"], phones: [] },
    } as unknown as OmnesisConfig;
    expect((await put(buildApp(), { personId: "maya" })).status).toBe(200);
    expect(config.self).toEqual({
      name: "Maya",
      emails: ["maya@example.com", "kept@example.net"],
      phones: [],
    });
    expect(db.prepare("SELECT id FROM people WHERE is_self = TRUE").all()).toEqual([
      { id: "maya" },
    ]);
  });

  test("the configured name stays when the elected person has no real name", async () => {
    db.prepare("UPDATE people SET canonical_name = 'maya@example.com' WHERE id = 'maya'").run();
    config = { self: { name: "Rowan", emails: [], phones: [] } } as unknown as OmnesisConfig;
    expect((await put(buildApp(), { personId: "maya" })).status).toBe(200);
    expect(config.self).toEqual({ name: "Rowan", emails: ["maya@example.com"], phones: [] });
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

  test("a config change that would be refused leaves the database as it was", async () => {
    const managed = {
      ok: false as const,
      errors: [{ path: "", message: "Managed by the example app — change it there." }],
      managed: {
        code: "MANAGED_SETTING" as const,
        by: "the example app",
        message: "Managed by the example app — change it there.",
      },
    };
    const res = await put(buildApp([SCOPE_ADMIN], { check: () => managed }), { personId: "maya" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "MANAGED_SETTING" });
    const invalid = await put(
      buildApp([SCOPE_ADMIN], {
        check: () => ({ ok: false, errors: [{ path: "/self", message: "Invalid" }] }),
      }),
      { email: "maya@example.com" },
    );
    expect(invalid.status).toBe(400);
    expect(db.prepare("SELECT id FROM people WHERE is_self = TRUE").all()).toEqual([]);
    expect(config.self).toEqual({ emails: ["old@example.com"], phones: [] });
  });

  test("a choice the writer finds names nothing is a 404, not a server error", async () => {
    const gone = new Error("No such person");
    gone.name = "SelfChoiceError";
    Object.defineProperty(gone, "code", { value: "not-found", enumerable: true });
    const app = buildApp([SCOPE_ADMIN], {
      electSelf: () => Promise.reject(new TaskExecutionError("people.electSelf", gone)),
    });
    const res = await put(app, { personId: "maya" });
    expect(res.status).toBe(404);
    expect(config.self).toEqual({ emails: ["old@example.com"], phones: [] });
  });
});
