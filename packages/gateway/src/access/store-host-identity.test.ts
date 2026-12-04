// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";

import { runSchemaSetup } from "../data/schema.js";
import {
  getHostIdentityBinding,
  releaseHostIdentityOfGoneConnection,
  setHostIdentityBinding,
} from "./store-host-identity.js";
import { createAccessLevel, defaultAuthorizationScope } from "./store.js";
import { authorizeInteractiveAccess } from "./test-utils.js";
import type { Db } from "../data/types.js";

let db: Db;
let connectionId: string;

beforeEach(() => {
  db = new Database(":memory:") as unknown as Db;
  db.pragma("foreign_keys = ON");
  runSchemaSetup(db);
  const level = createAccessLevel(db, {
    name: "Fictional reader",
    rules: [{ capability: "direct", sources: { mode: "all", sourceIds: [] } }],
    actorTokenId: "portal-token",
  });
  if (!level.ok) throw new Error(level.error);
  connectionId = authorizeInteractiveAccess(db, {
    selection: {
      kind: "new-connection",
      name: "Fictional agent host",
      level: { kind: "existing", levelId: level.value.id, expectedLevelRevision: 1 },
    },
    resource: "https://omnesis.example.org/mcp",
    scope: defaultAuthorizationScope(),
  }).principalId;
  const bound = setHostIdentityBinding(db, {
    connectionId,
    issuer: "https://agents.example.com",
    audience: "https://omnesis.example.org/mcp",
    actorTokenId: "portal-token",
  });
  if (!bound.ok) throw new Error(bound.error);
});

/** A second grant on the connection, copied from its first, expired long ago. */
function addExpiredGrant(): string {
  const id = randomUUID();
  const columns = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('access_grants')")
    .all()
    .map((column) => column.name)
    .filter((name) => name !== "id" && name !== "expires_at");
  db.prepare(
    `INSERT INTO access_grants (id, expires_at, ${columns.join(", ")})
     SELECT ?, 1, ${columns.join(", ")} FROM access_grants WHERE principal_id = ? LIMIT 1`,
  ).run(id, connectionId);
  return id;
}

describe("releasing a gone connection's host access", () => {
  it("keeps the binding while an expired grant of the connection is unrevoked", () => {
    const expired = addExpiredGrant();
    db.prepare("UPDATE access_grants SET revoked_at = 2 WHERE principal_id = ? AND id != ?").run(
      connectionId,
      expired,
    );
    releaseHostIdentityOfGoneConnection(db, connectionId, "portal-token", Date.now());
    expect(getHostIdentityBinding(db, connectionId)).not.toBeNull();

    db.prepare("UPDATE access_grants SET revoked_at = 3 WHERE id = ?").run(expired);
    releaseHostIdentityOfGoneConnection(db, connectionId, "portal-token", Date.now());
    expect(getHostIdentityBinding(db, connectionId)).toBeNull();
  });
});
