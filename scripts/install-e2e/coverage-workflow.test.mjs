// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";
import { describe, expect, test } from "vitest";
import { assertNodeRuntimeSupported } from "../native-runtime-preflight.mjs";

const workflow = (name) =>
  parse(readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), "utf8"));

describe("installer coverage CI admission and verdict", () => {
  test("installer journeys provision the target checkout's supported Node before running", () => {
    const version = readFileSync(new URL("../../.nvmrc", import.meta.url), "utf8").trim();
    expect(() => assertNodeRuntimeSupported(version)).not.toThrow();
    // A major-only cache can select Node below the supported floor.
    expect(() => assertNodeRuntimeSupported("24.19.0")).toThrow();
    const reusable = workflow("installer-coverage.yml");
    for (const id of ["macos", "update-interruption"]) {
      const steps = reusable.jobs[id].steps;
      const setupIndex = steps.findIndex((step) => step.uses?.startsWith("actions/setup-node@"));
      expect(setupIndex).toBeGreaterThan(
        steps.findIndex((step) => step.uses?.startsWith("actions/checkout@")),
      );
      expect(steps[setupIndex].with["node-version-file"]).toBe(".nvmrc");
      expect(steps[setupIndex].with["node-version"]).toBeUndefined();
    }
  });

  test("the actual aggregate verdict rejects a selected installer failure or skip", () => {
    const full = workflow("full-validation.yml");
    expect(full.jobs.verdict.needs).toContain("installer-coverage");
    const command = full.jobs.verdict.steps[0].run;
    const source = command.match(/^\s*node -e '([\s\S]*)'\s*$/)?.[1];
    expect(source).toBeTruthy();
    const directory = mkdtempSync(join(tmpdir(), "installer-verdict-"));
    try {
      const run = (event, selected, outcome) =>
        spawnSync(process.execPath, ["-e", source], {
          encoding: "utf8",
          env: {
            ...process.env,
            EVENT: event,
            GITHUB_STEP_SUMMARY: join(directory, "summary"),
            RESULTS_JSON: JSON.stringify({
              scope: {
                result: "success",
                outputs: { installer_coverage: selected ? "true" : "false" },
              },
              "installer-coverage": { result: outcome },
            }),
          },
        });
      expect(run("pull_request", true, "success").status).toBe(0);
      expect(run("pull_request", true, "failure").status).toBe(1);
      expect(run("pull_request", true, "skipped").status).toBe(1);
      expect(run("pull_request", false, "skipped").status).toBe(0);
      // Main pushes intentionally defer macOS coverage to full sweeps.
      expect(run("push", false, "skipped").status).toBe(0);
      for (const event of ["push", "schedule", "workflow_dispatch"]) {
        expect(run(event, true, "success").status).toBe(0);
        expect(run(event, true, "skipped").status).toBe(1);
        expect(run(event, true, "failure").status).toBe(1);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("real journey jobs use only hosted machines, pinned source and read-only permissions", () => {
    const reusable = workflow("installer-coverage.yml");
    expect(reusable.permissions).toEqual({ contents: "read" });
    expect(reusable.on.workflow_call.inputs.extended.default).toBe(false);
    expect(reusable.jobs.plan["runs-on"]).toBe("ubuntu-latest");
    expect(reusable.jobs.macos["runs-on"]).toBe("${{ matrix.os }}");
    expect(reusable.jobs["update-interruption"]["runs-on"]).toBe("ubuntu-24.04");
    expect(reusable.jobs.macos.strategy["max-parallel"]).toBe(2);
    expect(reusable.jobs["update-interruption"].if).toBe("${{ inputs.extended }}");
    for (const job of Object.values(reusable.jobs)) {
      const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkout.with.ref).toBe("${{ inputs.target_sha }}");
      expect(checkout.with["persist-credentials"]).toBe(false);
      for (const step of job.steps.filter((step) => step.uses)) {
        expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
        if (step.uses.startsWith("actions/upload-artifact@")) {
          expect(step.with.path).toBe("${{ runner.temp }}/installer-coverage/result.json");
          expect(step.with.name).toContain("${{ github.run_attempt }}");
        }
      }
    }
  });

  test("every hosted Mac journey that boots a gateway turns Spotlight off before checkout", () => {
    const install = workflow("install-e2e.yml");
    const journeys = [
      ...["single-host", "uninstall"].map((id) => install.jobs[id]),
      workflow("installer-coverage.yml").jobs.macos,
    ];
    for (const job of journeys) {
      const first = job.steps[0];
      expect(first.run).toBe(
        `sudo mdutil -a -i off || echo "::warning::Spotlight indexing could not be turned off on every volume"`,
      );
      expect(job.steps.findIndex((step) => step.uses?.startsWith("actions/checkout@"))).toBe(1);
    }
    expect(install.jobs["single-host"].steps[0].if).toBe("runner.os == 'macOS'");
    expect(install.jobs.uninstall.steps[0].if).toBe("runner.os == 'macOS'");
  });

  test("scheduled coverage selects the extended journeys without borrowing tailnet credentials", () => {
    const nightly = workflow("install-e2e.yml");
    expect(nightly.on.schedule.length).toBeGreaterThan(0);
    expect(nightly.jobs["installer-coverage"].with.extended).toBe(true);
    expect(nightly.jobs["installer-coverage"].secrets).toBeUndefined();
    const cancellation = nightly.concurrency["cancel-in-progress"].slice(3, -2);
    expect(runInNewContext(cancellation, { github: { event_name: "schedule" } })).toBe(false);
  });

  test("branch coverage dispatch cannot enter the authenticated tailnet jobs", () => {
    const install = workflow("install-e2e.yml");
    const selected = (id, event, lanes) => {
      const condition = String(install.jobs[id].if).replace(/^\$\{\{\s*|\s*\}\}$/g, "");
      return runInNewContext(
        condition,
        { github: { event_name: event }, inputs: { lanes }, cancelled: () => false },
        { timeout: 1000 },
      );
    };
    expect(selected("installer-coverage", "workflow_dispatch", "coverage")).toBe(true);
    expect(selected("installer-coverage", "workflow_dispatch", "all")).toBe(true);
    expect(selected("installer-coverage", "schedule", undefined)).toBe(true);
    expect(selected("installer-coverage", "pull_request", "all")).toBe(false);
    for (const id of ["single-host", "lockfile-upgrade", "tailnet-plan"]) {
      expect(selected(id, "workflow_dispatch", "coverage")).toBe(false);
    }
    for (const id of ["single-host", "lockfile-upgrade", "tailnet-plan", "installer-coverage"]) {
      expect(selected(id, "workflow_dispatch", "vector-compat")).toBe(false);
    }
    expect(selected("vector-compat", "workflow_dispatch", "vector-compat")).toBe(true);
    for (const event of ["pull_request", "push", "schedule"]) {
      expect(selected("vector-compat", event, "vector-compat")).toBe(false);
    }
    const diagnostic = install.jobs["vector-compat"];
    expect(diagnostic["runs-on"]).toBe("macos-15-intel");
    expect(diagnostic.permissions).toEqual({ contents: "read" });
    expect(diagnostic.environment).toBeUndefined();
    expect(diagnostic.secrets).toBeUndefined();
    expect(
      diagnostic.steps
        .filter((step) => step.uses?.startsWith("actions/setup-node@"))
        .map((step) => String(step.with["node-version"])),
    ).toEqual(["24.19.0", "24.22.1"]);
    for (const step of diagnostic.steps.filter((step) => step.uses)) {
      expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
      if (step.uses.startsWith("actions/checkout@")) {
        expect(step.with.ref).toBe("${{ github.sha }}");
        expect(step.with["persist-credentials"]).toBe(false);
      }
      if (step.uses.startsWith("actions/upload-artifact@")) {
        expect(step.with.path).toBe("${{ runner.temp }}/vector-compat/result.json");
      }
    }
    expect(selected("tailnet-plan", "pull_request", "coverage")).toBe(false);
    expect(selected("tailnet-plan", "schedule", undefined)).toBe(true);
    expect(selected("tailnet-plan", "workflow_dispatch", "all")).toBe(true);
    expect(selected("tailnet-plan", "workflow_dispatch", "tailnet")).toBe(true);
    const job = install.jobs["installer-coverage"];
    expect(job.with.extended).toBe(true);
    expect(job.permissions).toEqual({ contents: "read" });
    expect(job.environment).toBeUndefined();
    expect(job.secrets).toBeUndefined();
  });
});
