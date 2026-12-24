// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createPrivateKey, generateKeyPairSync, randomUUID, type KeyObject } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { link, mkdir, open, rm, realpath, lstat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { Readable } from "node:stream";
import {
  atomicWriteFile,
  atomicWriteFileSync,
  decodeSecretTextFileValue,
  isEncryptedSecretFile,
  readWindowsPrivateFile,
  managedSecretStoreBackend,
  runsInManagedRuntime,
  serializeSecretFileValue,
  writeWindowsPrivateFileAtomicStream,
  type SecretFileOptions,
} from "@omnesis/core";
import { withPairedDeviceFileLock } from "./paired-device-lock.js";
import { isJoinedPrivateFileError } from "./private-file-errors.js";

/** The desktop fixes these values before any cloud/configuration module is loaded. */
export function gatewayCredentialOptions(
  configDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): SecretFileOptions | undefined {
  if (!runsInManagedRuntime(env, configDir ?? env.OMNESIS_CONFIG_DIR)) return undefined;
  const root = configDir ?? env.OMNESIS_CONFIG_DIR,
    service = env.OMNESIS_SECRET_SERVICE;
  if (!root || !isAbsolute(root) || !service?.trim())
    throw new Error("The managed gateway credential scope is unavailable");
  return { configDir: root, service, backend: managedSecretStoreBackend(env) };
}

function privateRegularFile(info: Stats): boolean {
  return (
    info.isFile() &&
    (info.mode & 0o077) === 0 &&
    (!process.getuid || info.uid === process.getuid()) &&
    info.size <= 131_072
  );
}

const changed = () => new Error("The managed private key changed while reading");

/** Private, held, bounded bytes; the ciphertext envelope is decoded only after its path is checked. */
export async function readGatewayPrivateSerialized(
  path: string,
  purpose?: "routing-session",
): Promise<string> {
  if (process.platform === "win32")
    return (await readWindowsPrivateFile(path, 131_072)).toString("utf8");
  const result = await readHeldCredential(path);
  if (typeof result === "string") return result;
  // Tunnel startup and certificate enrollment can both publish a new routing session.
  // Reopen once, pinned to the observed replacement. Identity keys must never rotate here.
  if (purpose !== "routing-session") throw changed();
  const retry = await readHeldCredential(path, result).catch(refuseDisappearance);
  if (typeof retry !== "string") throw changed();
  return retry;
}

// Only an initially missing credential can authorize creation of a new identity.
function refuseDisappearance(error: unknown): never {
  if (isJoinedPrivateFileError(error, "ENOENT")) throw changed();
  throw error;
}

async function readHeldCredential(path: string, expected?: Stats): Promise<string | Stats> {
  if (!isAbsolute(path) || (await realpath(dirname(path))) !== resolve(dirname(path)))
    throw new Error("The managed credential parent must remain canonical");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!privateRegularFile(info) || info.nlink > 1)
      throw new Error("The managed private key is not a private bounded regular file");
    if (
      expected &&
      (expected.dev !== info.dev || expected.ino !== info.ino || expected.ctimeMs !== info.ctimeMs)
    )
      throw changed();
    const bytes = Buffer.alloc(131_073);
    const read = info.nlink === 1 ? await file.read(bytes, 0, bytes.length, 0) : undefined;
    const after = await file.stat();
    const published = await lstat(path).catch(refuseDisappearance);
    if (
      (read && read.bytesRead !== info.size) ||
      after.dev !== info.dev ||
      after.ino !== info.ino ||
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.mode !== info.mode ||
      after.uid !== info.uid ||
      after.nlink > 1 ||
      !privateRegularFile(published) ||
      published.nlink !== 1 ||
      published.dev !== info.dev
    )
      throw changed();
    if (published.ino !== info.ino) {
      // A rename over this file unlinks the held inode, even if it happened after stat.
      if ((await file.stat()).nlink === 0) return published;
      throw changed();
    }
    if (
      !read ||
      after.nlink !== 1 ||
      after.ctimeMs !== info.ctimeMs ||
      published.ctimeMs !== info.ctimeMs
    )
      throw changed();
    return bytes.subarray(0, read.bytesRead).toString("utf8");
  } finally {
    await file.close();
  }
}

function checkAlgorithm(key: KeyObject, algorithm: "ed25519" | "p256"): void {
  if (
    algorithm === "ed25519"
      ? key.asymmetricKeyType !== "ed25519"
      : key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  )
    throw new Error("The managed gateway private key has an unsupported algorithm");
}

export async function readOrCreateScopedGatewayKey(
  path: string,
  allowCreate: boolean,
  options: SecretFileOptions,
  algorithm: "ed25519" | "p256",
): Promise<KeyObject> {
  return withPairedDeviceFileLock(path, async () => {
    let key: KeyObject, serialized: string | undefined;
    try {
      serialized = await readGatewayPrivateSerialized(path);
      key = createPrivateKey(await decodeSecretTextFileValue(path, serialized, options));
    } catch (error) {
      if (!isJoinedPrivateFileError(error, "ENOENT")) throw error;
      if (!allowCreate)
        throw new Error("The original gateway private identity must be restored", { cause: error });
      key =
        algorithm === "ed25519"
          ? generateKeyPairSync("ed25519").privateKey
          : generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
    }
    checkAlgorithm(key, algorithm);
    if (serialized && isEncryptedSecretFile(serialized)) return key;
    const encoded = await serializeSecretFileValue(
      path,
      key.export({ type: "pkcs8", format: "pem" }).toString(),
      options,
      serialized,
    );
    if (!encoded.encrypted)
      throw new Error("The gateway private identity requires an unlocked installation key");
    if (serialized !== undefined) {
      // The shared lease excludes cooperating creators during the one-time plaintext upgrade.
      await atomicWriteFile(path, encoded.value, { mode: 0o600 });
      return key;
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      if (process.platform === "win32") {
        const bytes = Buffer.from(encoded.value);
        try {
          await writeWindowsPrivateFileAtomicStream(
            path,
            Readable.from([bytes]),
            bytes.byteLength,
            { replaceExisting: false, timeoutMs: 30_000 },
          );
        } catch (error) {
          if (!isJoinedPrivateFileError(error, "EEXIST")) throw error;
        }
      } else {
        await atomicWriteFile(temporary, encoded.value, { mode: 0o600 });
        try {
          await link(temporary, path);
        } catch (error) {
          if (!isJoinedPrivateFileError(error, "EEXIST")) throw error;
        }
      }
    } finally {
      await rm(temporary, { force: true });
    }
    // An exclusive-publication winner always supplies the stable identity.
    const selectedRaw = await readGatewayPrivateSerialized(path);
    const selected = createPrivateKey(await decodeSecretTextFileValue(path, selectedRaw, options));
    checkAlgorithm(selected, algorithm);
    if (!isEncryptedSecretFile(selectedRaw)) {
      const winner = await serializeSecretFileValue(
        path,
        selected.export({ type: "pkcs8", format: "pem" }).toString(),
        options,
        selectedRaw,
      );
      if (!winner.encrypted)
        throw new Error("The gateway private identity requires an unlocked installation key");
      await atomicWriteFile(path, winner.value, { mode: 0o600 });
    }
    return selected;
  });
}

/** Async preparation, then one final cancellation check immediately before synchronous publication. */
export async function persistGatewayKeySession(
  path: string,
  value: unknown,
  options: SecretFileOptions | undefined,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const raw = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(raw) > 65_536) throw new Error("Gateway routing session is too large");
  const encoded = options
    ? await serializeSecretFileValue(path, raw, options)
    : { value: raw, encrypted: false };
  if (options && !encoded.encrypted)
    throw new Error("The gateway routing session requires an unlocked installation key");
  signal?.throwIfAborted();
  atomicWriteFileSync(path, encoded.value, { mode: 0o600 });
}
