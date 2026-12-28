// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, onTestFinished, test } from "vitest";
import { SCOPE_READ, SourceType, writeScope, type DeviceId, type Scope } from "@omnesis/types";
import { GATEWAY_PROOF_PATH } from "@omnesis/provider-web/gateway-proof";
import { createDevice, revokeDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { createServer } from "../../server.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import type Database from "better-sqlite3";

const CAPTURE = [writeScope(SourceType("web"))];
const NONCE = "0123456789abcdef".repeat(4);

let db: Database.Database;
let app: ReturnType<typeof createServer>;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-gateway-proof-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  db = createFreshTestDatabase(join(dir, "gateway.db"));
  onTestFinished(() => void db.close());
  app = createServer(db);
  onTestFinished(() => app.close());
});

function pair(
  kind: "browser" | "cli" = "browser",
  scopes: readonly Scope[] = CAPTURE,
  opts: { ttlMs?: number } = {},
) {
  const { id } = createDevice(db, { name: `invented-${randomUUID()}`, kind });
  return { id, token: createToken(db, id, scopes, null, opts).token };
}

const ask = (body: unknown) =>
  app.request(GATEWAY_PROOF_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** What a browser holding `token` expects. */
const expected = (deviceId: DeviceId, token: string, nonce = NONCE) =>
  createHmac("sha256", createHash("sha256").update(token).digest("hex"))
    .update(`omnesis-gateway-proof-v1\n${deviceId}\n${nonce}`)
    .digest("hex");

describe("POST /devices/gateway-proof", () => {
  test("answers a paired browser's question, without its token or the stored hash", async () => {
    const { id, token } = pair();
    const res = await ask({ deviceId: id, nonce: NONCE });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ proofs: [expected(id, token)] });
    expect(text).not.toContain(createHash("sha256").update(token).digest("hex"));
  });

  test("answers for capture tokens only", async () => {
    const { id, token } = pair();
    createToken(db, id, [SCOPE_READ]);
    const second = createToken(db, id, CAPTURE).token;
    const { proofs } = (await (await ask({ deviceId: id, nonce: NONCE })).json()) as {
      proofs: string[];
    };
    expect(proofs.sort()).toEqual([expected(id, token), expected(id, second)].sort());
  });

  test("refuses every device it would not trust in the same way", async () => {
    const revoked = pair();
    revokeDevice(db, revoked.id);
    const expired = pair("browser", CAPTURE, { ttlMs: 1 });
    db.prepare("UPDATE tokens SET expires_at = 1 WHERE device_id = ?").run(expired.id);
    const answers = await Promise.all(
      [randomUUID(), revoked.id, expired.id, pair("cli").id].map(async (deviceId) => {
        const res = await ask({ deviceId, nonce: NONCE });
        return [res.status, await res.text()];
      }),
    );
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(answers[0]![0]).toBe(404);
  });

  test("refuses a malformed question", async () => {
    const { id } = pair();
    for (const body of [
      {},
      { deviceId: id },
      { deviceId: id, nonce: "short" },
      { deviceId: "x", nonce: NONCE },
    ]) {
      expect((await ask(body)).status).toBe(400);
    }
  });

  test("answers one address only so often", async () => {
    const { id } = pair();
    const statuses = [];
    for (let i = 0; i < 61; i += 1)
      statuses.push((await ask({ deviceId: id, nonce: NONCE })).status);
    expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true);
    expect(statuses[60]).toBe(429);
  });
});
