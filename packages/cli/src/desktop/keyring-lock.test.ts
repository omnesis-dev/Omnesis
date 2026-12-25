// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import type { DesktopProfile } from "./environment.js";

vi.hoisted(() => {
  process.env.OMNESIS_DESKTOP_TEST_PLATFORM = "linux";
});
const { unlockDesktopKeyring, waitForDesktopKeyring } = await import("./keyring-lock.js");

const profile = {
  configDir: "/library",
  secretService: "service",
  instance: "x",
} as DesktopProfile;
const signal = new AbortController().signal;

describe("a locked login keyring", () => {
  it("holds the background service until it opens", async () => {
    const available = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const desktopShown = () => Promise.resolve(false);
    await waitForDesktopKeyring(profile, signal, { available, desktopShown, pollMs: 1 });
    expect(available).toHaveBeenCalledTimes(3);
  });

  it("asks once per sign-in, when the desktop can show the prompt", async () => {
    let open = false;
    let shown = 0;
    const claims = [true, false, false];
    const prompt = vi.fn(() => Promise.reject(new Error("dismissed")));
    const claimPrompt = vi.fn(() => {
      const first = claims.shift() ?? false;
      if (claims.length === 0) open = true;
      return Promise.resolve(first);
    });
    await waitForDesktopKeyring(profile, signal, {
      available: () => Promise.resolve(open),
      desktopShown: () => Promise.resolve(++shown > 2),
      claimPrompt,
      prompt,
      pollMs: 1,
    });
    expect(claimPrompt).toHaveBeenCalledTimes(3);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("starts as soon as the owner answers the prompt", async () => {
    let open = false;
    await waitForDesktopKeyring(profile, signal, {
      available: () => Promise.resolve(open),
      desktopShown: () => Promise.resolve(true),
      claimPrompt: () => Promise.resolve(true),
      prompt: () => {
        open = true;
        return Promise.resolve();
      },
      pollMs: 1,
    });
    expect(open).toBe(true);
  });

  it("lets a waiting background service stop", async () => {
    const stop = new AbortController();
    const waiting = waitForDesktopKeyring(profile, stop.signal, {
      available: () => Promise.resolve(false),
      pollMs: 60_000,
    });
    stop.abort();
    await expect(waiting).rejects.toThrow();
  });

  it("asks to unlock only for what the owner started", async () => {
    const run = vi.fn(() => Promise.resolve());
    const locked = () => Promise.resolve(false);
    await unlockDesktopKeyring(profile, "status", signal, run, locked);
    await unlockDesktopKeyring(profile, "prepare", signal, run, () => Promise.resolve(true));
    expect(run).not.toHaveBeenCalled();
    await unlockDesktopKeyring(profile, "unlock", signal, run, locked);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("leaves a dismissed prompt to the command itself", async () => {
    const run = vi.fn(() => Promise.reject(new Error("dismissed")));
    await expect(
      unlockDesktopKeyring(profile, "connect", signal, run, () => Promise.resolve(false)),
    ).resolves.toBeUndefined();
  });
});
