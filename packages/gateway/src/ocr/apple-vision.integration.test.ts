// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The real Apple Vision program on a real Mac. Opt-in, because it needs macOS
 * with its command line tools:
 *
 *   OMNESIS_APPLE_VISION_TEST=1 npm run test:unit:vitest -- \
 *     packages/gateway/src/ocr/apple-vision.integration.test.ts
 */

import { expect, test } from "vitest";
import { AppleVisionOcr, appleVisionProblem } from "./apple-vision-ocr.js";

const run = process.env.OMNESIS_APPLE_VISION_TEST === "1" ? test : test.skip;

/** "Invoice total 4821" in black on a fully transparent background. */
const TRANSPARENT_PNG = Buffer.from(
  [
    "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",
  ].join(""),
  "base64",
);

run(
  "reads dark text on a transparent background",
  async () => {
    expect(await appleVisionProblem()).toBeNull();
    const result = await new AppleVisionOcr().recognize(TRANSPARENT_PNG, "image/png");
    expect(result.text).toBe("Invoice total 4821");
  },
  120_000,
);
