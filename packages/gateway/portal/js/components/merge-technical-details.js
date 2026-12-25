// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { getMergeJudgeDecision } from "../api.js";
import { t } from "../lib/i18n.js";
import { DecisionCard } from "./decision-card.js";

/** The decision card behind an automatic check of two people, folded away from the sentence that says what it means. */
export function MergeTechnicalDetails({ judgement }) {
  return html`<details class="merge-technical">
    <summary>${t("content.mergeCand.technicalDetails")}</summary>
    <${DecisionCard} decision=${judgement} loadPayload=${getMergeJudgeDecision} />
  </details>`;
}
