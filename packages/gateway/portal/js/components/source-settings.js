// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A source's settings, opened from its row on the Sources page. Which ones a
// source has comes from what it is, never from its name: a source whose
// descriptor declares `documentPreviews` has the switch for saving them, and
// the Web Pages source has the capture settings every paired browser shares.

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { getAdminConfig, patchAdminConfig } from "../api.js";
import { Modal } from "./modal.js";
import { BrowserCaptureSettings, isWebCaptureSource } from "./browser-capture-settings.js";

/**
 * The settings sections `source` has, in the order they show. `previewTypes`
 * is the set of source types whose descriptors declare `documentPreviews`.
 */
export function sourceSettingsSections(source, previewTypes) {
  const sections = [];
  if (isWebCaptureSource(source)) sections.push("browser-capture");
  if (source?.type && previewTypes?.has(source.type)) sections.push("document-previews");
  return sections;
}

/**
 * Whether a source saves previews under `config`: the most specific
 * `documentPreviews` setting — the source's own, then its type's, then
 * `sources.default` — and on when none is set.
 */
export function effectiveDocumentPreviews(config, sourceId, sourceType) {
  const sources = config?.sources ?? {};
  for (const key of [sourceId, sourceType, "default"]) {
    const value = key ? sources[key]?.documentPreviews : undefined;
    if (typeof value === "boolean") return value;
  }
  return true;
}

function DocumentPreviewsSetting({ source }) {
  const [enabled, setEnabled] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    getAdminConfig()
      .then((res) => live && setEnabled(effectiveDocumentPreviews(res?.config, source.id, source.type)))
      .catch((e) => live && setError(String(e?.message || e)));
    return () => {
      live = false;
    };
  }, [source.id, source.type]);

  async function toggle(event) {
    const next = event.currentTarget.checked;
    setSaving(true);
    setError(null);
    try {
      const res = await patchAdminConfig({ sources: { [source.id]: { documentPreviews: next } } });
      if (!res.ok) throw new Error(res.body?.error || `HTTP ${res.status}`);
      setEnabled(effectiveDocumentPreviews(res.body?.config, source.id, source.type));
    } catch (e) {
      setError(String(e?.message || e));
    } finally {
      setSaving(false);
    }
  }

  return html`
    <section class="source-setting document-previews-setting">
      <label class="source-setting-toggle">
        <input
          type="checkbox"
          checked=${enabled === true}
          disabled=${enabled === null || saving}
          onChange=${toggle}
        />
        <span>Save previews</span>
      </label>
      <p class="source-setting-hint">
        Keeps a small preview image of each document that has one, such as a photo, a video's first
        frame or a PDF's first page, shown in search results, lists and the apps. On unless you turn
        it off; turning it off keeps the previews already saved.
      </p>
      ${error && html`<p class="source-setting-banner error" role="alert">${error}</p>`}
    </section>
  `;
}

/** The settings dialog of `source`, showing the sections `sections` names. */
export function SourceSettingsModal({ source, label, sections, onClose }) {
  return html`
    <${Modal} open=${true} onClose=${onClose} title=${`${label} settings`} size="md">
      <div class="source-settings">
        ${sections.includes("browser-capture") && html`<${BrowserCaptureSettings} />`}
        ${sections.includes("document-previews") &&
        html`<${DocumentPreviewsSetting} source=${source} />`}
      </div>
    </${Modal}>
  `;
}
