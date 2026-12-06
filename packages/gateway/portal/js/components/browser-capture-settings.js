// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The capture settings every browser that captures pages shares — the desktop
// extensions and Safari on a paired iPhone or iPad. They belong to the Web
// Pages source, the gateway-hosted source every capturing browser writes to,
// so the portal shows them in that source's settings. The portal edits one of
// them, the page-screenshot switch; exclusions and the pause are edited from
// the extension.

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { getWebCapturePolicy, setWebCaptureScreenshots } from "../api.js";
import { t } from "../lib/i18n.js";

/** The id of the gateway-hosted source every capturing browser writes to. */
const WEB_CAPTURE_SOURCE_ID = "web";

/** Whether `source` is the Web Pages source the browser capture settings apply to. */
export function isWebCaptureSource(source) {
  return source?.id === WEB_CAPTURE_SOURCE_ID;
}

export function BrowserCaptureSettings() {
  const [policy, setPolicy] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    getWebCapturePolicy()
      .then((value) => live && setPolicy(value))
      .catch((e) => live && setError(String(e?.message || e)));
    return () => {
      live = false;
    };
  }, []);

  const unavailable = policy?.screenshots?.available === false;
  const enabled = policy?.screenshots?.enabled === true && !unavailable;

  async function toggle(event) {
    const next = event.currentTarget.checked;
    setSaving(true);
    setError(null);
    try {
      setPolicy(await setWebCaptureScreenshots(next));
    } catch (e) {
      setError(String(e?.message || e));
    } finally {
      setSaving(false);
    }
  }

  return html`
    <section class="source-setting browser-capture-settings">
      <label class="source-setting-toggle">
        <input
          type="checkbox"
          checked=${enabled}
          disabled=${policy === null || saving || unavailable}
          onChange=${toggle}
        />
        <span>${t("sources.browserCapture.saveScreenshots")}</span>
      </label>
      <p class="source-setting-hint">
        ${t("sources.browserCapture.hint")}
      </p>
      ${unavailable &&
      html`<p class="source-setting-banner error" role="status">
        ${t("sources.browserCapture.unavailable")}
      </p>`}
      ${error && html`<p class="source-setting-banner error" role="alert">${error}</p>`}
    </section>
  `;
}
