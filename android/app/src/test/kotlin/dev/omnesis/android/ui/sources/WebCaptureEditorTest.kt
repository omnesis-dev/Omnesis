// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.ExcludeDomainResult
import dev.omnesis.android.transport.dto.WebCapturePause
import dev.omnesis.android.transport.dto.WebCapturePolicy
import dev.omnesis.android.transport.dto.WebCaptureScreenshots
import dev.omnesis.android.ui.common.Loadable
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebCaptureEditorTest {
    private class Gateway(var held: WebCapturePolicy = WebCapturePolicy()) : WebCaptureGateway {
        var failure: Exception? = null
        var paused = false
        val pauses = mutableListOf<Long?>()

        private fun answer(next: WebCapturePolicy): WebCapturePolicy {
            failure?.let { throw it }
            held = next
            return next
        }

        override suspend fun policy() = answer(held)
        override suspend fun sourcePaused(sourceId: String) = paused
        override suspend fun pause(until: Long?): WebCapturePolicy {
            pauses += until
            return answer(held.copy(pause = WebCapturePause(until)))
        }
        override suspend fun resume() = answer(held.copy(pause = null))
        override suspend fun exclude(domain: String, purge: Boolean) =
            ExcludeDomainResult(answer(held.copy(excludedDomains = held.excludedDomains + domain)), purged = if (purge) 3 else 0)
        override suspend fun include(domain: String) = answer(held.copy(excludedDomains = held.excludedDomains - domain))
        override suspend fun setScreenshots(enabled: Boolean) = answer(held.copy(screenshots = WebCaptureScreenshots(enabled)))
    }

    private fun WebCaptureEditor.ui() = (state.value as Loadable.Content).value

    @Test
    fun a_timed_pause_ends_that_long_from_now_and_an_open_one_has_no_end() = runTest {
        val gateway = Gateway()
        val editor = WebCaptureEditor("web:local", gateway) { 1_000 }
        editor.load()
        editor.pause(500)
        editor.pause(null)
        assertEquals(listOf(1_500L, null), gateway.pauses)
        assertEquals(WebCapturePause(null), editor.ui().policy.pause)
        editor.resume()
        assertNull(editor.ui().policy.pause)
    }

    @Test
    fun an_exclusion_says_how_many_pages_went_only_when_asked_to_delete_them() = runTest {
        val editor = WebCaptureEditor("web:local", Gateway())
        editor.load()
        editor.exclude("news.example.com", purge = false)
        assertEquals(WebCaptureNote.Excluded("news.example.com", null), editor.ui().note)
        editor.exclude("shop.example.com", purge = true)
        assertEquals(WebCaptureNote.Excluded("shop.example.com", 3), editor.ui().note)
        editor.include("news.example.com")
        assertEquals(listOf("shop.example.com"), editor.ui().policy.excludedDomains)
        assertEquals(WebCaptureNote.Included("news.example.com"), editor.ui().note)
    }

    @Test
    fun a_refused_change_keeps_the_gateways_policy_and_says_why() = runTest {
        val gateway = Gateway(WebCapturePolicy(screenshots = WebCaptureScreenshots(enabled = false)))
        val editor = WebCaptureEditor("web:local", gateway)
        editor.load()
        gateway.failure = GatewayException.ServerError(409, "Pair a browser before changing its capture settings", "CONFLICT")
        assertFalse(editor.setScreenshots(true))
        assertEquals("Pair a browser before changing its capture settings", editor.ui().error)
        assertEquals(false, editor.ui().policy.screenshots?.enabled)
        assertFalse(editor.ui().busy)
        gateway.failure = null
        assertTrue(editor.setScreenshots(true))
        assertNull(editor.ui().error)
        assertEquals(true, editor.ui().policy.screenshots?.enabled)
    }

    @Test
    fun a_paused_source_is_told_apart_from_a_capture_pause() = runTest {
        val editor = WebCaptureEditor("web:local", Gateway().apply { paused = true })
        editor.load()
        assertTrue(editor.ui().sourcePaused)
    }

    @Test
    fun a_policy_that_cannot_be_read_is_an_error_not_an_empty_policy() = runTest {
        val editor = WebCaptureEditor("web:local", Gateway().apply { failure = GatewayException.Forbidden() })
        editor.load()
        assertTrue(editor.state.value is Loadable.Error)
    }
}
