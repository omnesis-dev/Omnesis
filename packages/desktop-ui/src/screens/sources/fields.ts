// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";
import type { SettingField, SourceParam } from "../../library/descriptors.js";

export interface FieldShape {
  readonly kind: string;
  readonly label: string;
  readonly help?: string | null | undefined;
  readonly placeholder?: string | null | undefined;
  readonly required?: boolean | null | undefined;
  readonly options?: readonly { value: string; label: string }[] | null | undefined;
  readonly mustExist?: string | null | undefined;
  /** What each entry of a list is. */
  readonly entry?: string | undefined;
}

export interface FieldOptions {
  readonly name: string;
  readonly field: FieldShape;
  readonly value: string | boolean;
  readonly error?: string | undefined;
  readonly disabled?: boolean;
  /** What the choice of leaving a setting alone is called. */
  readonly unset?: string | undefined;
  /** The path is on this computer, so its folders can be chosen here. */
  readonly local?: boolean;
  readonly onChange: (value: string | boolean) => void;
  readonly onSubmit?: () => void;
}

export const paramShape = (param: SourceParam, list?: SettingField): FieldShape => ({
  ...param,
  ...(list ? settingShape({ ...list, ...param, kind: "list" }) : { kind: param.type }),
});
export const settingShape = (field: SettingField): FieldShape => ({
  ...field,
  mustExist: field.of?.mustExist ?? field.mustExist,
  entry: field.of?.kind,
});

const isPath = ({ kind, entry }: FieldShape): boolean => kind === "path" || entry === "path";

/** An example folder, written the way this computer writes it when it is the one that reads it. */
function example(app: App, { field, local }: FieldOptions): string | undefined {
  const text = field.placeholder ?? undefined;
  const windows = local === true && app.hello.platform === "windows";
  return windows && isPath(field) && text?.startsWith("~/") ? text.replaceAll("/", "\\") : text;
}

/** One field of any form a source declares: its settings, its sign-in questions, its import. */
export function sourceField(app: App, options: FieldOptions): UiNode {
  const { name, field, value, onChange } = options;
  const { kind, label } = field;
  const disabled = options.disabled ? { disabled: true } : {};
  const help = field.help ?? undefined;
  const note = [help, options.error].filter(Boolean).join(" ") || undefined;
  if (kind === "boolean" && options.unset === undefined) {
    return ui.switchRow({
      name,
      title: label,
      subtitle: note,
      value: value === true || value === "true",
      ...disabled,
      onChange,
    });
  }
  if (kind === "boolean" || kind === "select") {
    const choices =
      kind === "boolean"
        ? [
            { value: "true", title: "On" },
            { value: "false", title: "Off" },
          ]
        : (field.options ?? []).map((option) => ({ value: option.value, title: option.label }));
    const unset = options.unset ?? (field.required ? undefined : "Not set");
    return ui.selectRow({
      name,
      title: label,
      subtitle: note,
      value: String(value),
      placeholder: "Choose…",
      options: unset === undefined ? choices : [{ value: "", title: unset }, ...choices],
      ...disabled,
      onChange: (chosen) => onChange(kind === "boolean" && chosen ? chosen === "true" : chosen),
    });
  }
  const list = kind === "list";
  return ui.textRow({
    name,
    label: field.required === false ? `${label} (optional)` : label,
    value: String(value),
    placeholder: example(app, options),
    help: list ? (help ?? "One for each line.") : help,
    error: options.error,
    input: list
      ? "multiline"
      : kind === "secret"
        ? "secret"
        : kind === "number"
          ? "number"
          : "text",
    ...disabled,
    onChange,
    onSubmit: list ? undefined : options.onSubmit,
    trailing:
      options.local === true &&
      isPath(field) &&
      ui.button({
        name: `${name}-browse`,
        title: "Choose…",
        symbol: "folder",
        ...disabled,
        onActivate: () => app.run(browse(app, options)),
      }),
  });
}

async function browse(app: App, { field, value, onChange }: FieldOptions): Promise<void> {
  const list = field.kind === "list";
  const title = `Choose ${field.label.toLowerCase()}`;
  const chosen =
    field.mustExist === "file"
      ? await app.call("pickFiles", { title, ...(list ? { multiple: true } : {}) })
      : await app.call("pickFolder", { title });
  if (chosen.length === 0) return;
  if (!list) return onChange(chosen[0]!);
  const lines = String(value)
    .split("\n")
    .filter((line) => line.trim() !== "");
  onChange([...new Set([...lines, ...chosen])].join("\n"));
}
