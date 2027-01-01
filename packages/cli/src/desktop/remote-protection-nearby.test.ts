// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
import { ManagedDesktopNearbyCleanupError } from "@omnesis/core";
import { probeDesktopRemoteProtection, watchDesktopRemoteProtection } from "./remote-protection.js";
import type { DesktopProfile } from "./environment.js";
import type { DesktopNearbyProvider } from "./nearby-lookup.js";

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  nearby: {
    state: "ready" as const,
    snapshot: vi.fn(async () => [{ address: "192.0.2.7", port: 18601 }]),
    remaining: vi.fn(() => undefined),
    close: vi.fn(async () => {}),
    joinRetained: vi.fn(async () => {}),
  },
}));
vi.mock("@omnesis/cloud-relay", async (original) => ({
  ...(await original<typeof import("@omnesis/cloud-relay")>()),
  readPairedDeviceFile: async () => ({ kind: "collector", token: "fixture-token" }),
}));
vi.mock("@omnesis/core", async (original) => ({
  ...(await original<typeof import("@omnesis/core")>()),
  readSecretTextFile: async () => "fixture-token",
}));
vi.mock("@omnesis/cloud-relay/runtime", () => ({
  runRelayCommand: mocks.run,
  saveDirectCandidates: vi.fn(),
}));
vi.mock("./nearby-lookup.js", async (original) => ({
  ...(await original<typeof import("./nearby-lookup.js")>()),
  desktopTransportNearbyProvider: () => mocks.nearby,
}));

const profile: DesktopProfile = {
  configDir: "/tmp/omnesis-fixture-protection",
  instance: "desktop-0123456789abcdef",
  secretService: `dev.omnesis.desktop.${"a".repeat(64)}`,
} as DesktopProfile;

/** A library that answers only at an address found nearby, as one that moved without a relay does. */
function movedLibrary() {
  mocks.run.mockImplementation(
    async (
      _role: string,
      _env: unknown,
      { nearbyHints }: { nearbyHints?: Pick<DesktopNearbyProvider, "snapshot" | "close"> },
    ) => {
      const found = (await nearbyHints?.snapshot(new AbortController().signal)) as unknown[];
      return {
        url: found?.length ? "http://127.0.0.1:18607" : "http://127.0.0.1:18608",
        gatewayUrl: "https://library.example.test",
        close: async () => nearbyHints?.close(),
      };
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) =>
      url.port === "18607"
        ? new Response(JSON.stringify({ storageProtection: { version: 1, atRest: "encrypted" } }))
        : new Response("", { status: 502 }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("the check that lets collection start again finds a library that changed its address", async () => {
  movedLibrary();
  expect(await probeDesktopRemoteProtection(profile, new AbortController().signal)).toBe(
    "encrypted",
  );
  expect(mocks.nearby.close).toHaveBeenCalledOnce();
});

test("the watch over a running collector looks nearby too", async () => {
  movedLibrary();
  const stop = new AbortController();
  const watching = watchDesktopRemoteProtection(profile, stop.signal);
  await vi.waitFor(() => expect(mocks.nearby.snapshot).toHaveBeenCalledOnce());
  stop.abort();
  await expect(watching).rejects.toThrow();
  expect(mocks.nearby.close).toHaveBeenCalledOnce();
});

test("a check ends only once its unconfirmed query is over", async () => {
  movedLibrary();
  let over!: () => void;
  mocks.nearby.close.mockRejectedValueOnce(new ManagedDesktopNearbyCleanupError(undefined));
  mocks.nearby.joinRetained.mockReturnValueOnce(new Promise<void>((resolve) => (over = resolve)));
  let ended = false;
  const check = probeDesktopRemoteProtection(profile, new AbortController().signal).then(
    (value) => {
      ended = true;
      return value;
    },
  );
  await vi.waitFor(() => expect(mocks.nearby.joinRetained).toHaveBeenCalledOnce());
  expect(ended).toBe(false);
  over();
  expect(await check).toBe("encrypted");
});
