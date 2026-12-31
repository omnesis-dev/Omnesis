// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { settingField, type SettingField } from "../../library/descriptors.js";

const settingValue = z.looseObject({
  value: z.unknown().optional(),
  origin: z.string().catch("default"),
  secretSet: z.boolean().nullish(),
});
export type SettingValue = z.infer<typeof settingValue>;
const values = z.record(z.string(), settingValue).catch({});

/** Every setting of one source with the values in effect and what each device keeps for itself. */
export const sourceSettings = z.looseObject({
  sourceId: z.string(),
  revision: z.string(),
  providerSettings: z.string().catch("declared"),
  fields: z.array(settingField),
  shared: values,
  members: z
    .array(z.looseObject({ deviceId: z.string(), name: z.string(), online: z.boolean(), values }))
    .catch([]),
});
export type SourceSettings = z.infer<typeof sourceSettings>;

/** The device whose own value is meant, or the value every device shares. */
export type Scope = "shared" | `device:${string}`;
export const deviceOf = (scope: Scope): string | undefined =>
  scope === "shared" ? undefined : scope.slice("device:".length);

/**
 * An unsaved edit. `inherit` clears the source's own value so the broader one applies; `empty`
 * keeps a field blank that had no own value to clear, and changes nothing.
 */
export type Draft =
  | { readonly kind: "set"; readonly value: string | boolean }
  | { readonly kind: "inherit" }
  | { readonly kind: "empty" };

export type Drafts = ReadonlyMap<Scope, ReadonlyMap<string, Draft>>;

export interface SettingsGroup {
  readonly scope: Scope;
  readonly owner: "source" | "omnesis" | "device";
  readonly fields: readonly SettingField[];
  readonly values: Readonly<Record<string, SettingValue>>;
}

const isMember = (field: SettingField): boolean => field.scope === "member";

export function settingsGroups(
  settings: SourceSettings,
  shows: (field: SettingField) => boolean,
): SettingsGroup[] {
  const fields = settings.fields.filter(shows);
  const shared = fields.filter((field) => !isMember(field));
  const own = fields.filter(isMember);
  return [
    {
      scope: "shared" as const,
      owner: "source" as const,
      fields: shared.filter(({ owner }) => owner !== "omnesis"),
      values: settings.shared,
    },
    ...settings.members.map((member) => ({
      scope: `device:${member.deviceId}` as const,
      owner: "device" as const,
      fields: own,
      values: member.values,
    })),
    {
      scope: "shared" as const,
      owner: "omnesis" as const,
      fields: shared.filter(({ owner }) => owner === "omnesis"),
      values: settings.shared,
    },
  ].filter((group) => group.fields.length > 0);
}

/** On, off, or left to the source, for a switch that declares no default. */
export const isThreeWay = (field: SettingField): boolean =>
  field.kind === "boolean" && field.default == null;

export const isOwn = (current: SettingValue | undefined): boolean =>
  current?.origin === "source" || current?.origin === "device";

export function settingText(value: unknown): string {
  if (value === undefined || value === null || typeof value === "object") {
    return Array.isArray(value) ? value.map(settingText).join("\n") : "";
  }
  return String(value as string | number | boolean);
}

export function savedValue(
  field: SettingField,
  current: SettingValue | undefined,
): string | boolean {
  if (isThreeWay(field)) {
    return isOwn(current) && typeof current?.value === "boolean" ? current.value : "";
  }
  if (field.kind === "boolean") return (current?.value ?? field.default) === true;
  if (field.kind === "secret") return "";
  return settingText(current?.value ?? field.default);
}

export function shownValue(
  field: SettingField,
  current: SettingValue | undefined,
  draft: Draft | undefined,
): string | boolean {
  if (draft?.kind === "set") return draft.value;
  if (draft && field.kind === "boolean" && !isThreeWay(field)) return field.default === true;
  return draft ? "" : savedValue(field, current);
}

/** The draft after an edit, or none when the edit returns to what is saved. */
export function draftAfter(
  field: SettingField,
  current: SettingValue | undefined,
  value: string | boolean,
): Draft | undefined {
  if (value === savedValue(field, current)) return undefined;
  if (value === "" && field.required !== true) {
    return { kind: isOwn(current) ? "inherit" : "empty" };
  }
  return { kind: "set", value };
}

/** A field's label as it reads inside a sentence: "User name" is "user name", "API key" stays. */
export const fieldInSentence = (label: string): string =>
  /^.\p{Ll}/u.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label;

/** What a declaration says is wrong with a value. Folders are checked where they are, on saving. */
export function settingProblem(field: SettingField, value: string | boolean): string | undefined {
  if (typeof value === "boolean") return undefined;
  const text = value.trim();
  const { label } = field;
  if (text === "") return field.required ? `Enter the ${fieldInSentence(label)}.` : undefined;
  if (field.kind === "number") {
    const number = Number(text);
    if (!Number.isFinite(number)) return `${label} must be a number.`;
    if (field.integer && !Number.isInteger(number)) return `${label} must be a whole number.`;
    if (field.min != null && number < field.min) return `${label} must be at least ${field.min}.`;
    if (field.max != null && number > field.max) return `${label} must be at most ${field.max}.`;
  }
  if (field.maxLength != null && text.length > field.maxLength) {
    return `${label} must be at most ${field.maxLength} characters.`;
  }
  if (field.kind === "select" && !field.options?.some((option) => option.value === text)) {
    return `Choose one of the options for ${fieldInSentence(label)}.`;
  }
  return field.kind === "list" || matches(field.pattern, text)
    ? undefined
    : (field.patternHint ?? `Check ${fieldInSentence(label)}.`);
}

/** A pattern this runtime cannot read is left to the library, which checks every value too. */
export function matches(pattern: string | null | undefined, text: string): boolean {
  if (!pattern) return true;
  try {
    return new RegExp(pattern).test(text);
  } catch {
    return true;
  }
}

export interface SettingsChange {
  readonly deviceId?: string;
  readonly set?: Readonly<Record<string, string | boolean>>;
  readonly unset?: readonly string[];
}

/** One request for each scope: shared values first, because a device's own are read against them. */
export function settingsChanges(drafts: Drafts): { scope: Scope; change: SettingsChange }[] {
  return [...drafts]
    .toSorted(([a], [b]) => Number(a !== "shared") - Number(b !== "shared"))
    .flatMap(([scope, entries]) => {
      const set: Record<string, string | boolean> = {};
      const unset: string[] = [];
      for (const [name, draft] of entries) {
        if (draft.kind === "set") set[name] = draft.value;
        else if (draft.kind === "inherit") unset.push(name);
      }
      const deviceId = deviceOf(scope);
      if (Object.keys(set).length === 0 && unset.length === 0) return [];
      return [
        {
          scope,
          change: {
            ...(deviceId === undefined ? {} : { deviceId }),
            ...(Object.keys(set).length > 0 ? { set } : {}),
            ...(unset.length > 0 ? { unset } : {}),
          },
        },
      ];
    });
}
