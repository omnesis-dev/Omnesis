// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// What a connection's watch says to do when it fires: the instructions its
// agent saved with the watch, and whether a run woken by a firing continues
// the agent's conversation or starts fresh. They are the agent's own words,
// quoted exactly. A connected agent reads them only by asking Omnesis about
// one of the watch's firings.
//
// When the agent asks to change them, the change waits here for the owner.
// The approved version keeps serving firings until the owner approves the
// change; keeping the current version drops it.

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";

import { decideWatchInstructions, getWatchInstructions } from "../../api.js";
import { t } from "../../lib/i18n.js";
import { errorMessage, timestamp } from "../access/shared.js";

/** How a woken run should start, as a phrase; null when the agent said nothing. */
export function watchPreferText(prefer) {
  if (prefer === "same_conversation") return t("content.watches.instructions.preferSame");
  if (prefer === "fresh_run") return t("content.watches.instructions.preferFresh");
  return null;
}

/** Whether a version says anything. */
export function watchInstructionsSaySomething(version) {
  return Boolean(version?.instructions) || Boolean(watchPreferText(version?.prefer));
}

/** One version of a watch's instructions: the quoted text and the start it asks for. */
export function WatchInstructionsVersion({ version, empty }) {
  const resolvedEmpty = empty ?? t("content.watches.instructions.emptyDefault");
  const prefer = watchPreferText(version?.prefer);
  if (!watchInstructionsSaySomething(version)) {
    return html`<p class="watch-instructions-facts">${resolvedEmpty}</p>`;
  }
  return html`<div class="watch-instructions-version">
    ${version.instructions
      ? html`<blockquote class="watch-instructions-text">${version.instructions}</blockquote>`
      : html`<p class="watch-instructions-facts">${t("content.watches.instructions.emptyDefault")}</p>`}
    ${prefer ? html`<p class="watch-instructions-facts">${t("content.watches.instructions.whenItFires", { prefer: prefer.toLowerCase() })}</p>` : null}
  </div>`;
}

/** The instructions on a watch's approval, while the owner decides on the watch. */
export function ApprovalInstructions({ instructions }) {
  if (!watchInstructionsSaySomething(instructions)) return null;
  return html`<section class="watch-instructions watch-instructions--approval" aria-label=${t("content.watches.instructions.approvalAria")}>
    <h2>${t("content.watches.instructions.approvalHeading")}</h2>
    <${WatchInstructionsVersion} version=${instructions} />
    <p class="watch-instructions-facts">
      ${t("content.watches.instructions.approvalNote")}
    </p>
  </section>`;
}

/** "Agent instructions" on a connected app's watch: the approved version and a change that waits. */
export function WatchInstructionsPanel({ watchId }) {
  const [state, setState] = useState({ loaded: false, available: false, value: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlightRef = useRef(false);

  async function load() {
    try {
      const value = await getWatchInstructions(watchId);
      setState({ loaded: true, available: true, value });
    } catch (thrown) {
      setState({ loaded: true, available: false, value: null });
      if (thrown?.status !== 404) setError(errorMessage(thrown, t("content.watches.instructions.loadError")));
    }
  }

  useEffect(() => {
    setError("");
    load();
  }, [watchId]);

  async function decide(decision) {
    const change = state.value?.change;
    if (!change || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    try {
      const value = await decideWatchInstructions(watchId, change.id, decision);
      setState({ loaded: true, available: true, value });
      setError("");
    } catch (thrown) {
      setError(errorMessage(thrown, t("content.watches.instructions.decideError")));
      await load();
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }

  if (!state.loaded) return null;
  if (!state.available) {
    return error ? html`<p class="access-error" role="alert">${error}</p>` : null;
  }
  const { value } = state;
  const change = value.change;
  if (!watchInstructionsSaySomething(value) && !change) return null;

  return html`<div class="watch-instructions" aria-label=${t("content.watches.instructions.panelHeading")}>
    <div class="watch-instructions-head">
      <h3>${t("content.watches.instructions.panelHeading")}</h3>
      ${change ? html`<span class="privacy-item-status warning">${t("content.watches.instructions.changeWaiting")}</span>` : null}
    </div>
    <${WatchInstructionsVersion} version=${value} empty=${t("content.watches.instructions.noneSaved")} />
    ${change
      ? html`<div class="watch-instructions-change">
          <p class="watch-instructions-facts">
            ${t("content.watches.instructions.changeRequestedNote", { date: timestamp(change.requestedAt) })}
          </p>
          <${WatchInstructionsVersion} version=${change} empty=${t("content.watches.instructions.asksToRemove")} />
          <div class="watch-hook-actions">
            <button type="button" class="btn-primary" disabled=${busy} onClick=${() => decide("approve")}>
              ${busy ? t("content.watches.instructions.saving") : t("content.watches.instructions.approveChange")}
            </button>
            <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => decide("keep")}>
              ${t("content.watches.instructions.keepCurrent")}
            </button>
          </div>
        </div>`
      : null}
    ${error && html`<p class="access-error" role="alert">${error}</p>`}
  </div>`;
}
