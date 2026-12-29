// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { rename } from "node:fs/promises";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, rename: vi.fn(actual.rename) };
});
import { buildWindowsSqlite, resolveSqlitePackages } from "./build-windows-sqlite.mjs";

const cleanups = [];
afterEach(() => {
  vi.mocked(rename).mockClear();
  for (const path of cleanups.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture({ failAt = 0, uncertainAt = 0, arch = "x64", patched = true } = {}) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "omnesis-sqlite-build-test-")));
  cleanups.push(cwd);
  const names = ["better-sqlite3", "better-sqlite3-multiple-ciphers"];
  const roots = names.map((name) => join(cwd, "node_modules", name));
  for (const [index, root] of roots.entries()) {
    mkdirSync(join(root, "deps/sqlite3"), { recursive: true });
    mkdirSync(join(root, "prebuilds"));
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: names[index], version: index === 0 ? "13.2.0" : "13.0.3" }),
    );
    writeFileSync(
      join(root, "deps/sqlite3/sqlite3.c"),
      patched
        ? "static int winZeroSharedMemory(HANDLE h){}; rc = winZeroSharedMemory(h);"
        : "unpatched fixture source",
    );
    writeFileSync(join(root, "prebuilds", `win32-${arch}.node`), `old-${index}`);
  }
  const calls = [];
  let scratch;
  const marker = Object.assign(new Error("invented unconfirmed compiler"), {
    cleanupFailure: undefined,
  });
  const failure = new Error("invented wrapper", { cause: new AggregateError([marker]) });
  const options = {
    cwd,
    platform: "win32",
    arch,
    version: "24.0.0",
    env: { PATH: "invented-tools", NPM_CONFIG_TARGET: "wrong", npm_config_nodedir: "wrong" },
    npmEntry: async () => join(cwd, "npm-cli.js"),
    gypEntry: () => join(cwd, "node-gyp.js"),
    headersComplete: async () => true,
    headerRetryDelayMs: 0,
    run: async (args, opts) => {
      calls.push({ args, ...opts, env: { ...opts.env } });
      if (args[1] === "install") {
        const devdir = args.find((arg) => arg.startsWith("--devdir=")).slice(9);
        scratch = dirname(devdir);
        cleanups.push(scratch);
        mkdirSync(join(devdir, "24.0.0", arch), { recursive: true });
        writeFileSync(join(devdir, "24.0.0", arch, "node.lib"), "invented import library");
      } else if (args[1] === "rebuild") {
        const index = roots.indexOf(opts.cwd);
        mkdirSync(join(opts.cwd, "build/Release"), { recursive: true });
        writeFileSync(join(opts.cwd, "build/Release/better_sqlite3.node"), `new-${index}`);
      } else {
        expect(
          roots.map((root) => readFileSync(join(root, "prebuilds", `win32-${arch}.node`), "utf8")),
        ).toEqual(["new-0", "new-1"]);
      }
      if (calls.length === uncertainAt) throw failure;
      // Phase 1 is header preparation, which retries a failed install, so a
      // failure there fails every attempt.
      return calls.length === failAt || (failAt === 1 && args[1] === "install") ? 1 : 0;
    },
  };
  return {
    options,
    roots,
    calls,
    failure,
    scratch: () => scratch,
    binaries: () =>
      roots.map((root) => readFileSync(join(root, "prebuilds", `win32-${arch}.node`), "utf8")),
  };
}

test.each(["x64", "arm64"])(
  "publishes and probes joined %s builds against exact Node headers",
  async (arch) => {
    const f = fixture({ arch });
    await expect(buildWindowsSqlite(f.options)).resolves.toHaveLength(2);
    expect(f.binaries()).toEqual(["new-0", "new-1"]);
    expect(f.calls).toHaveLength(4);
    expect(f.calls.every((call) => call.completion === "root")).toBe(true);
    expect(f.calls[1].args).toContain("--force_build=1");
    expect(f.calls[1].args).toContain(`--arch=${arch}`);
    expect(f.calls[1].env.NPM_CONFIG_TARGET).toBeUndefined();
    expect(f.calls[1].env.npm_config_nodedir).toBeUndefined();
    expect(f.calls[1].env.npm_package_config_node_gyp_arch).toBe(arch);
    expect(existsSync(f.scratch())).toBe(false);
    expect(realpathSync.native(dirname(f.scratch()))).toBe(realpathSync.native(tmpdir()));
    expect(f.options.env.NPM_CONFIG_TARGET).toBe("wrong");
  },
);

test.each([1, 2, 3, 4])(
  "failure at phase %i preserves previous binaries and retires known staging",
  async (failAt) => {
    const f = fixture({ failAt });
    await expect(buildWindowsSqlite(f.options)).rejects.toThrow();
    expect(f.binaries()).toEqual(["old-0", "old-1"]);
    expect(existsSync(f.scratch())).toBe(false);
  },
);

test.each([1, 2, 3, 4])(
  "uncertainty at phase %i retains headers and recovery inputs",
  async (uncertainAt) => {
    // The runner is inert; this synthetic receipt owns no actual compiler.
    const f = fixture({ uncertainAt });
    await expect(buildWindowsSqlite(f.options)).rejects.toBe(f.failure);
    expect(existsSync(f.scratch())).toBe(true);
    if (uncertainAt === 4) {
      expect(f.binaries()).toEqual(["new-0", "new-1"]);
      expect(readFileSync(join(f.scratch(), "better-sqlite3.previous.node"), "utf8")).toBe("old-0");
    }
  },
);

test("refuses unpatched source before compiling or publishing", async () => {
  const f = fixture({ patched: false });
  await expect(buildWindowsSqlite(f.options)).rejects.toThrow(
    "lacks the SQLite Windows shared-memory recovery fix",
  );
  expect(f.calls).toHaveLength(1);
  expect(f.binaries()).toEqual(["old-0", "old-1"]);
});

test("rejects shared dependencies outside the requested checkout", async () => {
  const f = fixture();
  const nested = join(f.options.cwd, "another-checkout");
  mkdirSync(nested);
  await expect(resolveSqlitePackages(nested)).rejects.toThrow("inside its isolated checkout");
});

test("resolves the upstream plain binding and the retained cipher version from the checkout", async () => {
  const f = fixture();
  await expect(resolveSqlitePackages(f.options.cwd)).resolves.toEqual([
    { name: "better-sqlite3", root: f.roots[0] },
    { name: "better-sqlite3-multiple-ciphers", root: f.roots[1] },
  ]);
  writeFileSync(
    join(f.roots[0], "package.json"),
    JSON.stringify({ name: "better-sqlite3", version: "13.0.3" }),
  );
  await expect(resolveSqlitePackages(f.options.cwd)).rejects.toThrow(
    "requires better-sqlite3@13.2.0",
  );
});

test("refuses the incompatible cipher binding before rebuilding", async () => {
  const f = fixture();
  writeFileSync(
    join(f.roots[1], "package.json"),
    JSON.stringify({ name: "better-sqlite3-multiple-ciphers", version: "13.2.0" }),
  );
  await expect(resolveSqlitePackages(f.options.cwd)).rejects.toThrow(
    "requires better-sqlite3-multiple-ciphers@13.0.3",
  );
});

test("does not rebuild the existing Linux or macOS bindings", async () => {
  await expect(buildWindowsSqlite({ platform: "linux" })).rejects.toThrow("requires Windows");
  await expect(buildWindowsSqlite({ platform: "darwin" })).rejects.toThrow("requires Windows");
});

test.each(["EPERM", "EACCES", "EBUSY"])(
  "retries a transient %s image-sharing error while restoring a joined failed probe",
  async (code) => {
    const f = fixture({ failAt: 4 });
    const actualRename = await vi.importActual("node:fs/promises");
    let refused = false;
    vi.mocked(rename).mockImplementation(async (source, target) => {
      if (!refused && readFileSync(source, "utf8") === "old-1") {
        refused = true;
        throw Object.assign(new Error("invented image-sharing lock"), { code });
      }
      return actualRename.rename(source, target);
    });
    try {
      await expect(buildWindowsSqlite(f.options)).rejects.toThrow("encryption/publication proof");
      expect(refused).toBe(true);
      expect(f.binaries()).toEqual(["old-0", "old-1"]);
      expect(existsSync(f.scratch())).toBe(false);
    } finally {
      vi.mocked(rename).mockImplementation(actualRename.rename);
    }
  },
);

test("retains recovery inputs when a permanent publication error prevents rollback", async () => {
  const f = fixture({ failAt: 4 });
  const actualRename = await vi.importActual("node:fs/promises");
  vi.mocked(rename).mockImplementation(async (source, target) => {
    if (readFileSync(source, "utf8") === "old-1") {
      throw Object.assign(new Error("invented permanent publication failure"), { code: "EIO" });
    }
    return actualRename.rename(source, target);
  });
  try {
    await expect(buildWindowsSqlite(f.options)).rejects.toThrow(
      "previous bindings could not be restored",
    );
    expect(f.binaries()).toEqual(["old-0", "new-1"]);
    expect(existsSync(f.scratch())).toBe(true);
  } finally {
    vi.mocked(rename).mockImplementation(actualRename.rename);
  }
});

test("bounds a persistent sharing failure and retains recovery inputs", async () => {
  const f = fixture({ failAt: 4 });
  const actualRename = await vi.importActual("node:fs/promises");
  let attempts = 0;
  vi.mocked(rename).mockImplementation(async (source, target) => {
    if (readFileSync(source, "utf8") === "old-1") {
      attempts++;
      throw Object.assign(new Error("invented persistent sharing lock"), { code: "EPERM" });
    }
    return actualRename.rename(source, target);
  });
  try {
    await expect(buildWindowsSqlite(f.options)).rejects.toThrow(
      "previous bindings could not be restored",
    );
    expect(attempts).toBe(6);
    expect(f.binaries()).toEqual(["old-0", "new-1"]);
    expect(existsSync(f.scratch())).toBe(true);
    expect(
      readFileSync(join(f.scratch(), "better-sqlite3-multiple-ciphers.previous.node"), "utf8"),
    ).toBe("old-1");
  } finally {
    vi.mocked(rename).mockImplementation(actualRename.rename);
  }
});

test("places the native proof and its recovery inputs on configured SQLite scratch storage", async () => {
  const f = fixture();
  const storage = join(f.options.cwd, "sqlite-scratch");
  mkdirSync(storage);
  f.options.env.OMNESIS_TEST_SQLITE_TMP = storage;
  await buildWindowsSqlite(f.options);
  expect(dirname(f.scratch())).toBe(storage);
  expect(f.calls.at(-1).args).toContain(f.scratch());
  expect(existsSync(f.scratch())).toBe(false);
});

test.each(["relative", "missing", "file"])(
  "rejects %s SQLite proof storage before starting a compiler",
  async (kind) => {
    const f = fixture();
    const storage =
      kind === "relative" ? "relative-scratch" : join(f.options.cwd, "invalid-scratch");
    if (kind === "file") writeFileSync(storage, "invented non-directory");
    f.options.env.OMNESIS_TEST_SQLITE_TMP = storage;
    await expect(buildWindowsSqlite(f.options)).rejects.toThrow("existing absolute directory");
    expect(f.calls).toHaveLength(0);
    expect(f.binaries()).toEqual(["old-0", "old-1"]);
  },
);
