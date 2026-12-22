// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { appleRuntimeProblem, appleRuntimes } from "./native-runtimes.js";

const mac = (macos: number | null, sdk: number | null) => ({
  macosVersion: () => macos,
  sdkVersion: vi.fn(async () => sdk),
});
const summary = async (macos: number, sdk: number | null) =>
  (await appleRuntimes(mac(macos, sdk))).map(({ id, available, issue }) => [id, available, issue]);

describe("appleRuntimes", () => {
  test("offers nothing off macOS, without looking for developer tools", async () => {
    const elsewhere = mac(null, null);
    expect(await appleRuntimes(elsewhere)).toEqual([]);
    expect(elsewhere.sdkVersion).not.toHaveBeenCalled();
    expect(await appleRuntimeProblem("apple-speech", elsewhere)).toBe(
      "Apple Speech only runs on macOS.",
    );
  });

  test("offers both for their roles on a current Mac", async () => {
    expect(await appleRuntimes(mac(26, 26))).toEqual([
      { id: "apple-vision", role: "ocr", name: "Apple Vision", available: true },
      { id: "apple-speech", role: "transcriber", name: "Apple Speech", available: true },
    ]);
    expect(await appleRuntimeProblem("apple-speech", mac(27, 27))).toBeNull();
  });

  test("the Mac app offers bundled Vision without tools while Speech still needs them", async () => {
    const host = { ...mac(26, null), bundledVisionAvailable: vi.fn(async () => true) };
    expect(await appleRuntimeProblem("apple-vision", host)).toBeNull();
    expect(host.sdkVersion).not.toHaveBeenCalled();
    expect(await appleRuntimes(host)).toMatchObject([
      { id: "apple-vision", available: true },
      { id: "apple-speech", available: false, issue: "tools-missing" },
    ]);
    host.bundledVisionAvailable.mockResolvedValue(false);
    expect(await appleRuntimeProblem("apple-vision", host)).toContain("bundled Apple Vision");
    expect((await appleRuntimes(host))[0]).toMatchObject({ available: false });
  });

  test("names what stands in the way", async () => {
    expect(await summary(15, 15)).toEqual([
      ["apple-vision", true, undefined],
      ["apple-speech", false, "macos-too-old"],
    ]);
    expect(await summary(26, 15)).toEqual([
      ["apple-vision", true, undefined],
      ["apple-speech", false, "tools-too-old"],
    ]);
    expect(await summary(26, null)).toEqual([
      ["apple-vision", false, "tools-missing"],
      ["apple-speech", false, "tools-missing"],
    ]);
    expect(await appleRuntimeProblem("apple-vision", mac(26, null))).toContain(
      "xcode-select --install",
    );
  });
});
