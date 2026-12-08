// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `omnesis sources settings <source>` — show a connected source's settings,
 * and change them.
 *
 * The list is the gateway's: the settings the source declares and the ones
 * Omnesis gives every source, each with the value in effect, where that value
 * comes from and what changing it does. `--set key=value` and `--unset key`
 * change it through the same contract the portal and the phone apps use, so
 * the gateway refuses the same edits everywhere — a setting that defines the
 * source, a value its rules reject, a folder its device says is not there.
 */

import { defineCommand } from "citty";
import {
  c,
  CliError,
  EXIT_USER_ERROR,
  gatewayFetch,
  isJSON,
  pickGatewayExitCode,
  resolvePatterns,
  withSpinner,
} from "../utils.js";
import { collectFlagValues, parseSetFlags } from "./add-settings.js";
import {
  loadSourcesAndDevices,
  readGatewayError,
  requireMemberDevice,
  type AdminDeviceEntry,
} from "./members.js";
import type {
  SettingChange,
  SettingValue,
  SourceSettingField,
  SourceSettingsChange,
  SourceSettingsChangeResult,
  SourceSettingsView,
} from "@omnesis/source-sdk";

const USAGE =
  "Usage: omnesis sources settings <source> [--set key=value ...] [--unset key ...] [--device <name|id>] [--resync] [--json]";

/** Whether a gateway's `/health` capabilities include the settings contract. */
export function speaksSourceSettings(health: unknown): boolean {
  const range = (health as { capabilities?: Record<string, { min?: unknown; max?: unknown }> })
    ?.capabilities?.sourceSettings;
  return (
    Number.isInteger(range?.min) &&
    Number.isInteger(range?.max) &&
    (range!.min as number) <= 1 &&
    (range!.max as number) >= 1
  );
}

/**
 * Ask the gateway whether it serves the settings contract. A gateway that
 * does not answer is an error of its own, not an old gateway.
 */
export async function gatewaySpeaksSourceSettings(): Promise<boolean> {
  const res = await gatewayFetch("/health");
  if (!res.ok) {
    throw new CliError(
      `${c.red}The gateway did not answer its health check (HTTP ${res.status}). Try again once it is running.${c.reset}`,
      pickGatewayExitCode(res.status),
    );
  }
  return speaksSourceSettings(await res.json().catch(() => null));
}

/**
 * The requests a change takes: one for the source's shared settings, then one
 * for the device's own, since the gateway changes one scope per request. A
 * name the view does not list goes with the shared ones, for the gateway to
 * refuse by name.
 */
export function settingsRequests(
  view: Pick<SourceSettingsView, "fields">,
  change: { set: Record<string, string>; unset: string[]; deviceId?: string; resync: boolean },
): SourceSettingsChange[] {
  const member = new Set(
    view.fields.filter((field) => field.scope === "member").map((field) => field.name),
  );
  const pick = (own: boolean): SourceSettingsChange | null => {
    const set = Object.fromEntries(
      Object.entries(change.set).filter(([name]) => member.has(name) === own),
    );
    const unset = change.unset.filter((name) => member.has(name) === own);
    return Object.keys(set).length + unset.length === 0
      ? null
      : {
          ...(Object.keys(set).length > 0 ? { set } : {}),
          ...(unset.length > 0 ? { unset } : {}),
          ...(own && change.deviceId ? { deviceId: change.deviceId } : {}),
        };
  };
  const requests = [pick(false), pick(true)].filter((r): r is SourceSettingsChange => r !== null);
  if (change.resync && requests.length > 0) requests[requests.length - 1]!.resync = true;
  return requests;
}

/** The refusal for a gateway that predates the settings contract. */
export const GATEWAY_TOO_OLD =
  "This gateway is too old to show or change source settings here. Update it, or edit the source's block with omnesis config.";

const CHANGE_WORDS: Record<SettingChange, string> = {
  fixed: "defines the source",
  "next-sync": "next sync",
  resync: "new items; resync for the rest",
};

const ORIGIN_WORDS: Record<SettingValue["origin"], string> = {
  source: "this source",
  type: "all sources of this type",
  "all-sources": "all sources",
  retention: "data retention",
  device: "this device",
  default: "default",
};

/** A value as one line of text: lists joined, secrets hidden, unset shown as a dash. */
export function formatSettingValue(value: SettingValue | undefined): string {
  if (!value) return "—";
  if (value.secretSet !== undefined) return value.secretSet ? "(set)" : "—";
  if (value.value === undefined || value.value === "") return "—";
  if (Array.isArray(value.value)) return value.value.length ? value.value.join(", ") : "—";
  return String(value.value);
}

function changeWords(field: SourceSettingField): string {
  if (field.readOnly === "unknown-kind") return "update the gateway to change";
  if (field.readOnly === "unavailable") return "connect its device to change";
  return field.change ? CHANGE_WORDS[field.change] : "unknown";
}

/**
 * The view as lines of text: the source's own settings, then Omnesis's, each
 * with its value, where the value comes from and what changing it does. A
 * device's own settings are listed under each device hosting the source.
 */
export function renderSourceSettings(view: SourceSettingsView, showAdvanced: boolean): string[] {
  const lines: string[] = [`${c.bold}${view.sourceId}${c.reset}`];
  if (view.providerSettings === "legacy") {
    lines.push(
      `${c.dim}Its collector is older than this gateway: it does not say what changing its own settings does.${c.reset}`,
    );
  } else if (view.providerSettings === "unavailable") {
    lines.push(
      `${c.dim}No device hosting it is connected, so its own settings are shown as stored and cannot be changed.${c.reset}`,
    );
  }
  const visible = view.fields.filter((field) => showAdvanced || !field.advanced);
  const hidden = view.fields.length - visible.length;
  const section = (
    title: string,
    fields: SourceSettingField[],
    values: Record<string, SettingValue>,
  ) => {
    if (fields.length === 0) return;
    lines.push("", `${c.bold}${title}${c.reset}`);
    const width = Math.max(...fields.map((field) => field.name.length));
    for (const field of fields) {
      const value = values[field.name];
      const origin = value ? ORIGIN_WORDS[value.origin] : "default";
      lines.push(
        `  ${field.name.padEnd(width)}  ${formatSettingValue(value)}  ${c.dim}(${origin}; ${changeWords(field)})${c.reset}`,
      );
    }
  };
  const shared = visible.filter((field) => field.scope !== "member");
  section(
    "Source settings",
    shared.filter((field) => field.owner === "source"),
    view.shared,
  );
  section(
    "Omnesis settings",
    shared.filter((field) => field.owner === "omnesis"),
    view.shared,
  );
  const memberFields = visible.filter((field) => field.scope === "member");
  for (const member of view.members) {
    const status = member.online ? "" : ", offline";
    section(`On ${member.name}${status}`, memberFields, member.values);
  }
  if (hidden > 0) {
    lines.push(
      "",
      `${c.dim}${hidden} advanced setting${hidden === 1 ? "" : "s"} hidden; --all shows them.${c.reset}`,
    );
  }
  return lines;
}

/** What to say once a change is saved. */
export function renderSettingsSaved(
  sourceId: string,
  result: Pick<SourceSettingsChangeResult, "resyncStarted" | "resyncSuggested">,
): string[] {
  const lines = [`${c.green}Saved the settings of ${sourceId}.${c.reset}`];
  if (result.resyncStarted) {
    lines.push(
      `${c.dim}It is being read again in place, so items already here reflect the change.${c.reset}`,
    );
  } else if (result.resyncSuggested.length > 0) {
    lines.push(
      `${c.dim}${result.resyncSuggested.join(", ")} ${result.resyncSuggested.length === 1 ? "applies" : "apply"} to items collected from now on. ` +
        `To apply ${result.resyncSuggested.length === 1 ? "it" : "them"} to items already here: omnesis sources resync ${sourceId}${c.reset}`,
    );
  }
  return lines;
}

async function fail(res: Response, what: string): Promise<never> {
  const body = await readGatewayError(res);
  throw new CliError(`${c.red}${what}: ${body.error}${c.reset}`, pickGatewayExitCode(res.status));
}

export const sourceSettingsCommand = defineCommand({
  meta: {
    name: "settings",
    description: "Show a source's settings, or change them with --set and --unset",
  },
  args: {
    set: { type: "string", description: "Change a setting: key=value (repeatable)" },
    unset: {
      type: "string",
      description: "Clear a setting so the broader or default value applies (repeatable)",
    },
    device: {
      type: "string",
      description: "The device whose own settings --set and --unset change, when several host it",
    },
    resync: {
      type: "boolean",
      description: "Once saved, read the source again in place so items already here reflect it",
    },
    all: { type: "boolean", description: "Show advanced settings too" },
    json: { type: "boolean", description: "Print JSON" },
  },
  async run(ctx) {
    const patterns = ((ctx.args._ as string[] | undefined) ?? []).filter((a) => !a.startsWith("-"));
    if (patterns.length !== 1) throw new CliError(`${c.red}${USAGE}${c.reset}`, EXIT_USER_ERROR);
    const set = parseSetFlags(collectFlagValues(ctx.rawArgs, "set"));
    const unset = collectFlagValues(ctx.rawArgs, "unset");
    const changing = Object.keys(set).length > 0 || unset.length > 0;
    if (!changing && (ctx.args.device !== undefined || ctx.args.resync === true)) {
      throw new CliError(
        `${c.red}--device and --resync go with --set or --unset.${c.reset}\n${USAGE}`,
        EXIT_USER_ERROR,
      );
    }
    if (!(await gatewaySpeaksSourceSettings())) {
      throw new CliError(`${c.red}${GATEWAY_TOO_OLD}${c.reset}`, EXIT_USER_ERROR);
    }

    const { sources, devices } = await loadSourcesAndDevices();
    const ids = resolvePatterns(
      patterns,
      sources.map((s) => ({ id: s.id, providerId: s.type })),
    );
    if (ids.length !== 1) {
      throw new CliError(
        ids.length === 0
          ? `${c.red}No source matches ${patterns[0]}. Run omnesis sources to see them.${c.reset}`
          : `${c.red}${patterns[0]} matches ${ids.length} sources: ${ids.join(", ")}. Name one.${c.reset}`,
        EXIT_USER_ERROR,
      );
    }
    const sourceId = ids[0]!;
    const path = `/admin/sources/${encodeURIComponent(sourceId)}/settings`;
    const json = ctx.args.json === true || isJSON;

    if (!changing) {
      const res = await withSpinner(`Reading the settings of ${sourceId}`, () =>
        gatewayFetch(path),
      );
      if (!res.ok) await fail(res, `Could not read the settings of ${sourceId}`);
      const view = (await res.json()) as SourceSettingsView;
      if (json) console.log(JSON.stringify(view, null, 2));
      else for (const line of renderSourceSettings(view, ctx.args.all === true)) console.log(line);
      return;
    }

    let device: AdminDeviceEntry | undefined;
    if (ctx.args.device !== undefined)
      device = requireMemberDevice(devices, ctx.args.device, USAGE);
    const current = await gatewayFetch(path);
    if (!current.ok) await fail(current, `Could not read the settings of ${sourceId}`);
    const view = (await current.json()) as SourceSettingsView;
    let revision = view.revision;
    const requests = settingsRequests(view, {
      set,
      unset,
      ...(device ? { deviceId: device.id } : {}),
      resync: ctx.args.resync === true,
    });
    const suggested = new Set<string>();
    let result: SourceSettingsChangeResult | undefined;
    for (const [index, request] of requests.entries()) {
      const res = await withSpinner(`Saving the settings of ${sourceId}`, () =>
        gatewayFetch(path, { method: "PATCH", body: JSON.stringify({ revision, ...request }) }),
      );
      if (!res.ok) {
        await fail(
          res,
          index === 0
            ? `${sourceId} was not changed`
            : `${sourceId}'s shared settings were saved, but not the device's own`,
        );
      }
      result = (await res.json()) as SourceSettingsChangeResult;
      revision = result.settings.revision;
      for (const name of result.resyncSuggested) suggested.add(name);
    }
    if (!result) return;
    const summary = { ...result, resyncSuggested: [...suggested] };
    if (json) console.log(JSON.stringify(summary, null, 2));
    else for (const line of renderSettingsSaved(sourceId, summary)) console.log(line);
  },
});
