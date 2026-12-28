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

/** The same evidence and undo affordance in Today's digest and each task's history. */
function HistoryEntry({ event, task, undoSeq, onUndo }) {
  const note = historyNote(event);
  return html`<li class="tasks-history-entry">
    ${task && html`<a class="tasks-history-task" href=${taskHref(task.id)} onClick=${follow}>${task.title}</a>`}
    ${event.at && html`<time datetime=${event.at} class="tasks-history-at">
      ${!task && formatDate(event.at, { dateStyle: "medium" })} ${formatTime(event.at)}
    </time>`}
    <span class="tasks-history-kind">${historyEventLabel(event)}</span>
    ${undoSeq === event.seq && onUndo && html`<button type="button" class="btn-tiny tasks-history-undo" onClick=${() => onUndo(event.seq)}>${t("agent.tasks.undo")}</button>`}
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
  </li>`;
}

export function AutomaticChanges({ changes, total, pending, onUndo }) {
  if (!changes?.length) return null;
  return html`<details class="tasks-automatic">
    <summary>${t("agent.tasks.automaticToday", { count: formatNumber(total ?? changes.length) })}</summary>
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
  return html`<ol class="tasks-history" aria-label=${t("agent.tasks.historyAria")}>
    ${state.history.map((event) => html`<${HistoryEntry} key=${event.seq} event=${event} undoSeq=${undoable} onUndo=${onUndo} />`)}
  </ol>`;
}
