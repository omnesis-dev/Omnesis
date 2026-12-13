// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { runWindowsOwnedProcess, type WindowsJobResult } from "./windows-owned-process.js";
import {
  privateFileInvocation,
  privateFileResultBytes,
  privateFileOperateSync,
} from "./windows-private-file-operation.js";

/**
 * Snapshot a single-link private input's native identity/security without repair.
 * Parents are pinned against replacement and reparses; their grants need not be private.
 * The returned fingerprint does not retain a handle across subsequent caller operations.
 */
export function windowsPrivateInputIdentitySync(path: string): string {
  const bytes = privateFileOperateSync({ action: "input-identity", path });
  if (bytes.length > 128) throw new Error("Invalid private file identity response");
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !("identity" in value) ||
    typeof value.identity !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.identity)
  )
    throw new Error("Invalid private file identity response");
  return value.identity;
}

/**
 * Read a leaf-private input beneath pinned, no-reparse parents (which may have broad grants).
 * Bounded EOF includes post-read identity/security checks and physical owned join.
 * Credential readers retain their separate private-parent policy.
 */
export async function* readWindowsPrivateInputStream(
  path: string,
  options: { maxBytes: number; signal: AbortSignal },
): AsyncGenerator<Buffer, void, void> {
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0)
    throw new Error("Invalid private file read bound");
  options.signal.throwIfAborted();
  const cancelled = new AbortController();
  const signal = AbortSignal.any([options.signal, cancelled.signal]);
  const run = privateFileInvocation(
    { action: "read", path, limit: options.maxBytes, privateInput: true },
    undefined,
    true,
    null,
  );
  let seen = 0;
  let chunk: Buffer | undefined;
  let wake = Promise.withResolvers<void>();
  let ack: (() => void) | undefined;
  let settled = false;
  let result: WindowsJobResult | undefined;
  let failed = false;
  let failure: unknown;
  const verifyProducer = (): void => {
    if (failed) throw failure;
  };
  const producer = Promise.resolve()
    .then(() =>
      runWindowsOwnedProcess(run, run.input, {
        signal,
        onStdout: async (bytes) => {
          signal.throwIfAborted();
          seen += bytes.byteLength;
          if (seen > options.maxBytes || bytes.byteLength > 65536 || chunk)
            throw new Error("Invalid private file stream chunk");
          const acknowledged = Promise.withResolvers<void>();
          ack = acknowledged.resolve;
          chunk = Buffer.from(bytes);
          wake.resolve();
          await acknowledged.promise;
          signal.throwIfAborted();
        },
      }),
    )
    .then(
      (value) => {
        result = value;
      },
      (error) => {
        failed = true;
        failure = error;
      },
    )
    .finally(() => {
      settled = true;
      wake.resolve();
    });
  try {
    while (true) {
      options.signal.throwIfAborted();
      if (chunk) {
        const value = chunk;
        // Keep the native producer blocked until the consumer asks for more.
        try {
          yield value;
        } finally {
          chunk = undefined;
          ack?.();
          ack = undefined;
        }
      } else if (settled) break;
      else {
        await wake.promise;
        wake = Promise.withResolvers<void>();
      }
    }
    verifyProducer();
    privateFileResultBytes(result!);
    options.signal.throwIfAborted();
  } finally {
    cancelled.abort();
    ack?.();
    await producer;
    // A deliberate return cancels an incomplete read and never authenticates it.
    // Preserve observed validation failures even when cancellation races their exit.
    if (
      result &&
      (result.failure !== "aborted" ||
        Object.hasOwn(result, "cleanupFailure") ||
        /^(?:EPRIVATE|ENOENT|EEXIST):(?!read:)[a-z-]+:[0-9]+\r?$/mu.test(result.stderr))
    )
      privateFileResultBytes(result);
    verifyProducer();
  }
}
