// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { HttpCompletionError } from "../inference/http-completer.js";
import { probeImage } from "../image-search/dialects.js";
import { probeVision } from "./vision-probe.js";
import type { CompleteCapability, CompletionOptions } from "@omnesis/core";

function model(answer: (opts?: CompletionOptions) => string): CompleteCapability {
  return {
    name: "scripted",
    modelId: "scripted",
    complete: async (_prompt, opts) => answer(opts),
    dispose: async () => {},
  };
}

const BLUE = Buffer.from(probeImage([30, 60, 210]).bytes);
const sees = (opts?: CompletionOptions) =>
  Buffer.from(opts!.images![0]!.bytes).equals(BLUE) ? "It is blue." : "Yellow";

const refuses = (status: number) => () => {
  throw new HttpCompletionError(status, `HTTP completer ${status}`);
};

describe("probeVision", () => {
  it("accepts a model that names both colours", async () => {
    expect(await probeVision(model(sees))).toEqual({ sees: true });
  });

  it.each(["Blue", "red, green, blue or yellow", "I cannot see pictures.", ""])(
    "refuses a model that answers %j to every picture",
    async (answer) => {
      expect(await probeVision(model(() => answer))).toMatchObject({ sees: false });
    },
  );

  it("asks for the answer without thinking, which a model without a picture can do for minutes", async () => {
    const asked: Array<boolean | undefined> = [];
    await probeVision(
      model((opts) => {
        asked.push(opts?.withoutThinking);
        return sees(opts);
      }),
    );
    expect(asked).toEqual([true, true]);
  });

  it("refuses a backend that rejects pictures or the key, and says which", async () => {
    expect(await probeVision(model(refuses(400)))).toMatchObject({
      sees: false,
      detail: expect.stringContaining("does not accept pictures"),
    });
    expect(await probeVision(model(refuses(401)))).toMatchObject({
      sees: false,
      detail: expect.stringContaining("refused the key"),
    });
  });

  it("reaches no verdict when the backend is busy or down", async () => {
    await expect(probeVision(model(refuses(503)))).rejects.toThrow("503");
    await expect(
      probeVision(
        model(() => {
          throw new Error("fetch failed");
        }),
      ),
    ).rejects.toThrow("fetch failed");
  });
});
