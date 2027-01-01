// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { inspectNextChat } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { SnapshotTime } from "./brain-inspection.js";
import { ExactText, RefLink } from "./brain-links.js";
import { useOriginalSources } from "./brain-originals.js";

const LIFETIME_MS = 120000;

function captureStatus(status) {
  switch (status) {
    case "busy": return t("brain.turn.busy");
    case "disabled": return t("brain.turn.disabled");
    case "timeout": return t("brain.turn.timeout");
    case "unsupported": return t("brain.turn.unsupported");
    case "forbidden": return t("brain.inspect.forbidden");
    default: return t("brain.inspect.unavailable");
  }
}

function sectionTitle(kind) {
  switch (kind) {
    case "profile": return t("brain.turn.profile");
    case "overview": return t("brain.turn.overview");
    case "directory": return t("brain.turn.directory");
    case "highlights": return t("brain.turn.highlights");
    case "pages": return t("brain.turn.pages");
    case "clock": return t("brain.turn.clock");
  }
}

export function CapturedTurn({ result, clear, expiresAt }) {
  const { sections, originals } = result;
  const sources = useOriginalSources(originals.mode === "none" ? null : result, turn => turn.originals.refs, expiresAt);
  return html`<section class="bi-capture">
    <div class="bi-tools"><h2>${t("brain.turn.captured")}</h2>
      <button class="kn-button" type="button" onClick=${clear}>${t("brain.turn.clear")}</button>
    </div>
    <${SnapshotTime} at=${result.asOf} zone=${result.timeZone} />
    <p class="bi-caption">${t("brain.turn.limit")}</p>
    ${result.omitted && html`<p class="bi-caution">${t("brain.turn.omitted")}</p>`}
    ${!sections.length && html`<p>${t("brain.turn.noText")}</p>`}
    ${sections.map(({kind,text},i) => html`<section class="bi-block" key=${i}>
      <div class="bi-tools">
        <h3>${sectionTitle(kind)}</h3><span>${t("brain.turn.chars", {number: formatNumber(text.length)})}</span>
      </div>
      <pre dir="auto"><${ExactText} text=${text} /></pre>
    </section>`)}
    ${originals.mode !== "none" && html`<aside class="bi-issue">
      <p>${originals.mode === "replaced" ? t("brain.turn.replaced") : t("brain.turn.appended")}</p>
      <p>${originals.reason === "prior_citations" ? t("brain.turn.prior") : t("brain.turn.current")}</p>
      <span>${t("brain.turn.chars", {number: formatNumber(originals.characters)})}</span>
      <div class="bi-links">${originals.refs.map((target,i) => html`<${RefLink} target=${target} key=${target} sources=${sources}>${t("brain.context.source",{number:formatNumber(i+1)})}<//>`)}</div>
    </aside>`}
  </section>`;
}

export function InspectTurn() {
  const [result, setResult] = useState(null);
  const active = useRef(null);
  const expiry = useRef();
  const deadline = useRef(0);
  function stop() {
    active.current?.abort();
    active.current = null;
    deadline.current = 0;
    clearTimeout(expiry.current);
  }
  function clear() {
    stop();
    setResult(null);
  }
  // A suspended tab can miss the timer. Never start the display period
  // on an overdue reply or keep an expired capture when returning to it.
  function expire() {
    if (!deadline.current || Date.now() < deadline.current) return;
    const waiting = Boolean(active.current);
    stop();
    setResult(waiting ? {status:"timeout"} : null);
  }
  function scheduleExpiry() {
    deadline.current = Date.now() + LIFETIME_MS;
    expiry.current = setTimeout(expire, LIFETIME_MS);
  }
  // Switching tabs is the intended way to send the message. A navigation
  // away from the inspector, including into the back-forward cache, ends it.
  useEffect(() => {
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", expire);
    document.addEventListener("visibilitychange", expire);
    return () => {
      stop();
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", expire);
      document.removeEventListener("visibilitychange", expire);
    };
  }, []);
  async function start() {
    stop();
    const controller = new AbortController();
    active.current = controller;
    setResult({status:"waiting"});
    scheduleExpiry();
    try {
      const data = await inspectNextChat(controller.signal);
      if (controller.signal.aborted) return;
      if (Date.now() >= deadline.current) return expire();
      stop();
      setResult(data);
      if (data.status === "ready") scheduleExpiry();
    } catch (error) {
      if (controller.signal.aborted) return;
      stop();
      setResult({status: error?.status === 403 ? "forbidden" : "unavailable"});
    }
  }
  if (result?.status === "ready") return html`<${CapturedTurn} result=${result} clear=${clear} expiresAt=${deadline.current} />`;
  return html`<section class="bi-arm">
    <h2>${t("brain.turn.heading")}</h2>
    <p>${t("brain.turn.help")}</p>
    <p class="bi-caption">${t("brain.turn.limit")}</p>
    <p class="bi-caption">${t("brain.turn.privacy")}</p>
    ${result?.status === "waiting" ? html`<div class="bi-live">
      <p class="brain-state brain-state--live" role="status"><span aria-hidden="true"></span>${t("brain.turn.wait")}</p>
      <div class="bi-links"><a href="/portal/agent" target="_blank" rel="noopener noreferrer">${t("brain.turn.open")}</a>
        <button class="kn-button" type="button" onClick=${clear}>${t("brain.turn.stop")}</button></div>
    </div>` : html`
      ${result && html`<p class="bi-caution" role="status">${captureStatus(result.status)}</p>`}
      <button class="kn-button" type="button" onClick=${start}>${t("brain.turn.start")}</button>
    `}
  </section>`;
}
