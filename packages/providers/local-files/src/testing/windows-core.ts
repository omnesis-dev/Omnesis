// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

type Core = typeof import("@omnesis/core");

/**
 * `@omnesis/core` for a test that says it is on Windows. Only Windows can
 * answer which entries are hidden or online-only, so elsewhere none are.
 */
export async function coreForWindowsTests(original: () => Promise<Core>): Promise<Core> {
  const core = await original();
  if (process.platform === "win32") return core;
  return {
    ...core,
    readWindowsDirectoryFlags: (folders) =>
      Promise.resolve(
        new Map(folders.map((path) => [path, { hidden: new Set(), onlineOnly: new Set() }])),
      ),
  };
}
