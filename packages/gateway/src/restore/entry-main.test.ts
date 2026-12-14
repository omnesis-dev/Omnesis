// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, realpath, readFile, rm, stat, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { ensureInstallRootKey, readInstallRootKey, produceEncryptedArtifact } from "@omnesis/core";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { openEncryptedSqlite, sqliteFileLooksPlaintext } from "../sqlite-encryption.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { createToken, lookupToken } from "../data/repositories/TokenRepository.js";
import {
  inspectDesktopMainEntry,
  reconcileDesktopMainEntry,
  type RestoredMainEntryOptions,
} from "./index.js";
import type { SealedRestoreEntry } from "./entry-stream.js";
import type { Db } from "../data/types.js";

// Each test runs the owned restore worker process once, and the reconcile test
// also builds a durable destination database inside it. The inputs are built
// once for the file, so a test's budget covers only its own worker run.
let dir: string;
const sourceKey = randomBytes(32),
  targetKey = randomBytes(32),
  destinationKey = randomBytes(32);
let sourceRootKey: string, targetRootKey: string;
let sourcePath: string, targetPath: string, sourceCipherPath: string;
let legacyImage: Buffer;
let ownerId: string, currentToken: string;
let scope: string;

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "omnesis-restored-entry-")));
  for (const name of ["source-root", "target-root"])
    await ensureInstallRootKey({ backend: "file", configDir: join(dir, name) });
  sourceRootKey = (await readInstallRootKey({
    backend: "file",
    configDir: join(dir, "source-root"),
  }))!;
  targetRootKey = (await readInstallRootKey({
    backend: "file",
    configDir: join(dir, "target-root"),
  }))!;
  sourcePath = join(dir, "source.db");
  targetPath = join(dir, "target.db");
  sourceCipherPath = join(dir, "worker-input.db");
  const create = (path: string, key: Buffer) => {
    const db = createFreshTestDatabase(path, { encryptionKey: key });
    db.pragma("journal_mode=MEMORY");
    db.pragma("synchronous=OFF");
    return db;
  };
  const source = create(sourcePath, sourceKey),
    target = create(targetPath, targetKey);
  const foreign = createDevice(source as unknown as Db, {
      name: "Invented archive device",
      kind: "collector",
    }),
    owner = createDevice(target as unknown as Db, {
      name: "Invented current desktop",
      kind: "cli",
    });
  ownerId = owner.id;
  currentToken = createToken(target as unknown as Db, owner.id, [SCOPE_ADMIN, SCOPE_READ]).token;
  source
    .prepare(
      "INSERT INTO sources(id,type,account_id,device_id,enabled,created_at,updated_at) VALUES('source-invented','invented','account-invented',?,1,1,1)",
    )
    .run(foreign.id);
  legacyImage = source.serialize();
  source.close();
  target.close();
  await chmod(sourcePath, 0o600);
  await chmod(targetPath, 0o600);
  scope = `backup:${randomUUID()}:omnesis.db`;
  // Two root keys and two encrypted databases take several seconds on a slow
  // disk, which under load can exceed the default hook budget.
}, 60_000);

afterAll(async () => {
  sourceKey.fill(0);
  targetKey.fill(0);
  destinationKey.fill(0);
  legacyImage?.fill(0);
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function wrap(bytes: Buffer, label: string): Promise<SealedRestoreEntry> {
  const inner = join(dir, `${label}-inner.enc`),
    outer = join(dir, `${label}-stage.enc`);
  await produceEncryptedArtifact(inner, { rootKey: sourceRootKey, scope }, async (body) => {
    body.write(bytes);
  });
  const nested = await readFile(inner);
  await produceEncryptedArtifact(
    outer,
    { rootKey: targetRootKey, scope: `desktop-restore:${label}` },
    async (body) => {
      body.write(nested);
    },
  );
  return {
    path: outer,
    scope: `desktop-restore:${label}`,
    targetRootKey,
    sourceRootKey,
    logicalName: "omnesis.db.enc",
    sourceScope: scope,
    bytes: nested.length,
  };
}

function reconcileInput(entry: SealedRestoreEntry, label: string): RestoredMainEntryOptions {
  return {
    entry,
    sourceKey,
    sourceCipherPath,
    targetPath,
    targetKey,
    destinationPath: join(dir, `${label}-destination.db`),
    destinationKey,
  };
}

test("owned worker verifies a nested encrypted artifact while inspecting it", async () => {
  const entry = await wrap(await readFile(sourcePath), "inspect");
  const inspected = await inspectDesktopMainEntry(
    { entry, sourceKey, sourceCipherPath },
    new AbortController().signal,
  );
  expect(inspected).toMatchObject({ sources: 1, devices: 1, legacy: false });
  await expect(stat(sourceCipherPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("owned worker verifies nested artifact before preserving current authority", async () => {
  const input = reconcileInput(await wrap(await readFile(sourcePath), "valid"), "valid");
  const result = await reconcileDesktopMainEntry(input, new AbortController().signal);
  expect(result.sourcesPaused).toBe(1);
  expect(sqliteFileLooksPlaintext(input.destinationPath)).toBe(false);
  const restored = openEncryptedSqlite(input.destinationPath, { key: destinationKey });
  try {
    expect(lookupToken(restored as unknown as Db, currentToken)?.deviceId).toBe(ownerId);
    expect(restored.prepare("SELECT enabled FROM sources").pluck().get()).toBe(0);
  } finally {
    restored.close();
  }
  await expect(stat(sourceCipherPath)).rejects.toMatchObject({ code: "ENOENT" });
}, 60_000);

test("owned worker inspects a nested legacy plaintext artifact without a source key", async () => {
  const legacy = await wrap(legacyImage, "legacy");
  legacyImage.fill(0);
  expect(
    await inspectDesktopMainEntry(
      { entry: legacy, sourceKey: null, sourceCipherPath },
      new AbortController().signal,
    ),
  ).toMatchObject({ sources: 1, legacy: true });
  await expect(stat(sourceCipherPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("owned worker verifies every ciphertext page and refuses a damaged one before writing", async () => {
  const corrupt = await readFile(sourcePath);
  corrupt[0] ^= 1;
  const input = reconcileInput(await wrap(corrupt, "bad-page"), "bad-page");
  const before = await readFile(targetPath);
  await expect(reconcileDesktopMainEntry(input, new AbortController().signal)).rejects.toThrow(
    "could not be prepared safely",
  );
  await expect(stat(sourceCipherPath)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stat(input.destinationPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(targetPath)).toEqual(before);
});
