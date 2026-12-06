// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// One setting as a form field, drawn from its declaration: its kind picks the
// input, its `change` says what saving a new value does, and the value in
// effect says where it comes from. Used by a source's settings dialog and by
// the Add page's optional settings.

import { html } from "htm/preact";
import { useId } from "preact/hooks";
import { t } from "../lib/i18n.js";

/** Whether a draft holds no change, so the field shows its saved value. */
export function settingDraftIsEmpty(draft) {
  return draft === undefined || draft === null;
}

/** A value as the text an input shows: a list one entry per line. */
export function settingText(value) {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.join("\n");
  return String(value);
}

/** Where a value comes from, in words. */
export function settingOriginText(origin) {
  return t(`sources.settings.origin.${origin}`);
}

/** What changing a setting does, or why it cannot be changed here. */
export function settingChangeText(field) {
  if (field.readOnly === "unknown-kind") return t("sources.settings.readOnly.unknownKind");
  if (field.readOnly === "unavailable") return t("sources.settings.readOnly.unavailable");
  switch (field.change) {
    case "fixed":
      return t("sources.settings.change.fixed");
    case "next-sync":
      return t("sources.settings.change.nextSync");
    case "resync":
      return t("sources.settings.change.resync");
    default:
      return t("sources.settings.change.unknown");
  }
}

/** The value in effect, read-only, as one line. */
function readOnlyText(field, current) {
  if (current?.secretSet !== undefined) {
    return current.secretSet ? t("sources.settings.secretStored") : t("sources.settings.none");
  }
  const value = current?.value;
  if (value === undefined || value === null || value === "") return t("sources.settings.none");
  if (typeof value === "boolean") return value ? t("sources.settings.on") : t("sources.settings.off");
  if (Array.isArray(value)) return value.length ? value.join(", ") : t("sources.settings.none");
  return String(value);
}

/**
 * The input for a setting's kind. `value` is the text (or, for a switch, the
 * boolean) to show; `onValue` receives the same.
 */
/**
 * Whether a switch has three positions: on, off, and unset — which leaves the
 * choice to the source. A switch with a declared default has only two.
 */
export function isThreeWaySwitch(field) {
  return field.kind === "boolean" && field.default === undefined;
}

export function SettingInput({ id, field, value, placeholder, disabled, onValue }) {
  if (isThreeWaySwitch(field)) {
    return html`<select id=${id} value=${value === true ? "true" : value === false ? "false" : ""} disabled=${disabled}
      onChange=${(e) => {
        const v = e.currentTarget.value;
        onValue(v === "" ? "" : v === "true");
      }}>
      <option value="">${t("sources.settings.sourceDefault")}</option>
      <option value="true">${t("sources.settings.on")}</option>
      <option value="false">${t("sources.settings.off")}</option>
    </select>`;
  }
  switch (field.kind) {
    case "boolean":
      return html`<input
        id=${id}
        type="checkbox"
        checked=${value === true}
        disabled=${disabled}
        onChange=${(e) => onValue(e.currentTarget.checked)}
      />`;
    case "select":
      return html`<select id=${id} value=${value ?? ""} disabled=${disabled} onChange=${(e) => onValue(e.currentTarget.value)}>
        ${!field.required && html`<option value="">${t("sources.settings.none")}</option>`}
        ${(field.options ?? []).map((o) => html`<option value=${o.value} key=${o.value}>${o.label}</option>`)}
      </select>`;
    case "list":
      return html`<textarea
        id=${id}
        rows="3"
        placeholder=${placeholder ?? ""}
        value=${value ?? ""}
        disabled=${disabled}
        onInput=${(e) => onValue(e.currentTarget.value)}
      ></textarea>`;
    default:
      return html`<input
        id=${id}
        type=${field.kind === "secret" ? "password" : field.kind === "number" ? "number" : "text"}
        placeholder=${placeholder ?? ""}
        value=${value ?? ""}
        disabled=${disabled}
        onInput=${(e) => onValue(e.currentTarget.value)}
      />`;
  }
}

/**
 * One setting in a source's settings: its input, where its value comes from,
 * what changing it does, and a way back to the inherited value when it has
 * one of its own. `draft` is the unsaved edit, `{ value }` or `{ unset: true }`.
 */
export function SettingField({ field, current, draft, disabled, onDraft }) {
  const id = useId();
  const editable = !field.readOnly;
  const own = current?.origin === "source" || current?.origin === "device";
  const saved = isThreeWaySwitch(field)
    ? typeof current?.value === "boolean"
      ? current.value
      : ""
    : field.kind === "boolean"
      ? (current?.value ?? field.default) === true
      : field.kind === "secret"
        ? ""
        : settingText(current?.value ?? field.default);
  const shown = draft?.unset
    ? field.kind === "boolean" && !isThreeWaySwitch(field)
      ? false
      : ""
    : draft
      ? draft.value
      : saved;
  const placeholder =
    field.kind === "secret" && current?.secretSet
      ? t("sources.settings.secretSet")
      : (field.placeholder ?? (saved === "" ? t("sources.settings.unsetPlaceholder") : ""));

  function change(next) {
    // Typing the saved value back is no change; choosing "source default" on
    // a three-way switch clears the source's own value.
    if (next === saved && !draft?.unset) onDraft(undefined);
    else if (next === "" && isThreeWaySwitch(field)) onDraft({ unset: true });
    else onDraft({ value: next });
  }

  return html`
    <div class=${`form-group source-setting-field${draft ? " changed" : ""}`}>
      <label for=${id}>${field.label}</label>
      ${editable
        ? html`<${SettingInput} id=${id} field=${field} value=${shown} placeholder=${placeholder} disabled=${disabled} onValue=${change} />`
        : html`<div id=${id} class="source-setting-readonly">${readOnlyText(field, current)}</div>`}
      ${field.help && html`<p class="form-hint">${field.help}</p>`}
      <p class="source-setting-meta">
        <span>
          ${draft?.unset
            ? t("sources.settings.willInherit")
            : draft
              ? t("sources.settings.unsaved")
              : settingOriginText(current?.origin ?? "default")}
        </span>
        <span aria-hidden="true"> · </span>
        <span>${settingChangeText(field)}</span>
        ${editable &&
        (draft
          ? html`<button class="btn-ghost" disabled=${disabled} onClick=${() => onDraft(undefined)}>${t("sources.settings.undo")}</button>`
          : own &&
            !field.required &&
            html`<button class="btn-ghost" disabled=${disabled} onClick=${() => onDraft({ unset: true })}>${t("sources.settings.reset")}</button>`)}
      </p>
    </div>
  `;
}
