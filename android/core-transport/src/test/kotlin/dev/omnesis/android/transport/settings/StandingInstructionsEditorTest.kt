// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StandingInstructionsEditorTest {
    private val gateway = FakeSettingsGateway()
    private val editor = StandingInstructionsEditor()
    private val state get() = editor.state.value

    @After fun tearDown() = gateway.close()

    private fun file(content: String, version: String) =
        reply("""{"exists":true,"content":"$content","updatedAt":"$version","maxBytes":64}""")

    @Test fun a_save_lost_to_another_one_keeps_the_draft_and_replaces_the_new_version_next() = runTest {
        gateway.on("GET /admin/instructions", file("Old", "1"), file("Theirs", "2"))
        gateway.on("PUT /admin/instructions", reply("""{"error":"changed"}""", 409), file("Mine", "3"))
        editor.load(gateway.client)
        editor.type("Mine")
        editor.save(gateway.client)
        assertEquals("Mine", state.text)
        assertTrue(state.conflicted)
        assertTrue(state.canSave)
        assertFalse(state.saved)
        editor.save(gateway.client)
        assertEquals("""PUT /admin/instructions {"content":"Mine","expectedUpdatedAt":"2"}""", gateway.last)
        assertTrue(state.saved)
        assertFalse(state.conflicted)
        assertFalse(state.dirty)
    }

    @Test fun a_read_keeps_a_draft_and_says_the_file_changed() = runTest {
        gateway.on("GET /admin/instructions", file("Old", "1"), file("Theirs", "2"))
        editor.load(gateway.client)
        editor.type("Mine")
        editor.load(gateway.client)
        assertEquals("Mine", state.text)
        assertTrue(state.conflicted)
        editor.discard()
        assertFalse(state.dirty)
    }

    @Test fun a_failed_save_keeps_the_draft() = runTest {
        gateway.on("GET /admin/instructions", reply("""{"exists":false,"maxBytes":64}"""))
        gateway.on("PUT /admin/instructions", dropped())
        editor.load(gateway.client)
        assertFalse(state.editable)
        editor.beginWriting()
        editor.type("Short answers")
        editor.save(gateway.client)
        assertNotNull(state.failure)
        assertEquals("Short answers", state.text)
        assertTrue(state.dirty)
        editor.type("é".repeat(33))
        assertTrue(state.overLimit)
        assertFalse(state.canSave)
    }

    @Test fun a_file_whose_content_is_not_served_cannot_be_overwritten() = runTest {
        gateway.on("GET /admin/instructions", reply("""{"exists":true,"problem":"too-large","updatedAt":"1"}"""))
        editor.load(gateway.client)
        assertFalse(state.editable)
        assertFalse(state.canSave)
    }
}
