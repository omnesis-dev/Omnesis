// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { CATALOG } from "./catalog.js";
import { planLocalModel, type HostResources } from "./local-model-plan.js";

const GIB = 1024 ** 3;
const mac = (memoryGb: number, freeDiskGb = 200, appleSilicon = true): HostResources => ({
  totalMemoryBytes: memoryGb * GIB,
  freeDiskBytes: freeDiskGb * GIB,
  appleSilicon,
});

describe("private model sizing", () => {
  test.each([
    [8, "whisper-small"],
    [16, "whisper-large-v3-turbo"],
    [24, "whisper-large-v3-turbo"],
    [64, "whisper-large-v3-turbo"],
  ])("a %i GB Mac transcribes with %s", (memoryGb, expected) => {
    const plan = planLocalModel("transcriber", mac(memoryGb), CATALOG);
    expect(plan).toMatchObject({ kind: "model", modelId: expected });
  });

  test("an 8 GB Mac gets a smaller model than a 16 GB one, and a computer without Apple silicon a smaller one still", () => {
    expect(planLocalModel("transcriber", mac(16, 200, false), CATALOG)).toMatchObject({
      modelId: "whisper-small",
    });
    expect(planLocalModel("transcriber", mac(8, 200, false), CATALOG)).toMatchObject({
      modelId: "whisper-base",
    });
  });

  test("low disk picks a model that still leaves room, or none with the space it needs", () => {
    expect(planLocalModel("transcriber", mac(16, 8.6), CATALOG)).toMatchObject({
      kind: "model",
      modelId: "whisper-small",
    });
    const none = planLocalModel("transcriber", mac(16, 5), CATALOG);
    expect(none.kind).toBe("none");
    expect(none.kind === "none" && none.reason).toMatch(
      /needs 8\.1 GB free on this computer; it has 5 GB/,
    );
  });

  test("too little memory sets up nothing and says why", () => {
    const plan = planLocalModel("transcriber", mac(2), CATALOG);
    expect(plan).toEqual({
      kind: "none",
      reason:
        "This computer’s 2 GB of memory is too little for a private model to do this alongside everything else.",
    });
  });

  test("work no private model can do says so", () => {
    expect(planLocalModel("ocr", mac(32), CATALOG)).toEqual({
      kind: "none",
      reason: "No private model can do this on this computer yet.",
    });
  });
});
