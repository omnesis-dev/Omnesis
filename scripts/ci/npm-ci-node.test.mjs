// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { completeNodeHeaders, HEADER_INSTALL_ATTEMPTS } from "./node-headers.mjs";
import {
  clearFailedInstall,
  droppedOptionalPackages,
  hasCleanupFailure,
  npmCi,
  npmJavaScriptEntry,
  runNode,
} from "./npm-ci.mjs";
import { npmCiFixture } from "../test-fixtures/npm-ci-fixture.mjs";
import * as platformBootstrap from "../lib/bootstrap-platform.mjs";
import { childGroupIsAlive } from "../lib/check-process-runtime.mjs";

const roots = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function temporary() {
  const root = mkdtempSync(join(tmpdir(), "npm portable ' spaces "));
  roots.push(root);
  return root;
}

function fixture(actions, options) {
  return npmCiFixture(temporary(), actions, options);
}

function records(path) {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

/** The steps of an installation on Windows on ARM have their own suite below. */
const windowsOnArm = process.platform === "win32" && process.arch === "arm64";

describe("what a failed install leaves behind", () => {
  function checkout() {
    const cwd = join(temporary(), "checkout");
    for (const tree of ["node_modules", "packages/a/node_modules", "packages/b/node_modules"])
      mkdirSync(join(cwd, tree, "left", "dist"), { recursive: true });
    writeFileSync(
      join(cwd, "package-lock.json"),
      JSON.stringify({
        packages: {
          "": {},
          "packages/a": {},
          "node_modules/left": {},
          "node_modules/left/node_modules/deep": {},
          "packages/a/node_modules/left": {},
          "packages/b/node_modules/left": {},
        },
      }),
    );
    return cwd;
  }
  const notEmpty = () =>
    Object.assign(new Error("ENOTEMPTY: directory not empty"), { code: "ENOTEMPTY" });
  const leftovers = (cwd) =>
    readdirSync(dirname(cwd)).filter((name) => name.startsWith("checkout.leftovers-"));
  const trees = (cwd) =>
    ["node_modules", "packages/a/node_modules", "packages/b/node_modules"].filter((tree) =>
      existsSync(join(cwd, tree)),
    );
  const clear = async (cwd, options) => {
    let said = "";
    await clearFailedInstall(cwd, {
      output: (text) => (said += text),
      retryDelayMs: 0,
      ...options,
    });
    return said;
  };

  test("is removed at the root and in each workspace, without a word", async () => {
    const cwd = checkout();
    expect(await clear(cwd)).toBe("");
    expect(trees(cwd)).toEqual([]);
    expect(existsSync(join(cwd, "packages", "a"))).toBe(true);
    expect(leftovers(cwd)).toEqual([]);
  });

  test("is removed once whatever held it lets go", async () => {
    const cwd = checkout();
    let refusals = 3;
    const remove = async (...args) => {
      if (refusals-- > 0) throw notEmpty();
      return rm(...args);
    };
    expect(await clear(cwd, { remove })).toBe("");
    expect(trees(cwd)).toEqual([]);
    expect(leftovers(cwd)).toEqual([]);
  });

  test("is moved out of the checkout when it can't be removed", async () => {
    const cwd = checkout();
    const held = join(cwd, "packages", "a", "node_modules");
    let tries = 0;
    const remove = async (path, options) => {
      if (path !== held) return rm(path, options);
      tries++;
      throw notEmpty();
    };
    const said = await clear(cwd, { remove });
    expect(tries).toBe(5);
    expect(trees(cwd)).toEqual([]);
    const [aside, ...others] = leftovers(cwd);
    expect(others).toEqual([]);
    expect(existsSync(join(dirname(cwd), aside, "node_modules", "left"))).toBe(true);
    expect(said).toContain("Could not remove");
    expect(said).toContain("ENOTEMPTY: directory not empty");
  });

  test("is named, and left to npm, when it can't be moved either", async () => {
    const cwd = checkout();
    const refuse = async () => {
      throw notEmpty();
    };
    const said = await clear(cwd, { remove: refuse, move: refuse });
    expect(said.trim().split("\n")).toHaveLength(3);
    expect(said).toContain("or move it");
    expect(leftovers(cwd)).toEqual([]);
    expect(trees(cwd)).toHaveLength(3);
  });

  test("is cleared without a lock, or with one npm will refuse", async () => {
    const cwd = checkout();
    writeFileSync(join(cwd, "package-lock.json"), "{");
    await clear(cwd);
    expect(trees(cwd)).toEqual(["packages/a/node_modules", "packages/b/node_modules"]);
    rmSync(join(cwd, "package-lock.json"));
    expect(await clear(cwd)).toBe("");
  });

  test.skipIf(windowsOnArm)(
    "is gone before npm installs again, and the failure stays in the output",
    async () => {
      const f = fixture(["litter", "refuse-litter"]);
      const { code, stderr } = await f.start().result;
      expect(code, stderr).toBe(0);
      expect(stderr).toContain("npm ci failed (attempt 1 of 3)");
      expect(records(f.events).filter(({ stage }) => stage === "ci")).toHaveLength(2);
    },
    60_000,
  );
});

describe.skipIf(windowsOnArm)("portable Node CI bootstrap", () => {
  test("prepares exact-version/architecture headers before literal npm invocation in a clean checkout", async () => {
    const f = fixture(["ok"], { clean: true });
    const { result } = f.start(["--no-audit", "one argument & literal"]);
    const outcome = await result;
    expect(outcome.code, outcome.stderr).toBe(0);
    const [headers, ci] = records(f.events);
    expect(headers).toMatchObject({
      stage: "headers",
      version: process.versions.node,
      arch: process.arch,
    });
    expect(ci).toMatchObject({
      stage: "ci",
      headers: headers.root,
      legacy: null,
      target: process.versions.node,
      arch: process.arch,
    });
    expect(ci.args).toEqual([
      "ci",
      "--logs-dir",
      expect.any(String),
      "--no-audit",
      "one argument & literal",
    ]);
    expect(existsSync(dirname(dirname(headers.root)))).toBe(false);
    expect(existsSync(join(f.checkout, "node_modules"))).toBe(false);
  }, 60_000);

  test("Windows explicit nodedir stages the matching import library for Release and Debug", async () => {
    const f = fixture(["ok"], { platform: "win32" });
    let observed = false;
    const code = await npmCi([], {
      platform: "win32",
      arch: "x64",
      nodePath: f.nodePath,
      cwd: f.root,
      env: {
        ...process.env,
        npm_execpath: f.npmCli,
        npm_config_arch: "ia32",
        NPM_PACKAGE_CONFIG_NODE_GYP_TARGET: "1.2.3",
        NPM_PACKAGE_CONFIG_NODE_GYP_NODEDIR: "wrong headers",
      },
      run: (args, options) => {
        expect(options.completion).toBe("root");
        if (realpathSync.native(args[0]) === realpathSync.native(f.npmCli)) {
          observed = true;
          const headers = options.env.npm_package_config_node_gyp_nodedir;
          expect(readFileSync(join(headers, "Release", "node.lib"), "utf8")).toBe(
            "synthetic import library",
          );
          expect(readFileSync(join(headers, "Debug", "node.lib"), "utf8")).toBe(
            "synthetic import library",
          );
          expect(options.env.npm_package_config_node_gyp_arch).toBe("x64");
          expect(options.env.npm_package_config_node_gyp_target).toBe(process.versions.node);
          expect(options.env).not.toHaveProperty("NPM_PACKAGE_CONFIG_NODE_GYP_NODEDIR");
        }
        return new Promise((resolve, reject) =>
          execFile(process.execPath, args, { env: options.env, cwd: options.cwd }, (error) =>
            error ? reject(error) : resolve(0),
          ),
        );
      },
    });
    expect(code).toBe(0);
    expect(observed).toBe(true);
    expect(records(f.events)[0]).toMatchObject({
      stage: "headers",
      arch: "x64",
      version: process.versions.node,
    });
  });

  test.each(["win32", "linux"])(
    "a %s header download that ends early is installed again from an empty directory",
    async (platform) => {
      const f = fixture(["ok"], { platform });
      const installs = [];
      const messages = [];
      const execute = (args, options) =>
        new Promise((resolve, reject) =>
          execFile(process.execPath, args, { env: options.env, cwd: options.cwd }, (error) =>
            error ? reject(error) : resolve(0),
          ),
        );
      const code = await npmCi([], {
        platform,
        arch: "x64",
        nodePath: f.nodePath,
        cwd: f.root,
        env: { ...process.env, npm_execpath: f.npmCli, NPM_CI_RETRY_SECONDS: "0" },
        output: (message) => messages.push(message),
        run: async (args, options) => {
          if (args[1] !== "install") return execute(args, options);
          const devdir = args.find((arg) => arg.startsWith("--devdir=")).slice(9);
          installs.push({ startedWithLeftovers: existsSync(devdir) });
          if (installs.length > 1) return execute(args, options);
          // node-gyp's "Completion callback never invoked!": the tarball stopped
          // partway, leaving some headers extracted and the version header missing.
          const include = join(devdir, args[2], "include", "node");
          mkdirSync(include, { recursive: true });
          writeFileSync(join(include, "node.h"), "header");
          return 6;
        },
      });
      expect(code, messages.join("")).toBe(0);
      expect(installs).toEqual([{ startedWithLeftovers: false }, { startedWithLeftovers: false }]);
      expect(messages).toContain(
        `node-gyp install attempt 1 of ${HEADER_INSTALL_ATTEMPTS} exited with code 6\n`,
      );
      expect(records(f.events).map(({ stage }) => stage)).toEqual(["headers", "ci"]);
    },
  );

  test("gives up on headers that stay incomplete, without running npm ci", async () => {
    const f = fixture(["ok"], { platform: "win32" });
    const messages = [];
    const run = vi.fn(async () => 0);
    await expect(
      npmCi([], {
        platform: "win32",
        arch: "x64",
        nodePath: f.nodePath,
        cwd: f.root,
        env: { ...process.env, npm_execpath: f.npmCli, NPM_CI_RETRY_SECONDS: "0" },
        output: (message) => messages.push(message),
        run,
      }),
    ).rejects.toThrow(
      `Could not prepare complete headers for the running Node version and architecture after ${HEADER_INSTALL_ATTEMPTS} attempts`,
    );
    expect(run).toHaveBeenCalledTimes(HEADER_INSTALL_ATTEMPTS);
    expect(run.mock.calls.every(([args]) => args[1] === "install")).toBe(true);
    expect(messages.at(-1)).toBe(
      `node-gyp install attempt ${HEADER_INSTALL_ATTEMPTS} of ${HEADER_INSTALL_ATTEMPTS} left incomplete headers\n`,
    );
  });

  test.each([
    [["drop", "ok"], {}, 0, 2, "retrying"],
    [["drop", "drop", "drop"], {}, 0, 3, "::warning::"],
    [["drop", "drop", "drop"], { NPM_CI_REQUIRE_OPTIONAL: "1" }, 1, 3, "requires them"],
    [["whisper"], {}, 0, 1, "::notice::"],
    [["fail", "fail", "fail"], {}, 1, 3, "failed after 3 attempts"],
  ])(
    "retains optional-package and retry policy: %j",
    async (actions, env, code, count, message) => {
      const f = fixture(actions);
      const outcome = await f.start([], env).result;
      expect(outcome.code, outcome.stderr).toBe(code);
      expect(outcome.stderr).toContain(message);
      const events = records(f.events);
      expect(events.filter((row) => row.stage === "headers")).toHaveLength(1);
      expect(events.filter((row) => row.stage === "ci")).toHaveLength(count);
    },
    60_000,
  );

  test.each([
    ["windows-job.ts", "runWindowsJob"],
    ["windows-process.ts", "snapshotWindowsProcesses"],
    ["windows-private-file.ts", "readWindowsPrivateFile"],
  ])(
    "platform %s loads with native strip-only Node without workspace aliases",
    async (entry, exported) => {
      const f = fixture(["ok"], { clean: true });
      const root = join(f.checkout, "packages/platform/src");
      writeFileSync(join(root, "after-bootstrap.ts"), "export default 1");
      const script = `import {bootstrapWindowsPlatform} from ${JSON.stringify(pathToFileURL(join(f.checkout, "scripts/lib/bootstrap-platform.mjs")).href)};
      const mod=await bootstrapWindowsPlatform(${JSON.stringify(entry)});if(typeof mod[${JSON.stringify(exported)}]!=='function')process.exit(2);
      try{await import(${JSON.stringify(pathToFileURL(join(root, "after-bootstrap.js")).href)});process.exit(3)}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e}`;
      const child = spawn(
        process.execPath,
        [
          "--no-experimental-transform-types",
          "--experimental-strip-types",
          "--input-type=module",
          "-e",
          script,
        ],
        {
          cwd: f.root,
          env: { ...process.env, NODE_OPTIONS: "" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stderr = "";
      child.stderr.on("data", (bytes) => {
        stderr += bytes;
      });
      const code = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
      expect(code, stderr).toBe(0);
      expect(existsSync(join(f.checkout, "node_modules"))).toBe(false);
    },
  );

  test.each(["shutdown", "disconnect"])(
    "%s joins descendants before deleting isolated headers",
    async (mode) => {
      const f = fixture(["hang"]);
      const { child, result } = f.start();
      let descendant;
      try {
        await vi.waitFor(() => expect(existsSync(f.marker)).toBe(true), { timeout: 30_000 });
        const ready = JSON.parse(readFileSync(f.marker, "utf8"));
        descendant = ready.pid;
        expect(existsSync(ready.headers)).toBe(true);
        if (mode === "disconnect") child.disconnect();
        else child.send({ type: "omnesis.parent-shutdown", version: 1 });
        const outcome = await result;
        expect(outcome.code, outcome.stderr).not.toBe(0);
        expect(childGroupIsAlive({ spawnfile: process.execPath, pid: descendant })).toBe(false);
        // The descendant shares its npm parent's group, so also inspect its PID.
        if (process.platform !== "win32") {
          const { execFileSync } = await import("node:child_process");
          const states = execFileSync("ps", ["-axo", "pid=,stat="], { encoding: "utf8" });
          expect(
            states.split("\n").some((line) => {
              const [p, state] = line.trim().split(/\s+/);
              return Number(p) === descendant && !state.startsWith("Z");
            }),
          ).toBe(false);
        } else expect(() => process.kill(descendant, 0)).toThrow();
        expect(existsSync(dirname(dirname(ready.headers)))).toBe(false);
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          if (child.connected) child.send({ type: "omnesis.parent-shutdown", version: 1 });
          else child.kill("SIGTERM");
        }
        await result;
      }
    },
    60_000,
  );
});

test("optional diagnostics understand Windows separators and never print checkout paths", () => {
  expect(
    droppedOptionalPackages(
      "2 verbose reify failed optional dependency C:\\private\\project\\node_modules\\@scope\\binding\n3 verbose reify failed optional dependency C:\\private\\node_modules\\smart-whisper\\node_modules\\node-addon-api",
    ),
  ).toEqual({ dropped: ["@scope/binding"], lacking: ["smart-whisper"] });
});

describe("Windows on ARM", () => {
  const lock = {
    packages: {
      "": { hasInstallScript: true },
      "node_modules/usearch": { hasInstallScript: true },
      "node_modules/fsevents": { hasInstallScript: true, optional: true },
      "node_modules/plain": {},
      "node_modules/ffmpeg-static": { hasInstallScript: true, optional: true },
      "node_modules/smart-whisper": { hasInstallScript: true, optional: true },
    },
  };
  async function install(failing = [], extraEnv = {}) {
    const f = fixture(["ok"], { platform: "win32" });
    writeFileSync(join(f.root, "package-lock.json"), JSON.stringify(lock));
    for (const name of ["usearch", "ffmpeg-static", "smart-whisper"])
      mkdirSync(join(f.root, "node_modules", name), { recursive: true });
    const steps = [];
    let messages = "";
    const code = await npmCi(["--no-audit"], {
      platform: "win32",
      arch: "arm64",
      nodePath: f.nodePath,
      cwd: f.root,
      env: {
        ...process.env,
        npm_execpath: f.npmCli,
        NPM_CI_ATTEMPTS: "1",
        ...extraEnv,
      },
      output: (message) => (messages += message),
      run: (args, { env }) => {
        const npm = args.indexOf("--logs-dir");
        if (npm < 0 && args[1] === "install")
          return new Promise((resolve, reject) =>
            execFile(process.execPath, args, { env }, (error) =>
              error ? reject(error) : resolve(0),
            ),
          );
        const step =
          npm < 0
            ? args
                .map((arg) => arg.replace(realpathSync(f.root), "").replaceAll("\\", "/"))
                .concat(env.npm_config_arch ?? [])
                .join(" ")
            : [args[npm - 1], ...args.slice(npm + 2)].join(" ");
        steps.push(step);
        return Promise.resolve(failing.includes(step) ? 1 : 0);
      },
    });
    return { code, steps, messages };
  }
  const ffmpeg = "/node_modules/ffmpeg-static/install.js x64";

  test("patches the sources before anything compiles them, and takes the x64 ffmpeg", async () => {
    const { code, steps, messages } = await install();
    expect(steps).toEqual([
      "ci --ignore-scripts --no-audit",
      "/node_modules/patch-package/index.js --error-on-fail",
      "rebuild usearch",
      "run postinstall --if-present",
      "run prepare --if-present",
      ffmpeg,
      "rebuild smart-whisper",
    ]);
    expect({ code, messages }).toEqual({ code: 0, messages: "" });
  });

  test("a failed required build ends the installation", async () => {
    const { code, steps } = await install(["rebuild usearch"]);
    expect(code).toBe(1);
    expect(steps.at(-1)).toBe("rebuild usearch");
  });

  test("optional packages follow the policy of every other platform", async () => {
    const failing = [ffmpeg, "rebuild smart-whisper"];
    const tolerated = await install(failing);
    expect(tolerated.code).toBe(0);
    expect(tolerated.messages).toContain("::warning::");
    expect(tolerated.messages).toContain("could not build smart-whisper");
    const required = await install(failing, { NPM_CI_REQUIRE_OPTIONAL: "1" });
    expect(required.code).toBe(1);
    expect(required.messages).toContain("ffmpeg-static smart-whisper, after 1 attempts");
  });
});

test("partial and wrong-version headers are rejected", async () => {
  const root = temporary();
  mkdirSync(join(root, "include/node"), { recursive: true });
  for (const name of ["node.h", "node_api.h", "common.gypi", "config.gypi"])
    writeFileSync(join(root, "include/node", name), name.endsWith(".gypi") ? "{}" : "header");
  writeFileSync(
    join(root, "include/node/node_version.h"),
    "#define NODE_MAJOR_VERSION 1\n#define NODE_MINOR_VERSION 2\n#define NODE_PATCH_VERSION 3",
  );
  expect(await completeNodeHeaders(root, "24.0.0", "linux", "arm64")).toBe(false);
  expect(await completeNodeHeaders(root, "1.2.3", "win32", "x64")).toBe(false);
  writeFileSync(join(root, "include/node/common.gypi"), "{");
  expect(await completeNodeHeaders(root, "1.2.3", "linux", "arm64")).toBe(false);
});

test("npm CLI resolution never depends on the node_modules tree npm ci will remove", async () => {
  const root = temporary();
  const unstable = join(root, "node_modules/npm/bin/npm-cli.js");
  const stable = join(root, "runtime/node_modules/npm/bin/npm-cli.js");
  for (const entry of [unstable, stable]) {
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "// synthetic CLI");
  }
  expect(
    await npmJavaScriptEntry({ npm_execpath: unstable }, join(root, "runtime/node.exe"), root),
  ).toBe(realpathSync.native(stable));
});

test("a checkout directory alias cannot hide a removable npm CLI", async () => {
  const root = temporary();
  const actual = join(root, "actual");
  const alias = join(root, "alias");
  const unstable = join(actual, "node_modules/npm/bin/npm-cli.js");
  const stable = join(root, "runtime/node_modules/npm/bin/npm-cli.js");
  for (const entry of [unstable, stable]) {
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "// synthetic CLI");
  }
  symlinkSync(actual, alias, "junction");
  expect(
    await npmJavaScriptEntry({ npm_execpath: unstable }, join(root, "runtime/node.exe"), alias),
  ).toBe(realpathSync.native(stable));
});

test.skipIf(windowsOnArm)(
  "the bootstrap executes when invoked through a directory alias",
  async () => {
    const f = fixture(["ok"], { clean: true });
    const alias = join(f.root, "checkout-alias");
    symlinkSync(f.checkout, alias, "junction");
    const result = await new Promise((resolve, reject) =>
      execFile(
        f.nodePath,
        [join(alias, "scripts/ci/npm-ci.mjs"), "--no-audit"],
        { cwd: f.root, env: { ...process.env, npm_execpath: f.npmCli } },
        (error, stdout, stderr) =>
          error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }),
      ),
    );
    expect(result.stderr).not.toContain("Cannot locate");
    expect(records(f.events).map(({ stage }) => stage)).toEqual(["headers", "ci"]);
  },
  60_000,
);

test("importing bootstrap with a nonexistent caller argv never starts installation", async () => {
  const root = temporary();
  const script = `process.argv[1] = ${JSON.stringify(join(root, "missing-caller.mjs"))};
    await import(${JSON.stringify(new URL("./npm-ci.mjs", import.meta.url).href)});
    process.stdout.write("imported without installation");`;
  const result = await new Promise((resolve, reject) =>
    execFile(
      process.execPath,
      ["--input-type=module", "-e", script],
      { cwd: root },
      (error, stdout, stderr) =>
        error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }),
    ),
  );
  expect(result.stdout).toBe("imported without installation");
  expect(result.stderr).toBe("");
});

describe("dependency subprocess ownership", () => {
  test("explicit marker traversal handles cycles and ordinary nested errors", () => {
    const cycle = new Error("fixture cycle");
    cycle.cause = cycle;
    expect(hasCleanupFailure(new AggregateError([cycle, new Error("ordinary")]))).toBe(false);
    cycle.cause = Object.assign(new Error("fixture marker"), { cleanupFailure: undefined });
    expect(hasCleanupFailure(new Error("outer", { cause: cycle }))).toBe(true);
  });
  test.each([
    { exitCode: 0, cleanupFailure: undefined },
    { exitCode: 1, failure: "timeout", cleanupFailure: new Error("fixture join uncertain") },
  ])("rejects and preserves explicit cleanup markers even at exit $exitCode", async (result) => {
    vi.spyOn(platformBootstrap, "bootstrapWindowsPlatform").mockResolvedValue({
      runWindowsJob: async () => result,
    });
    const error = await runNode(["invented-entry.js"], { platform: "win32" }).catch(
      (error) => error,
    );
    expect(error).toBeInstanceOf(Error);
    expect(Object.hasOwn(error, "cleanupFailure")).toBe(true);
    expect(error.cleanupFailure).toBe(result.cleanupFailure);
  });

  test("ordinary joined failures remain unmarked and successes return their exit code", async () => {
    const runWindowsJob = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 1, failure: "spawn" })
      .mockResolvedValueOnce({ exitCode: 0 });
    vi.spyOn(platformBootstrap, "bootstrapWindowsPlatform").mockResolvedValue({ runWindowsJob });
    const error = await runNode([], { platform: "win32" }).catch((error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(Object.hasOwn(error, "cleanupFailure")).toBe(false);
    await expect(runNode([], { platform: "win32" })).resolves.toBe(0);
  });

  test.each(["headers", "npm"])(
    "retains headers and prevents retry after uncertain %s completion",
    async (stage) => {
      const f = fixture(["ok"], { platform: "win32" });
      const marker = Object.assign(new Error("fixture join uncertain"), {
        cleanupFailure: undefined,
      });
      const failure = new AggregateError([
        new Error("joined unrelated failure"),
        new Error("wrapped", { cause: marker }),
      ]);
      let scratch;
      let failures = 0;
      try {
        await expect(
          npmCi([], {
            platform: "win32",
            nodePath: f.nodePath,
            cwd: f.root,
            env: {
              ...process.env,
              npm_execpath: f.npmCli,
              NPM_CI_ATTEMPTS: "3",
              NPM_CI_RETRY_SECONDS: "0",
            },
            output: () => {},
            run: async (args, options) => {
              scratch = dirname(options.env.npm_package_config_node_gyp_devdir);
              if (args[1] === "install" && stage === "npm") {
                await new Promise((resolve, reject) =>
                  execFile(
                    process.execPath,
                    args,
                    { env: options.env, cwd: options.cwd },
                    (error) => (error ? reject(error) : resolve()),
                  ),
                );
                return 0;
              }
              failures++;
              throw failure;
            },
          }),
        ).rejects.toBe(failure);
        expect(failures).toBe(1);
        expect(existsSync(scratch)).toBe(true);
        if (stage === "npm")
          expect(
            existsSync(join(scratch, "headers", process.versions.node, "include/node/node.h")),
          ).toBe(true);
      } finally {
        if (scratch) rmSync(scratch, { recursive: true, force: true });
      }
    },
  );
});
