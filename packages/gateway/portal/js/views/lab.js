// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useState } from "preact/hooks";
import { getLab, setLabFeature } from "../api.js";
import { t } from "../lib/i18n.js";

export function LabView({ onChange } = {}) {
  const [features, setFeatures] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setError(null);
    getLab().then((result) => {
      if (active) setFeatures(result.features);
    }).catch((err) => { if (active) setError(err.serverMessage || err.message); });
    return () => { active = false; };
  }, [retry]);

  async function toggle(feature) {
    if (saving) return;
    setSaving(feature.id);
    setError(null);
    try {
      const result = await setLabFeature(feature.id, !feature.enabled);
      setFeatures(result.features);
      await onChange?.();
    } catch (err) {
      setError(err.serverMessage || err.message);
    } finally {
      setSaving(null);
    }
  }

  return html`<section class="lab-view" aria-labelledby="lab-heading">
    <header class="lab-header">
      <h2 id="lab-heading">${t("settings.lab.title")}</h2>
      <p>${t("settings.lab.subtitle")}</p>
      <div class="lab-notice">${t("settings.lab.notice")}</div>
    </header>
    ${error && html`<div class="lab-error" role="alert">${error} ${!features && html`<button class="btn-secondary" onClick=${() => setRetry((n) => n + 1)}>${t("settings.lab.tryAgain")}</button>`}</div>`}
    ${!features && !error && html`<${Loading} variant="cards" label=${t("settings.lab.loading")} />`}
    <div class="lab-features">
      ${features?.map((feature) => html`<article class="lab-feature" key=${feature.id}>
        <div class="lab-feature-icon" aria-hidden="true"><img src=${`data:image/svg+xml,${encodeURIComponent(feature.iconSvg)}`} alt="" width="32" height="32" /></div>
        <div class="lab-feature-copy"><h3>${feature.name}</h3><p>${feature.description}</p></div>
        <div class="lab-feature-control"><button type="button" role="switch" class="lab-switch" aria-label=${t("settings.lab.enableLabel", { name: feature.name })} aria-checked=${feature.enabled} disabled=${saving !== null} onClick=${() => toggle(feature)}><span></span></button><span class="lab-feature-state">${saving === feature.id ? t("settings.lab.saving") : feature.enabled ? t("settings.lab.enabled") : t("settings.lab.off")}</span></div>
      </article>`)}
    </div>
  </section>`;
}
