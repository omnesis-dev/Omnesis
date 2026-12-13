// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import {
  mkdtemp,
  realpath,
  mkdir,
  writeFile,
  readFile,
  lstat,
  chmod,
  symlink,
  rm,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import {
  observeNativePackageStage,
  packageEnvironment,
  ensureNativePackageCache,
  ensureNativeAnalyticsCache,
  createPackageNpmConfigs,
  preserveAnalyticsRestoreReceipt,
  preserveAnalyticsRestoreFailure,
  readAnalyticsRestoreReceipt,
  validateAnalyticsReceiptDestination,
  qualifyNativePackageEvidence,
} from "./native-package.mjs";

test("package processes use pinned Node and an isolated home without inherited account configuration", () => {
  const env = packageEnvironment({
    home: "/fixture/private-home",
    distribution: "/fixture/node",
    temporary: "/fixture/tmp",
    developerDirectory: "/fixture/Xcode/Contents/Developer",
  });
  expect(env).toEqual({
    HOME: "/fixture/private-home",
    PATH: "/fixture/node/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: "/fixture/tmp",
    LANG: "en_US.UTF-8",
    NPM_CONFIG_USERCONFIG: "/fixture/private-home/npm-user.npmrc",
    NPM_CONFIG_GLOBALCONFIG: "/fixture/private-home/npm-global.npmrc",
    DEVELOPER_DIR: "/fixture/Xcode/Contents/Developer",
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "0",
    OMNESIS_E2E_DESKTOP_COMPOSITION_SMOKE: "1",
  });
});

const posixTest = test.skipIf(process.platform === "win32");

async function scratchFixture() {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "omnesis-package-cache-")));
  await chmod(scratch, 0o700);
  await writeFile(join(scratch, ".omnesis-desktop-scratch"), "desktop-native-v1\n", {
    mode: 0o600,
  });
  return scratch;
}

posixTest(
  "the bridge's pre-created cache is reused without replacing identity or existing content",
  async () => {
    const scratch = await scratchFixture();
    try {
      const cache = join(scratch, "package-cache");
      await mkdir(cache, { mode: 0o700 });
      await writeFile(join(cache, "invented-cache-receipt"), "invented pinned cache content", {
        mode: 0o600,
      });
      const before = await lstat(cache, { bigint: true });
      expect(await ensureNativePackageCache(scratch)).toBe(cache);
      expect(await ensureNativePackageCache(scratch)).toBe(cache);
      const after = await lstat(cache, { bigint: true });
      expect([after.dev, after.ino, after.mode]).toEqual([before.dev, before.ino, before.mode]);
      expect(await readFile(join(cache, "invented-cache-receipt"), "utf8")).toBe(
        "invented pinned cache content",
      );
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

posixTest("a missing cache is created privately in the marked owned scratch", async () => {
  const scratch = await scratchFixture();
  try {
    const cache = await ensureNativePackageCache(scratch);
    const info = await lstat(cache);
    expect(info.isDirectory()).toBe(true);
    expect(info.mode & 0o777).toBe(0o700);
    expect(info.uid).toBe(process.getuid());
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

posixTest.each(["file", "symlink", "public-directory"])(
  "cache conflict %s is refused without adoption or chmod",
  async (kind) => {
    const scratch = await scratchFixture();
    try {
      const cache = join(scratch, "package-cache");
      if (kind === "file") await writeFile(cache, "invented existing file", { mode: 0o600 });
      if (kind === "symlink") {
        const outside = join(scratch, "other-owned-directory");
        await mkdir(outside, { mode: 0o700 });
        await symlink(outside, cache);
      }
      if (kind === "public-directory") {
        await mkdir(cache, { mode: 0o700 });
        await chmod(cache, 0o755);
      }
      const before = await lstat(cache, { bigint: true });
      await expect(ensureNativePackageCache(scratch)).rejects.toThrow("private owned canonical");
      const after = await lstat(cache, { bigint: true });
      expect([after.dev, after.ino, after.mode]).toEqual([before.dev, before.ino, before.mode]);
      if (kind === "file") expect(await readFile(cache, "utf8")).toBe("invented existing file");
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

posixTest("unclaimed or aliased scratch cannot create a package cache", async () => {
  const scratch = await scratchFixture();
  const alias = scratch + "-alias";
  try {
    await symlink(scratch, alias);
    await expect(ensureNativePackageCache(alias)).rejects.toThrow("private owned canonical");
    await rm(join(scratch, ".omnesis-desktop-scratch"));
    await expect(ensureNativePackageCache(scratch)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(scratch, "package-cache"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(alias, { force: true });
    await rm(scratch, { recursive: true, force: true });
  }
});

posixTest(
  "npm config layers are distinct empty exclusive private files in the attempt home",
  async () => {
    const home = await scratchFixture();
    try {
      const paths = await createPackageNpmConfigs(home);
      expect(paths.userConfig).not.toBe(paths.globalConfig);
      for (const path of Object.values(paths)) {
        expect(dirname(path)).toBe(home);
        expect(await readFile(path, "utf8")).toBe("");
        const info = await lstat(path);
        expect(info.isFile()).toBe(true);
        expect(info.nlink).toBe(1);
        expect(info.mode & 0o777).toBe(0o600);
        expect(info.uid).toBe(process.getuid());
      }
      await writeFile(paths.userConfig, "invented existing config", { flag: "w" });
      await expect(createPackageNpmConfigs(home)).rejects.toMatchObject({ code: "EEXIST" });
      expect(await readFile(paths.userConfig, "utf8")).toBe("invented existing config");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

posixTest.each(["absent", "bogus"])(
  "actual sibling npm config loader ignores %s launcher metadata without install or network",
  async (launcher) => {
    expect(Number(process.versions.node.split(".")[0])).toBe(24);
    vi.stubEnv("npm_execpath", launcher === "absent" ? undefined : "/example/not-npm-cli.js");
    // npm ships beside the distribution's Node executable.
    const npmCli = await realpath(join(dirname(process.execPath), "npm"));
    const home = await scratchFixture();
    try {
      const paths = await createPackageNpmConfigs(home);
      const temporary = join(home, "tmp");
      await mkdir(temporary, { mode: 0o700 });
      const env = packageEnvironment({
        home,
        temporary,
        distribution: resolve(dirname(process.execPath), ".."),
      });
      const output = execFileSync(
        process.execPath,
        [npmCli, "config", "get", "userconfig", "globalconfig", "--offline", "--ignore-scripts"],
        { cwd: home, env, encoding: "utf8", timeout: 10000 },
      );
      expect(output.trim().split(/\r?\n/)).toEqual([
        `userconfig=${paths.userConfig}`,
        `globalconfig=${paths.globalConfig}`,
      ]);
      expect(await readFile(paths.userConfig, "utf8")).toBe("");
      expect(await readFile(paths.globalConfig, "utf8")).toBe("");
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  },
);

posixTest(
  "package evidence waits for joined services and preserves raw portable output",
  async () => {
    const { qualifyNativePackageEvidence } = await import("./native-package.mjs");
    const root = await scratchFixture();
    const artifact = join(root, "evidence");
    await mkdir(artifact, { mode: 0o700 });
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const runtime = await packageAnalyticsFixture(root, artifact);
    const options = {
      artifact,
      runtime,
      architecture: "arm64",
      version: "0.8.1",
      output: root,
      env: {},
    };
    let pending;
    try {
      pending = qualifyNativePackageEvidence(options, async (args) => {
        expect(args.runtime).toBe(options.runtime);
        expect(args.artifact).toBe(join(artifact, "services"));
        expect(args.work).toBe(join(root, "services-state"));
        await mkdir(args.artifact, { mode: 0o700 });
        await writeFile(join(args.artifact, "raw-service-inventory"), "invented test receipt");
        entered.resolve();
        await release.promise;
      });
      await entered.promise;
      await expect(lstat(join(artifact, "qualification.json"))).rejects.toThrow();
      release.resolve();
      await pending;
      expect(
        JSON.parse(await readFile(join(artifact, "qualification.json"), "utf8")),
      ).toMatchObject({
        compositionServicesSmoke: "passed",
        runtimeSmoke: "passed",
        assembledRuntimeSmoke: "passed",
      });
      expect(await readFile(join(artifact, "services/raw-service-inventory"), "utf8")).toBe(
        "invented test receipt",
      );
    } finally {
      release.resolve();
      await pending;
      await rm(root, { recursive: true, force: true });
    }
  },
);

posixTest("uncertain service closure never publishes successful package evidence", async () => {
  const { qualifyNativePackageEvidence } = await import("./native-package.mjs");
  const root = await scratchFixture();
  const artifact = join(root, "evidence");
  await mkdir(artifact, { mode: 0o700 });
  const runtime = await packageAnalyticsFixture(root, artifact);
  try {
    await expect(
      qualifyNativePackageEvidence({ artifact, runtime, output: root }, async () => {
        throw Object.assign(new Error("owned uncertain join"), { cleanupFailure: "fixture" });
      }),
    ).rejects.toMatchObject({ cleanupFailure: "fixture" });
    await expect(lstat(join(artifact, "qualification.json"))).rejects.toThrow();
    expect((await lstat(artifact)).isDirectory()).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

posixTest(
  "qualification child overrides caller production telemetry intent without changing its environment",
  async () => {
    const { qualifyNativePackageEvidence } = await import("./native-package.mjs");
    const root = await scratchFixture();
    const artifact = join(root, "evidence");
    await mkdir(artifact, { mode: 0o700 });
    const runtime = await packageAnalyticsFixture(root, artifact);
    const env = {
      OMNESIS_RUNTIME_MODE: "production",
      OMNESIS_TELEMETRY: "1",
      OMNESIS_E2E_DESKTOP_COMPOSITION_SMOKE: "0",
    };
    try {
      await qualifyNativePackageEvidence({ artifact, runtime, output: root, env }, async (args) => {
        const output = execFileSync(
          process.execPath,
          [
            "-e",
            "process.stdout.write(JSON.stringify([process.env.OMNESIS_RUNTIME_MODE,process.env.OMNESIS_TELEMETRY,process.env.OMNESIS_E2E_DESKTOP_COMPOSITION_SMOKE]))",
          ],
          { env: args.env, encoding: "utf8", timeout: 5000 },
        );
        expect(JSON.parse(output)).toEqual(["test", "0", "1"]);
      });
      expect(env).toEqual({
        OMNESIS_RUNTIME_MODE: "production",
        OMNESIS_TELEMETRY: "1",
        OMNESIS_E2E_DESKTOP_COMPOSITION_SMOKE: "0",
      });
      expect(await readFile(join(artifact, "qualification.json"), "utf8")).not.toContain(
        "OMNESIS_",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

const compiledProof = {
  format: 1,
  compiledEntry: true,
  staticModule: true,
  sourceUnchanged: true,
  keyedRowsAndConstraints: true,
  encryptedPrivateOutputs: true,
  authenticatedStagingRemoved: true,
  nativeDataFdMatched: true,
};
const processProof = (role) => ({
  format: 1,
  role,
  rootClosed: true,
  treeJoined: true,
  code: 0,
  forced: false,
});
async function privateJSON(path, value) {
  await writeFile(path, JSON.stringify(value), { mode: 0o600 });
}
async function packageAnalyticsFixture(root, artifact) {
  const runtime = join(root, "real-runtime");
  await mkdir(runtime, { mode: 0o700 });
  const manifest = JSON.stringify({ format: 1, architecture: "arm64", inventory: [] });
  await writeFile(join(runtime, "desktop-runtime.json"), manifest);
  await privateJSON(join(artifact, "analytics-restore.json"), {
    format: 1,
    scope: "compiled-analytics-restore",
    architecture: "arm64",
    runtimeManifestSha256: createHash("sha256").update(manifest).digest("hex"),
    source: processProof("source"),
    target: processProof("target"),
    qualification: compiledProof,
  });
  return runtime;
}
async function exportFixture() {
  const root = await scratchFixture(),
    output = join(root, "package-1-1");
  await mkdir(output, { mode: 0o700 });
  const runtime = join(output, "runtime"),
    home = join(output, "home"),
    artifact = join(root, "evidence/package-1-1");
  for (const path of [
    runtime,
    home,
    join(root, "evidence"),
    artifact,
    join(home, "database-fixture"),
    join(home, "database-fixture/analytics-restore"),
  ])
    await mkdir(path, { mode: 0o700 });
  const manifest = JSON.stringify({ format: 1, architecture: "arm64", inventory: [] });
  await writeFile(join(runtime, "desktop-runtime.json"), manifest);
  await privateJSON(join(home, "analytics-restore-source-process.json"), processProof("source"));
  await privateJSON(join(home, "analytics-restore-target-process.json"), processProof("target"));
  await privateJSON(
    join(home, "database-fixture/analytics-restore/qualification.json"),
    compiledProof,
  );
  return {
    root,
    artifact,
    runtime,
    home,
    destination: join(artifact, "analytics-restore.json"),
    manifestSha256: createHash("sha256").update(manifest).digest("hex"),
  };
}

posixTest(
  "compiled joined facts survive private smoke-home removal outside the sealed inventory",
  async () => {
    const f = await exportFixture();
    try {
      const before = await readFile(join(f.runtime, "desktop-runtime.json"));
      await preserveAnalyticsRestoreReceipt(f);
      await rm(f.home, { recursive: true });
      const receipt = await readAnalyticsRestoreReceipt(f);
      expect(receipt).toMatchObject({
        scope: "compiled-analytics-restore",
        runtimeManifestSha256: f.manifestSha256,
        source: processProof("source"),
        target: processProof("target"),
        qualification: compiledProof,
      });
      expect((await lstat(f.destination)).mode & 0o777).toBe(0o600);
      expect(await readFile(join(f.runtime, "desktop-runtime.json"))).toEqual(before);
      const text = await readFile(f.destination, "utf8");
      expect(text).not.toContain(f.root);
      expect(text).not.toContain("invented-private-value");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

posixTest.each([
  "unjoined",
  "forced",
  "nonzero",
  "extra-secret",
  "duplicate-key",
  "oversize",
  "symlink",
  "manifest-changed",
])(
  "export refuses %s facts without successful evidence or deleting its private inputs",
  async (kind) => {
    const f = await exportFixture();
    try {
      const path = join(f.home, "analytics-restore-target-process.json");
      const target = processProof("target");
      if (kind === "unjoined") target.treeJoined = false;
      if (kind === "forced") target.forced = true;
      if (kind === "nonzero") target.code = 1;
      if (kind === "extra-secret") target.secret = "invented-private-value";
      await privateJSON(path, target);
      if (kind === "duplicate-key")
        await writeFile(path, JSON.stringify(target).replace('"code":0', '"code":1,"code":0'));
      if (kind === "oversize") await writeFile(path, "x".repeat(4097));
      if (kind === "symlink") {
        await rm(path);
        await symlink(join(f.home, "analytics-restore-source-process.json"), path);
      }
      if (kind === "manifest-changed")
        await writeFile(
          join(f.runtime, "desktop-runtime.json"),
          JSON.stringify({ architecture: "arm64", changed: true }),
        );
      await expect(preserveAnalyticsRestoreReceipt(f)).rejects.toMatchObject({
        cleanupFailure: "analytics-restore-evidence",
      });
      await expect(lstat(f.destination)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await lstat(f.home)).mode & 0o777).toBe(0o700);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

posixTest(
  "output authority rejects arbitrary, duplicate and aliased destinations without adoption",
  async () => {
    const f = await exportFixture();
    const alias = f.root + "-alias";
    try {
      await expect(
        validateAnalyticsReceiptDestination(f.runtime, join(f.root, "other.json")),
      ).rejects.toThrow("destination refused");
      await symlink(f.root, alias);
      await expect(
        validateAnalyticsReceiptDestination(
          join(alias, "package-1-1/runtime"),
          join(alias, "evidence/package-1-1/analytics-restore.json"),
        ),
      ).rejects.toThrow("private owned canonical");
      await writeFile(f.destination, "invented prior evidence", { mode: 0o600 });
      await expect(preserveAnalyticsRestoreReceipt(f)).rejects.toMatchObject({
        cleanupFailure: "analytics-restore-evidence",
      });
      expect(await readFile(f.destination, "utf8")).toBe("invented prior evidence");
    } finally {
      await rm(alias, { force: true });
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

posixTest(
  "changed analytics facts during service qualification prevent final package success",
  async () => {
    const root = await scratchFixture(),
      artifact = join(root, "evidence");
    await mkdir(artifact, { mode: 0o700 });
    const runtime = await packageAnalyticsFixture(root, artifact);
    try {
      await expect(
        qualifyNativePackageEvidence({ artifact, runtime, output: root }, async () => {
          const receipt = JSON.parse(
            await readFile(join(artifact, "analytics-restore.json"), "utf8"),
          );
          receipt.target.treeJoined = false;
          await privateJSON(join(artifact, "analytics-restore.json"), receipt);
        }),
      ).rejects.toThrow("process refused");
      await expect(lstat(join(artifact, "qualification.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

posixTest(
  "fine restore failure survives manifest-bound export and home cleanup without becoming success",
  async () => {
    const f = await exportFixture();
    try {
      const manifest = await readFile(join(f.runtime, "desktop-runtime.json"));
      const target = { ...processProof("target"), code: 1 };
      await privateJSON(join(f.home, "analytics-restore-target-process.json"), target);
      const failure = Object.defineProperty(
        new Error("invented-private-key-bearing-error", {
          cause: new Error("invented-private-nested-error"),
        }),
        "analyticsRestoreFailure",
        {
          value: {
            role: "target",
            stage: "analytics-settings",
            errorClass: "Error",
            errorCode: "none",
          },
        },
      );
      await preserveAnalyticsRestoreFailure({ ...f, failure });
      await rm(f.home, { recursive: true });
      const path = join(f.artifact, "analytics-restore-failure.json");
      const text = await readFile(path, "utf8"),
        receipt = JSON.parse(text),
        info = await lstat(path);
      expect(receipt).toEqual({
        format: 1,
        scope: "compiled-analytics-restore-failure",
        runtimeManifestSha256: f.manifestSha256,
        architecture: "arm64",
        role: "target",
        stage: "analytics-settings",
        errorClass: "Error",
        errorCode: "none",
        source: processProof("source"),
        target,
      });
      expect(info.isFile()).toBe(true);
      expect(info.isSymbolicLink()).toBe(false);
      expect(info.mode & 0o777).toBe(0o600);
      expect(info.nlink).toBe(1);
      expect(info.uid).toBe(process.getuid());
      expect(await readFile(join(f.runtime, "desktop-runtime.json"))).toEqual(manifest);
      expect(text).not.toContain(f.root);
      expect(text).not.toContain("invented-private");
      await expect(lstat(f.destination)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readAnalyticsRestoreReceipt(f)).rejects.toThrow("cannot be accepted as success");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

test("package stage observations reject arbitrary content and cannot throw writer failures", () => {
  const lines = [];
  expect(observeNativePackageStage("app-assembly", "entered", (line) => lines.push(line))).toBe(
    true,
  );
  expect(observeNativePackageStage("app-assembly", "returned", (line) => lines.push(line))).toBe(
    true,
  );
  expect(lines).toHaveLength(2);
  const elapsed = lines.map((line, index) => {
    const match =
      /^desktop-package stage=app-assembly event=(entered|returned) elapsedMs=(\d+)\n$/u.exec(line);
    expect(match).not.toBeNull();
    expect(match[1]).toBe(index === 0 ? "entered" : "returned");
    const milliseconds = Number(match[2]);
    expect(Number.isFinite(milliseconds)).toBe(true);
    expect(milliseconds).toBeGreaterThanOrEqual(0);
    return milliseconds;
  });
  expect(elapsed[1]).toBeGreaterThanOrEqual(elapsed[0]);
  for (const [stage, event] of [
    ["invented-private-path-and-key", "entered"],
    ["app-assembly", "invented-error-message"],
    ["app-assembly\nforged-stage", "returned"],
  ]) {
    expect(observeNativePackageStage(stage, event, (line) => lines.push(line))).toBe(false);
  }
  expect(lines).toHaveLength(2);
  const refusedWrite = new Error("Invented observation refusal");
  expect(
    observeNativePackageStage("composition-services", "entered", () => {
      throw refusedWrite;
    }),
  ).toBe(false);
});

posixTest(
  "analytics code cache stays private on the owner home device across scratch retirement",
  async () => {
    const scratch = await scratchFixture();
    const replacement = await scratchFixture();
    const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-package-owner-home-")));
    try {
      await chmod(home, 0o755);
      const cache = await ensureNativeAnalyticsCache(scratch, home);
      expect(cache).toBe(join(home, ".cache/omnesis-desktop-analytics"));
      const before = await lstat(cache, { bigint: true });
      expect(before.dev).toBe((await lstat(home, { bigint: true })).dev);
      expect(before.mode & 0o777n).toBe(0o700n);
      await writeFile(join(cache, "invented-preserved-code"), "invented immutable code", {
        mode: 0o600,
      });
      await rm(scratch, { recursive: true });
      expect(await ensureNativeAnalyticsCache(replacement, home)).toBe(cache);
      const after = await lstat(cache, { bigint: true });
      expect([after.dev, after.ino, after.mode]).toEqual([before.dev, before.ino, before.mode]);
      expect(await readFile(join(cache, "invented-preserved-code"), "utf8")).toBe(
        "invented immutable code",
      );
    } finally {
      await rm(scratch, { recursive: true, force: true });
      await rm(replacement, { recursive: true, force: true });
      await rm(home, { recursive: true, force: true });
    }
  },
);

posixTest.each(["file", "symlink", "public-directory", "writable-parent"])(
  "persistent analytics cache refuses %s without adoption or chmod",
  async (kind) => {
    const scratch = await scratchFixture();
    const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-package-owner-home-")));
    try {
      const parent = join(home, ".cache");
      const cache = join(parent, "omnesis-desktop-analytics");
      await mkdir(parent, { mode: 0o700 });
      if (kind === "file") await writeFile(cache, "invented conflict", { mode: 0o600 });
      if (kind === "symlink") {
        const outside = join(home, "other-owned-directory");
        await mkdir(outside, { mode: 0o700 });
        await symlink(outside, cache);
      }
      if (kind === "public-directory") {
        await mkdir(cache, { mode: 0o700 });
        await chmod(cache, 0o755);
      }
      if (kind === "writable-parent") await chmod(parent, 0o777);
      const observed = kind === "writable-parent" ? parent : cache;
      const before = await lstat(observed, { bigint: true });
      await expect(ensureNativeAnalyticsCache(scratch, home)).rejects.toThrow(
        /canonical|owned|private/,
      );
      const after = await lstat(observed, { bigint: true });
      expect([after.dev, after.ino, after.mode]).toEqual([before.dev, before.ino, before.mode]);
      if (kind === "file") expect(await readFile(cache, "utf8")).toBe("invented conflict");
      if (kind === "writable-parent")
        await expect(lstat(cache)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(scratch, { recursive: true, force: true });
      await rm(home, { recursive: true, force: true });
    }
  },
);

posixTest(
  "unclaimed scratch, aliased home and scratch-contained analytics caches are refused",
  async () => {
    const scratch = await scratchFixture();
    const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-package-owner-home-")));
    const alias = home + "-alias";
    try {
      await symlink(home, alias);
      await expect(ensureNativeAnalyticsCache(scratch, alias)).rejects.toThrow(
        "canonical owned home",
      );
      await expect(ensureNativeAnalyticsCache(scratch, scratch)).rejects.toThrow(
        "must not overlap",
      );
      await rm(join(scratch, ".omnesis-desktop-scratch"));
      await expect(ensureNativeAnalyticsCache(scratch, home)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(lstat(join(home, ".cache"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(alias, { force: true });
      await rm(scratch, { recursive: true, force: true });
      await rm(home, { recursive: true, force: true });
    }
  },
);

posixTest(
  "claimed scratch beneath the analytics cache is refused without changing the retained cache",
  async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-package-owner-home-")));
    try {
      const cache = join(home, ".cache/omnesis-desktop-analytics");
      await mkdir(cache, { recursive: true, mode: 0o700 });
      await writeFile(join(cache, "invented-retained-code"), "invented immutable code", {
        mode: 0o600,
      });
      const scratch = join(cache, "invented-content-key");
      await mkdir(scratch, { mode: 0o700 });
      await writeFile(join(scratch, ".omnesis-desktop-scratch"), "desktop-native-v1\n", {
        mode: 0o600,
      });
      const before = await lstat(cache, { bigint: true });
      const claimed = await lstat(scratch, { bigint: true });
      await expect(ensureNativeAnalyticsCache(scratch, home)).rejects.toThrow("must not overlap");
      const after = await lstat(cache, { bigint: true });
      const retained = await lstat(scratch, { bigint: true });
      expect([after.dev, after.ino, after.mode]).toEqual([before.dev, before.ino, before.mode]);
      expect([retained.dev, retained.ino, retained.mode]).toEqual([
        claimed.dev,
        claimed.ino,
        claimed.mode,
      ]);
      expect(await readFile(join(cache, "invented-retained-code"), "utf8")).toBe(
        "invented immutable code",
      );
      expect(await readFile(join(scratch, ".omnesis-desktop-scratch"), "utf8")).toBe(
        "desktop-native-v1\n",
      );
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
