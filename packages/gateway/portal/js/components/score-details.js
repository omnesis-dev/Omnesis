// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";

export function ScoreDetails({ breakdown }) {
  if (!breakdown) return null;

  return html`
    <div class="score-details">
      ${breakdown.bm25Rank != null && html`<span>${t("content.score.bm25", { rank: breakdown.bm25Rank })}</span>`}
      ${breakdown.vectorRank != null && html`<span>${t("content.score.vec", { rank: breakdown.vectorRank })}</span>`}
      ${breakdown.temporalRank != null && html`<span>${t("content.score.time", { rank: breakdown.temporalRank })}</span>`}
      ${breakdown.imageRank != null && html`<span>${t("content.score.image", { rank: breakdown.imageRank })}</span>`}
      ${breakdown.imageStrength != null && html`<span>${t("content.score.imageStrength", { strength: breakdown.imageStrength.toFixed(2) })}</span>`}
      ${breakdown.rrfScore != null && html`<span>${t("content.score.rrf", { score: breakdown.rrfScore.toFixed(4) })}</span>`}
      ${breakdown.rankBonus != null && html`<span>${t("content.score.rankBonus", { bonus: breakdown.rankBonus.toFixed(3) })}</span>`}
      ${breakdown.typeBoost != null && html`<span>${t("content.score.typeBoost", { boost: breakdown.typeBoost.toFixed(3) })}</span>`}
      ${breakdown.relevanceBoost != null && html`<span>${t("content.score.relevanceBoost", { boost: breakdown.relevanceBoost.toFixed(3) })}</span>`}
      ${breakdown.finalScore != null && html`<span>${t("content.score.final", { score: breakdown.finalScore.toFixed(4) })}</span>`}
    </div>
  `;
}
