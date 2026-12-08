// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One source's settings as the gateway serves them at
 * `GET /admin/sources/:id/settings` and changes them at
 * `PATCH /admin/sources/:id/settings`.
 *
 * Every client — the portal, the command line, the phone apps — reads the
 * same view: each setting with its owner and what changing it does, the value
 * in effect and where it comes from, shared values and each device's own.
 */

import type { SettingSpec } from "./config-schema.js";
import type { SettingOwner } from "./framework-settings.js";

/**
 * Where a value comes from.
 *
 * - `source` — set on this source.
 * - `type` — set for every source of this type.
 * - `all-sources` — set for every source (`sources.default`).
 * - `retention` — the gateway's data-retention age limit.
 * - `device` — set on one device hosting the source.
 * - `default` — nobody set it; the declared default applies, or, without
 *   one, the source's own behaviour.
 */
export type SettingOrigin = "source" | "type" | "all-sources" | "retention" | "device" | "default";

export interface SettingValue {
  /** The value in effect, typed by the setting's kind. Absent for a secret, and when unset without a default. */
  value?: unknown;
  origin: SettingOrigin;
  /** For a secret: whether one is stored. Its value never leaves the gateway. */
  secretSet?: boolean;
}

/** Why a setting is shown but cannot be changed here. */
export type ReadOnlyReason =
  /** Its `change` is `fixed`: a different value is a different source. */
  | "fixed"
  /** Declared by a newer collector, in a kind this gateway cannot check. */
  | "unknown-kind"
  /** No device hosting the source is connected to say what the setting is. */
  | "unavailable";

export type SourceSettingField = SettingSpec & {
  owner: SettingOwner;
  /** Present when the setting cannot be changed through this contract. */
  readOnly?: ReadOnlyReason;
};

/**
 * What can be said about the settings the source declares.
 *
 * - `declared` — its collector speaks this contract: every setting, with what
 *   changing it does.
 * - `legacy` — its collector predates the contract: the add form's settings
 *   and its per-device setting names, with nothing said about what changing
 *   them does.
 * - `unavailable` — no device that hosts it is connected to say; the values
 *   stored for it are still shown.
 */
export type ProviderSettingsState = "declared" | "legacy" | "unavailable";

export interface SourceSettingsMember {
  deviceId: string;
  name: string;
  online: boolean;
  values: Record<string, SettingValue>;
}

export interface SourceSettingsView {
  sourceId: string;
  type: string;
  accountId: string;
  /**
   * An opaque token for the stored values this view was read from. A change
   * that names it is refused when they have changed since, so two editors
   * cannot overwrite each other unseen.
   */
  revision: string;
  providerSettings: ProviderSettingsState;
  fields: SourceSettingField[];
  /** Values shared by every device hosting the source. */
  shared: Record<string, SettingValue>;
  /** Per-device values of the settings scoped to one device. */
  members: SourceSettingsMember[];
}

export interface SourceSettingsChange {
  revision?: string;
  /** The device whose own settings `set`/`unset` address. Optional when one device hosts the source. */
  deviceId?: string;
  set?: Record<string, unknown>;
  unset?: string[];
  /**
   * Read the source again, in place, once the change is saved. A request
   * that changes only one device's own settings reads that device's copy
   * again; any other request reads the whole source again. A request may
   * carry nothing but this flag: an editor that saved shared settings and a
   * device's own in two requests asks for the resync in a third, with no
   * device, so every copy the change reaches is read again.
   */
  resync?: boolean;
}

/** Why a resync asked for alongside a saved change did not happen. */
export interface SourceSettingsResyncRefusal {
  code: string;
  message: string;
}

export interface SourceSettingsChangeResult {
  settings: SourceSettingsView;
  /** Settings this change touched whose new value only reaches items already collected through a resync. */
  resyncSuggested: string[];
  /** A device hosting the source started reading it again. */
  resyncStarted: boolean;
  /**
   * The source was set to be read again from the start, but no device that
   * hosts it is connected to start now; the next one to connect does.
   * Absent from gateways that predate it.
   */
  resyncPending?: boolean;
  /**
   * The values were saved, but the resync asked for was refused — the source
   * cannot be read again (its data is only ever pushed to the gateway), or a
   * change of how it is shared is under way. Absent when none was refused.
   */
  resyncRefused?: SourceSettingsResyncRefusal;
}
