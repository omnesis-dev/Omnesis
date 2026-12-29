// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t, tRich } from "../lib/i18n.js";
import { navigate } from "../lib/router.js";

const EMBEDDING_SETTINGS_PATH = "/portal/settings/models/embedder";

/**
 * Rendered in the Search view while the indexer worker is still loading
 * its embedding model (typically ~15s after gateway start). Search still
 * answers during this window, but on keyword matching alone — the banner
 * warns the user before they form a wrong impression of the result
 * quality.
 *
 * States handled:
 *   spawning       → worker thread hasn't reported ready yet
 *   loading-model  → model is actively loading from disk
 *   failed         → init threw (e.g. DB open error); shows the reason
 *   disabled       → keyword-only mode, model missing, or indexing turned off
 *
 * `status: "ready"` hides the card. `imageSearch` says pictures are searched by
 * what they show, so that only text is limited to keywords.
 */
export function IndexerWarmingCard({ readiness, imageSearch = false }) {
  const ix = readiness?.indexer;
  if (!ix || ix.status === "ready") return null;

  let title;
  let body;
  let tone = "warming";

  if (ix.status === "spawning" || ix.status === "loading-model") {
    const pct = typeof ix.progress === "number" ? Math.round(ix.progress * 100) : null;
    const stageLabels = {
      "hnsw-backfill": t("content.indexerWarming.stageHnsw"),
      "loading-model": t("content.indexerWarming.stageModel"),
      "warmup": t("content.indexerWarming.stageWarmup"),
      "initial-cycle": t("content.indexerWarming.stageInitial"),
    };
    const stageLabel = ix.stage ? stageLabels[ix.stage] || ix.stage : null;
    title = t("content.indexerWarming.warmingTitle");
    body = html`
      <p>${t("content.indexerWarming.warmingBody")}</p>
      ${pct !== null && html`
        <div class="indexer-warming-progress-wrap">
          ${stageLabel && html`<span class="indexer-warming-stage">${stageLabel}</span>`}
          <div class="indexer-warming-progress-bar">
            <div class="indexer-warming-progress-fill" style=${{ width: `${pct}%` }} />
          </div>
          <span class="indexer-warming-progress-label">${pct}%</span>
        </div>
      `}
      ${ix.message ? html`<p class="indexer-warming-note">${ix.message}</p>` : null}
    `;
  } else if (ix.status === "failed") {
    tone = "error";
    title = t("content.indexerWarming.failedTitle");
    body = html`
      <p>${t("content.indexerWarming.failedBody")}</p>
      <pre class="indexer-warming-reason">${ix.reason}</pre>
      <p class="indexer-warming-note">
        ${tRich("content.indexerWarming.failedHint", { path: html`<code>~/.config/omnesis/</code>` })}
      </p>
    `;
  } else if (ix.status === "disabled") {
    const reason = typeof ix.reason === "string" ? ix.reason : "";
    const missingModel = /model not found/i.test(reason);
    if (ix.keywordIndexingActive || missingModel) {
      const diagnostic = reason.replace(/; keyword indexing active$/, "");
      tone = "info";
      title = ix.keywordIndexingActive
        ? t(imageSearch ? "content.indexerWarming.keywordOnlyWithImages" : "content.indexerWarming.keywordOnlyTitle")
        : t("content.indexerWarming.missingModelTitle");
      body = html`
        <p>
          ${tRich("content.indexerWarming.setupModelBody", {
            link: html`<a href=${EMBEDDING_SETTINGS_PATH} onClick=${(event) => {
              if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              navigate(EMBEDDING_SETTINGS_PATH);
            }}>${t("content.indexerWarming.setupModelLink")}</a>`,
          })}
        </p>
        ${diagnostic && diagnostic !== "Embedder assignment disabled" && html`
          <details>
            <summary class="indexer-warming-note">${t("content.indexerWarming.technicalDetails")}</summary>
            <pre class="indexer-warming-reason">${diagnostic}</pre>
          </details>
        `}
      `;
    } else {
      tone = "error";
      title = t("content.indexerWarming.disabledTitle");
      body = html`
        <p>${t("content.indexerWarming.disabledBody")}</p>
        <pre class="indexer-warming-reason">${ix.reason}</pre>
      `;
    }
  } else {
    return null;
  }

  return html`
    <div class=${`indexer-warming-card indexer-warming-${tone}`}>
      <div class="indexer-warming-header">
        ${tone !== "info" && html`
          <span class="indexer-warming-pill">${tone === "error" ? t("content.indexerWarming.pillError") : t("content.indexerWarming.pillWarming")}</span>
        `}
        <span class="indexer-warming-title">${title}</span>
      </div>
      <div class="indexer-warming-body">${body}</div>
    </div>
  `;
}
