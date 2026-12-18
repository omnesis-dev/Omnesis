// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { updateInterruptionRouter } from "./interruption.js";
import { updateServices } from "./managed-update.js";
import { packageManager, type ManagedPackage } from "./package-manager.js";

function fixture() {
  const events: string[] = [];
  const running = new Set(["gateway", "collector"]);
  let version = "1.2.3";
  const host: Parameters<typeof updateServices>[0] = {
    method: "apt",
    current: version,
    dryRun: false,
    backup: true,
    manager: {
      version: () => version,
      plan: (refresh) => {
        events.push(refresh ? "refresh" : "preview");
        return Promise.resolve({
          target: "1.3.0",
          apply: () => {
            events.push("install");
            version = "1.3.0";
            return "";
          },
        });
      },
    },
    verify: () => Promise.resolve("both" as const),
    supervisor: {
      status(component) {
        return Promise.resolve({
          component,
          unit: component,
          installed: true,
          pid: null,
          state: running.has(component) ? "running" : "stopped",
        });
      },
      stop(name) {
        running.delete(name);
        events.push("stop " + name);
        return Promise.resolve();
      },
      start(name) {
        running.add(name);
        events.push("start " + name);
        return Promise.resolve();
      },
    },
    confirm: () => {
      events.push("confirm");
      return Promise.resolve();
    },
    print: vi.fn(),
    gatewayRunning: () => running.has("gateway"),
    backupGateway: () => {
      events.push("backup");
      return Promise.resolve();
    },
    prepareHealth: () => Promise.resolve(),
    healthy: (v) => {
      events.push("healthy " + v);
      return Promise.resolve();
    },
  };
  return { host, events, running };
}

describe("changing the installation method", () => {
  test.each(["gateway", "collector", "both"] as const)(
    "same-version %s switch restarts only owned roles",
    async (role) => {
      const { host, events, running } = fixture();
      host.switching = true;
      host.verify = () => Promise.resolve(role);
      if (role !== "both") running.delete(role === "gateway" ? "collector" : "gateway");
      host.manager.plan = () =>
        Promise.resolve({
          target: host.current,
          apply: () => {
            events.push("switch");
            return "";
          },
        });
      await updateServices(host);
      expect(events).toEqual([
        "confirm",
        ...(role === "gateway" ? [] : ["stop collector"]),
        ...(role === "collector" ? [] : ["stop gateway", "backup"]),
        "switch",
        ...(role === "collector" ? [] : ["start gateway", "healthy 1.2.3"]),
        ...(role === "gateway" ? [] : ["start collector"]),
      ]);
    },
  );
  test("a stopped service blocks a switch before stopping its sibling", async () => {
    const { host, events, running } = fixture();
    host.switching = true;
    running.delete("collector");
    await expect(updateServices(host)).rejects.toThrow(/stopped/);
    expect(events).not.toContain("stop gateway");
  });
});
describe("local package upgrades", () => {
  test("stops the collector first and verifies the restarted gateway before rejoining", async () => {
    const { host, events } = fixture();
    await updateServices(host);
    expect(events).toEqual([
      "confirm",
      "refresh",
      "confirm",
      "stop collector",
      "stop gateway",
      "backup",
      "install",
      "start gateway",
      "healthy 1.3.0",
      "start collector",
    ]);
  });
  test("dry run never refreshes system lists or stops services", async () => {
    const { host, events } = fixture();
    await updateServices({ ...host, dryRun: true });
    expect(events).toEqual(["preview"]);
  });
  test.each(["1.2.3", "1.1.0", "bad"])("no mutation for %s", async (target) => {
    const { host, events } = fixture();
    host.manager.plan = () => Promise.resolve({ target, apply: vi.fn() });
    const result = updateServices(host);
    if (target === "1.2.3") await result;
    else await expect(result).rejects.toThrow();
    expect(events).toEqual(["confirm"]);
  });
  test("leaves intentionally stopped roles stopped", async () => {
    const { host, running } = fixture();
    running.delete("collector");
    await updateServices(host);
    expect([...running]).toEqual(["gateway"]);
  });
  test("collector-only machines do not back up or contact a gateway", async () => {
    const { host, running, events } = fixture();
    running.delete("gateway");
    host.verify = () => Promise.resolve("collector" as const);
    await updateServices({ ...host, method: "npm-platform" });
    expect(events).toEqual(["refresh", "confirm", "stop collector", "install", "start collector"]);
  });
  test("declining the upgrade leaves both processes untouched", async () => {
    const { host, events } = fixture();
    host.confirm = vi.fn().mockRejectedValue(new Error("cancelled"));
    await expect(updateServices({ ...host, method: "npm-platform" })).rejects.toThrow("cancelled");
    expect(events).toEqual(["refresh"]);
  });
  test("rechecks installation ownership after consent", async () => {
    const { host, events } = fixture();
    host.verify = vi.fn().mockResolvedValueOnce("both").mockResolvedValueOnce("collector");
    await expect(updateServices(host)).rejects.toThrow("changed");
    expect(events).not.toContain("stop collector");
  });
  test("a failed install recovers only a verified unchanged launcher", async () => {
    const { host, events } = fixture();
    host.manager.plan = () =>
      Promise.resolve({
        target: "1.3.0",
        apply() {
          throw new Error("offline");
        },
      });
    await expect(updateServices(host)).rejects.toThrow("offline");
    expect(events.slice(-3)).toEqual(["start gateway", "healthy 1.2.3", "start collector"]);
  });
  test("backup failure recovers the old services before any package change", async () => {
    const { host, events } = fixture();
    host.backupGateway = vi.fn().mockRejectedValue(new Error("disk full"));
    await expect(updateServices(host)).rejects.toThrow("disk full");
    expect(events).not.toContain("install");
    expect(events.slice(-3)).toEqual(["start gateway", "healthy 1.2.3", "start collector"]);
  });
  test("refuses to stop a manually launched gateway", async () => {
    const { host, events } = fixture();
    host.gatewayRunning = () => false;
    await expect(updateServices(host)).rejects.toThrow("disagree");
    expect(events).not.toContain("stop collector");
  });
  test("a signal during backup resumes unchanged services without upgrading", async () => {
    const { host, events } = fixture();
    host.backupGateway = () => {
      updateInterruptionRouter.dispatch("SIGTERM");
      return Promise.resolve();
    };
    await expect(updateServices(host)).rejects.toThrow("interrupted");
    expect(events).not.toContain("install");
    expect(events.slice(-3)).toEqual(["start gateway", "healthy 1.2.3", "start collector"]);
  });
  test("health preflight failure leaves the running installation untouched", async () => {
    const { host, events } = fixture();
    host.prepareHealth = vi.fn().mockRejectedValue(new Error("remote"));
    await expect(updateServices(host)).rejects.toThrow("remote");
    expect(events).not.toContain("stop collector");
  });
  test("never starts an unexpected replacement", async () => {
    const { host, running } = fixture();
    host.manager.plan = () =>
      Promise.resolve({
        target: "1.3.0",
        apply() {
          host.manager.version = () => "1.4.0";
          return "";
        },
      });
    await expect(updateServices(host)).rejects.toThrow("expected version");
    expect(running.size).toBe(0);
  });
  test("a failed health check prevents collector restart and rollback", async () => {
    const { host, running } = fixture();
    host.healthy = vi.fn().mockRejectedValue(new Error("offline"));
    await expect(updateServices(host)).rejects.toThrow("offline");
    expect([...running]).toEqual(["gateway"]);
  });
});

function commands(install: ManagedPackage, candidate: string | null) {
  const execute = vi.fn((_file: string, args: string[], _capture: boolean) =>
    args.includes("view") ? '"1.3.0"' : "",
  );
  const manager = packageManager(
    install,
    {
      method: install.method,
      command: "/prefix with spaces/bin/omnesis",
      target: "",
      nodeBinDir: "",
    },
    execute,
    () => Promise.resolve(candidate),
  );
  return { manager, execute };
}
test("APT refresh and exact revision use only fixed sudo commands", async () => {
  const { manager, execute } = commands({ method: "apt", rootDir: "/usr/lib/omnesis" }, "1.3.0-2");
  const plan = await manager.plan(true);
  expect(plan.target).toBe("1.3.0");
  plan.apply();
  expect(execute.mock.calls).toEqual([
    ["/usr/bin/sudo", ["/usr/bin/apt-get", "update", "--error-on=any"], false],
    [
      "/usr/bin/sudo",
      ["/usr/bin/apt-get", "install", "--only-upgrade", "--no-remove", "-y", "omnesis=1.3.0-2"],
      false,
    ],
  ]);
});
test("brew uses the owning prefix and never upgrades the Desktop cask", async () => {
  const { manager, execute } = commands(
    { method: "brew", rootDir: "/opt/homebrew/Cellar/omnesis/1.2.3/libexec" },
    "1.3.0",
  );
  (await manager.plan(true)).apply();
  expect(execute.mock.calls).toEqual([
    ["/opt/homebrew/bin/brew", ["update"], false],
    ["/opt/homebrew/bin/brew", ["upgrade", "--formula", "omnesis"], false],
  ]);
});
test("npm pins the reviewed version in the original prefix and uses the host Node for the launcher", async () => {
  const { manager, execute } = commands(
    { method: "npm-platform", rootDir: "/runtime", launcher: "/package", node: "/host/node" },
    null,
  );
  (await manager.plan(true)).apply();
  manager.version();
  expect(execute.mock.calls[1]?.[1]).toEqual(
    expect.arrayContaining([
      "--prefix",
      "/prefix with spaces",
      "--ignore-scripts",
      "@omnesis/omnesis@1.3.0",
    ]),
  );
  expect(execute.mock.calls[2]).toEqual(["/prefix with spaces/bin/omnesis", ["--version"], true]);
});
