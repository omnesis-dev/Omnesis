// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
/**
 * A real CLI that runs past its budget fails with a report of what is still
 * alive and what was seen, so a single occurrence names the process that hangs:
 * whether each Node process in the tree reached its `exit` event, which members
 * of the tree are still running, the output received so far and the elapsed time.
 * The hung tree is then stopped so the run does not wedge.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getOwnedE2EProcess } from "./e2e-owned-process.js";
import type { StartedTailnetCommand, TailnetCommandResult } from "./tailnet-command-processes.js";

const REPO_ROOT = join(import.meta.dirname, "../../../..");
const LISTING_TIMEOUT_MS = 5000;
const STOP_REPORT_TIMEOUT_MS = 8000;
const OUTPUT_TAIL_CHARS = 4000;
const COMMAND_CHARS = 300;

export interface ProcessRow {
  pid: number;
  ppid: number;
  state?: string;
  command: string;
}
export type ProcessLister = () => Promise<ProcessRow[]>;

/**
 * An `--import` preload for every Node process the command starts: each one
 * appends `<pid> <entry> started` when it starts and `<pid> <entry> exit event`
 * when `process.exit()` or the end of its event loop reaches the `exit` event.
 * A process with the second line that is still running is stuck inside exit.
 */
export function exitMarkerPreload(dir: string): { env: NodeJS.ProcessEnv; file: string } {
  const file = join(dir, "exit-markers.log");
  const preload = join(dir, "exit-marker-preload.mjs");
  writeFileSync(
    preload,
    `import { appendFileSync } from "node:fs";
import { basename } from "node:path";
const role = process.argv[1] ? basename(process.argv[1]) : "node";
const note = (line) => {
  try {
    appendFileSync(${JSON.stringify(file)}, process.pid + " " + role + " " + line + "\\n");
  } catch {
    // A marker is diagnostic only; it must never change the command's result.
  }
};
note("started");
process.once("exit", (code) => note("exit event, code " + code));
`,
  );
  const inherited = process.env.NODE_OPTIONS?.trim();
  return {
    file,
    env: {
      NODE_OPTIONS: [inherited, `--import=${JSON.stringify(pathToFileURL(preload).href)}`]
        .filter(Boolean)
        .join(" "),
    },
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Replace checkout, temp and home paths so a report names no machine detail. */
export function redactPaths(text: string): string {
  let result = text;
  for (const [path, label] of [
    [REPO_ROOT, "<repo>"],
    [tmpdir(), "<tmp>"],
    [homedir(), "<home>"],
  ] as const) {
    if (path.length < 2) continue;
    const flags = process.platform === "win32" ? "giu" : "gu";
    result = result.replace(new RegExp(escapeRegExp(path), flags), label);
    const slashed = path.replaceAll("\\", "/");
    if (slashed !== path) result = result.replace(new RegExp(escapeRegExp(slashed), flags), label);
  }
  return result;
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: LISTING_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

/** Every process on the host, read with PowerShell on Windows and `ps` elsewhere. */
export async function listHostProcesses(): Promise<ProcessRow[]> {
  if (process.platform === "win32") {
    const json = await run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
    ]);
    const parsed = JSON.parse(json) as
      | { ProcessId: number; ParentProcessId: number; Name: string; CommandLine: string | null }[]
      | { ProcessId: number; ParentProcessId: number; Name: string; CommandLine: string | null };
    return (Array.isArray(parsed) ? parsed : [parsed]).map((row) => ({
      pid: row.ProcessId,
      ppid: row.ParentProcessId,
      command: row.CommandLine ?? row.Name,
    }));
  }
  const text = await run("ps", ["-A", "-o", "pid=,ppid=,stat=,args="]);
  return text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(line);
    return match
      ? [{ pid: Number(match[1]), ppid: Number(match[2]), state: match[3], command: match[4]! }]
      : [];
  });
}

/** The given roots that still exist, and all of their descendants. */
export function processTree(rows: readonly ProcessRow[], roots: Iterable<number>): ProcessRow[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const found = new Map<number, ProcessRow>();
  const queue = [...roots].filter((pid) => byPid.has(pid));
  while (queue.length) {
    const pid = queue.shift()!;
    if (found.has(pid)) continue;
    found.set(pid, byPid.get(pid)!);
    for (const row of rows) if (row.ppid === pid && !found.has(row.pid)) queue.push(row.pid);
  }
  return [...found.values()];
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function tail(label: string, text: string): string {
  const shown = text.length > OUTPUT_TAIL_CHARS ? text.slice(-OUTPUT_TAIL_CHARS) : text;
  const note = shown.length < text.length ? `, last ${shown.length}` : "";
  return `${label} so far (${text.length} chars${note}): ${JSON.stringify(redactPaths(shown))}`;
}

async function bounded<T>(work: Promise<T>, ms: number): Promise<T | "timed out"> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<"timed out">((resolve) => {
        timer = setTimeout(() => resolve("timed out"), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface CliBudgetOptions {
  /** The file `exitMarkerPreload` writes, when the command was started with it. */
  exitMarkers?: string;
  /** Stops the command's whole tree; its outcome is part of the report. */
  stop: () => Promise<void>;
  listProcesses?: ProcessLister;
}

/**
 * Resolve with the command's result, or fail once `budgetMs` has passed with a
 * report of the command's state, after stopping its tree.
 */
export async function withinCliBudget(
  started: StartedTailnetCommand,
  args: readonly string[],
  budgetMs: number,
  options: CliBudgetOptions,
): Promise<TailnetCommandResult> {
  const { child } = started;
  let closed = false;
  child.once("close", () => {
    closed = true;
  });
  let job = "not a Windows Job";
  const jobClosed = (child as { jobClosed?: Promise<void> }).jobClosed;
  if (jobClosed) {
    job = "still open";
    jobClosed.then(
      () => (job = "closed"),
      (error: unknown) => (job = `closed with an error (${describeError(error)})`),
    );
  }
  const outcome = await bounded(started.result, budgetMs);
  if (outcome !== "timed out") return outcome;

  const lines = [
    `real CLI ${args.join(" ")} did not finish within the shared boot budget (${budgetMs} ms)`,
    `elapsed: ${Math.round(performance.now() - started.startedAt)} ms since spawn`,
  ];
  const owned = getOwnedE2EProcess(child);
  lines.push(
    `spawned process ${child.pid ?? "?"} (${owned ? "Windows Job host" : "the CLI"}): ` +
      `exit event ${child.exitCode !== null || child.signalCode !== null ? `received (code ${child.exitCode}, signal ${child.signalCode})` : "not received"}, ` +
      `close ${closed ? "received" : "not received"}`,
  );
  if (owned) {
    const exit = owned.applicationExit;
    lines.push(
      `Job wrapper: CLI pid ${owned.applicationPid ?? "not reported"}, ` +
        (exit
          ? `CLI close reported (code ${exit.code}, signal ${exit.signal})`
          : "no CLI close reported"),
      `Job tree: ${job}`,
    );
  }

  const roots = new Set<number>();
  if (child.pid !== undefined) roots.add(child.pid);
  if (owned?.applicationPid !== undefined) roots.add(owned.applicationPid);
  if (options.exitMarkers) {
    const markers = existsSync(options.exitMarkers)
      ? readFileSync(options.exitMarkers, "utf8").trim()
      : "";
    lines.push(
      "exit markers (pid, entry, event):",
      ...(markers ? markers.split("\n").map((line) => `  ${line}`) : ["  none written"]),
    );
    for (const line of markers.split("\n")) {
      const pid = Number(line.split(" ")[0]);
      if (Number.isInteger(pid) && pid > 0) roots.add(pid);
    }
  }

  try {
    const rows = await bounded((options.listProcesses ?? listHostProcesses)(), LISTING_TIMEOUT_MS);
    if (rows === "timed out") lines.push("still running: process listing timed out");
    else {
      const tree = processTree(rows, roots);
      lines.push(
        `still running in the tree (${tree.length}):`,
        ...(tree.length
          ? tree.map(
              (row) =>
                `  pid ${row.pid} (parent ${row.ppid})${row.state ? ` [${row.state}]` : ""} ${redactPaths(row.command).slice(0, COMMAND_CHARS)}`,
            )
          : ["  none"]),
      );
    }
  } catch (error) {
    lines.push(`still running: process listing failed (${describeError(error)})`);
  }

  const output = started.output();
  lines.push(tail("stdout", output.stdout), tail("stderr", output.stderr));

  try {
    const stopped = await bounded(options.stop(), STOP_REPORT_TIMEOUT_MS);
    lines.push(
      stopped === "timed out"
        ? `cleanup: tree stop still pending after ${STOP_REPORT_TIMEOUT_MS} ms`
        : "cleanup: tree stopped",
    );
  } catch (error) {
    lines.push(`cleanup: tree stop failed (${describeError(error)})`);
  }
  throw new Error(lines.join("\n"));
}
