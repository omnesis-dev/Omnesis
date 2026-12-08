// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.SHARED_SETTINGS_SCOPE
import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.dto.SettingElement
import dev.omnesis.android.transport.dto.SettingOption
import dev.omnesis.android.transport.dto.SettingValue
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.dto.SourceSettingsMember
import dev.omnesis.android.transport.dto.SourceSettingsView
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.sources.SettingsBanner
import dev.omnesis.android.ui.sources.SourceDetailContent
import dev.omnesis.android.ui.sources.SourceDetailUi
import dev.omnesis.android.ui.sources.SourceHostDeviceUi
import dev.omnesis.android.ui.sources.SourceSettingsContent
import dev.omnesis.android.ui.sources.SourceSettingsUi
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A source's settings screen, and the Settings action on its detail. All data is invented:
 * a fictional synthetic notes source hosted on "laptop-2".
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class SourceSettingsScreenshotTest {

    private fun capture(name: String, dark: Boolean, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    private val view = SourceSettingsView(
        sourceId = "notes-synth:main",
        type = "notes-synth",
        accountId = "main",
        revision = "r1",
        fields = listOf(
            SourceSettingField(name = "notebook", kind = "string", label = "Notebook", change = "fixed", readOnly = "fixed", required = true),
            SourceSettingField(name = "titlePrefix", kind = "string", label = "Title prefix", help = "Added before every note title.", change = "next-sync"),
            SourceSettingField(name = "includeShared", kind = "boolean", label = "Include shared notes", change = "resync"),
            SourceSettingField(
                name = "order", kind = "select", label = "Order", change = "next-sync", required = true,
                options = listOf(SettingOption("newest", "Newest first"), SettingOption("oldest", "Oldest first")),
                defaultValue = JsonPrimitive("newest"),
            ),
            SourceSettingField(name = "apiToken", kind = "secret", label = "API token", change = "next-sync"),
            SourceSettingField(name = "skipTags", kind = "list", label = "Tags to skip", of = SettingElement("string"), change = "resync", advanced = true),
            SourceSettingField(name = "palette", kind = "color", label = "Colour", readOnly = "unknown-kind"),
            SourceSettingField(name = "maxAge", kind = "string", label = "Keep items for", owner = "omnesis", change = "next-sync"),
            SourceSettingField(name = "pollEvery", kind = "number", label = "Check every (minutes)", owner = "omnesis", change = "next-sync", defaultValue = JsonPrimitive(15)),
            SourceSettingField(name = "folder", kind = "path", label = "Notes folder", scope = "member", change = "resync"),
        ),
        shared = mapOf(
            "notebook" to SettingValue(JsonPrimitive("main"), "source"),
            "titlePrefix" to SettingValue(JsonPrimitive("[Work]"), "source"),
            "order" to SettingValue(JsonPrimitive("newest"), "default"),
            "apiToken" to SettingValue(origin = "source", secretSet = true),
            "skipTags" to SettingValue(JsonArray(listOf(JsonPrimitive("draft"))), "type"),
            "palette" to SettingValue(JsonPrimitive("teal"), "source"),
            "maxAge" to SettingValue(JsonPrimitive("365d"), "retention"),
            "pollEvery" to SettingValue(JsonPrimitive(15), "default"),
        ),
        members = listOf(
            SourceSettingsMember("dev-laptop-2", "laptop-2", online = true, values = mapOf("folder" to SettingValue(JsonPrimitive("/home/example/notes"), "device"))),
        ),
    )

    private val edited = SourceSettingsUi(
        label = "Synthetic Notes",
        view = view,
        drafts = mapOf(
            SHARED_SETTINGS_SCOPE to mapOf("includeShared" to SettingDraft.Flag(true), "titlePrefix" to SettingDraft.Unset),
        ),
    )

    @Test fun source_settings_light() = capture("source_settings_light", false) {
        SourceSettingsContent(Loadable.Content(SourceSettingsUi("Synthetic Notes", view)), onBack = {})
    }

    @Test fun source_settings_dark() = capture("source_settings_dark", true) {
        SourceSettingsContent(Loadable.Content(SourceSettingsUi("Synthetic Notes", view)), onBack = {})
    }

    @Test fun source_settings_edited_light() = capture("source_settings_edited_light", false) {
        SourceSettingsContent(Loadable.Content(edited), onBack = {})
    }

    @Test fun source_settings_edited_dark() = capture("source_settings_edited_dark", true) {
        SourceSettingsContent(Loadable.Content(edited), onBack = {})
    }

    @Test fun source_settings_device_light() = capture("source_settings_device_light", false) {
        val ui = SourceSettingsUi(
            label = "Synthetic Notes",
            view = view.copy(
                providerSettings = "legacy",
                fields = view.fields.filter { it.scope == "member" || it.name == "maxAge" },
                members = view.members + SourceSettingsMember("dev-desk-1", "desk-1", online = false),
            ),
            showAdvanced = true,
            banner = SettingsBanner("Saved. Notes folder applies to new items; resync the source to update the ones already here.", error = false),
        )
        SourceSettingsContent(Loadable.Content(ui), onBack = {})
    }

    /** An inherited switch, a byte count, and values refused before and by a save. */
    private val checked = SourceSettingsUi(
        label = "Synthetic Notes",
        view = view.copy(
            fields = view.fields + listOf(
                SourceSettingField(name = "followLinks", kind = "boolean", label = "Follow linked notes", change = "next-sync"),
                SourceSettingField(
                    name = "attachmentMaxSizeBytes", kind = "number", label = "Largest attachment to read (bytes)", owner = "omnesis",
                    advanced = true, change = "resync", integer = true, min = 1.0, defaultValue = JsonPrimitive(26_214_400),
                ),
            ),
            shared = view.shared + mapOf(
                "followLinks" to SettingValue(JsonPrimitive(true), "type"),
                "attachmentMaxSizeBytes" to SettingValue(JsonPrimitive(26_214_400), "default"),
            ),
        ),
        drafts = mapOf(SHARED_SETTINGS_SCOPE to mapOf("attachmentMaxSizeBytes" to SettingDraft.Text("0"), "maxAge" to SettingDraft.Text("soon"))),
        refused = mapOf(SHARED_SETTINGS_SCOPE to mapOf("maxAge" to "must be a duration such as 30d or 1y")),
    )

    // Tall enough to show the whole form, down to the checks and the notice under the last setting.
    @Config(qualifiers = "w411dp-h1600dp-xxhdpi")
    @Test fun source_settings_checked_light() = capture("source_settings_checked_light", false) {
        SourceSettingsContent(Loadable.Content(checked), onBack = {})
    }

    // Tall enough to show the whole form, down to the checks and the notice under the last setting.
    @Config(qualifiers = "w411dp-h1600dp-xxhdpi")
    @Test fun source_settings_checked_dark() = capture("source_settings_checked_dark", true) {
        SourceSettingsContent(Loadable.Content(checked), onBack = {})
    }

    // Tall enough to show the whole form, down to the checks and the notice under the last setting.
    @Config(qualifiers = "w411dp-h1600dp-xxhdpi")
    @Test fun source_settings_pending_no_resync_light() = capture("source_settings_pending_no_resync_light", false) {
        val ui = edited.copy(
            canResync = false,
            banner = SettingsBanner(
                "Saved.",
                error = false,
                notice = "No device that hosts this source is connected now. It will be read again when one connects.",
            ),
        )
        SourceSettingsContent(Loadable.Content(ui), onBack = {})
    }

    @Test fun source_detail_settings_action_light() = capture("source_detail_settings_action_light", false) {
        SourceDetailContent(
            state = Loadable.Content(
                SourceDetailUi(
                    sourceId = "notes-synth:main", label = "Synthetic Notes", accountId = "main",
                    icon = SourceIconModel(fallbackInitial = "S"), type = "notes-synth",
                    hostDevices = listOf(SourceHostDeviceUi("dev-laptop-2", "laptop-2")),
                    syncState = "synced", lastSyncAt = null,
                    percentIndexed = 100.0, progressPercent = null, progressMessage = null,
                    settingsAvailable = true,
                ),
            ),
            onBack = {},
            onRetry = {},
            onOpenRecent = {},
        )
    }
}
