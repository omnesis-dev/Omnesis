// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createSecretStore,
  ensureInstallRootKey,
  OMNESIS_INSTALL_ROOT_KEY,
} from "./secret-store.js";
import {
  clearSecretFileKeyCacheForTests,
  invalidateSecretFileKeyCache,
  decodeSecretTextFileValue,
  isSecretFileUnreadableNow,
  SecretFileRootKeyUnavailableError,
  decodeSecretTextFileValueSync,
  isEncryptedSecretFile,
  markSecretFileEncryptionRequired,
  migrateSecretTextFile,
  primeSecretFileKeyCache,
  readSecretJsonFile,
  readSecretTextFile,
  readSecretTextFileSync,
  secretFileEncryptionRequired,
  serializeSecretFileValue,
  writeSecretJsonFile,
  writeSecretTextFile,
  writeSecretTextFileSync,
} from "./secret-file.js";
import { SecretPathUnreadableError } from "./security-files.js";

describe("secret-file encryption", () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    clearSecretFileKeyCacheForTests();
    dir = mkdtempSync(join(tmpdir(), "omnesis-secret-file-test-"));
    path = join(dir, "provider", "acct", "tokens.json");
  });

  afterEach(() => {
    clearSecretFileKeyCacheForTests();
    rmSync(dir, { recursive: true, force: true });
  });

  test("empty protected text remains authenticated and interoperates between async and sync readers", async () => {
    await ensureInstallRootKey({ backend: "file", configDir: dir });
    const opts = { backend: "file" as const, configDir: dir };
    await writeSecretTextFile(path, "", opts);
    expect(isEncryptedSecretFile(readFileSync(path, "utf8"))).toBe(true);
    expect(readSecretTextFileSync(path, opts)).toBe("");
    expect(await readSecretTextFile(path, opts)).toBe("");
    writeSecretTextFileSync(path, "Synchronous compatibility fixture", opts);
    expect(await readSecretTextFile(path, opts)).toBe("Synchronous compatibility fixture");
  });

  test("large envelopes preserve escaped metadata and sync/async interoperability", async () => {
    const opts = { backend: "file" as const, configDir: dir, scope: 'fixture:"quoted"\n\\scope' };
    await ensureInstallRootKey(opts);
    const content = "Invented observatory \u2728\n".repeat(100_000);
    await writeSecretTextFile(path, content, opts);
    expect(JSON.parse(readFileSync(path, "utf8")).scope).toBe(opts.scope);
    expect(readSecretTextFileSync(path, opts)).toBe(content);
    writeSecretTextFileSync(path, content, opts);
    expect(await readSecretTextFile(path, opts)).toBe(content);
  });

  test("production cache invalidation releases purged authority without reminting a root", async () => {
    const opts = { backend: "file" as const, configDir: dir };
    await ensureInstallRootKey(opts);
    await primeSecretFileKeyCache(opts);
    await writeSecretTextFile(path, "Invented protected content", opts);
    const previous = readFileSync(path, "utf8");
    const store = createSecretStore(opts);
    await store.delete(OMNESIS_INSTALL_ROOT_KEY);
    invalidateSecretFileKeyCache();
    await expect(readSecretTextFile(path, opts)).rejects.toThrow("install root key");
    await expect(writeSecretTextFile(path, "replacement", opts)).rejects.toThrow();
    expect(readFileSync(path, "utf8")).toBe(previous);
    expect(await store.read(OMNESIS_INSTALL_ROOT_KEY)).toBeNull();
  });

  test("writes plaintext when no install root key exists", async () => {
    const result = await writeSecretTextFile(path, "plain-token", {
      backend: "file",
      configDir: dir,
    });

    expect(result.encrypted).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("plain-token");
    expect(await readSecretTextFile(path, { backend: "file", configDir: dir })).toBe("plain-token");
  });

  test("prepares scope-bound ciphertext without publishing before the caller's ownership fence", async () => {
    const opts = { backend: "file" as const, configDir: dir };
    await ensureInstallRootKey(opts);
    const prepared = await serializeSecretFileValue(path, "Invented owner identity", opts);
    expect(prepared.encrypted).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(prepared.value).not.toContain("Invented owner identity");
    expect(await decodeSecretTextFileValue(path, prepared.value, opts)).toBe(
      "Invented owner identity",
    );
    await expect(
      decodeSecretTextFileValue(join(dir, "other-key"), prepared.value, opts),
    ).rejects.toThrow();
    expect(existsSync(path)).toBe(false);
  });

  test("writes and reads an encrypted envelope once a root key exists", async () => {
    await ensureInstallRootKey({ backend: "file", configDir: dir });

    const result = await writeSecretJsonFile(
      path,
      { access_token: "access-1", refresh_token: "refresh-1" },
      { backend: "file", configDir: dir },
    );

    const raw = readFileSync(path, "utf8");
    expect(result.encrypted).toBe(true);
    expect(secretFileEncryptionRequired(dir)).toBe(true);
    expect(isEncryptedSecretFile(raw)).toBe(true);
    expect(raw).not.toContain("access-1");
    await expect(readSecretJsonFile(path, { backend: "file", configDir: dir })).resolves.toEqual({
      access_token: "access-1",
      refresh_token: "refresh-1",
    });
  });

  test("sync read/write uses the same envelope format", async () => {
    await ensureInstallRootKey({ backend: "file", configDir: dir });

    const result = writeSecretTextFileSync(path, "collector-token", {
      backend: "file",
      configDir: dir,
    });

    expect(result.encrypted).toBe(true);
    expect(readSecretTextFileSync(path, { backend: "file", configDir: dir })).toBe(
      "collector-token",
    );
  });

  test("decodes already verified bytes without reopening their old path", async () => {
    const opts = { backend: "file" as const, configDir: dir, scope: "fixture:logical-secret" };
    await ensureInstallRootKey(opts);
    await writeSecretTextFile(path, "invented verified value", opts);
    const raw = readFileSync(path, "utf8");
    rmSync(path);
    const moved = join(dir, "new-name.secret");
    expect(await decodeSecretTextFileValue(moved, raw, opts)).toBe("invented verified value");
    expect(decodeSecretTextFileValueSync(moved, raw, opts)).toBe("invented verified value");
    expect(() =>
      decodeSecretTextFileValueSync(moved, raw, { ...opts, scope: "fixture:other" }),
    ).toThrow(/scope mismatch/);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(moved)).toBe(false);
  });

  test("moving an encrypted logical secret cannot downgrade it when its root key is unavailable", async () => {
    await ensureInstallRootKey({ backend: "file", configDir: dir });
    await writeSecretTextFile(path, "invented encrypted value", {
      backend: "file",
      configDir: dir,
    });
    const raw = readFileSync(path, "utf8");
    const otherDir = join(dir, "other-install");
    const opts = { backend: "file" as const, configDir: otherDir };
    clearSecretFileKeyCacheForTests();
    const syncPath = join(otherDir, "sync.secret"),
      asyncPath = join(otherDir, "async.secret");
    expect(() => writeSecretTextFileSync(syncPath, "replacement", opts, raw)).toThrow(
      /Refusing to write Omnesis secret file/,
    );
    await expect(writeSecretTextFile(asyncPath, "replacement", opts, raw)).rejects.toThrow(
      /Refusing to write Omnesis secret file/,
    );
    expect(existsSync(syncPath)).toBe(false);
    expect(existsSync(asyncPath)).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(raw);
  });

  test("does not rewrite an encrypted file as plaintext when the root key is unavailable", async () => {
    await ensureInstallRootKey({ backend: "file", configDir: dir });
    await writeSecretTextFile(path, "encrypted-token", { backend: "file", configDir: dir });
    const encryptedRaw = readFileSync(path, "utf8");
    rmSync(join(dir, "keyring"), { recursive: true, force: true });
    clearSecretFileKeyCacheForTests();

    await expect(
      writeSecretTextFile(path, "plaintext-regression", { backend: "file", configDir: dir }),
    ).rejects.toThrow(/Refusing to write Omnesis secret file/);
    expect(readFileSync(path, "utf8")).toBe(encryptedRaw);
  });

  test("encrypted reads fail closed when the root key is unavailable", async () => {
    await ensureInstallRootKey({ backend: "file", configDir: dir });
    await writeSecretTextFile(path, "encrypted-token", { backend: "file", configDir: dir });
    rmSync(join(dir, "keyring"), { recursive: true, force: true });
    clearSecretFileKeyCacheForTests();

    await expect(readSecretTextFile(path, { backend: "file", configDir: dir })).rejects.toThrow(
      /install root key/,
    );
    expect(() => readSecretTextFileSync(path, { backend: "file", configDir: dir })).toThrow(
      /install root key/,
    );
  });

  test("sync writes also refuse to downgrade encrypted files to plaintext", async () => {
    await ensureInstallRootKey({ backend: "file", configDir: dir });
    writeSecretTextFileSync(path, "encrypted-token", { backend: "file", configDir: dir });
    const encryptedRaw = readFileSync(path, "utf8");
    rmSync(join(dir, "keyring"), { recursive: true, force: true });
    clearSecretFileKeyCacheForTests();

    expect(() =>
      writeSecretTextFileSync(path, "plaintext-regression", { backend: "file", configDir: dir }),
    ).toThrow(/Refusing to write Omnesis secret file/);
    expect(readFileSync(path, "utf8")).toBe(encryptedRaw);
  });

  test("marker prevents creating new plaintext secret files when the root key is unavailable", async () => {
    const newPath = join(dir, "provider", "new-account", "tokens.json");
    await markSecretFileEncryptionRequired(dir);
    clearSecretFileKeyCacheForTests();

    await expect(
      writeSecretTextFile(newPath, "plaintext-regression", { backend: "file", configDir: dir }),
    ).rejects.toThrow(/Refusing to write Omnesis secret file/);
    expect(existsSync(newPath)).toBe(false);
  });

  test("restored marker prevents new plaintext secret files when the root key was not restored", async () => {
    const restoredDir = mkdtempSync(join(tmpdir(), "omnesis-secret-file-restore-test-"));
    try {
      await ensureInstallRootKey({ backend: "file", configDir: dir });
      await writeSecretTextFile(path, "encrypted-token", { backend: "file", configDir: dir });
      mkdirSync(join(restoredDir, "keyring"), { recursive: true });
      copyFileSync(
        join(dir, "keyring", "secret-files-required"),
        join(restoredDir, "keyring", "secret-files-required"),
      );
      clearSecretFileKeyCacheForTests();

      const newPath = join(restoredDir, "provider", "new-account", "tokens.json");
      await expect(
        writeSecretTextFile(newPath, "plaintext-regression", {
          backend: "file",
          configDir: restoredDir,
        }),
      ).rejects.toThrow(/Refusing to write Omnesis secret file/);
      expect(existsSync(newPath)).toBe(false);
    } finally {
      rmSync(restoredDir, { recursive: true, force: true });
    }
  });

  test("migrates an existing plaintext file in place", async () => {
    await writeSecretTextFile(path, "legacy-token", { backend: "file", configDir: dir });
    await ensureInstallRootKey({ backend: "file", configDir: dir });
    clearSecretFileKeyCacheForTests();

    const result = await migrateSecretTextFile(path, { backend: "file", configDir: dir });

    expect(result).toEqual({ present: true, changed: true, encrypted: true });
    expect(isEncryptedSecretFile(readFileSync(path, "utf8"))).toBe(true);
    await expect(readSecretTextFile(path, { backend: "file", configDir: dir })).resolves.toBe(
      "legacy-token",
    );
  });

  test("primeSecretFileKeyCache loads a key for later sync reads", async () => {
    await ensureInstallRootKey({ backend: "file", configDir: dir });
    await writeSecretTextFile(path, "cached-token", { backend: "file", configDir: dir });
    clearSecretFileKeyCacheForTests();

    await expect(primeSecretFileKeyCache({ backend: "file", configDir: dir })).resolves.toBe(true);

    expect(readSecretTextFileSync(path, { backend: "file", configDir: dir })).toBe("cached-token");
  });

  test("migrate reports absent files without creating them", async () => {
    await ensureInstallRootKey({ backend: "file", configDir: dir });

    await expect(migrateSecretTextFile(path, { backend: "file", configDir: dir })).resolves.toEqual(
      {
        present: false,
        changed: false,
        encrypted: false,
      },
    );
    expect(existsSync(path)).toBe(false);
  });
});

describe("writing secrets while the keyring directory is unreadable", () => {
  // Root ignores the mode bits this fixture relies on.
  const asUnprivilegedUser = (process.getuid?.() ?? 0) !== 0;

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test.skipIf(!asUnprivilegedUser).each(["auto", "file", "passphrase"] as const)(
    "still writes, encrypted, with a primed key and an automatic backend when the environment selects %s",
    async (configuredBackend) => {
      vi.stubEnv("OMNESIS_SECRET_STORE", configuredBackend);
      vi.stubEnv("OMNESIS_KEYRING_PASSPHRASE", "invented-fixture-passphrase");
      // A daemon that primed its root key at boot — or reads it from an OS
      // keyring outside the config dir — holds a key while the keyring directory
      // itself is out of reach. Its writes are encrypted either way, so refusing
      // them would buy nothing and would stall every credential write: the
      // collector persists auth state on essentially every inbound message.
      const configDir = mkdtempSync(join(tmpdir(), "omnesis-secret-unreadable-"));
      await ensureInstallRootKey({ backend: "file", configDir });
      await primeSecretFileKeyCache({ backend: "file", configDir });

      const path = join(configDir, "creds.json");
      chmodSync(join(configDir, "keyring"), 0o000);
      // Automatic selection reuses the primed file key, independently of a
      // backend override inherited from the parent test runner.
      vi.stubEnv("OMNESIS_SECRET_STORE", "auto");
      try {
        const result = await writeSecretTextFile(path, JSON.stringify({ token: "abc" }), {
          backend: "auto",
          configDir,
        });
        expect(result.encrypted).toBe(true);
        expect(isEncryptedSecretFile(readFileSync(path, "utf8"))).toBe(true);
      } finally {
        vi.unstubAllEnvs();
        chmodSync(join(configDir, "keyring"), 0o700);
        clearSecretFileKeyCacheForTests();
        rmSync(configDir, { recursive: true, force: true });
      }
    },
  );
});

describe("telling a file that cannot be read now from a damaged one", () => {
  test("a missing root key, an unreadable path or an I/O error is not damage", () => {
    expect(isSecretFileUnreadableNow(new SecretFileRootKeyUnavailableError("/x/record.json"))).toBe(
      true,
    );
    expect(
      isSecretFileUnreadableNow(
        new SecretPathUnreadableError("/x/record.json", new Error("denied")),
      ),
    ).toBe(true);
    expect(
      isSecretFileUnreadableNow(Object.assign(new Error("is a directory"), { code: "EISDIR" })),
    ).toBe(true);
  });

  test("contents that do not parse are damage", () => {
    expect(isSecretFileUnreadableNow(new SyntaxError("Unexpected token"))).toBe(false);
    expect(isSecretFileUnreadableNow(new Error("unsupported envelope"))).toBe(false);
    expect(isSecretFileUnreadableNow(null)).toBe(false);
  });
});
