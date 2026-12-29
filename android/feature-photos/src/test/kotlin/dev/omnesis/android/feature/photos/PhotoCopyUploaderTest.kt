// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import dev.omnesis.android.transport.client.DocumentsClient
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayHttp
import java.io.File
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Which photos get a small copy, when, and what each answer of the gateway does to the rest. */
class PhotoCopyUploaderTest {
    @get:Rule val folder = TemporaryFolder()

    private lateinit var server: MockWebServer
    private val settings = PhotosSettings(InMemoryKeyValueStore())
    private var now: Instant = Instant.ofEpochSecond(10_000)
    private var library = listOf<PhotoAssetRef>()
    private var status: ImageSearchStatus? = ImageSearchStatus("off")
    private var imageUnderstanding = true
    private var permitted = true
    private var unmetered = true
    private var generation = 0L
    private var waitsForUnmetered = 0
    private var synced = PhotosSynced(steady(upTo = 10_000), writeEpoch = 1)
    private val encoded = mutableListOf<String>()
    private var encode: (PhotoAssetRef) -> SmallCopy? = { SmallCopy(byteArrayOf(1), 768, 512) }

    /** Answers by photo id; anything not named is accepted. */
    private val answers = mutableMapOf<String, () -> MockResponse>()
    private val uploads = java.util.Collections.synchronizedList(mutableListOf<String>())
    private var deleteAnswer = MockResponse().setBody("""{"deleted":2}""")

    @Before fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.method == "DELETE") return deleteAnswer
                val body = OmnesisJson.parseToJsonElement(request.body.readUtf8()).jsonObject
                val id = body["externalId"]!!.jsonPrimitive.content
                uploads += id
                return answers[id]?.invoke() ?: MockResponse().setBody("""{"ok":true}""")
            }
        }
        server.start()
        settings.photosEnabled = true
        settings.turnOnCopies(Instant.ofEpochSecond(5_000))
    }

    @After fun tearDown() { server.shutdown() }

    private fun steady(upTo: Long) = PhotosCursor(phase = PhotosPhase.STEADY, lastAssetId = "999", lastAssetDateAddedSec = upTo)

    private fun photo(id: Int, added: Long = 100L + id, modified: Long = added) =
        PhotoAssetRef("$id", added, modified, false, "content://media/external/images/media/$id")

    private fun uploader(deviceId: String = "phone-1", imageSearch: suspend () -> ImageSearchStatus? = { status }) = PhotoCopyUploader(
        settings = settings,
        ledger = PhotoCopyLedger(File(folder.root, "copies")),
        library = { library.sortedByDescending { it.dateAddedSec } },
        encode = { encoded += it.id; encode(it) },
        documents = DocumentsClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok")),
        imageSearch = imageSearch,
        imageUnderstanding = { imageUnderstanding },
        hasPermission = { permitted },
        onUnmeteredNetwork = { unmetered },
        accessGeneration = { generation },
        deviceId = deviceId,
        onWaitingForUnmetered = { waitsForUnmetered++ },
        clock = { now },
    )

    private fun run(uploader: PhotoCopyUploader = uploader(), backlog: Boolean = true) = runBlocking { uploader.run(synced, backlog) }

    @Test
    fun the_backlog_goes_newest_first_and_only_once() {
        library = listOf(photo(1), photo(3), photo(2))
        assertEquals(3, run().sent)
        assertEquals(listOf("3", "2", "1"), uploads)
        assertEquals(0, run().sent)
        assertEquals(3, encoded.size)
    }

    @Test
    fun nothing_is_read_while_the_setting_the_source_the_grant_or_the_gateway_says_no() {
        library = listOf(photo(1))
        settings.copiesEnabled = false
        run()
        settings.copiesEnabled = true
        settings.photosEnabled = false
        run()
        settings.photosEnabled = true
        run()
        settings.copiesEnabled = true
        permitted = false
        run()
        permitted = true
        status = null
        run()
        assertTrue(encoded.isEmpty())
        assertEquals(0, server.requestCount)
    }

    @Test
    fun a_photo_waits_until_the_document_sync_has_reached_it() {
        library = listOf(photo(1, added = 200), photo(2, added = 9_000))
        synced = PhotosSynced(steady(upTo = 300), 1)
        run()
        assertEquals(listOf("1"), uploads)
        synced = PhotosSynced(steady(upTo = 9_000), 1)
        run()
        assertEquals(listOf("1", "2"), uploads)
    }

    @Test
    fun an_interrupted_run_carries_on_where_it_stopped() {
        library = (1..PhotoCopyUploader.RUN_LIMIT + 5).map { photo(it) }
        assertEquals(PhotoCopyUploader.RUN_LIMIT, run().sent)
        assertEquals(5, run().sent)
        assertEquals(library.size, uploads.toSet().size)
        assertEquals(library.size, uploads.size)
    }

    @Test
    fun a_run_ends_when_its_time_is_up() {
        library = (1..4).map { photo(it) }
        encode = { now += PhotoCopyUploader.RUN_BUDGET.dividedBy(2); SmallCopy(byteArrayOf(1), 1, 1) }
        assertEquals(2, run().sent)
    }

    @Test
    fun an_edited_photo_is_sent_again() {
        library = listOf(photo(1), photo(2))
        run()
        library = listOf(photo(1, modified = 9_999), photo(2))
        run()
        assertEquals(listOf("2", "1", "1"), uploads)
    }

    @Test
    fun a_metered_network_or_a_quick_run_carries_new_photos_only() {
        library = listOf(photo(1, added = 200), photo(2, added = 6_000))
        unmetered = false
        run()
        assertEquals(listOf("2"), uploads)
        unmetered = true
        run(backlog = false)
        assertEquals(listOf("2"), uploads)
        run()
        assertEquals(listOf("2", "1"), uploads)
    }

    @Test
    fun a_new_pairing_a_wipe_or_a_wider_grant_sends_everything_again_as_backlog() {
        library = listOf(photo(1))
        run()
        run(uploader(deviceId = "phone-2"))
        synced = synced.copy(writeEpoch = 2)
        run(uploader(deviceId = "phone-2"))
        generation = 1
        run(uploader(deviceId = "phone-2"))
        assertEquals(4, uploads.size)
        assertEquals(now, settings.copiesSince)
    }

    @Test
    fun a_missing_document_is_tried_again_later_and_a_deleted_one_never() {
        library = listOf(photo(1), photo(2))
        answers["1"] = { MockResponse().setResponseCode(404) }
        answers["2"] = { MockResponse().setResponseCode(410) }
        run()
        run()
        assertEquals(listOf("2", "1"), uploads)
        now += PhotoCopyUploader.NO_DOCUMENT_RETRY
        library = listOf(photo(1), photo(2, added = 102, modified = 9_999))
        answers.clear()
        run()
        assertEquals(listOf("2", "1", "1"), uploads)
    }

    @Test
    fun a_refused_picture_does_not_hold_up_the_others() {
        library = (1..4).map { photo(it) }
        answers["4"] = { MockResponse().setResponseCode(400) }
        answers["3"] = { MockResponse().setResponseCode(413) }
        answers["2"] = { MockResponse().setResponseCode(415) }
        assertEquals(1, run().sent)
        run()
        assertEquals(4, uploads.size)
    }

    @Test
    fun not_accepted_stops_the_run() {
        library = listOf(photo(1), photo(2))
        answers["2"] = { MockResponse().setResponseCode(409).setBody("""{"error":{"code":"PREVIEWS_NOT_ACCEPTED","message":"No"}}""") }
        val outcome = run()
        assertEquals(0, outcome.sent)
        assertNotNull(outcome.stopped)
        assertEquals(listOf("2"), uploads)
    }

    @Test
    fun a_request_to_wait_is_honoured_by_later_runs() {
        library = listOf(photo(1))
        for (code in listOf(429, 503, 507)) {
            uploads.clear()
            settings.copiesHoldUntil = null
            answers["1"] = { MockResponse().setResponseCode(code).setHeader("Retry-After", "600") }
            run()
            now += Duration.ofSeconds(599)
            run()
            assertEquals("status $code", 1, uploads.size)
        }
        answers.clear()
        now += Duration.ofSeconds(1)
        assertEquals(1, run().sent)
    }

    @Test
    fun a_short_wait_is_waited_out() {
        library = listOf(photo(1))
        var busy = true
        answers["1"] = {
            if (busy) MockResponse().setResponseCode(429).setHeader("Retry-After", "0").also { busy = false }
            else MockResponse().setBody("{}")
        }
        assertEquals(1, run().sent)
        assertEquals(2, uploads.size)
    }

    @Test
    fun an_unreachable_gateway_ends_the_run_quietly_and_loses_nothing() {
        library = listOf(photo(1))
        answers["1"] = { MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AFTER_REQUEST) }
        assertEquals(0, run().sent)
        answers.clear()
        assertEquals(1, run().sent)
    }

    @Test
    fun an_unreadable_photo_is_skipped_for_a_day() {
        library = listOf(photo(1), photo(2))
        encode = { if (it.id == "2") null else SmallCopy(byteArrayOf(1), 1, 1) }
        assertEquals(1, run().sent)
        run()
        assertEquals(listOf("2", "1"), encoded)
        now += PhotoCopyUploader.UNREADABLE_RETRY
        run()
        assertEquals(listOf("2", "1", "2"), encoded)
    }

    @Test
    fun turning_the_setting_off_ends_the_run_in_progress() {
        library = (1..5).map { photo(it) }
        answers["4"] = { settings.copiesEnabled = false; MockResponse().setBody("{}") }
        run()
        assertEquals(listOf("5", "4"), uploads)
    }

    @Test
    fun image_understanding_going_off_ends_the_run_and_its_return_carries_on_without_asking_again() {
        library = (1..5).map { photo(it) }
        answers["4"] = { imageUnderstanding = false; status = null; MockResponse().setBody("{}") }
        run()
        assertEquals(listOf("5", "4"), uploads)
        run()
        assertEquals("nothing is prepared while it is off", listOf("5", "4"), encoded)
        assertTrue("the choice made on this phone is kept", settings.copiesEnabled)
        assertTrue(settings.copiesMayExist)
        imageUnderstanding = true
        status = ImageSearchStatus("off")
        assertEquals(3, run().sent)
        assertEquals(listOf("5", "4", "3", "2", "1"), uploads)
    }

    @Test
    fun a_gateway_that_cannot_be_asked_is_taken_to_want_no_copies() = runBlocking {
        assertTrue(uploader().offered())
        status = null
        assertFalse(uploader().offered())
        assertFalse(uploader(imageSearch = { error("offline") }).offered())
    }

    @Test
    fun the_tally_counts_the_photos_that_can_have_a_copy() {
        library = (1..5).map { photo(it) } + photo(6, added = 20_000)
        answers["5"] = { MockResponse().setResponseCode(410) }
        answers["4"] = { MockResponse().setResponseCode(415) }
        answers["3"] = { MockResponse().setResponseCode(404) }
        run()
        assertEquals("not the unsynced photo, the refused one or the deleted one", PhotoCopyProgress(sent = 2, total = 3), settings.copyProgress.value)
        run()
        assertEquals(PhotoCopyProgress(sent = 2, total = 3), settings.copyProgress.value)
    }

    @Test
    fun older_photos_left_for_an_unmetered_network_are_said_to_wait_and_ask_for_a_run_there() {
        library = listOf(photo(1, added = 200), photo(2, added = 6_000))
        unmetered = false
        run()
        assertEquals(PhotoCopyProgress(sent = 1, total = 2, wait = PhotoCopyWait.WIFI), settings.copyProgress.value)
        assertEquals(1, waitsForUnmetered)
        unmetered = true
        run()
        assertEquals(PhotoCopyProgress(sent = 2, total = 2), settings.copyProgress.value)
        assertEquals(1, waitsForUnmetered)
    }

    @Test
    fun each_refusal_says_what_the_rest_waits_for() {
        library = listOf(photo(1))
        val waits = mapOf(507 to PhotoCopyWait.STORAGE, 429 to PhotoCopyWait.BUSY, 503 to PhotoCopyWait.BUSY, 409 to PhotoCopyWait.NOT_KEPT)
        for ((code, wait) in waits) {
            settings.copiesHoldUntil = null
            answers["1"] = { MockResponse().setResponseCode(code) }
            run()
            assertEquals("status $code", PhotoCopyProgress(0, 1, wait), settings.copyProgress.value)
        }
        settings.copiesHoldUntil = null
        answers["1"] = { MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AFTER_REQUEST) }
        run()
        assertEquals(PhotoCopyProgress(0, 1, PhotoCopyWait.UNREACHABLE), settings.copyProgress.value)
    }

    @Test
    fun turning_photos_off_and_on_again_sends_nothing_until_small_copies_are_turned_on_again() {
        library = listOf(photo(1))
        settings.photosEnabled = false
        settings.photosEnabled = true
        assertEquals(0, run().sent)
        assertTrue(encoded.isEmpty())
        assertEquals(0, server.requestCount)
    }

    @Test
    fun a_requested_deletion_empties_the_gateway_and_a_later_opt_in_sends_everything_again() {
        library = listOf(photo(1), photo(2))
        run()
        assertTrue(settings.copiesMayExist)
        settings.turnOffCopies(delete = true)
        assertTrue(runBlocking { uploader().deletePending() })
        assertFalse(settings.copiesDeletionPending)
        assertFalse(settings.copiesMayExist)
        assertNull(settings.copyProgress.value)
        settings.turnOnCopies(now)
        assertEquals(2, run().sent)
    }

    @Test
    fun a_failed_deletion_stays_owed_until_the_gateway_confirms_it() {
        library = listOf(photo(1))
        run()
        settings.turnOffCopies(delete = true)
        deleteAnswer = MockResponse().setResponseCode(500)
        assertFalse(runBlocking { uploader().deletePending() })
        assertFalse(settings.copiesEnabled)
        assertTrue(settings.copiesDeletionPending)
        deleteAnswer = MockResponse().setResponseCode(404)
        assertTrue("a gateway without the source has none of its copies", runBlocking { uploader().deletePending() })
        assertFalse(settings.copiesDeletionPending)
    }

    @Test
    fun turning_it_on_again_withdraws_a_deletion_that_has_not_happened() {
        settings.turnOffCopies(delete = true)
        settings.turnOnCopies(now)
        assertTrue(runBlocking { uploader().deletePending() })
        assertEquals(0, server.requestCount)
        assertTrue(settings.copiesEnabled)
    }

    @Test
    fun during_the_backfill_only_the_photos_it_has_passed_are_covered() {
        val screenshot = photo(1, added = 500).copy(isScreenshot = true)
        val cursor = PhotosCursor(
            phase = PhotosPhase.RECENT, lastAssetId = "7", lastAssetDateAddedSec = 700,
            recentCutoffSec = 600, maxSeenDateAddedSec = 500, maxSeenId = "1",
        )
        assertTrue(cursor.covers(screenshot))
        assertTrue(cursor.covers(photo(7, added = 700)))
        assertFalse(cursor.covers(photo(8, added = 700)))
        assertFalse("before the recent window, so the backfill has yet to reach it", cursor.covers(photo(2, added = 400)))
        assertFalse(PhotosCursor().covers(screenshot))
        assertTrue(steady(700).covers(photo(2, added = 400)))
    }
}
