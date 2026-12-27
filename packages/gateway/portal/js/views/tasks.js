// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Tasks — a bullet-journal view of the user's own tasks, backed by `/tasks`.
 *
 * Interaction is click-first: the bullet completes a task (or reopens a
 * resolved one); a click anywhere else on the row's line expands it in place
 * to show its actions —
 * Done with an optional note, the quick moves, Strike, Edit, History and,
 * where the gateway serves it, Chat about this, which opens a new
 * conversation about the task.
 * Every change answers with a receipt that the toast shows with Undo. While
 * a change is in flight its row shows the outcome (a completion's check) and
 * takes no further action, and a completion the gateway finds already done
 * reloads the view instead of reporting an error.
 * In experimental mode the Brain's suggestions live under Suggested: the
 * bullet marks one already done, and its line offers Accept (for a chosen
 * time), Accept with a note the note agent applies to it, and Ignore, which
 * leaves the Brain tracking it out of Tasks. A task the Brain proposes to
 * change shows the proposal inline with Confirm / Keep and keeps its values
 * until confirmed. Both exist only where the Brain
 * runs, so neither surface appears outside experimental mode. A task lists
 * the documents it refers to under its title, each a link to the document
 * view. Tasks are added through Tell Omnesis, which the Today view points to.
 * Pure logic (dates, labels, grouping) lives in
 * `lib/tasks-model.js`.
 */

import { PageState } from "../components/page-state.js";
import { Loading } from "../components/loading.js";
import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { getStatus, getTask, listTasks, openTaskConversation, taskAction, undoTask } from "../api.js";
import { navigate } from "../lib/router.js";
import { DocumentIcon } from "../components/document-icon.js";
import { docHref, sourceLabel } from "../lib/format.js";
import {
  TASK_VIEWS,
  actionAlreadyApplied,
  countLabel,
  editBody,
  emptyViewMessage,
  groupTasks,
  autoAppliedUndoSeq,
  historyEventLabel,
  historyNote,
  isResolved,
  localDay,
  pendingBullet,
  proposalText,
  quickMoves,
  resolveTaskView,
  scheduleEditorState,
  shortDayLabel,
  suggestionAcceptBody,
  suggestionWhenOptions,
  taskBullet,
  taskDocumentsShown,
  taskMetaItems,
  viewCount,
  visibleTaskViews,
} from "../lib/tasks-model.js";
import { publishTaskCounts } from "../lib/task-counts.js";

import { noteAgentNotice } from "../lib/note-agent.js";
import { t, tRich } from "../lib/i18n.js";

const TOAST_MS = 8000;

function errorText(err) {
  return err?.serverMessage ?? err?.message ?? String(err);
}

export function TasksView({ taskView = "today", focusTaskId = null, experimental = false, chatAvailable = false }) {
  const view = resolveTaskView(taskView, experimental);
  const [status, setStatus] = useState(null);
  const notice = noteAgentNotice(status);
  useEffect(() => {
    let live = true;
    getStatus().then((value) => { if (live) setStatus(value); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const [today, setToday] = useState(() => localDay());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // The open tasks per view, kept across tab switches so the counts on the
  // tabs never blank out while the next view loads.
  const [counts, setCounts] = useState(null);
  const [expandedId, setExpandedId] = useState(focusTaskId);
  // The task a link opened (`?task=`), read on its own so it shows even when
  // the current view does not list it.
  const [focusTask, setFocusTask] = useState(null);
  const [toast, setToast] = useState(null);
  const [actionError, setActionError] = useState(null);
  // The action in flight per task id. The state draws the row; the ref
  // refuses a second request before the first re-render lands.
  const [pending, setPending] = useState({});
  const inFlight = useRef(new Set());
  const loadSeq = useRef(0);
  const toastTimer = useRef(null);

  async function loadFocus() {
    if (!focusTaskId) {
      setFocusTask(null);
      return;
    }
    try {
      const result = await getTask(focusTaskId);
      setFocusTask(result?.task ?? null);
    } catch {
      setFocusTask(null);
    }
  }

  async function load() {
    loadFocus();
    const day = localDay();
    setToday(day);
    const seq = ++loadSeq.current;
    try {
      const page = await listTasks(view, day);
      if (seq !== loadSeq.current) return;
      setData(page);
      setCounts(page?.counts ?? null);
      publishTaskCounts(page?.counts);
      setError(null);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setError(errorText(err));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    setData(null);
    setExpandedId(focusTaskId);
    load();
  }, [view, focusTaskId]);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  function showReceipt(receipt) {
    clearTimeout(toastTimer.current);
    if (!receipt?.text) {
      setToast(null);
      return;
    }
    setToast({ text: receipt.text, undoSeq: receipt.undoSeq ?? null, id: Date.now() });
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }

  // Run one mutation: show its receipt, then re-read the view so the row
  // lands where the gateway now places it. A refusal saying the outcome
  // already holds reloads the view like a success.
  async function mutate(request, alreadyApplied = () => false) {
    setActionError(null);
    try {
      const result = await request();
      showReceipt(result?.receipt);
      await load();
      return true;
    } catch (err) {
      if (alreadyApplied(err)) {
        await load();
        return true;
      }
      setActionError(errorText(err));
      return false;
    }
  }

  // One action per task at a time: the row shows it as pending until the
  // view has reloaded, and a click meanwhile sends nothing.
  async function act(task, body) {
    if (inFlight.current.has(task.id)) return false;
    inFlight.current.add(task.id);
    setPending((current) => ({ ...current, [task.id]: body.action }));
    try {
      return await mutate(
        () => taskAction(task.id, body),
        (err) => actionAlreadyApplied(body, err),
      );
    } finally {
      inFlight.current.delete(task.id);
      setPending(({ [task.id]: _done, ...rest }) => rest);
    }
  }

  async function undo(seq) {
    clearTimeout(toastTimer.current);
    setToast(null);
    await mutate(() => undoTask(seq));
  }

  const tasks = data?.tasks ?? [];
  const groups = groupTasks(view, tasks, today);
  const focusOutsideView = focusTask && !tasks.some((task) => task.id === focusTask.id) ? focusTask : null;
  const row = (task) => html`<${TaskRow}
    key=${task.id}
    task=${task}
    view=${view}
    today=${today}
    experimental=${experimental}
    chatAvailable=${chatAvailable}
    expanded=${expandedId === task.id}
    focused=${focusTaskId === task.id}
    pending=${pending[task.id] ?? null}
    onToggle=${() => setExpandedId(expandedId === task.id ? null : task.id)}
    act=${(body) => act(task, body)}
    onUndo=${undo}
  />`;
  const proposals = experimental ? data?.counts?.proposals ?? 0 : 0;

  return html`
    <div class="tasks-view">
      <header class="privacy-page-header tasks-header">
        <div><h1>${t("agent.tasks.title")}</h1></div>
        <span class="tasks-header-day">${shortDayLabel(today)} ${today.slice(0, 4)}</span>
      </header>

      ${notice && html`<p class="tasks-add-hint" role="status">${notice} <a href="/portal/settings/models/agent">${t("agent.tasks.openAgentSettings")}</a></p>`}

      <nav class="tasks-tabs" aria-label=${t("agent.tasks.viewsAria")}>
        ${visibleTaskViews(experimental).map((v) => {
          const active = v.key === view;
          const count = viewCount(counts, v.key);
          const href = v.key === "today" ? "/portal/tasks" : `/portal/tasks/${v.key}`;
          return html`<a
            key=${v.key}
            href=${href}
            class=${`tasks-tab${active ? " active" : ""}`}
            aria-current=${active ? "page" : undefined}
            onClick=${(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              navigate(href);
            }}
          >
${countLabel(v.label, count)}</a>`;
        })}
      </nav>

      ${view === "today" && html`<p class="tasks-add-hint">
        ${tRich(notice ? "agent.tasks.tellOmnesisNoteOnly" : "agent.tasks.tellOmnesisHint", {
          link: html`<a
            href="/portal/capture"
            onClick=${(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              navigate("/portal/capture");
            }}
          >${t("agent.tasks.tellOmnesisLink")}</a>`,
        })}
      </p>`}

      ${proposals > 0 && view !== "suggested" && html`
        <p class="tasks-proposals-note">
          ${proposals === 1 ? t("agent.tasks.proposalsOne") : t("agent.tasks.proposalsMany", { count: proposals })}
        </p>`}

      ${actionError && html`<div class="debug-error tasks-error" role="alert">
        <span>${actionError}</span>
        <button type="button" class="capture-error-dismiss" aria-label=${t("agent.tasks.dismiss")} onClick=${() => setActionError(null)}>×</button>
      </div>`}

      ${focusOutsideView && html`<section class="tasks-group tasks-focus-group" aria-label=${t("agent.tasks.openedTaskAria")}>
        <ul class="tasks-list">${row(focusOutsideView)}</ul>
      </section>`}

      ${loading && !data
        ? html`<${Loading} label=${t("agent.tasks.loading")} />`
        : error
          ? html`<${PageState} title=${t("agent.tasks.loadErrorTitle")} message=${t("agent.tasks.loadErrorMessage")} error=${error} onRetry=${load} />`
          : html`<div class="tasks-groups">
              ${groups.map((group) => html`
                <section key=${group.key} class="tasks-group" aria-label=${group.label ?? TASK_VIEWS.find((v) => v.key === view)?.label}>
                  ${group.label && html`<h2 class="tasks-group-title">${group.label}</h2>`}
                  ${group.tasks.length === 0
                    ? html`<div class="tasks-empty">${emptyViewMessage(view)}</div>`
                    : html`<ul class="tasks-list">
                        ${group.tasks.map(row)}
                      </ul>`}
                </section>`)}
            </div>`}

      ${toast && html`<div class="toast tasks-toast" role="status" aria-live="polite" key=${toast.id}>
        <span>${toast.text}</span>
        ${toast.undoSeq != null && html`<button type="button" class="tasks-toast-undo" onClick=${() => undo(toast.undoSeq)}>${t("agent.tasks.undo")}</button>`}
        <button type="button" class="tasks-toast-close" aria-label=${t("agent.tasks.dismiss")} onClick=${() => setToast(null)}>×</button>
      </div>`}
    </div>
  `;
}

/** Small inline icons for the meta line (Lucide outlines), one per item kind. */
const META_ICONS = {
  calendar: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/></svg>`,
  flag: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/></svg>`,
  carried: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5 5.5 5.5 0 0 0 9.5 20H13"/></svg>`,
  person: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 0 0-16 0"/></svg>`,
  waiting: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/></svg>`,
  note: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`,
};

function TaskMeta({ task, view, today }) {
  const items = taskMetaItems(task, view, today);
  if (items.length === 0) return null;
  return html`<div class="tasks-meta">
    ${items.map((item) => html`<span key=${item.icon ?? item.text} class=${`tasks-meta-item tasks-meta-${item.tone}`}>
      ${item.icon && META_ICONS[item.icon]}${item.tone === "danger" ? html`<span class="sr-only">${t("agent.tasks.overdueSr")}</span>` : null}${item.text}
    </span>`)}
  </div>`;
}

/**
 * Whether a click on a row's line should open or close its actions: anywhere
 * on the line except a control with its own behaviour — the bullet, a
 * document link, a proposal's or suggestion's buttons — or a drag that
 * selected text.
 */
export function isRowToggleClick(event) {
  const target = event.target;
  if (target?.closest?.("button, a, input, select, textarea, label, .tasks-proposal, .tasks-suggestion-actions")) {
    return false;
  }
  return !String(window.getSelection?.() ?? "");
}

function TaskRow({ task, view, today, experimental, chatAvailable = false, expanded, focused = false, pending = null, onToggle, act, onUndo }) {
  const rowRef = useRef(null);
  // A task opened by a link is brought into view once it renders.
  useEffect(() => {
    if (focused) rowRef.current?.scrollIntoView?.({ block: "center" });
  }, [focused]);
  const bullet = pendingBullet(taskBullet(task), pending);
  const resolved = isResolved(task);
  const suggested = view === "suggested";
  const busy = pending !== null;
  const proposal = experimental ? proposalText(task.proposedChange) : null;
  const detailId = `task-detail-${task.id}`;
  const bulletLabel = suggested
    ? t("agent.tasks.bulletMarkDone", { title: task.title })
    : resolved
      ? t("agent.tasks.bulletReopen", { title: task.title })
      : t("agent.tasks.bulletComplete", { title: task.title });
  return html`<li
    ref=${rowRef}
    class=${`tasks-row tasks-row-${bullet}${expanded ? " expanded" : ""}${focused ? " focused" : ""}${busy ? " pending" : ""}`}
    aria-busy=${busy ? "true" : undefined}
  >
    <div class="tasks-row-main" onClick=${(e) => { if (isRowToggleClick(e)) onToggle(); }}>
      <button
        type="button"
        class=${`tasks-bullet tasks-bullet-${suggested && pending !== "complete" ? "suggested" : bullet}`}
        aria-label=${bulletLabel}
        title=${busy ? t("agent.tasks.saving") : suggested ? t("agent.tasks.alreadyDone") : resolved ? t("agent.tasks.reopen") : t("agent.tasks.complete")}
        disabled=${busy}
        onClick=${() => act(resolved ? { action: "reopen" } : { action: "complete" })}
      ></button>
      <div class="tasks-row-body">
        <button
          type="button"
          class="tasks-row-title"
          aria-expanded=${expanded}
          aria-controls=${detailId}
          onClick=${onToggle}
        >${task.title}</button>
        ${task.description && html`<p class="tasks-description">${task.description}</p>`}
        <${TaskMeta} task=${task} view=${view} today=${today} />
        ${task.state === "done" && task.completionNote && html`<p class="tasks-completion-note">“${task.completionNote}”</p>`}
        <${TaskDocuments} documents=${task.documents} />
        ${proposal && !resolved && html`<div class="tasks-proposal">
          <span class="tasks-proposal-text">${proposal}</span>
          <span class="tasks-proposal-actions">
            <button type="button" class="btn-tiny" disabled=${busy} onClick=${() => act({ action: "confirm" })}>${t("agent.tasks.confirm")}</button>
            <button type="button" class="btn-tiny" disabled=${busy} onClick=${() => act({ action: "keep" })}>${t("agent.tasks.keep")}</button>
          </span>
        </div>`}
        ${suggested && html`<${SuggestionActions} task=${task} today=${today} busy=${busy} act=${act} />`}
      </div>
    </div>
    ${expanded && html`<div class="tasks-row-detail" id=${detailId}>
      <${TaskDetail} task=${task} view=${view} today=${today} busy=${busy} chatAvailable=${chatAvailable} act=${act} onUndo=${onUndo} />
    </div>`}
  </li>`;
}

/** The documents a task refers to: the picture or the source's icon, then the title, linking to the document. */
function TaskDocuments({ documents }) {
  const [showAll, setShowAll] = useState(false);
  const { shown, hidden } = taskDocumentsShown(documents, showAll);
  if (shown.length === 0) return null;
  return html`<ul class="tasks-documents" aria-label=${t("agent.tasks.documentsAria")}>
    ${shown.map((doc) => {
      const href = docHref({ documentId: doc.id });
      return html`<li key=${doc.id} class="tasks-document">
        <a
          class="tasks-document-link"
          href=${href}
          title=${sourceLabel(doc.sourceId)}
          onClick=${(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            navigate(href);
          }}
        ><span class="tasks-document-icon" aria-hidden="true"><${DocumentIcon} documentId=${doc.id} sourceId=${doc.sourceId} size=${14} /></span><span class="tasks-document-title">${doc.title || t("agent.tasks.untitledDoc")}</span></a>
      </li>`;
    })}
    ${hidden > 0 && html`<li class="tasks-document">
      <button type="button" class="tasks-documents-more" onClick=${() => setShowAll(true)}>${t("agent.tasks.moreDocs", { count: hidden })}</button>
    </li>`}
  </ul>`;
}

function SuggestionActions({ task, today, busy, act }) {
  const [when, setWhen] = useState("");
  const [note, setNote] = useState(null);
  const noteId = useRef(null);
  const accept = async () => {
    if (note !== null && !note.trim()) return;
    // One id per note, so a retried request saves the note once.
    noteId.current ??= crypto.randomUUID();
    const ok = await act(suggestionAcceptBody({ when, note: note ?? "", noteId: noteId.current }));
    if (ok) {
      setNote(null);
      noteId.current = null;
    }
  };
  return html`<div class="tasks-suggestion-actions">
    <label class="tasks-inline-label">
      <span class="sr-only">${t("agent.tasks.whenToDo", { title: task.title })}</span>
      <select class="tasks-select" value=${when} onChange=${(e) => setWhen(e.currentTarget.value)}>
        ${suggestionWhenOptions(today).map((o) => html`<option key=${o.value} value=${o.value}>${o.label}</option>`)}
      </select>
    </label>
    ${note === null
      ? html`
        <button type="button" class="btn-tiny tasks-accept" disabled=${busy} onClick=${accept}>${t("agent.tasks.accept")}</button>
        <button type="button" class="btn-tiny tasks-accept-note" disabled=${busy} onClick=${() => setNote("")}>${t("agent.tasks.acceptWithNote")}</button>
        <button type="button" class="btn-tiny tasks-mark-done" disabled=${busy} onClick=${() => act({ action: "complete" })}>${t("agent.tasks.markAsDone")}</button>
        <button type="button" class="btn-tiny tasks-ignore" disabled=${busy} title=${t("agent.tasks.ignoreTitle")} onClick=${() => act({ action: "ignore" })}>${t("agent.tasks.ignore")}</button>`
      : html`<form class="tasks-suggestion-note" onSubmit=${(e) => { e.preventDefault(); accept(); }}>
          <textarea
            class="tasks-note-input"
            rows="2"
            maxlength="8000"
            aria-label=${t("agent.tasks.noteAboutAria", { title: task.title })}
            placeholder=${t("agent.tasks.addContextPlaceholder")}
            value=${note}
            onInput=${(e) => setNote(e.currentTarget.value)}
          ></textarea>
          <button type="submit" class="btn-tiny tasks-accept" disabled=${busy || !note.trim()}>${t("agent.tasks.acceptWithNote")}</button>
          <button type="button" class="btn-tiny" onClick=${() => setNote(null)}>${t("agent.tasks.cancel")}</button>
        </form>`}
  </div>`;
}

function TaskDetail({ task, view, today, busy, chatAvailable = false, act, onUndo }) {
  const [note, setNote] = useState("");
  const [mode, setMode] = useState("actions");
  const [chat, setChat] = useState({ opening: false, error: null });
  // "Chat about this": open a new conversation about the task, then show it.
  // A failure stays here, under the actions, and the view does not move.
  async function chatAbout() {
    if (chat.opening) return;
    setChat({ opening: true, error: null });
    try {
      const result = await openTaskConversation(task.id);
      const id = result?.conversation?.id;
      if (!id) throw new Error(t("agent.tasks.noConversationError"));
      navigate(`/portal/agent/${encodeURIComponent(id)}`);
    } catch (err) {
      setChat({ opening: false, error: t("agent.tasks.openChatError", { error: errorText(err) }) });
    }
  }
  const resolved = isResolved(task);
  const suggested = view === "suggested";
  return html`<div class="tasks-detail">
    ${mode === "edit"
      ? html`<${TaskEditor} task=${task} busy=${busy} onCancel=${() => setMode("actions")} act=${async (body) => {
          const ok = await act(body);
          if (ok) setMode("actions");
        }} />`
      : html`
        ${!resolved && !suggested && html`<form class="tasks-done-form" onSubmit=${(e) => {
          e.preventDefault();
          act(note.trim() ? { action: "complete", note: note.trim() } : { action: "complete" });
        }}>
          <input
            class="tasks-note-input"
            type="text"
            maxlength="500"
            aria-label=${t("agent.tasks.completionNoteAria")}
            placeholder=${t("agent.tasks.notePlaceholder")}
            value=${note}
            onInput=${(e) => setNote(e.currentTarget.value)}
          />
          <button type="submit" class="btn-tiny tasks-done-btn" disabled=${busy}>${t("agent.tasks.done")}</button>
        </form>`}
        <div class="tasks-actions" role="group" aria-label=${t("agent.tasks.actionsAria")}>
          ${!resolved && !suggested && quickMoves(today).map((move) => html`
            <button key=${move.key} type="button" class="btn-tiny" disabled=${busy} title=${t("agent.tasks.moveToTitle", { to: move.to })} onClick=${() => act({ action: "migrate", to: move.to })}>${move.label}</button>`)}
          ${!resolved && !suggested && html`<button type="button" class="btn-tiny" disabled=${busy} onClick=${() => act({ action: "strike" })}>${t("agent.tasks.strike")}</button>`}
          ${resolved && html`<button type="button" class="btn-tiny" disabled=${busy} onClick=${() => act({ action: "reopen" })}>${t("agent.tasks.reopen")}</button>`}
          ${!suggested && html`<button type="button" class="btn-tiny" onClick=${() => setMode("edit")}>${t("agent.tasks.edit")}</button>`}
          <button type="button" class="btn-tiny" aria-expanded=${mode === "history"} onClick=${() => setMode(mode === "history" ? "actions" : "history")}>${t("agent.tasks.history")}</button>
          ${chatAvailable && html`<button type="button" class="btn-tiny tasks-chat-btn" disabled=${chat.opening} onClick=${chatAbout}>
            ${CHAT_ICON}${chat.opening ? t("agent.tasks.opening") : t("agent.tasks.chatAboutThis")}
          </button>`}
        </div>
        ${chat.error && html`<p class="tasks-chat-error" role="alert">${chat.error}</p>`}
        ${mode === "history" && html`<${TaskHistory} id=${task.id} lastUpdate=${task.lastUpdate} onUndo=${onUndo} />`}
      `}
  </div>`;
}

/** A speech bubble (Lucide `message-circle`) for "Chat about this". */
const CHAT_ICON = html`<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>`;

function TaskEditor({ task, busy, act, onCancel }) {
  const initialSchedule = scheduleEditorState(task.scheduledFor);
  const [form, setForm] = useState({
    title: task.title,
    description: task.description ?? "",
    scheduleMode: initialSchedule.mode,
    scheduleValue: initialSchedule.value,
    deadline: task.deadline && typeof task.deadline === "object" ? task.deadline.date ?? "" : "",
  });
  const [error, setError] = useState(null);
  const set = (field) => (e) => setForm({ ...form, [field]: e.currentTarget.value });
  const titleRef = useRef(null);
  useEffect(() => titleRef.current?.focus(), []);
  function submit(e) {
    e.preventDefault();
    const body = editBody(task, form);
    if (body === null) return onCancel();
    if (body.error) return setError(body.error);
    setError(null);
    act(body);
  }
  return html`<form class="tasks-editor" onSubmit=${submit} onKeyDown=${(e) => { if (e.key === "Escape") onCancel(); }}>
    <label class="tasks-field">
      <span>${t("agent.tasks.fieldTitle")}</span>
      <input ref=${titleRef} type="text" maxlength="200" value=${form.title} onInput=${set("title")} />
    </label>
    <label class="tasks-field">
      <span>${t("agent.tasks.fieldDescription")}</span>
      <textarea rows="2" maxlength="2000" value=${form.description} onInput=${set("description")}></textarea>
    </label>
    <div class="tasks-field-row">
      <label class="tasks-field">
        <span>${t("agent.tasks.fieldPlannedFor")}</span>
        <select value=${form.scheduleMode} onChange=${(e) => setForm({ ...form, scheduleMode: e.currentTarget.value, scheduleValue: "" })}>
          <option value="none">${t("agent.tasks.scheduleNone")}</option>
          <option value="day">${t("agent.tasks.scheduleDay")}</option>
          <option value="month">${t("agent.tasks.scheduleMonth")}</option>
          <option value="someday">${t("agent.tasks.scheduleSomeday")}</option>
        </select>
      </label>
      ${form.scheduleMode === "day" && html`<label class="tasks-field">
        <span>${t("agent.tasks.fieldDay")}</span>
        <input type="date" value=${form.scheduleValue} onInput=${set("scheduleValue")} />
      </label>`}
      ${form.scheduleMode === "month" && html`<label class="tasks-field">
        <span>${t("agent.tasks.fieldMonth")}</span>
        <input type="month" value=${form.scheduleValue} onInput=${set("scheduleValue")} />
      </label>`}
      <label class="tasks-field">
        <span>${t("agent.tasks.fieldDeadline")}</span>
        <input type="date" value=${form.deadline} onInput=${set("deadline")} />
      </label>
    </div>
    ${error && html`<div class="tasks-editor-error" role="alert">${error}</div>`}
    <div class="tasks-editor-actions">
      <button type="button" class="btn-secondary" onClick=${onCancel}>${t("agent.tasks.cancel")}</button>
      <button type="submit" class="btn-primary" disabled=${busy}>${t("agent.tasks.save")}</button>
    </div>
  </form>`;
}

function TaskHistory({ id, lastUpdate, onUndo }) {
  const [state, setState] = useState({ loading: true, error: null, history: [], undoSeq: null });
  // Re-read whenever the task changes, so an undo shows in its history.
  useEffect(() => {
    let live = true;
    getTask(id)
      .then((out) => live && setState({ loading: false, error: null, history: out?.history ?? [], undoSeq: out?.undoSeq ?? null }))
      .catch((err) => live && setState({ loading: false, error: errorText(err), history: [], undoSeq: null }));
    return () => { live = false; };
  }, [id, lastUpdate]);
  const undoable = autoAppliedUndoSeq(state.history, state.undoSeq);
  if (state.loading) return html`<${Loading} variant="compact" label=${t("agent.tasks.loadingHistory")} />`;
  if (state.error) return html`<div class="debug-error">${state.error}</div>`;
  if (state.history.length === 0) return html`<div class="tasks-history-empty">${t("agent.tasks.noHistory")}</div>`;
  return html`<ol class="tasks-history" aria-label=${t("agent.tasks.historyAria")}>
    ${state.history.map((event) => html`<li key=${event.seq} class="tasks-history-entry">
      <time datetime=${event.at} class="tasks-history-at">${event.at ? new Date(event.at).toLocaleString() : ""}</time>
      <span class="tasks-history-kind">${historyEventLabel(event)}</span>
      ${undoable === event.seq && onUndo && html`<button type="button" class="btn-tiny tasks-history-undo" onClick=${() => onUndo(event.seq)}>${t("agent.tasks.undo")}</button>`}
      ${historyNote(event) && html`<span class="tasks-history-note">${historyNote(event)}</span>`}
      ${event.conversationId && html`<a
        class="tasks-history-link"
        href=${`/portal/agent/${encodeURIComponent(event.conversationId)}`}
        onClick=${(e) => { e.preventDefault(); navigate(`/portal/agent/${encodeURIComponent(event.conversationId)}`); }}
      >${t("agent.tasks.openConversation")}</a>`}
    </li>`)}
  </ol>`;
}
