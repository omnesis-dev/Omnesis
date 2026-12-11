// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  clearSecretFileKeyCacheForTests,
  ensureInstallRootKey,
  isEncryptedSecretFile,
  primeSecretFileKeyCache,
  secretFileEncryptionRequired,
  writeSecretTextFile,
} from "@omnesis/core";
import { ManagedTextFiles } from "./managed-text-files.js";

const dirs: string[] = [];
afterEach(() => {
  clearSecretFileKeyCacheForTests();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function directory(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-managed-text-"));
  dirs.push(dir);
  return dir;
}

test("a plaintext file on an installation that does not require encryption keeps its plaintext path", async () => {
  const dir = directory();
  const path = join(dir, "conversation.json");
  writeFileSync(path, JSON.stringify({ title: "Invented trip plan" }));
  expect(await new ManagedTextFiles(dir).publishProtected(path, "{}")).toBe(false);
  expect(new ManagedTextFiles(dir).publishProtectedSync(path, "{}")).toBe(false);
});

test("a file that is already an envelope stays encrypted when it is replaced", async () => {
  vi.stubEnv("OMNESIS_SECRET_STORE", "file");
  const dir = directory();
  await ensureInstallRootKey({ configDir: dir, backend: "file" });
  await primeSecretFileKeyCache({ configDir: dir, backend: "file" });
  const path = join(dir, "conversation.json");
  await writeSecretTextFile(path, "{}", { configDir: dir, backend: "file" });
  // The write armed the requirement; without it, only the file itself says it is protected.
  rmSync(join(dir, "keyring", "secret-files-required"), { force: true });
  expect(secretFileEncryptionRequired(dir)).toBe(false);
  const files = new ManagedTextFiles(dir, { backend: "file" });
  expect(await files.publishProtected(path, JSON.stringify({ title: "Invented trip plan" }))).toBe(
    true,
  );
  const raw = readFileSync(path, "utf8");
  expect(isEncryptedSecretFile(raw)).toBe(true);
  expect(raw).not.toContain("Invented trip plan");
});
