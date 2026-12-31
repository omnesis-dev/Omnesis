// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// What a connection's watch says to do when it fires: the instructions its
// agent saved with the watch, and whether a run woken by a firing continues
// the agent's conversation or starts fresh. They are the agent's own words,
// quoted exactly. A connected agent reads them only by asking Omnesis about
// one of the watch's firings.
//
// When the agent asks to change them, the change waits for the owner at the
// top of the watch's page. The approved version keeps serving firings until
// the owner approves the change; keeping the current version drops it.

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../lib/i18n.js";
import { LoadFailure } from "../../components/load-failure.js";
import { usePortalSignal, useSignalFallback } from "../../lib/portal-signals.js";
import { WatchNeedsApprovalMark } from "./needs-approval.js";

import { decideWatchInstructions, getWatchInstructions } from "../../api.js";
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

/**
 * One version of a watch's instructions: the quoted text and, with
 * `showPrefer`, the start it asks for. The watch's own page leaves the start
 * out: it is how the agent resumes, not something the owner acts on; a change
 * card and an approval keep it, since a change may be only that.
 */
export function WatchInstructionsVersion({ version, empty, showPrefer = true }) {
  const resolvedEmpty = empty ?? t("content.watches.instructions.emptyDefault");
  const prefer = showPrefer ? watchPreferText(version?.prefer) : null;
  if (!(version?.instructions || prefer)) {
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

/**
 * A connection's watch's instructions, read once for the whole page: the
 * decision at the top of the page and the row in Delivery settings show the
 * same answer. `available` is false on a watch the gateway keeps no
 * instructions for (a 404), which is every watch a connection did not ask for.
 * `loadError` says why a read left the page without them, and `reload` tries again.
 *
 * Each change the agent asks for has its own id, and a decision names the one
 * the owner read. When the change on screen gives way to another, or to none,
 * `outcome` says so rather than letting the text move under the reader.
 */
export function useWatchInstructions(watchId, { onDecided = () => {} } = {}) {
  const [state, setState] = useState({ loaded: false, available: false, value: null });
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [outcome, setOutcome] = useState(null);
  const shownChange = useRef(null);
  const inFlightRef = useRef(false);
  const generation = useRef(0);

  function show(value, { decided = false } = {}) {
    const next = value?.change?.id ?? null;
    const previous = shownChange.current;
    shownChange.current = next;
    if (decided) setOutcome(null);
    else if (previous !== null && previous !== next) {
      setOutcome(next === null ? "decided" : "superseded");
      setError("");
    }
    setLoadError("");
    setState({ loaded: true, available: true, value });
  }

  async function load(background = false) {
    const current = ++generation.current;
    try {
      const value = await getWatchInstructions(watchId);
      if (current === generation.current) show(value);
    } catch (thrown) {
      if (current !== generation.current || (background && thrown?.status !== 404)) return;
      if (thrown?.status === 404) {
        shownChange.current = null;
        setLoadError("");
        setState({ loaded: true, available: false, value: null });
        return;
      }
      if (shownChange.current !== null) return;
      setState({ loaded: true, available: false, value: null });
      setLoadError(errorMessage(thrown, t("watches.instructions.loadFailed")));
    }
  }


  useEffect(() => {
    setError("");
    setLoadError("");
    setOutcome(null);
    shownChange.current = null;
    load();
    return () => {
      generation.current += 1;
    };
  }, [watchId]);

  const refresh = () => {
    if (!inFlightRef.current) void load(true);
  };
  usePortalSignal("watches", refresh);
  useSignalFallback(refresh, { enabled: state.available || Boolean(loadError) });

  async function decide(decision) {
    const change = state.value?.change;
    if (!change || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(decision);
    try {
      // Keeping the current version never needs the passkey; approving does
      // where the gateway says so on the change (`stepUpRequired`).
      const value = await decideWatchInstructions(watchId, change.id, decision, {
        stepUpAnnounced: decision === "approve" && change.stepUpRequired === true,
      });
      generation.current += 1;
      show(value, { decided: true });
      setError("");
      onDecided(decision);
    } catch (thrown) {
      setError(errorMessage(thrown, t("watches.instructions.decideFailed")));
      await load();
    } finally {
      inFlightRef.current = false;
      setBusy(null);
    }
  }

  return { ...state, busy, error, loadError, outcome, decide, reload: load };
}

/**
 * The change an agent asked for, at the top of the watch's page: what firings
 * do now beside what the agent wants them to do, and the owner's two answers.
 * Nothing while no change waits.
 */
export function WatchInstructionChangeCard({ agentName, instructions }) {
  const change = instructions?.value?.change;
  if (!change) {
    if (instructions?.loadError) {
      return html`<${LoadFailure} message=${instructions.loadError} onRetry=${instructions.reload} />`;
    }
    return instructions?.outcome === "decided"
      ? html`<p class="access-notice" role="status">${t("watches.instructions.alreadyDecided")}</p>`
      : null;
  }
  const { value, busy, error, outcome, decide } = instructions;
  return html`<section class="watch-decision" aria-labelledby="watch-decision-change-title">
    <header class="watch-decision-head">
      <${WatchNeedsApprovalMark} change=${true} />
      <h2 id="watch-decision-change-title">
        ${t("watches.instructions.changeTitle", { agent: agentName })}
      </h2>
      <p class="watch-decision-lede">
        ${t("watches.instructions.changeLede", { when: timestamp(change.requestedAt) })}
      </p>
      ${outcome === "superseded"
        ? html`<p class="privacy-banner warning" role="status">${t("watches.instructions.superseded")}</p>`
        : null}
    </header>
    <div class="watch-decision-compare">
      <div class="watch-decision-version">
        <h3>${t("watches.instructions.now")}</h3>
        <${WatchInstructionsVersion} version=${value} empty=${t("watches.instructions.none")} />
      </div>
      <div class="watch-decision-version is-proposed">
        <h3>${t("watches.instructions.proposed")}</h3>
        <${WatchInstructionsVersion} version=${change} empty=${t("watches.instructions.removes")} />
      </div>
    </div>
    <div class="watch-decision-actions">
      <button type="button" class="btn-primary" disabled=${Boolean(busy)} onClick=${() => decide("approve")}>
        ${busy === "approve"
          ? t("watches.instructions.approving")
          : change.stepUpRequired === true ? t("watches.decision.approveWithPasskey") : t("watches.instructions.approve")}
      </button>
      <button type="button" class="btn-secondary" disabled=${Boolean(busy)} onClick=${() => decide("keep")}>
        ${busy === "keep" ? t("watches.instructions.keeping") : t("watches.instructions.keep")}
      </button>
    </div>
    ${error ? html`<p class="access-error" role="alert">${error}</p>` : null}
  </section>`;
}
