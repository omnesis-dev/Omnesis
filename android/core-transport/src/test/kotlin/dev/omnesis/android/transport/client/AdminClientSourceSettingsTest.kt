// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.SETTINGS_CHANGED
import dev.omnesis.android.transport.dto.SourceSettingsChange
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/** The routes and bodies of a source's settings (OkHttp MockWebServer). */
class AdminClientSourceSettingsTest {
    private lateinit var server: MockWebServer

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun client() = AdminClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    @Test fun reads_the_settings() = runTest {
        server.enqueue(MockResponse().setBody("""{"sourceId":"notes-synth:main","revision":"r1","fields":[]}"""))
        assertEquals("r1", client().sourceSettings("notes-synth:main").revision)
        server.takeRequest().also {
            assertEquals("GET", it.method)
            assertEquals("/admin/sources/notes-synth:main/settings", it.path)
        }
    }

    @Test fun patches_only_what_is_named() = runTest {
        server.enqueue(MockResponse().setBody("""{"settings":{"sourceId":"notes-synth:main","revision":"r2"},"resyncSuggested":[],"resyncStarted":true}"""))
        val result = client().patchSourceSettings(
            "notes-synth:main",
            SourceSettingsChange(revision = "r1", deviceId = "dev-1", set = mapOf("folder" to JsonPrimitive("/notes")), resync = true),
        )
        assertEquals(true, result.resyncStarted)
        server.takeRequest().also {
            assertEquals("PATCH", it.method)
            assertEquals("/admin/sources/notes-synth:main/settings", it.path)
            assertEquals("""{"revision":"r1","deviceId":"dev-1","set":{"folder":"/notes"},"resync":true}""", it.body.readUtf8())
        }
    }

    @Test fun a_stale_revision_surfaces_its_code() = runTest {
        server.enqueue(MockResponse().setResponseCode(409).setBody("""{"error":"settings changed","code":"SETTINGS_CHANGED"}"""))
        val error = runCatching {
            client().patchSourceSettings("notes-synth:main", SourceSettingsChange(revision = "r0", unset = listOf("label")))
        }.exceptionOrNull() as GatewayException.ServerError
        assertEquals(SETTINGS_CHANGED, error.code)
        assertEquals("""{"revision":"r0","unset":["label"]}""", server.takeRequest().body.readUtf8())
    }
}
