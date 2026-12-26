// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { describe, test, expect, vi } from "vitest";
import { AppleVisionOcr, appleVisionProblem } from "./apple-vision-ocr.js";

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../process-launcher/index.js", async (original) => ({
  ...(await original<typeof import("../process-launcher/index.js")>()),
  processLauncher: () => ({ run }),
}));
vi.mock("@omnesis/core", async (original) => ({
  ...(await original<typeof import("@omnesis/core")>()),
  runsInManagedRuntime: () => true,
}));

const enc = (s: string) => new TextEncoder().encode(s);

describe("AppleVisionOcr", () => {
  test("a managed Mac probes and runs the bundled helper without launching developer tools", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    try {
      const helper = fileURLToPath(new URL("./apple-vision-ocr", import.meta.url));
      run
        .mockResolvedValueOnce({ exitCode: 0 })
        .mockResolvedValueOnce({ exitCode: 0, stdout: enc("Sample text") })
        .mockResolvedValueOnce({ exitCode: 5 });
      expect(await appleVisionProblem()).toBeNull();
      expect((await new AppleVisionOcr().recognize(enc("fixture"), "image/png")).text).toBe(
        "Sample text",
      );
      expect(await appleVisionProblem()).toContain("bundled Apple Vision");
      expect(run.mock.calls.map(([program]) => program)).toEqual([helper, helper, helper]);
      expect(run.mock.calls[0][1]).toEqual(["--check"]);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  test("spills the image to a temp file and runs the Vision helper", async () => {
    let seenPath = "";
    let existedDuringRun = false;
    const runHelper = vi.fn(async (imagePath: string) => {
      seenPath = imagePath;
      existedDuringRun = existsSync(imagePath);
      return "Whiteboard notes\nQ3 launch";
    });
    const ocr = new AppleVisionOcr({ runHelper });
    const result = await ocr.recognize(enc("HEICDATA"), "image/heic", { language: "en" });

    expect(result.text).toBe("Whiteboard notes\nQ3 launch");
    expect(result.language).toBe("en");
    expect(runHelper).toHaveBeenCalledOnce();
    expect(existedDuringRun).toBe(true);
    expect(existsSync(seenPath)).toBe(false); // cleaned up afterwards
  });

  test("forwards the language hint to the helper", async () => {
    const runHelper = vi.fn(async () => "x");
    const ocr = new AppleVisionOcr({ runHelper });
    await ocr.recognize(enc("i"), "image/png", { language: "fr" });
    expect(runHelper.mock.calls[0][1]).toMatchObject({ language: "fr" });
  });

  test("has no problem when a runner is injected", async () => {
    expect(await appleVisionProblem(async () => "x")).toBeNull();
  });

  test("names macOS as the requirement off macOS (no injected runner)", async () => {
    if (process.platform === "darwin") return; // can't assert the negative on a Mac
    expect(await appleVisionProblem()).toBe("Apple Vision only runs on macOS.");
  });
});
