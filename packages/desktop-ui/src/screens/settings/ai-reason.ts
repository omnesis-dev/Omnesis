// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ModelReasonCode } from "@omnesis/core";

const WORDS = new Map<string, string>(
  Object.entries({
    service_removed: "The service this used was removed. Choose another model.",
    api_key_missing: "The key for this service is missing. Add it again, or choose another model.",
    model_not_downloaded: "This model isn’t downloaded. Download it, or choose another model.",
    remote_inference_disabled:
      "This needs an outside AI service, and those are turned off. Turn them on, or choose another model.",
  } satisfies Record<ModelReasonCode, string>),
);

interface Unusable {
  reason?: string | null | undefined;
  reasonCode?: string | null | undefined;
}

/**
 * Why a model can’t be used and what to do, for a reason the library names. The work waits for the
 * owner then: nothing goes on by itself.
 */
export const knownReason = (unusable: Unusable | undefined): string | undefined =>
  WORDS.get(unusable?.reasonCode ?? "");

/** Why a model can’t be used. An older library gives only its own sentence, if any. */
export const modelReason = (unusable: Unusable | undefined): string | undefined =>
  knownReason(unusable) ?? unusable?.reason ?? undefined;
