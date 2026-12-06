// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { getTelemetryStatus, patchAdminConfig } from "../api.js";
import { t, tRich } from "../lib/i18n.js";

const TELEMETRY_DOCS = "https://github.com/omnesis-dev/Omnesis/blob/main/TELEMETRY.md";

/** Refresh from gateway state, including choices made in another browser. */
function useTelemetryStatus() {
  const [status, setStatus] = useState(null);
  const sequence = useRef(0);
  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      const current = ++sequence.current;
      try {
        const next = await getTelemetryStatus();
        if (!disposed && current === sequence.current) setStatus(next);
      } catch { /* A missing status never blocks the portal. */ }
    };
    void refresh();
    const onVisible = () => { if (document.visibilityState !== "hidden") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    let events;
    try {
      if (typeof EventSource !== "undefined") {
        events = new EventSource("/admin/config/events", { withCredentials: true });
        events.onmessage = refresh;
      }
    } catch { /* Live refresh is optional; initial and visibility refresh still work. */ }
    return () => {
      disposed = true;
      sequence.current++;
      document.removeEventListener("visibilitychange", onVisible);
      events?.close?.();
    };
  }, []);
  const update = (next) => {
    sequence.current++;
    setStatus(next);
  };
  return [status, update];
}

export function TelemetryNotice() {
  const [status, update] = useTelemetryStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const noticeRecorded = useRef(false);
  useEffect(() => {
    if (!status?.enabled || status.acknowledged || status.noticeShown || noticeRecorded.current || document.visibilityState === "hidden") return;
    noticeRecorded.current = true;
    // Disclosure starts the grace period; the two actions are not an opt-in gate.
    // This patch changes neither preference nor acknowledgement, including when
    // another browser disables reporting while the notice is being displayed.
    void patchAdminConfig({ telemetry: { noticeShown: true } }).catch(() => {});
  }, [status]);
  if (!status?.enabled || status.acknowledged) return null;

  const acknowledge = async (disable) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await patchAdminConfig({
        telemetry: { acknowledged: true, ...(disable ? { enabled: false } : {}) },
      });
      if (!result.ok) throw new Error(t("settings.telemetry.saveError"));
      // Agree only acknowledges: it never re-enables a preference disabled elsewhere.
      update({ ...status, acknowledged: true, enabled: disable ? false : status.enabled });
    } catch {
      setError(t("settings.telemetry.saveError"));
    } finally {
      setBusy(false);
    }
  };

  return html`
    <aside class="telemetry-notice" role="region" aria-labelledby="telemetry-notice-title">
      <span class="telemetry-eyebrow">${t("settings.telemetry.eyebrow")}</span>
      <h2 id="telemetry-notice-title">${t("settings.telemetry.title")}</h2>
      <p>${t("settings.telemetry.p1")}</p>
      <p>${t("settings.telemetry.p2")}</p>
      <p>${t("settings.telemetry.p3")}</p>
      <p class="telemetry-notice-settings">${tRich("settings.telemetry.settingsHint", { setting: html`<code>telemetry.enabled</code>`, settingsLink: html`<a href="/portal/settings/config">${t("settings.telemetry.settingsLink")}</a>`, readLink: html`<a href=${TELEMETRY_DOCS} target="_blank" rel="noopener noreferrer">${t("settings.telemetry.readLink")}</a>` })}</p>
      ${error && html`<p class="telemetry-error" role="alert">${error}</p>`}
      <div class="telemetry-notice-actions">
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => acknowledge(true)}>${t("settings.telemetry.disable")}</button>
        <button type="button" class="btn-primary" disabled=${busy} onClick=${() => acknowledge(false)}>${t("settings.telemetry.agree")}</button>
      </div>
    </aside>
  `;
}
