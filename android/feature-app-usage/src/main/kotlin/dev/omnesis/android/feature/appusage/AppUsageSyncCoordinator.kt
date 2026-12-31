// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.appusage

import android.util.Log
import dev.omnesis.android.transport.DeliveryEvidence
import dev.omnesis.android.transport.DeliveryReporter
import dev.omnesis.android.transport.GatewayFailureKind
import dev.omnesis.android.transport.LiveSyncPass
import dev.omnesis.android.transport.RetryOutcome
import dev.omnesis.android.transport.SourceFrontierReporter
import dev.omnesis.android.transport.SyncPassReporter
import dev.omnesis.android.transport.classifyGatewayFailure
import dev.omnesis.android.transport.countOf
import dev.omnesis.android.transport.gatewayConnectionAdvice
import dev.omnesis.android.transport.readableMoment
import dev.omnesis.android.transport.client.AnalyticsClient
import dev.omnesis.android.transport.client.DocumentsClient
import dev.omnesis.android.transport.dto.AnalyticsIngestBody
import dev.omnesis.android.transport.dto.AnalyticsTableSchema
import dev.omnesis.android.transport.dto.SourceFamilyBody
import dev.omnesis.android.transport.dto.SyncStateBody
import java.time.Instant
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Orchestrates one device-hosted App Usage source against the gateway — the
 * Android analogue of `CallLogSyncCoordinator`. Pushes analytics rows via
 * [AnalyticsClient] and day documents via [DocumentsClient]; unlike Call Log,
 * there is no `documents.reconcile` step (see [AppUsageSource]'s doc comment
 * for why a deletion snapshot doesn't apply here).
 *
 * The cursor advances only on a push that got through, and each pass queries
 * from the cursor to the current clock — so a refused window that nothing
 * gives up on gets WIDER on every retry, re-sending everything it was just
 * refused for plus whatever has happened since. [giveUp] counts refusals
 * durably against the instant the window starts at and, once the run has both
 * spent its budget and outlived the grace window, advances past that one
 * window and records what was skipped. Transient failures never count, however
 * long they last.
 *
 * Concurrent [syncNow] calls coalesce: a call landing while a drain is in
 * flight awaits that drain's result instead of starting another.
 */
class AppUsageSyncCoordinator(
    private val sourceFactory: () -> AppUsageSource,
    private val analytics: AnalyticsClient,
    private val documents: DocumentsClient,
    private val settings: AppUsageSettings,
    private val hasUsageAccess: () -> Boolean,
    private val sendEvent: (String, JsonObject) -> Unit,
    private val clock: () -> Instant = Instant::now,
    private val livePass: LiveSyncPass = LiveSyncPass(),
    /** Null where nothing is told how current the source is. */
    private val frontier: SourceFrontierReporter? = SourceFrontierReporter(SOURCE_ID, analytics, clock),
) : DeliveryReporter {
    /** Terminal state of one [syncNow] call. */
    sealed interface SyncResult {
        /** Drain completed; [processed] counts uploaded analytics rows + documents. */
        data class Success(val processed: Int) : SyncResult

        /** Gates not met (feature disabled or usage access not granted); nothing ran. */
        data class Skipped(val reason: String) : SyncResult

        /** Auth failure (401/403) — retrying won't help; the user must re-pair. */
        data class NeedsAttention(val message: String) : SyncResult

        /**
         * Drain aborted. [retryable] is false only when the gateway answered
         * and refused the payload — see [classifyGatewayFailure].
         */
        data class Failed(val message: String, val retryable: Boolean) : SyncResult

        /** The source was REMOVED in Omnesis — syncing is disabled locally. */
        data class SourceRemoved(val message: String) : SyncResult

        /** The source is PAUSED in Omnesis — retryable, cursor not advanced. */
        data class SourcePaused(val message: String) : SyncResult
    }

    companion object {
        const val SOURCE_ID = "${AppUsageSource.SOURCE_TYPE}:${AppUsageSource.ACCOUNT_ID_LOCAL}"
        const val SOURCE_LABEL = "Android App Usage"

        private const val TAG = "Omnesis:appusage"
    }

    /**
     * The query window one pass pushed: [from] is the instant it read from —
     * the identity of a stuck push, since only a push that gets through moves
     * it — and [to] the cursor that resumes after the window.
     */
    private data class WindowPush(val from: AppUsageCursor, val to: AppUsageCursor, val rows: Int, val writeEpoch: Long?)

    private val inFlightLock = Any()
    private var inFlight: CompletableDeferred<SyncResult>? = null
    private val reporter = SyncPassReporter(SOURCE_ID, sendEvent, livePass, clock)

    /**
     * Runs one full sync pass, serialized: the first caller owns the drain and
     * later callers awaiting concurrently get the owner's result. Never throws
     * (besides cancellation) — every failure classifies into a [SyncResult].
     */
    suspend fun syncNow(): SyncResult {
        val mine: CompletableDeferred<SyncResult>
        val owner: Boolean
        synchronized(inFlightLock) {
            val existing = inFlight
            if (existing != null) {
                mine = existing
                owner = false
            } else {
                mine = CompletableDeferred()
                inFlight = mine
                owner = true
            }
        }
        if (!owner) return mine.await()
        try {
            val result = runSync()
            mine.complete(result)
            return result
        } catch (t: Throwable) {
            mine.completeExceptionally(t)
            throw t
        } finally {
            synchronized(inFlightLock) { if (inFlight === mine) inFlight = null }
        }
    }

    /** Whether a pass already owns the drain. */
    private val syncInFlight: Boolean
        get() = synchronized(inFlightLock) { inFlight != null }

    override suspend fun deliveryEvidence(): DeliveryEvidence = DeliveryEvidence(
        sourceId = SOURCE_ID,
        blocked = settings.pushRefusals.blocked,
        skipped = settings.pushRefusals.skipped,
    )

    /**
     * A retry does not join a pass that is already running: that pass started
     * before the tap, and reporting its outcome would answer a question the
     * user did not ask.
     */
    override suspend fun retryDelivery(): RetryOutcome {
        if (syncInFlight) return RetryOutcome.BUSY
        return syncNow().toRetryOutcome()
    }

    /**
     * Usage events are read from the system usage-stats service rather than
     * copied into the app, so there is nothing here to delete — only the
     * record of which windows syncing moved past, which is what would have
     * told the user a re-sync was worth running.
     */
    override suspend fun discardUndelivered() {
        settings.pushRefusals.clearSkipped()
    }

    /**
     * What one pass amounted to for the delivery surface. A pass that never
     * ran — the source is off, unpermitted, paused, or gone from the gateway —
     * left nothing undelivered, so it reads as "nothing was waiting" rather
     * than as a failure.
     */
    private fun SyncResult.toRetryOutcome(): RetryOutcome = when (this) {
        is SyncResult.Success -> if (processed > 0) RetryOutcome.DELIVERED else RetryOutcome.IDLE
        is SyncResult.Failed -> if (retryable) RetryOutcome.UNREACHABLE else RetryOutcome.REFUSED
        is SyncResult.NeedsAttention -> RetryOutcome.FAILED
        is SyncResult.Skipped, is SyncResult.SourceRemoved, is SyncResult.SourcePaused -> RetryOutcome.IDLE
    }

    private suspend fun runSync(): SyncResult {
        if (!settings.appUsageEnabled) {
            return SyncResult.Skipped("App Usage syncing is disabled")
        }
        if (!hasUsageAccess()) {
            return SyncResult.Skipped("Usage access not granted")
        }

        reporter.begin()

        // The window this pass is pushing, held while the pushes are in flight
        // so the catch below can count a refusal against it.
        var pushed: WindowPush? = null
        try {
            val existing = analytics.getSyncState(SOURCE_ID)
            val loaded = AppUsageCursor.fromJsonElement(existing?.cursor)

            val readStartedAt = clock()
            val outcome = sourceFactory().sync(loaded, reporter)
            val analyticsRowCount = outcome.sessionRows.size + outcome.dailyRows.size
            if (analyticsRowCount > 0 || outcome.documents.isNotEmpty()) {
                pushed = WindowPush(from = loaded, to = outcome.cursor, writeEpoch = existing?.wipeEpoch, rows = analyticsRowCount)
            }
            if (outcome.rebuiltDates.isNotEmpty()) {
                reporter.phase("sending", "Sending", analyticsRowCount + outcome.documents.size)
            }

            var processed = 0
            val tables = listOf(
                androidAppUsageSessionsSchema to outcome.sessionRows,
                androidAppUsageDailySchema to outcome.dailyRows,
            )
            for ((schema, rows) in tables) {
                replaceDays(schema, outcome.rebuiltDates, rows)?.let { return handleRejection(it) }
                processed += rows.size
                reporter.advance(rows.size)
            }
            if (outcome.documents.isNotEmpty()) {
                val resp = documents.ingest(outcome.documents)
                resp.rejected.firstOrNull { it.sourceId == SOURCE_ID }?.let {
                    return handleRejection(it.reason)
                }
                processed += outcome.documents.size
                reporter.advance(outcome.documents.size)
            }
            // Both channels got through: nothing after this point is the
            // window's fault, so it stops being what a refusal is counted
            // against, and any run it had accumulated is retired.
            if (pushed != null) settings.pushRefusals.blocked = false
            pushed = null
            settings.pushRefusals.clearRun(windowKey(loaded), existing?.wipeEpoch)

            // The gateway's last-synced time and the source's label/icon come
            // from this row, so a pass that moved nothing still writes it —
            // otherwise a phone with no usage history yet reads as never synced.
            persistCursor(outcome.cursor, existing?.wipeEpoch)

            reporter.completed(processed)
            frontier?.report(readStartedAt, undelivered = settings.pushRefusals.isMissing(existing?.wipeEpoch))
            return SyncResult.Success(processed)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            emitError(e)
            noteAuthorityRefusal(e)
            val push = pushed
            if (push != null && classifyGatewayFailure(e) == GatewayFailureKind.PERMANENT) {
                runCatching { giveUp(push) }
                    .onFailure { Log.w(TAG, "Could not give up on the refused window: $it") }
            }
            return classify(e)
        } finally {
            reporter.end()
        }
    }

    /**
     * Count one refusal against the window this pass tried to push and, once
     * the run is exhausted, advance the cursor past it so later usage stops
     * being re-sent behind it. The events stay in `UsageStatsManager` for as
     * long as the OS keeps them: the marker is what says a re-sync of the
     * source is worth running.
     *
     * The count is persisted before the advance is attempted, so an advance
     * that throws does not hand the run its budget back.
     */
    private suspend fun giveUp(push: WindowPush) {
        val now = clock()
        if (!settings.pushRefusals.noteRefusal(windowKey(push.from), now, push.writeEpoch)) return
        persistCursor(push.to, push.writeEpoch)
        val marker = settings.pushRefusals.recordSkipped(describe(push), now, writeEpoch = push.writeEpoch)
        Log.w(TAG, "Skipped ${marker.unit} after ${marker.refusals} refusals; later usage can sync again")
    }

    /**
     * Stable while the sync is stuck on this window. Deliberately the window's
     * START: its end is the wall clock, so a key built from the end would name
     * a different unit on every pass and no run could ever accumulate.
     */
    private fun windowKey(from: AppUsageCursor): String = from.lastQueriedThroughMillis.toString()

    /**
     * Records a gateway verdict that refused this device's authority to send
     * rather than the payload it sent. No budget applies — no amount of
     * re-sending earns a scope — so it is kept for the delivery surface and
     * cleared the moment a push gets through.
     */
    private fun noteAuthorityRefusal(cause: Throwable) {
        if (classifyGatewayFailure(cause) == GatewayFailureKind.NEEDS_ATTENTION) {
            settings.pushRefusals.blocked = true
        }
    }

    private fun describe(push: WindowPush): String {
        val from = if (push.from.lastQueriedThroughMillis > 0) {
            readableMoment(push.from.lastQueriedThroughMillis)
        } else {
            "the start of the usage history"
        }
        val to = readableMoment(push.to.lastQueriedThroughMillis)
        return "${countOf(push.rows, "app-usage row")} between $from and $to"
    }

    /**
     * Replaces [dates]' rows in one table with [rows]: a page that names the
     * days by the table's `date` delete key, then the fresh rows. They are two
     * pages because the gateway applies a page's deletions after its upserts.
     * If the second page fails the cursor stays put, so the next pass rebuilds
     * the same days and sends both again. Returns the reason the gateway gave
     * for declining this source, if it did.
     */
    private suspend fun replaceDays(
        schema: AnalyticsTableSchema,
        dates: List<String>,
        rows: List<Map<String, JsonElement>>,
    ): String? {
        if (dates.isEmpty()) return null
        fun page(records: List<Map<String, JsonElement>>, deletedIds: List<String>? = null) = AnalyticsIngestBody(
            tableName = schema.tableName,
            records = records,
            schema = schema,
            sourceId = SOURCE_ID,
            deletedIds = deletedIds,
        )
        val pages = listOfNotNull(page(emptyList(), deletedIds = dates), rows.takeIf { it.isNotEmpty() }?.let { page(it) })
        for (page in pages) {
            analytics.ingest(page).rejected.firstOrNull { it.sourceId == SOURCE_ID }?.let { return it.reason }
        }
        return null
    }

    /**
     * React to the gateway declining this source. `paused` leaves the cursor
     * untouched so the un-accepted page re-sends on resume. `removed`
     * disables syncing locally (the gateway already deleted the row and won't
     * resurrect it).
     */
    private suspend fun handleRejection(reason: String): SyncResult {
        if (reason == "paused") {
            return SyncResult.SourcePaused("App Usage is paused in Omnesis")
        }
        settings.appUsageEnabled = false
        return SyncResult.SourceRemoved("App Usage was removed in Omnesis")
    }

    private suspend fun persistCursor(cursor: AppUsageCursor, writeEpoch: Long?) {
        analytics.setSyncState(
            SOURCE_ID,
            SyncStateBody(
                writeEpoch = writeEpoch,
                cursor = cursor.toJsonElement(),
                label = SOURCE_LABEL,
                icon = APP_USAGE_ICON_DATA_URI,
                // One account per type here, so the family's identity is this
                // account's — said outright rather than left to be guessed
                // from whichever row a reader reaches first.
                family = SourceFamilyBody(label = SOURCE_LABEL, icon = APP_USAGE_ICON_DATA_URI),
            ),
        )
    }

    private fun emitError(e: Exception) {
        reporter.failed(e, e.message ?: "App Usage sync failed")
    }

    /**
     * Turns a gateway failure into this source's terminal state. The
     * transient/permanent split is [classifyGatewayFailure]'s, shared with
     * every other device-hosted source so that a rate limit or a proxy
     * timeout is never mistaken for a verdict on the payload.
     */
    private fun classify(cause: Throwable): SyncResult = when (classifyGatewayFailure(cause)) {
        GatewayFailureKind.NEEDS_ATTENTION ->
            SyncResult.NeedsAttention(cause.message ?: "authentication failed")
        GatewayFailureKind.PERMANENT ->
            SyncResult.Failed(cause.message ?: "sync failed", retryable = false)
        GatewayFailureKind.TRANSIENT ->
            SyncResult.Failed(gatewayConnectionAdvice(cause) ?: cause.message ?: "sync failed", retryable = true)
    }
}
