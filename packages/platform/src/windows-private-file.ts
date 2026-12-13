// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { win32 } from "node:path";
import { Readable } from "node:stream";
import { runWindowsOwnedProcess } from "./windows-owned-process.js";

import {
  privateFileInvocation as invocation,
  privateFileResultBytes as resultBytes,
  privateFileOperateSync as operateSync,
  type Operation,
  type WindowsPrivateExactNames,
  type WindowsPrivatePath,
  type WindowsPrivatePathStatus,
} from "./windows-private-file-operation.js";
export type {
  WindowsPrivateExactNames,
  WindowsPrivatePath,
  WindowsPrivatePathStatus,
} from "./windows-private-file-operation.js";
export {
  readWindowsPrivateInputStream,
  windowsPrivateInputIdentitySync,
} from "./windows-private-input.js";

const MAX_BYTES = 16_384;
const MAX_EXPLICIT_READ_BYTES = 64 * 1024 * 1024;
const COMMIT = Buffer.from("\0OMNESIS_PRIVATE_COMMIT_V1\0", "ascii");

// Security descriptors are inspected on the open handle, not on a second path
// lookup. CreateNew applies the protected DACL before any private bytes exist.

async function operate(
  operation: Operation,
  input?: Uint8Array,
  budget: number | null = 30_000,
): Promise<Buffer> {
  const run = invocation(operation, input, true, budget);
  return resultBytes(await runWindowsOwnedProcess(run, run.input, { timeoutMs: run.timeoutMs }));
}

/** Read a source file without following any path component, retaining native parents through the read. */
export async function readWindowsRegularFilePrefix(
  path: string,
  limit: number,
): Promise<{ bytes: Buffer; size: bigint }> {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_EXPLICIT_READ_BYTES)
    throw new Error("Invalid regular-file prefix limit");
  let result: Buffer;
  try {
    result = await operate({ action: "regular-prefix", path, limit });
  } catch (error) {
    const native = error as NodeJS.ErrnoException & { nativeCode?: number };
    throw Object.assign(
      new Error("Could not safely read the Windows regular file", { cause: error }),
      {
        ...(error !== null && typeof error === "object" && Object.hasOwn(error, "cleanupFailure")
          ? { cleanupFailure: (error as { cleanupFailure: unknown }).cleanupFailure }
          : {}),
        code:
          native.code === "ENOENT"
            ? "ENOENT"
            : native.nativeCode === 5 || native.nativeCode === 32
              ? "EACCES"
              : "EUNSAFEPATH",
      },
    );
  }
  if (result.length < 8 || result.length > 8 + limit)
    throw new Error("Invalid Windows regular-file prefix response");
  const size = result.readBigUInt64LE();
  if (size > 0x7fffffffffffffffn || BigInt(result.length - 8) > size)
    throw new Error("Invalid Windows regular-file prefix response");
  return { bytes: result.subarray(8), size };
}
function privateCopyOperation(source: string, destination: string): Operation {
  if (win32.normalize(source) === win32.normalize(destination))
    throw new Error("Private copy source and destination must differ");
  return { action: "copy-private", path: destination, source };
}
/** Copy without buffering file contents in JavaScript; protect bytes before atomic publication. */
export async function copyWindowsPrivateFile(source: string, destination: string): Promise<void> {
  await operate(privateCopyOperation(source, destination), undefined, null);
}
/** Worker and offline counterpart of the owned asynchronous copy. */
export function copyWindowsPrivateFileSync(source: string, destination: string): void {
  // Like copyFileSync, a filesystem copy has no size-dependent wall-clock cap.
  // The native process remains bound to its owner and streams a fixed buffer.
  operateSync(privateCopyOperation(source, destination), undefined, null);
}
/** Read a bounded regular file through the handle whose owner and DACL are verified. */
export function readWindowsPrivateFile(path: string, limit = MAX_BYTES): Promise<Buffer> {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_EXPLICIT_READ_BYTES)
    throw new Error("Invalid private file read bound");
  return operate({ action: "read", path, limit });
}
/** Synchronous bounded read for preflight paths that cannot defer credential validation. */
export function readWindowsPrivateFileSync(path: string, limit = MAX_BYTES): Buffer {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_EXPLICIT_READ_BYTES)
    throw new Error("Invalid private file read bound");
  return operateSync({ action: "read", path, limit });
}
/** Capture a whole protected file like readFile, without the authority-key size cap. */
export function readWindowsPrivateFileContents(
  path: string,
  opts: WindowsPrivateExactNames = {},
): Promise<Buffer> {
  return operate({
    action: "read",
    path,
    limit: -1,
    exactBasename: opts.exactBasename,
    exactParentBasename: opts.exactParentBasename,
  });
}
export function readWindowsPrivateFileContentsSync(
  path: string,
  opts: WindowsPrivateExactNames = {},
): Buffer {
  return operateSync({
    action: "read",
    path,
    limit: -1,
    exactBasename: opts.exactBasename,
    exactParentBasename: opts.exactParentBasename,
  });
}
/** Remove only the verified exact legacy key/namespace, through its held handle. */
export async function deleteWindowsPrivateFileExact(
  path: string,
  opts: WindowsPrivateExactNames,
): Promise<void> {
  if (!opts.exactBasename && !opts.exactParentBasename)
    throw new Error("An exact private file name is required");
  await operate({
    action: "delete",
    path,
    exactBasename: opts.exactBasename,
    exactParentBasename: opts.exactParentBasename,
  });
}
export function deleteWindowsPrivateFileExactSync(
  path: string,
  opts: WindowsPrivateExactNames,
): void {
  if (!opts.exactBasename && !opts.exactParentBasename)
    throw new Error("An exact private file name is required");
  operateSync({
    action: "delete",
    path,
    exactBasename: opts.exactBasename,
    exactParentBasename: opts.exactParentBasename,
  });
}
/** Create a new file with a private DACL atomically, before writing secret bytes. */
export async function createWindowsPrivateFile(
  path: string,
  bytes: Uint8Array,
  opts: { readOnly?: boolean } = {},
): Promise<void> {
  await operate(
    { action: "create", path, length: bytes.byteLength, readOnly: opts.readOnly === true },
    bytes,
  );
}
export function createWindowsPrivateFileSync(
  path: string,
  bytes: Uint8Array,
  opts: { readOnly?: boolean } = {},
): void {
  operateSync(
    { action: "create", path, length: bytes.byteLength, readOnly: opts.readOnly === true },
    bytes,
  );
}
/** Publish the flushed private file through its held handle, under a pinned safe parent. */
export async function writeWindowsPrivateFileAtomic(
  path: string,
  bytes: Uint8Array,
  opts: { readOnly?: boolean } = {},
): Promise<void> {
  await operate(
    { action: "atomic", path, length: bytes.byteLength, readOnly: opts.readOnly === true },
    bytes,
  );
}
export function writeWindowsPrivateFileAtomicSync(
  path: string,
  bytes: Uint8Array,
  opts: { readOnly?: boolean } = {},
): void {
  operateSync(
    { action: "atomic", path, length: bytes.byteLength, readOnly: opts.readOnly === true },
    bytes,
  );
}
function statuses(bytes: Buffer, count: number): WindowsPrivatePathStatus[] {
  const values: unknown = JSON.parse(bytes.toString("utf8"));
  if (
    !Array.isArray(values) ||
    values.length !== count ||
    values.some(
      (value: unknown) =>
        typeof value !== "object" ||
        value === null ||
        !("private" in value) ||
        typeof value.private !== "boolean" ||
        !("fixed" in value) ||
        typeof value.fixed !== "boolean" ||
        ("error" in value && value.error !== "EPRIVATE"),
    )
  ) {
    throw new Error("Invalid private file inspection result");
  }
  return values as WindowsPrivatePathStatus[];
}
export async function inspectWindowsPrivatePaths(
  paths: readonly WindowsPrivatePath[],
  opts: { repair?: boolean; protect?: boolean } = {},
): Promise<WindowsPrivatePathStatus[]> {
  if (paths.length === 0) return [];
  return statuses(
    await operate({
      action: "inspect",
      paths,
      repair: opts.repair === true,
      protect: opts.protect,
    }),
    paths.length,
  );
}
/** Prepare only missing directory suffixes, refusing unsafe existing ancestry or child inheritance. */
export function prepareWindowsPrivateStorageDirectorySync(path: string): void {
  operateSync({ action: "storage-directory", path });
}

export function inspectWindowsPrivatePathSync(
  path: string,
  kind: WindowsPrivatePath["kind"],
): WindowsPrivatePathStatus {
  return statuses(
    operateSync({ action: "inspect", paths: [{ path, kind }], repair: false }),
    1,
  )[0]!;
}
export function secureWindowsPrivatePathSync(path: string, kind: WindowsPrivatePath["kind"]): void {
  const result = statuses(
    operateSync({ action: "inspect", paths: [{ path, kind }], repair: true, protect: true }),
    1,
  )[0]!;
  if (!result.private)
    throw new Error(
      kind === "file"
        ? "Windows file access is unsafe and cannot be repaired online. Stop related processes, review the owner and access rules, and recreate the file privately before retrying."
        : "Private directory requires a trusted Windows owner and safe ACL",
    );
}

/** Commit plaintext only after successful source completion (including authentication). */
export async function writeWindowsPrivateFileAtomicStream(
  path: string,
  source: Readable,
  declaredLength: number,
  opts: {
    readOnly?: boolean;
    signal?: AbortSignal;
    timeoutMs?: number;
    replaceExisting?: boolean;
  } = {},
): Promise<void> {
  if (!Number.isSafeInteger(declaredLength) || declaredLength < 0)
    throw new Error("Invalid private file length");
  opts.signal?.throwIfAborted();
  const staging = win32.basename(path) + ".omnesis-" + process.pid + "-" + randomUUID() + ".tmp";
  const scratch = win32.join(win32.dirname(path), staging);
  const run = invocation(
    {
      action: "atomic",
      path,
      length: declaredLength,
      readOnly: opts.readOnly === true,
      staging,
      receipt: true,
      replaceExisting: opts.replaceExisting,
    },
    undefined,
    false,
    opts.timeoutMs ?? null,
  );
  let sourceFailed = false,
    sourceError: unknown,
    stopped = false,
    completed = false;
  let receipt: string | undefined,
    stderr = "";
  const observeError = (error: unknown): void => {
    if (!stopped && !sourceFailed && !opts.signal?.aborted) {
      sourceFailed = true;
      sourceError = error;
    }
  };
  source.on("error", observeError);
  const input = Readable.from(
    (async function* () {
      yield run.input;
      let written = 0;
      try {
        for await (const value of source as AsyncIterable<unknown>) {
          if (!(value instanceof Uint8Array) && typeof value !== "string")
            throw new Error("Invalid private file input chunk");
          const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);
          written += bytes.length;
          if (written > declaredLength) throw new Error("Private file input length mismatch");
          yield bytes;
        }
        if (written !== declaredLength) throw new Error("Private file input length mismatch");
        if (sourceFailed) throw sourceError;
        // A GCM source reaches here only after its final authentication succeeds.
        yield COMMIT;
      } catch (error) {
        observeError(error);
        throw error;
      }
    })(),
  );
  input.on("error", observeError);
  let failed = false,
    failure: unknown;
  const cleanupErrors: unknown[] = [];
  let cleanupUncertain = false,
    cleanupFailure: unknown;
  try {
    const result = await runWindowsOwnedProcess(run, Buffer.alloc(0), {
      inputStream: input,
      signal: opts.signal,
      timeoutMs: run.timeoutMs,
      onStderr(bytes) {
        stderr += Buffer.from(bytes).toString("utf8");
        const lines = stderr.split("\n");
        stderr = lines.pop()!.slice(-4096);
        for (const line of lines) {
          const match = /^OMNESIS_PRIVATE_CREATED:([0-9]+:[0-9]+:-?[0-9]+)\r?$/u.exec(line);
          if (match) receipt = match[1];
        }
      },
    });
    cleanupUncertain = Object.hasOwn(result, "cleanupFailure");
    cleanupFailure = result.cleanupFailure;
    if (sourceFailed) throw sourceError;
    opts.signal?.throwIfAborted();
    resultBytes(result);
    completed = true;
  } catch (error) {
    failed = true;
    if (error !== null && typeof error === "object" && Object.hasOwn(error, "cleanupFailure")) {
      cleanupUncertain = true;
      cleanupFailure = (error as { cleanupFailure: unknown }).cleanupFailure;
      failure = error;
    } else
      failure = cleanupUncertain
        ? Object.assign(
            new AggregateError(
              [error, cleanupFailure],
              "Private write failed; native cleanup was not confirmed",
              { cause: error },
            ),
            { cleanupFailure },
          )
        : error;
  } finally {
    stopped = true;
    try {
      input.destroy();
      // _destroy may report its own error asynchronously after an early helper
      // failure, before iteration ever attached a stream error handler.
      if (source.closed) source.removeListener("error", observeError);
      else source.once("close", () => source.removeListener("error", observeError));
      if (!source.destroyed) source.destroy();
    } catch (error) {
      cleanupErrors.push(error);
    }
    // No receipt means CREATE_NEW may have collided: never unlink by guess.
    // Cleanup verifies the receipt on its own held handle before deleting it.
    // Never race a publisher whose owned process completion is unconfirmed.
    if (!completed && receipt && !cleanupUncertain) {
      try {
        await operate({ action: "cleanup", path: scratch, identity: receipt });
      } catch (error) {
        if (error !== null && typeof error === "object" && Object.hasOwn(error, "cleanupFailure")) {
          cleanupUncertain = true;
          cleanupFailure = (error as { cleanupFailure: unknown }).cleanupFailure;
        }
        cleanupErrors.push(error);
      }
    }
  }
  if (cleanupErrors.length > 0) {
    if (failed)
      throw Object.assign(
        new AggregateError(
          [failure, ...cleanupErrors],
          "Private write failed and staging cleanup failed",
        ),
        cleanupUncertain ? { cleanupFailure } : {},
      );
    throw new AggregateError(cleanupErrors, "Private staging cleanup failed");
  }
  if (failed) throw failure;
}
