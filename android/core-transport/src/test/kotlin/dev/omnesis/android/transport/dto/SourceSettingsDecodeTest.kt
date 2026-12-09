// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import dev.omnesis.android.transport.isEditableSetting
import dev.omnesis.android.transport.isKnownSettingKind
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** `GET /admin/sources/:id/settings` and the `sourceSettings` capability, as this build reads them. */
class SourceSettingsDecodeTest {

    private val json = """
        {
          "sourceId": "notes-synth:main",
          "type": "notes-synth",
          "accountId": "main",
          "revision": "r1",
          "providerSettings": "declared",
          "futureTopLevel": {"anything": true},
          "fields": [
            {"name": "folder", "kind": "path", "label": "Folder", "help": "Where the notes live.",
             "required": true, "scope": "member", "change": "fixed", "owner": "source", "readOnly": "fixed"},
            {"name": "includeArchived", "kind": "boolean", "label": "Include archived", "change": "resync",
             "owner": "source", "futureKey": 3},
            {"name": "tags", "kind": "list", "label": "Tags", "of": {"kind": "string", "label": "Tag"},
             "change": "next-sync", "owner": "source", "advanced": true, "default": ["inbox"]},
            {"name": "mode", "kind": "select", "label": "Mode", "options": [{"value": "fast", "label": "Fast"}, {"value": "full"}],
             "default": "fast", "owner": "source"},
            {"name": "token", "kind": "secret", "label": "Token", "owner": "source"},
            {"name": "window", "kind": "duration-range", "label": "Window", "owner": "source", "readOnly": "unknown-kind"},
            {"name": "maxAge", "kind": "string", "label": "Keep for", "owner": "omnesis", "change": "next-sync"}
          ],
          "shared": {
            "includeArchived": {"value": true, "origin": "source"},
            "tags": {"value": ["inbox", "work"], "origin": "type"},
            "token": {"origin": "source", "secretSet": true},
            "maxAge": {"value": "90d", "origin": "retention", "futureValueKey": 1}
          },
          "members": [
            {"deviceId": "dev-1", "name": "laptop-2", "online": true, "values": {"folder": {"value": "/notes", "origin": "device"}}}
          ]
        }
    """.trimIndent()

    @Test fun decodes_the_view_and_tolerates_unknown_keys_and_kinds() {
        val view = OmnesisJson.decodeFromString<SourceSettingsView>(json)
        assertEquals("r1", view.revision)
        assertEquals(7, view.fields.size)
        val byName = view.fields.associateBy { it.name }
        assertEquals("member", byName.getValue("folder").scope)
        assertEquals("fixed", byName.getValue("folder").readOnly)
        assertEquals(JsonArray(listOf(JsonPrimitive("inbox"))), byName.getValue("tags").defaultValue)
        assertEquals("string", byName.getValue("tags").of?.kind)
        assertEquals(listOf("Fast", "full"), byName.getValue("mode").options.map { it.label })
        assertEquals("duration-range", byName.getValue("window").kind)
        assertEquals(true, view.shared.getValue("token").secretSet)
        assertNull(view.shared.getValue("token").value)
        assertEquals("retention", view.shared.getValue("maxAge").origin)
        assertEquals("laptop-2", view.members.single().name)
        assertEquals("/notes", (view.members.single().values.getValue("folder").value as JsonPrimitive).content)
    }

    @Test fun an_unknown_kind_is_shown_but_not_editable() {
        val view = OmnesisJson.decodeFromString<SourceSettingsView>(json)
        val byName = view.fields.associateBy { it.name }
        assertFalse(isKnownSettingKind(byName.getValue("window")))
        assertFalse(isEditableSetting(byName.getValue("window")))
        // A kind this build does not know is read-only even when the gateway did not say so.
        assertFalse(isEditableSetting(byName.getValue("window").copy(readOnly = null)))
        assertFalse(isEditableSetting(byName.getValue("tags").copy(of = SettingElement("color"))))
        assertFalse(isEditableSetting(byName.getValue("folder")))
        assertTrue(isEditableSetting(byName.getValue("tags")))
        assertTrue(isEditableSetting(byName.getValue("token")))
    }

    @Test fun change_result_decodes_with_defaults() {
        val result = OmnesisJson.decodeFromString<SourceSettingsChangeResult>(
            """{"settings":{"sourceId":"notes-synth:main","revision":"r2"},"resyncSuggested":["includeArchived"]}""",
        )
        assertEquals("r2", result.settings.revision)
        assertEquals(listOf("includeArchived"), result.resyncSuggested)
        assertFalse(result.resyncStarted)
    }

    @Test fun the_capability_gates_the_editor() {
        fun status(caps: String?) = OmnesisJson.decodeFromString<StatusSnapshot>(
            if (caps == null) "{}" else """{"capabilities":$caps}""",
        )
        assertFalse(status(null).sourceSettings)
        assertFalse(status("""{}""").sourceSettings)
        assertTrue(status("""{"sourceSettings":{"min":1,"max":1}}""").sourceSettings)
        assertTrue(status("""{"sourceSettings":{"min":1,"max":3}}""").sourceSettings)
        assertFalse(status("""{"sourceSettings":{"min":2,"max":3}}""").sourceSettings)
        assertFalse(status("""{"sourceSettings":true}""").sourceSettings)
        assertFalse(status("""{"sourceSettings":{"min":"1","max":"1"}}""").sourceSettings)
    }
}
