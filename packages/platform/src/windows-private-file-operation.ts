// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { bootstrapWindowsWorker, windowsFilesystemInvocation } from "./windows-job.js";
import { prepareWindowsNativeWorker } from "./windows-worker-cache.js";
import { runWindowsOwnedProcessSync, type WindowsJobResult } from "./windows-owned-process.js";
const COMMIT = Buffer.from("\0OMNESIS_PRIVATE_COMMIT_V1\0", "ascii");

export interface WindowsPrivateExactNames {
  exactBasename?: string;
  exactParentBasename?: string;
}
export interface WindowsPrivatePath {
  path: string;
  kind: "file" | "directory";
}
export interface WindowsPrivatePathStatus {
  private: boolean;
  fixed: boolean;
  error?: "EPRIVATE";
}
export type Operation =
  | {
      action: "create" | "atomic";
      path: string;
      length: number;
      readOnly: boolean;
      staging?: string;
      receipt?: boolean;
      replaceExisting?: boolean;
    }
  | { action: "storage-directory"; path: string }
  | { action: "claim-guard"; path: string; record: string; pid: number }
  | { action: "volume"; path: string }
  | { action: "directory-flags"; paths: readonly string[] }
  | { action: "nearby-services"; type: string; milliseconds: number }
  | { action: "cleanup"; path: string; identity: string }
  | { action: "copy-private"; path: string; source: string }
  | { action: "regular-prefix"; path: string; limit: number }
  | ({
      action: "read";
      path: string;
      limit: number;
      privateInput?: boolean;
    } & WindowsPrivateExactNames)
  | { action: "input-identity"; path: string }
  | ({ action: "delete"; path: string } & WindowsPrivateExactNames)
  | { action: "inspect"; paths: readonly WindowsPrivatePath[]; repair: boolean; protect?: boolean };

export function privateFileInvocation(
  operation: Operation,
  input?: Uint8Array,
  complete = true,
  budget: number | null = 30_000,
): { command: string; args: readonly string[]; input: Buffer; timeoutMs: number | undefined } {
  prepareWindowsNativeWorker(bootstrapWindowsWorker);
  const started = performance.now();
  const paths =
    operation.action === "inspect"
      ? operation.paths.map((entry) => entry.path)
      : operation.action === "directory-flags"
        ? [...operation.paths]
        : operation.action === "copy-private"
          ? [operation.path, operation.source]
          : operation.action === "claim-guard"
            ? [operation.path, operation.record]
            : operation.action === "nearby-services"
              ? [operation.type]
              : [operation.path];
  if (operation.action === "read" || operation.action === "delete") {
    if (operation.exactBasename !== undefined) paths.push(operation.exactBasename);
    if (operation.exactParentBasename !== undefined) paths.push(operation.exactParentBasename);
  } else if (
    (operation.action === "create" || operation.action === "atomic") &&
    operation.staging !== undefined
  ) {
    paths.push(operation.staging);
  }
  // JSON preserves lone UTF-16 surrogates, while Node filesystem paths replace
  // them during UTF-8 encoding. Refuse names that could identify different files.
  if (paths.length > 5000 || paths.some((path) => !path.isWellFormed() || path.includes("\0")))
    throw new Error("Invalid private file path");
  const metadata = Buffer.from(JSON.stringify(operation), "utf8");
  if (metadata.length > 2097152) throw new Error("Private file operation is too large");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(metadata.length);
  const remaining = (): number | undefined => {
    const timeoutMs =
      budget === null ? undefined : Math.floor(budget - (performance.now() - started));
    if (timeoutMs !== undefined && timeoutMs <= 0) {
      privateFileResultBytes({
        exitCode: null,
        signal: null,
        stdout: Buffer.alloc(0),
        stderr: "",
        failure: "timeout",
      });
    }
    return timeoutMs;
  };
  const { command, args } = windowsFilesystemInvocation(remaining());
  // The native Job launcher quotes each argument, including the executable.
  if (command.length + 3 + args.reduce((size, arg) => size + arg.length + 3, 0) > 32767) {
    throw new Error("Windows private helper command line is too large");
  }
  const commit =
    complete && (operation.action === "create" || operation.action === "atomic")
      ? COMMIT
      : Buffer.alloc(0);
  const framed = Buffer.concat([length, metadata, Buffer.from(input ?? []), commit]);
  return {
    command,
    args,
    timeoutMs: remaining(),
    input: framed,
  };
}
/** How a helper run ended without a native verdict, for the error a caller logs. */
function describeHelperFailure(result: WindowsJobResult): string {
  if (result.failure !== "timeout") return `helper ${result.failure}`;
  return result.helperExitedAfterMs === undefined
    ? "helper timed out while still running"
    : `helper timed out: it exited after ${result.helperExitedAfterMs}ms but its output stayed open`;
}
export function privateFileResultBytes(result: WindowsJobResult): Buffer {
  if (result.failure || result.exitCode !== 0 || Object.hasOwn(result, "cleanupFailure")) {
    const last = result.stderr.trim().split(/\r?\n/u).at(-1) ?? "";
    const diagnostic = /^(ENOENT|EEXIST|EPRIVATE)(?::([a-z-]+):([0-9]+))?$/u.exec(last);
    const code = diagnostic?.[1] ?? "EPRIVATE";
    const stage = diagnostic?.[2];
    const nativeCode = diagnostic?.[3] === undefined ? undefined : Number(diagnostic[3]);
    const failure = Object.assign(
      new Error(
        "Private file must be a bounded private regular file with a trusted Windows owner and ACL" +
          (stage !== undefined
            ? ` (${stage}; native error ${nativeCode})`
            : result.failure
              ? ` (${describeHelperFailure(result)})`
              : ""),
      ),
      {
        code,
        ...(stage === undefined ? {} : { stage, nativeCode }),
        ...(result.failure ? { failure: result.failure } : {}),
        ...(Object.hasOwn(result, "cleanupFailure")
          ? { cleanupFailure: result.cleanupFailure }
          : {}),
      },
    );
    const cleanup = /^OMNESIS_PRIVATE_CLEANUP_FAILED:([0-9]+)\r?$/mu.exec(result.stderr);
    if (cleanup) {
      throw Object.assign(
        new AggregateError(
          [
            failure,
            Object.assign(new Error("Private staging cleanup failed"), {
              code: "EPRIVATE",
              stage: "cleanup",
              nativeCode: Number(cleanup[1]),
            }),
          ],
          "Private write failed and staging cleanup failed",
        ),
        Object.hasOwn(result, "cleanupFailure") ? { cleanupFailure: result.cleanupFailure } : {},
      );
    }
    throw failure;
  }
  return Buffer.from(result.stdout);
}
export function privateFileOperateSync(
  operation: Operation,
  input?: Uint8Array,
  budget: number | null = 30_000,
): Buffer {
  const run = privateFileInvocation(operation, input, true, budget);
  return privateFileResultBytes(
    runWindowsOwnedProcessSync(run, run.input, {
      timeoutMs: run.timeoutMs,
      maxBuffer: Number.MAX_SAFE_INTEGER,
    }),
  );
}
