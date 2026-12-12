// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { adoptDesktopAppDevice, desktopAppDeviceName } from "./app-device.js";
import { desktopProfile } from "./environment.js";
import { DesktopGatewayRefusal } from "./gateway-access.js";

const BOOTSTRAP = "00000000-0000-4000-8000-0000000000b0";
const APP = "00000000-0000-4000-8000-0000000000a0";
const COLLECTOR = "00000000-0000-4000-8000-0000000000c0";

interface Device {
  id: string;
  name: string;
  kind: string;
}

/** A small in-memory gateway: devices, which device each token belongs to, and the token file. */
function gateway(
  options: {
    devices?: Device[];
    token?: string;
    tokens?: Record<string, string>;
    failSave?: boolean;
    refuseForget?: boolean;
  } = {},
) {
  const profile = desktopProfile("/tmp/fictional-desktop-app-device");
  const devices: Device[] = options.devices ?? [
    { id: BOOTSTRAP, name: "bootstrap", kind: "cli" },
    { id: COLLECTOR, name: "maya-macbook-air-collector", kind: "collector" },
  ];
  const tokens = new Map<string, string>([
    ["bootstrap-token", BOOTSTRAP],
    ...Object.entries(options.tokens ?? {}),
  ]);
  let file = options.token ?? "bootstrap-token";
  let minted = 0;
  const calls: string[] = [];
  const request = vi.fn(
    async (
      _profile: unknown,
      path: string,
      init: { method?: string; body?: unknown } = {},
    ): Promise<unknown> => {
      const method = init.method ?? "GET";
      calls.push(`${method} ${path}`);
      const caller = tokens.get(file);
      if (!caller || !devices.some((device) => device.id === caller))
        throw new DesktopGatewayRefusal(method, path, 401, "UNAUTHORIZED");
      if (path === "/whoami") {
        const device = devices.find((entry) => entry.id === caller)!;
        return {
          tokenId: "fictional",
          deviceId: device.id,
          deviceName: device.name,
          scopes: ["admin", "read", "write:*"],
        };
      }
      if (path === "/admin/devices" && method === "GET") return { items: devices };
      if (path === "/admin/devices" && method === "POST") {
        const body = init.body as { name: string; kind: string; scopes: string[] };
        if (devices.some((device) => device.name === body.name))
          throw new DesktopGatewayRefusal(method, path, 409, "DEVICE_NAME_TAKEN");
        const id = minted === 0 ? APP : `00000000-0000-4000-8000-0000000000a${minted}`;
        minted += 1;
        devices.push({ id, name: body.name, kind: body.kind });
        const token = `app-token-${minted}`;
        tokens.set(token, id);
        return { device: { id }, token, scopes: body.scopes, tokenId: "fictional" };
      }
      const forget = /^\/admin\/devices\/([^/?]+)\?forget=true$/u.exec(path);
      if (forget && method === "DELETE") {
        if (options.refuseForget && decodeURIComponent(forget[1]!) === BOOTSTRAP)
          throw new DesktopGatewayRefusal(method, path, 409, "DEVICE_STILL_HOSTS_SOURCES");
        const index = devices.findIndex((device) => device.id === decodeURIComponent(forget[1]!));
        devices.splice(index, 1);
        return { ok: true, forgotten: true };
      }
      const rename = /^\/admin\/devices\/([^/?]+)$/u.exec(path);
      if (rename && method === "PATCH") {
        const name = (init.body as { name: string }).name;
        if (devices.some((device) => device.name === name))
          throw new DesktopGatewayRefusal(method, path, 409, "DEVICE_NAME_TAKEN");
        devices.find((device) => device.id === decodeURIComponent(rename[1]!))!.name = name;
        return { ok: true };
      }
      throw new Error(`Unexpected ${method} ${path}`);
    },
  );
  const saveToken = vi.fn(async (path: string, token: string) => {
    expect(path).toBe(join(profile.configDir, "token"));
    if (options.failSave) throw new Error("fictional keychain refusal");
    file = token;
  });
  // The install lease: one pass at a time, in the order they asked.
  let lease = Promise.resolve();
  const publish = async <T>(_profile: unknown, _signal: unknown, work: () => Promise<T>) => {
    const turn = lease.then(work);
    lease = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  };
  const deps = {
    request: request as never,
    readToken: (async () => file) as never,
    saveToken: saveToken as never,
    publish: publish as never,
    name: () => "Maya's MacBook Air",
    defaultCollectorName: () => "maya-macbook-air-collector",
  };
  const adopt = (collector: string | null = COLLECTOR) =>
    adoptDesktopAppDevice(profile, collector ?? undefined, new AbortController().signal, deps);
  const replaceFile = (token: string) => {
    file = token;
  };
  return { adopt, devices, calls, saveToken, file: () => file, request, replaceFile, tokens };
}

test("the app takes a device of its own and the first-start credential is forgotten", async () => {
  const g = gateway();
  expect(await g.adopt()).toEqual({ deviceId: APP, settled: true });
  expect(g.file()).toBe("app-token-1");
  expect(g.devices.map((device) => [device.name, device.kind])).toEqual([
    ["Maya's MacBook Air", "collector"],
    [desktopAppDeviceName("Maya's MacBook Air"), "cli"],
  ]);
  expect(g.calls).toContain(`DELETE /admin/devices/${BOOTSTRAP}?forget=true`);
});

test("once adopted, a later call changes nothing", async () => {
  const g = gateway();
  await g.adopt();
  g.calls.length = 0;
  expect(await g.adopt()).toEqual({ deviceId: APP, settled: true });
  expect(g.calls).toEqual(["GET /whoami", "GET /admin/devices"]);
  expect(g.saveToken).toHaveBeenCalledTimes(1);
});

test("a token that could not be saved leaves the bootstrap credential working and the next call finishes", async () => {
  const failing = gateway({ failSave: true });
  await expect(failing.adopt()).rejects.toThrow("fictional keychain refusal");
  expect(failing.file()).toBe("bootstrap-token");
  expect(failing.devices.some((device) => device.id === BOOTSTRAP)).toBe(true);

  // The half-made device from the failed attempt is replaced, not duplicated.
  const g = gateway({
    devices: [
      { id: BOOTSTRAP, name: "bootstrap", kind: "cli" },
      {
        id: "00000000-0000-4000-8000-0000000000d0",
        name: desktopAppDeviceName("Maya's MacBook Air"),
        kind: "cli",
      },
    ],
  });
  expect((await g.adopt()).deviceId).toBe(APP);
  expect(g.devices.filter((device) => device.kind === "cli").map((device) => device.id)).toEqual([
    APP,
  ]);
});

test("a bootstrap device left behind by an interrupted adoption is forgotten on the next call", async () => {
  const g = gateway({
    devices: [
      { id: BOOTSTRAP, name: "bootstrap", kind: "cli" },
      { id: APP, name: desktopAppDeviceName("Maya's MacBook Air"), kind: "cli" },
      { id: COLLECTOR, name: "Maya's MacBook Air", kind: "collector" },
    ],
    token: "saved-app-token",
    tokens: { "saved-app-token": APP },
  });
  expect((await g.adopt()).deviceId).toBe(APP);
  expect(g.saveToken).not.toHaveBeenCalled();
  expect(g.devices.map((device) => device.id)).toEqual([APP, COLLECTOR]);
  expect(g.calls.some((call) => call.startsWith("POST") || call.startsWith("PATCH"))).toBe(false);
});

test("a collector name the person chose is kept, and a taken name leaves the collector as it was", async () => {
  const chosen = gateway({
    devices: [
      { id: BOOTSTRAP, name: "bootstrap", kind: "cli" },
      { id: COLLECTOR, name: "Living room Mac", kind: "collector" },
    ],
  });
  await chosen.adopt();
  expect(chosen.devices.find((device) => device.id === COLLECTOR)!.name).toBe("Living room Mac");
  expect(chosen.calls.some((call) => call.startsWith("PATCH"))).toBe(false);

  const taken = gateway({
    devices: [
      { id: BOOTSTRAP, name: "bootstrap", kind: "cli" },
      { id: COLLECTOR, name: "maya-macbook-air-collector", kind: "collector" },
      { id: "00000000-0000-4000-8000-0000000000e0", name: "Maya's MacBook Air", kind: "ios" },
    ],
  });
  expect((await taken.adopt()).deviceId).toBe(APP);
  expect(taken.devices.find((device) => device.id === COLLECTOR)!.name).toBe(
    "maya-macbook-air-collector",
  );
});

test("two passes at once leave one app device whose token the file holds", async () => {
  const g = gateway();
  const [first, second] = await Promise.all([g.adopt(), g.adopt()]);
  expect(first).toEqual({ deviceId: APP, settled: true });
  expect(second).toEqual({ deviceId: APP, settled: true });
  expect(g.saveToken).toHaveBeenCalledTimes(1);
  expect(g.tokens.get(g.file())).toBe(APP);
  expect(g.devices.filter((device) => device.kind === "cli").map((device) => device.id)).toEqual([
    APP,
  ]);
  expect(await g.adopt()).toEqual({ deviceId: APP, settled: true });
});

test("a credential replaced during a pass is kept and the device made for it is forgotten", async () => {
  const g = gateway({ tokens: { "other-token": BOOTSTRAP } });
  g.request.mockImplementationOnce(async () => {
    // The pass reads bootstrap, then someone else swaps the file before it saves.
    g.replaceFile("other-token");
    return {
      tokenId: "fictional",
      deviceId: BOOTSTRAP,
      deviceName: "bootstrap",
      scopes: ["admin", "read", "write:*"],
    };
  });
  expect(await g.adopt()).toEqual({ settled: false });
  expect(g.saveToken).not.toHaveBeenCalled();
  expect(g.file()).toBe("other-token");
  expect(g.devices.some((device) => device.id === APP)).toBe(false);
});

test("the first-start credential stays until this Mac's collector has paired", async () => {
  const g = gateway();
  expect(await g.adopt(null)).toEqual({ deviceId: APP, settled: false });
  expect(g.file()).toBe("app-token-1");
  expect(g.devices.some((device) => device.id === BOOTSTRAP)).toBe(true);
  expect(g.calls.some((call) => call.startsWith("DELETE") || call.startsWith("PATCH"))).toBe(false);
  expect(await g.adopt()).toEqual({ deviceId: APP, settled: true });
  expect(g.devices.some((device) => device.id === BOOTSTRAP)).toBe(false);
  expect(g.devices.find((device) => device.id === COLLECTOR)!.name).toBe("Maya's MacBook Air");
});

test("a refused retirement keeps the app's own device working and is left for a later pass", async () => {
  const g = gateway({ refuseForget: true });
  expect(await g.adopt()).toEqual({ deviceId: APP, settled: false });
  expect(g.file()).toBe("app-token-1");
  expect(g.devices.some((device) => device.id === BOOTSTRAP)).toBe(true);
  expect(g.devices.find((device) => device.id === COLLECTOR)!.name).toBe("Maya's MacBook Air");
});
