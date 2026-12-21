// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * How a watch request was compiled: the request, how the compile ended, and
 * the compiler's transcript.
 *
 * Read through the Watches routes rather than the Brain's, so it opens on an
 * install that runs Watches with the Brain off. The transcript itself is drawn
 * by the same viewer the Brain's run pages use.
 */

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";

import { getWatchCompile, getWatchCompileTranscript } from "../../api.js";
import { Loading } from "../../components/loading.js";
import { lazy } from "../../lib/lazy.js";
import { t } from "../../lib/i18n.js";
import { WatchBreadcrumbs } from "./breadcrumbs.js";
import { compileModel } from "./compiling.js";
import { errorMessage, formatPrivacyDate } from "../shared/privacy-vocabulary.js";

const TranscriptViewer = lazy(() => import("../cognition.js").then((m) => m.TranscriptViewer));

/** What a compile's outcome reads as, from its run row. */
export function watchCompileOutcome(compile) {
  if (compile?.status === "completed") return { label: t("content.watches.compile.compiled"), tone: "success" };
  if (compile?.failureCode === "refused") return { label: t("content.watches.compile.refused"), tone: "warning" };
  if (compile?.failureCode === "timed_out") return { label: t("content.watches.compile.timedOut"), tone: "warning" };
  if (compile?.failureCode === "withdrawn") return { label: t("content.watches.compile.withdrawn"), tone: "muted" };
  if (compile?.status === "pending") return { label: t("content.watches.compile.compiling"), tone: "muted" };
  return { label: t("content.watches.compile.failed"), tone: "warning" };
}

export function WatchCompileRoute({ runId }) {
  const [state, setState] = useState({ loading: true, error: null, data: null });

  useEffect(() => {
    let live = true;
    setState({ loading: true, error: null, data: null });
    getWatchCompile(runId)
      .then((data) => live && setState({ loading: false, error: null, data }))
      .catch((error) => live && setState({ loading: false, error: errorMessage(error), data: null }));
    return () => {
      live = false;
    };
  }, [runId]);

  const compile = state.data?.compile;
  const outcome = compile ? watchCompileOutcome(compile) : null;
  return html`<div class="privacy-view">
    <${WatchBreadcrumbs} trail=${[{ label: state.loading ? null : t("content.watches.compile.crumb") }]} />
    ${state.loading ? html`<${Loading} variant="detail" label=${t("content.watches.compile.loading")} />` : null}
    ${state.error
      ? html`<div class="privacy-banner error" role="alert">${t("content.watches.compile.loadFailed", { error: state.error })}</div>`
      : null}
    ${compile
      ? html`<header class="privacy-page-header watch-compile-header">
            <div><h1>${compile.request ?? t("content.watches.compile.requestFallback")}</h1></div>
            <p class="privacy-page-lede">
              <span class=${`privacy-item-status ${outcome.tone}`}>${outcome.label}</span>
              ${compile.startedAt ? t("content.watches.compile.startedAt", { date: formatPrivacyDate(Date.parse(compile.startedAt)) }) : ""}
              ${compile.attempts ? (compile.attempts === 1 ? t("content.watches.compile.attemptOne", { count: compile.attempts }) : t("content.watches.compile.attemptMany", { count: compile.attempts })) : ""}
            </p>
            ${compileModel(compile)
              ? html`<p class="privacy-page-lede watch-compile-model">${t("content.watches.compile.compiledBy", { model: compileModel(compile) })}</p>`
              : null}
          </header>
          ${compile.refusals.length > 0
            ? html`<section class="privacy-banner warning watch-compile-refusals">
                <strong>${t("content.watches.compile.whyFailed")}</strong>
                <ul>
                  ${compile.refusals.map((refusal) => html`<li key=${refusal.code}>${refusal.sentence}</li>`)}
                </ul>
                <span>${t("content.watches.compile.transcriptHint")}</span>
              </section>`
            : null}
          <h2 class="privacy-watch-audit-heading">${t("content.watches.compile.transcriptHeading")}</h2>
          ${state.data.transcripts.length > 0
            ? html`<${TranscriptViewer}
                refs=${state.data.transcripts}
                loadTranscript=${(fileName) => getWatchCompileTranscript(runId, fileName)}
              />`
            : html`<p class="privacy-empty">${t("content.watches.compile.noTranscript")}</p>`}`
      : null}
  </div>`;
}
