// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// "Tell Omnesis" — the portal's quick-capture surface, the typed sibling of
// the mobile capture screens. A note told here lands in the built-in
// Omnesis Notes source as part of that day's note document, where it
// becomes searchable. When the gateway runs the note agent, it reads each
// note and may add or change tasks; its receipt shows under the note.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { readCaptureDraft, writeCaptureDraft, clearCaptureDraft } from "../lib/capture-draft.js";
import { t } from "../lib/i18n.js";
import { formatTime } from "../lib/locale-format.js";
import { navigate } from "../lib/router.js";
import { createNote, deleteNoteEntry, getNotesHistory, getNotesForDay, getStatus, patchNoteEntry } from "../api.js";
import { SharedItems } from "../components/shared-items.js";
import { NoteAgentReceipt } from "../components/note-agent-receipt.js";
import {
  NOTE_AGENT_REFRESH_MS,
  noteAgentActive,
  noteAgentNotice,
  noteAgentPending,
  noteRefreshChanged,
} from "../lib/note-agent.js";
import { NOTE_DAY_RE, NOTES_HISTORY_PAGE_SIZE } from "../lib/notes.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { useVisiblePoll } from "../lib/use-visible-poll.js";
import { LoadMore, cursorPageBoundaryState } from "../components/load-more.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { RowActionMenu } from "../components/row-action-menu.js";
import { NoteDayReferences } from "../components/note-day-references.js";

/** The gateway's own ceiling on a note; an over-long one is refused before the round trip. */
export const MAX_NOTE_LENGTH = 8192;

/** How long the "Told Omnesis" confirmation stays before the composer returns to its resting hint. */
export const CONFIRMATION_MS = 2000;

/**
 * The capture request for one note. The client-supplied id is the
 * idempotency key: a retry of the same attempt (the first one timed out
 * after the gateway committed) re-sends it and gets the stored entry back
 * instead of a duplicate. The capture instant and zone travel with the
 * note so the day it files under is the day it was told, wherever the
 * gateway runs.
 */
export function captureRequest(text, now = new Date()) {
  return {
    id: crypto.randomUUID(),
    text,
    surface: "portal",
    capturedAt: now.toISOString(),
    capturedTimeZoneId: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    capturedUtcOffsetSeconds: -now.getTimezoneOffset() * 60,
  };
}

/** One sentence per failure the operator can act on; the note stays in the editor either way. */
export function captureErrorMessage(err) {
  switch (err?.status) {
    case 403:
      return t("content.capture.err403");
    case 429:
      return t("content.capture.err429");
    case 400:
    case 413:
    case 422:
      return t("content.capture.errRejected", { status: err.status });
    default:
      return t("content.capture.errDefault");
  }
}

// Platform-aware shortcut hint — ⌘ on macOS, Ctrl elsewhere (the modifier
// onKeyDown accepts on each platform).
const modKey =
  typeof navigator !== "undefined" && navigator.platform?.includes("Mac") ? "⌘" : "Ctrl";

export function CaptureView({ day, experimental = false } = {}) {
  // A Manage-notes link seeds the history at that day; anything else
  // (including a malformed value) opens the latest notes.
  const seedDay = typeof day === "string" && NOTE_DAY_RE.test(day) ? day : null;
  const [initialDraft] = useState(readCaptureDraft);
  const [text, setText] = useState(initialDraft?.text ?? "");
  const [draftStored, setDraftStored] = useState(Boolean(initialDraft));
  // The entry the last capture returned. The history consumes it once:
  // prepended when unseeded, reloaded-from-server when seeded.
  const [lastCapture, setLastCapture] = useState(null);
  // "editing" | "saving" | "told" — the composer's phase, as on mobile.
  const [phase, setPhase] = useState("editing");
  const [error, setError] = useState(null);
  const textareaRef = useRef(null);
  const confirmationTimer = useRef(null);
  // The request of the attempt that last failed. A retry with the same
  // text re-sends it unchanged, so its idempotency key holds.
  const pendingRef = useRef(initialDraft?.pending ?? null);
  // Whether the gateway's note agent reads what is told here.
  const [status, setStatus] = useState(null);
  const agentActive = noteAgentActive(status);
  const agentNotice = noteAgentNotice(status);

  useEffect(() => {
    textareaRef.current?.focus();
    let live = true;
    getStatus()
      .then((status) => live && setStatus(status))
      .catch(() => {
        // Without a status read the page simply omits the hint.
      });
    return () => {
      live = false;
      clearTimeout(confirmationTimer.current);
    };
  }, []);

  useEffect(() => {
    setDraftStored(writeCaptureDraft(text, pendingRef.current));
  }, [text]);

  const saving = phase === "saving";

  async function tell(e) {
    if (e) e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || saving) return;
    if (trimmed.length > MAX_NOTE_LENGTH) {
      setError(t("content.capture.tooLongError", { max: MAX_NOTE_LENGTH }));
      return;
    }
    const request =
      pendingRef.current?.text === trimmed ? pendingRef.current : captureRequest(trimmed);
    pendingRef.current = request;
    setDraftStored(writeCaptureDraft(text, request));
    setPhase("saving");
    setError(null);
    try {
      const entry = await createNote(request);
      pendingRef.current = null;
      clearCaptureDraft(request);
      setText("");
      setLastCapture(entry);
      setPhase("told");
      clearTimeout(confirmationTimer.current);
      confirmationTimer.current = setTimeout(() => setPhase("editing"), CONFIRMATION_MS);
    } catch (err) {
      setError(captureErrorMessage(err));
      setPhase("editing");
    }
  }

  const onKeyDown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") tell(e);
  };

  return html`
    <div class="capture-view">
      <header class="privacy-page-header">
        <div><h1>${t("content.capture.title")}</h1></div>
      </header>
      <div class="capture-column">
        <p class="capture-lead">
          ${t("content.capture.lead")}
        </p>
        ${agentActive && html`<p class="capture-agent-hint">${t("content.capture.agentActiveHint")}</p>`}
        ${agentNotice && html`<p class="capture-agent-hint" role="status">${agentNotice} <a href="/portal/settings/models/agent">${t("content.capture.openAgentSettings")}</a></p>`}
        ${text && html`<p class="capture-draft-status" role="status">${draftStored ? t("content.capture.draftSavedTab") : t("content.capture.draftUnsavedHint")}</p>`}
        <form class="capture-composer" onSubmit=${tell}>
          <!-- Read-only rather than disabled while saving, so focus stays in the field for the next note. -->
          <textarea
            ref=${textareaRef}
            class="capture-input"
            placeholder=${t("content.capture.placeholder")}
            aria-label=${t("content.capture.noteAria")}
            rows="3"
            value=${text}
            readonly=${saving}
            onInput=${(e) => {
              const next = e.currentTarget.value;
              setText(next);
              setDraftStored(writeCaptureDraft(next, pendingRef.current));
            }}
            onKeyDown=${onKeyDown}
          ></textarea>
          ${error
            ? html`<div class="privacy-banner error capture-error" role="alert">
                <span>${error}</span>
                <button
                  type="button"
                  class="capture-error-dismiss"
                  aria-label=${t("content.capture.dismiss")}
                  onClick=${() => setError(null)}
                >
                  ✕
                </button>
              </div>`
            : null}
          <div class="capture-actions">
            <span class="capture-hint">
              ${phase === "told"
                ? html`<span class="capture-told" role="status">${t("content.capture.toldStatus")}</span>`
                : html`<kbd>${modKey}</kbd>+<kbd>Enter</kbd>${t("content.capture.shortcutSuffix")}`}
            </span>
            <button type="submit" class="btn-primary" disabled=${saving || !text.trim()}>
              ${saving ? t("content.capture.saving") : t("content.capture.title")}
            </button>
          </div>
        </form>
        <${NoteHistory} seedDay=${seedDay} lastCapture=${lastCapture} experimental=${experimental} />
      </div>
    </div>
  `;
}

/** One sentence per note-mutation failure the operator can act on. */
function noteMutationErrorMessage(err, action) {
  switch (err?.status) {
    case 403:
      return action === "delete" ? t("content.capture.err403Delete") : t("content.capture.err403Save");
    case 404:
      return null;
    default:
      return action === "delete" ? t("content.capture.errDelete") : t("content.capture.errSave");
  }
}

function captureTime({ capturedAt, capturedTimeZoneId }) {
  // Keep the clock in the same zone as the day the phone filed the note under.
  if (capturedTimeZoneId) {
    try {
      return formatTime(capturedAt, { timeStyle: "short", timeZone: capturedTimeZoneId });
    } catch {
      // An older browser may not recognise a zone supplied by a newer phone.
    }
  }
  return formatTime(capturedAt, { timeStyle: "short" });
}

/**
 * One note as a flat table row: the text on the title line with a single
 * right-justified "⋯" menu for Edit/Delete — the same row-action shell
 * the sweeps and access tables use — instead of a card with inline
 * buttons. The editor spans the full row width while open.
 */
function NoteRow({ entry, onChanged, onRemoved }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirming, setConfirming] = useState(false);
  // Synchronous re-entry guard. State-based `busy` flips only on the next
  // render, so rapid duplicate activations (double click, repeated
  // synthetic events) would all pass it and fire duplicate mutations.
  const busyRef = useRef(false);

  async function save() {
    const next = draft.trim();
    if (busyRef.current) return;
    if (!next) {
      setError(t("content.capture.emptyNoteError"));
      return;
    }
    if (next.length > MAX_NOTE_LENGTH) {
      setError(
        `Too long — notes are capped at ${MAX_NOTE_LENGTH} characters. Shorten it and try again.`,
      );
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const updated = await patchNoteEntry(entry.id, next);
      onChanged(updated);
      setEditing(false);
    } catch (err) {
      // A 404 means the note is already gone: converge on the end state
      // rather than reporting a failure.
      if (err?.status === 404) {
        onRemoved(entry.id);
        return;
      }
      setError(noteMutationErrorMessage(err, "save"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function destroy() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await deleteNoteEntry(entry.id);
      onRemoved(entry.id);
    } catch (err) {
      if (err?.status === 404) {
        onRemoved(entry.id);
        return;
      }
      setError(noteMutationErrorMessage(err, "delete"));
      setConfirming(false);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function startEditing() {
    setDraft(entry.text);
    setError(null);
    setEditing(true);
  }

  if (editing) {
    return html`
      <tr class="note-row" key=${entry.id}>
        <td colspan="2">
          <div class="note-edit">
            <textarea
              class="capture-input note-edit-input"
              aria-label=${t("content.capture.editNoteAria")}
              rows="3"
              value=${draft}
              disabled=${busy}
              onInput=${(e) => setDraft(e.target.value)}
            ></textarea>
            ${error && html`<div class="privacy-banner error capture-error" role="alert">${error}</div>`}
            <div class="note-item-actions">
              <button type="button" class="btn-primary" disabled=${busy} onClick=${save}>
                ${busy ? t("content.capture.saving") : t("content.capture.save")}
              </button>
              <button
                type="button"
                class="btn-secondary"
                disabled=${busy}
                onClick=${() => { setEditing(false); setError(null); }}
              >
                ${t("content.capture.cancel")}
              </button>
            </div>
          </div>
        </td>
      </tr>
    `;
  }
  const shared = entry.surface === "ios-share" || entry.surface === "android-share";
  const attachmentOnly = shared && /^Shared (?:item|\d+ items)$/.test(entry.text);
  // Older gateways replied to unannotated shares. Keep the reply accessible
  // without presenting it as the status of the attachment. Never fold changes.
  const receipt = entry.agent?.receipt;
  const foldReply = attachmentOnly && entry.agent?.state === "done" &&
    receipt?.text?.trim() && !receipt.changes?.length;
  const reply = html`<${NoteAgentReceipt} agent=${entry.agent} />`;
  return html`
    <tr class="note-row" key=${entry.id}>
      <td>
        <div class="note-entry">
          <time datetime=${entry.capturedAt} class="note-time">${captureTime(entry)}</time>
          <div class="note-body">
            ${!attachmentOnly && html`<p class="note-item-text">${entry.text}</p>`}
            ${shared && html`<${SharedItems} key=${entry.id} id=${entry.id} />`}
            ${entry.transcription === "pending" &&
              // A voice note whose gateway transcript is still to come: the text
              // is the device's own (or a placeholder) and is due to be replaced.
              html`
                <div
                  class="note-item-meta note-item-transcribing"
                  title=${t("content.capture.transcribingTitle")}
                >
                  <span class="spinner" aria-hidden="true"></span>
                  <span>${t("content.capture.transcribingText")}</span>
                </div>
              `}
            ${foldReply ? html`<details class="note-reply">
              <summary>${t("content.capture.agentReply")}</summary>
              ${reply}
            </details>` : reply}
            ${entry.updatedAt && entry.updatedAt !== entry.capturedAt &&
              entry.updatedAt !== entry.transcribedAt &&
              html`
                <div class="note-item-meta"><span>${t("content.capture.editedBadge")}</span></div>
              `}
            ${error && html`<div class="privacy-banner error capture-error" role="alert">${error}</div>`}
          </div>
        </div>
      </td>
      <td class="portal-table-actions-col">
        <${RowActionMenu}
          label=${t("content.capture.noteActionsAria")}
          items=${[
            { label: t("content.capture.editAction"), onSelect: startEditing, disabled: busy },
            {
              label: t("content.capture.deleteAction"),
              danger: true,
              disabled: busy,
              onSelect: () => { setError(null); setConfirming(true); },
            },
          ]}
        />
        <${ConfirmModal}
          open=${confirming}
          title=${t("content.capture.deleteTitle")}
          body=${t("content.capture.deleteBody")}
          confirmLabel=${busy ? t("content.capture.deleting") : t("content.capture.deleteAction")}
          destructive
          confirmDisabled=${busy}
          cancelDisabled=${busy}
          onConfirm=${destroy}
          onCancel=${() => setConfirming(false)}
        />
      </td>
    </tr>
  `;
}

/**
 * Whether a locally saved pin outranks a history snapshot copy of the
 * same entry. Instants are canonical UTC ISO, so a version mismatch is
 * decided by recency; without comparable versions any content difference
 * means the snapshot is older. A snapshot at the same version (or newer,
 * e.g. edited on another device) retires the pin instead.
 */
function pinWinsOver(pin, current) {
  if (pin?.updatedAt && current?.updatedAt && pin.updatedAt !== current.updatedAt) {
    return pin.updatedAt > current.updatedAt;
  }
  return pin?.text !== current?.text;
}

/** Day labels follow the browser's calendar, just like the history grouping. */
export function noteDayHeading(day, now = new Date()) {
  const date = new Date(`${day}T12:00:00`);
  const dayKey = (value) =>
    `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return {
    label: day === dayKey(now)
      ? t("content.capture.today")
      : day === dayKey(yesterday)
        ? t("content.capture.yesterday")
        : date.toLocaleDateString([], { month: "short", day: "numeric" }),
    fullDate: date.toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }),
  };
}

function CaptureDayGroup({ group, incomplete, experimental, children }) {
  const [documentId, setDocumentId] = useState(null);
  const heading = noteDayHeading(group.day);
  const href = documentId ? `/portal/doc/${encodeURIComponent(documentId)}` : null;
  return html`<section class="capture-day-group" aria-label=${heading.fullDate}>
    <header class="capture-day-header">
      <div class="capture-day-heading">
        <h3 class="capture-day" data-day=${group.day}>${heading.label}</h3>
        <time class="capture-day-date" datetime=${group.day}>${heading.fullDate}</time>
      </div>
      <div class="capture-day-actions">
        <span class="capture-day-count">${group.entries.length === 1 ? t("content.capture.dayNoteOne", { count: group.entries.length }) : t("content.capture.dayNoteMany", { count: group.entries.length })}${incomplete ? t("content.capture.shownSuffix") : ""}</span>
        ${href && html`<a class="capture-day-link" href=${href} onClick=${(event) => {
          if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          navigate(href);
        }}>${t("content.capture.viewCombinedNote")}</a>`}
      </div>
    </header>
    ${children}
    <${NoteDayReferences}
      day=${group.day}
      revision=${group.entries.map((entry) => `${entry.id}:${entry.updatedAt ?? entry.capturedAt}:${entry.transcription ?? ""}`).join("|")}
      experimental=${experimental}
      onDocument=${setDocumentId}
    />
  </section>`;
}

/** How often notes awaiting their gateway transcript are re-read. */
const PENDING_REFRESH_MS = 15_000;

function NoteHistory({ seedDay, lastCapture, experimental }) {
  const page = useCursorPage({
    resetKey: seedDay ?? "latest",
    pageSize: NOTES_HISTORY_PAGE_SIZE,
    // The seed positions the first page only: a cursor already positions
    // the feed, and the route rejects the combination with a 400.
    loadPage: ({ limit, cursor }) =>
      getNotesHistory({ limit, cursor, day: cursor ? undefined : seedDay }),
    selectItems: (payload) => payload?.entries ?? [],
    itemKey: (item) => item?.id,
  });
  const currentItemsRef = useRef(page.items);
  currentItemsRef.current = page.items;
  const boundary = cursorPageBoundaryState(page);
  const consumedCaptureRef = useRef(null);
  // Entries captured locally while a load is in flight, newest first. A
  // reset response that started before the capture replaces the items
  // wholesale and would erase a note the user just saw confirmed — the
  // reconciler below re-asserts any pin the settled list is missing.
  const freshRef = useRef([]);

  // Fold a fresh capture into the list once. Unseeded, it belongs on top;
  // seeded, the day bound excludes it, so reload from the server instead.
  useEffect(() => {
    if (!lastCapture || consumedCaptureRef.current === lastCapture.id) return;
    consumedCaptureRef.current = lastCapture.id;
    if (seedDay) {
      page.reload();
      return;
    }
    page.setItems((items) =>
      items.some((item) => item?.id === lastCapture.id) ? items : [lastCapture, ...items],
    );
    freshRef.current = [
      lastCapture,
      ...freshRef.current.filter((entry) => entry?.id !== lastCapture.id),
    ].slice(0, 20);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastCapture, seedDay]);

  // Reconcile local pins with the settled list. A stale reset response
  // (one that started before a local save) either omits the pin or
  // carries an older copy of it — the pin is the latest locally saved
  // version, so a missing pin is re-asserted on top and an outdated copy
  // is replaced in place. A snapshot at the same version (or newer, e.g.
  // edited elsewhere) retires the pin. Deleting a pinned note purges its
  // pin via onRemoved below.
  useEffect(() => {
    if (seedDay || freshRef.current.length === 0 || page.loading) return;
    const byId = new Map(page.items.map((item) => [item?.id, item]));
    const missing = [];
    const nextItems = [...page.items];
    let changed = false;
    const remaining = [];
    for (const pin of freshRef.current) {
      const current = byId.get(pin?.id);
      if (!current) {
        missing.push(pin);
        remaining.push(pin);
        changed = true;
      } else if (pinWinsOver(pin, current)) {
        nextItems[nextItems.indexOf(current)] = pin;
        remaining.push(pin);
        changed = true;
      }
    }
    freshRef.current = remaining;
    if (changed) {
      const ordered = missing.length > 0 ? [...missing, ...nextItems] : nextItems;
      page.setItems(ordered);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedDay, page.items, page.loading]);

  // Captures usually appear at the head; edited notes can remain on any
  // loaded page. Refresh missing pending IDs through their existing day read.
  const pendingItems = page.items.filter(
    (item) => item?.transcription === "pending" || noteAgentPending(item?.agent),
  );
  const pendingIds = pendingItems.map((item) => item.id);
  const agentReading = pendingItems.some((item) => noteAgentPending(item?.agent));
  useVisiblePoll(
    async () => {
      if (pendingIds.length === 0) return;
      const requested = new Map(pendingItems.map((item) => [item.id, item]));
      try {
        const payload = await getNotesHistory({ limit: NOTES_HISTORY_PAGE_SIZE, day: seedDay });
        const entries = [...(payload?.entries ?? [])];
        const found = new Set(entries.map((entry) => entry.id));
        const days = [...new Set(pendingItems.filter((item) => !found.has(item.id)).map((item) => item.day))];
        const settledDays = await Promise.allSettled(days.map((day) => getNotesForDay(day)));
        for (const result of settledDays) {
          if (result.status === "fulfilled") entries.push(...(result.value?.entries ?? []));
        }
        // Consult the latest rendered revision after every awaited response,
        // so a poll started before an edit cannot restore its old receipt.
        const current = new Map(currentItemsRef.current.map((item) => [item?.id, item]));
        for (const entry of entries) {
          const before = requested.get(entry.id);
          const latest = current.get(entry.id);
          if (!before || !latest || latest.updatedAt !== before.updatedAt || latest.text !== before.text) continue;
          if (!noteAgentPending(latest.agent) && latest.transcription !== "pending") continue;
          if (noteRefreshChanged(latest, entry)) {
            currentItemsRef.current = currentItemsRef.current.map((item) => item.id === entry.id ? entry : item);
            page.replaceItem(entry.id, entry);
          }
        }
      } catch {
        // The next tick tries again; the row keeps its pending line.
      }
    },
    agentReading ? NOTE_AGENT_REFRESH_MS : PENDING_REFRESH_MS,
    { enabled: pendingIds.length > 0 },
  );

  // Group the ordered items under day headers for scannability.
  const groups = [];
  for (const entry of page.items) {
    const last = groups[groups.length - 1];
    if (last && last.day === entry.day) last.entries.push(entry);
    else groups.push({ day: entry.day, entries: [entry] });
  }

  return html`
    <section class="capture-history" aria-label=${t("content.capture.yourNotes")}>
      <h2 class="capture-history-title sr-only">${t("content.capture.yourNotes")}</h2>
      ${seedDay && html`<div class="sources-banner-v2 info capture-seed-banner">
        <span>${t("content.capture.seedBannerPrefix")}<strong>${seedDay}</strong>${t("content.capture.seedBannerSuffix")}</span>
        ${" "}
        <a
          href="/portal/capture"
          onClick=${(e) => { e.preventDefault(); navigate("/portal/capture"); }}
        >${t("content.capture.showLatest")}</a>
      </div>`}
      ${page.loading && !page.loaded && html`<${Loading} label=${t("content.capture.loadingNotes")} />`}
      ${page.error && !page.loaded && html`<div class="sources-banner-v2 error" role="alert">
        <span>${t("content.capture.loadError", { message: page.error?.message ?? String(page.error) })}</span>
        ${" "}
        <button type="button" class="btn-secondary" onClick=${page.reload}>${t("content.capture.retry")}</button>
      </div>`}
      ${page.loaded && page.items.length === 0 && !page.error && html`<div class="empty-state">
        <p class="muted">
          ${seedDay ? t("content.capture.emptySeed", { day: seedDay }) : t("content.capture.emptyHistory")}
        </p>
      </div>`}
      ${groups.map((group, index) => html`
        <${CaptureDayGroup} key=${group.day} group=${group} incomplete=${boundary.hasMore && index === groups.length - 1} experimental=${experimental}>
          <div class="portal-table-wrap">
            <table class="portal-table notes-table">
              <tbody>
                ${group.entries.map((entry) => html`
                  <${NoteRow}
                    key=${entry.id}
                    entry=${entry}
                    onChanged=${(updated) => {
                      currentItemsRef.current = currentItemsRef.current.map((item) => item.id === updated.id ? updated : item);
                      // A successful save is the newest known version of this
                      // entry: pin it so a stale in-flight snapshot cannot
                      // revert the corrected text (missing-ID and older-copy
                      // cases alike). The pin retires once a settled list
                      // shows the same version.
                      freshRef.current = [
                        updated,
                        ...freshRef.current.filter((pinned) => pinned?.id !== updated?.id),
                      ].slice(0, 20);
                      page.replaceItem(updated.id, updated);
                    }}
                    onRemoved=${(id) => {
                      // A deleted pin must stay deleted: purge it so the
                      // reconciler above cannot re-assert it (the hook's own
                      // tombstone separately filters late server echoes).
                      freshRef.current = freshRef.current.filter((pinned) => pinned?.id !== id);
                      page.removeItem(id);
                    }}
                  />
                `)}
              </tbody>
            </table>
          </div>
        </${CaptureDayGroup}>
      `)}
      <${LoadMore}
        hasMore=${boundary.hasMore}
        loading=${boundary.loading}
        error=${boundary.error}
        onLoadMore=${boundary.onLoadMore}
        label=${t("content.capture.loadOlder")}
      />
    </section>
  `;
}
