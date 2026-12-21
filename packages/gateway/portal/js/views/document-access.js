// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// "Who can read this?": for one document, every access level with the
// agents connected to it, and whether Answer and Direct can read the
// document there, with the gateway's reason. The gateway runs the same check
// an agent's read runs; this page only lays the answer out.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useState } from "preact/hooks";
import { getDocumentAccess } from "../api.js";
import { t } from "../lib/i18n.js";
import { navigate } from "../lib/router.js";
import { sourceIcon } from "../lib/format.js";
import { AgentIcon, agentIconForApp } from "./access/agent-brand.js";
import { ExternalAgentGlyph } from "./audit/shared.js";
import { CapabilityPill } from "../components/access-pills.js";

/** The two ways an agent reads, in the order the page lists them. */
const VERDICTS = ["answer", "direct"];

function VerdictMark({ readable }) {
  return html`<span class=${`doc-access-mark${readable ? " is-readable" : ""}`}>
    <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      ${readable ? html`<path d="M3 8.5l3.2 3L13 4.5" />` : html`<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />`}
    </svg>
    ${readable ? t("filters.docAccess.canRead") : t("filters.docAccess.cannotRead")}
  </span>`;
}

/** One agent on a level: a connection by its name, an integration with its pill. */
function Agent({ agent }) {
  const icon = agentIconForApp(agent.app);
  return html`<li class="doc-access-agent">
    <span aria-hidden="true">${icon ? html`<${AgentIcon} icon=${icon} size=${18} />` : html`<${ExternalAgentGlyph} />`}</span>
    <span>${agent.name}</span>
    ${agent.kind === "device" ? html`<span class="portal-pill">${t("filters.docAccess.integration")}</span>` : null}
  </li>`;
}

/**
 * One level's card. A capability's pill is coloured when the level grants it
 * and muted when it does not, as everywhere else; whether this document is
 * readable is said by the mark and its words beside it.
 */
function LevelVerdicts({ level }) {
  const headingId = `doc-access-level-${level.id}`;
  return html`<section class="doc-access-level" aria-labelledby=${headingId}>
    <header>
      <h2 id=${headingId}>${level.name}</h2>
      ${level.agents?.length
        ? html`<ul class="doc-access-agents" aria-label=${t("filters.docAccess.agentsUsing", { level: level.name })}>
            ${level.agents.map((agent) => html`<${Agent} key=${agent.id} agent=${agent} />`)}
          </ul>`
        : html`<p class="access-level-empty">${t("filters.docAccess.noConnections")}</p>`}
    </header>
    <dl class="doc-access-verdicts">
      ${VERDICTS.map((capability) => {
        const verdict = level[capability] ?? { readable: false, text: "" };
        return html`<div class="doc-access-verdict" key=${capability}>
          <dt>
            <${CapabilityPill}
              capability=${capability}
              off=${verdict.code === "permission-not-granted"}
            />
          </dt>
          <dd>
            <${VerdictMark} readable=${verdict.readable} />
            ${verdict.text ? html`<p>${verdict.text}</p>` : null}
          </dd>
        </div>`;
      })}
    </dl>
  </section>`;
}

/** What the page says under its title, given the gateway's answer. */
export function DocumentAccessReport({ audit, documentId }) {
  return html`
    <p class="doc-access-subject">
      <a
        href=${`/portal/doc/${encodeURIComponent(documentId)}`}
        onClick=${(event) => {
          event.preventDefault();
          navigate(`/portal/doc/${encodeURIComponent(documentId)}`);
        }}
      >${audit.title || t("filters.docAccess.untitled")}</a>
      <span class="doc-access-source">
        <span class="doc-access-source-icon" aria-hidden="true">${sourceIcon(audit.sourceId)}</span>
        ${[audit.sourceName, audit.accountLabel].filter(Boolean).join(" · ")}
      </span>
    </p>
    <div class="doc-access-notes">
      ${audit.notes?.answer ? html`<p>${audit.notes.answer}</p>` : null}
      ${audit.notes?.owner ? html`<p>${audit.notes.owner}</p>` : null}
    </div>
    ${audit.levels?.length
      ? html`<div class="doc-access-levels">
          ${audit.levels.map((level) => html`<${LevelVerdicts} key=${level.id} level=${level} />`)}
        </div>`
      : html`<p class="doc-access-empty">${t("filters.docAccess.noLevels")}</p>`}
  `;
}

export function DocumentAccessView({ id }) {
  const [state, setState] = useState({ loading: true, audit: null, error: "", missing: false });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true, audit: null, error: "", missing: false });
    getDocumentAccess(id, controller.signal)
      .then((audit) => {
        if (!controller.signal.aborted)
          setState({ loading: false, audit, error: "", missing: false });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setState({
          loading: false,
          audit: null,
          missing: error?.status === 404,
          error: error?.serverMessage || t("filters.docAccess.loadError"),
        });
      });
    return () => controller.abort();
  }, [id, attempt]);
  const back = `/portal/doc/${encodeURIComponent(id)}`;
  return html`<div class="doc-access-view">
    <div class="doc-toolbar">
      <a
        class="doc-back"
        href=${back}
        onClick=${(event) => {
          event.preventDefault();
          navigate(back);
        }}
        >${t("filters.docAccess.back")}</a
      >
    </div>
    <div class="doc-access-page">
      <h1 class="doc-access-title">${t("filters.docAccess.title")}</h1>
      ${state.loading
        ? html`<${Loading} variant="compact" count=${2} label=${t("filters.docAccess.checking")} />`
        : state.missing
          ? html`<p class="doc-access-empty" role="alert">${t("filters.docAccess.gone")}</p>`
          : state.error
            ? html`<div class="doc-access-error" role="alert">
                <p>${state.error}</p>
                <button type="button" class="btn-secondary" onClick=${() => setAttempt((value) => value + 1)}>
                  ${t("filters.common.tryAgain")}
                </button>
              </div>`
            : html`<${DocumentAccessReport} audit=${state.audit} documentId=${id} />`}
    </div>
  </div>`;
}
