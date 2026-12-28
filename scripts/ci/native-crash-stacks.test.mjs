// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const SCRIPT = join(root, "scripts", "ci", "native-crash-stacks.sh");
const ci = parse(readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8"));

const hasTool = (name) => spawnSync("sh", ["-c", `command -v ${name}`]).status === 0;

// Crashes three ways. "builtin" copies a page-aligned code blob, named like the
// one node carries V8's builtins in, into anonymous executable memory and faults
// inside the copy, as code in V8's copied builtins does on x64. "generated"
// faults in anonymous code that is no copy, like JavaScript V8 compiled at run
// time. "library" faults inside libc.
const CRASH_PROGRAM = String.raw`
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#if defined(__aarch64__)
#define FAULT "mov x0, #0x40\n ldr x0, [x0]\n ret\n"
#else
#define FAULT "mov $0x40, %rax\n mov (%rax), %rax\n ret\n"
#endif
__asm__(".text\n .balign 4096\n .globl v8_Default_embedded_blob_code_\n"
        "v8_Default_embedded_blob_code_:\n .fill 512, 1, 0\n"
        ".globl Builtins_Fault\nBuiltins_Fault:\n" FAULT " .balign 4096\n");
extern const unsigned char v8_Default_embedded_blob_code_[];
const unsigned int v8_Default_embedded_blob_code_size_ = 4096;
int main(int argc, char **argv) {
  if (argc > 1 && strcmp(argv[1], "library") == 0)
    return (int)strlen((const char *)(uintptr_t)atoi("64"));
  unsigned char *code = mmap(NULL, 4096, PROT_READ | PROT_WRITE | PROT_EXEC,
                             MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (argc > 1 && strcmp(argv[1], "builtin") == 0)
    memcpy(code, v8_Default_embedded_blob_code_, v8_Default_embedded_blob_code_size_);
  else
    memcpy(code + 128, v8_Default_embedded_blob_code_ + 512, 64);
  __builtin___clear_cache((char *)code, (char *)code + 4096);
  return ((int (*)(void))(code + (argc > 1 && strcmp(argv[1], "builtin") == 0 ? 512 : 128)))();
}
`;

// A spawned gateway that dies by a signal inside a native addon leaves only its
// core file behind, and only when the lane that started it allowed one.
const linuxDesktop = parse(
  readFileSync(join(root, ".github", "workflows", "linux-desktop.yml"), "utf8"),
);

describe("E2E lanes keep the native stacks of crashed processes", () => {
  for (const [workflow, job, lane] of [
    [ci, "e2e", "lane [linux-e2e]"],
    [ci, "e2e-embedder", "lane [embedder-e2e]"],
    // The Linux application runs on GTK; a use-after-free there leaves only a
    // GLib warning in its log (#2345).
    [linuxDesktop, "roles", "Play the journeys of each role"],
  ]) {
    test(job, () => {
      const steps = workflow.jobs[job].steps;
      const at = (predicate) => steps.findIndex(predicate);
      const enable = at((step) => step.run === "scripts/ci/native-crash-stacks.sh enable");
      const run = at((step) => step.name === lane);
      const report = at((step) => step.run === "scripts/ci/native-crash-stacks.sh report");
      expect(enable).toBeGreaterThan(-1);
      expect(enable).toBeLessThan(run);
      // The limit is per process tree: it must be raised in the lane's own shell.
      expect(steps[run].run.trimStart().startsWith("ulimit -c unlimited\n")).toBe(true);
      expect(report).toBeGreaterThan(run);
      // A crash fails the lane, and that is when the stack matters.
      expect(steps[report].if).toBe("${{ always() }}");
    });
  }
});

describe("native-crash-stacks.sh", () => {
  test("report says so when no process crashed", () => {
    const temp = mkdtempSync(join(tmpdir(), "native-crash-stacks-"));
    try {
      const result = spawnSync("bash", [SCRIPT, "report"], {
        env: { ...process.env, RUNNER_TEMP: temp },
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe("No process in this job left a native core dump.");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  // gdb names nothing for a frame in anonymous memory; the report must say
  // whether it is a copied V8 builtin, other generated code, or a library.
  // The crash program and its core dumps are Linux's (mmap, ELF cores), like
  // the CI step the script serves; a Windows runner can have gdb and cc too.
  test.skipIf(process.platform !== "linux" || !hasTool("gdb") || !hasTool("cc"))(
    "report names the memory behind each crashed frame",
    () => {
      const temp = mkdtempSync(join(tmpdir(), "native-crash-stacks-"));
      try {
        writeFileSync(join(temp, "crash.c"), CRASH_PROGRAM);
        const program = join(temp, "crash");
        const built = spawnSync("cc", ["-O0", "-o", program, join(temp, "crash.c")], {
          encoding: "utf8",
        });
        expect(built.status, built.stderr).toBe(0);
        mkdirSync(join(temp, "native-cores"));
        for (const mode of ["builtin", "generated", "library"]) {
          // Named as the kernel names a core (core.<command>.<pid>.<time>), with
          // the mode in place of the pid so each report section can be found.
          const core = join(temp, "native-cores", `core.crash.${mode}.1`);
          const dumped = spawnSync(
            "gdb",
            [
              "-batch",
              "-nx",
              "-q",
              "-ex",
              "run",
              "-ex",
              `generate-core-file ${core}`,
              "--args",
              program,
              mode,
            ],
            { encoding: "utf8", timeout: 60_000 },
          );
          expect(existsSync(core), dumped.stdout + dumped.stderr).toBe(true);
        }
        const result = spawnSync("bash", [SCRIPT, "report"], {
          env: { ...process.env, RUNNER_TEMP: temp },
          encoding: "utf8",
          timeout: 120_000,
        });
        expect(result.status, result.stderr).toBe(0);
        const crashes = result.stdout.split("::group::").slice(1);
        expect(crashes).toHaveLength(3);
        const crash = (mode) =>
          crashes.find((section) => section.includes(`core.crash.${mode}.1`)) ?? "";
        const [builtin, generated, library] = ["builtin", "generated", "library"].map(crash);
        expect(builtin).toContain("si_code 1 (SEGV_MAPERR");
        expect(builtin).toContain("si_addr 0x40: not mapped in the process");
        expect(builtin).toMatch(
          /^#0 +0x[0-9a-f]+ V8 builtin copied into anonymous memory, .*\(Builtins_Fault \+ \d+\)$/m,
        );
        expect(generated).toMatch(
          /^#0 +0x[0-9a-f]+ anonymous executable memory, not a copy of a builtin/m,
        );
        expect(library).toMatch(/^#0 +0x[0-9a-f]+ \S*libc\.so[^ ]*\+0x[0-9a-f]+ \(\S*strlen/m);
        for (const section of crashes) {
          expect(section).toContain("--- registers ---");
          expect(section).toContain("--- stack words pointing into executable memory");
        }
        expect(readdirSync(join(temp, "native-cores"))).toEqual([]);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(!hasTool("python3"))(
    "a page of the builtins is found only where it is unambiguous",
    () => {
      const check = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("frames", sys.argv[1])
frames = importlib.util.module_from_spec(spec)
spec.loader.exec_module(frames)
page = lambda fill: bytes([fill]) * 4096
blob = page(1) + page(2) + page(3)[:1000]
assert frames.blob_page_offset(blob, page(2)) == 4096
assert frames.blob_page_offset(blob, page(3)) == 8192, "a partial last page still matches"
assert frames.blob_page_offset(blob, page(9)) is None
assert frames.blob_page_offset(page(2) + page(2), page(2)) is None, "two equal pages are ambiguous"
assert frames.blob_page_offset(blob, b"") is None
print("ok")
`;
      const result = spawnSync(
        "python3",
        ["-I", "-c", check, join(root, "scripts", "ci", "native-crash-frames.py")],
        {
          encoding: "utf8",
        },
      );
      expect(result.stderr).toBe("");
      expect(result.stdout.trim()).toBe("ok");
    },
  );

  test("refuses an unknown command", () => {
    const result = spawnSync("bash", [SCRIPT, "nonsense"], {
      env: { ...process.env, RUNNER_TEMP: tmpdir() },
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });
});
