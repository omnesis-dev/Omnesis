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

import { maxAgeRegex } from "@omnesis/config";
import { keepsPictureCopies, pictureCopiesAreOptIn } from "./resync-contents.js";
import { isPushOrAnalyticsOnly } from "./source-descriptor.js";
import type { AnalyticsTableSchema } from "./structured-source.js";
import type { SettingSpec } from "./config-schema.js";

/** Who declares a setting: Omnesis for every source, or the source itself. */
export type SettingOwner = "omnesis" | "source";

/** A setting Omnesis gives every source. Always shared by the source's devices. */
export type FrameworkSettingSpec = SettingSpec & { scope?: "source" };

/**
 * A sync interval: a positive number with a unit. Stricter than the
 * configuration file's durations, which also take bare milliseconds — a
 * unit-less "5" typed into an editor is a mistake, not five milliseconds.
 */
const SYNC_INTERVAL = String.raw`^(?=[^1-9]*[1-9])\d+(?:\.\d+)?\s*(s|m|h|d)$`;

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
    pattern: SYNC_INTERVAL,
    patternHint: 'Use a duration with a unit, such as "30m", "2h" or "1d"',
    // The collector's built-in interval, for a source that declares none.
    default: "5m",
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
    help: "Read the text of the files this source finds attached to its items, or of the files it collects, so it can be searched. Unset, the source's own default applies.",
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
    name: "attachmentPreviews",
    kind: "boolean",
    label: "Save attachment previews",
    help: 'Off unless you turn it on. Omnesis then saves a thumbnail of each photo, video and PDF this source finds, which needs "Read attachments" on, and downloads the videos to make theirs. Turning it off keeps the previews already saved.',
    default: false,
    change: "resync",
  },
  {
    name: "describePictures",
    kind: "boolean",
    label: "Describe pictures",
    help: "Sends each small copy to the Image descriptions model, while one is set, which writes what the picture shows. Off, no picture of this source goes to that model. Pictures are still found by what they show, and descriptions the source itself provides are still read.",
    default: true,
    change: "next-sync",
  },
  {
    name: "attachmentTypes",
    kind: "list",
    of: { kind: "string", label: "Type" },
    label: "Attachment types to read",
    help: 'MIME types or file extensions, one per line, for example "application/pdf" or ".docx". Unset, the usual document and image types are read.',
    advanced: true,
    change: "resync",
  },
  {
    name: "attachmentMaxSizeBytes",
    kind: "number",
    label: "Largest attachment to read (bytes)",
    unit: "bytes",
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
    default: 33_554_432,
    advanced: true,
    change: "resync",
  },
];

/** How `documentPreviews` reads while Image Understanding uses the copies for more. */
const PICTURE_COPIES_TEXT = {
  label: "Keep small image copies",
  help: "Lets pictures show in results and, with an Image search model, be found by what they show. Turning it off stops new copies. Delete saved ones in Settings → Models → Image search.",
};

/** How it reads for a source that keeps none until the owner asks. */
const OPT_IN_PICTURE_COPIES_TEXT = {
  label: PICTURE_COPIES_TEXT.label,
  help: "Off unless you turn it on. Omnesis then keeps a small copy of each picture in this source, so pictures show in results and, with an Image search model, are found by what they show. Turning it off stops new copies. Delete saved ones in Settings → Models → Image search.",
  default: false,
};

/** How `attachmentPreviews` reads beside {@link PICTURE_COPIES_TEXT}, which decides for photos. */
const STILLS_ONLY_TEXT = {
  help: `Off unless you turn it on. Omnesis then saves a thumbnail of each video and PDF this source finds, which needs "Read attachments" on, and downloads the videos to make theirs. Photos follow "${PICTURE_COPIES_TEXT.label}". Turning it off keeps the previews already saved.`,
};

export const FRAMEWORK_SETTING_NAMES: ReadonlySet<string> = new Set(
  FRAMEWORK_SETTINGS.map((setting) => setting.name),
);

/** What a descriptor has to say for {@link frameworkSettingsFor}. */
export interface FrameworkSettingsSubject {
  pushBased?: boolean;
  analyticsSchemas?: AnalyticsTableSchema[];
  documentPreviews?: boolean;
  /** Absent when the source cannot save them, or its collector predates them. */
  attachmentPreviews?: boolean;
  pictureCopies?: boolean | "opt-in";
  /** Absent when the descriptor comes from a collector that predates it. */
  readsAttachments?: boolean;
  /** False for a source whose items an age limit never skips. See `SourceDefinition.maxAgeApplies`. */
  maxAgeApplies?: boolean;
  /** The interval the source syncs at when none is set. See `SourceDescriptor.defaultSyncInterval`. */
  defaultSyncInterval?: string;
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
 * A setting with no effect is left out rather than shown switched off, since
 * an editor that offered it would invite a change that is saved and then
 * silently ignored:
 *
 * - the sync interval only paces a source Omnesis syncs on a schedule, so a
 *   source whose data is pushed to it has none;
 * - the age limit applies to every item the gateway receives, pushed or
 *   synced, so only a source whose items it never skips has none;
 * - attachment settings only reach a source that reads attachments;
 * - previews only reach a source that makes them, which more sources do while
 *   the Image Understanding experiment is on, and only then can their
 *   pictures be described;
 * - previews of attachments only reach a source that declares it can save them.
 *
 * A descriptor that does not say whether its source reads attachments came
 * from a collector that predates the declaration; the attachment settings
 * are then offered as they were before it, to every source synced on a
 * schedule that fills no analytics tables.
 *
 * A source's own default interval becomes the interval's default, so an
 * editor shows what applies when the owner has set none.
 */
export function frameworkSettingsFor(
  descriptor: FrameworkSettingsSubject,
  imageUnderstanding: boolean,
): FrameworkSettingSpec[] {
  const readsAttachments = descriptor.readsAttachments ?? !isPushOrAnalyticsOnly(descriptor);
  return FRAMEWORK_SETTINGS.filter((setting) => {
    switch (setting.name) {
      case "syncInterval":
        return !descriptor.pushBased;
      case "maxAge":
        return descriptor.maxAgeApplies !== false;
      case "documentPreviews":
        return keepsPictureCopies(descriptor, imageUnderstanding);
      case "attachmentPreviews":
        return descriptor.attachmentPreviews === true;
      case "describePictures":
        return imageUnderstanding && keepsPictureCopies(descriptor, true);
      default:
        return ATTACHMENT_SETTINGS.has(setting.name) && readsAttachments;
    }
  }).map((setting) => {
    if (setting.name === "syncInterval" && descriptor.defaultSyncInterval)
      return { ...setting, default: descriptor.defaultSyncInterval } as FrameworkSettingSpec;
    if (setting.name === "documentPreviews" && imageUnderstanding)
      return {
        ...setting,
        ...(pictureCopiesAreOptIn(descriptor) ? OPT_IN_PICTURE_COPIES_TEXT : PICTURE_COPIES_TEXT),
      } as FrameworkSettingSpec;
    if (setting.name === "attachmentPreviews" && keepsPictureCopies(descriptor, imageUnderstanding))
      return { ...setting, ...STILLS_ONLY_TEXT } as FrameworkSettingSpec;
    return setting;
  });
}
