// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer } from "node:http";
import { join } from "node:path";
import { expect, test as vitestTest, vi } from "vitest";
import { GatewayRequestRefused } from "@omnesis/cloud-relay";
import { desktopRuntimeHost } from "../test-fixtures/desktop-platform.js";
import { desktopProfile } from "./environment.js";
import { desktopCoordinatorDefaults } from "./coordinator-runtime.js";
import {
  desktopInteractiveGrantRejected,
  repairDesktopInteractivePair,
} from "./interactive-repair.js";
import type { DesktopPairing } from "./enrollment.js";

// Desktop runtime suite: reported as skipped outside DESKTOP_RUNTIME_PLATFORMS.
const test = vitestTest.runIf(desktopRuntimeHost);

type Operations = Parameters<typeof repairDesktopInteractivePair>[3];
const old: DesktopPairing = {
  kind: "cli",
  gatewayUrl: "https://library.example.test",
  gatewayCertificate: "invented-certificate",
  gatewayFingerprint: "a".repeat(64),
  tlsSpkiFingerprint: "b".repeat(64),
  deviceId: "00000000-0000-4000-8000-000000000001",
  token: "invented-old-token",
  scopes: ["admin", "read"],
};
function fixture(previous: DesktopPairing = old) {
  const profile = desktopProfile("/tmp/fictional-interactive-repair");
  const controller = new AbortController();
  let pair = structuredClone(previous),
    token = previous.token;
  const approved = { ...previous, token: "invented-approved-token" };
  const deps = {
    name: () => "fictional-mac",
    publish: async (_profile, signal, work) => {
      signal.throwIfAborted();
      return work();
    },
    enroll: vi.fn<Operations["enroll"]>(async () => approved),
    readPair: vi.fn<Operations["readPair"]>(async () => pair),
    readToken: vi.fn<Operations["readToken"]>(async (path) =>
      path.endsWith("/cli.key") ? "invented-retained-key" : token,
    ),
    savePair: vi.fn<Operations["savePair"]>(async (_path, value) => {
      pair = value;
    }),
    saveToken: vi.fn<Operations["saveToken"]>(async (_path, value) => {
      token = value;
      return { encrypted: true };
    }),
  } satisfies Operations;
  const run = () =>
    repairDesktopInteractivePair(
      profile,
      previous,
      {
        relayUrl: "https://relay.example.test",
        signal: controller.signal,
        ui: {
          openBrowser: async () => {},
          connectCode: () => {},
          chooseGateway: async () => {
            throw new Error("No home choice during repair");
          },
          compareCode: async () => true,
        },
      },
      deps,
    );
  return {
    profile,
    controller,
    deps,
    run,
    approved,
    value: () => ({ pair, token }),
    replace: (value: DesktopPairing) => {
      pair = value;
      token = value.token;
    },
  };
}

test("only typed verified 401 evidence, including its preserved adaptive cause, offers repair", () => {
  expect(desktopInteractiveGrantRejected(new GatewayRequestRefused(401))).toBe(true);
  expect(
    desktopInteractiveGrantRejected(
      new Error("Fixed transport refusal", { cause: new GatewayRequestRefused(401) }),
    ),
  ).toBe(true);
  for (const error of [
    new GatewayRequestRefused(403),
    new GatewayRequestRefused(502),
    Object.assign(new Error("untrusted status"), { status: 401 }),
    { status: 401 },
    new Error("401 Repair pairing"),
    new DOMException("Cancelled", "AbortError"),
    new Error("TLS identity refused"),
    Object.assign(new Error("Offline"), { code: "ECONNREFUSED" }),
  ])
    expect(desktopInteractiveGrantRejected(error)).toBe(false);
});

test("the real HTTP verification seam classifies401 but not other refusal statuses", async () => {
  let status = 401;
  const server = createServer((_request, response) => {
    response.writeHead(status);
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No fixture address");
    for (status of [401, 403, 502]) {
      let refused: unknown;
      try {
        await desktopCoordinatorDefaults.verifyTransport(
          { url: `http://127.0.0.1:${address.port}`, close: async () => {} },
          old,
          new AbortController().signal,
        );
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(Error);
      expect(desktopInteractiveGrantRejected(refused)).toBe(status === 401);
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test.each([
  { answers: [502, 200], accepted: true },
  { answers: [503, 503, 200], accepted: false },
  { answers: [403, 200], accepted: false },
  { answers: [502, 401, 200], accepted: false },
])(
  "the connection check asks once more only when the library was not reached: $answers",
  async (c) => {
    let asked = 0;
    const server = createServer((_request, response) => {
      response.writeHead(c.answers[asked++]!);
      response.end(JSON.stringify({ deviceId: old.deviceId }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No fixture address");
      const check = desktopCoordinatorDefaults.verifyTransport(
        { url: `http://127.0.0.1:${address.port}`, close: async () => {} },
        old,
        new AbortController().signal,
      );
      if (c.accepted) await check;
      else await expect(check).rejects.toThrow();
      expect(asked).toBe(c.answers[0] === 403 ? 1 : 2);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

test("approved repair pins the saved home and interactive key and publishes that role only", async () => {
  const f = fixture();
  await f.run();
  expect(f.deps.enroll).toHaveBeenCalledWith(
    expect.objectContaining({
      role: "interactive",
      expectedGateway: {
        gatewayUrl: old.gatewayUrl,
        gatewayFingerprint: old.gatewayFingerprint,
        tlsSpkiFingerprint: old.tlsSpkiFingerprint,
      },
      deviceKeyFile: join(f.profile.configDir, "cloud-relay", "cli.key"),
    }),
  );
  expect(f.deps.savePair).toHaveBeenCalledExactlyOnceWith(
    join(f.profile.configDir, "cloud-relay", "cli-device.json"),
    f.approved,
    expect.anything(),
  );
  expect(f.deps.saveToken).toHaveBeenCalledExactlyOnceWith(
    join(f.profile.configDir, "token"),
    f.approved.token,
    expect.anything(),
  );
  expect(f.value()).toEqual({ pair: f.approved, token: f.approved.token });
});

test.each(["cancelled", "declined"])(
  "%s approval retains the prior grant and never publishes",
  async (outcome) => {
    const f = fixture();
    const refusal = new Error("Owned approval did not finish");
    f.deps.enroll.mockImplementationOnce(async () => {
      if (outcome === "cancelled") f.controller.abort();
      throw refusal;
    });
    await expect(f.run()).rejects.toBe(refusal);
    expect(f.value()).toEqual({ pair: old, token: old.token });
    expect(f.deps.savePair).not.toHaveBeenCalled();
    expect(f.deps.saveToken).not.toHaveBeenCalled();
  },
);

test("a superseding saved grant or home cannot be overwritten by a late approval", async () => {
  for (const replacement of [
    { ...old, token: "invented-newer-token" },
    { ...old, gatewayUrl: "https://other.example.test" },
  ]) {
    const f = fixture();
    f.deps.enroll.mockImplementationOnce(async () => {
      f.replace(replacement);
      return f.approved;
    });
    await expect(f.run()).rejects.toThrow("saved connection changed");
    expect(f.value()).toEqual({ pair: replacement, token: replacement.token });
    expect(f.deps.savePair).not.toHaveBeenCalled();
    expect(f.deps.saveToken).not.toHaveBeenCalled();
  }
});

test("a credential change before sign-in refuses without requesting approval", async () => {
  const f = fixture();
  f.replace({ ...old, token: "invented-newer-token" });
  await expect(f.run()).rejects.toThrow("saved connection changed");
  expect(f.deps.enroll).not.toHaveBeenCalled();
});

test("an approved different home, row, TLS identity or insufficient grant is refused before publication", async () => {
  for (const replacement of [
    { ...old, gatewayUrl: "https://other.example.test" },
    { ...old, deviceId: "00000000-0000-4000-8000-000000000003" },
    { ...old, tlsSpkiFingerprint: "c".repeat(64) },
    { ...old, scopes: ["read"] },
  ]) {
    const f = fixture();
    f.deps.enroll.mockResolvedValueOnce(replacement);
    await expect(f.run()).rejects.toThrow("saved connection changed");
    expect(f.deps.savePair).not.toHaveBeenCalled();
    expect(f.deps.saveToken).not.toHaveBeenCalled();
  }
});

test("cancellation immediately after approval retains old authority; cancellation during commit finishes pair and token", async () => {
  const before = fixture();
  before.deps.enroll.mockImplementationOnce(async () => {
    before.controller.abort();
    return before.approved;
  });
  await expect(before.run()).rejects.toThrow();
  expect(before.value()).toEqual({ pair: old, token: old.token });
  expect(before.deps.savePair).not.toHaveBeenCalled();
  const during = fixture();
  const save = during.deps.savePair.getMockImplementation()!;
  during.deps.savePair.mockImplementationOnce(async (...args) => {
    await save(...args);
    during.controller.abort();
  });
  await during.run();
  expect(during.value()).toEqual({ pair: during.approved, token: during.approved.token });
});

test("a missing retained interactive key refuses before enrollment can create another", async () => {
  const f = fixture();
  f.deps.readToken.mockImplementation(async (path) =>
    path.endsWith("/cli.key") ? null : old.token,
  );
  await expect(f.run()).rejects.toThrow("saved connection changed");
  expect(f.deps.enroll).not.toHaveBeenCalled();
  expect(f.deps.savePair).not.toHaveBeenCalled();
});

test("routing hints may refresh without replacing the refused grant", async () => {
  const f = fixture();
  f.replace({ ...old, directCandidates: [] });
  await f.run();
  expect(f.value()).toEqual({ pair: f.approved, token: f.approved.token });
});

test("a legacy leaf-pinned grant may gain the approved same-leaf SPKI without losing its home", async () => {
  const { tlsSpkiFingerprint: _pin, ...legacy } = old;
  const f = fixture(legacy);
  f.deps.enroll.mockResolvedValueOnce({
    ...f.approved,
    tlsSpkiFingerprint: old.tlsSpkiFingerprint,
  });
  await f.run();
  expect(f.value().pair.tlsSpkiFingerprint).toBe(old.tlsSpkiFingerprint);
});
