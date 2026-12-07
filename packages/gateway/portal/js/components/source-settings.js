// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A source's settings, opened from its row on the Sources page.
//
// Every source has one editor, filled from the gateway's view of its
// settings: the ones the source declares, the ones Omnesis gives every
// source, and each hosting device's own. The view says what each setting is,
// where its value comes from and what changing it does, so nothing here knows
// any source by name. The Web Pages source also has the capture settings
// every paired browser shares.

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { getSourceSettings, patchSourceSettings } from "../api.js";
import { Modal } from "./modal.js";
import { BrowserCaptureSettings, isWebCaptureSource } from "./browser-capture-settings.js";
import { SettingField, settingDraftIsEmpty, settingValueProblem } from "./setting-field.js";
import { t } from "../lib/i18n.js";

/** The settings sections `source` has, in the order they show. */
export function sourceSettingsSections(source) {
  const sections = [];
  if (isWebCaptureSource(source)) sections.push("browser-capture");
  sections.push("settings");
  return sections;
}

/**
 * The groups the editor shows: the source's own shared settings, Omnesis's,
 * then one group per hosting device for the settings each device keeps for
 * itself. Advanced settings are left out unless asked for; `hidden` counts
 * them.
 */
export function settingGroups(view, showAdvanced) {
  const fields = view?.fields ?? [];
  const shown = fields.filter((field) => showAdvanced || !field.advanced);
  const shared = shown.filter((field) => field.scope !== "member");
  const member = shown.filter((field) => field.scope === "member");
  const groups = [
    {
      key: "shared:source",
      scope: "shared",
      title: t("sources.settings.sectionSource"),
      fields: shared.filter((field) => field.owner === "source"),
      values: view?.shared ?? {},
    },
    {
      key: "shared:omnesis",
      scope: "shared",
      title: t("sources.settings.sectionOmnesis"),
      hint: t("sources.settings.sectionOmnesisHint"),
      fields: shared.filter((field) => field.owner === "omnesis"),
      values: view?.shared ?? {},
    },
    ...(member.length === 0
      ? []
      : (view?.members ?? []).map((m) => ({
          key: `device:${m.deviceId}`,
          scope: m.deviceId,
          title: m.online
            ? t("sources.settings.sectionDevice", { device: m.name })
            : t("sources.settings.sectionDeviceOffline", { device: m.name }),
          hint: t("sources.settings.sectionDeviceHint"),
          fields: member,
          values: m.values ?? {},
        }))),
  ].filter((group) => group.fields.length > 0);
  return { groups, hidden: fields.length - shown.length };
}

/**
 * The changes `drafts` holds, one request per scope: the source's shared
 * settings, then each device's own. A draft is `{ value }` to set or
 * `{ unset: true }` to clear.
 */
export function settingChanges(drafts) {
  const changes = [];
  for (const [scope, entries] of Object.entries(drafts ?? {})) {
    const set = {};
    const unset = [];
    for (const [name, draft] of Object.entries(entries)) {
      if (draft.unset) unset.push(name);
      else set[name] = draft.value;
    }
    if (Object.keys(set).length === 0 && unset.length === 0) continue;
    changes.push({
      ...(scope === "shared" ? {} : { deviceId: scope }),
      ...(Object.keys(set).length > 0 ? { set } : {}),
      ...(unset.length > 0 ? { unset } : {}),
    });
  }
  // Shared first: a device's own value is read against them.
  return changes.sort((a, b) => Number(!!a.deviceId) - Number(!!b.deviceId));
}

/**
 * What is wrong with each drafted value, by scope then setting name: the
 * checks a setting's declaration allows here. A device's own checks, such as
 * whether a folder exists, are made when the change is saved.
 */
export function settingDraftProblems(view, drafts) {
  const byName = new Map((view?.fields ?? []).map((field) => [field.name, field]));
  const problems = {};
  for (const [scope, entries] of Object.entries(drafts ?? {})) {
    for (const [name, draft] of Object.entries(entries)) {
      const field = byName.get(name);
      const problem = field && !draft.unset ? settingValueProblem(field, draft.value) : null;
      if (problem) (problems[scope] ??= {})[name] = problem;
    }
  }
  return problems;
}

/** The labels of the changed settings that only reach existing items through a resync. */
export function resyncSettingLabels(view, drafts) {
  const byName = new Map((view?.fields ?? []).map((field) => [field.name, field]));
  const labels = new Set();
  for (const entries of Object.values(drafts ?? {})) {
    for (const name of Object.keys(entries)) {
      const field = byName.get(name);
      if (field?.change === "resync") labels.add(field.label);
    }
  }
  return [...labels];
}

function SourceSettingsEditor({ sourceId }) {
  const [view, setView] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState(null); // { kind: "error" | "info", text }

  useEffect(() => {
    let live = true;
    getSourceSettings(sourceId)
      .then((next) => live && setView(next))
      .catch((e) => live && setLoadError(String(e?.message || e)));
    return () => {
      live = false;
    };
  }, [sourceId]);

  if (loadError) {
    return html`<p class="source-setting-banner error" role="alert">${t("sources.settings.loadFailed", { error: loadError })}</p>`;
  }
  if (!view) return html`<p class="source-setting-hint">${t("sources.settings.loading")}</p>`;

  // An advanced setting with an unsaved edit stays in view, so nothing is
  // saved that the owner cannot see.
  const advancedNames = new Set(view.fields.filter((field) => field.advanced).map((field) => field.name));
  const advancedDrafted = Object.values(drafts).some((entries) =>
    Object.keys(entries).some((name) => advancedNames.has(name)),
  );
  const { groups, hidden } = settingGroups(view, showAdvanced || advancedDrafted);
  const changes = settingChanges(drafts);
  const resyncLabels = resyncSettingLabels(view, drafts);
  const problems = settingDraftProblems(view, drafts);
  const invalid = Object.keys(problems).length > 0;

  function edit(scope, name, draft) {
    setBanner(null);
    setDrafts((current) => {
      const entries = { ...(current[scope] ?? {}) };
      if (settingDraftIsEmpty(draft)) delete entries[name];
      else entries[name] = draft;
      return { ...current, [scope]: entries };
    });
  }

  async function save(resync) {
    setSaving(true);
    setBanner(null);
    let current = view;
    const suggested = new Set();
    let resyncStarted = false;
    try {
      for (let i = 0; i < changes.length; i += 1) {
        const last = i === changes.length - 1;
        const res = await patchSourceSettings(sourceId, {
          revision: current.revision,
          ...changes[i],
          ...(resync && last ? { resync: true } : {}),
        });
        if (!res.ok) {
          if (res.body?.code === "SETTINGS_CHANGED") {
            setView(await getSourceSettings(sourceId));
            setBanner({ kind: "error", text: t("sources.settings.changedElsewhere") });
          } else {
            setView(current);
            setBanner({ kind: "error", text: res.body?.error || `HTTP ${res.status}` });
          }
          return;
        }
        current = res.body.settings;
        for (const name of res.body.resyncSuggested ?? []) suggested.add(name);
        resyncStarted = resyncStarted || res.body.resyncStarted === true;
        // What is saved leaves the drafts, so a refusal further on only
        // keeps the edits that did not go through.
        const saved = changes[i].deviceId ?? "shared";
        setDrafts((all) => ({ ...all, [saved]: {} }));
      }
      setView(current);
      const byName = new Map(current.fields.map((field) => [field.name, field.label]));
      setBanner({
        kind: "info",
        text: resyncStarted
          ? t("sources.settings.savedResyncStarted")
          : suggested.size > 0
            ? t("sources.settings.savedResyncSuggested", {
                names: [...suggested].map((name) => byName.get(name) ?? name).join(", "),
              })
            : t("sources.settings.saved"),
      });
    } catch (e) {
      setBanner({ kind: "error", text: String(e?.message || e) });
    } finally {
      setSaving(false);
    }
  }

  return html`
    <div class="source-settings-editor">
      ${view.providerSettings === "legacy" &&
      html`<p class="settings-note">${t("sources.settings.legacyNote")}</p>`}
      ${view.providerSettings === "unavailable" &&
      html`<p class="settings-note">${t("sources.settings.unavailableNote")}</p>`}
      ${groups.length === 0 && html`<p class="settings-note">${t("sources.settings.empty")}</p>`}
      ${groups.map(
        (group) => html`
          <section class="settings-section" key=${group.key}>
            <header class="settings-section-head">
              <h3 class="settings-section-title">${group.title}</h3>
              ${group.hint && html`<p class="settings-section-hint">${group.hint}</p>`}
            </header>
            ${group.fields.map(
              (field) => html`<${SettingField}
                key=${field.name}
                field=${field}
                current=${group.values[field.name]}
                draft=${drafts[group.scope]?.[field.name]}
                problem=${problems[group.scope]?.[field.name]}
                disabled=${saving}
                onDraft=${(draft) => edit(group.scope, field.name, draft)}
              />`,
            )}
          </section>
        `,
      )}
      ${(hidden > 0 || showAdvanced) &&
      !advancedDrafted &&
      html`<button
        type="button"
        class="settings-advanced-toggle"
        aria-expanded=${showAdvanced ? "true" : "false"}
        onClick=${() => setShowAdvanced(!showAdvanced)}
      >
        ${showAdvanced
          ? t("sources.settings.hideAdvanced")
          : t("sources.settings.showAdvanced", { count: hidden })}
      </button>`}
      ${banner &&
      html`<p class=${`source-setting-banner ${banner.kind}`} role=${banner.kind === "error" ? "alert" : "status"}>
        ${banner.text}
      </p>`}
      ${changes.length > 0 &&
      html`<div class="settings-savebar">
        ${resyncLabels.length > 0 &&
        html`<p class="settings-savebar-hint">
          ${t("sources.settings.saveResyncHint", { names: resyncLabels.join(", ") })}
        </p>`}
        <div class="settings-savebar-buttons">
          <button type="button" class="btn-secondary" disabled=${saving} onClick=${() => setDrafts({})}>
            ${t("sources.settings.discard")}
          </button>
          ${resyncLabels.length > 0 &&
          html`<button type="button" class="btn-secondary" disabled=${saving || invalid} onClick=${() => save(true)}>
            ${t("sources.settings.saveAndResync")}
          </button>`}
          <button type="button" class="btn-primary" disabled=${saving || invalid} onClick=${() => save(false)}>
            ${saving ? t("sources.settings.saving") : t("sources.settings.save")}
          </button>
        </div>
      </div>`}
    </div>
  `;
}

/** The settings dialog of `source`, showing the sections `sections` names. */
export function SourceSettingsModal({ source, label, sections, onClose }) {
  return html`
    <${Modal} open=${true} onClose=${onClose} title=${t("sources.settings.modalTitle", { label })} size="md">
      <div class="source-settings">
        ${sections.includes("browser-capture") && html`<${BrowserCaptureSettings} />`}
        ${sections.includes("settings") && html`<${SourceSettingsEditor} sourceId=${source.id} />`}
      </div>
    </${Modal}>
  `;
}
