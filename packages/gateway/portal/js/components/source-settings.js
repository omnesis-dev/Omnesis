// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A source's settings, opened from its row on the Sources page.
//
// Every source has one editor, filled from the gateway's view of its
// settings: the ones the source declares, the ones Omnesis gives every
// source, and each hosting device's own. The view says what each setting is,
// where its value comes from and what changing it does, so nothing here knows
// any source by name. The source capturing browsers write to also has the
// capture settings every paired browser shares.

import { html } from "htm/preact";
import { Loading } from "./loading.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { getSourceSettings, patchSourceSettings } from "../api.js";
import { Modal } from "./modal.js";
import { BrowserCaptureSettings, isWebCaptureSource } from "./browser-capture-settings.js";
import { SettingField, settingDraftChanges, settingDraftIsEmpty, settingValueProblem } from "./setting-field.js";
import { t } from "../lib/i18n.js";

/**
 * The settings sections `source`, a Sources row, has, in the order they
 * show. A source the gateway says has no setting of its own shows none of
 * them, a gateway that does not say shows them.
 */
export function sourceSettingsSections(source) {
  const sections = [];
  if (isWebCaptureSource(source)) sections.push("browser-capture");
  if (source?.hasSettings !== false) sections.push("settings");
  return sections;
}

/** Whether a Sources row offers a Settings dialog at all. */
export function sourceHasSettingsDialog(source) {
  if (!source || source.internal || source.archived) return false;
  return sourceSettingsSections(source).length > 0;
}

/**
 * Whether `source` can be read again: a source whose data is only ever
 * pushed to the gateway offers no resync modes. A row from a gateway that
 * does not say can.
 */
export function sourceCanResync(source) {
  return !Array.isArray(source?.resyncModes) || source.resyncModes.length > 0;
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
 * `{ unset: true }` to clear; an emptied field with nothing to clear,
 * `{ empty: true }`, changes nothing.
 */
export function settingChanges(drafts) {
  const changes = [];
  for (const [scope, entries] of Object.entries(drafts ?? {})) {
    const set = {};
    const unset = [];
    for (const [name, draft] of Object.entries(entries)) {
      if (!settingDraftChanges(draft)) continue;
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
 * The requests a save sends. Without a resync, one per change. With one, a
 * single change carries it; several are saved first and the resync asked
 * for last, alone and for no device, so every copy of the source the
 * changes reach is read again rather than only the last device's.
 */
export function settingSaveRequests(changes, resync) {
  if (!resync || changes.length === 0) return changes;
  if (changes.length === 1) return [{ ...changes[0], resync: true }];
  return [...changes, { resync: true }];
}

/**
 * What to say once every request of a save went through. `outcome` gathers
 * the gateway's answers: whether a resync started, is waiting for a device
 * to connect, or was refused, and which settings would need one. The values
 * are saved in every case; a resync that did not start is a notice, not a
 * failure.
 */
export function savedMessage(outcome, labelOf, canResync) {
  if (outcome.resyncRefused) {
    return t("sources.settings.savedResyncRefused", { reason: outcome.resyncRefused.message });
  }
  if (outcome.resyncStarted) return t("sources.settings.savedResyncStarted");
  if (outcome.resyncPending) return t("sources.settings.savedResyncPending");
  if (outcome.suggested.length > 0) {
    const names = outcome.suggested.map(labelOf).join(", ");
    return canResync
      ? t("sources.settings.savedResyncSuggested", { names })
      : t("sources.settings.savedNewItemsOnly", { names });
  }
  return t("sources.settings.saved");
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
      const problem =
        field && settingDraftChanges(draft) && !draft.unset ? settingValueProblem(field, draft.value) : null;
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
    for (const [name, draft] of Object.entries(entries)) {
      const field = byName.get(name);
      if (settingDraftChanges(draft) && field?.change === "resync") labels.add(field.label);
    }
  }
  return [...labels];
}

/**
 * The editor. `canResync` says whether the source can be read again, so a
 * save never offers one it cannot make; `unsavedRef.current` is kept true
 * while an edit is not saved, for the dialog to ask before closing.
 */
function SourceSettingsEditor({ sourceId, canResync, unsavedRef }) {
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

  const changes = settingChanges(drafts);
  if (unsavedRef) unsavedRef.current = changes.length > 0;

  if (loadError) {
    return html`<p class="source-setting-banner error" role="alert">${t("sources.settings.loadFailed", { error: loadError })}</p>`;
  }
  if (!view) return html`<${Loading} variant="detail" label=${t("sources.settings.loading")} />`;

  // An advanced setting with an unsaved edit stays in view, so nothing is
  // saved that the owner cannot see.
  const advancedNames = new Set(view.fields.filter((field) => field.advanced).map((field) => field.name));
  const advancedDrafted = Object.values(drafts).some((entries) =>
    Object.keys(entries).some((name) => advancedNames.has(name)),
  );
  const { groups, hidden } = settingGroups(view, showAdvanced || advancedDrafted);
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
    const outcome = { suggested: new Set(), resyncStarted: false, resyncPending: false, resyncRefused: null };
    const requests = settingSaveRequests(changes, resync);
    try {
      for (const request of requests) {
        const resyncOnly = request.set === undefined && request.unset === undefined;
        const res = await patchSourceSettings(
          sourceId,
          resyncOnly ? request : { revision: current.revision, ...request },
        );
        if (!res.ok) {
          setView(current);
          if (resyncOnly) {
            // Every value is saved by now; only the resync was refused.
            outcome.resyncRefused = { message: res.body?.error || `HTTP ${res.status}` };
            break;
          }
          if (res.body?.code === "SETTINGS_CHANGED") {
            setView(await getSourceSettings(sourceId));
            setBanner({ kind: "error", text: t("sources.settings.changedElsewhere") });
          } else {
            setBanner({ kind: "error", text: res.body?.error || `HTTP ${res.status}` });
          }
          return;
        }
        current = res.body.settings ?? current;
        for (const name of res.body.resyncSuggested ?? []) outcome.suggested.add(name);
        outcome.resyncStarted ||= res.body.resyncStarted === true;
        outcome.resyncPending ||= res.body.resyncPending === true;
        if (res.body.resyncRefused) outcome.resyncRefused = res.body.resyncRefused;
        // What is saved leaves the drafts, so a refusal further on only
        // keeps the edits that did not go through.
        if (!resyncOnly) {
          const saved = request.deviceId ?? "shared";
          setDrafts((all) => ({ ...all, [saved]: {} }));
        }
      }
      setView(current);
      // Emptied fields that changed nothing go too, once all is saved.
      setDrafts({});
      const byName = new Map(current.fields.map((field) => [field.name, field.label]));
      setBanner({
        kind: "info",
        text: savedMessage(
          { ...outcome, suggested: [...outcome.suggested] },
          (name) => byName.get(name) ?? name,
          canResync,
        ),
      });
    } catch (e) {
      setBanner({ kind: "error", text: String(e?.message || e) });
    } finally {
      setSaving(false);
    }
  }

  // Nothing has ever described the source: even Omnesis settings cannot be
  // told apart from ones that do nothing for it, so none is offered.
  const undescribed = view.fields.some(
    (field) => field.owner === "omnesis" && field.readOnly === "unavailable",
  );

  return html`
    <div class="source-settings-editor">
      ${view.providerSettings === "legacy" &&
      html`<p class="settings-note">${t("sources.settings.legacyNote")}</p>`}
      ${view.providerSettings === "unavailable" &&
      html`<p class="settings-note">
        ${t(undescribed ? "sources.settings.undescribedNote" : "sources.settings.unavailableNote")}
      </p>`}
      ${groups.length === 0 && hidden === 0 && html`<p class="settings-note">${t("sources.settings.empty")}</p>`}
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
        canResync &&
        html`<p class="settings-savebar-hint">
          ${t("sources.settings.saveResyncHint", { names: resyncLabels.join(", ") })}
        </p>`}
        <div class="settings-savebar-buttons">
          <button type="button" class="btn-secondary" disabled=${saving} onClick=${() => setDrafts({})}>
            ${t("sources.settings.discard")}
          </button>
          ${resyncLabels.length > 0 &&
          canResync &&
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

/**
 * The settings dialog of `source`, showing the sections `sections` names.
 * Closing it with an edit not yet saved asks first.
 */
export function SourceSettingsModal({ source, label, sections, onClose }) {
  const unsavedRef = useRef(false);
  function close() {
    if (unsavedRef.current && !window.confirm(t("sources.settings.discardConfirm"))) return;
    onClose?.();
  }
  return html`
    <${Modal} open=${true} onClose=${close} title=${t("sources.settings.modalTitle", { label })} size="md">
      <div class="source-settings">
        ${sections.includes("browser-capture") && html`<${BrowserCaptureSettings} />`}
        ${sections.includes("settings") &&
        html`<${SourceSettingsEditor}
          sourceId=${source.id}
          canResync=${sourceCanResync(source)}
          unsavedRef=${unsavedRef}
        />`}
      </div>
    </${Modal}>
  `;
}
