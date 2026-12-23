// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION } from "../../packages/gateway/src/data/schema-version.ts";
import {
  compileRuntimeClosure,
  localRuntimeClosure,
  stageRuntime,
  stageWorkspaceDependencies,
} from "../runtime/stage-runtime.mjs";

const temporaryDirectories = [];

// A staged runtime holds thousands of files, which a busy Windows disk removes slowly.
const CLEANUP_BUDGET_MS = 120_000;

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
}, CLEANUP_BUDGET_MS);

function allFiles(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? allFiles(join(directory, entry.name), relative) : [relative];
  });
}

describe("runtime staging", () => {
  it("preserves workspace-local production dependencies for runtime resolution", () => {
    const root = mkdtempSync(join(tmpdir(), "runtime-dependencies-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const dependency = join(source, "packages/cli/node_modules/yaml");
    mkdirSync(dependency, { recursive: true });
    writeFileSync(join(dependency, "index.js"), "module.exports = 42;");
    writeFileSync(
      join(source, "package-lock.json"),
      JSON.stringify({
        packages: {
          "packages/cli": {},
          "packages/absent": {},
          "packages/cli/node_modules/yaml": {},
        },
      }),
    );
    const out = join(root, "output");
    stageWorkspaceDependencies(out, source);
    expect(readFileSync(join(out, "packages/cli/node_modules/yaml/index.js"), "utf8")).toBe(
      "module.exports = 42;",
    );
    const runtimeRequire = createRequire(join(out, "packages/cli/dist/index.js"));
    expect(runtimeRequire("yaml")).toBe(42);
    expect(existsSync(join(out, "packages/absent"))).toBe(false);
  });

  it("computes only the transitive local gateway closure", () => {
    const names = localRuntimeClosure("@omnesis/gateway").map((entry) => entry.pkg.name);

    expect(names).toContain("@omnesis/gateway");
    expect(names).toContain("@omnesis/core");
    expect(names).toContain("@omnesis/platform");
    expect(names).toContain("@omnesis/cloud-relay");
    expect(names).toContain("@omnesis/provider-web");
    expect(names).not.toContain("@omnesis/collector");
    expect(names).not.toContain("@omnesis/provider-google");
  });

  it("unions the closures of every requested root", () => {
    const names = localRuntimeClosure(["@omnesis/gateway", "omnesis"]).map(
      (entry) => entry.pkg.name,
    );
    const directories = localRuntimeClosure(["@omnesis/gateway", "omnesis"]).map(
      (entry) => entry.dir,
    );

    expect(names).toContain("@omnesis/gateway");
    expect(names).toContain("omnesis");
    expect(names).toContain("@omnesis/collector");
    expect(names).toContain("@omnesis/provider-google");
    expect(new Set(names).size).toBe(names.length);
    expect(directories).toEqual([...directories].sort((a, b) => a.localeCompare(b)));
    expect(names).toEqual(
      expect.arrayContaining(
        localRuntimeClosure("@omnesis/gateway").map((entry) => entry.pkg.name),
      ),
    );
  });

  it("rejects an empty root list", () => {
    expect(() => localRuntimeClosure([])).toThrow(/at least one runtime root/u);
  });

  it("compiles every package in the staged closure in one process when there is room", () => {
    const entries = localRuntimeClosure("@omnesis/gateway");
    const calls = [];

    compileRuntimeClosure(entries, {
      oneAtATime: false,
      runCompiler: (...args) => calls.push(args),
    });

    expect(calls).toHaveLength(1);
    const [executable, args, options] = calls[0];
    expect(executable).toBe(process.execPath);
    expect(args.slice(0, 2)).toEqual([
      expect.stringMatching(/node_modules[\\/]typescript[\\/]bin[\\/]tsc$/u),
      "--build",
    ]);
    expect(args.slice(2)).toEqual(entries.map((entry) => join(process.cwd(), entry.dir)));
    expect(args).toEqual(
      expect.arrayContaining([expect.stringMatching(/packages[\\/]near-dupes$/u)]),
    );
    expect(options).toMatchObject({ stdio: "inherit" });
  });

  it("compiles the closure one project per process, dependencies first", () => {
    const entries = localRuntimeClosure("omnesis");
    const calls = [];

    compileRuntimeClosure(entries, {
      oneAtATime: true,
      runCompiler: (...args) => calls.push(args),
    });

    const built = calls.map(([executable, args, options]) => {
      expect(executable).toBe(process.execPath);
      expect(args).toHaveLength(3);
      expect(args[1]).toBe("--build");
      expect(options).toMatchObject({ cwd: process.cwd(), stdio: "inherit" });
      return args[2];
    });
    expect(new Set(built).size).toBe(built.length);
    expect(built).toEqual(
      expect.arrayContaining(entries.map((entry) => join(entry.dir, "tsconfig.json"))),
    );
    const at = (dir) => built.indexOf(join(dir, "tsconfig.json"));
    expect(at("packages/types")).toBeLessThan(at("packages/core"));
    expect(at("packages/core")).toBeLessThan(at("packages/gateway"));
    expect(at("packages/gateway")).toBeLessThan(at("packages/cli"));
  });

  it("keeps prebuilt outputs out of the Docker build context", () => {
    const patterns = readFileSync(join(process.cwd(), ".dockerignore"), "utf8").split("\n");

    expect(patterns).toContain("**/dist");
    expect(patterns).toContain("**/*.tsbuildinfo");
  });

  it("contains compiled runtime files and no source or tests", () => {
    const root = mkdtempSync(join(tmpdir(), "omnesis-gateway-runtime-"));
    temporaryDirectories.push(root);
    const directory = join(root, "staged");
    const compiledEntry = join(process.cwd(), "packages/gateway/dist/index.js");
    const compiledBytes = readFileSync(compiledEntry);
    const manifest = stageRuntime(directory);
    const files = allFiles(directory);

    expect(manifest.packages.some((entry) => entry.name === "@omnesis/gateway")).toBe(true);
    expect(existsSync(join(directory, "packages/gateway/dist/index.js"))).toBe(true);
    expect(readFileSync(join(directory, "packages/gateway/dist/index.js"))).toEqual(compiledBytes);
    expect(readFileSync(compiledEntry)).toEqual(compiledBytes);
    expect(existsSync(join(directory, ".package-stage"))).toBe(false);
    expect(existsSync(join(directory, "packages/cloud-relay/dist/tunnel-client.js"))).toBe(true);
    const entryMode = statSync(join(directory, "packages/gateway/dist/index.js")).mode;
    if (process.platform === "win32") expect(entryMode & 0o200).toBe(0o200);
    else expect(entryMode & 0o777).toBe(0o644);
    if (process.platform !== "win32")
      expect(statSync(join(directory, "packages/gateway")).mode & 0o777).toBe(0o755);
    const schemaVersionModule = join(directory, "packages/gateway/dist/data/schema-version.js");
    expect(existsSync(schemaVersionModule)).toBe(true);
    const isolatedDirectory = mkdtempSync(join(tmpdir(), "omnesis-schema-version-"));
    temporaryDirectories.push(isolatedDirectory);
    const isolatedSchemaVersionModule = join(isolatedDirectory, "schema-version.mjs");
    copyFileSync(schemaVersionModule, isolatedSchemaVersionModule);
    expect(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import(${JSON.stringify(pathToFileURL(isolatedSchemaVersionModule).href)}).then((module) => process.stdout.write(String(module.LATEST_SCHEMA_VERSION)))`,
        ],
        { encoding: "utf8" },
      ),
    ).toBe(String(LATEST_SCHEMA_VERSION));
    expect(existsSync(join(directory, "packages/gateway/portal/index.html"))).toBe(true);
    expect(files.some((file) => file.includes("/src/"))).toBe(false);
    expect(files.some((file) => /\.(?:test|e2e)\./u.test(file))).toBe(false);

    for (const entry of manifest.packages) {
      const packageJson = JSON.parse(
        readFileSync(join(directory, entry.path, "package.json"), "utf8"),
      );
      expect(JSON.stringify(packageJson)).not.toContain("src/");
    }
  });

  it("refuses to replace any existing output", () => {
    const directory = mkdtempSync(join(tmpdir(), "omnesis-gateway-runtime-existing-"));
    temporaryDirectories.push(directory);

    expect(() => stageRuntime(directory)).toThrow(/must not already exist/u);
    expect(existsSync(directory)).toBe(true);
  });

  it("removes partially staged output after a later package fails without removing build inputs", () => {
    const root = mkdtempSync(join(tmpdir(), "omnesis-gateway-runtime-failure-"));
    temporaryDirectories.push(root);
    const directory = join(root, "staged");
    const [platform] = localRuntimeClosure("@omnesis/platform");

    expect(() =>
      stageRuntime(directory, [
        platform,
        {
          dir: "packages/runtime-missing-fixture",
          pkg: { name: "@omnesis/runtime-missing-fixture" },
        },
      ]),
    ).toThrow(/no dist/u);
    expect(existsSync(directory)).toBe(false);
    expect(existsSync(join(process.cwd(), platform.dir, "dist"))).toBe(true);
  });
});
