// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:https";
import { join } from "node:path";
import { expect } from "vitest";
import {
  devicePinnedJson,
  servedCertificate,
  type EnrollmentWorld,
} from "./account-enrollment-harness.js";
import { waitForCondition } from "./multi-collector-harness.js";
import type { DesktopRuntimeFixture } from "./desktop-runtime-fixture.js";

const address = "10.42.0.17";
const alias = "127.0.0.2";
const present = (home: DesktopRuntimeFixture) => join(home.root, "fixture-network");

/**
 * The disposable account container has only loopback. Give the managed gateway
 * one simulated interface and map its private bind to a second loopback IP. No
 * other server, HTTPS handler, account state or client authorization is replaced.
 */
export async function installDesktopLanFixture(home: DesktopRuntimeFixture) {
  await writeFile(present(home), "", { mode: 0o600 });
  await appendFile(
    join(home.root, "node-runtime/runtime-policy.mjs"),
    `
import fixtureOS from "node:os";
import fixtureNet from "node:net";
import { syncBuiltinESMExports } from "node:module";
if (observerRole === "gateway") {
  // Only the Darwin daemon supplies this launch flag. Runtime policy, the
  // ownership declaration and account linkage are checked by the real gateway.
  process.env.OMNESIS_DESKTOP_LAN = "1";
  const loopback = fixtureOS.networkInterfaces().lo;
  const listen = fixtureNet.Server.prototype.listen;
  fixtureOS.networkInterfaces = () => ({
    lo: loopback,
    en0: observerFs.existsSync(${JSON.stringify(present(home))}) ?
      [{ family: "IPv4", internal: false, address: "${address}", netmask: "255.255.255.0", cidr: "${address}/24" }] : [],
  });
  fixtureNet.Server.prototype.listen = function (options, ...args) {
    if (options?.host === "${address}") {
      options = { ...options, host: "${alias}" };
      this.prependListener("connection", socket => {
        if (socket.remoteAddress === "127.0.0.1")
          Object.defineProperty(socket, "remoteAddress", { value: "10.42.0.18" });
      });
    }
    return listen.call(this, options, ...args);
  };
  syncBuiltinESMExports();
}
`,
  );
}

async function direct(home: DesktopRuntimeFixture, hostname: string, ca: string, token?: string) {
  const { port } = JSON.parse(
    await readFile(join(home.profile.configDir, "runtime.json"), "utf8"),
  ) as { port: number };
  return new Promise<{ status: number | undefined; deviceId?: string; port: number }>(
    (resolve, reject) => {
      const req = request(
        {
          host: alias,
          port,
          servername: hostname,
          ca,
          agent: false,
          path: "/whoami",
          signal: AbortSignal.timeout(5_000),
          headers: { host: hostname, ...(token ? { authorization: `Bearer ${token}` } : {}) },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.on("error", reject);
          res.on("end", () => {
            try {
              resolve({
                port,
                status: res.statusCode,
                deviceId: res.statusCode === 200 ? JSON.parse(body).deviceId : undefined,
              });
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.on("error", reject);
      req.end();
    },
  );
}

export async function expectDesktopLanClosed(home: DesktopRuntimeFixture) {
  await expect(
    direct(home, "localhost", await readFile(join(home.profile.configDir, "tls/cert.pem"), "utf8")),
  ).rejects.toMatchObject({ code: "ECONNREFUSED" });
}

export async function exerciseDesktopLan(
  home: DesktopRuntimeFixture,
  world: EnrollmentWorld,
  hostname: string,
  ca: string,
) {
  const target = {
    publicOrigin: `https://${hostname}:${world.dataPort}`,
    certificate: (await servedCertificate(world, hostname, ca)).pem,
  };
  const { pairingCode } = (await home.request("/admin/devices/pair", {
    method: "POST",
    body: { kind: "android", name: "Fictional nearby phone" },
  })) as { pairingCode: string };
  const { token, device } = (await devicePinnedJson(target, "/devices/pair", { pairingCode })) as {
    token: string;
    device: { id: string };
  };
  const relay = (path: string) =>
    devicePinnedJson(target, path, undefined, undefined, undefined, { token });
  const hints = async () =>
    ((await relay("/devices/direct-candidates")) as { candidates: unknown[] }).candidates;
  await waitForCondition(
    async () => (await hints()).length === 1,
    25_000,
    "the linked Mac's private listener",
  );
  const response = await direct(home, hostname, ca, token);
  expect(response).toMatchObject({ status: 200, deviceId: device.id });
  expect(await hints()).toEqual([{ address, port: response.port }]);
  expect((await direct(home, hostname, ca)).status).toBe(401);
  await rm(present(home));
  await waitForCondition(
    async () => (await hints()).length === 0,
    25_000,
    "the vanished interface to be withdrawn",
  );
  await expectDesktopLanClosed(home);
  expect(await relay("/whoami")).toMatchObject({ deviceId: device.id });
  expect(await home.request("/health")).toMatchObject({ status: "ok" });
}
