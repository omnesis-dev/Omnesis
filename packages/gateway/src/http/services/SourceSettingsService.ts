// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One source's settings, read and changed through one contract.
 *
 * A source's settings have two owners — Omnesis gives every source a sync
 * interval, an age limit, attachment and preview switches; the source
 * declares its own — and live in two places: values shared by every device
 * hosting the source sit in its block of the configuration file, and values
 * that describe one device's machine sit in that device's membership. This
 * service puts both behind one view and one edit, so a portal, a command line
 * and a phone show the same list, say the same thing about what a change
 * does, and refuse the same edits.
 *
 * It adds no storage. Every value is written where it always was, through the
 * paths that already deliver it to collectors — the configuration file for
 * shared values, the member configuration for local ones — so a collector of
 * any version receives an edit exactly as it would have received the same
 * edit made by hand. What it adds is the declaration: what each setting is,
 * who owns it, and what changing it does.
 */

import { createHash } from "node:crypto";
import { createLogger } from "@omnesis/core";
import {
  descriptorSettingSpecs,
  frameworkSettingsFor,
  isKnownSettingKind,
  schemaFromSettingSpecs,
  settingValueToText,
  type ConfigSchema,
  type ProviderSettingsState,
  type SerializedDescriptor,
  type SettingOrigin,
  type SettingSpec,
  type SettingValue,
  type SourceSettingField,
  type SourceSettingsMember,
  type SourceSettingsChange,
  type SourceSettingsChangeResult,
  type SourceSettingsView,
} from "@omnesis/source-sdk";
import { sourceTypeOf, type DeviceId, type SourceId } from "@omnesis/types";
import {
  getSource,
  getSourceForMember,
  getSourceMemberConfigOverride,
  listSourceMembers,
  type SourceRecord,
} from "../../data/repositories/SourceRepository.js";
import { getDevice } from "../../data/repositories/DeviceRepository.js";
import { gatewayHostedDescriptors } from "../../internal-source-descriptors.js";
import { BadGatewayError, HttpError, NotFoundError, ValidationError } from "../errors.js";
import type { DeviceWsServer } from "../../ws.js";
import type { ConfigStore } from "../../config-store.js";
import type { Db } from "../../data/types.js";
import type { OmnesisConfig } from "@omnesis/config";
import type { CollectorDescriptorCache } from "./CollectorDescriptorCache.js";
import type { SourceService } from "./SourceService.js";

const log = createLogger("gateway:http").child("source-settings");

export interface SourceSettingsServiceDeps {
  db: Db;
  configStore: Pick<ConfigStore, "get" | "update" | "settled">;
  sourceService: Pick<SourceService, "updateMemberConfig" | "resync">;
  collectorDescriptors: Pick<CollectorDescriptorCache, "descriptorsFor">;
  wsServer?: Pick<DeviceWsServer, "isConnected" | "sendCommand">;
}

interface Resolved {
  source: SourceRecord;
  descriptor: SerializedDescriptor | null;
  providerSettings: ProviderSettingsState;
  fields: SourceSettingField[];
  byName: Map<string, SourceSettingField>;
}

const VALIDATE_TIMEOUT_MS = 10_000;

export class SourceSettingsService {
  /** The change in progress per source; the next one waits for it. */
  private readonly changing = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: SourceSettingsServiceDeps) {}

  async read(sourceId: string): Promise<SourceSettingsView> {
    return this.view(await this.resolve(sourceId));
  }

  /**
   * Change some of a source's settings. Changes to one source run one at a
   * time, so the revision a change is checked against still holds when it is
   * written, however long a device takes to check a value.
   */
  async change(
    sourceId: string,
    change: SourceSettingsChange,
  ): Promise<SourceSettingsChangeResult> {
    const previous = this.changing.get(sourceId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.applyChange(sourceId, change));
    this.changing.set(sourceId, run);
    try {
      return await run;
    } finally {
      if (this.changing.get(sourceId) === run) this.changing.delete(sourceId);
    }
  }

  private async applyChange(
    sourceId: string,
    change: SourceSettingsChange,
  ): Promise<SourceSettingsChangeResult> {
    const resolved = await this.resolve(sourceId);
    const { source, byName } = resolved;
    for (const name of change.unset ?? []) {
      if (change.set && name in change.set) {
        throw new HttpError(400, "SETTING_SET_AND_UNSET", `${name} is both set and unset`);
      }
    }
    // An emptied field clears the source's own value, so the broader one
    // applies again. Parsed as a value, blank text would read as "not given"
    // and save nothing, or save the default as if the owner had chosen it.
    const set: Record<string, unknown> = {};
    const unset = [...(change.unset ?? [])];
    for (const [name, value] of Object.entries(change.set ?? {})) {
      if (value === null || (typeof value === "string" && value.trim() === "")) unset.push(name);
      else set[name] = value;
    }
    const touched = [...Object.keys(set), ...unset];
    if (touched.length === 0 && !change.resync) {
      throw new HttpError(400, "NO_SETTINGS_CHANGE", "name at least one setting to set or unset");
    }

    // Every named setting must be one this source has and one that can change.
    for (const name of touched) {
      const field = byName.get(name);
      if (!field) {
        throw new HttpError(
          400,
          "UNKNOWN_SETTING",
          resolved.providerSettings === "unavailable"
            ? `${name} cannot be checked while no device hosting ${source.id} is connected`
            : `${source.id} has no setting named ${name}`,
          { setting: name },
        );
      }
      if (field.readOnly === "fixed") {
        throw new HttpError(
          409,
          "SETTING_FIXED",
          `${field.label} is part of what this source is and cannot be changed. Add a new source to use a different value.`,
          { setting: name },
        );
      }
      if (field.readOnly === "unavailable") {
        throw new HttpError(
          409,
          "SOURCE_SETTINGS_UNAVAILABLE",
          `${name} cannot be checked while no device hosting ${source.id} is connected`,
          { setting: name },
        );
      }
      if (field.readOnly === "unknown-kind") {
        throw new HttpError(
          409,
          "SETTING_NOT_EDITABLE",
          `${field.label} needs a newer gateway to be changed`,
          { setting: name },
        );
      }
    }

    const memberNames = touched.filter((name) => byName.get(name)!.scope === "member");
    // One request changes one scope: the source's shared settings or one
    // device's own. Both together could save one and refuse the other.
    if (memberNames.length > 0 && memberNames.length < touched.length) {
      throw new HttpError(
        400,
        "SETTINGS_SCOPES_MIXED",
        `${memberNames.join(", ")} ${memberNames.length === 1 ? "is a device's own setting" : "are a device's own settings"}; change ${memberNames.length === 1 ? "it" : "them"} in a request of ${memberNames.length === 1 ? "its" : "their"} own`,
      );
    }
    if (change.deviceId !== undefined && touched.length > 0 && memberNames.length === 0) {
      throw new HttpError(
        400,
        "DEVICE_NOT_APPLICABLE",
        "these settings are shared by every device hosting the source; leave out the device",
      );
    }
    const target = memberNames.length > 0 ? this.targetMember(source, change.deviceId) : null;

    const config = this.deps.configStore.get();
    if (change.revision !== undefined && change.revision !== this.revisionOf(config, source)) {
      throw new HttpError(
        409,
        "SETTINGS_CHANGED",
        "These settings changed since they were read. Read them again and reapply the change.",
        { settings: this.view(resolved) },
      );
    }

    const { text, typed } = this.checkValues(resolved, config, set, unset, target);
    await this.hostCheck(resolved, text, target);

    const sharedNames = touched.filter((name) => byName.get(name)!.scope !== "member");
    if (sharedNames.length > 0) {
      await this.writeShared(resolved, typed, unset, text, change.revision);
    }
    if (target && memberNames.length > 0) {
      await this.writeMember(source, target, memberNames, text);
    }

    const resyncSuggested = touched.filter((name) => byName.get(name)!.change === "resync");
    let resyncStarted = false;
    if (change.resync) {
      // Read again with the new values: the change reaches the collectors
      // through the configuration's listeners, so they run first. A change
      // to one device's own settings reads that device's copy again.
      await this.deps.configStore.settled();
      const dispatch = await this.deps.sourceService.resync(
        source.id,
        sharedNames.length === 0 && target ? target : undefined,
        "in-place",
      );
      resyncStarted = dispatch.deviceIds.length + dispatch.restarting.length > 0;
    }
    if (touched.length > 0) {
      log.info(
        `Settings of ${source.id} changed: ${touched.join(", ")}${resyncStarted ? " (resync in place started)" : ""}`,
      );
    }
    return {
      settings: this.view(await this.resolve(sourceId)),
      resyncSuggested: resyncStarted ? [] : resyncSuggested,
      resyncStarted,
    };
  }

  // ── Resolution ────────────────────────────────────────────────────────────

  private async resolve(rawId: string): Promise<Resolved> {
    const source = getSource(this.deps.db, rawId as SourceId);
    if (!source) throw new NotFoundError(`source ${rawId} not found`);
    const descriptor = await this.descriptorFor(source);
    const framework = frameworkSettingsFor(
      descriptor ?? { pushBased: false, documentPreviews: false },
    ).map((spec): SourceSettingField => ({ ...spec, owner: "omnesis" }));
    const { providerSettings, provider } = descriptor
      ? this.declaredSettings(descriptor)
      : {
          providerSettings: "unavailable" as const,
          // Nothing connected can describe the source, but what is stored for
          // it is still worth showing: as text, under its own name, until a
          // device that hosts it connects.
          provider: this.storedSettingNames(source).map(({ name, scope }): SourceSettingField => ({
            name,
            label: name,
            kind: "string",
            ...(scope === "member" ? { scope } : {}),
            owner: "source",
            readOnly: "unavailable",
          })),
        };
    // A source's own setting with the same name as a framework one would be
    // stored somewhere else entirely; the source's declaration wins the name.
    const providerNames = new Set(provider.map((field) => field.name));
    const fields = [...provider, ...framework.filter((field) => !providerNames.has(field.name))];
    return {
      source,
      descriptor,
      providerSettings,
      fields,
      byName: new Map(fields.map((field) => [field.name, field])),
    };
  }

  /** The settings a descriptor declares, marked read-only where they cannot be changed here. */
  private declaredSettings(descriptor: SerializedDescriptor): {
    providerSettings: ProviderSettingsState;
    provider: SourceSettingField[];
  } {
    const { specs, declared } = descriptorSettingSpecs(descriptor);
    return {
      providerSettings: declared ? "declared" : "legacy",
      provider: specs.map((spec): SourceSettingField => ({
        ...spec,
        owner: "source",
        ...(spec.change === "fixed"
          ? { readOnly: "fixed" as const }
          : !isKnownSettingKind(spec)
            ? { readOnly: "unknown-kind" as const }
            : {}),
      })),
    };
  }

  /**
   * The source's descriptor, from the device best placed to describe it.
   *
   * The owner first, then any other member that is connected. A collector
   * that declares its settings says strictly more than one that predates the
   * contract, so a declaring member wins over an earlier one that does not.
   */
  private async descriptorFor(source: SourceRecord): Promise<SerializedDescriptor | null> {
    const hosted = gatewayHostedDescriptors().find((d) => d.id === source.type);
    if (hosted) return hosted;
    const ws = this.deps.wsServer;
    if (!ws) return null;
    const members = listSourceMembers(this.deps.db, source.id).map((m) => m.deviceId);
    const candidates = [source.deviceId, ...members.filter((id) => id !== source.deviceId)];
    let fallback: SerializedDescriptor | null = null;
    for (const deviceId of candidates) {
      if (!ws.isConnected(deviceId)) continue;
      const descriptors = await this.deps.collectorDescriptors.descriptorsFor(deviceId);
      const found = descriptors?.find((d) => d.id === source.type) as
        SerializedDescriptor | undefined;
      if (!found) continue;
      if (Array.isArray(found.settings)) return found;
      fallback ??= found;
    }
    return fallback;
  }

  private storedSettingNames(
    source: SourceRecord,
  ): Array<{ name: string; scope: "source" | "member" }> {
    const shared = Object.keys(this.sharedParams(this.deps.configStore.get(), source).values);
    const member = new Set<string>();
    for (const { deviceId } of listSourceMembers(this.deps.db, source.id)) {
      const override = getSourceMemberConfigOverride(this.deps.db, source.id, deviceId);
      for (const name of Object.keys(paramsOf(override))) member.add(name);
    }
    return [
      ...shared
        .filter((name) => !member.has(name))
        .map((name) => ({ name, scope: "source" as const })),
      ...[...member].map((name) => ({ name, scope: "member" as const })),
    ];
  }

  private targetMember(source: SourceRecord, requested: string | undefined): DeviceId {
    const members = listSourceMembers(this.deps.db, source.id).map((m) => m.deviceId);
    if (requested !== undefined) {
      if (!members.includes(requested as DeviceId)) {
        throw new HttpError(
          409,
          "DEVICE_NOT_MEMBER",
          `device ${requested} does not host ${source.id}`,
        );
      }
      return requested as DeviceId;
    }
    if (members.length === 1) return members[0]!;
    throw new HttpError(
      400,
      "DEVICE_REQUIRED",
      `${source.id} is hosted by ${members.length} devices; name the one whose settings to change`,
      { devices: members },
    );
  }

  // ── The view ──────────────────────────────────────────────────────────────

  private view(resolved: Resolved): SourceSettingsView {
    const { source, fields } = resolved;
    const config = this.deps.configStore.get();
    const shared: Record<string, SettingValue> = {};
    const own = config.sources?.[source.id] as Record<string, unknown> | undefined;
    const type = sourceTypeOf(source.id);
    const typeBlock =
      type !== source.id
        ? (config.sources?.[type] as Record<string, unknown> | undefined)
        : undefined;
    const all = config.sources?.default as Record<string, unknown> | undefined;
    const sharedParams = this.sharedParams(config, source);

    for (const field of fields) {
      if (field.scope === "member") continue;
      if (field.owner === "omnesis") {
        const [value, origin] =
          own?.[field.name] !== undefined
            ? [own[field.name], "source" as const]
            : typeBlock?.[field.name] !== undefined
              ? [typeBlock[field.name], "type" as const]
              : all?.[field.name] !== undefined
                ? [all[field.name], "all-sources" as const]
                : field.name === "maxAge" && config.dataRetention?.maxAge !== undefined
                  ? [config.dataRetention.maxAge, "retention" as const]
                  : [defaultOf(field), "default" as const];
        shared[field.name] = present(value, origin);
        continue;
      }
      const raw = sharedParams.values[field.name];
      shared[field.name] =
        raw === undefined
          ? present(defaultOf(field), "default", field)
          : present(typedValue(field, raw), sharedParams.origin, field);
    }

    const members: SourceSettingsMember[] = [];
    const memberFields = fields.filter((field) => field.scope === "member");
    for (const { deviceId } of listSourceMembers(this.deps.db, source.id)) {
      const device = getDevice(this.deps.db, deviceId);
      const override = getSourceMemberConfigOverride(this.deps.db, source.id, deviceId);
      const overrideParams = paramsOf(override);
      const effectiveParams = paramsOf(
        getSourceForMember(this.deps.db, source.id, deviceId)?.config,
      );
      const values: Record<string, SettingValue> = {};
      for (const field of memberFields) {
        const raw = overrideParams[field.name] ?? effectiveParams[field.name];
        values[field.name] =
          raw === undefined
            ? present(defaultOf(field), "default", field)
            : present(
                typedValue(field, raw),
                overrideParams[field.name] !== undefined ? "device" : "source",
                field,
              );
      }
      members.push({
        deviceId,
        name: device?.name ?? deviceId,
        online: this.deps.wsServer?.isConnected(deviceId) ?? false,
        values,
      });
    }

    return {
      sourceId: source.id,
      type: source.type,
      accountId: source.accountId,
      revision: this.revisionOf(config, source),
      providerSettings: resolved.providerSettings,
      fields,
      shared,
      members,
    };
  }

  /**
   * The shared provider settings in effect, and the block they come from.
   *
   * A `params` object is taken whole from the most specific block that has
   * one — an instance's `params` replaces its type's rather than merging with
   * it — so every value in effect has the same origin.
   */
  private sharedParams(
    config: OmnesisConfig,
    source: SourceRecord,
  ): { values: Record<string, unknown>; origin: SettingOrigin } {
    const type = sourceTypeOf(source.id);
    const blocks: Array<[string, SettingOrigin]> = [
      [source.id, "source"],
      ...(type !== source.id ? ([[type, "type"]] as Array<[string, SettingOrigin]>) : []),
      ["default", "all-sources"],
    ];
    for (const [key, origin] of blocks) {
      const params = config.sources?.[key]?.params;
      if (params) return { values: params, origin };
    }
    return { values: {}, origin: "default" };
  }

  /**
   * The stored values this view stands on: the source's own block in the
   * configuration file and every member's own settings. A change to either
   * moves it; a change to a broader block, which the source only inherits,
   * does not.
   */
  private revisionOf(config: OmnesisConfig, source: SourceRecord): string {
    const members = listSourceMembers(this.deps.db, source.id).map(({ deviceId }) => [
      deviceId,
      getSourceMemberConfigOverride(this.deps.db, source.id, deviceId) ?? null,
    ]);
    return createHash("sha256")
      .update(JSON.stringify({ own: config.sources?.[source.id] ?? null, members }))
      .digest("hex")
      .slice(0, 16);
  }

  // ── Checking a change ─────────────────────────────────────────────────────

  /**
   * Parse every value being set, the way the source would, and return each
   * as the text it is stored as.
   *
   * The candidate is checked whole — the settings in effect with the change
   * applied — so that unsetting a required setting is refused, but only
   * problems with the settings being changed are reported: an edit is not
   * refused for a value someone else left wrong.
   */
  private checkValues(
    resolved: Resolved,
    config: OmnesisConfig,
    set: Record<string, unknown>,
    unset: readonly string[],
    target: DeviceId | null,
  ): { text: Record<string, string>; typed: Record<string, unknown> } {
    const { source, fields, byName } = resolved;
    const touched = new Set([...Object.keys(set), ...unset]);
    const issues: Array<{ field: string; message: string }> = [];
    const text: Record<string, string> = {};
    const typed: Record<string, unknown> = {};

    const check = (specs: SourceSettingField[], candidate: Record<string, unknown>) => {
      const schema = safeSchema(specs);
      if (!schema) return undefined;
      const parsed = schema.parse(candidate);
      if (parsed.ok) return parsed.value as Record<string, unknown>;
      for (const issue of parsed.issues) {
        const name = issue.field.replace(/\[\d+\]$/, "");
        if (touched.has(name)) issues.push(issue);
      }
      return undefined;
    };

    // Omnesis's own settings: checked alone, each against its declaration,
    // and stored typed, as the configuration file holds them.
    const framework = fields.filter((field) => field.owner === "omnesis" && field.name in set);
    const parsedFramework = check(
      framework,
      Object.fromEntries(framework.map((f) => [f.name, set[f.name]])),
    );
    for (const field of framework) {
      if (parsedFramework && field.name in parsedFramework) {
        typed[field.name] = parsedFramework[field.name];
      }
    }

    // The source's own: checked together with the values they sit beside.
    const provider = fields.filter(
      (field) => field.owner === "source" && isKnownSettingKind(field),
    );
    if (provider.some((field) => touched.has(field.name))) {
      const candidate: Record<string, unknown> = { ...this.sharedParams(config, source).values };
      const memberDevice = target ?? (source.deviceId as DeviceId);
      Object.assign(
        candidate,
        paramsOf(getSourceForMember(this.deps.db, source.id, memberDevice)?.config),
        paramsOf(getSourceMemberConfigOverride(this.deps.db, source.id, memberDevice)),
      );
      for (const name of unset) delete candidate[name];
      for (const [name, value] of Object.entries(set)) {
        const field = byName.get(name);
        if (field?.owner !== "source") continue;
        // Checked as it is stored: as text, which a list of anything but
        // paths reads again split on commas as well as newlines.
        if (Array.isArray(value) && field.kind === "list" && listSplitsOnCommas(field)) {
          if (value.some((entry) => String(entry).includes(","))) {
            issues.push({
              field: name,
              message: `an entry of ${field.label} cannot contain a comma; put each entry on its own line`,
            });
          }
        }
        candidate[name] = settingValueToText(value);
      }
      check(provider, candidate);
    }

    if (issues.length > 0) {
      throw new ValidationError(
        issues.map((issue) => `${issue.field}: ${issue.message}`).join("; "),
        issues.map((issue) => ({ path: issue.field, message: issue.message })),
      );
    }
    for (const [name, value] of Object.entries(set)) {
      if (byName.get(name)!.owner === "source") text[name] = settingValueToText(value);
    }
    return { text, typed };
  }

  /**
   * Put each changed value to the device that will use it, when the source
   * declares a check only that device can run — whether a folder exists, is
   * readable, is a vault.
   *
   * A value such a check has not passed is not kept. A device that is offline
   * cannot run it, and saying so is better than saving a path that the next
   * sync finds is wrong.
   */
  private async hostCheck(
    resolved: Resolved,
    text: Record<string, string>,
    target: DeviceId | null,
  ): Promise<void> {
    const { source, byName } = resolved;
    const checks = Object.entries(text).filter(([name, value]) => {
      const field = byName.get(name)!;
      return field.hostCheck === true && (value.trim() !== "" || field.checkWhenEmpty === true);
    });
    if (checks.length === 0) return;
    const ws = this.deps.wsServer;
    for (const [name, value] of checks) {
      const field = byName.get(name)!;
      const deviceId = field.scope === "member" ? target! : (source.deviceId as DeviceId);
      if (!ws || !ws.isConnected(deviceId)) {
        const device = getDevice(this.deps.db, deviceId);
        throw new HttpError(
          409,
          "DEVICE_OFFLINE",
          `${field.label} is checked on ${device?.name ?? deviceId}, which is not connected. Connect it and try again.`,
          { setting: name, deviceId },
        );
      }
      let result: { valid: boolean; error?: string };
      try {
        result = await ws.sendCommand(
          deviceId,
          "source.validate-param",
          { descriptorId: source.type, paramName: name, value },
          VALIDATE_TIMEOUT_MS,
        );
      } catch (err) {
        throw new BadGatewayError(err instanceof Error ? err.message : String(err));
      }
      if (!result.valid) {
        throw new ValidationError(`${name}: ${result.error ?? `${field.label} is not valid`}`, [
          { path: name, message: result.error ?? `${field.label} is not valid` },
        ]);
      }
    }
  }

  // ── Writing a change ──────────────────────────────────────────────────────

  /**
   * Write the shared values to the source's block of the configuration file.
   *
   * The file is where shared settings have always lived and the gateway
   * projects them onto the source and on to every collector from there, so a
   * collector of any version receives the change as it would a hand edit.
   */
  private async writeShared(
    resolved: Resolved,
    typed: Record<string, unknown>,
    unset: readonly string[],
    text: Record<string, string>,
    revision: string | undefined,
  ): Promise<void> {
    const set = { ...typed, ...text };
    const { source, byName } = resolved;
    const result = await this.deps.configStore.update((current) => {
      // Checked again under the configuration file's own lock: another
      // writer may have saved between the read above and this write.
      if (revision !== undefined && revision !== this.revisionOf(current, source)) {
        throw new HttpError(
          409,
          "SETTINGS_CHANGED",
          "These settings changed since they were read. Read them again and reapply the change.",
          { settings: this.view({ ...resolved }) },
        );
      }
      const sources = { ...(current.sources ?? {}) } as Record<string, Record<string, unknown>>;
      const own = { ...(sources[source.id] ?? {}) };
      let params: Record<string, string> | undefined;
      const touchParams = () => {
        // An instance's `params` replaces its type's whole, so the first
        // edit of one shared setting carries every inherited one with it;
        // otherwise setting one would silently unset the rest.
        params ??= { ...stringRecord(this.sharedParams(current, source).values) };
        for (const name of Object.keys(params)) {
          if (byName.get(name)?.scope === "member") delete params[name];
        }
        return params;
      };
      for (const name of unset) {
        const field = byName.get(name)!;
        if (field.scope === "member") continue;
        if (field.owner === "omnesis") delete own[name];
        else delete touchParams()[name];
      }
      for (const [name, value] of Object.entries(set)) {
        const field = byName.get(name)!;
        if (field.scope === "member") continue;
        if (field.owner === "omnesis") own[name] = value;
        else touchParams()[name] = text[name]!;
      }
      if (params !== undefined) {
        // An empty block of its own still stops the source inheriting a
        // broader one; dropping it would bring back what was just unset.
        const { [source.id]: _own, ...broader } = current.sources ?? {};
        const inherits = this.sharedParams({ ...current, sources: broader }, source).origin;
        if (Object.keys(params).length > 0 || inherits !== "default") own.params = params;
        else delete own.params;
      }
      if (Object.keys(own).length > 0) sources[source.id] = own;
      else delete sources[source.id];
      return { ...current, sources };
    });
    if (!result.ok) {
      throw new ValidationError(
        "The configuration refused this change",
        "errors" in result ? result.errors : undefined,
      );
    }
  }

  /** Write one device's own values to its membership. */
  private async writeMember(
    source: SourceRecord,
    deviceId: DeviceId,
    names: readonly string[],
    text: Record<string, string>,
  ): Promise<void> {
    const override = getSourceMemberConfigOverride(this.deps.db, source.id, deviceId) ?? {};
    const params = { ...stringRecord(paramsOf(override)) };
    for (const name of names) {
      if (name in text) params[name] = text[name]!;
      else delete params[name];
    }
    const next: Record<string, unknown> = { ...override };
    if (Object.keys(params).length > 0) next.params = params;
    else delete next.params;
    await this.deps.sourceService.updateMemberConfig(source.id, deviceId, next);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function present(
  value: unknown,
  origin: SettingOrigin,
  field?: SourceSettingField | SettingSpec,
): SettingValue {
  // A secret's value never leaves the gateway, and neither does one nothing
  // connected describes: without a declaration there is no telling a key
  // from a folder name.
  if (
    field?.kind === "secret" ||
    (field && "readOnly" in field && field.readOnly === "unavailable" && field.owner === "source")
  ) {
    return { origin, secretSet: value !== undefined && value !== "" };
  }
  return value === undefined ? { origin } : { value, origin };
}

/** A setting's declared default; a secret declares none. */
function defaultOf(field: SettingSpec): unknown {
  return "default" in field ? field.default : undefined;
}

function paramsOf(config: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const params = config?.params;
  return params && typeof params === "object" && !Array.isArray(params)
    ? (params as Record<string, unknown>)
    : {};
}

function stringRecord(values: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null) out[key] = settingValueToText(value);
  }
  return out;
}

/** A stored value as its setting's kind: a number, a switch, a list. */
function typedValue(field: SettingSpec, raw: unknown): unknown {
  if (!isKnownSettingKind(field)) return raw;
  const schema = safeSchema([field]);
  const parsed = schema?.parse({ [field.name]: raw });
  return parsed?.ok ? (parsed.value as Record<string, unknown>)[field.name] : raw;
}

/**
 * A parser for specs a collector sent, or none when the declaration itself is
 * malformed — which is the collector's fault, and must not stop the source's
 * other settings from being shown.
 */
function safeSchema(specs: readonly SettingSpec[]): ConfigSchema | null {
  try {
    return schemaFromSettingSpecs(specs);
  } catch (err) {
    log.warn(
      `Ignoring a malformed settings declaration: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/** Whether a list setting's stored text is split on commas as well as newlines. */
function listSplitsOnCommas(field: SourceSettingField): boolean {
  const list = field as SourceSettingField & { separator?: string; of?: { kind?: string } };
  return (
    (list.separator ?? (list.of?.kind === "path" ? "newline" : "comma-or-newline")) !== "newline"
  );
}
