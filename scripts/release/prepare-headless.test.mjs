// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { acquireNodeArchive, nodeArchiveSpec, NODE_RUNTIME } from "../desktop/node-runtime.mjs";
import { archiveRuntime } from "../runtime/archive.mjs";
import { installHeadlessTools, prepareHeadless } from "../runtime/prepare-headless.mjs";

const roots = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "omnesis-headless-"));
  roots.push(root);
  return root;
}
function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("both supported systems have independent pinned Node downloads for each CPU", () => {
  const hashes = new Set();
  for (const platform of ["linux", "darwin"]) {
    for (const architecture of ["x64", "arm64"]) {
      const { url, sha256 } = nodeArchiveSpec(architecture, platform);
      expect(url).toBe(
        `https://nodejs.org/download/release/v${NODE_RUNTIME.version}/node-v${NODE_RUNTIME.version}-${platform}-${architecture}.tar.gz`,
      );
      expect(sha256).toMatch(/^[a-f0-9]{64}$/u);
      hashes.add(sha256);
    }
  }
  expect(hashes.size).toBe(4);
  expect(() => nodeArchiveSpec("arm64", "win32")).toThrow(/Unsupported/);
  expect(() => nodeArchiveSpec("__proto__", "linux")).toThrow(/Unsupported/);
});

test("never falls back to the host Node on a corrupt Linux cache hit", async () => {
  const cache = fixture();
  const spec = nodeArchiveSpec("arm64", "linux");
  put(join(cache, spec.filename), "not the pinned runtime");
  await expect(
    acquireNodeArchive(
      "arm64",
      cache,
      () => {
        throw new Error("Unexpected download");
      },
      "linux",
    ),
  ).rejects.toThrow(/checksum mismatch/);
});

test("existing output belongs to the previous build", async () => {
  const output = fixture();
  put(join(output, "keep"), "unchanged");
  await expect(prepareHeadless({ output })).rejects.toThrow(/already exist/);
  expect(readFileSync(join(output, "keep"), "utf8")).toBe("unchanged");
});

test.skipIf(process.platform === "win32")(
  "the archived launcher survives relocation and package-manager aliases with no system Node",
  async () => {
    const home = fixture();
    const target = join(home, "prepared");
    const dist = join(home, "distribution");
    // The fake Node records its arguments and authority without executing the CLI.
    put(join(dist, "bin/node"), '#!/bin/sh\nprintf "%s\\n" "$0" "$@" "$OMNESIS_RUNTIME_MODE"\n');
    put(join(dist, "LICENSE"), "fixture");
    for (const command of ["npm", "npx"])
      put(join(dist, "lib/node_modules/npm/bin", command + "-cli.js"), "fixture");
    const pythonCache = "lib/node_modules/npm/node_modules/node-gyp/gyp/__pycache__";
    put(join(dist, pythonCache, "module.pyc"), "build host");
    installHeadlessTools(dist, target);
    expect(existsSync(join(target, pythonCache))).toBe(false);
    put(join(target, "packages/cli/dist/index.js"), "fixture");
    mkdirSync(join(target, "node_modules"));
    symlinkSync("../packages/cli", join(target, "node_modules/omnesis"));
    const archive = join(home, "release.tar.gz");
    await archiveRuntime(target, archive);
    rmSync(target, { recursive: true });
    rmSync(dist, { recursive: true });
    const moved = join(home, "lib", "path with spaces");
    mkdirSync(moved, { recursive: true });
    execFileSync("tar", ["-xzf", archive, "-C", moved]);
    expect(readlinkSync(join(moved, "node_modules/omnesis"))).toBe("../packages/cli");
    expect(JSON.parse(readFileSync(join(moved, "omnesis-distribution.json"), "utf8"))).toEqual({
      format: 1,
      method: "archive",
    });
    const alias = join(home, "omnesis");
    symlinkSync("lib/path with spaces/bin/omnesis", alias);
    const entry = join(home, "link");
    symlinkSync(alias, entry);
    const output = execFileSync(entry, ["setup", "--name", "a b; $(false)"], {
      cwd: home,
      env: {
        HOME: home,
        PATH: "/nonexistent",
        OMNESIS_TELEMETRY: "off",
        OMNESIS_RUNTIME_MODE: "test",
      },
      encoding: "utf8",
    });
    expect(output.trim().split("\n")).toEqual([
      realpathSync(join(moved, "bin/node")),
      realpathSync(join(moved, "packages/cli/dist/index.js")),
      "setup",
      "--name",
      "a b; $(false)",
      "test",
    ]);
  },
);

test.skipIf(process.platform === "win32")(
  "a Homebrew opt link follows a keg upgrade and stays independent of PATH",
  () => {
    const prefix = fixture();
    const distribution = join(prefix, "node-source");
    put(join(distribution, "LICENSE"), "fixture");
    put(join(distribution, "lib/node_modules/npm/bin/npm-cli.js"), "fixture");
    const command = join(prefix, "bin/omnesis");
    mkdirSync(dirname(command));
    mkdirSync(join(prefix, "opt"));
    const opt = join(prefix, "opt/omnesis");
    symlinkSync("../opt/omnesis/bin/omnesis", command);
    // An unrelated Node on PATH must never take over a registered service.
    put(join(prefix, "bin/node"), "#!/bin/sh\nexit 42\n");
    chmodSync(join(prefix, "bin/node"), 0o755);
    for (const version of ["1.0.0", "1.0.1"]) {
      const keg = join(prefix, "Cellar/omnesis", version);
      const runtime = join(keg, "libexec");
      put(join(distribution, "bin/node"), `#!/bin/sh\nprintf '%s\\n' '${version}' "$1"\n`);
      installHeadlessTools(distribution, runtime);
      mkdirSync(join(keg, "bin"));
      symlinkSync("../libexec/bin/omnesis", join(keg, "bin/omnesis"));
      symlinkSync("../Cellar/omnesis/" + version, opt);
      const output = execFileSync("omnesis", ["--version"], {
        cwd: prefix,
        encoding: "utf8",
        env: {
          PATH: join(prefix, "bin"),
          HOME: prefix,
          OMNESIS_RUNTIME_MODE: "test",
          OMNESIS_TELEMETRY: "off",
        },
      });
      expect(output.trim().split("\n")).toEqual([
        version,
        join(realpathSync(runtime), "packages/cli/dist/index.js"),
      ]);
      rmSync(opt);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "archive digests are independent of timestamps and inherited write permissions",
  async () => {
    const root = fixture(),
      distribution = join(root, "runtime");
    const path = join(distribution, "assets", "nested".repeat(24), "data");
    put(path, Buffer.alloc(131072, 0x31));
    const first = join(root, "first.tar.gz"),
      second = join(root, "second.tar.gz");
    await archiveRuntime(distribution, first);
    chmodSync(path, 0o666);
    utimesSync(path, new Date(2000, 0), new Date(2000, 0));
    await archiveRuntime(distribution, second);
    expect(readFileSync(first)).toEqual(readFileSync(second));
  },
);

test.skipIf(process.platform === "win32")(
  "an archive race has one winner and cannot overwrite an existing file",
  async () => {
    const root = fixture(),
      target = join(root, "target"),
      out = join(root, "out.tgz");
    put(join(target, "bin/omnesis"), "fixture");
    const results = await Promise.allSettled([
      archiveRuntime(target, out),
      archiveRuntime(target, out),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(execFileSync("tar", ["-xOzf", out, "bin/omnesis"], { encoding: "utf8" })).toEqual(
      "fixture",
    );
    await expect(archiveRuntime(target, join(target, "out.tgz"))).rejects.toThrow(/outside/);
  },
);

test.skipIf(process.platform === "win32").each(["missing", "../outside", "absolute"])(
  "the archive refuses %s symlink targets before publication",
  async (mode) => {
    const root = fixture(),
      target = join(root, "runtime"),
      archive = join(root, "release.tar.gz");
    put(join(root, "outside"), "fixture");
    put(join(target, "actual"), "fixture");
    symlinkSync(mode === "absolute" ? join(target, "actual") : mode, join(target, "bad"));
    await expect(archiveRuntime(target, archive)).rejects.toThrow();
    expect(existsSync(archive)).toBe(false);
  },
);
