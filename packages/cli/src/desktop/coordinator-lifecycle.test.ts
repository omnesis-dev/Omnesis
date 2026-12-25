// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterAll, expect, it, vi } from "vitest";

const previousPlatform = vi.hoisted(() => {
  const previous = process.env.OMNESIS_DESKTOP_TEST_PLATFORM;
  process.env.OMNESIS_DESKTOP_TEST_PLATFORM = "linux";
  return previous;
});
import { readDesktopLifecycleBlock } from "./coordinator-lifecycle.js";
import type { DesktopProfile } from "./environment.js";

afterAll(() => {
  if (previousPlatform === undefined) delete process.env.OMNESIS_DESKTOP_TEST_PLATFORM;
  else process.env.OMNESIS_DESKTOP_TEST_PLATFORM = previousPlatform;
});

const block = (state: { replaced: boolean; restoring?: boolean }) =>
  readDesktopLifecycleBlock(
    {} as DesktopProfile,
    {
      readRetirement: async () => null,
      readInstall: async () => null,
      resumeRetirement: async () => false,
      updateBlocked: async () => true,
      restoreBlocked: async () => state.restoring ?? false,
      runtimeReplaced: () => state.replaced,
    },
    async () => {},
  );

it("asks an app whose files were replaced to be opened again", async () => {
  await expect(block({ replaced: true })).resolves.toMatchObject({
    phase: "waiting",
    pending: "relaunch",
    message: expect.stringContaining("open it again"),
  });
});

it("asks for a newer app only when the installed one is older", async () => {
  await expect(block({ replaced: false })).resolves.toMatchObject({
    pending: "update",
    message: expect.stringContaining("older than the version your library uses"),
  });
});

it("finishes a restore first", async () => {
  await expect(block({ replaced: true, restoring: true })).resolves.toMatchObject({
    pending: "restore",
  });
});
