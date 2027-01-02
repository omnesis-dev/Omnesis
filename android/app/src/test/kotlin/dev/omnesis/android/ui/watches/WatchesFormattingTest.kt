// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchDrift
import dev.omnesis.android.transport.dto.WatchDriftEntry
import dev.omnesis.android.transport.dto.WatchFiringDeliveryDto
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringDto
import dev.omnesis.android.transport.dto.WatchFiringItem
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchVerdictDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * What the watch surfaces say, decided without a renderer.
 *
 * These are the claims a screenshot cannot check: that a watch
 * that stopped says why in its owner's words, and that the difference between
 * "nobody was told" and "there was nobody to tell" survives to the phone.
 *
 * All fixture data is invented.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en")
class WatchesFormattingTest {
    private val resources = ApplicationProvider.getApplicationContext<Context>().resources

    @Test fun notificationFiringKeyResolvesOnlyWithinItsWatch() {
        assertEquals(41, watchFiringSequence("w-1", "w-1:41"))
        assertNull(watchFiringSequence("w-1", "w-2:41"))
        assertNull(watchFiringSequence("w-1", "w-1:not-a-sequence"))
        assertNull(watchFiringSequence("w-1", null))
    }

    @Test fun saysWhatChangedUnderAWatchOnceEach() {
        val words = "gateway words"
        val drift = WatchDrift(
            changedEntries = listOf(
                WatchDriftEntry(words, "source", "Example Calendar", added = listOf("attachment"), removed = listOf("event")),
                WatchDriftEntry(words, "source", "Example Mail"),
                WatchDriftEntry(words, "metadata-field", "Example Mail"),
                WatchDriftEntry(words, "person", "Maya Reeves"),
                WatchDriftEntry("Source profile mail", "source"),
            ),
        )
        assertEquals(
            listOf(
                "Example Calendar now also includes: Attachment. If you resume, this watch checks those too.",
                "Example Calendar no longer includes: Event.",
                "What Example Mail provides has changed.",
                "Maya Reeves has changed in People.",
                "Source profile mail",
            ),
            resources.watchDriftSentences(drift),
        )
        assertEquals(emptyList<String>(), resources.watchDriftSentences(null))
    }

    private fun watch(
        status: String = "active",
        note: String? = null,
        firings: Int = 0,
        delivery: String? = null,
        disclosure: WatchDisclosureDto? = null,
    ) = WatchRecordDto(
        id = "w_1",
        name = "an-invoice-arrived",
        status = status,
        note = note,
        firings = firings,
        delivery = delivery,
        disclosure = disclosure,
    )

    private fun disclosure(
        authoredBy: String = "integration",
        integrationName: String? = "Hermes",
        instruction: String? = null,
        status: String = "active",
    ) = WatchDisclosureDto(
        authoredBy = authoredBy,
        subscriptionId = "sub_1",
        status = status,
        integrationName = integrationName,
        instruction = instruction,
    )

    private fun firing(
        seq: Int = 1,
        firedAt: String = "2026-05-04T09:15:00.000Z",
        noticedAt: String? = null,
    ) = WatchFiringDto(seq = seq, firedAt = firedAt, noticedAt = noticedAt)

    /**
     * Which watch is still doing something is the question the list answers,
     * and each row states its own status — so ordering carries it and no
     * heading has to.
     */
    @Test fun `running watches sort above paused and finished ones`() {
        val ordered = orderedWatches(
            listOf(
                watch(status = "retired").copy(id = "done"),
                watch(status = "paused").copy(id = "held"),
                watch(status = "active").copy(id = "first"),
                watch(status = "active").copy(id = "second"),
            ),
        )

        assertEquals(listOf("first", "second", "held", "done"), ordered.map { it.id })
    }

    @Test fun `a status this build has never heard of sorts with the finished`() {
        val ordered = orderedWatches(
            listOf(
                watch(status = "hibernating").copy(id = "unknown"),
                watch(status = "active").copy(id = "live"),
            ),
        )

        assertEquals(listOf("live", "unknown"), ordered.map { it.id })
    }

    @Test fun `a status this build has never heard of is shown, not swallowed`() {
        // A gateway newer than this app may name a state it does not know.
        // Showing it verbatim is more use to the operator than "Unknown".
        assertEquals("Running", resources.watchStatusWord("active"))
        assertEquals("Paused", resources.watchStatusWord("paused"))
        assertEquals("Finished", resources.watchStatusWord("retired"))
        assertEquals("quarantined", resources.watchStatusWord("quarantined"))
    }

    @Test fun `a watch the operator asked for themselves names nobody`() {
        assertEquals("You asked for this", resources.watchAskedBy(watch()))
        // An approval record alone is not authorship: the operator can be the one who asked
        // even when the disclosure exists because something else will be told.
        assertEquals(
            "You asked for this",
            resources.watchAskedBy(watch(disclosure = disclosure(authoredBy = "operator"))),
        )
    }

    @Test fun `a watch an integration asked for names the integration`() {
        assertEquals(
            "Hermes asked for this",
            resources.watchAskedBy(watch(disclosure = disclosure(integrationName = "Hermes"))),
        )
        // An integration that did not say who it is is still not the operator.
        assertEquals(
            "An app asked for this",
            resources.watchAskedBy(watch(disclosure = disclosure(integrationName = null))),
        )
    }

    @Test fun `where a firing goes is named on the row and spelled out on the detail`() {
        val notifies = watch(delivery = "omnesis-notify")
        assertEquals("Notifies you", resources.watchDeliveryLabel(notifies))
        assertEquals("Notifies your devices.", resources.watchDeliverySentence(notifies))

        val wakes = watch(delivery = "agent-wake", disclosure = disclosure(integrationName = "Hermes"))
        assertEquals("Wakes Hermes", resources.watchDeliveryLabel(wakes))
        assertEquals("Wakes Hermes.", resources.watchDeliverySentence(wakes))

        // The case worth spelling out: still working, and nobody hears about it.
        assertEquals("Records only", resources.watchDeliveryLabel(watch()))
        assertEquals(
            "Tells nobody. Every firing is kept here.",
            resources.watchDeliverySentence(watch()),
        )
    }

    @Test fun `the wake sentence quotes the instruction the integration was granted`() {
        assertEquals(
            "Wakes Hermes: Summarise the invoice and reply to the thread.",
            resources.watchDisclosureWakeSentence(
                disclosure(
                    integrationName = "Hermes",
                    instruction = "  Summarise the invoice and reply to the thread.  ",
                ),
            ),
        )
        assertEquals(
            "Wakes an agent.",
            resources.watchDisclosureWakeSentence(disclosure(integrationName = null, instruction = "  ")),
        )
    }

    @Test fun `only an actionable verdict is worth marking`() {
        // The ordinary "working" verdict is not news, and marking every row would make the
        // mark mean nothing.
        assertNull(watchVerdictMark(null))
        assertNull(watchVerdictMark(WatchVerdictDto(name = "Working", actionable = false)))
        assertEquals(
            "Never matched",
            watchVerdictMark(WatchVerdictDto(name = "never-matched", label = "Never matched", actionable = true)),
        )
        // Falls back to the verdict's own name when it carries no label.
        assertEquals(
            "reaching-nobody",
            watchVerdictMark(WatchVerdictDto(name = "reaching-nobody", label = "  ", actionable = true)),
        )
    }

    @Test fun `a firing nobody was told about says so, and is painted as a failure`() {
        fun reach(kind: String, delivered: Int) =
            resources.watchFiringReach(WatchFiringDeliveryDto(kind = kind, delivered = delivered, attempted = 2, error = "APNs delivery failed"))
        assertEquals("Could not notify your devices", reach("omnesis-notify", 0).label)
        assertEquals(WatchCopyTone.BAD, reach("omnesis-notify", 0).tone)
        assertEquals("Could not reach the agent", reach("agent-wake", 0).label)
        assertEquals("Notified you", reach("omnesis-notify", 1).label)
        assertEquals("Woke an agent", reach("agent-wake", 1).label)
    }

    @Test fun `a stopped watch says why in its owner's words`() {
        fun why(note: String?, cause: String? = null, status: String = "paused") =
            resources.watchStopSentence(watchStop(status, cause, note))
        assertNull(why(null, status = "active"))
        assertNull(why("held by an operator"))
        assertEquals("It stopped because Omnesis could not check it.", why("node 'n3' threw: no such column", "failed"))
        assertEquals("Omnesis was updated and this watch needs your OK to continue.", why("no longer validates: x"))
        assertEquals("It fired once, as asked.", why("fired once and was done", status = "retired"))
        assertEquals("a reason from a newer gateway", why("a reason from a newer gateway"))
    }

    @Test fun `a firing is named by the words it matched, then by its document`() {
        val documents = listOf(WatchFiringDocumentDto("d", "Studio"), WatchFiringDocumentDto("e", "Invoice"))
        assertEquals("Invoice attached", resources.watchFiringSubject(documents.take(1), listOf(WatchFiringItem("m", "d", excerpt = "Invoice attached"))))
        assertEquals("Studio and 1 more", resources.watchFiringSubject(documents, emptyList()))
        assertNull(resources.watchFiringSubject(emptyList(), emptyList()))
    }

    @Test fun `a row counts its firings and says where they go`() {
        assertEquals("1 firing · Notifies you", resources.watchRowFacts(watch(firings = 1, delivery = "omnesis-notify")))
        assertEquals("0 firings · Records only", resources.watchRowFacts(watch()))
    }

    @Test fun `the subject's own date is named only when it is a different moment`() {
        // A calendar event created in June and moved today has a semantic time
        // in June, so its firing is stamped June. Read as a ledger of when the
        // watch spoke, that says it fired months ago.
        val apart = firing(
            firedAt = "2026-03-01T12:00:00.000Z",
            noticedAt = "2026-05-06T08:30:00.000Z",
        )
        val together = firing(
            firedAt = "2026-05-06T08:30:00.000Z",
            noticedAt = "2026-05-06T08:30:20.000Z",
        )

        assertTrue(firingSubjectDate(apart) != null)
        assertNull(firingSubjectDate(together))
        assertNull(firingSubjectDate(firing(noticedAt = null)))
    }
}
