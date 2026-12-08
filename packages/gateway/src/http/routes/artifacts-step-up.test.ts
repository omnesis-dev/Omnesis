// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A readable export decrypts the whole library, so once the owner confirmed a passkey a device
// that joined on its own steps up before downloading one. A device paired by code does not.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EnrollmentChallenges, type GatewayEnrollment } from "@omnesis/cloud-relay";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { createServer } from "../../server.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { ExportService } from "../services/ExportService.js";
import type Database from "better-sqlite3";

let db: Database.Database;
let dir: string;
let path: string;
beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
  dir = mkdtempSync(join(tmpdir(), "omnesis-artifact-step-up-"));
  path = join(dir, "gateway.sqlite");
  db = createFreshTestDatabase(path);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function linkedServer() {
  const enrollment = {
    policy: () => "automatic",
    spkiFingerprint: () => "c".repeat(64),
    challenges: new EnrollmentChallenges(),
    verifyProof: async () => undefined,
    canTrust: async () => false,
    trustSignIn: async () => {},
    stepUpRequired: () => true,
    gatewayPasskey: () => ({ rpId: "relay.example.test", origin: "https://g-1.example.test" }),
  } satisfies GatewayEnrollment;
  const unused = () => Promise.reject(new Error("Unused management operation"));
  return createServer(db, path, {
    configDir: dir,
    exportService: new ExportService({
      configDir: dir,
      gatewayDbPath: path,
      analyticsExport: () => Promise.resolve([]),
    }),
    tlsFingerprintSha256: "a".repeat(64),
    cloudRelayManagement: {
      status: unused,
      configure: unused,
      enable: unused,
      disable: unused,
      reconnect: unused,
      renew: unused,
      accountModeActivated: () => true,
      accountPairingIdentity: () => ({
        identity: { verify: () => Promise.reject(new Error("unused")) },
        ownerAccountId: createHash("sha256").update("fictional-owner").digest("hex"),
        configurationKey: "fictional-account",
        enrollment,
      }),
    },
  });
}

function readable(server: ReturnType<typeof linkedServer>, token: string) {
  return server.request("/admin/artifacts/export:missing/readable-download", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ acknowledgeUnencryptedCopy: true }),
  });
}

test("a device that joined on its own steps up before a readable export", async () => {
  const server = linkedServer();
  const phone = createDevice(db, { name: "Fictional phone", kind: "ios" });
  db.prepare(
    "UPDATE devices SET enrollment_method = 'automatic', enrollment_sign_in = 'google', enrolled_at = ? WHERE id = ?",
  ).run(Date.now(), phone.id);
  const response = await readable(
    server,
    createToken(db, phone.id, [SCOPE_ADMIN, SCOPE_READ]).token,
  );
  expect(response.status).toBe(428);
  expect(await response.json()).toMatchObject({ code: "STEP_UP_REQUIRED" });
  await server.close();
});

test("a device paired by code reaches the export without a step-up", async () => {
  const server = linkedServer();
  const desktop = createDevice(db, { name: "Fictional desktop", kind: "cli" });
  const response = await readable(
    server,
    createToken(db, desktop.id, [SCOPE_ADMIN, SCOPE_READ]).token,
  );
  expect(response.status).not.toBe(428);
  await server.close();
});
