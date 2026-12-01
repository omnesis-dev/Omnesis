// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test, expect, vi, beforeEach } from "vitest";

// Stub the baileys module so we can spy on the `makeWASocket` options the
// production socket factory builds — without opening a real WhatsApp connection.
// `vi.hoisted` so the spy exists when the hoisted `vi.mock` factory runs.
const { makeWASocketSpy, fetchLatestWaWebVersionMock } = vi.hoisted(() => ({
  makeWASocketSpy: vi.fn((_opts?: Record<string, unknown>) => ({
    ev: { on: vi.fn() },
    end: vi.fn(),
  })),
  fetchLatestWaWebVersionMock: vi.fn(async () => ({ version: [2, 3000, 2], isLatest: true })),
}));

vi.mock("@whiskeysockets/baileys", () => ({
  default: makeWASocketSpy,
  BufferJSON: {
    replacer: (_key: string, value: unknown) => value,
    reviver: (_key: string, value: unknown) => value,
  },
  initAuthCreds: vi.fn(() => ({ me: { id: "self" } })),
  proto: {
    Message: {
      AppStateSyncKeyData: { fromObject: vi.fn((value: unknown) => value) },
    },
  },
  fetchLatestBaileysVersion: vi.fn(async () => ({ version: [2, 3000, 1], isLatest: true })),
  fetchLatestWaWebVersion: fetchLatestWaWebVersionMock,
  DEFAULT_CONNECTION_CONFIG: { version: [2, 3000, 0] },
  makeCacheableSignalKeyStore: vi.fn((keys: unknown) => keys),
  downloadMediaMessage: vi.fn(),
  Browsers: { macOS: vi.fn(() => ["Mac OS", "Desktop", "1.0"]) },
  ALL_WA_PATCH_NAMES: [],
  DisconnectReason: { loggedOut: 401, connectionClosed: 428 },
}));

import { WhatsAppProvider } from "./provider.js";

function newProvider(): WhatsAppProvider {
  const dir = mkdtempSync(join(tmpdir(), "wa-hist-"));
  return new WhatsAppProvider("+15550100001", dir);
}

/**
 * Build the production socket factory and invoke its `createSocket`, returning
 * the options handed to `makeWASocket`.
 */
async function capturedSocketOptions(provider: WhatsAppProvider): Promise<Record<string, unknown>> {
  const factory = (
    provider as unknown as {
      createDefaultSocketFactory: () => { createSocket: () => Promise<unknown> };
    }
  ).createDefaultSocketFactory();
  await factory.createSocket();
  const lastCall = makeWASocketSpy.mock.calls.at(-1);
  return (lastCall?.[0] ?? {}) as Record<string, unknown>;
}

describe("WhatsApp syncFullHistory gating", () => {
  beforeEach(() => {
    makeWASocketSpy.mockClear();
  });

  test("requests full history when the store has not completed a history sync", async () => {
    const provider = newProvider();
    // Fresh store → historySyncComplete is false.
    expect(provider.getStore().historySyncComplete).toBe(false);

    const opts = await capturedSocketOptions(provider);
    expect(opts.syncFullHistory).toBe(true);
  });

  test("does NOT request full history once the store reports a completed sync", async () => {
    const provider = newProvider();
    // An already-synced companion. Re-requesting full history here is what makes
    // WhatsApp terminate the handshake with statusCode 428, stranding the source.
    provider.getStore().setHistorySyncState("complete");
    expect(provider.getStore().historySyncComplete).toBe(true);

    const opts = await capturedSocketOptions(provider);
    expect(opts.syncFullHistory).toBe(false);
  });
});

describe("WhatsApp Web version advertised by the production socket factory", () => {
  beforeEach(() => {
    makeWASocketSpy.mockClear();
    fetchLatestWaWebVersionMock.mockClear();
  });

  test("advertises the revision web.whatsapp.com serves, not Baileys' published one", async () => {
    const provider = newProvider();
    const opts = await capturedSocketOptions(provider);
    expect(opts.version).toEqual([2, 3000, 2]);
    expect(fetchLatestWaWebVersionMock).toHaveBeenCalledTimes(1);
  });

  test("falls back to Baileys' published version when the live lookup fails", async () => {
    fetchLatestWaWebVersionMock.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    const provider = newProvider();
    const opts = await capturedSocketOptions(provider);
    expect(opts.version).toEqual([2, 3000, 1]);
  });
});
