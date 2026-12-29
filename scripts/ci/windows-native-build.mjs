// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { bootstrapWindowsPlatform } from "../lib/bootstrap-platform.mjs";

/** How often a running step says it is still running, and how long since it last wrote to stderr. */
export const BUILD_HEARTBEAT_MS = 30_000;
/**
 * How long before its limit a step's process tree is recorded. The owned job
 * is terminated at the limit, so the tree has to be read while it still exists.
 */
export const BUILD_TREE_LEAD_MS = 15_000;

/**
 * Every compiler/probe is a finite owned root; uncertainty cannot publish a binary.
 *
 * A step that runs into its limit has to explain itself in the job log: the
 * child's stderr is streamed as it arrives, a heartbeat line records elapsed
 * time and how long the child has been silent, and shortly before the limit
 * the processes under the step are listed, so the failure names what was
 * still running and whether it was using CPU.
 */
export async function runWindowsBuildNode(
  args,
  options,
  {
    processTree = windowsProcessTree,
    report = (line) => process.stderr.write(`${line}\n`),
    heartbeatMs = BUILD_HEARTBEAT_MS,
  } = {},
) {
  const { runWindowsJob } = await bootstrapWindowsPlatform();
  const step = describeBuildStep(args);
  const started = Date.now();
  let lastStderr = started;
  let root;
  let tree;
  const since = (at) => `${Math.round((Date.now() - at) / 1000)}s`;
  const heartbeat = setInterval(
    () =>
      report(
        `[windows-native-build] ${step}: running for ${since(started)}, last stderr ${since(lastStderr)} ago`,
      ),
    heartbeatMs,
  );
  const treeAt =
    options?.timeoutMs === undefined ? undefined : options.timeoutMs - BUILD_TREE_LEAD_MS;
  const treeTimer =
    treeAt > 0
      ? setTimeout(() => {
          tree = recordTree(processTree, root, report, step);
        }, treeAt)
      : undefined;
  let result;
  try {
    result = await runWindowsJob(
      process.execPath,
      args,
      {
        ...options,
        completion: "root",
        stdout: "inherit",
        onStderr: (bytes) => {
          lastStderr = Date.now();
          process.stderr.write(bytes);
        },
      },
      (pid) => {
        root = pid;
      },
    );
  } finally {
    clearInterval(heartbeat);
    clearTimeout(treeTimer);
  }
  if (result.failure || Object.hasOwn(result, "cleanupFailure")) {
    let message = `Windows native build subprocess ${result.failure ?? "cleanup unconfirmed"} (${step})`;
    if (result.failure === "timeout") {
      const limit =
        options?.timeoutMs === undefined
          ? ""
          : ` at its ${Math.round(options.timeoutMs / 1000)}s limit`;
      message +=
        `: stopped${limit} after ${since(started)};` +
        ` its last stderr output was ${since(lastStderr)} before that`;
      const recorded = await tree;
      message += recorded
        ? `\nProcesses under the step ${BUILD_TREE_LEAD_MS / 1000}s before the limit:\n${recorded}`
        : "\nNo process tree was recorded before the limit.";
    }
    const error = new Error(message, { cause: result });
    if (Object.hasOwn(result, "cleanupFailure")) error.cleanupFailure = result.cleanupFailure;
    throw error;
  }
  return result.exitCode ?? 1;
}

/** `node-gyp install`, `node-gyp rebuild`, or the name of the script a probe runs. */
export function describeBuildStep(args) {
  const [entry, command] = args;
  if (!entry) return "node";
  const tool = win32.basename(entry).replace(/\.[cm]?js$/u, "");
  return command && !command.startsWith("-") && !command.includes("/") && !command.includes("\\")
    ? `${tool} ${command}`
    : tool;
}

async function recordTree(processTree, root, report, step) {
  let text;
  try {
    text = root === undefined ? "(the step has no process id)" : await processTree(root);
  } catch (error) {
    text = `(could not list processes: ${error instanceof Error ? error.message : String(error)})`;
  }
  report(
    `[windows-native-build] ${step}: processes ${BUILD_TREE_LEAD_MS / 1000}s before the limit:`,
  );
  report(text);
  return text;
}

/**
 * Descendants of `root`, one per line, indented by depth, with CPU seconds and
 * working set. `processes` is what `Win32_Process` reports.
 */
export function formatProcessTree(processes, root) {
  const children = new Map();
  for (const process of processes) {
    const parent = Number(process.ParentProcessId);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(process);
  }
  const lines = [];
  const seen = new Set();
  const visit = (pid, depth) => {
    for (const process of children.get(pid) ?? []) {
      const id = Number(process.ProcessId);
      if (seen.has(id) || id === pid) continue;
      seen.add(id);
      const cpu = (Number(process.KernelModeTime ?? 0) + Number(process.UserModeTime ?? 0)) / 1e7;
      const memory = Number(process.WorkingSetSize ?? 0) / 1024 ** 2;
      const command = String(process.CommandLine ?? "")
        .replace(/\s+/gu, " ")
        .trim();
      lines.push(
        `${"  ".repeat(depth)}${process.Name} pid ${id} cpu ${cpu.toFixed(1)}s mem ${memory.toFixed(0)} MiB` +
          (command ? ` ${command.length > 240 ? `${command.slice(0, 240)}…` : command}` : ""),
      );
      visit(id, depth + 1);
    }
  };
  visit(Number(root), 0);
  return lines.length > 0 ? lines.join("\n") : `(no processes under pid ${root})`;
}

/** The live descendants of `root`, read through PowerShell's `Win32_Process`. */
export function windowsProcessTree(root, env = process.env) {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.WINDIR;
  if (!systemRoot || !win32.isAbsolute(systemRoot))
    return Promise.reject(new Error("Windows system directory is unavailable"));
  const powershell = win32.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const query =
    "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object " +
    "ProcessId,ParentProcessId,Name,CommandLine,KernelModeTime,UserModeTime,WorkingSetSize)";
  return new Promise((resolve, reject) => {
    execFile(
      powershell,
      ["-NoProfile", "-NonInteractive", "-Command", query],
      { timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolve(formatProcessTree(JSON.parse(stdout), root));
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
  });
}

/**
 * How many times header preparation runs `node-gyp install`. The headers come
 * from nodejs.org, and a download that ends early makes node-gyp exit partway
 * through extraction ("Completion callback never invoked!"), so a failed
 * install is retried from an empty directory before the build gives up.
 */
export const HEADER_INSTALL_ATTEMPTS = 3;
/** The pause before installing the headers again. */
export const HEADER_INSTALL_RETRY_DELAY_MS = 5_000;

/** The caller owns scratch until every operation using these headers positively joins. */
export async function prepareWindowsNodeBuild({
  scratch,
  cwd,
  env,
  arch,
  version,
  nodePath,
  signal,
  run,
  npmEntry,
  headersComplete,
  gypEntry,
  retryDelayMs = HEADER_INSTALL_RETRY_DELAY_MS,
  report = (line) => process.stderr.write(`${line}\n`),
}) {
  signal?.throwIfAborted();
  const nodeGyp = gypEntry(await npmEntry(env, nodePath, cwd));
  const childEnv = { ...env };
  for (const key of Object.keys(childEnv)) {
    if (
      /^npm_(?:package_config_node_gyp|config)_(?:arch|target|target_arch|nodedir|devdir)$/iu.test(
        key,
      )
    )
      delete childEnv[key];
  }
  const devdir = join(scratch, "headers");
  const headers = join(devdir, version);
  const options = { cwd, env: childEnv, signal, timeoutMs: 180_000, completion: "root" };
  // A thrown failure (a timeout, an abort, an unconfirmed cleanup) is not
  // retried: only an install that ended on its own leaves nothing still
  // writing into the directory that the next attempt starts from.
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    const code = await run(
      // Verbose logging names each file as the headers tarball is extracted, so
      // a slow or stalled extraction shows how far it got and when.
      [
        nodeGyp,
        "install",
        version,
        `--devdir=${devdir}`,
        `--arch=${arch}`,
        "--ensure",
        "--loglevel=verbose",
      ],
      options,
    );
    const outcome =
      code !== 0
        ? `exited with code ${code}`
        : (await headersComplete(headers, version, "win32", arch))
          ? undefined
          : "left incomplete headers";
    if (outcome === undefined) break;
    report(
      `[windows-native-build] node-gyp install attempt ${attempt} of ${HEADER_INSTALL_ATTEMPTS} ${outcome}`,
    );
    // `--ensure` accepts whatever an earlier attempt left behind, so every
    // attempt after a failure starts from an empty directory.
    await removeScratch(devdir);
    if (attempt >= HEADER_INSTALL_ATTEMPTS)
      throw new Error(
        `Could not prepare complete headers for the running Node version and architecture after ${HEADER_INSTALL_ATTEMPTS} attempts`,
      );
    if (retryDelayMs > 0) await delay(retryDelayMs, undefined, { signal });
  }
  for (const configuration of ["Release", "Debug"]) {
    await mkdir(join(headers, configuration), { recursive: true });
    await copyFile(join(headers, arch, "node.lib"), join(headers, configuration, "node.lib"));
  }
  childEnv.npm_package_config_node_gyp_arch = arch;
  childEnv.npm_package_config_node_gyp_target = version;
  childEnv.npm_package_config_node_gyp_nodedir = headers;
  return { headers, nodeGyp, options };
}

/** Windows can keep a library in use for a while after the process that loaded it ended. */
export const removeScratch = (path) =>
  rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
