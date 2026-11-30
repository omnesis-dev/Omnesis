// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { getTelemetryStatus, patchAdminConfig } from "../api.js";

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
      if (!result.ok) throw new Error("Your preference could not be saved. Please try again.");
      // Agree only acknowledges: it never re-enables a preference disabled elsewhere.
      update({ ...status, acknowledged: true, enabled: disable ? false : status.enabled });
    } catch {
      setError("Your preference could not be saved. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return html`
    <aside class="telemetry-notice" role="region" aria-labelledby="telemetry-notice-title">
      <span class="telemetry-eyebrow">Installation statistics</span>
      <h2 id="telemetry-notice-title">Help us improve Omnesis</h2>
      <p>Omnesis collects minimal installation statistics to help us understand adoption and improve platform support.</p>
      <p>Once a day, your gateway shares its version, Git commit, operating system, CPU architecture and a randomly derived identifier that changes every month.</p>
      <p>Your personal data, connected accounts, indexed content and conversations are never included. IP addresses are not retained for analytics.</p>
      <p class="telemetry-notice-settings">You can change this preference at any time with the <code>telemetry.enabled</code> setting in <a href="/portal/settings/config">Settings</a>. <a href=${TELEMETRY_DOCS} target="_blank" rel="noopener noreferrer">Read about telemetry ↗</a></p>
      ${error && html`<p class="telemetry-error" role="alert">${error}</p>`}
      <div class="telemetry-notice-actions">
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => acknowledge(true)}>Disable telemetry</button>
        <button type="button" class="btn-primary" disabled=${busy} onClick=${() => acknowledge(false)}>Agree</button>
      </div>
    </aside>
  `;
}
