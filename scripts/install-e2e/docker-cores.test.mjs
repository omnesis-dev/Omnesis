// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const KEEP_CORE = join(root, "scripts", "install-e2e", "keep-core.sh");
const DOCKER_CORES = join(root, "scripts", "install-e2e", "docker-cores.sh");
const STACKS = join(root, "scripts", "ci", "native-crash-stacks.sh");
const workflow = parse(readFileSync(join(root, ".github", "workflows", "install-e2e.yml"), "utf8"));
const dockerHost = readFileSync(join(root, "scripts", "install-e2e", "docker-host.sh"), "utf8");

const hasTool = (name) => spawnSync("sh", ["-c", `command -v ${name}`]).status === 0;
const linuxWith = (...tools) => process.platform === "linux" && tools.every(hasTool);

// keep-core.sh is what the kernel runs for a crash: the core on stdin, and the
// crashed process still present under /proc while it reads.
const keepCore = (dir, pid, input) =>
  spawnSync("sh", [KEEP_CORE, dir, String(pid), "1700000000", "11"], { input });

describe("install lanes keep the native stacks of crashed processes (#1979)", () => {
  for (const [job, lane] of [
    [
      "docker-host-linux",
      "Install, re-run with this checkout's images, doctor, backups, sudo, uninstall",
    ],
    ["docker-host-mac", "Install, re-run, doctor, backups, uninstall"],
    ["single-host", "Install vN, update to vN+1, hold broken vN+2 and repair forward"],
  ]) {
    test(job, () => {
      const steps = workflow.jobs[job].steps;
      const at = (predicate) => steps.findIndex(predicate);
      const run = at((step) => step.name === lane);
      const report = at((step) => step.run?.includes("scripts/install-e2e/docker-cores.sh report"));
      expect(run).toBeGreaterThan(-1);
      expect(report).toBeGreaterThan(run);
      // A crash fails the lane, and that is when the stack matters.
      expect(steps[report].if).toMatch(/always\(\)/);
      if (job === "single-host") {
        const enable = at((step) =>
          step.run?.includes("scripts/install-e2e/docker-cores.sh enable"),
        );
        expect(enable).toBeGreaterThan(-1);
        expect(enable).toBeLessThan(run);
      }
    });
  }

  test("the Docker journey enables the capture before it installs", () => {
    const enable = dockerHost.indexOf('docker-cores.sh" enable');
    expect(enable).toBeGreaterThan(-1);
    expect(enable).toBeLessThan(
      dockerHost.indexOf('installer || die "the published install failed"'),
    );
  });

  test("docker-cores.sh refuses an unknown command", () => {
    const result = spawnSync("bash", [DOCKER_CORES, "nonsense"], {
      env: { ...process.env, CI: "true", E2E_WORK: tmpdir() },
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });

  test("docker-cores.sh report says so when the capture was never enabled", () => {
    const work = mkdtempSync(join(tmpdir(), "docker-cores-"));
    try {
      const result = spawnSync("bash", [DOCKER_CORES, "report"], {
        env: { ...process.env, CI: "true", E2E_WORK: work },
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe("Native cores were not kept on this Docker host.");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform !== "linux")(
    "keep-core.sh keeps the core, what the process was, and the files it mapped",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "keep-core-"));
      const sleeper = spawn("sleep", ["30"], { stdio: "ignore" });
      try {
        await new Promise((resolve) => sleeper.once("spawn", resolve));
        // A sparse region in the middle, as the pipe carries skipped pages.
        const input = Buffer.concat([
          Buffer.from("ELF-ish head"),
          Buffer.alloc(4 << 20),
          Buffer.from("tail"),
        ]);
        const result = keepCore(dir, sleeper.pid, input);
        expect(result.status, String(result.stderr)).toBe(0);
        const core = join(dir, `core.sleep.${sleeper.pid}.1700000000`);
        expect(readFileSync(core).equals(input)).toBe(true);
        const info = readFileSync(`${core}.info`, "utf8");
        expect(info).toContain("signal: 11\n");
        expect(info).toMatch(/^command: sleep 30 $/m);
        const executable = info.match(/^executable: (\S+)$/m)?.[1] ?? "";
        expect(executable).toMatch(/\/sleep$/);
        expect(statSync(`${core}.root${executable}`).size).toBe(statSync(executable).size);
        // Its C library too, from the same root.
        const mapped = readdirSync(`${core}.root`, { recursive: true }).map(String);
        expect(mapped.some((file) => /libc\.so/.test(file))).toBe(true);
      } finally {
        sleeper.kill("SIGKILL");
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  // The whole path on this machine: the handler keeps a crashed program's
  // files, the program is then gone from where it ran, and the report still
  // names its faulting frame in the C library from the kept copy.
  test.skipIf(!linuxWith("gdb", "cc", "file"))(
    "a kept core is reported from its copy of the process's files",
    () => {
      const temp = mkdtempSync(join(tmpdir(), "docker-cores-report-"));
      try {
        const source = join(temp, "crash.c");
        writeFileSync(
          source,
          "#include <string.h>\n#include <stdlib.h>\n#include <stdint.h>\n" +
            'int main(void) { return (int)strlen((const char *)(uintptr_t)atoi("64")); }\n',
        );
        const program = join(temp, "bin", "crash");
        mkdirSync(join(temp, "bin"));
        const built = spawnSync("cc", ["-O0", "-o", program, source], { encoding: "utf8" });
        expect(built.status, built.stderr).toBe(0);
        const cores = join(temp, "cores");
        mkdirSync(cores);
        // At the fault, run the handler against the stopped program, then let
        // gdb write the core over the empty one the handler read from stdin.
        const keep = [
          "python",
          "import gdb, subprocess",
          "pid = gdb.selected_inferior().pid",
          `subprocess.run(["sh", ${JSON.stringify(KEEP_CORE)}, ${JSON.stringify(cores)}, str(pid), "1", "11"], stdin=subprocess.DEVNULL, check=True)`,
          `gdb.execute("generate-core-file ${cores}/core.crash.%d.1" % pid)`,
          "end",
        ].join("\n");
        const script = join(temp, "keep.gdb");
        writeFileSync(script, `${keep}\n`);
        const dumped = spawnSync(
          "gdb",
          ["-batch", "-nx", "-q", "-ex", "run", "-x", script, program],
          {
            encoding: "utf8",
            timeout: 60_000,
          },
        );
        const kept = readdirSync(cores).filter((name) => /^core\.crash\.\d+\.1$/.test(name));
        expect(kept, dumped.stdout + dumped.stderr).toHaveLength(1);
        // The program is no longer where it ran.
        renameSync(join(temp, "bin"), join(temp, "moved"));
        const result = spawnSync("bash", [STACKS, "report"], {
          env: { ...process.env, NATIVE_CORES: cores },
          encoding: "utf8",
          timeout: 120_000,
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("signal: 11");
        // Every library, the loader included, was found in the copy.
        expect(result.stdout).not.toContain("Could not load shared library symbols");
        expect(result.stdout).toContain(`Executable: ${cores}/${kept[0]}.root${program}`);
        expect(result.stdout).toMatch(
          /^#0 +0x[0-9a-f]+ \S*libc\.so[^ ]*\+0x[0-9a-f]+ \(\S*strlen/m,
        );
        expect(existsSync(join(cores, `${kept[0]}.root`))).toBe(false);
        expect(readdirSync(cores)).toEqual([]);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    },
  );
});
