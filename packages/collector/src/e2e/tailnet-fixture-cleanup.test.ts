// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { TailnetGateway, type TailnetMachine, type TailnetTools } from "./tailnet-harness.js";
import {
  startCliOn,
  startCommandOn,
  stopTailnetCommands,
  type StartedTailnetCommand,
} from "./tailnet-command-processes.js";
import { exitMarkerPreload, withinCliBudget } from "./tailnet-cli-hang-report.js";
import { e2eProcessOutput } from "./e2e-owned-process.js";
import { tailnetMachineEnv } from "./tailnet-machine-env.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import type { TestPki } from "./fixture-pki.js";

const roots: string[] = [];
const machines: TailnetMachine[] = [];
afterEach(async () => {
  // The PKI producer in these tests never creates a process. Real CLI roots
  // still require independent cohort closure before any fixture is removed.
  await stopTailnetCommands(machines);
  machines.length = 0;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function gatewayWithLeafFailure(error: unknown): TailnetGateway {
  const pki: TestPki = { caCert: "", caCertFile: "", leaf: () => Promise.reject(error) };
  const tools: TailnetTools = {
    helper: "unused-fixture-helper",
    headscale: "",
    tailscale: "",
    tailscaled: "",
    derper: "",
  };
  const gateway = new TailnetGateway({ pki, tools, controlUrl: "http://127.0.0.1:32145" });
  roots.push(gateway.dir);
  return gateway;
}

test.each([undefined, new Error("invented unconfirmed PKI receipt")])(
  "startup cleanup uncertainty retains every gateway input (%s)",
  async (failure) => {
    const error = Object.assign(new Error("invented PKI ownership uncertainty"), {
      cleanupFailure: failure,
    });
    const gateway = gatewayWithLeafFailure(error);
    const input = join(gateway.dir, "pending-input");
    writeFileSync(input, "fictional fixture input");
    await expect(gateway.start()).rejects.toBe(error);
    await expect(gateway.remove()).rejects.toHaveProperty("cleanupFailure", failure);
    expect(existsSync(input)).toBe(true);
  },
);

test("a closed producer's ordinary startup refusal still permits input cleanup", async () => {
  const error = new Error("invented closed PKI refusal");
  const gateway = gatewayWithLeafFailure(error);
  await expect(gateway.start()).rejects.toBe(error);
  await gateway.remove();
  expect(existsSync(gateway.dir)).toBe(false);
});

/**
 * A real CLI here is a fresh `tsx` process inside a Windows job-object wrapper. On a
 * hosted Windows runner it takes 3.5 s warm and 5–10 s with a cold transform
 * cache, and a start on a loaded runner can exceed 30 s. Its start is the
 * same cold `tsx` boot the shared budget describes (the spawner already gives
 * its preparation that budget), so the CLI gets that budget. A CLI still running
 * past it fails with a report of the processes still alive, which takes at most
 * 5 s to list, and then the tree is stopped within 8 s; the test timeout covers both.
 */
const CLI_BUDGET_MS = gatewayBootBudgetMs();
const CLI_TEST_TIMEOUT_MS = CLI_BUDGET_MS + 15_000;

function fixtureMachine(): TailnetMachine {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-tailnet cli literal-"));
  roots.push(dir);
  const machine: TailnetMachine = {
    name: "fixture-cli-peer",
    dir,
    socket: "unused-fixture-socket",
    binDir: dir,
    proxyUrl: "http://127.0.0.1:32145",
    env: (ca) => tailnetMachineEnv(dir, "http://127.0.0.1:32145", ca),
  };
  machines.push(machine);
  return machine;
}

test.each([
  { args: ["--version"], success: true },
  { args: ["--fixture-invalid-option"], success: false },
])(
  "real CLI completion keeps its actual result after cohort closure: $args",
  async ({ args, success }) => {
    const machine = fixtureMachine();
    const markers = exitMarkerPreload(machine.dir);
    const result = await withinCliBudget(
      startCliOn(machine, "", args, markers.env),
      args,
      CLI_BUDGET_MS,
      { exitMarkers: markers.file, stop: () => stopTailnetCommands([machine]) },
    );
    if (success) {
      expect(result.code).toBe(0);
      expect(result.stdout).toMatch(/\d+\.\d+\.\d+/u);
    } else {
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("--fixture-invalid-option");
    }
    await stopTailnetCommands([machine]);
    expect(existsSync(machine.dir)).toBe(true);
  },
  CLI_TEST_TIMEOUT_MS,
);

function untilOutput(started: StartedTailnetCommand, ready: () => boolean): Promise<void> {
  const streams = [started.child.stdout, e2eProcessOutput(started.child).stderr];
  return new Promise((resolve, reject) => {
    const check = (): void => {
      if (!ready()) return;
      for (const stream of streams) stream?.off("data", check);
      resolve();
    };
    for (const stream of streams) stream?.on("data", check);
    void started.result.then(
      () => reject(new Error("the fixture command ended before printing")),
      reject,
    );
    check();
  });
}

test(
  "a CLI that never exits fails with a report naming what is alive and what it printed",
  async () => {
    const machine = fixtureMachine();
    const markers = exitMarkerPreload(machine.dir);
    const entry = join(machine.dir, "never-exiting-cli.mjs");
    writeFileSync(
      entry,
      'process.stdout.write("invented stdout line\\n");\n' +
        'process.stderr.write("invented stderr line\\n");\n' +
        "setInterval(() => {}, 1000);\n",
    );
    const args = ["--fixture-never-exits"];
    const started = startCommandOn(machine, "", entry, args, markers.env);
    await untilOutput(started, () => {
      const { stdout, stderr } = started.output();
      return stdout.includes("invented stdout line") && stderr.includes("invented stderr line");
    });
    const failure = withinCliBudget(started, args, 1, {
      exitMarkers: markers.file,
      stop: () => stopTailnetCommands([machine]),
    });
    await expect(failure).rejects.toThrow(
      "real CLI --fixture-never-exits did not finish within the shared boot budget (1 ms)",
    );
    const message = await failure.then(
      () => "",
      (error: Error) => error.message,
    );
    expect(message).toMatch(/elapsed: \d+ ms since spawn/u);
    expect(message).toMatch(/\d+ never-exiting-cli\.mjs started/u);
    expect(message).not.toContain("never-exiting-cli.mjs exit event");
    const alive = message.slice(message.indexOf("still running in the tree"));
    expect(alive).toMatch(/^still running in the tree \([1-9]\d*\):\n {2}pid \d+ /u);
    expect(alive.slice(0, alive.indexOf("stdout so far"))).toContain("never-exiting-cli.mjs");
    expect(message).toMatch(/stdout so far \(\d+ chars\): ".*invented stdout line\\n/u);
    expect(message).toMatch(/stderr so far \(\d+ chars\): ".*invented stderr line\\n/u);
    expect(message).toContain("cleanup: tree stopped");
    expect(message).not.toContain(tmpdir());
    await expect(
      started.result.then(
        () => "settled",
        () => "settled",
      ),
    ).resolves.toBe("settled");
  },
  CLI_TEST_TIMEOUT_MS,
);
