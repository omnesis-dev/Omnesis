// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";

/** Transcript/run usage is already normalized: promptTokens includes cached input. */
export function formatRecordedUsage(usage) {
  if (!usage || !Number.isFinite(usage.promptTokens) || !Number.isFinite(usage.completionTokens))
    return null;
  const cached = usage.cacheReadTokens ?? 0;
  const created = usage.cacheCreationTokens ?? 0;
  return t("debug.runUsage.inputOutput", { prompt: usage.promptTokens.toLocaleString(), cached: cached ? t("debug.runUsage.cachedSuffix", { count: cached.toLocaleString() }) : "", created: created ? t("debug.runUsage.createdSuffix", { count: created.toLocaleString() }) : "", completion: usage.completionTokens.toLocaleString() });
}

export function runUsageLabel(run, transcripts) {
  if (transcripts.length) return t("debug.runUsage.reportedWithAttempt");
  const usage = formatRecordedUsage(run?.usage);
  return usage ? t("debug.runUsage.runRecord", { usage }) : t("debug.runUsage.notReported");
}

/** Each selected attempt is a separate receipt; missing attempts are never zero spend. */
export function TranscriptUsage({ transcript }) {
  const usage = formatRecordedUsage(transcript.usage);
  return html`<div class="cognition-transcript-meta">
    <strong>${t("debug.runUsage.attemptTokens", { attempt: transcript.attempt })}</strong>${" "}${usage ?? t("debug.runUsage.notReported")}
    <span class="cognition-dim"> · ${usage ? t("debug.runUsage.attemptOnlyNote") : t("debug.runUsage.missingUsageNote")}</span>
  </div>`;
}
