// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, LibraryRefusal, pathPart } from "../../library/api.js";
import { plainFailure } from "../../app/plain-failure.js";
import { Model } from "../../runtime/model.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { settingShape, sourceField } from "./fields.js";
import { deviceName, thisCollector } from "./identity.js";
import {
  deviceOf,
  draftAfter,
  isOwn,
  isThreeWay,
  settingProblem,
  settingsChanges,
  settingsGroups,
  shownValue,
  sourceSettings,
  type Draft,
  type Scope,
  type SettingsGroup,
  type SettingValue,
  type SourceSettings,
} from "./settings-editing.js";
import type { App } from "../../app/app.js";
import type { SettingField } from "../../library/descriptors.js";

const RETRY_MS = 5_000;

const saved = z.looseObject({
  settings: sourceSettings,
  resyncSuggested: z.array(z.string()).catch([]),
  resyncStarted: z.boolean().catch(false),
  resyncPending: z.boolean().catch(false),
  resyncRefused: z.looseObject({ message: z.string() }).nullish(),
});
const refusedFields = z.array(z.looseObject({ path: z.string(), message: z.string() }));

const ORIGINS: Readonly<Record<string, string>> = {
  default: "Default",
  source: "Set for this source",
  device: "Set here",
  type: "Inherited from all sources of this type",
  "all-sources": "Inherited from all sources",
  retention: "Inherited from how long your library keeps items",
};

interface Notice {
  readonly kind: "ready" | "failed" | "attention";
  readonly title: string;
  readonly message?: string;
}

/**
 * The settings of one source: those it declares, those Omnesis gives every source, and those each
 * computer keeps for itself. Edits wait for Save, and a save names the version it was made against.
 */
export class SettingsEditor extends Model {
  readonly #app: App;
  readonly #sourceId: string;
  readonly #canReadAgain: () => boolean;
  #settings: SourceSettings | undefined;
  #loadFailure: string | undefined;
  #loading = false;
  /** The library runs an Omnesis from before these settings, which asking again does not change. */
  #outdated = false;
  #drafts = new Map<Scope, Map<string, Draft>>();
  #refused = new Map<string, string>();
  #advanced = false;
  #saving = false;
  #notice: Notice | undefined;

  constructor(app: App, sourceId: string, canReadAgain: () => boolean) {
    super();
    this.#app = app;
    this.#sourceId = sourceId;
    this.#canReadAgain = canReadAgain;
    this.every(RETRY_MS, async () => {
      if (this.#incomplete) await this.load();
    });
  }

  /** Whether there is more to show once the library answers, or once a computer connects. */
  get #incomplete(): boolean {
    if (!this.#settings) return !this.#outdated;
    const { providerSettings, members } = this.#settings;
    return providerSettings === "unavailable" || members.some(({ online }) => !online);
  }

  get dirty(): boolean {
    return settingsChanges(this.#drafts).length > 0;
  }

  /** Reads the settings again, unless an edit is waiting to be saved. */
  async load(): Promise<void> {
    if (this.dirty || this.#saving) return;
    this.#loading = true;
    try {
      const settings = await this.#read();
      if (this.disposed || this.dirty || this.#saving) return;
      this.#settings = settings;
      this.#loadFailure = undefined;
      this.#outdated = false;
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      // Only a library that does not know the address refuses it without a reason of its own.
      this.#outdated =
        error instanceof LibraryRefusal && error.status === 404 && error.code === undefined;
      this.#loadFailure = plainFailure(error, "Something went wrong while reading them.");
    } finally {
      this.#loading = false;
    }
    this.changed();
  }

  render(): Children {
    const settings = this.#settings;
    if (!settings) {
      if (this.#outdated) {
        return ui.statusCard({
          name: "source-settings-outdated",
          kind: "off",
          title: "These settings can’t be changed here yet",
          message: "Update Omnesis on the computer that keeps your library first.",
        });
      }
      return this.#loadFailure
        ? ui.statusCard({
            name: "source-settings-omnesis-error",
            kind: "failed",
            title: "Omnesis couldn’t open these settings",
            message: `${this.#loadFailure} Omnesis keeps trying.`,
            actions: ui.button({
              name: "source-settings-omnesis-retry",
              title: "Try Again",
              style: "suggested",
              busy: this.#loading,
              onActivate: () => {
                void this.load();
                this.changed();
              },
            }),
          })
        : ui.skeleton({ shape: "rows", count: 3 });
    }
    const advanced = settings.fields.filter((field) => field.advanced);
    const edited = [...this.#drafts.values()].some((entries) =>
      advanced.some(({ name }) => entries.has(name)),
    );
    const showsAdvanced = this.#advanced || edited;
    const groups = settingsGroups(settings, (field) => showsAdvanced || !field.advanced);
    return [
      this.#hostNote(settings),
      (groups.length > 0 || advanced.length > 0) &&
        ui.card(
          { name: "source-settings-omnesis", padded: true },
          groups.map((group) => this.#group(group, settings)),
          advanced.length > 0 &&
            !edited &&
            ui.button({
              name: "source-settings-advanced",
              title: showsAdvanced
                ? "Hide Advanced Settings"
                : advanced.length === 1
                  ? "Show 1 Advanced Setting"
                  : `Show ${this.#app.formats.number(advanced.length)} Advanced Settings`,
              style: "link",
              onActivate: () => {
                this.#advanced = !this.#advanced;
                this.changed();
              },
            }),
          this.#saving || this.dirty ? this.#commands(settings) : undefined,
        ),
      // Where the owner just pressed Save, on however long a page.
      this.#notice &&
        ui.statusCard({
          name: "source-settings-omnesis-notice",
          kind: this.#notice.kind,
          title: this.#notice.title,
          message: this.#notice.message,
          reveal: true,
          onClose: () => this.#say(undefined),
        }),
    ];
  }

  /** What saves, while there is something to save. */
  #commands(settings: SourceSettings): UiNode {
    const labels = this.#readAgainLabels(settings);
    const offersReadAgain = labels.length > 0 && this.#canReadAgain();
    const invalid = this.#invalid(settings);
    return ui.stack(
      { gap: "normal", name: "source-settings-omnesis-banner" },
      offersReadAgain &&
        ui.text({
          tone: "secondary",
          text: `${labels.join(", ")}: items already in your library keep the old value until Omnesis reads the source again. Nothing is deleted.`,
        }),
      ui.stack(
        { direction: "horizontal", gap: "normal", justify: "fill" },
        ui.button({
          name: "source-settings-omnesis-discard",
          title: "Discard Changes",
          disabled: this.#saving,
          onActivate: () => {
            this.#drafts.clear();
            this.#refused.clear();
            this.#say(undefined);
          },
        }),
        ui.stack(
          { direction: "horizontal", gap: "normal" },
          offersReadAgain &&
            ui.button({
              name: "source-settings-omnesis-save-resync",
              title: "Save and Read Again",
              disabled: this.#saving || invalid,
              onActivate: () => void this.#save(true),
            }),
          ui.button({
            name: "source-settings-omnesis-save",
            title: "Save",
            style: "suggested",
            busy: this.#saving,
            disabled: this.#saving || invalid,
            onActivate: () => void this.#save(false),
          }),
        ),
      ),
    );
  }

  #hostNote(settings: SourceSettings): UiNode | false {
    const note =
      settings.providerSettings === "legacy"
        ? "The computer that collects it runs an older Omnesis, so only some settings show. Update it to see them all."
        : settings.providerSettings === "unavailable"
          ? "No computer that collects it is connected. Its own settings can change once one connects."
          : undefined;
    return (
      note !== undefined &&
      ui.text({ name: "source-settings-omnesis-note", tone: "secondary", text: note })
    );
  }

  #group(group: SettingsGroup, settings: SourceSettings): UiNode {
    const deviceId = deviceOf(group.scope);
    const member = settings.members.find((row) => row.deviceId === deviceId);
    const { title, about } =
      group.owner === "device"
        ? {
            title: `On ${deviceId === thisCollector(this.#app) ? this.#app.words.thisComputer : (member?.name ?? deviceName(this.#app, deviceId!))}${member?.online === false ? " (offline)" : ""}`,
            about:
              settings.members.length > 1
                ? "Each computer that collects this source keeps its own."
                : undefined,
          }
        : group.owner === "source"
          ? { title: "What to collect", about: undefined }
          : {
              title: "Omnesis settings",
              about: "Every source has these. A value set here applies to this source only.",
            };
    return ui.group(
      { key: `${group.scope}-${group.owner}`, title },
      about !== undefined && ui.text({ style: "caption", tone: "secondary", text: about }),
      group.fields.flatMap((field) => this.#field(group, field, deviceId)),
    );
  }

  #field(group: SettingsGroup, field: SettingField, deviceId: string | undefined): UiNode[] {
    const current = group.values[field.name];
    const draft = this.#drafts.get(group.scope)?.get(field.name);
    const key = `${field.name}${deviceId === undefined ? "" : `-${deviceId}`}`;
    const name = `source-setting-${key}`;
    if (field.readOnly) {
      return [
        ui.row({
          name,
          title: field.label,
          subtitle: [field.help, readOnlyReason(field)].filter(Boolean).join(" ") || undefined,
          value: readOnlyText(current),
        }),
      ];
    }
    const own = isOwn(current);
    const value = shownValue(field, current, draft);
    const problem =
      this.#refused.get(`${group.scope} ${field.name}`) ??
      (draft?.kind === "set" ? settingProblem(field, value) : undefined);
    const bytes = this.#size(field, value);
    const origin = draft
      ? draft.kind === "set"
        ? "Changed, not saved yet"
        : "Will use the inherited value"
      : ORIGINS[current?.origin ?? "default"];
    const standing = [origin, effect(field)].filter(Boolean).join(" · ");
    const node = sourceField(this.#app, {
      name,
      field: {
        ...settingShape(field),
        required: field.required ? true : null,
        placeholder: placeholder(field, current),
        help: [[field.help, bytes].filter(Boolean).join(" · "), standing]
          .filter(Boolean)
          .join("\n"),
      },
      value,
      error: problem,
      disabled: this.#saving,
      unset: isThreeWay(field) ? inheritedLabel(current) : undefined,
      local: deviceId !== undefined && deviceId === thisCollector(this.#app),
      onChange: (next) => this.#edit(group.scope, field, current, next),
    });
    // The field keeps its place while the owner types in it, with and without a way back.
    return [
      ui.stack(
        { key: `${name}-own`, gap: "none" },
        node,
        (draft !== undefined || (own && !field.required)) &&
          ui.stack(
            { direction: "horizontal" },
            ui.button({
              name: draft ? `source-setting-undo-${key}` : `source-setting-reset-${key}`,
              title: draft ? "Undo" : "Use Inherited Value",
              tooltip: draft
                ? `Undo the change to “${field.label}”`
                : `Use the inherited value for “${field.label}”`,
              style: "link",
              disabled: this.#saving,
              onActivate: () =>
                this.#draft(group.scope, field.name, draft ? undefined : { kind: "inherit" }),
            }),
          ),
      ),
    ];
  }

  #size(field: SettingField, value: string | boolean): string | undefined {
    if (field.kind !== "number" || field.unit !== "bytes") return undefined;
    const amount = Number(value === "" ? field.default : value);
    return Number.isFinite(amount) && amount > 0 ? this.#app.formats.bytes(amount) : undefined;
  }

  #edit(
    scope: Scope,
    field: SettingField,
    current: SettingValue | undefined,
    value: string | boolean,
  ): void {
    this.#draft(scope, field.name, draftAfter(field, current, value));
  }

  #draft(scope: Scope, name: string, draft: Draft | undefined): void {
    const entries = this.#drafts.get(scope) ?? new Map<string, Draft>();
    if (draft) entries.set(name, draft);
    else entries.delete(name);
    if (entries.size > 0) this.#drafts.set(scope, entries);
    else this.#drafts.delete(scope);
    this.#refused.delete(`${scope} ${name}`);
    this.#notice = undefined;
    this.changed();
  }

  #invalid(settings: SourceSettings): boolean {
    return [...this.#drafts.values()].some((entries) =>
      [...entries].some(([name, draft]) => {
        const field = settings.fields.find((entry) => entry.name === name);
        return (
          field !== undefined &&
          draft.kind === "set" &&
          settingProblem(field, draft.value) !== undefined
        );
      }),
    );
  }

  #readAgainLabels(settings: SourceSettings): string[] {
    const changed = new Set(
      [...this.#drafts.values()].flatMap((entries) =>
        [...entries].flatMap(([name, { kind }]) => (kind === "empty" ? [] : [name])),
      ),
    );
    return settings.fields.flatMap(({ name, label, change }) =>
      change === "resync" && changed.has(name) ? [label] : [],
    );
  }

  #say(notice: Notice | undefined): void {
    this.#notice = notice;
    if (!this.disposed) this.changed();
  }

  #read(): Promise<SourceSettings> {
    return this.#app.library.api.json("GET", this.#path, sourceSettings);
  }

  get #path(): string {
    return `/admin/sources/${pathPart(this.#sourceId)}/settings`;
  }

  async #save(readAgain: boolean): Promise<void> {
    let settings = this.#settings;
    if (this.#saving || !settings) return;
    this.#saving = true;
    this.#refused.clear();
    this.#say(undefined);
    const { api } = this.#app.library;
    const changes = settingsChanges(this.#drafts);
    const suggested = new Set<string>();
    let started = false;
    let pending = false;
    let refusal: string | undefined;
    let scope: Scope | undefined;
    try {
      for (const { scope: next, change } of changes) {
        scope = next;
        const answer: z.infer<typeof saved> = await api.json("PATCH", this.#path, saved, {
          body: {
            revision: settings.revision,
            ...change,
            ...(readAgain && changes.length === 1 ? { resync: true } : {}),
          },
        });
        if (this.disposed) return;
        // What is saved leaves the drafts, so a refusal further on keeps only the rest.
        this.#settings = settings = answer.settings;
        this.#drafts.delete(next);
        for (const name of answer.resyncSuggested) suggested.add(name);
        started ||= answer.resyncStarted;
        pending ||= answer.resyncPending;
        refusal ??= answer.resyncRefused?.message;
      }
      if (readAgain && changes.length > 1) {
        // Asked for last and for no device, so every copy the changes reach is read again.
        const answer: z.infer<typeof saved> | undefined = await api
          .json("PATCH", this.#path, saved, { body: { resync: true } })
          .catch((error: unknown) => {
            if (isAbort(error)) throw error;
            refusal = plainFailure(error, "Choose Read Everything Again to try once more.");
            return undefined;
          });
        if (this.disposed) return;
        started ||= answer?.resyncStarted === true;
        pending ||= answer?.resyncPending === true;
        refusal ??= answer?.resyncRefused?.message;
      }
      this.#drafts.clear();
      this.#say(this.#outcome({ started, pending, refusal, suggested }));
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      await this.#refuse(error, scope);
    } finally {
      this.#saving = false;
      if (!this.disposed) this.changed();
    }
  }

  #outcome(answer: {
    started: boolean;
    pending: boolean;
    refusal: string | undefined;
    suggested: ReadonlySet<string>;
  }): Notice {
    if (answer.refusal !== undefined) {
      return {
        kind: "attention",
        title: "Saved, but the source was not read again",
        message: plainFailure(
          new LibraryRefusal(409, undefined, answer.refusal, undefined),
          "Choose Read Everything Again to try once more.",
        ),
      };
    }
    if (answer.started)
      return { kind: "ready", title: "Saved. Omnesis is reading the source again." };
    if (answer.pending) {
      return {
        kind: "ready",
        title: "Saved. Omnesis reads the source again when a computer that collects it connects.",
      };
    }
    const names = this.#settings!.fields.flatMap(({ name, label }) =>
      answer.suggested.has(name) ? [label] : [],
    );
    return names.length === 0
      ? { kind: "ready", title: "Saved" }
      : { kind: "ready", title: "Saved", message: `${names.join(", ")}: applies to new items.` };
  }

  async #refuse(error: unknown, scope: Scope | undefined): Promise<void> {
    if (error instanceof LibraryRefusal && error.code === "SETTINGS_CHANGED") {
      this.#settings = await this.#read().catch(() => this.#settings);
      this.#say({
        kind: "failed",
        title: "These settings changed since you opened them",
        message: "The current values show below, with your changes. Check them, then save again.",
      });
      return;
    }
    const detail =
      error instanceof LibraryRefusal
        ? refusedFields.safeParse((error.body as { detail?: unknown } | undefined)?.detail).data
        : undefined;
    for (const { path, message } of detail ?? []) this.#refused.set(`${scope} ${path}`, message);
    this.#say({
      kind: "failed",
      title: "Your changes are not saved yet",
      message: detail?.length
        ? "Check the marked settings, then save again."
        : plainFailure(
            error,
            "Check that the computer collecting this source is on, then save again.",
          ),
    });
  }
}

function effect(field: SettingField): string | undefined {
  switch (field.change) {
    case "next-sync":
      return "Applies the next time Omnesis collects.";
    case "resync":
      return "Applies to new items.";
    default:
      return undefined;
  }
}

function readOnlyReason(field: SettingField): string {
  switch (field.readOnly) {
    case "fixed":
      return "Part of what this source is. To use another value, add another source.";
    case "unknown-kind":
      return "Update Omnesis on the computer that keeps your library to change it.";
    default:
      return "Connect a computer that collects this source to change it.";
  }
}

function readOnlyText(current: SettingValue | undefined): string {
  if (current?.secretSet != null) return current.secretSet ? "Stored" : "Not set";
  const value = current?.value;
  if (value === true) return "On";
  if (value === false) return "Off";
  if (Array.isArray(value)) return value.join(", ") || "Not set";
  return value === undefined || value === null || value === "" || typeof value === "object"
    ? "Not set"
    : String(value as string | number);
}

const inheritedLabel = (current: SettingValue | undefined): string =>
  !isOwn(current) && typeof current?.value === "boolean"
    ? `Inherited (${current.value ? "On" : "Off"})`
    : "Source default";

function placeholder(field: SettingField, current: SettingValue | undefined): string | undefined {
  if (field.kind === "secret" && current?.secretSet) return "Stored. Type to replace it.";
  return field.placeholder ?? (field.default == null ? undefined : String(field.default as string));
}
