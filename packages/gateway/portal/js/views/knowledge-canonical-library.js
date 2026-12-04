// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { lazy } from "../lib/lazy.js";
import { DevAnnotateButton } from "../components/dev-annotate-button.js";
import { loopDeadlineLabel } from "./knowledge-loop-library.js";
import { t } from "../lib/i18n.js";
export const ObservationDetail = lazy(() =>
  import("./cognition-observations.js").then((module) => module.ObservationDetail),
);
export function libraryStatusOptions(kind) {
  return kind === "loop" ? [
    ["all", t("content.knowledge.statusAllOutcomes")], ["active", t("content.knowledge.statusActive")], ["resolved", t("content.knowledge.statusResolved")],
    ["retired", t("content.knowledge.statusRetired")], ["open", t("content.knowledge.statusOpen")], ["snoozed", t("content.knowledge.statusSnoozed")],
    ["done", t("content.knowledge.statusDone")], ["dismissed", t("content.knowledge.statusDismissed")], ["decayed", t("content.knowledge.statusDecayed")], ["deleted", t("content.knowledge.statusDeleted")],
  ] : kind === "observation" ? [
    ["all", t("content.knowledge.statusAllObs")], ["open", t("content.knowledge.statusOpen")], ["live", t("content.knowledge.statusLive")], ["held", t("content.knowledge.statusHeld")],
    ["shipped", t("content.knowledge.statusShipped")], ["dropped", t("content.knowledge.statusDropped")],
  ] : [];
}
export function libraryStateLabel(node) {
  const value = node.canonicalFields?.state;
  if (!value) return "";
  const label = String(value).replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
  return node.libraryType === "retired-loop" ? t("content.knowledge.retiredPrefix", { label }) : label;
}
export function RetirementMetadata({ node }) {
  const fields = node.canonicalFields ?? {};
  if (fields.recurrenceCount == null) return null;
  return html`<span>${t("content.knowledge.recurrencesCount", { count: fields.recurrenceCount })}${fields.cadenceDays == null ? "" : t("content.knowledge.cadenceDaysSuffix", { days: fields.cadenceDays })}</span>`;
}
export function RetiredLoopDetail({ node, developer = false }) {
  const fields = node.canonicalFields;
  return html`<article class="kn-reader">
    <header class="kn-reader-header"><div class="kn-eyebrow">${t("content.knowledge.retiredOutcomeEyebrow")}</div>
      <h2>${node.title || t("content.knowledge.untitledOutcome")}</h2>
      <span class="kn-badge">${libraryStateLabel(node)}</span>
      <${DevAnnotateButton} developer=${developer} target=${{ targetType: "retired_loop", targetId: fields.originalLoopId, label: node.title }} />
    </header>
    <div class="kn-reader-body">
      <p>${node.plainText}</p>
      <dl class="kn-facts">
        <dt>${t("content.knowledge.factRecurrences")}</dt><dd>${fields.recurrenceCount ?? 0}</dd>
        <dt>${t("content.knowledge.factCadence")}</dt><dd>${fields.cadenceDays == null ? t("content.knowledge.notEstablished") : t("content.knowledge.daysValue", { days: fields.cadenceDays })}</dd>
        <dt>${t("content.knowledge.factDeadline")}</dt><dd>${loopDeadlineLabel(fields.deadline)}</dd>
        <dt>${t("content.knowledge.factImportance")}</dt><dd>${typeof fields.importance === "number" ? `${Math.round(fields.importance * 100)}%` : t("content.knowledge.notSet")}</dd>
        <dt>${t("content.knowledge.factCreated")}</dt><dd>${fields.createdAt ? new Date(fields.createdAt).toLocaleString() : t("content.knowledge.notRecorded")}</dd>
        <dt>${t("content.knowledge.factRetired")}</dt><dd>${new Date(fields.retiredAt).toLocaleString()}</dd>
      </dl>
      <p class="kn-caption">${t("content.knowledge.retiredCaption")}</p>
    </div>
  </article>`;
}
