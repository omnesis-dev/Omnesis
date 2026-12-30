// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { getUncheckedFilterRecords } from "../api.js";
import { html } from "htm/preact";
import { useImageUnderstanding } from "../lib/image-understanding.js";
import { DocumentIcon } from "./document-icon.js";
import { Loading } from "./loading.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { t, tRich } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { readFilterPreview } from "./source-filter-requests.js";
import { useScopeLabelGeneration } from "./source-filter-labels.js";
import { CountingRecords } from "./source-filter-table.js";
import { filterApiError } from "./source-filter-fields.js";

/** How long to wait before asking again for counts, when the gateway names no time. */
const COUNT_POLL_MS = 2000;

/** What a failed count reads, wherever counts are shown. */
export function countsUnavailableMessage() {
  return t("filters.preview.countsUnavailable");
}

/** The button that asks again for counts that could not be loaded. */
export function retryCountsLabel() {
  return t("filters.common.tryAgain");
}

/**
 * The whole-account counts of `policy`. While the gateway is still counting
 * it answers `pending`, and the same draft is sent again after the time it
 * names; `pending` stays true until real counts arrive. Counts never decide
 * whether a filter can be applied or saved.
 */
export function useSourceFilterPreview(sourceId, policy) {
  const [attempt, setAttempt] = useState(0);
  const generation = useScopeLabelGeneration();
  const identity = JSON.stringify([generation, sourceId, policy]);
  const current = useRef(identity);
  current.current = identity;
  const [state, setState] = useState({ identity, pending: Boolean(policy), data: null, error: "" });
  useEffect(() => {
    const controller = new AbortController();
    setState((old) =>
      old.identity === identity && old.data
        ? old
        : { identity, pending: Boolean(policy), data: null, error: "" },
    );
    if (policy)
      readFilterPreview(sourceId, policy, controller.signal)
        .then((data) => {
          if (controller.signal.aborted || current.current !== identity) return;
          if (data?.status === "pending")
            setState({ identity, pending: true, data: null, error: "", retryAfterMs: data.retryAfterMs });
          else if (data?.sourceId === sourceId)
            setState({ identity, pending: false, data, error: "" });
        })
        .catch((error) => {
          if (!controller.signal.aborted && current.current === identity)
            setState({
              identity,
              pending: false,
              data: null,
              error: filterApiError(error, countsUnavailableMessage()),
            });
        });
    return () => controller.abort();
  }, [identity, attempt]);
  const currentState =
    state.identity === identity
      ? state
      : { identity, pending: Boolean(policy), data: null, error: "" };
  const waiting = currentState.pending && Number.isFinite(currentState.retryAfterMs);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(
      () => setAttempt((value) => value + 1),
      Math.max(250, currentState.retryAfterMs || COUNT_POLL_MS),
    );
    return () => clearTimeout(timer);
  }, [identity, waiting, currentState.retryAfterMs, attempt]);
  return { ...currentState, policy, sourceId, retry: () => setAttempt((value) => value + 1) };
}

/** Counts that could not be loaded, with the one way to ask again. */
export function CountsUnavailable({ onRetry }) {
  return html`<span class="source-filter-count-error" role="status"
    ><span>${countsUnavailableMessage()}</span
    ><button type="button" class="btn-secondary" onClick=${onRetry}>${retryCountsLabel()}</button></span
  >`;
}

/** Owner-only, paginated inspection of the current draft’s unchecked records. */
function UncheckedRecords({ sourceId, policy }) {
  const pictures = useImageUnderstanding();
  const policyIdentity = JSON.stringify(policy);
  const [page, setPage] = useState(null);
  const [items, setItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setPending(true);
    setError("");
    getUncheckedFilterRecords(sourceId, policy, page ? { after: page } : {}, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setItems((old) => page ? [...old, ...result.items] : result.items);
        setNextCursor(result.nextCursor ?? null);
        setPending(false);
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        setError(filterApiError(reason, t("filters.unchecked.loadError")));
        setPending(false);
      });
    return () => controller.abort();
  }, [sourceId, policyIdentity, page, attempt]);
  return html`<div class="source-filter-unchecked-records" aria-live="polite">
    ${items.length ? html`<ul>${items.map((item) => html`<li key=${item.id}>
      <div class="source-filter-unchecked-item">
        ${pictures && html`<${DocumentIcon} documentId=${item.id} sourceId=${sourceId} />`}
        <a href=${`/portal/doc/${encodeURIComponent(item.id)}`} target="_blank" rel="noopener" title=${item.title || undefined}>${item.title || t("filters.unchecked.untitled")}</a>
      </div>
      <span>${t(item.reason === "older" ? "filters.unchecked.older" : "filters.unchecked.unknown")}</span>
    </li>`)}</ul>` : null}
    ${pending ? html`<${Loading} variant="compact" label=${t("filters.unchecked.loading")} />` : error
      ? html`<p role="alert">${error} <button type="button" class="btn-secondary" onClick=${() => setAttempt((n) => n + 1)}>${retryCountsLabel()}</button></p>`
      : !items.length ? html`<p>${t("filters.unchecked.empty")}</p>` : null}
    ${!pending && !error && nextCursor ? html`<button type="button" class="btn-secondary" onClick=${() => setPage(nextCursor)}>${t("filters.unchecked.more")}</button>` : null}
  </div>`;
}

/** Explain each reason once. Show a combined count only when both reasons apply. */
export function HiddenRecordLines({ data, policy }) {
  const [open, setOpen] = useState(false);
  const older = data?.tooOld ?? 0;
  const unmatched = data?.unmatched ?? 0;
  const unchecked = older + unmatched;
  const lines = [
    older > 0 ? t("filters.preview.older", { count: older, n: formatNumber(older) }) : data?.tooOldText,
    unmatched > 0 ? t("filters.preview.unmatched", { count: unmatched, n: formatNumber(unmatched) }) : data?.unmatchedText,
  ].filter((line) => typeof line === "string" && line.trim());
  if (!unchecked && !lines.length && !data?.needsRepair) return null;
  return html`<div class="source-filter-unchecked">
    ${data?.needsRepair ? html`<p role="alert">${t("filters.preview.repairIdentifiers")}</p>` : null}
    ${older > 0 && unmatched > 0 ? html`<p><strong>${t("filters.unchecked.hidden", { count: unchecked, n: formatNumber(unchecked) })}</strong></p>` : null}
    ${lines.map((line) => html`<p key=${line}>${line}</p>`)}
    ${older > 0 && data.rereadLimit ? html`<details class="filter-sync-coverage">
      <summary>${t("filters.preview.coverage")}</summary>
      <p>${data.rereadLimit}</p>
    </details>` : null}
    ${policy && unchecked > 0 ? html`<button type="button" class="btn-secondary" aria-expanded=${open} onClick=${() => setOpen((value) => !value)}>${t(open ? "filters.unchecked.close" : "filters.unchecked.inspect")}</button>` : null}
    ${open && policy ? html`<${UncheckedRecords} key=${JSON.stringify(policy)} sourceId=${data.sourceId} policy=${policy} />` : null}
  </div>`;
}

/**
 * The counts a preview has for a connected account, or null: a gone account
 * has nothing to count, and its preview only names the saved entries.
 */
export function countedPreview(data) {
  return data && data.connected !== false && Number.isFinite(data.visible) && Number.isFinite(data.hidden)
    ? data
    : null;
}

/** "4 shared  2 hidden": a filter's counts, as the dialog and the level's reviews show them. */
export function SharedHiddenCounts({ data }) {
  const count = (key, value) =>
    tRich(key, { count: value, n: html`<strong>${formatNumber(value)}</strong>` });
  return html`<span>${count("filters.preview.shared", data.visible)}</span
    ><span>${count("filters.preview.hidden", data.hidden)}</span>`;
}

/** The result of a draft filter: how much it shares and hides, and what stays hidden regardless. */
export function FilterPreview({ preview }) {
  if (preview.pending)
    return html`<p class="source-filter-pending" role="status"><${CountingRecords} /></p>`;
  if (preview.error) return html`<${CountsUnavailable} onRetry=${preview.retry} />`;
  const data = countedPreview(preview.data);
  if (!data) return null;
  return html`<section class="source-filter-preview" aria-label=${t("filters.preview.ariaLabel")}>
    <div class="source-filter-counts" role="status"><${SharedHiddenCounts} data=${data} /></div>
    <${HiddenRecordLines} data=${data} policy=${preview.policy} />
  </section>`;
}
