// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.SHARED_SETTINGS_SCOPE
import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.SettingDrafts
import dev.omnesis.android.transport.SettingsSaveOutcome
import dev.omnesis.android.transport.canUseInheritedValue
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.GatewayClient
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SettingValue
import dev.omnesis.android.transport.dto.SourceSettingsChange
import dev.omnesis.android.transport.dto.SourceSettingsView
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.isEditableSetting
import dev.omnesis.android.transport.isThreeWaySwitch
import dev.omnesis.android.transport.nextSettingDraft
import dev.omnesis.android.transport.resyncSettingLabels
import dev.omnesis.android.transport.saveSourceSettings
import dev.omnesis.android.transport.settingChanges
import dev.omnesis.android.transport.tls.PinnedOkHttp
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import java.io.File

/**
 * The source settings screen's transport and save rules against a live gateway: the view the
 * screen reads, a save made through [saveSourceSettings], the refusals it has to tell apart, and
 * clearing a value back to the inherited one. The synthetic GitHub source reads no attachments
 * and has a setting that defines it; the synthetic Gmail source reads attachments.
 *
 * Boot the gateway and run via `scripts/run-android-e2e.sh`; without it every case self-skips.
 */
class SourceSettingsLiveE2ETest {

    @Serializable
    private data class Config(
        val gatewayURL: String,
        val apiToken: String,
        val tlsFingerprint: String? = null,
    )

    private lateinit var gateway: GatewayClient
    private lateinit var admin: AdminClient

    @Before
    fun setUp() {
        assumeTrue(
            "live-gateway E2E not enabled — run via scripts/run-android-e2e.sh",
            System.getProperty("omnesis.android.e2e") == "1",
        )
        val file = File(CONFIG_PATH)
        assumeTrue("no live-gateway config at $CONFIG_PATH", file.exists())
        val cfg = OmnesisJson.decodeFromString<Config>(file.readText())
        val http = GatewayHttp(PinnedOkHttp.build(cfg.tlsFingerprint), cfg.gatewayURL, cfg.apiToken)
        gateway = GatewayClient(http)
        admin = AdminClient(http)
    }

    private suspend fun save(view: SourceSettingsView, drafts: SettingDrafts, sourceId: String): SettingsSaveOutcome =
        saveSourceSettings(view, drafts, resync = false) { admin.patchSourceSettings(sourceId, it) }

    private suspend fun refusal(sourceId: String, change: SourceSettingsChange): GatewayException.ServerError? =
        try {
            admin.patchSourceSettings(sourceId, change)
            null
        } catch (e: GatewayException.ServerError) {
            e
        }

    @Test
    fun settings_are_advertised_and_describe_each_setting() = runBlocking {
        assertTrue("the gateway advertises source settings", gateway.status().sourceSettings)

        val view = admin.sourceSettings(SETTINGS_SOURCE)
        assertEquals(SETTINGS_SOURCE, view.sourceId)
        assertEquals("declared", view.providerSettings)
        assertTrue("the hosting collector is listed", view.members.isNotEmpty())
        val fields = view.fields.associateBy { it.name }
        assertEquals("omnesis", fields["syncInterval"]?.owner)
        assertEquals("next-sync", fields["syncInterval"]?.change)
        assertEquals("resync", fields["maxAge"]?.change)
        val fixed = fields.getValue("accountLabel")
        assertEquals("fixed", fixed.readOnly)
        assertFalse(isEditableSetting(fixed))
        assertNull("a source that reads no attachments has no attachment settings", fields["extractAttachments"])

        val mail = admin.sourceSettings(ATTACHMENT_SOURCE)
        val attachments = mail.fields.firstOrNull { it.name == "extractAttachments" }
        assertEquals("omnesis", attachments?.owner)
        assertEquals("resync", attachments?.change)
    }

    @Test
    fun a_save_goes_through_the_editor_and_a_stale_revision_is_refused() = runBlocking {
        val before = admin.sourceSettings(SETTINGS_SOURCE)
        val field = before.fields.first { it.name == "syncInterval" }
        val original = before.shared["syncInterval"]
        fun edit(text: String): SettingDrafts {
            val draft = nextSettingDraft(field, original, SHARED_SETTINGS_SCOPE, null, SettingDraft.Text(text))
            assertNotNull("typing a new value is a change", draft)
            return mapOf(SHARED_SETTINGS_SCOPE to mapOf("syncInterval" to draft!!))
        }

        val saved = save(before, edit("6h"), SETTINGS_SOURCE)
        if (saved !is SettingsSaveOutcome.Saved) fail("the change saves: $saved")
        saved as SettingsSaveOutcome.Saved
        assertEquals(SettingValue(JsonPrimitive("6h"), "source"), saved.settings.shared["syncInterval"])
        val reread = admin.sourceSettings(SETTINGS_SOURCE)
        assertEquals(JsonPrimitive("6h"), reread.shared["syncInterval"]?.value)
        assertNotEquals("a saved change moves the revision", before.revision, reread.revision)

        // The editor still holds the view read before the save.
        val stale = save(before, edit("3h"), SETTINGS_SOURCE)
        assertTrue("a stale revision is told apart: $stale", stale is SettingsSaveOutcome.Changed)
        assertEquals(edit("3h"), (stale as SettingsSaveOutcome.Changed).remaining)
        val kept = admin.sourceSettings(SETTINGS_SOURCE)
        assertEquals("a refused change saves nothing", JsonPrimitive("6h"), kept.shared["syncInterval"]?.value)

        val restore = if (original?.origin == "source") {
            SourceSettingsChange(revision = kept.revision, set = mapOf("syncInterval" to (original.value ?: JsonNull)))
        } else {
            SourceSettingsChange(revision = kept.revision, unset = listOf("syncInterval"))
        }
        admin.patchSourceSettings(SETTINGS_SOURCE, restore)
        Unit
    }

    @Test
    fun a_fixed_setting_an_invalid_value_and_an_unknown_name_are_refused() = runBlocking {
        val before = admin.sourceSettings(SETTINGS_SOURCE)
        fun change(set: Map<String, JsonElement>) = SourceSettingsChange(revision = before.revision, set = set)

        val fixed = refusal(SETTINGS_SOURCE, change(mapOf("accountLabel" to JsonPrimitive("Workshop"))))
        assertEquals(409, fixed?.status)
        assertEquals("SETTING_FIXED", fixed?.code)
        val invalid = refusal(SETTINGS_SOURCE, change(mapOf("syncInterval" to JsonPrimitive("soon"))))
        assertEquals(400, invalid?.status)
        assertEquals("VALIDATION_ERROR", invalid?.code)
        assertTrue("the gateway's own reason reaches the screen", invalid?.body.orEmpty().contains("duration"))
        val unknown = refusal(SETTINGS_SOURCE, change(mapOf("extractAttachments" to JsonPrimitive(false))))
        assertEquals("UNKNOWN_SETTING", unknown?.code)
        assertEquals("a refused change saves nothing", before.revision, admin.sourceSettings(SETTINGS_SOURCE).revision)
    }

    @Test
    fun a_resync_is_suggested_and_values_clear_back_to_the_inherited_one() = runBlocking {
        val before = admin.sourceSettings(ATTACHMENT_SOURCE)
        val byName = before.fields.associateBy { it.name }
        val maxAge = byName.getValue("maxAge")
        val extract = byName.getValue("extractAttachments")
        assertTrue("reading attachments can be left to the source", isThreeWaySwitch(extract))
        val edits: SettingDrafts = mapOf(
            SHARED_SETTINGS_SCOPE to mapOf(
                "maxAge" to SettingDraft.Text("2y"),
                "extractAttachments" to SettingDraft.Flag(false),
            ),
        )
        assertEquals(setOf(maxAge.label, extract.label), resyncSettingLabels(before, edits).toSet())
        val result = admin.patchSourceSettings(ATTACHMENT_SOURCE, settingChanges(before, edits).single())
        assertEquals(setOf("maxAge", "extractAttachments"), result.resyncSuggested.toSet())
        assertFalse("nothing is read again unless asked", result.resyncStarted)
        assertEquals(SettingValue(JsonPrimitive("2y"), "source"), result.settings.shared["maxAge"])
        assertEquals(JsonPrimitive(false), result.settings.shared["extractAttachments"]?.value)

        val edited = result.settings
        assertTrue(canUseInheritedValue(maxAge, edited.shared["maxAge"], SHARED_SETTINGS_SCOPE))
        val cleared = save(
            edited,
            mapOf(SHARED_SETTINGS_SCOPE to mapOf("maxAge" to SettingDraft.Unset, "extractAttachments" to SettingDraft.Unset)),
            ATTACHMENT_SOURCE,
        )
        if (cleared !is SettingsSaveOutcome.Saved) fail("clearing saves: $cleared")
        cleared as SettingsSaveOutcome.Saved
        assertNotEquals("source", cleared.settings.shared["maxAge"]?.origin)
        assertNotEquals("source", cleared.settings.shared["extractAttachments"]?.origin)
    }

    private companion object {
        const val CONFIG_PATH = "/tmp/omnesis-android-e2e-config.json"
        const val SETTINGS_SOURCE = "github:john-smith"
        const val ATTACHMENT_SOURCE = "gmail:john.smith@example.com"
    }
}
