// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// One setting as a form field, drawn from its declaration: its kind picks the
// input, its `change` says what saving a new value does, and the value in
// effect says where it comes from. Used by a source's settings dialog and by
// the Add page's optional settings.

import { html } from "htm/preact";
import { useId } from "preact/hooks";
import { t } from "../lib/i18n.js";
import { formatByteSize } from "../lib/locale-format.js";

/** Whether there is no draft at all, so the field shows its saved value. */
export function settingDraftIsEmpty(draft) {
  return draft === undefined || draft === null;
}

/**
 * Whether a draft changes what is saved. An emptied field that had no value
 * of its own is a draft that changes nothing: it keeps the input empty while
 * the inherited or default value goes on applying.
 */
export function settingDraftChanges(draft) {
  return !settingDraftIsEmpty(draft) && draft.empty !== true;
}

/**
 * Whether a number setting counts bytes: its declaration says so with
 * `unit: "bytes"`, or, from a gateway that sends no unit, its name ends in
 * "Bytes".
 */
export function isByteSetting(field) {
  if (field?.kind !== "number") return false;
  if (field.unit !== undefined) return field.unit === "bytes";
  return /Bytes$/.test(field.name ?? "");
}

/**
 * The size a byte setting's input stands for, such as "25 MB": the typed
 * value, else the default the empty input falls back to. Null for any other
 * setting, or a value that is not a whole number of bytes.
 */
export function settingSizeText(field, value) {
  if (!isByteSetting(field)) return null;
  const text = value === undefined || value === null || value === "" ? field.default : value;
  if (text === undefined || text === null || String(text).trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? formatByteSize(n) : null;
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
 * Whether a switch has three positions: on, off, and unset — which leaves the
 * choice to the source. A switch with a declared default has only two.
 */
export function isThreeWaySwitch(field) {
  return field.kind === "boolean" && field.default === undefined;
}

/**
 * What is wrong with `text` as a value of `field`, or null when nothing is:
 * its pattern, its number range and its options. A list is checked entry by
 * entry where it is saved; a device's folder, on that device.
 */
export function settingValueProblem(field, text) {
  if (text === undefined || text === null || text === "" || typeof text === "boolean") return null;
  const value = String(text).trim();
  if (field.kind === "number") {
    const n = Number(value);
    if (!Number.isFinite(n)) return t("sources.settings.problem.number", { label: field.label });
    if (field.integer && !Number.isInteger(n))
      return t("sources.settings.problem.integer", { label: field.label });
    if (field.min !== undefined && n < field.min)
      return t("sources.settings.problem.min", { label: field.label, min: field.min });
    if (field.max !== undefined && n > field.max)
      return t("sources.settings.problem.max", { label: field.label, max: field.max });
  }
  if (field.maxLength !== undefined && value.length > field.maxLength) {
    return t("sources.settings.problem.maxLength", { label: field.label, max: field.maxLength });
  }
  if (field.kind === "select" && !(field.options ?? []).some((o) => o.value === value)) {
    return t("sources.settings.problem.option", { label: field.label });
  }
  if (field.pattern && field.kind !== "list") {
    let re = null;
    try {
      re = new RegExp(field.pattern);
    } catch {
      // A pattern this browser cannot compile is left to the gateway.
    }
    if (re && !re.test(value)) return field.patternHint ?? t("sources.settings.problem.pattern", { label: field.label });
  }
  return null;
}

/**
 * How much room a setting's input takes: "compact" beside its label for a
 * value known to be short — a number, a choice, a switch, or text that
 * declares a short `maxLength` — and "wide" under it for a path, a list or
 * free text.
 */
export function settingControlSize(field) {
  if (field.kind === "number" || field.kind === "select" || field.kind === "boolean") return "compact";
  if (field.kind === "string" && field.maxLength !== undefined && field.maxLength <= 24) return "compact";
  return "wide";
}

/**
 * What an empty input shows: the setting's own placeholder, else its default,
 * else that the source's own default applies — in one word when the input is
 * compact.
 */
export function settingPlaceholder(field) {
  if (field.placeholder) return field.placeholder;
  if (field.default !== undefined && field.kind !== "boolean") return String(field.default);
  return settingControlSize(field) === "compact"
    ? t("sources.settings.unsetShort")
    : t("sources.settings.unsetPlaceholder");
}

/**
 * One setting laid out: its label and help, its control — beside them when
 * compact, under them when wide — and, when given, a status line under the
 * help. Shared by a source's settings dialog and the Add page.
 */
export function SettingRow({ id, field, control, status, changed, error }) {
  const size = settingControlSize(field);
  return html`
    <div class=${`setting-row setting-row--${size}${changed ? " is-changed" : ""}${error ? " has-error" : ""}`}>
      <div class="setting-row-text">
        <label class="setting-row-label" for=${id}>${field.label}</label>
        ${field.help && html`<p class="setting-row-help">${field.help}</p>`}
      </div>
      <div class=${`setting-row-control setting-row-control--${field.kind}`}>${control}</div>
      ${(status || error) &&
      html`<div class="setting-row-status">
        ${error && html`<p class="setting-row-error" role="alert">${error}</p>`}
        ${status}
      </div>`}
    </div>
  `;
}

/**
 * The input for a setting's kind. `value` is the text (or, for a switch, the
 * boolean) to show; `onValue` receives the same. `emptyLabel` names the
 * empty choice of a three-way switch.
 */
export function SettingInput({ id, field, value, placeholder, disabled, onValue, emptyLabel }) {
  if (isThreeWaySwitch(field)) {
    return html`<select id=${id} value=${value === true ? "true" : value === false ? "false" : ""} disabled=${disabled}
      onChange=${(e) => {
        const v = e.currentTarget.value;
        onValue(v === "" ? "" : v === "true");
      }}>
      <option value="">${emptyLabel ?? t("sources.settings.sourceDefault")}</option>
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
    default: {
      const input = html`<input
        id=${id}
        type=${field.kind === "secret" ? "password" : field.kind === "number" ? "number" : "text"}
        placeholder=${placeholder ?? ""}
        value=${value ?? ""}
        disabled=${disabled}
        onInput=${(e) => onValue(e.currentTarget.value)}
      />`;
      const size = settingSizeText(field, value);
      return size === null ? input : html`${input}<p class="setting-row-size">${size}</p>`;
    }
  }
}

/**
 * One setting in a source's settings: its input, where its value comes from,
 * what changing it does, and a way back to the inherited value when it has
 * one of its own. `draft` is the unsaved edit: `{ value }`, `{ unset: true }`
 * to clear the source's own value, or `{ empty: true }` for an emptied field
 * with no value of its own to clear. `problem` says what is wrong with it.
 */
export function SettingField({ field, current, draft, problem, disabled, onDraft }) {
  const id = useId();
  const editable = !field.readOnly;
  const own = current?.origin === "source" || current?.origin === "device";
  // A three-way switch shows a value of the source's own as its position and
  // an inherited one in the label of its empty choice, which is what
  // clearing the own value goes back to.
  const inherited = !own && typeof current?.value === "boolean" ? current.value : undefined;
  const saved = isThreeWaySwitch(field)
    ? own && typeof current?.value === "boolean"
      ? current.value
      : ""
    : field.kind === "boolean"
      ? (current?.value ?? field.default) === true
      : field.kind === "secret"
        ? ""
        : settingText(current?.value ?? field.default);
  const shown = draft?.unset
    ? field.kind === "boolean" && !isThreeWaySwitch(field)
      ? field.default === true
      : ""
    : draft?.empty
      ? ""
      : draft
      ? draft.value
      : saved;
  const placeholder =
    field.kind === "secret" && current?.secretSet
      ? t("sources.settings.secretSet")
      : saved === ""
        ? settingPlaceholder(field)
        : draft?.empty
          ? settingText(current?.value ?? field.default) || settingPlaceholder(field)
          : (field.placeholder ?? "");

  function change(next) {
    // Typing the saved value back is no change. Emptying a field clears the
    // source's own value, so the broader one applies; with no own value
    // there is nothing to clear, and the input stays empty rather than
    // refilling with the inherited value mid-edit. A required field keeps the
    // empty value, which the gateway refuses with the reason.
    if (next === saved && !draft?.unset) onDraft(undefined);
    else if (next === "" && !field.required) onDraft(own ? { unset: true } : { empty: true });
    else onDraft({ value: next });
  }

  const origin = current?.origin ?? "default";
  const control = editable
    ? html`<${SettingInput}
        id=${id}
        field=${field}
        value=${shown}
        placeholder=${placeholder}
        disabled=${disabled}
        onValue=${change}
        emptyLabel=${inherited === undefined
          ? undefined
          : t("sources.settings.inheritedChoice", {
              value: inherited ? t("sources.settings.on") : t("sources.settings.off"),
            })}
      />`
    : html`<div id=${id} class="setting-row-readonly">${readOnlyText(field, current)}</div>`;
  // A default value says only what changing it does; any other value also
  // says where it comes from.
  const originText =
    draft?.unset || draft?.empty
      ? t("sources.settings.willInherit")
      : draft
        ? t("sources.settings.unsaved")
        : origin === "default"
          ? null
          : settingOriginText(origin);
  const status = html`<p class="setting-row-meta">
    ${originText && html`<span class=${`setting-row-origin${draft || own ? " is-own" : ""}`}>${originText}</span>`}
    <span class="setting-row-effect">${settingChangeText(field)}</span>
    ${editable &&
    (draft
      ? html`<button type="button" class="setting-row-action" disabled=${disabled} onClick=${() => onDraft(undefined)}>
          ${t("sources.settings.undo")}
        </button>`
      : own &&
        !field.required &&
        html`<button type="button" class="setting-row-action" disabled=${disabled} onClick=${() => onDraft({ unset: true })}>
          ${t("sources.settings.reset")}
        </button>`)}
  </p>`;
  return html`<${SettingRow}
    id=${id}
    field=${field}
    control=${control}
    status=${status}
    changed=${settingDraftChanges(draft)}
    error=${problem}
  />`;
}
