// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

// One source's settings as the gateway serves them at `GET /admin/sources/:id/settings` and
// changes them at `PATCH /admin/sources/:id/settings`. Mirrors
// `packages/source-sdk/src/source-settings-wire.ts`. Every enumerated value (a field's kind,
// owner, scope, change, read-only reason, a value's origin) stays a string, so a value a newer
// gateway or collector adds is shown rather than costing the whole view.

/** One source's settings: each with its owner, what changing it does, and the value in effect. */
@Serializable
data class SourceSettingsView(
    val sourceId: String,
    val type: String = "",
    val accountId: String = "",
    /**
     * An opaque token for the stored values this view was read from. A change that names it
     * is refused with 409 `SETTINGS_CHANGED` when they have changed since.
     */
    val revision: String = "",
    /** `declared`, `legacy` or `unavailable`: what can be said about the source's own settings. */
    val providerSettings: String = "declared",
    val fields: List<SourceSettingField> = emptyList(),
    /** Values shared by every device hosting the source. */
    val shared: Map<String, SettingValue> = emptyMap(),
    /** Per-device values of the settings scoped to one device. */
    val members: List<SourceSettingsMember> = emptyList(),
)

/** One setting a source has, as its collector (or Omnesis) declares it. */
@Serializable
data class SourceSettingField(
    /** The key the value is stored under. */
    val name: String,
    /** `string`, `path`, `number`, `boolean`, `select`, `secret`, `list`, or a kind this build does not know. */
    val kind: String,
    val label: String = name,
    val help: String? = null,
    val placeholder: String? = null,
    val required: Boolean = false,
    /** `member` for a value each hosting device keeps for itself; anything else is shared. */
    val scope: String? = null,
    val advanced: Boolean = false,
    /** `fixed`, `next-sync` or `resync`; absent when the collector does not say. */
    val change: String? = null,
    @SerialName("default")
    val defaultValue: JsonElement? = null,
    /** The choices of a `select`. */
    val options: List<SettingOption> = emptyList(),
    /** The element of a `list`. */
    val of: SettingElement? = null,
    val min: Double? = null,
    val max: Double? = null,
    val integer: Boolean = false,
    /** `source` for a setting the source declares, `omnesis` for one every source has. */
    val owner: String = "source",
    /** `fixed`, `unknown-kind` or `unavailable` when the setting cannot be changed here. */
    val readOnly: String? = null,
)

@Serializable
data class SettingOption(val value: String, val label: String = value)

/** The element a `list` setting holds. Only its kind matters to a client. */
@Serializable
data class SettingElement(val kind: String = "")

/** A setting's value and where it comes from. */
@Serializable
data class SettingValue(
    /** The value in effect, typed by the setting's kind. Absent for a secret, and when unset without a default. */
    val value: JsonElement? = null,
    /** `source`, `type`, `all-sources`, `retention`, `device` or `default`. */
    val origin: String = "default",
    /** For a secret: whether one is stored. Its value never leaves the gateway. */
    val secretSet: Boolean? = null,
)

/** One device hosting the source, with its values of the settings each device keeps for itself. */
@Serializable
data class SourceSettingsMember(
    val deviceId: String,
    val name: String = deviceId,
    val online: Boolean = false,
    val values: Map<String, SettingValue> = emptyMap(),
)

/** `PATCH /admin/sources/:id/settings`. Only the named settings change. */
@Serializable
data class SourceSettingsChange(
    val revision: String? = null,
    /** The device whose own settings [set]/[unset] address; absent for the shared settings. */
    val deviceId: String? = null,
    val set: Map<String, JsonElement>? = null,
    val unset: List<String>? = null,
    /** Read the source again, in place, once the change is saved. */
    val resync: Boolean? = null,
)

@Serializable
data class SourceSettingsChangeResult(
    val settings: SourceSettingsView,
    /** Settings this change touched whose new value only reaches items already collected through a resync. */
    val resyncSuggested: List<String> = emptyList(),
    val resyncStarted: Boolean = false,
)
