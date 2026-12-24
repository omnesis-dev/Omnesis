// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.ConfigNode
import dev.omnesis.android.transport.dto.GatewayConfiguration
import dev.omnesis.android.transport.dto.OmnesisJson
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val SCHEMA = """{"path":[],"kind":"object","children":[
  {"key":"search","path":["search"],"kind":"object","children":[
    {"key":"maxResults","path":["search","maxResults"],"kind":"number","constraints":{"int":true,"min":1,"max":50}},
    {"key":"cacheTtl","path":["search","cacheTtl"],"kind":"duration"}]},
  {"key":"limits","path":["limits"],"kind":"record","value":{"path":["limits","*"],"kind":"object","children":[
    {"key":"perDay","path":["limits","*","perDay"],"kind":"number"}]}},
  {"key":"models","path":["models"],"kind":"object","ownedBy":{"page":"models"},"children":[]},
  {"key":"sources","path":["sources"],"kind":"record"},
  {"key":"apiToken","path":["apiToken"],"kind":"string"}]}"""

class ConfigDraftTest {
    private val gateway = FakeSettingsGateway()
    private val schema = OmnesisJson.decodeFromString<ConfigNode>(SCHEMA)
    private val results = schema.children!![0].children!![0]
    private val ttl = schema.children!![0].children!![1]
    private val path = listOf("search", "maxResults")

    @After fun tearDown() = gateway.close()

    private fun draft(config: String, version: Int = 1) = ConfigDraft(configuration(config, version))

    private fun configuration(config: String, version: Int) =
        OmnesisJson.decodeFromString<GatewayConfiguration>("""{"config":$config,"version":$version}""")

    @Test fun only_what_was_touched_is_patched() {
        val draft = draft("""{"search":{"maxResults":10,"cacheTtl":"5m"},"unknown":true}""")
            .type(path, results, "20")
            .clear(listOf("search", "cacheTtl"))
            .set(listOf("limits", "mail"), JsonObject(emptyMap()))
            .set(listOf("limits", "mail", "perDay"), JsonPrimitive(5))
        assertTrue(draft.canSave)
        assertEquals(listOf("mail"), draft.keys(listOf("limits")))
        assertEquals(
            OmnesisJson.parseToJsonElement("""{"search":{"maxResults":20,"cacheTtl":null},"limits":{"mail":{"perDay":5}}}"""),
            draft.patch,
        )
        // Going back to what is saved leaves nothing to send.
        assertFalse(draft.type(path, results, "10").changes.any { it.path == path })
    }

    @Test fun text_the_setting_does_not_take_is_kept_and_blocks_the_save() {
        for (text in listOf("0", "51", "2.5", "many")) {
            val draft = draft("{}").type(path, results, text)
            assertEquals(text, draft.rejected[path])
            assertFalse(draft.canSave)
        }
        for (text in listOf("5m", "1.5 h", "unlimited", "3M", "90")) assertNotNull(text, ttl.parse(text))
        for (text in listOf("soon", "5 weeks", "-5m")) assertNull(text, ttl.parse(text))
    }

    @Test fun a_change_made_elsewhere_keeps_the_edits_that_still_matter() {
        val draft = draft("""{"a":1,"b":2}""").set(listOf("a"), JsonPrimitive(5)).clear(listOf("b"))
            .rebase(configuration("""{"a":5,"b":3}""", 2))
        assertEquals(listOf(listOf("b")), draft.changes.map { it.path })
        assertEquals(2, draft.version)
    }

    @Test fun the_editor_leaves_out_what_other_screens_own_and_hides_credentials() {
        assertEquals(listOf("search", "limits", "apiToken"), schema.editableChildren.map { it.key })
        assertTrue(schema.children!!.last().sensitive)
        assertEquals(listOf(path), schema.settings(emptyList(), "results").map { it.path })
        assertEquals(2, schema.settings(emptyList(), "search").size)
        assertEquals("Max HTTP retries", humanizeConfigKey("maxHttpRetries"))
    }

    @Test fun a_refused_save_names_the_setting_and_keeps_the_edits() = runTest {
        val editor = editing()
        gateway.on(
            "PATCH /admin/config",
            reply("""{"error":"Invalid","detail":[{"path":"/search/maxResults","message":"Too many"}]}""", 400),
        )
        editor.review(gateway.client)
        assertTrue(editor.state.value.reviewing)
        editor.save(gateway.client)
        val state = editor.state.value
        assertEquals("Too many", state.problem(path))
        assertNotNull(state.failure)
        assertEquals(true, state.draft?.dirty)
        assertFalse(state.saved)
        assertTrue(ConfigDraft.problems(GatewayException.NotFound("gone")).isEmpty())
    }

    @Test fun a_change_made_since_the_review_is_shown_before_anything_is_written() = runTest {
        val editor = editing()
        editor.review(gateway.client)
        gateway.on("GET /admin/config", reply("""{"config":{"search":{"cacheTtl":"1h"}},"version":2}"""))
        editor.save(gateway.client)
        val state = editor.state.value
        assertTrue(state.changedElsewhere)
        assertFalse(state.reviewing)
        assertEquals(JsonPrimitive(20), state.draft?.value(path))
        assertFalse(gateway.asked.any { it.startsWith("PATCH") })
    }

    @Test fun a_save_leaves_nothing_to_save() = runTest {
        val editor = editing()
        gateway.on("PATCH /admin/config", reply("""{"config":{"search":{"maxResults":20}},"version":2}"""))
        editor.save(gateway.client)
        assertEquals("""PATCH /admin/config {"search":{"maxResults":20}}""", gateway.last)
        assertTrue(editor.state.value.saved)
        assertEquals(false, editor.state.value.draft?.dirty)
        assertEquals(2, editor.state.value.draft?.version)
    }

    private suspend fun editing(): ConfigurationEditor {
        gateway.on("GET /admin/config/schema", reply(SCHEMA))
        gateway.on("GET /admin/config", reply("""{"config":{},"version":1}"""))
        return ConfigurationEditor().apply {
            load(gateway.client)
            edit { type(path, results, "20") }
        }
    }
}
