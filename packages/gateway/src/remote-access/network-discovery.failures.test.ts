// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { directProcessLauncher, setProcessLauncher } from "../process-launcher/index.js";
import { discoverGatewayNetworkIdentities } from "./network-discovery.js";

/** The worker that lists interfaces, ending the way a test says. */
const fixture = vi.hoisted(() => ({
  platform: "linux",
  worker: null as null | ((worker: import("node:events").EventEmitter) => void),
  terminated: 0,
}));
vi.mock("node:worker_threads", async (original) => ({
  ...(await original<typeof import("node:worker_threads")>()),
  Worker: class extends EventEmitter {
    constructor() {
      super();
      queueMicrotask(() => fixture.worker?.(this));
    }
    async terminate() {
      fixture.terminated += 1;
      // A real worker reports its exit when it is ended.
      this.emit("exit", 1);
      return 1;
    }
  },
}));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  platform: () => fixture.platform,
}));

const lan = { family: "IPv4", internal: false, address: "192.168.1.20" };
const onTailnet = { family: "IPv4", internal: false, address: "100.64.0.7" };
const answer =
  (hostname: string, interfaces: Record<string, unknown> = {}) =>
  (worker: EventEmitter) =>
    void worker.emit("message", { interfaces, hostname });

const run = vi.fn();
const tailscale = (status: unknown) => ({
  exitCode: 0,
  signal: null,
  stderr: "",
  stdout: Buffer.from(JSON.stringify(status)),
});
const found = async () => (await discoverGatewayNetworkIdentities()).map(({ address }) => address);

beforeEach(() => {
  run.mockReset().mockResolvedValue(tailscale({ BackendState: "NeedsLogin" }));
  setProcessLauncher({ run });
  fixture.platform = "linux";
  fixture.terminated = 0;
});
afterEach(() => {
  vi.useRealTimers();
  setProcessLauncher(directProcessLauncher);
});

describe("the interface worker failing", () => {
  const signedIn = tailscale({
    BackendState: "Running",
    Self: { DNSName: "studio.example-net.ts.net.", TailscaleIPs: [] },
  });

  test.each([
    ["fails", (worker: EventEmitter) => void worker.emit("error", new Error("no thread"))],
    ["fails without an Error", (worker: EventEmitter) => void worker.emit("error", "no thread")],
    ["ends without an answer", (worker: EventEmitter) => void worker.emit("exit", 1)],
  ])("one that %s leaves the Tailscale name, and is ended", async (_how, worker) => {
    fixture.worker = worker;
    run.mockResolvedValue(signedIn);
    expect(await found()).toEqual(["studio.example-net.ts.net"]);
    expect(fixture.terminated).toBe(1);
  });

  test("one that never answers is given up on after five seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fixture.worker = null;
    run.mockResolvedValue(signedIn);
    const result = found();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await result).toEqual(["studio.example-net.ts.net"]);
    expect(fixture.terminated).toBe(1);
  });
});

describe("the computer's own names and addresses", () => {
  test.each([
    ["studio", ["studio.local"]],
    ["studio.local", ["studio.local"]],
    ["studio.example.org", []],
    ["", []],
  ])("a computer named %j is found at %j", async (hostname, expected) => {
    fixture.worker = answer(hostname);
    expect(await found()).toEqual(expected);
  });

  test("a Tailscale command that is absent, or signed in to nothing, leaves the network's own", async () => {
    fixture.worker = answer("studio", { eth0: [lan], tailscale0: [onTailnet] });
    run.mockRejectedValue(new Error("spawn failed"));
    expect(await found()).toEqual(["192.168.1.20", "studio.local"]);
    run.mockResolvedValue(tailscale({ BackendState: "Running" }));
    expect(await found()).toEqual(["192.168.1.20", "studio.local"]);
  });

  test("on a Mac the Tailscale interface stands in for a command that is off", async () => {
    fixture.platform = "darwin";
    fixture.worker = answer("studio", { en0: [lan], utun4: [onTailnet] });
    expect(await found()).toEqual(["192.168.1.20", "studio.local", "100.64.0.7"]);
  });

  test("on another system Tailscale is not asked", async () => {
    fixture.platform = "win32";
    fixture.worker = answer("studio", { Ethernet: [lan] });
    expect(await found()).toContain("studio.local");
    expect(run).not.toHaveBeenCalled();
  });
});
