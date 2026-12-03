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
import { navigate } from "../../lib/router.js";
import { errorMessage, formatPrivacyDate } from "../shared/privacy-vocabulary.js";

const TranscriptViewer = lazy(() => import("../cognition.js").then((m) => m.TranscriptViewer));

/** What a compile's outcome reads as, from its run row. */
export function watchCompileOutcome(compile) {
  if (compile?.status === "completed") return { label: "Compiled", tone: "success" };
  if (compile?.failureCode === "refused") return { label: "Could not be compiled", tone: "warning" };
  if (compile?.failureCode === "timed_out") return { label: "Timed out", tone: "warning" };
  if (compile?.status === "pending") return { label: "Compiling", tone: "muted" };
  return { label: "Failed", tone: "warning" };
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
    <a
      class="doc-back"
      href="/portal/watches"
      onClick=${(event) => {
        event.preventDefault();
        navigate("/portal/watches");
      }}
      >← Watches</a
    >
    ${state.loading ? html`<${Loading} label="Loading the compile…" />` : null}
    ${state.error
      ? html`<div class="privacy-banner error" role="alert">Failed to load this compile: ${state.error}</div>`
      : null}
    ${compile
      ? html`<header class="privacy-page-header watch-compile-header">
            <div><h1>${compile.request ?? "Watch request"}</h1></div>
            <p class="privacy-page-lede">
              <span class=${`privacy-item-status ${outcome.tone}`}>${outcome.label}</span>
              ${compile.startedAt ? ` · Started ${formatPrivacyDate(Date.parse(compile.startedAt))}` : ""}
              ${compile.attempts ? ` · ${compile.attempts} ${compile.attempts === 1 ? "attempt" : "attempts"}` : ""}
            </p>
          </header>
          ${compile.refusals.length > 0
            ? html`<section class="privacy-banner warning watch-compile-refusals">
                <strong>Why it could not be compiled</strong>
                <ul>
                  ${compile.refusals.map((refusal) => html`<li key=${refusal.code}>${refusal.sentence}</li>`)}
                </ul>
                <span>The transcript below shows what the compiler looked at and its own words.</span>
              </section>`
            : null}
          <h2 class="privacy-watch-audit-heading">Transcript</h2>
          ${state.data.transcripts.length > 0
            ? html`<${TranscriptViewer}
                refs=${state.data.transcripts}
                loadTranscript=${(fileName) => getWatchCompileTranscript(runId, fileName)}
              />`
            : html`<p class="privacy-empty">No transcript was kept for this compile.</p>`}`
      : null}
  </div>`;
}
