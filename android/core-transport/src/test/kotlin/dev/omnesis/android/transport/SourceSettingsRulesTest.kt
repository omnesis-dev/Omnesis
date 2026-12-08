// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SettingOption
import dev.omnesis.android.transport.dto.SettingValue
import dev.omnesis.android.transport.dto.SettingsResyncRefusal
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.dto.SourceSettingsChange
import dev.omnesis.android.transport.dto.SourceSettingsChangeResult
import dev.omnesis.android.transport.dto.SourceSettingsMember
import dev.omnesis.android.transport.dto.SourceSettingsView
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The settings editor's rules beyond groups and drafts: what an inherited switch shows, the
 * checks made before a save, the gateway's refusals by setting, the resync a save asks for and
 * how its answer reads, and byte counts.
 */
class SourceSettingsRulesTest {
    private val flag = SourceSettingField(name = "flag", kind = "boolean", label = "Flag", change = "next-sync")
    private val limit = SourceSettingField(name = "limit", kind = "number", label = "Limit", min = 1.0, max = 500.0, integer = true)
    private val label = SourceSettingField(name = "label", kind = "string", label = "Label", change = "next-sync")
    private val tags = SourceSettingField(name = "tags", kind = "list", label = "Tags", advanced = true)
    private val folder = SourceSettingField(name = "folder", kind = "path", label = "Folder", scope = "member")

    private val view = SourceSettingsView(
        sourceId = "notes-synth:main",
        revision = "r1",
        fields = listOf(flag, limit, label, tags, folder),
        members = listOf(SourceSettingsMember("dev-1", "laptop-2", online = true), SourceSettingsMember("dev-2", "desk-1")),
    )

    private fun result(
        pending: Boolean = false,
        refused: SettingsResyncRefusal? = null,
        started: Boolean = false,
    ) = SourceSettingsChangeResult(view, resyncStarted = started, resyncPending = pending, resyncRefused = refused)

    // Inherited switches

    @Test fun a_three_way_switch_takes_a_position_only_from_its_own_value() {
        val inherited = SettingValue(JsonPrimitive(true), "type")
        assertEquals(SettingDraft.Unset, savedSettingInput(flag, inherited, SHARED_SETTINGS_SCOPE))
        assertEquals(true, inheritedSwitchValue(inherited, SHARED_SETTINGS_SCOPE))
        assertNull("leaving it on the inherited value is no change", nextSettingDraft(flag, inherited, SHARED_SETTINGS_SCOPE, null, SettingDraft.Unset))

        val own = SettingValue(JsonPrimitive(false), "source")
        assertEquals(SettingDraft.Flag(false), savedSettingInput(flag, own, SHARED_SETTINGS_SCOPE))
        assertNull(inheritedSwitchValue(own, SHARED_SETTINGS_SCOPE))

        val sharedOnDevice = SettingValue(JsonPrimitive(true), "source")
        assertEquals(SettingDraft.Unset, savedSettingInput(flag, sharedOnDevice, "dev-1"))
        assertEquals(true, inheritedSwitchValue(sharedOnDevice, "dev-1"))
        assertEquals(SettingDraft.Flag(true), savedSettingInput(flag, SettingValue(JsonPrimitive(true), "device"), "dev-1"))
    }

    @Test fun a_two_way_switch_about_to_inherit_shows_its_default() {
        val on = flag.copy(defaultValue = JsonPrimitive(true))
        assertEquals(SettingDraft.Flag(true), shownSettingInput(on, SettingValue(JsonPrimitive(false), "source"), SHARED_SETTINGS_SCOPE, SettingDraft.Unset))
        val off = flag.copy(defaultValue = JsonPrimitive(false))
        assertEquals(SettingDraft.Flag(false), shownSettingInput(off, SettingValue(JsonPrimitive(true), "source"), SHARED_SETTINGS_SCOPE, SettingDraft.Unset))
    }

    @Test fun an_edited_advanced_setting_keeps_the_advanced_settings_in_view() {
        assertFalse(advancedDrafted(view, mapOf(SHARED_SETTINGS_SCOPE to mapOf("label" to SettingDraft.Unset))))
        assertTrue(advancedDrafted(view, mapOf(SHARED_SETTINGS_SCOPE to mapOf("tags" to SettingDraft.Text("inbox")))))
    }

    // Checks before a save

    @Test fun checks_a_number_against_its_declaration() {
        fun problem(text: String) = settingValueProblem(limit, SettingDraft.Text(text))
        assertNull(problem("50"))
        assertNull("an empty value leaves the inherited one", problem(""))
        assertEquals("Limit must be a number", problem("many"))
        assertEquals("Limit must be a whole number", problem("2.5"))
        assertEquals("Limit must be at least 1", problem("0"))
        assertEquals("Limit must be at most 500", problem("501"))
    }

    @Test fun checks_text_against_its_declaration() {
        val code = SourceSettingField(name = "code", kind = "string", label = "Code", required = true, pattern = "^[A-Z]+$", maxLength = 4)
        assertNull(settingValueProblem(code, SettingDraft.Text("ABC")))
        assertEquals("Code is required", settingValueProblem(code, SettingDraft.Text("  ")))
        assertEquals("Code must be at most 4 characters", settingValueProblem(code, SettingDraft.Text("ABCDE")))
        assertEquals("Code is not in the expected form", settingValueProblem(code, SettingDraft.Text("ab")))
        assertEquals("Use capitals", settingValueProblem(code.copy(patternHint = "Use capitals"), SettingDraft.Text("ab")))
        assertNull("an uncompilable pattern is the gateway's to check", settingValueProblem(code.copy(pattern = "(["), SettingDraft.Text("ab")))
        val format = SourceSettingField(name = "format", kind = "select", label = "Format", options = listOf(SettingOption("plain", "Plain")))
        assertEquals("Choose one of the options for Format", settingValueProblem(format, SettingDraft.Text("rich")))
        assertNull(settingValueProblem(flag, SettingDraft.Flag(true)))
    }

    @Test fun problems_by_scope_skip_what_is_unset() {
        val problems = settingDraftProblems(
            view,
            mapOf(
                SHARED_SETTINGS_SCOPE to mapOf("limit" to SettingDraft.Text("0"), "label" to SettingDraft.Unset),
                "dev-1" to mapOf("folder" to SettingDraft.Text("/notes")),
            ),
        )
        assertEquals(mapOf(SHARED_SETTINGS_SCOPE to mapOf("limit" to "Limit must be at least 1")), problems)
    }

    // The gateway's refusals

    @Test fun a_validation_refusal_is_shown_under_the_settings_it_names() = runTest {
        val detail = Json.parseToJsonElement("""[{"path":"label","message":"must be shorter"},{"path":"elsewhere","message":"x"}]""")
        val drafts = mapOf(SHARED_SETTINGS_SCOPE to mapOf("label" to SettingDraft.Text("A very long label")))
        val outcome = saveSourceSettings(view, drafts, resync = false) {
            throw GatewayException.ServerError(400, "label: must be shorter", "VALIDATION_ERROR", detail)
        }
        outcome as SettingsSaveOutcome.Invalid
        assertEquals(SHARED_SETTINGS_SCOPE, outcome.scope)
        assertEquals(mapOf("label" to "must be shorter"), outcome.problems)
        assertEquals(drafts, outcome.remaining)

        val unnamed = saveSourceSettings(view, drafts, resync = false) {
            throw GatewayException.ServerError(400, "The configuration refused this change", "VALIDATION_ERROR")
        }
        assertTrue(unnamed is SettingsSaveOutcome.Failed)
    }

    // Resync

    @Test fun one_request_carries_the_resync_itself() {
        val one = listOf(SourceSettingsChange(deviceId = "dev-1", unset = listOf("folder")))
        assertEquals(listOf(SourceSettingsChange(deviceId = "dev-1", unset = listOf("folder"), resync = true)), settingsRequests(one, resync = true))
        val two = one + SourceSettingsChange(deviceId = "dev-2", unset = listOf("folder"))
        assertEquals(listOf(null, null, true), settingsRequests(two, resync = true).map { it.resync })
        assertEquals(two, settingsRequests(two, resync = false))
    }

    @Test fun a_resync_that_cannot_start_now_still_saves() = runTest {
        val drafts = mapOf(SHARED_SETTINGS_SCOPE to mapOf("label" to SettingDraft.Text("Home")))
        val pending = saveSourceSettings(view, drafts, resync = true) { result(pending = true) } as SettingsSaveOutcome.Saved
        assertTrue(pending.resyncPending)
        assertNull(pending.resyncRefused)
        val refusal = SettingsResyncRefusal("PUSH_ONLY", "Its data is only pushed to the gateway.")
        val refused = saveSourceSettings(view, drafts, resync = true) { result(refused = refusal) } as SettingsSaveOutcome.Saved
        assertEquals("Its data is only pushed to the gateway.", refused.resyncRefused)
        assertFalse(refused.resyncStarted)
    }

    @Test fun a_failed_resync_after_saved_values_is_not_a_failed_save() = runTest {
        val drafts = mapOf(
            SHARED_SETTINGS_SCOPE to mapOf("label" to SettingDraft.Text("Home")),
            "dev-1" to mapOf("folder" to SettingDraft.Text("/notes")),
        )
        val outcome = saveSourceSettings(view, drafts, resync = true) {
            if (it.resync == true) throw GatewayException.ServerError(409, "A move is under way", "BUSY") else result()
        }
        outcome as SettingsSaveOutcome.Saved
        assertEquals("A move is under way", outcome.resyncRefused)
    }

    @Test fun decodes_the_new_optional_fields() {
        val record = OmnesisJson.decodeFromString(SourceRecord.serializer(), """{"id":"a:b","type":"a","resyncModes":[],"hasSettings":false}""")
        assertEquals(false, record.hasSettings)
        assertNull(OmnesisJson.decodeFromString(SourceRecord.serializer(), """{"id":"a:b","type":"a"}""").hasSettings)
        val viewJson = """{"sourceId":"a:b","revision":"r1"}"""
        val changed = OmnesisJson.decodeFromString(
            SourceSettingsChangeResult.serializer(),
            """{"settings":$viewJson,"resyncPending":true,"resyncRefused":{"code":"PUSH_ONLY","message":"Only pushed."}}""",
        )
        assertTrue(changed.resyncPending)
        assertEquals(SettingsResyncRefusal("PUSH_ONLY", "Only pushed."), changed.resyncRefused)
        val old = OmnesisJson.decodeFromString(SourceSettingsChangeResult.serializer(), """{"settings":$viewJson}""")
        assertFalse(old.resyncPending)
        assertNull(old.resyncRefused)
        val field = OmnesisJson.decodeFromString(
            SourceSettingField.serializer(),
            """{"name":"code","kind":"string","pattern":"^[A-Z]+$","patternHint":"Capitals","maxLength":8}""",
        )
        assertEquals(8, field.maxLength)
        assertEquals("Capitals", field.patternHint)
    }

    // Byte counts

    @Test fun a_byte_count_shows_a_readable_size() {
        val bytes = SourceSettingField(name = "attachmentMaxSizeBytes", kind = "number", label = "Largest attachment")
        assertEquals("25 MB", settingByteSizeHint(bytes, SettingDraft.Text("26214400")))
        assertEquals("1.5 KB", settingByteSizeHint(bytes, SettingDraft.Text("1536")))
        assertEquals("512 bytes", settingByteSizeHint(bytes, SettingDraft.Text("512")))
        assertEquals("3 GB", byteSizeText(3.0 * 1024 * 1024 * 1024))
        assertNull(settingByteSizeHint(bytes, SettingDraft.Text("a lot")))
        assertNull(settingByteSizeHint(limit, SettingDraft.Text("26214400")))
        // A declared unit decides, whatever the setting is called.
        val declared = SourceSettingField(name = "cap", kind = "number", label = "Cap", unit = "bytes")
        assertEquals("1.5 KB", settingByteSizeHint(declared, SettingDraft.Text("1536")))
        val undeclared = SourceSettingField(name = "maxBytes", kind = "number", label = "Max", unit = "items")
        assertNull(settingByteSizeHint(undeclared, SettingDraft.Text("1536")))
    }
}
