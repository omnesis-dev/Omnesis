// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import java.time.Duration
import java.time.Instant
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class SyncPassReporterTest {
    private val sourceId = "example-source:local"
    private val events = mutableListOf<Pair<String, JsonObject>>()
    private val live = LiveSyncPass()
    private var now = Instant.parse("2026-11-30T09:00:00Z")

    private fun reporter(interval: Duration = Duration.ofSeconds(2)) = SyncPassReporter(
        sourceId = sourceId,
        sendEvent = { type, payload -> events += type to payload },
        live = live,
        clock = { now },
        reportInterval = interval,
    )

    private fun states() = events.map { it.second["state"]!!.jsonPrimitive.content }

    private fun JsonObject.progress(name: String) = this["progress"]!!.jsonObject[name]?.jsonPrimitive?.content

    @Test
    fun `begin opens the pass as syncing with no step named yet`() {
        reporter().begin()

        val (type, payload) = events.single()
        assertEquals("sync.status", type)
        assertEquals(sourceId, payload["sourceId"]!!.jsonPrimitive.content)
        assertEquals("syncing", payload["state"]!!.jsonPrimitive.content)
        assertEquals(now.toEpochMilli().toString(), payload["startedAt"]!!.jsonPrimitive.content)
        assertFalse("progress" in payload)
        assertEquals(SyncPassProgress(), live.progress.value)
    }

    @Test
    fun `a step is reported at once with its key, its words and its total`() {
        val r = reporter()
        r.begin()
        r.phase("checking-library", "Checking your photo library", total = 5_787)

        val payload = events.last().second
        assertEquals("syncing", payload["state"]!!.jsonPrimitive.content)
        assertEquals(now.toEpochMilli().toString(), payload["startedAt"]!!.jsonPrimitive.content)
        assertEquals("checking-library", payload.progress("phase"))
        assertEquals("Checking your photo library", payload.progress("message"))
        assertEquals("0", payload.progress("processed"))
        assertEquals("5787", payload.progress("total"))
        assertEquals(
            SyncPassProgress("checking-library", "Checking your photo library", processed = 0, total = 5_787),
            live.progress.value,
        )
    }

    @Test
    fun `counts follow every item locally but reach the gateway at most once per interval`() {
        val r = reporter()
        r.begin()
        r.phase("reading", "Reading new calls", total = 1_000)
        val afterPhase = events.size

        repeat(999) { r.advance() }
        // No time has passed: every item is in the live state, none was sent.
        assertEquals(afterPhase, events.size)
        assertEquals(999, live.progress.value!!.processed)

        now = now.plusSeconds(2)
        r.advance()
        assertEquals(afterPhase + 1, events.size)
        assertEquals("1000", events.last().second.progress("processed"))
    }

    @Test
    fun `a step without a known total reports a running count`() {
        val r = reporter(interval = Duration.ZERO)
        r.begin()
        r.phase("reading-events", "Reading app usage")
        r.advance(by = 3)

        val payload = events.last().second
        assertEquals("3", payload.progress("processed"))
        assertNull(payload.progress("total"))
        assertNull(live.progress.value!!.total)
    }

    @Test
    fun `a resumed step starts from what earlier passes went through`() {
        val r = reporter()
        r.begin()
        r.phase("analysing", "Analysing older photos", total = 6, done = 3)
        r.advance()

        assertEquals(SyncPassProgress("analysing", "Analysing older photos", processed = 4, total = 6), live.progress.value)
        assertEquals("3", events.last().second.progress("processed"))
    }

    @Test
    fun `a total that falls behind the items found grows to the count`() {
        val r = reporter()
        r.begin()
        r.phase("checking-history", "Checking your call history", total = 2)
        repeat(3) { r.advance() }

        assertEquals(3, live.progress.value!!.total)
    }

    @Test
    fun `completed ends the pass with what it delivered and clears the live state`() {
        val r = reporter()
        r.begin()
        r.phase("sending", "Sending", total = 4)
        r.advance(by = 4)
        r.completed(processed = 4)

        val payload = events.last().second
        assertEquals("completed", payload["state"]!!.jsonPrimitive.content)
        assertEquals(now.toEpochMilli().toString(), payload["completedAt"]!!.jsonPrimitive.content)
        assertEquals("4", payload.progress("processed"))
        assertNull(live.progress.value)
    }

    @Test
    fun `failed ends the pass with its message`() {
        val r = reporter()
        r.begin()
        r.failed("The gateway could not be reached", processed = 2)

        val payload = events.last().second
        assertEquals("error", payload["state"]!!.jsonPrimitive.content)
        assertEquals("The gateway could not be reached", payload["errorMessage"]!!.jsonPrimitive.content)
        assertEquals("2", payload.progress("processed"))
        assertNull(live.progress.value)
    }

    @Test
    fun `end closes a pass that never said how it ended, as idle`() {
        val r = reporter()
        r.begin()
        r.phase("reading-history", "Reading Health Connect history", total = 40)
        r.end()

        assertEquals("idle", states().last())
        assertNull(live.progress.value)
    }

    @Test
    fun `end after an outcome sends nothing more`() {
        val r = reporter()
        r.begin()
        r.completed(processed = 0)
        r.end()

        assertEquals(listOf("syncing", "completed"), states())
    }

    @Test
    fun `steps and counts outside a pass are ignored`() {
        val r = reporter(interval = Duration.ZERO)
        r.phase("reading", "Reading new calls", total = 3)
        r.advance()
        r.end()

        assertEquals(emptyList<String>(), states())
        assertNull(live.progress.value)
    }
}
