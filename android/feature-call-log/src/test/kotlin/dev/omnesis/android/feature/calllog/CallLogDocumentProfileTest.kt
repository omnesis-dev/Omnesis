// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.calllog

import dev.omnesis.android.transport.client.DocumentsClient
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayHttp
import java.io.IOException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The profile the phone declares for its call log, as the gateway's
 * `sourceDocumentProfilesBody` schema names its fields, and the rule that it
 * is sent once per app process.
 */
class CallLogDocumentProfileTest {

    private lateinit var server: MockWebServer
    private val logged = mutableListOf<String>()

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun documents() = DocumentsClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    private fun publisher() = CallLogProfilePublisher(log = { logged += it })

    private suspend fun CallLogProfilePublisher.publishTo(documents: DocumentsClient) =
        publish { entries -> documents.publishProfiles(entries) }

    private fun accepted() = MockResponse().setBody("""{"ok":true,"count":1,"skipped":0}""")

    @Test
    fun theBodyIsTheGatewaysProfileShapeAndClaimsWhatADayDocumentCarries() = runTest {
        server.enqueue(accepted())
        publisher().publishTo(documents())

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertTrue(request.path!!.endsWith("/admin/source-document-profiles"))
        val expected = """
            {"entries":[{
              "sourceType":"android-call-log",
              "outputRevision":1,
              "profile":{
                "documentTypes":["call-log"],
                "personRoles":["participant"],
                "items":{"noun":"call","authored":true,"threaded":false,"flags":["fromSelf"]},
                "metadataFields":[
                  {"path":"extra.callCount","type":"number","description":"Calls placed or received on the day this document covers."},
                  {"path":"extra.totalDurationSeconds","type":"number","description":"Seconds spent on connected calls that day; missed calls contribute nothing."}
                ]
              }
            }]}
        """.trimIndent()
        assertEquals(
            OmnesisJson.parseToJsonElement(expected),
            OmnesisJson.parseToJsonElement(request.body.readUtf8()),
        )
    }

    @Test
    fun everyDeclaredFieldIsOneTheNormalizerWrites() {
        val day = CallLogNormalizer.buildDayDocument(
            rows = emptyList(),
            date = java.time.LocalDate.parse("2026-03-14"),
            providerId = CallLogSource.PROVIDER_ID,
            sourceId = CallLogSyncCoordinator.SOURCE_ID,
        )
        val profile = CallLogDocumentProfile.entry.profile
        assertEquals(listOf(day.metadata.documentType), profile.documentTypes)
        assertEquals(day.metadata.people!!.map { it.role }.distinct(), profile.personRoles)
        val written = day.metadata.extra!!.jsonObject.keys
        assertEquals(emptyList<String>(), profile.metadataFields.map { it.path.removePrefix("extra.") } - written)
    }

    @Test
    fun anAcceptedProfileIsNotSentAgainInTheSameProcess() = runTest {
        server.enqueue(accepted())
        val publisher = publisher()
        val documents = documents()

        publisher.publishTo(documents)
        publisher.publishTo(documents)
        publisher.publishTo(documents)

        assertEquals(1, server.requestCount)
        assertTrue(logged.isEmpty())
    }

    @Test
    fun aGatewayWithoutTheRouteIsAskedOnceAndLoggedOnce() = runTest {
        server.enqueue(MockResponse().setResponseCode(404))
        val publisher = publisher()
        val documents = documents()

        publisher.publishTo(documents)
        publisher.publishTo(documents)

        assertEquals(1, server.requestCount)
        assertEquals(1, logged.size)
    }

    @Test
    fun aTokenWithoutTheAuthorityIsAskedOnceAndLoggedOnce() = runTest {
        server.enqueue(MockResponse().setResponseCode(403).setBody("""{"error":"Forbidden: write:* scope required","code":"FORBIDDEN"}"""))
        val publisher = publisher()
        val documents = documents()

        publisher.publishTo(documents)
        publisher.publishTo(documents)

        assertEquals(1, server.requestCount)
        assertEquals(1, logged.size)
    }

    @Test
    fun aGatewayThatCouldNotAnswerIsAskedAgainOnTheNextPass() = runTest {
        server.enqueue(MockResponse().setResponseCode(503))
        server.enqueue(MockResponse().setResponseCode(429))
        server.enqueue(accepted())
        val publisher = publisher()
        val documents = documents()

        publisher.publishTo(documents)
        publisher.publishTo(documents)
        publisher.publishTo(documents)
        publisher.publishTo(documents)

        assertEquals(3, server.requestCount)
        assertTrue(logged.isEmpty())
    }

    @Test
    fun aFailureToSendNeverReachesTheCaller() = runTest {
        val publisher = publisher()
        publisher.publish { throw IOException("connection reset") }
        publisher.publish { throw IllegalStateException("unexpected") }
        assertTrue(logged.isEmpty())
    }
}
