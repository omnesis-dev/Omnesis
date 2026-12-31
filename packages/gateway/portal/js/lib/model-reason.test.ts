// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, it } from "vitest";
import type { ModelReasonCode } from "@omnesis/core";

// @ts-expect-error — portal modules ship as plain JS without type declarations.
import { modelReasonText } from "./model-reason.js";
// @ts-expect-error — portal modules ship as plain JS without type declarations.
import { __setLocaleForTest } from "./i18n.js";

afterEach(() => __setLocaleForTest("en"));

const reason = 'Unknown backend "acme" in assignment "acme/acme-large"';
const spoken: Record<ModelReasonCode, string> = {
  service_removed: "The service this used was removed. Choose another model.",
  api_key_missing: "The key for this service is missing. Add it again, or choose another model.",
  model_not_downloaded: "This model isn't downloaded. Download it, or choose another model.",
  remote_inference_disabled:
    "This needs an outside AI service, and those are turned off. Turn them on, or choose another model.",
};

describe("modelReasonText", () => {
  it.each(Object.entries(spoken))("says %s plainly", (reasonCode, text) => {
    expect(modelReasonText({ reason, reasonCode })).toBe(text);
  });

  it("speaks the reader's language", async () => {
    await __setLocaleForTest("de");
    expect(modelReasonText({ reason, reasonCode: "service_removed" })).toBe(
      "Der dafür verwendete Dienst wurde entfernt. Wählen Sie ein anderes Modell.",
    );
  });

  it("keeps the gateway's own reason without a code known here", () => {
    expect(modelReasonText({ reason })).toBe(reason);
    expect(modelReasonText({ reason, reasonCode: "something_newer" })).toBe(reason);
    expect(modelReasonText({ kind: "disabled" })).toBeUndefined();
    expect(modelReasonText(undefined)).toBeUndefined();
  });
});
