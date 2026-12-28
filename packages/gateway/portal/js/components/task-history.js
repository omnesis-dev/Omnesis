// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { getTask } from "../api.js";
import { taskHref } from "../lib/brief-thread.js";
import { docHref } from "../lib/format.js";
import { t } from "../lib/i18n.js";
import { formatDate, formatNumber, formatTime } from "../lib/locale-format.js";
import { navigate } from "../lib/router.js";
import { autoAppliedUndoSeq, historyEventLabel, historyNote } from "../lib/tasks-model.js";
import { Loading } from "./loading.js";

function follow(event) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(event.currentTarget.getAttribute("href"));
}

// An older tab may load this lazy view after an upgrade with its previous
// catalog still in memory. Let the user reload without losing unsaved edits.
function needsReload() {
  const key = "agent.tasks.changeDetails";
  return t(key, { title: "" }) === key;
}

function ReloadHistory() {
  return html`<div>${t("agent.tasks.history")}
    <button class="btn-tiny tasks-reload" type="button" onClick=${() => window.location.reload()}>
      ${t("shell.error.reload")}
    </button>
  </div>`;
}

function HistoryEntry({ event, task, undoSeq, onUndo }) {
  const [expanded, setExpanded] = useState(false);
  const note = historyNote(event);
  const kind = historyEventLabel(event);
  const time = event.at && html`<time datetime=${event.at} class="tasks-history-at">
    ${!task && formatDate(event.at, { dateStyle: "medium" })} ${formatTime(event.at)}
  </time>`;
  const undo = undoSeq === event.seq && html`<button
    type="button"
    class="btn-tiny tasks-history-undo"
    aria-label=${task ? `${t("agent.tasks.undo")} · ${task.title}` : undefined}
    disabled=${!onUndo}
    onClick=${() => onUndo(event.seq)}
  >
    ${task && html`<svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M9 4 4 9l5 5M4 9h10a6 6 0 0 1 0 12h-3"/></svg>`}
    ${t("agent.tasks.undo")}
  </button>`;
  const details = html`
    ${note && html`<span class="tasks-history-note">${note}</span>`}
    ${event.evidence?.map((documentId, index) => html`<a
      key=${documentId}
      href=${docHref({ documentId })}
      onClick=${follow}
    >${t("agent.tasks.evidenceLink", { number: formatNumber(index + 1) })}</a>`)}
    ${event.conversationId && html`<a
      class="tasks-history-link"
      href=${`/portal/agent/${encodeURIComponent(event.conversationId)}`}
      onClick=${follow}
    >${t("agent.tasks.openConversation")}</a>`}
  `;
  if (!task) return html`<li class="tasks-history-entry">
    ${time}<span class="tasks-history-kind">${kind}</span>${undo}${details}
  </li>`;

  const hasDetails = note || event.evidence?.length || event.conversationId;
  return html`<li class="tasks-change">
    <div class="tasks-change-line">
      ${hasDetails ? html`<button
        type="button"
        class="tasks-change-toggle"
        aria-label=${[t("agent.tasks.changeDetails", { title: task.title }), kind, event.at && formatTime(event.at)].filter(Boolean).join(" · ")}
        aria-expanded=${expanded}
        onClick=${() => setExpanded(!expanded)}
      ><span class="tasks-chevron" aria-hidden="true"></span>${time}</button>`
        : html`<span class="tasks-change-time">${time}</span>`}
      <div class="tasks-change-info">
        <a class="tasks-history-task" href=${taskHref(task.id)} onClick=${follow}>${task.title}</a>
        <span>${kind}</span>
      </div>
      ${undo}
    </div>
    ${expanded && hasDetails && html`<div class="tasks-change-details">${details}</div>`}
  </li>`;
}

export function AutomaticChanges({ changes, total, pending, onUndo }) {
  if (!changes?.length) return null;
  if (needsReload()) return html`<${ReloadHistory} />`;
  return html`<details class="tasks-automatic">
    <summary>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 4v5h5M3 9a9 9 0 1 1 0 6M12 7v5l3 2"/>
      </svg>
      ${t("agent.tasks.automaticToday", { count: formatNumber(total ?? changes.length) })}
      <span class="tasks-chevron" aria-hidden="true"></span>
    </summary>
    ${total > changes.length && html`<p>${t("agent.tasks.latestChanges", { shown: formatNumber(changes.length), total: formatNumber(total) })}</p>`}
    <ol class="tasks-history">
      ${changes.map((item) => html`<${HistoryEntry}
        key=${item.event.seq}
        task=${item}
        event=${item.event}
        undoSeq=${item.undoSeq}
        onUndo=${pending[item.id] ? null : () => onUndo(item)}
      />`)}
    </ol>
  </details>`;
}

export function TaskHistory({ id, lastUpdate, onUndo }) {
  const [state, setState] = useState({ loading: true, error: null, history: [], undoSeq: null });
  // Re-read whenever the task changes, so an undo shows in its history.
  useEffect(() => {
    let live = true;
    getTask(id)
      .then((out) => live && setState({ loading: false, error: null, history: out?.history ?? [], undoSeq: out?.undoSeq ?? null }))
      .catch((err) => live && setState({ loading: false, error: err?.serverMessage ?? err?.message ?? String(err), history: [], undoSeq: null }));
    return () => { live = false; };
  }, [id, lastUpdate]);
  const undoable = autoAppliedUndoSeq(state.history, state.undoSeq);
  if (state.loading) return html`<${Loading} variant="compact" label=${t("agent.tasks.loadingHistory")} />`;
  if (state.error) return html`<div class="debug-error">${state.error}</div>`;
  if (state.history.length === 0) return html`<div class="tasks-history-empty">${t("agent.tasks.noHistory")}</div>`;
  if (needsReload()) return html`<${ReloadHistory} />`;
  return html`<ol class="tasks-history" aria-label=${t("agent.tasks.historyAria")}>
    ${state.history.map((event) => html`<${HistoryEntry} key=${event.seq} event=${event} undoSeq=${undoable} onUndo=${onUndo} />`)}
  </ol>`;
}
