// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:https";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { DesktopLan } from "./desktop-lan.js";
import { MdnsAdvertiser } from "./mdns-advertiser.js";
import { StartupManager } from "./startup/manager.js";
import { StartupServer } from "./startup/server.js";
import { resolveTlsBundle } from "./tls.js";

it("keeps the primary HTTPS endpoint through link, direct access, network loss and unlink", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omnesis-lan-"));
  const home = new StartupServer(new StartupManager());
  const tls = await resolveTlsBundle({ configDir: directory });
  await home.listen({ port: 0, hostname: "127.0.0.1", cert: tls.cert, key: tls.key });
  const local = home.server.address();
  if (!local || typeof local === "string") throw new Error("Missing local endpoint");
  let linked = false;
  let addresses = ["127.0.0.1"];
  let allowPeer = true;
  const advertiser = new MdnsAdvertiser();
  const announce = vi.spyOn(advertiser, "start").mockImplementation(() => {});
  const withdraw = vi.spyOn(advertiser, "stop").mockResolvedValue();
  const lan = new DesktopLan({
    https: home.server,
    port: 0,
    linked: () => linked,
    fingerprint: () => "00".repeat(32),
    addresses: () => addresses,
    advertiser: () => advertiser,
    // Stand in for private addresses without opening the test server on a real network.
    privateAddress: (ip) => ip === "127.0.0.1" && allowPeer,
  });
  const read = async (port: number) => {
    const req = request({ host: "127.0.0.1", port, agent: false, ca: tls.cert, path: "/health" });
    const result = once(req, "response");
    req.end();
    const [response] = await result;
    response.resume();
    return response.statusCode;
  };
  try {
    home.activate(
      () => new Response(null, { status: 401 }),
      () => {},
    );
    lan.start();
    expect(announce).not.toHaveBeenCalled();
    linked = true;
    lan.refresh();
    await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(1));
    const port = announce.mock.calls[0]![0].port;
    expect(port).not.toBe(local.port);
    expect(lan.boundAddress()).toBe("127.0.0.1");
    expect(await read(port)).toBe(401);
    allowPeer = false;
    await expect(read(port)).rejects.toThrow();
    allowPeer = true;
    addresses = [];
    lan.refresh();
    expect(withdraw).toHaveBeenCalledTimes(1);
    await expect(read(port)).rejects.toThrow();
    expect(await read(local.port)).toBe(401);
    addresses = ["127.0.0.1"];
    lan.refresh();
    await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(2));
    linked = false;
    expect(lan.boundAddress()).toBeUndefined();
    await expect(read(announce.mock.calls[1]![0].port)).rejects.toThrow();
    lan.refresh();
    expect(withdraw).toHaveBeenCalledTimes(2);
    expect(await read(local.port)).toBe(401);
  } finally {
    await lan.stop();
    await home.shutdown.close(home.server, 1000);
    await rm(directory, { recursive: true, force: true });
  }
});
