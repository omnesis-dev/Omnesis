// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServiceSpec, generateLaunchdPlist, generateSystemdUnit } from "../service/units.js";
import { updateNpmGlobal, type CommandRunner, type UpdateFlowDeps } from "../commands/update.js";
import { serviceNodeSelection } from "./service-definitions.js";
import { assertManagedServiceNodes, managedServiceNodeCheck } from "./service-node.js";
import { assertPublishedTargetNode } from "./package-node.js";
import type { Supervisor } from "../service/supervisor.js";
import type { HostRoles } from "./detect.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const absent = { present: false, supervised: false, manualRestart: null };
const roles: HostRoles = {
  gateway: { present: true, supervised: true, manualRestart: null },
  collector: absent,
  harnesses: [],
};
const range = ">=24.22.1 <25 || >=26.12.1";
function fixture(
  platform: "linux" | "darwin" = "linux",
  exec = ["/opt/example/bin/omnesis", "gateway", "serve"],
) {
  const root = mkdtempSync(join(tmpdir(), "omnesis-service-node-"));
  roots.push(root);
  const unit = join(root, "unit");
  const spec = buildServiceSpec({
    component: "gateway",
    configDir: join(root, "config"),
    exec,
    extraEnv: { PATH: "/opt/example-old-node/bin:/usr/bin:/bin" },
    platform,
    homeDir: root,
    nodeBinDir: "/opt/example-old-node/bin",
  });
  const content = platform === "linux" ? generateSystemdUnit(spec) : generateLaunchdPlist(spec);
  writeFileSync(unit, content);
  const supervisor = {
    platform,
    unitPath: () => unit,
    inspectDefinition: async () => ({
      fragmentPath: unit,
      overridePaths: [],
      inheritedEnvironment: [],
      inheritedEnvironmentText: "",
    }),
  } as unknown as Supervisor;
  return { unit, content, supervisor };
}

describe("managed service Node preflight", () => {
  it("does not construct an unsupported service manager on Windows", async () => {
    const factory = vi.fn<() => Supervisor>(() => {
      throw Error("unsupported manager construction");
    });
    const run = vi.fn<CommandRunner>();
    await managedServiceNodeCheck(run, roles, factory, "win32")(range);
    expect(factory).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
  it("does not construct a manager for manual daemons", async () => {
    const factory = vi.fn<() => Supervisor>(() => {
      throw Error("unneeded manager construction");
    });
    const run = vi.fn<CommandRunner>();
    await managedServiceNodeCheck(
      run,
      { ...roles, gateway: { ...roles.gateway, supervised: false } },
      factory,
      "linux",
    )(range);
    expect(factory).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["linux", "darwin"] as const)(
    "checks the preserved %s service PATH without changing its unit",
    async (platform) => {
      const f = fixture(platform);
      const run = vi.fn<CommandRunner>().mockResolvedValue({ code: 0, stdout: "24.21.0" });
      await expect(assertManagedServiceNodes(run, f.supervisor, roles, range)).rejects.toThrow(
        "gateway service requires Node",
      );
      expect(run).toHaveBeenCalledWith(
        {
          command: "node",
          args: ["-p", "process.versions.node"],
          env: { PATH: "/opt/example-old-node/bin:/usr/bin:/bin" },
        },
        "capture",
      );
      expect(readFileSync(f.unit, "utf8")).toBe(f.content);
    },
  );
  it("checks an absolute Node command even when the service PATH selects another version", async () => {
    const f = fixture("linux", [
      "/opt/example-pinned-node/bin/node",
      "/opt/example/cli.js",
      "gateway",
      "serve",
    ]);
    const run = vi.fn<CommandRunner>().mockResolvedValue({ code: 0, stdout: "24.21.0" });
    await expect(assertManagedServiceNodes(run, f.supervisor, roles, range)).rejects.toThrow(
      "configured runtime is 24.21.0",
    );
    expect(run.mock.calls[0][0].command).toBe("/opt/example-pinned-node/bin/node");
  });
  it("probes the configured nodejs name rather than a different node on PATH", async () => {
    const f = fixture("linux", ["nodejs", "/opt/example/cli.js", "gateway", "serve"]);
    const run = vi.fn<CommandRunner>(async (spec) => ({
      code: 0,
      stdout: spec.command === "nodejs" ? "24.21.0" : "24.22.1",
    }));
    await expect(assertManagedServiceNodes(run, f.supervisor, roles, range)).rejects.toThrow(
      "configured runtime is 24.21.0",
    );
    expect(run.mock.calls[0][0].command).toBe("nodejs");
  });
  it("declines a relative Node path whose working directory is not established", () => {
    const f = fixture("linux", ["../bin/node", "/opt/example/cli.js", "gateway", "serve"]);
    expect(serviceNodeSelection("linux", f.content)).toBeNull();
  });
  it.each(["linux", "darwin"] as const)(
    "does not guess the %s service manager PATH for a bare Node command",
    async (platform) => {
      const f = fixture(platform, ["nodejs", "/opt/example/cli.js", "gateway", "serve"]);
      const content =
        platform === "linux"
          ? f.content.replace(/^Environment="?PATH=.*\n/gmu, "")
          : f.content.replace(/\s*<key>PATH<\/key>\s*<string>[^<]*<\/string>/u, "");
      writeFileSync(f.unit, content);
      expect(serviceNodeSelection(platform, content)).toBeNull();
      const run = vi.fn<CommandRunner>();
      await assertManagedServiceNodes(run, f.supervisor, roles, range);
      expect(run).not.toHaveBeenCalled();
    },
  );
  it("accepts a qualified service runtime", async () => {
    const f = fixture();
    const run = vi.fn<CommandRunner>().mockResolvedValue({ code: 0, stdout: "24.22.1" });
    await expect(
      assertManagedServiceNodes(run, f.supervisor, roles, range),
    ).resolves.toBeUndefined();
  });
  it("does not replace operator-owned custom executable selection with a guess", () => {
    const f = fixture("linux", ["/opt/example/custom-daemon", "gateway", "serve"]);
    expect(serviceNodeSelection("linux", f.content)).toBeNull();
  });
  it("leaves layered/custom unit qualification to startup rather than probing the wrong PATH", async () => {
    const f = fixture();
    f.supervisor.inspectDefinition = async () => ({
      fragmentPath: f.unit,
      overridePaths: ["/opt/example/override.conf"],
      inheritedEnvironment: [],
      inheritedEnvironmentText: "",
    });
    const run = vi.fn<CommandRunner>();
    await assertManagedServiceNodes(run, f.supervisor, roles, range);
    expect(run).not.toHaveBeenCalled();
  });
  it("refuses an actual package update before package or service effects when only the interactive Node qualifies", async () => {
    const f = fixture();
    const run = vi.fn<CommandRunner>(async (spec) => {
      if (spec.command === "npm" && spec.args.includes("version"))
        return { code: 0, stdout: "0.9.0" };
      if (spec.command === "npm" && spec.args.includes("engines"))
        return { code: 0, stdout: JSON.stringify({ node: range }) };
      if (spec.command === "node")
        return { code: 0, stdout: spec.env?.PATH ? "24.21.0" : "24.22.1" };
      throw Error("unexpected package mutation");
    });
    const confirm = vi.fn(),
      restartService = vi.fn(),
      backup = vi.fn();
    const deps = {
      run,
      currentVersion: "0.8.1",
      roles,
      checkPackageNode: (target: string, registry?: string) =>
        assertPublishedTargetNode(run, target, registry, (r) =>
          assertManagedServiceNodes(run, f.supervisor, roles, r),
        ),
      confirm,
      restartService,
      backup,
    } as unknown as UpdateFlowDeps;
    await expect(
      updateNpmGlobal({ channel: "stable", dryRun: false, backup: true }, deps),
    ).rejects.toThrow("gateway service requires Node");
    expect(confirm).not.toHaveBeenCalled();
    expect(backup).not.toHaveBeenCalled();
    expect(restartService).not.toHaveBeenCalled();
    expect(run.mock.calls.some(([spec]) => spec.args[0] === "install")).toBe(false);
  });
});
