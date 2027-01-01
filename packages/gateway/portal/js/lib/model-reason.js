// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Why a model cannot be used, in the portal's own words where the gateway names
// the reason (`ModelReasonCode` in `@omnesis/core`).

import { t } from "./i18n.js";

const KEY_BY_CODE = new Map([
  ["service_removed", "settings.models.reason.serviceRemoved"],
  ["api_key_missing", "settings.models.reason.keyMissing"],
  ["model_not_downloaded", "settings.models.reason.notDownloaded"],
  ["remote_inference_disabled", "settings.models.reason.outsideOff"],
]);

/** Whether the owner has to act before the model can run: nothing goes on by itself until then. */
export const needsOwner = (unusable) => KEY_BY_CODE.has(unusable?.reasonCode);

/**
 * What to say about an assignment, a service or a picture status that cannot be
 * used. One without a code known here, as an older gateway sends, keeps its own
 * `reason`; undefined when it gives none.
 */
export function modelReasonText(unusable) {
  const key = KEY_BY_CODE.get(unusable?.reasonCode);
  return key ? t(key) : unusable?.reason;
}
