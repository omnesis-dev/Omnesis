// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import * as core from "@omnesis/core";

// The default configuration directory, as a CLI or collector without OMNESIS_CONFIG_DIR resolves it.
const defaults = vi.hoisted(() => ({ dir: "" }));
vi.mock("@omnesis/core", async (original) => {
  const { mkdtempSync, realpathSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  defaults.dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-default-config-")));
  return {
    ...(await original<typeof import("@omnesis/core")>()),
    DEFAULT_CONFIG_DIR: defaults.dir,
  };
});
const { initializePairedDeviceTransport } = await import("./client-bootstrap.js");
const { runAccountDevicePairing } = await import("./google-commands.js");
const { pairedDeviceSecretOptions, readPairedDeviceFile } =
  await import("./paired-device-storage.js");

afterAll(() => rm(defaults.dir, { recursive: true, force: true }));

const result = {
  homeName: "Invented home",
  gatewayUrl: "https://g-7f3a.example-relay.test",
  gatewayFingerprint: "a".repeat(64),
  gatewayCertificate: "invented-certificate",
  token: "omn_invented_collector_token",
  kind: "collector" as const,
  deviceId: "00000000-0000-4000-8000-0000000000c1",
  scopes: ["read:all"],
};

test("a collector paired without OMNESIS_CONFIG_DIR reads its encrypted pairing back at startup", async () => {
  const scope = {
    configDir: defaults.dir,
    backend: "file" as const,
    service: core.OMNESIS_SECRET_SERVICE,
  };
  await core.ensureInstallRootKey(scope);
  // As a shell that never exported the configuration directory runs it.
  const env: NodeJS.ProcessEnv = {
    OMNESIS_CLOUD_RELAY_URL: "https://relay.example.test",
    OMNESIS_SECRET_STORE: "file",
    OMNESIS_CLOUD_RELAY_DEVICE_KIND: "collector",
  };
  await runAccountDevicePairing({ ...env }, { pair: vi.fn(async () => result) });
  const file = join(defaults.dir, "cloud-relay/collector-device.json");
  const raw = await readFile(file, "utf8");
  expect(core.isEncryptedSecretFile(raw)).toBe(true);
  // The name the account gives the gateway stays out of the file, so an older release can read
  // a pairing it did not encrypt.
  const stored = await readPairedDeviceFile(file, pairedDeviceSecretOptions(env));
  expect(stored).not.toHaveProperty("homeName");
  expect(stored.token).toBe(result.token);

  // Startup finds the file, then the transport reads it exactly as the relay client does.
  const start = vi.fn(async (child: NodeJS.ProcessEnv) => {
    const paired = await readPairedDeviceFile(
      child.OMNESIS_CLOUD_RELAY_DEVICE_FILE!,
      pairedDeviceSecretOptions(child),
    );
    expect(paired.deviceId).toBe(result.deviceId);
    return { url: "http://127.0.0.1:12345", gatewayUrl: paired.gatewayUrl, close: async () => {} };
  });
  const startup: NodeJS.ProcessEnv = { OMNESIS_SECRET_STORE: "file" };
  await initializePairedDeviceTransport(startup, { start, onExit: () => {} }, [], "collector");
  expect(start).toHaveBeenCalledOnce();
  expect(startup.OMNESIS_GATEWAY_URL).toBe(result.gatewayUrl);
});
