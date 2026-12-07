// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The settings Omnesis itself gives every source.
 *
 * A source declares its own settings — a vault path, an exclude list — and
 * Omnesis adds a few that mean the same thing for every source that collects
 * on a schedule: how often it syncs, how far back it keeps items, whether it
 * reads attachments, whether it saves previews. They are declared here, in the
 * same shape a source declares its own, so an editor shows both through one
 * contract and an operator sees one list with two owners rather than two
 * systems.
 *
 * They are stored where they always were — a source's block in the gateway's
 * configuration file, inheriting from its type's block and `sources.default` —
 * and a gateway validates them against that file's schema as before. This
 * declaration adds what that schema cannot say: a label and help an operator
 * can read, and what changing each one does.
 */

import { durationRegex, maxAgeRegex } from "@omnesis/config";
import { isPushOrAnalyticsOnly } from "./source-descriptor.js";
import type { AnalyticsTableSchema } from "./structured-source.js";
import type { SettingSpec } from "./config-schema.js";

/** Who declares a setting: Omnesis for every source, or the source itself. */
export type SettingOwner = "omnesis" | "source";

/** A setting Omnesis gives every source. Always shared by the source's devices. */
export type FrameworkSettingSpec = SettingSpec & { scope?: "source" };

const DURATION = durationRegex.source;

/**
 * Every framework setting, in the order an editor shows them. The everyday
 * ones first; the attachment limits are advanced, as they are in the
 * configuration file.
 */
export const FRAMEWORK_SETTINGS: readonly FrameworkSettingSpec[] = [
  {
    name: "syncInterval",
    kind: "string",
    maxLength: 12,
    label: "Sync every",
    help: 'How often Omnesis checks this source for new items, for example "15m" or "2h".',
    pattern: DURATION,
    patternHint: 'Use a duration such as "30m", "2h" or "1d"',
    change: "next-sync",
  },
  {
    name: "maxAge",
    kind: "string",
    maxLength: 12,
    label: "Keep items from the last",
    help: 'Older items are skipped. For example "1y" or "6M"; "unlimited" keeps everything whatever the broader settings say.',
    pattern: maxAgeRegex.source,
    patternHint: 'Use a duration such as "90d" or "2y", or "unlimited"',
    change: "resync",
  },
  {
    name: "extractAttachments",
    kind: "boolean",
    label: "Read attachments",
    help: "Extract the text of attachments so it can be searched. Unset, the source's own default applies.",
    change: "resync",
  },
  {
    name: "documentPreviews",
    kind: "boolean",
    label: "Save previews",
    help: "Save a thumbnail of each item that has one. Turning it off keeps the previews already saved.",
    default: true,
    change: "resync",
  },
  {
    name: "attachmentTypes",
    kind: "list",
    of: { kind: "string", label: "Type" },
    label: "Attachment types to read",
    help: 'MIME types or file extensions, one per line, for example "application/pdf" or ".docx". Unset, documents and images are read.',
    advanced: true,
    change: "resync",
  },
  {
    name: "attachmentMaxSizeBytes",
    kind: "number",
    label: "Largest attachment to read (bytes)",
    integer: true,
    min: 1,
    default: 26_214_400,
    advanced: true,
    change: "resync",
  },
  {
    name: "attachmentMaxTextLength",
    kind: "number",
    label: "Longest attachment text to keep (characters)",
    integer: true,
    min: 1,
    default: 512_000,
    advanced: true,
    change: "resync",
  },
];

export const FRAMEWORK_SETTING_NAMES: ReadonlySet<string> = new Set(
  FRAMEWORK_SETTINGS.map((setting) => setting.name),
);

/** What a descriptor has to say for {@link frameworkSettingsFor}. */
export interface FrameworkSettingsSubject {
  pushBased?: boolean;
  analyticsSchemas?: AnalyticsTableSchema[];
  documentPreviews?: boolean;
  /** Absent when the descriptor comes from a collector that predates it. */
  readsAttachments?: boolean;
}

const ATTACHMENT_SETTINGS: ReadonlySet<string> = new Set([
  "extractAttachments",
  "attachmentTypes",
  "attachmentMaxSizeBytes",
  "attachmentMaxTextLength",
]);

/**
 * The framework settings that do something for a source.
 *
 * A setting with no effect is left out rather than shown switched off: a sync
 * interval means nothing to a source the phone pushes to, attachment and age
 * limits nothing to one that only fills analytics tables, attachment settings
 * nothing to a source that reads no attachments, and previews nothing to a
 * source that makes none. An editor that offered them would invite a change
 * that is saved and then silently ignored. A descriptor that does not say
 * whether its source reads attachments came from an older collector, and keeps
 * the attachment settings it always had.
 */
export function frameworkSettingsFor(descriptor: FrameworkSettingsSubject): FrameworkSettingSpec[] {
  const pushOrAnalytics = isPushOrAnalyticsOnly(descriptor);
  return FRAMEWORK_SETTINGS.filter((setting) => {
    switch (setting.name) {
      case "syncInterval":
        return !descriptor.pushBased;
      case "documentPreviews":
        return descriptor.documentPreviews === true;
      default:
        if (ATTACHMENT_SETTINGS.has(setting.name) && descriptor.readsAttachments === false)
          return false;
        return !pushOrAnalytics;
    }
  });
}
