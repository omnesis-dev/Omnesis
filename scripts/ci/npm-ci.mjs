// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Dependency installation must also work before workspace aliases exist.
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { constants, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bootstrapWindowsPlatform } from "../lib/bootstrap-platform.mjs";
import { installParentShutdownHandler } from "../../packages/core/src/parent-shutdown.ts";
import { waitForChild } from "../lib/check-process-runtime.mjs";
import { completeNodeHeaders, installNodeHeaders } from "./node-headers.mjs";

/** npm's own JavaScript entry, never a Windows batch shim or an npm on PATH. */
export async function npmJavaScriptEntry(
  env = process.env,
  nodePath = process.execPath,
  cwd = process.cwd(),
) {
  const candidates = [
    env.npm_execpath,
    join(dirname(nodePath), "node_modules", "npm", "bin", "npm-cli.js"),
    resolve(dirname(nodePath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  // Compare physical paths on both sides: macOS temporary directories and
  // source checkouts can be reached through directory aliases.
  let removableRoot = join(await realpath(cwd), "node_modules");
  try {
    removableRoot = await realpath(removableRoot);
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
  }
  for (const candidate of candidates) {
    if (!candidate || !isAbsolute(candidate) || !/\.[cm]?js$/iu.test(candidate)) continue;
    try {
      if (!(await stat(candidate)).isFile()) continue;
      const entry = await realpath(candidate);
      const local = relative(removableRoot, entry);
      // npm ci removes this tree before running scripts. A CLI inside it
      // cannot safely install itself or survive a retry.
      if (local === "" || (local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local)))
        continue;
      return entry;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
    }
  }
  throw new Error("Cannot locate the JavaScript npm CLI bundled with this Node installation");
}

/** Explicit ownership uncertainty survives wrapping; never infer it from error text. */
export function hasCleanupFailure(error) {
  const pending = [error];
  const seen = new Set();
  while (pending.length) {
    const entry = pending.pop();
    if (
      (typeof entry !== "object" && typeof entry !== "function") ||
      entry === null ||
      seen.has(entry)
    )
      continue;
    seen.add(entry);
    if (Object.hasOwn(entry, "cleanupFailure")) return true;
    if (Object.hasOwn(entry, "cause")) pending.push(entry.cause);
    if (entry instanceof AggregateError) pending.push(...entry.errors);
  }
  return false;
}

export async function runNode(args, { env, cwd, signal, timeoutMs, platform = process.platform }) {
  signal?.throwIfAborted();
  if (platform === "win32") {
    const { runWindowsJob } = await bootstrapWindowsPlatform();
    const result = await runWindowsJob(process.execPath, args, {
      env,
      cwd,
      signal,
      timeoutMs,
      completion: "root",
      stdout: "inherit",
      onStderr: (bytes) => process.stderr.write(bytes),
    });
    if (result.failure || Object.hasOwn(result, "cleanupFailure")) {
      const error = new Error(
        `Dependency subprocess ${result.failure ?? "cleanup unconfirmed"}${result.failureMessage ? `: ${result.failureMessage}` : ""}`,
      );
      if (Object.hasOwn(result, "cleanupFailure")) error.cleanupFailure = result.cleanupFailure;
      throw error;
    }
    return result.exitCode ?? 1;
  }
  const child = spawn(process.execPath, args, { env, cwd, stdio: "inherit", detached: true });
  const signals = new EventEmitter();
  const onAbort = () => signals.emit("SIGTERM");
  const waiting = waitForChild(child, { signalEmitter: signals });
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const timer = setTimeout(onAbort, timeoutMs);
  timer.unref();
  try {
    return await waiting;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export function droppedOptionalPackages(logs, requireOptional = false) {
  const dropped = new Set();
  const lacking = new Set();
  for (const line of logs.split(/\r?\n/u)) {
    const match = / failed optional dependency (.+)$/u.exec(line);
    if (!match) continue;
    const path = match[1].replaceAll("\\", "/");
    if (!requireOptional && /\/node_modules\/smart-whisper(?:\/|$)/u.test(path)) {
      lacking.add("smart-whisper");
      continue;
    }
    const name = path.split("/node_modules/").at(-1);
    if (/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/iu.test(name)) dropped.add(name);
  }
  return { dropped: [...dropped].sort(), lacking: [...lacking].sort() };
}

function positiveInteger(value, fallback, name, allowZero = false) {
  const number = value === undefined || value === "" ? fallback : Number(value);
  if (!Number.isSafeInteger(number) || number < (allowZero ? 0 : 1))
    throw new Error(`Invalid ${name}`);
  return number;
}

/** Optional packages an installation continues without. */
const OPTIONAL_BUILDS = new Set(["ffmpeg-static", "smart-whisper"]);

/** Installed packages of the lock with install scripts of their own, except the optional ones. */
export async function packagesToBuild(cwd) {
  const { packages } = JSON.parse(await readFile(join(cwd, "package-lock.json"), "utf8"));
  const names = new Set();
  for (const [path, record] of Object.entries(packages)) {
    const name = path.split("node_modules/").at(-1);
    if (!record.hasInstallScript || !path.includes("node_modules/") || OPTIONAL_BUILDS.has(name))
      continue;
    if (await isDirectory(join(cwd, path))) names.add(name);
  }
  return [...names].sort();
}

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return false;
    throw error;
  }
}

/**
 * Windows on ARM has no prebuilt usearch, and its sources compile there only with this
 * repository's patch. npm would compile them before the root's postinstall applies it, so the
 * scripts run afterwards, in the order npm uses. ffmpeg-static publishes no ARM build: its x64
 * program runs there through Windows' own emulation, and `audio-decode.ts` looks for it.
 */
async function installThenBuild({ npm, node, cwd, args, requireOptional }) {
  for (const step of [
    () => npm(["ci", "--ignore-scripts", ...args]),
    () => node([join(cwd, "node_modules", "patch-package", "index.js"), "--error-on-fail"]),
    async () => npm(["rebuild", ...(await packagesToBuild(cwd))]),
    () => npm(["run", "postinstall", "--if-present"]),
    () => npm(["run", "prepare", "--if-present"]),
  ]) {
    const code = await step();
    if (code !== 0) return { code, dropped: [], lacking: [] };
  }
  const dropped = [];
  const lacking = [];
  const ffmpeg = join(cwd, "node_modules", "ffmpeg-static");
  if (
    (await isDirectory(ffmpeg)) &&
    (await node([join(ffmpeg, "install.js")], { npm_config_arch: "x64" })) !== 0
  )
    dropped.push("ffmpeg-static");
  if (
    (await isDirectory(join(cwd, "node_modules", "smart-whisper"))) &&
    (await npm(["rebuild", "smart-whisper"])) !== 0
  )
    (requireOptional ? dropped : lacking).push("smart-whisper");
  return { code: 0, dropped, lacking };
}

/** The folders `npm ci` installs into: the root's, and each workspace's own. */
async function installedTrees(cwd) {
  const trees = new Set(["node_modules"]);
  try {
    const { packages } = JSON.parse(await readFile(join(cwd, "package-lock.json"), "utf8"));
    for (const path of Object.keys(packages ?? {})) {
      const [workspace, nested] = path.split(/\/?node_modules\//u, 2);
      if (workspace && nested) trees.add(`${workspace}/node_modules`);
    }
  } catch (error) {
    // npm itself says what is wrong with the lock.
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  return [...trees].map((tree) => join(cwd, tree));
}

const REMOVE_ATTEMPTS = 5;

/**
 * Clear what a failed `npm ci` left behind. npm removes these folders before it installs, and
 * gives up at the first one it can't remove, so a folder Windows still holds would fail every
 * retry. One that stays is moved out of the checkout, or left for npm to report.
 */
export async function clearFailedInstall(
  cwd,
  { output, signal, retryDelayMs, remove = rm, move = rename },
) {
  for (const tree of await installedTrees(cwd)) {
    let problem;
    for (let attempt = 1; attempt <= REMOVE_ATTEMPTS; attempt++) {
      signal?.throwIfAborted();
      try {
        await remove(tree, { recursive: true, force: true });
        problem = undefined;
        break;
      } catch (error) {
        problem = error;
      }
      if (attempt < REMOVE_ATTEMPTS) await sleep(attempt * retryDelayMs, undefined, { signal });
    }
    if (!problem) continue;
    const name = relative(cwd, tree);
    let aside;
    try {
      aside = await mkdtemp(join(dirname(cwd), `${basename(cwd)}.leftovers-`));
      await move(tree, join(aside, "node_modules"));
      output(`Could not remove ${name} (${problem.message}); moved it to ${aside}\n`);
    } catch (error) {
      if (aside) await rm(aside, { recursive: true, force: true });
      output(`Could not remove ${name} (${problem.message}) or move it (${error.message})\n`);
    }
  }
}

/** One isolated header installation, itself retried, precedes all npm retries; it is retained until every child joins. */
export async function npmCi(
  args = [],
  {
    env = process.env,
    cwd = process.cwd(),
    signal,
    run = runNode,
    platform = process.platform,
    arch = process.arch,
    version = process.versions.node,
    nodePath = process.execPath,
    output = (message) => process.stderr.write(message),
  } = {},
) {
  const attempts = positiveInteger(env.NPM_CI_ATTEMPTS, 3, "NPM_CI_ATTEMPTS");
  const retrySeconds = positiveInteger(env.NPM_CI_RETRY_SECONDS, 10, "NPM_CI_RETRY_SECONDS", true);
  const requireOptional = env.NPM_CI_REQUIRE_OPTIONAL === "1";
  const npmCli = await npmJavaScriptEntry(env, nodePath, cwd);
  const nodeGyp = createRequire(pathToFileURL(npmCli)).resolve("node-gyp/bin/node-gyp.js");
  const scratch = await mkdtemp(join(tmpdir(), "omnesis-npm-ci-"));
  const childEnv = { ...env };
  // Keep the hardened source build aligned with npm-ci.sh for smart-whisper.
  if (platform === "linux")
    childEnv.CFLAGS = [env.CFLAGS, "-D_GNU_SOURCE"].filter(Boolean).join(" ");
  // Old npm spellings warn, and inherited cross-build/header settings must
  // not redirect native builds away from this running Node installation.
  for (const key of Object.keys(childEnv)) {
    if (
      /^npm_(?:package_config_node_gyp|config)_(?:arch|target|target_arch|nodedir|devdir)$/iu.test(
        key,
      )
    )
      delete childEnv[key];
  }
  childEnv.npm_package_config_node_gyp_arch = arch;
  childEnv.npm_package_config_node_gyp_target = version;
  childEnv.npm_package_config_node_gyp_devdir = join(scratch, "headers");
  let cleanupConfirmed = true;
  try {
    signal?.throwIfAborted();
    const bundled = resolve(dirname(nodePath), "..");
    let headers = bundled;
    if (platform === "win32" || !(await completeNodeHeaders(bundled, version, platform, arch)))
      headers = await installNodeHeaders({
        nodeGyp,
        devdir: join(scratch, "headers"),
        version,
        platform,
        arch,
        run,
        options: { env: childEnv, cwd, signal, timeoutMs: 180_000, completion: "root" },
        retryDelayMs: retrySeconds * 1000,
        report: (line) => output(`${line}\n`),
      });
    childEnv.npm_package_config_node_gyp_nodedir = headers;
    const logs = join(scratch, "logs");
    let lacking = [];
    for (let attempt = 1; attempt <= attempts; attempt++) {
      signal?.throwIfAborted();
      await rm(logs, { recursive: true, force: true });
      await mkdir(logs);
      const node = (command, extra = {}) =>
        run(command, {
          env: { ...childEnv, ...extra },
          cwd,
          signal,
          timeoutMs: 20 * 60_000,
          completion: "root",
        });
      const npm = (command) => node([npmCli, command[0], "--logs-dir", logs, ...command.slice(1)]);
      let result;
      try {
        result =
          platform === "win32" && arch === "arm64"
            ? await installThenBuild({ npm, node, cwd, args, requireOptional })
            : { code: await npm(["ci", ...args]) };
      } catch (error) {
        if (hasCleanupFailure(error)) throw error;
        signal?.throwIfAborted();
        output(`npm ci subprocess failed: ${error.message}\n`);
        result = { code: 1 };
      }
      const { code } = result;
      let problem = "npm ci failed";
      if (code === 0) {
        if (!result.dropped) {
          const entries = await readdir(logs);
          const text = (
            await Promise.all(
              entries
                .filter((name) => name.endsWith(".log"))
                .map((name) => readFile(join(logs, name), "utf8")),
            )
          ).join("\n");
          Object.assign(result, droppedOptionalPackages(text, requireOptional));
        }
        lacking = result.lacking;
        if (result.dropped.length === 0) {
          if (lacking.length)
            output(
              `::notice::npm ci could not build ${lacking.join(" ")} on this host; this tree runs without it\n`,
            );
          return 0;
        }
        problem = `npm ci dropped optional packages that failed to install: ${result.dropped.join(" ")}`;
      }
      if (attempt === attempts) {
        if (code !== 0) {
          output(`npm ci failed after ${attempt} attempts\n`);
          return 1;
        }
        if (requireOptional) {
          output(`${problem}, after ${attempt} attempts, and this build requires them\n`);
          return 1;
        }
        output(`::warning::${problem}, after ${attempt} attempts; this tree lacks them\n`);
        if (lacking.length)
          output(
            `::notice::npm ci could not build ${lacking.join(" ")} on this host; this tree runs without it\n`,
          );
        return 0;
      }
      output(
        `${problem} (attempt ${attempt} of ${attempts}); retrying in ${attempt * retrySeconds}s\n`,
      );
      await sleep(attempt * retrySeconds * 1000, undefined, { signal });
      await clearFailedInstall(cwd, { output, signal, retryDelayMs: retrySeconds * 100 });
    }
    return 1;
  } catch (error) {
    if (hasCleanupFailure(error)) cleanupConfirmed = false;
    throw error;
  } finally {
    if (cleanupConfirmed) await rm(scratch, { recursive: true, force: true });
  }
}

/** Older Node 24 releases do not expose import.meta.main. */
async function legacyMainEntry() {
  if (!process.argv[1]) return false;
  try {
    return (await realpath(process.argv[1])) === (await realpath(fileURLToPath(import.meta.url)));
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return false;
    throw error;
  }
}

if (import.meta.main ?? (await legacyMainEntry())) {
  const controller = new AbortController();
  let interruptedSignal = "SIGTERM";
  const removeParentShutdown = installParentShutdownHandler(() =>
    controller.abort(new Error("Dependency installation stopped by its owner")),
  );
  const onParentDisconnect = () =>
    controller.abort(new Error("Dependency installation owner disconnected"));
  if (typeof process.send === "function") process.once("disconnect", onParentDisconnect);
  const handlers = new Map(
    ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => [
      signal,
      () => {
        interruptedSignal = signal;
        controller.abort(new Error(`Dependency installation interrupted by ${signal}`));
      },
    ]),
  );
  for (const [signal, handler] of handlers) process.on(signal, handler);
  try {
    process.exitCode = await npmCi(process.argv.slice(2), { signal: controller.signal });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = controller.signal.aborted
      ? 128 + (constants.signals[interruptedSignal] ?? 0)
      : 1;
  } finally {
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
    removeParentShutdown();
    process.removeListener("disconnect", onParentDisconnect);
    if (process.connected) process.disconnect();
  }
}
