// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { bootstrapWindowsWorker, windowsFilesystemInvocation } from "./windows-job.js";
import { prepareWindowsNativeWorker } from "./windows-worker-cache.js";
import {
  runWindowsOwnedProcess,
  runWindowsOwnedProcessSync,
  type WindowsJobResult,
} from "./windows-owned-process.js";

const TIMEOUT_MS = 30_000;
/** CRED_MAX_CREDENTIAL_BLOB_SIZE. */
const MAX_VALUE_BYTES = 2560;
const ERROR_ALREADY_EXISTS = 183;
const ERROR_NOT_FOUND = 1168;

export type WindowsCredentialOperation =
  | { action: "credential-read" | "credential-probe" | "credential-delete"; target: string }
  | {
      action: "credential-write";
      target: string;
      user: string;
      value: string;
      /** Refuse with `EEXIST` instead of replacing an entry. */
      replace: boolean;
    };

/** Windows would not answer; never evidence that an entry is missing. */
export class WindowsCredentialError extends Error {
  constructor(
    readonly code: "EEXIST" | "EUNAVAILABLE",
    /** The Win32 error, when the vault itself answered. */
    readonly nativeCode?: number,
  ) {
    super(
      code === "EEXIST"
        ? "A Windows credential with this name already exists"
        : `Windows Credential Manager is unavailable${nativeCode === undefined ? "" : ` (native error ${nativeCode})`}`,
    );
    this.name = "WindowsCredentialError";
  }
}

/** Exported for the protocol test: a value travels on standard input, never on a command line. */
export function windowsCredentialFrame(operation: WindowsCredentialOperation): Buffer {
  const names =
    operation.action === "credential-write"
      ? [operation.target, operation.user]
      : [operation.target];
  if (names.some((name) => !name || name.length > 512 || /[\x00-\x1f\x7f*]/u.test(name)))
    throw new Error("Invalid Windows credential name");
  if (
    operation.action === "credential-write" &&
    (!operation.value.isWellFormed() ||
      operation.value.length === 0 ||
      Buffer.byteLength(operation.value) > MAX_VALUE_BYTES)
  )
    throw new Error("Invalid Windows credential value");
  const metadata = Buffer.from(JSON.stringify(operation));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(metadata.length);
  return Buffer.concat([length, metadata]);
}

function invocation(operation: WindowsCredentialOperation) {
  const input = windowsCredentialFrame(operation);
  prepareWindowsNativeWorker(bootstrapWindowsWorker);
  return { ...windowsFilesystemInvocation(TIMEOUT_MS), input, timeoutMs: TIMEOUT_MS };
}

/** Null means the vault confirmed there is no such entry. */
export function windowsCredentialResult(result: WindowsJobResult): Buffer | null {
  if (!result.failure && result.exitCode === 0 && !Object.hasOwn(result, "cleanupFailure"))
    return Buffer.from(result.stdout);
  const match = /(?:^|\n)[A-Z]+:credential-[a-z]+:([0-9]{1,10})\s*$/u.exec(result.stderr);
  const native = match ? Number(match[1]) : undefined;
  if (native === ERROR_NOT_FOUND) return null;
  throw new WindowsCredentialError(
    native === ERROR_ALREADY_EXISTS ? "EEXIST" : "EUNAVAILABLE",
    native,
  );
}

export async function runWindowsCredential(
  operation: WindowsCredentialOperation,
): Promise<Buffer | null> {
  const call = invocation(operation);
  return windowsCredentialResult(
    await runWindowsOwnedProcess(call, call.input, { timeoutMs: call.timeoutMs }),
  );
}

export function readWindowsCredentialSync(target: string): Buffer | null {
  const call = invocation({ action: "credential-read", target });
  return windowsCredentialResult(
    runWindowsOwnedProcessSync(call, call.input, { timeoutMs: call.timeoutMs, maxBuffer: 65536 }),
  );
}
