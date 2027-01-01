// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { formatDate, formatNumber, formatTime } from "../lib/locale-format.js";
import { t } from "../lib/i18n.js";
import { Loading } from "../components/loading.js";

/** Never show a result under a different page, revision or query. Sensitive
 * snapshots are cleared on hide. Poll only after the last request settles. */
export function useInspection(key, read, poll = false) {
  const [version, setVersion] = useState(0);
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (key == null) {
      setSnapshot(null);
      return;
    }
    let controller, timer, deadline, disposed = false;
    const stop = () => {
      clearTimeout(timer);
      clearTimeout(deadline);
      controller?.abort();
    };
    async function load() {
      stop();
      if (disposed || document.hidden) return;
      controller = new AbortController();
      const { signal } = controller;
      const requestDeadline = setTimeout(() => {
        if (signal.aborted) return;
        controller.abort();
        setSnapshot({ key, version, error: true });
      }, 20000);
      deadline = requestDeadline;
      try {
        const data = await read(signal, () => {
          // A failed live check invalidates the result of an earlier poll,
          // even while the reader is still trying to obtain a fresh one.
          if (!signal.aborted) setSnapshot(null);
        });
        if (!signal.aborted) setSnapshot({ key, version, data });
      } catch (err) {
        if (!signal.aborted) setSnapshot({
          key, version, error: true, forbidden: err?.status === 403,
          staleCursor: err?.code === "STALE_PAGE_CURSOR", unavailable: err?.status === 404,
        });
      } finally {
        clearTimeout(requestDeadline);
        if (!signal.aborted && poll) timer = setTimeout(load, 60000);
      }
    }
    function hide() {
      stop();
      setSnapshot(null);
    }
    function visibility() {
      if (document.hidden) hide();
      else load();
    }
    function resume(event) {
      if (event.persisted) load();
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", resume);
    load();
    return () => {
      disposed = true;
      stop();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", resume);
    };
  }, [key, version]);
  const current = snapshot?.key === key && snapshot?.version === version ? snapshot : null;
  return { ...current, loading: !current, refresh: () => setVersion((v) => v + 1) };
}

export function InspectionState({ state, restart }) {
  if (state.loading) return html`<${Loading} variant="compact" label=${t("brain.activity.loading")} />`;
  if (!state.error) return null;
  if (state.staleCursor && restart) return html`<div class="bi-issue" role="alert">
    <p>${t("brain.questions.staleCursor")}</p>
    <button type="button" class="kn-button" onClick=${restart}>${t("brain.questions.first")}</button>
  </div>`;
  return html`<div class="bi-issue" role="alert">
    <p>${state.forbidden ? t("brain.inspect.forbidden") : t("brain.inspect.unavailable")}</p>
    <button type="button" class="kn-button" onClick=${state.refresh}>${t("brain.activity.retry")}</button>
  </div>`;
}

export function inspectionTime(at, timeZone) {
  return t("brain.activity.time.dateTime", {
    date: formatDate(at, { dateStyle: "medium", timeZone }),
    time: formatTime(at, { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone }),
  });
}

export function SnapshotTime({ at, zone }) {
  return html`<time datetime=${new Date(at).toISOString()}>${zone
    ? t("brain.context.preview", { date: inspectionTime(at,zone), zone })
    : t("brain.inspect.asOf", { date: inspectionTime(at) })}</time>`;
}

export function Refresh({ onClick }) {
  return html`<button type="button" class="kn-button" onClick=${onClick}>${t("brain.activity.refresh")}</button>`;
}

export function challengeLabel(reason) {
  switch (reason) {
    case "linked_evidence": return t("brain.inspect.linked");
    case "open_question": return t("brain.inspect.reply");
    case "subject_update": return t("brain.inspect.subject");
    default: return null;
  }
}

export function ValidityDates({ claim }) {
  if (claim.validFrom == null && claim.validUntil == null) return null;
  return html`<div class="bi-line">
    ${claim.validFrom != null && html`<span>${t("brain.context.since", { date: inspectionTime(claim.validFrom) })}</span>`}
    ${claim.validUntil != null && html`<span>${t("brain.context.until", { date: inspectionTime(claim.validUntil) })}</span>`}
  </div>`;
}

export function matchLabel(reason) {
  switch (reason) {
    case "linked_evidence": return t("brain.questions.linked");
    case "open_question": return t("brain.questions.unresolved");
    case "subject_update": return t("brain.questions.subject");
    case "possible_reply": return t("brain.questions.possible");
    default: return reason;
  }
}

export function decisionLabel(value) {
  switch (value) {
    case "revise": return t("brain.questions.revise");
    case "preserve": return t("brain.questions.preserve");
    case "retire": return t("brain.questions.retire");
    case "conflict": return t("brain.questions.conflict");
    case "defer": return t("brain.questions.defer");
    default: return value || t("brain.questions.waiting");
  }
}


export function InspectionPager({ pages, move, next }) {
  if (!pages.length && !next) return null;
  return html`<div class="bi-pager">
    <button class="kn-button" type="button" disabled=${!pages.length} onClick=${()=>move(pages.slice(0,-1))}>${t("brain.questions.previous")}</button>
    <span>${t("brain.questions.page",{ number:formatNumber(pages.length+1) })}</span>
    <button class="kn-button" type="button" disabled=${!next} onClick=${()=>move([...pages,next])}>${t("brain.questions.next")}</button>
  </div>`;
}
