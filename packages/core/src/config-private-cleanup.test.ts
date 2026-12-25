// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import { readCollectorTokenFile, readPairingTokenFile, readTokenFile } from "./config.js";

const operations = vi.hoisted(() => ({ read: vi.fn(), asyncRead: vi.fn() }));
vi.mock("./secret-file.js", async (original) => ({
  ...(await original<typeof import("./secret-file.js")>()),
  readSecretTextFileSync: operations.read,
  readSecretTextFile: operations.asyncRead,
}));
afterEach(() => {
  operations.read.mockReset();
  operations.asyncRead.mockReset();
});

const readers = [
  { leaf: "token", read: readTokenFile },
  { leaf: "collector-token", read: readCollectorTokenFile },
] as const;
const directory = join(tmpdir(), "invented-token-reader");

for (const reader of readers) {
  test.each([false, true])(
    `${reader.leaf} preserves private cleanup uncertainty (nested=%s)`,
    async (nested) => {
      const marker = Object.assign(new Error("invented private reader uncertainty"), {
        code: "ENOENT",
        cleanupFailure: undefined,
      });
      const failure = nested
        ? Object.assign(new Error("invented private reader wrapper", { cause: marker }), {
            code: "ENOENT",
          })
        : marker;
      operations.read.mockImplementation(() => {
        throw failure;
      });
      let caught: unknown;
      try {
        reader.read(directory);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBe(failure);
      operations.asyncRead.mockRejectedValueOnce(failure);
      await expect(readPairingTokenFile(directory, reader.leaf)).rejects.toBe(failure);
      expect(operations.asyncRead).toHaveBeenCalledExactlyOnceWith(join(directory, reader.leaf), {
        configDir: directory,
      });
      expect(operations.read).toHaveBeenCalledExactlyOnceWith(join(directory, reader.leaf), {
        configDir: directory,
      });
    },
  );

  test.each(["ENOENT", "EACCES"])(
    `${reader.leaf} keeps the ordinary joined %s fallback`,
    async (code) => {
      operations.read.mockImplementation(() => {
        throw Object.assign(new Error("invented joined read refusal"), { code });
      });
      expect(reader.read(directory)).toBeNull();
      operations.asyncRead.mockRejectedValueOnce(
        Object.assign(new Error("joined refusal"), { code }),
      );
      expect(await readPairingTokenFile(directory, reader.leaf)).toBeNull();
    },
  );

  test(`${reader.leaf} retains decoded token and absent-file behavior`, async () => {
    operations.read.mockReturnValueOnce(" fixture-token\n").mockReturnValueOnce(null);
    operations.asyncRead.mockResolvedValueOnce(" fixture-token\n").mockResolvedValueOnce(null);
    expect(await readPairingTokenFile(directory, reader.leaf)).toBe("fixture-token");
    expect(await readPairingTokenFile(directory, reader.leaf)).toBeNull();
    expect(reader.read(directory)).toBe("fixture-token");
    expect(reader.read(directory)).toBeNull();
  });
}
