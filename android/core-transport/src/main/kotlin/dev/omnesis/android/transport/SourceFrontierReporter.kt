// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.client.AnalyticsClient
import dev.omnesis.android.transport.dto.SourceBacklogBody
import dev.omnesis.android.transport.dto.SourceFrontierBody
import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.coroutines.cancellation.CancellationException

/**
 * Tells the gateway, after a pass has delivered what it read, how current this
 * phone leaves a source. Call [report] last, and only for a pass that read to
 * the end of what it may read or left something queued: with an empty queue the
 * report moves the source's date to when the pass began reading.
 *
 * Nothing depends on the answer. A report that fails is dropped, and the next
 * pass sends a fresh one.
 */
class SourceFrontierReporter(
    private val sourceId: String,
    private val analytics: AnalyticsClient,
    private val clock: () -> Instant = Instant::now,
) {
    companion object {
        /** Android decides when a source gets to run. A day without a pass is normal. */
        val NORMAL_DELAY: Duration = Duration.ofDays(1)

        /** The longest a pass waits for a report to be taken. */
        val TIMEOUT: Duration = Duration.ofSeconds(10)

        /** The gap left by data the phone stopped sending because the gateway kept refusing it. */
        const val UNDELIVERED_GAP = "Data this phone could not deliver"
    }

    /** Set once the gateway answers that it takes no reports. */
    @Volatile
    private var unsupported = false

    /**
     * [gaps] is what the pass could not read, in the source's words. [undelivered] says that data
     * the source gave up on is still missing, which an empty queue does not show.
     */
    suspend fun report(
        readStartedAt: Instant,
        gaps: List<String> = emptyList(),
        queuedCount: Int = 0,
        oldestQueuedAt: Instant? = null,
        undelivered: Boolean = false,
    ) {
        if (unsupported) return
        val body = SourceFrontierBody(
            readStartedAt = timestamp(readStartedAt),
            sentAt = timestamp(clock()),
            normalDelayMs = NORMAL_DELAY.toMillis(),
            gaps = (if (undelivered) gaps + UNDELIVERED_GAP else gaps).ifEmpty { null },
            queued = if (queuedCount > 0) SourceBacklogBody(queuedCount, oldestQueuedAt?.let(::timestamp)) else null,
        )
        try {
            analytics.reportFrontier(sourceId, body, TIMEOUT)
        } catch (e: CancellationException) {
            throw e
        } catch (_: GatewayException.NotFound) {
            unsupported = true
        } catch (_: Exception) {
            // The data is delivered either way.
        }
    }

    private fun timestamp(at: Instant): String = at.truncatedTo(ChronoUnit.MILLIS).toString()
}
