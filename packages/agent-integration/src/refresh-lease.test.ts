// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, onTestFinished, test, vi } from "vitest";
const mocks = vi.hoisted(() => ({ open: vi.fn(), stat: vi.fn(), unlink: vi.fn() }));
vi.mock("node:fs/promises", () => mocks);
import { removeStaleRefreshLock, withCredentialRefreshLock } from "./refresh-lease.js";

afterEach(() => vi.restoreAllMocks());

test("stale inspection retains exact NTFS identities above Number precision", async () => {
  const close = vi.fn();
  const inspected = vi
    .fn()
    .mockResolvedValue({ dev: 1n, ino: 9007199254740992n, mtimeMs: BigInt(Date.now() - 500000) });
  mocks.open.mockResolvedValue({ stat: inspected, readFile: async () => "999999\n", close });
  mocks.stat.mockResolvedValue({ dev: 1n, ino: 9007199254740993n });
  mocks.unlink.mockReset();
  vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("gone"), { code: "ESRCH" });
  });
  await removeStaleRefreshLock("invented.refresh.lock");
  expect(inspected).toHaveBeenCalledWith({ bigint: true });
  expect(mocks.stat).toHaveBeenCalledWith("invented.refresh.lock", { bigint: true });
  expect(mocks.unlink).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

test("release never removes a distinct successor and always closes the held lease", async () => {
  const close = vi.fn();
  mocks.open.mockResolvedValue({
    writeFile: async () => {},
    stat: async () => ({ dev: 1n, ino: 9007199254740992n }),
    close,
  });
  mocks.stat.mockResolvedValue({ dev: 1n, ino: 9007199254740993n });
  mocks.unlink.mockReset();
  await withCredentialRefreshLock(
    "invented",
    undefined,
    () => undefined,
    async () => {},
  );
  expect(mocks.unlink).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

function withPlatform(platform: NodeJS.Platform): void {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...original, value: platform });
  onTestFinished(() => {
    Object.defineProperty(process, "platform", original);
  });
}

function code(name: string): Error {
  return Object.assign(new Error(name), { code: name });
}

test("a Windows waiter that cannot inspect a lease mid-removal retries and takes it", async () => {
  withPlatform("win32");
  const close = vi.fn();
  const lease = {
    writeFile: () => Promise.resolve(),
    stat: () => Promise.resolve({ dev: 1n, ino: 2n }),
    close,
  };
  // The holder's lease exists, then Windows refuses to open it for inspection
  // while the holder removes it, then the name is free.
  mocks.open.mockReset();
  mocks.open
    .mockRejectedValueOnce(code("EEXIST"))
    .mockRejectedValueOnce(code("EPERM"))
    .mockResolvedValueOnce(lease);
  mocks.stat.mockResolvedValue({ dev: 1n, ino: 2n });
  mocks.unlink.mockReset();
  const refresh = vi.fn(() => Promise.resolve());
  await withCredentialRefreshLock("invented", undefined, () => undefined, refresh);
  expect(mocks.open.mock.calls.map((call) => call[1])).toEqual(["wx", "r", "wx"]);
  expect(refresh).toHaveBeenCalledOnce();
  expect(mocks.unlink).toHaveBeenCalledWith("invented.refresh.lock");
  expect(close).toHaveBeenCalledOnce();
});

test("an inspection refused with EPERM outside Windows stays an error", async () => {
  withPlatform("linux");
  mocks.open.mockReset();
  mocks.open.mockRejectedValueOnce(code("EPERM"));
  await expect(removeStaleRefreshLock("invented.refresh.lock")).rejects.toMatchObject({
    code: "EPERM",
  });
});
