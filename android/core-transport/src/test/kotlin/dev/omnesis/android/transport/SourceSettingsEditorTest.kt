// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.dto.SettingElement
import dev.omnesis.android.transport.dto.SettingValue
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.dto.SourceSettingsChange
import dev.omnesis.android.transport.dto.SourceSettingsChangeResult
import dev.omnesis.android.transport.dto.SourceSettingsMember
import dev.omnesis.android.transport.dto.SourceSettingsView
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The source settings editor's model: groups, drafts, the requests a save sends, and the save itself. */
class SourceSettingsEditorTest {

    private val label = SourceSettingField(name = "label", kind = "string", label = "Label", change = "next-sync")
    private val archived = SourceSettingField(name = "includeArchived", kind = "boolean", label = "Include archived", change = "resync")
    private val tags = SourceSettingField(name = "tags", kind = "list", label = "Tags", of = SettingElement("string"), advanced = true)
    private val maxAge = SourceSettingField(name = "maxAge", kind = "string", label = "Keep for", owner = "omnesis")
    private val folder = SourceSettingField(name = "folder", kind = "path", label = "Folder", scope = "member", change = "resync")

    private val view = SourceSettingsView(
        sourceId = "notes-synth:main",
        revision = "r1",
        fields = listOf(label, archived, tags, maxAge, folder),
        shared = mapOf("label" to SettingValue(JsonPrimitive("Work"), "source")),
        members = listOf(
            SourceSettingsMember("dev-1", "laptop-2", online = true),
            SourceSettingsMember("dev-2", "desk-1", online = false),
        ),
    )

    @Test fun groups_source_then_omnesis_then_each_device_and_hide_advanced() {
        val (groups, hidden) = settingGroups(view, showAdvanced = false)
        assertEquals(listOf("shared:source", "shared:omnesis", "device:dev-1", "device:dev-2"), groups.map { it.key })
        assertEquals(listOf("label", "includeArchived"), groups[0].fields.map { it.name })
        assertEquals(listOf("maxAge"), groups[1].fields.map { it.name })
        assertEquals("laptop-2", groups[2].deviceName)
        assertEquals(false, groups[3].deviceOnline)
        assertEquals(1, hidden)
        val all = settingGroups(view, showAdvanced = true)
        assertEquals(listOf("label", "includeArchived", "tags"), all.groups[0].fields.map { it.name })
        assertEquals(0, all.hiddenAdvanced)
    }

    @Test fun no_device_groups_without_member_fields_and_no_empty_groups() {
        val (groups, _) = settingGroups(view.copy(fields = listOf(label)), showAdvanced = false)
        assertEquals(listOf("shared:source"), groups.map { it.key })
    }

    @Test fun typing_the_saved_value_back_is_no_change() {
        val current = view.shared["label"]
        assertEquals(SettingDraft.Text("Home"), nextSettingDraft(label, current, SHARED_SETTINGS_SCOPE, null, SettingDraft.Text("Home")))
        assertNull(nextSettingDraft(label, current, SHARED_SETTINGS_SCOPE, SettingDraft.Text("Home"), SettingDraft.Text("Work")))
    }

    @Test fun a_switch_without_default_has_three_positions() {
        assertTrue(isThreeWaySwitch(archived))
        assertEquals(SettingDraft.Unset, savedSettingInput(archived, null, SHARED_SETTINGS_SCOPE))
        assertEquals(SettingDraft.Flag(true), savedSettingInput(archived, SettingValue(JsonPrimitive(true), "source"), SHARED_SETTINGS_SCOPE))
        // Choosing "source default" on a set switch clears it; on an unset switch it is no change.
        val own = SettingValue(JsonPrimitive(true), "source")
        assertEquals(SettingDraft.Unset, nextSettingDraft(archived, own, SHARED_SETTINGS_SCOPE, null, SettingDraft.Unset))
        assertNull(nextSettingDraft(archived, null, SHARED_SETTINGS_SCOPE, null, SettingDraft.Unset))
        val twoWay = archived.copy(defaultValue = JsonPrimitive(false))
        assertEquals(SettingDraft.Flag(false), savedSettingInput(twoWay, null, SHARED_SETTINGS_SCOPE))
    }

    @Test fun secrets_never_show_their_value() {
        val secret = SourceSettingField(name = "token", kind = "secret", label = "Token")
        assertEquals(SettingDraft.Text(""), savedSettingInput(secret, SettingValue(origin = "source", secretSet = true), SHARED_SETTINGS_SCOPE))
    }

    @Test fun inherited_value_is_offered_only_for_an_own_optional_value() {
        assertTrue(canUseInheritedValue(label, SettingValue(JsonPrimitive("x"), "source"), SHARED_SETTINGS_SCOPE))
        assertTrue(canUseInheritedValue(folder, SettingValue(JsonPrimitive("/x"), "device"), "dev-1"))
        assertEquals(false, canUseInheritedValue(folder, SettingValue(JsonPrimitive("/x"), "source"), "dev-1"))
        assertEquals(false, canUseInheritedValue(label, SettingValue(JsonPrimitive("x"), "type"), SHARED_SETTINGS_SCOPE))
        assertEquals(false, canUseInheritedValue(label.copy(required = true), SettingValue(JsonPrimitive("x"), "source"), SHARED_SETTINGS_SCOPE))
        assertEquals(false, canUseInheritedValue(label.copy(readOnly = "fixed"), SettingValue(JsonPrimitive("x"), "source"), SHARED_SETTINGS_SCOPE))
    }

    @Test fun changes_go_one_per_scope_shared_first() {
        val drafts: SettingDrafts = emptyMap<String, Map<String, SettingDraft>>()
            .withDraft("dev-1", "folder", SettingDraft.Text("/notes"))
            .withDraft(SHARED_SETTINGS_SCOPE, "label", SettingDraft.Unset)
            .withDraft(SHARED_SETTINGS_SCOPE, "tags", SettingDraft.Text("inbox\n\n work \n"))
            .withDraft(SHARED_SETTINGS_SCOPE, "includeArchived", SettingDraft.Flag(true))
            .withDraft("dev-2", "folder", SettingDraft.Text("/x"))
            .withDraft("dev-2", "folder", null)
        val changes = settingChanges(view, drafts)
        assertEquals(2, changes.size)
        assertEquals(
            SourceSettingsChange(
                set = mapOf(
                    "tags" to JsonArray(listOf(JsonPrimitive("inbox"), JsonPrimitive("work"))),
                    "includeArchived" to JsonPrimitive(true),
                ),
                unset = listOf("label"),
            ),
            changes[0],
        )
        assertEquals(SourceSettingsChange(deviceId = "dev-1", set = mapOf("folder" to JsonPrimitive("/notes"))), changes[1])
        assertEquals(setOf("Include archived", "Folder"), resyncSettingLabels(view, drafts).toSet())
    }

    private fun result(revision: String, suggested: List<String> = emptyList(), started: Boolean = false) =
        SourceSettingsChangeResult(view.copy(revision = revision), suggested, started)

    private val twoScopes: SettingDrafts = mapOf(
        SHARED_SETTINGS_SCOPE to mapOf("includeArchived" to SettingDraft.Flag(true)),
        "dev-1" to mapOf("folder" to SettingDraft.Text("/notes")),
    )

    @Test fun save_chains_revisions_then_resyncs_the_whole_source_in_its_own_request() = runTest {
        val sent = mutableListOf<SourceSettingsChange>()
        val outcome = saveSourceSettings(view, twoScopes, resync = true) {
            sent += it
            when {
                it.resync == true -> result("r3", started = true)
                it.deviceId == null -> result("r2", suggested = listOf("includeArchived"))
                else -> result("r3")
            }
        }
        assertEquals(listOf("r1", "r2", null), sent.map { it.revision })
        assertEquals(listOf(null, null, true), sent.map { it.resync })
        assertEquals(SourceSettingsChange(resync = true), sent[2])
        outcome as SettingsSaveOutcome.Saved
        assertEquals("r3", outcome.settings.revision)
        assertTrue(outcome.resyncStarted)
        assertEquals(listOf("includeArchived"), outcome.resyncSuggested)
    }

    @Test fun save_without_resync_never_asks_for_one() = runTest {
        val sent = mutableListOf<SourceSettingsChange>()
        saveSourceSettings(view, twoScopes, resync = false) { sent += it; result("r2") }
        assertEquals(listOf(null, null), sent.map { it.resync })
    }

    @Test fun a_conflict_keeps_the_unsaved_edits() = runTest {
        val outcome = saveSourceSettings(view, twoScopes, resync = false) {
            if (it.deviceId == null) result("r2")
            else throw GatewayException.ServerError(409, "settings changed", SETTINGS_CHANGED)
        }
        outcome as SettingsSaveOutcome.Changed
        assertEquals(setOf("dev-1"), outcome.remaining.keys)
    }

    @Test fun a_refusal_reports_the_view_after_what_went_through() = runTest {
        val outcome = saveSourceSettings(view, twoScopes, resync = false) {
            if (it.deviceId == null) result("r2")
            else throw GatewayException.ServerError(409, "laptop-2 is offline", "DEVICE_OFFLINE")
        }
        outcome as SettingsSaveOutcome.Failed
        assertEquals("r2", outcome.settings.revision)
        assertEquals(setOf("dev-1"), outcome.remaining.keys)
        assertEquals("laptop-2 is offline", gatewayRefusalMessage(outcome.error))
    }
}
