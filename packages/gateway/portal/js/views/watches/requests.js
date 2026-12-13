// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Agents' watch requests that are not a watch yet, pinned with the approvals.
 *
 * An agent's request is compiled before anyone can approve it, and a compile
 * takes a minute or more; until it finishes the request existed nowhere on
 * this page. A request that could not be compiled never became anything at
 * all. Both are rows here: a compiling one says how long it has been going and
 * opens the watch's page, where the compile is followed as it happens; one
 * that was not compiled opens how it was compiled, transcript included.
 * Once a request compiles it leaves this list and reappears as an approval or
 * a watch.
 */

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";

import { listWatchAgentRequests } from "../../api.js";
import { navigate } from "../../lib/router.js";
import { watchPageHref } from "../../lib/watch-paths.js";
import { CallerMark, externalAgentNarrativeName } from "../audit/shared.js";
import { errorMessage, privacyCollection } from "../shared/privacy-vocabulary.js";

/** How often the list is re-read while something is compiling. */
const COMPILING_POLL_MS = 4_000;

function elapsed(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** What one request row says. Exported for tests. */
export function agentWatchRequestDisplay(request, now = Date.now()) {
  const agent = externalAgentNarrativeName(request);
  if (request?.status === "compiling") {
    return {
      title: `${agent} asked for a watch`,
      chip: { label: "Compiling", tone: "muted" },
      detail: `Compiling for ${elapsed(now - request.startedAt)}`,
    };
  }
  const refused = request?.status === "refused";
  return {
    title: refused
      ? `${agent}'s watch request could not be compiled`
      : `${agent}'s watch request failed to compile`,
    chip: { label: "Not compiled", tone: "warning" },
    detail: refused
      ? (request.reasons?.length ? request.reasons : (request.refusals ?? []).map((refusal) => refusal.sentence)).join(" ") || null
      : "The compiler did not produce a watch. Open it to see why.",
  };
}

/**
 * The requests, re-read every few seconds while any is compiling. Calls
 * `onCompiled` when a compiling request leaves the list, which is when it
 * became an approval or a watch.
 */
export function useAgentWatchRequests(onCompiled) {
  const [requests, setRequests] = useState([]);
  const [error, setError] = useState(null);
  const compilingRef = useRef(0);
  const onCompiledRef = useRef(onCompiled);
  onCompiledRef.current = onCompiled;

  const load = useCallback(async () => {
    try {
      const payload = await listWatchAgentRequests();
      const items = privacyCollection(payload, "requests") ?? [];
      const compiling = items.filter((request) => request.status === "compiling").length;
      if (compiling < compilingRef.current) onCompiledRef.current?.();
      compilingRef.current = compiling;
      setRequests(items);
      setError(null);
    } catch (err) {
      if (err?.status === 404) setRequests([]);
      else setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const compiling = requests.some((request) => request.status === "compiling");
  useEffect(() => {
    if (!compiling) return undefined;
    const timer = setInterval(load, COMPILING_POLL_MS);
    return () => clearInterval(timer);
  }, [compiling, load]);

  return { requests, error, reload: load };
}

/**
 * Where one request row opens. A compiling request opens the page its watch
 * will have — by the watch's id where the gateway names it, else by the
 * request's own, which the page resolves from this list. A request that was
 * not compiled opens its compile.
 */
export function agentWatchRequestHref(request) {
  if (request?.status === "compiling") {
    const id = request.watchId ?? request.id;
    return typeof id === "string" && id.length > 0 ? watchPageHref(id) : null;
  }
  return request?.compileRunId
    ? `/portal/watches/compiles/${encodeURIComponent(request.compileRunId)}`
    : null;
}

export function AgentWatchRequestList({ requests, now = Date.now() }) {
  const [dismissed, setDismissed] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem("dismissed-watch-requests") ?? "[]"); }
    catch { return []; }
  });
  const visible = requests.filter((request) => !dismissed.includes(request.id));
  function dismiss(id) {
    const next = [...dismissed, id].slice(-100);
    setDismissed(next);
    try { sessionStorage.setItem("dismissed-watch-requests", JSON.stringify(next)); } catch { /* Storage can be disabled. */ }
  }
  if (visible.length === 0) return null;
  return html`<ul class="privacy-approval-list privacy-subscription-approval-list">
    ${visible.map((request) => {
      const { title, chip, detail } = agentWatchRequestDisplay(request, now);
      const body = html`<span class="privacy-approval-main">
          <strong class="watch-request-title"
            ><${CallerMark} caller=${request} size=${14} class="privacy-feed-device" />${title}</strong
          >
          ${request.label ? html`<span class="watch-row-name">${request.label}</span>` : null}
          <span class=${request.label ? "watch-row-request" : null}>${request.condition}</span>
          ${detail ? html`<span class="watch-request-detail">${detail}</span>` : null}
        </span>
        <span class=${`privacy-item-status ${chip.tone}`}>${chip.label}</span>`;
      const href = agentWatchRequestHref(request);
      return html`<li key=${`${request.status}:${request.id}`}>
        ${href
          ? html`<a
              class="privacy-approval-row"
              href=${href}
              onClick=${(event) => {
                event.preventDefault();
                navigate(href);
              }}
              >${body}</a
            >`
          : html`<div class="privacy-approval-row" aria-busy="true">${body}</div>`}
        ${request.status !== "compiling" ? html`<button type="button" class="btn-tiny watch-request-dismiss"
          onClick=${() => dismiss(request.id)}>${t("watches.requests.dismiss")}</button>` : null}
      </li>`;
    })}
  </ul>`;
}
