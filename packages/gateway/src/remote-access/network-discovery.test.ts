// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import * as os from "node:os";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { directProcessLauncher, setProcessLauncher } from "../process-launcher/index.js";
import { discoverGatewayNetworkIdentities } from "./network-discovery.js";

const observations = vi.hoisted(() => ({ threadIds: [] as number[], preload: "" }));
vi.mock("node:worker_threads", async (original) => {
  const real = await original<typeof import("node:worker_threads")>();
  return {
    ...real,
    Worker: class extends real.Worker {
      constructor(...args: ConstructorParameters<typeof real.Worker>) {
        super(args[0], {
          ...args[1],
          execArgv: [
            ...(args[1]?.execArgv ?? []),
            ...(observations.preload ? ["--import", observations.preload] : []),
          ],
        });
        observations.threadIds.push(this.threadId);
      }
    },
  };
});

vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  platform: () => "linux",
  networkInterfaces: vi.fn(() => {
    throw new Error("must enumerate interfaces on a worker");
  }),
}));
afterEach(() => {
  setProcessLauncher(directProcessLauncher);
  observations.threadIds.length = 0;
  observations.preload = "";
});

test("enumerates interfaces on a worker and uses the process launcher for tailnet discovery", async () => {
  const run = vi.fn(async () => ({
    exitCode: 0,
    signal: null,
    stderr: "",
    stdout: Buffer.from(
      JSON.stringify({
        BackendState: "Running",
        Self: {
          DNSName: "studio.example-net.ts.net.",
          TailscaleIPs: [],
        },
      }),
    ),
  }));
  setProcessLauncher({ run });
  const first = discoverGatewayNetworkIdentities();
  const second = discoverGatewayNetworkIdentities();
  expect(second).toBe(first);
  const identities = await first;
  expect(observations.threadIds).toHaveLength(1);
  expect(observations.threadIds[0]).toBeGreaterThan(0);
  expect(run).toHaveBeenCalledTimes(1);
  expect(identities.some((i) => i.address === "studio.example-net.ts.net")).toBe(true);
  expect(os.networkInterfaces).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledWith("tailscale", ["status", "--json"], { timeoutMs: 2_000 });
  // A subsequent request does not retain stale network state.
  await discoverGatewayNetworkIdentities();
  expect(run).toHaveBeenCalledTimes(2);
  expect(observations.threadIds).toHaveLength(2);
});

test("unconfirmed CLI cleanup rejects discovery before another candidate can run", async () => {
  const cleanupFailure = new Error("synthetic cleanup unavailable");
  const run = vi.fn(async () => ({
    exitCode: 0,
    signal: null,
    stderr: "",
    stdout: Buffer.from(JSON.stringify({ BackendState: "Running" })),
    cleanupFailure,
  }));
  setProcessLauncher({ run });
  await expect(discoverGatewayNetworkIdentities()).rejects.toMatchObject({ cleanupFailure });
  expect(run).toHaveBeenCalledTimes(1);
});

test("an unavailable interface lookup preserves independently discovered identities", async () => {
  const dir = mkdtempSync(join(os.tmpdir(), "omnesis-network-fixture-"));
  const preload = join(dir, "interfaces.mjs");
  writeFileSync(
    preload,
    `import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
os.networkInterfaces = () => { throw new Error("interface fixture unavailable"); };
os.hostname = () => "synthetic";
syncBuiltinESMExports();
`,
  );
  observations.preload = pathToFileURL(preload).href;
  setProcessLauncher({
    run: async () => ({
      exitCode: 0,
      signal: null,
      stderr: "",
      stdout: Buffer.from(JSON.stringify({ BackendState: "NeedsLogin" })),
    }),
  });
  try {
    const identities = await discoverGatewayNetworkIdentities();
    expect(identities).toEqual([
      { address: "synthetic.local", label: "mDNS (.local)", kind: "mdns", offLan: false },
    ]);
    expect(os.networkInterfaces).not.toHaveBeenCalled();
  } finally {
    observations.preload = "";
    rmSync(dir, { force: true, recursive: true });
  }
});
