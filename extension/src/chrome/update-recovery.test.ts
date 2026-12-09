// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { describe, expect, it, vi } from "vitest";
import { recoverUpdatedTabs } from "./update-recovery.js";

function fixture() {
  return {
    ready: Promise.resolve(),
    allowed: vi.fn(async () => true),
    tabs: vi.fn(async () => [
      { id: 1, url: "https://article.example.org/" },
      { id: 2, url: "http://article.example.org/" },
      { id: 3, url: "https://private.example.org/", incognito: true },
      { id: 4, url: "https://sleeping.example.org/", discarded: true },
      { id: 5, url: "chrome://extensions/" },
      { id: 6, url: "https://closed.example.org/" },
      { id: 7, url: "https://later.example.org/" },
    ]),
    inject: vi.fn(async (id: number) => {
      if (id === 6) throw new Error("Tab closed");
    }),
  };
}
describe("extension update open-tab recovery", () => {
  it("reattaches eligible main documents independently when another tab refuses", async () => {
    const deps = fixture();
    await recoverUpdatedTabs("update", deps);
    expect(deps.inject.mock.calls.map(([id]) => id)).toEqual([1, 6, 7]);
  });
  it.each(["install", "chrome_update", "shared_module_update"])(
    "does nothing on %s",
    async (reason) => {
      const deps = fixture();
      await recoverUpdatedTabs(reason, deps);
      expect(deps.allowed).not.toHaveBeenCalled();
      expect(deps.tabs).not.toHaveBeenCalled();
    },
  );
  it("waits for migration/reconciliation before checking current authority", async () => {
    const deps = fixture();
    let release!: () => void;
    deps.ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = recoverUpdatedTabs("update", deps);
    await Promise.resolve();
    expect(deps.allowed).not.toHaveBeenCalled();
    release();
    await pending;
    expect(deps.inject).toHaveBeenCalled();
  });
  it("leaves unpaired or declined-access browsers untouched", async () => {
    const deps = fixture();
    deps.allowed.mockResolvedValue(false);
    await recoverUpdatedTabs("update", deps);
    expect(deps.tabs).not.toHaveBeenCalled();
    expect(deps.inject).not.toHaveBeenCalled();
  });
  it("rechecks authority between injections", async () => {
    const deps = fixture();
    deps.allowed.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
    await recoverUpdatedTabs("update", deps);
    expect(deps.inject.mock.calls.map(([id]) => id)).toEqual([1]);
  });
  it("does not inject after startup failure", async () => {
    const deps = fixture();
    deps.ready = Promise.reject(new Error("Storage unavailable"));
    await expect(recoverUpdatedTabs("update", deps)).rejects.toThrow("Storage unavailable");
    expect(deps.inject).not.toHaveBeenCalled();
  });
});
