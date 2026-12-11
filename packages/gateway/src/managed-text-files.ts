// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { closeSync, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";
import {
  decodeSecretTextFileValue,
  decodeSecretTextFileValueSync,
  secretFileEncryptionRequired,
  secretFileScope,
  writeSecretTextFile,
  writeSecretTextFileSync,
  type SecretFileOptions,
} from "@omnesis/core";

/** File-backed personal content shares the installation's fail-closed encryption policy. */
export class ManagedTextFiles {
  private readonly options: SecretFileOptions;
  constructor(
    readonly configDir: string,
    options: SecretFileOptions = {},
  ) {
    this.options = { ...options, configDir };
  }
  decode(path: string, serialized: string): Promise<string> {
    return decodeSecretTextFileValue(path, serialized, this.options);
  }
  decodeSync(path: string, serialized: string): string {
    return decodeSecretTextFileValueSync(path, serialized, this.options);
  }
  /** False means the caller should use its existing plaintext publication path. */
  async publishProtected(path: string, value: string, logicalPath = path): Promise<boolean> {
    let required = secretFileEncryptionRequired(this.configDir);
    if (!required) {
      try {
        const handle = await open(logicalPath, "r");
        try {
          const head = Buffer.alloc(ENVELOPE_HEAD_BYTES);
          const { bytesRead } = await handle.read(head, 0, head.length, 0);
          required = startsLikeEnvelope(head.subarray(0, bytesRead));
        } finally {
          await handle.close();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    if (!required) return false;
    const result = await writeSecretTextFile(path, value, {
      ...this.options,
      scope: secretFileScope(logicalPath, this.configDir),
    });
    if (!result.encrypted) throw new Error("The library's encryption key is unavailable.");
    return true;
  }
  /** A staged filename never changes the authenticated logical destination. */
  publishProtectedSync(path: string, value: string, logicalPath = path): boolean {
    let required = secretFileEncryptionRequired(this.configDir);
    if (!required) {
      try {
        const fd = openSync(logicalPath, "r");
        try {
          const head = Buffer.alloc(ENVELOPE_HEAD_BYTES);
          required = startsLikeEnvelope(head.subarray(0, readSync(fd, head, 0, head.length, 0)));
        } finally {
          closeSync(fd);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    if (!required) return false;
    const result = writeSecretTextFileSync(path, value, {
      ...this.options,
      scope: secretFileScope(logicalPath, this.configDir),
    });
    if (!result.encrypted) throw new Error("The library's encryption key is unavailable.");
    return true;
  }
}

/**
 * An envelope names its marker within its first line, so a write that only
 * needs to know whether the file it replaces is protected reads that much of
 * it, not the whole conversation.
 */
const ENVELOPE_HEAD_BYTES = 256;
function startsLikeEnvelope(head: Buffer): boolean {
  return head.toString("utf8").includes('"omnesis.secret-file"');
}
