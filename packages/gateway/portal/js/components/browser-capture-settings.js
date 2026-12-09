// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The capture settings every browser that captures pages shares — the desktop
// extensions and Safari on a paired iPhone or iPad. They belong to the source
// those browsers write to: the one whose descriptor says it is set up through
// the browser extension. The portal shows them in that source's settings and
// edits one of them, the page-screenshot switch; exclusions and the pause are
// edited from the extension.

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { getWebCapturePolicy, setWebCaptureScreenshots } from "../api.js";
import { t } from "../lib/i18n.js";

/** Whether a source descriptor is the one capturing browsers write to. */
export function isBrowserCaptureDescriptor(descriptor) {
  return descriptor?.setupGuide === "browser-extension";
}

/**
 * Whether `source`, a Sources row, is the one the browser capture settings
 * apply to: its row carries `browserCapture`, read from its descriptor.
 */
export function isWebCaptureSource(source) {
  return source?.browserCapture === true;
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
