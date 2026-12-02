// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.appusage

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.util.Log
import dev.omnesis.android.transport.SyncProgressSink
import dev.omnesis.android.transport.dto.DocumentInputDto
import java.time.ZoneOffset
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement

private const val TAG = "Omnesis:appusage"

/**
 * One sync pass' output: the UTC days it rebuilt (ISO dates), those days'
 * analytics rows and documents, and the advanced cursor. [sessionRows] and
 * [dailyRows] are each rebuilt day's complete set: they replace whatever the
 * gateway holds for those dates.
 */
data class AppUsageSyncResult(
    val rebuiltDates: List<String>,
    val sessionRows: List<Map<String, JsonElement>>,
    val dailyRows: List<Map<String, JsonElement>>,
    val documents: List<DocumentInputDto>,
    val cursor: AppUsageCursor,
)

/**
 * Reads Android's `UsageStatsManager` event stream and produces one
 * "Attention Timeline" document per affected calendar day (UTC), alongside
 * `android_app_usage_sessions` / `android_app_usage_daily` analytics rows —
 * the Android analogue of `CallLogSource`, but reconstructing sessions from a
 * raw event stream instead of reading a table with a stable per-row id.
 *
 * `UsageEvents.Event` carries only a wall-clock `timeStamp`, no id — and a
 * day's picture can be revised as more events land for it later that same
 * day (an app still on screen when one pass' query window closes gets
 * provisionally closed there, then corrected once its activities pause or
 * the screen turns off). So, mirroring `CallLogSource`'s
 * day-rebuild pattern: each pass first queries `[cursor, now)` only to find
 * which UTC days have new events, then re-derives every affected day from a
 * *fresh full-day* query. A rebuilt day replaces what the gateway holds for
 * it: the coordinator clears that date's analytics rows before sending the
 * new ones, so a session whose start moved between passes leaves no stale
 * row behind, and the day document is rewritten under its stable id. There is
 * no snapshot reconciliation across days: unlike a call log entry, a day of
 * usage history is never deleted by the user short of clearing app data or a
 * factory reset, so there is nothing analogous to `CallLogSource`'s
 * distinct-dates deletion snapshot to compute.
 */
class AppUsageSource(
    private val usageStatsManager: UsageStatsManager,
    private val labelResolver: (String) -> String,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    companion object {
        const val SOURCE_TYPE = "android-app-usage"
        const val ACCOUNT_ID_LOCAL = "local"
        const val PROVIDER_ID = "android"
    }

    /**
     * One pass. [progress] hears two steps: reading the events logged since
     * [cursor] — counted as they arrive, since the event stream does not say
     * how long it is — then rebuilding each day they touch, against the
     * number of those days.
     */
    suspend fun sync(
        cursor: AppUsageCursor,
        progress: SyncProgressSink = SyncProgressSink.None,
    ): AppUsageSyncResult = withContext(Dispatchers.IO) {
        val now = clock()
        if (cursor.lastQueriedThroughMillis >= now) {
            return@withContext AppUsageSyncResult(emptyList(), emptyList(), emptyList(), emptyList(), AppUsageCursor(now))
        }

        progress.phase("reading-events", "Reading app usage")
        val newEvents = queryEvents(cursor.lastQueriedThroughMillis, now) { progress.advance() }
        val affectedDates = newEvents.map { AppUsageNormalizer.epochMillisToUtcDate(it.timestampMillis) }.toSet()

        progress.phase("rebuilding-days", "Rebuilding usage days", affectedDates.size)

        val sessionRows = mutableListOf<Map<String, JsonElement>>()
        val dailyRows = mutableListOf<Map<String, JsonElement>>()
        val documents = mutableListOf<DocumentInputDto>()
        for (date in affectedDates.sorted()) {
            val dayStart = date.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
            val dayEnd = minOf(date.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(), now)
            val dayEvents = queryEvents(dayStart, dayEnd)
            val sessions = AppUsageNormalizer.mergeSessions(dayEvents, dayStart, dayEnd)

            sessionRows += sessions.map { AppUsageNormalizer.sessionRow(it, labelResolver(it.packageName)) }
            dailyRows += AppUsageNormalizer.dailyRows(sessions, date, labelResolver)
            documents += AppUsageNormalizer.buildDayDocument(
                sessions = sessions,
                pickups = AppUsageNormalizer.pickupCount(dayEvents),
                firstUnlockMillis = AppUsageNormalizer.firstUnlockMillis(dayEvents),
                lastUseMillis = AppUsageNormalizer.lastUseMillis(dayEvents),
                date = date,
                providerId = PROVIDER_ID,
                sourceId = "$SOURCE_TYPE:$ACCOUNT_ID_LOCAL",
                labelResolver = labelResolver,
            )
            progress.advance()
        }
        if (documents.isNotEmpty()) {
            Log.i(TAG, "Rebuilt ${documents.size} attention-timeline day document(s): ${affectedDates.sorted().joinToString(", ")}")
        }

        AppUsageSyncResult(
            rebuiltDates = affectedDates.sorted().map { it.toString() },
            sessionRows = sessionRows,
            dailyRows = dailyRows,
            documents = documents,
            cursor = AppUsageCursor(now),
        )
    }

    /** The events of interest in `[startMillis, endMillis)`; [onEvent] hears every event read, kept or not. */
    private fun queryEvents(startMillis: Long, endMillis: Long, onEvent: () -> Unit = {}): List<RawUsageEvent> {
        val events = mutableListOf<RawUsageEvent>()
        val usageEvents = usageStatsManager.queryEvents(startMillis, endMillis)
        val event = UsageEvents.Event()
        while (usageEvents.hasNextEvent()) {
            usageEvents.getNextEvent(event)
            onEvent()
            val kind = kindFor(event.eventType) ?: continue
            val packageName = event.packageName ?: continue
            events += RawUsageEvent(packageName, event.timeStamp, kind, event.className)
        }
        return events
    }

    // MOVE_TO_FOREGROUND/MOVE_TO_BACKGROUND share their values with API 29's
    // ACTIVITY_RESUMED/ACTIVITY_PAUSED, and on every OS version they fire per
    // activity, not per app. The event's class name carries the activity, so
    // AppUsageNormalizer.mergeSessions can fold one app's overlapping
    // activities into a single session.
    @Suppress("DEPRECATION")
    private fun kindFor(eventType: Int): UsageEventKind? = when (eventType) {
        UsageEvents.Event.MOVE_TO_FOREGROUND -> UsageEventKind.FOREGROUND
        UsageEvents.Event.MOVE_TO_BACKGROUND -> UsageEventKind.BACKGROUND
        UsageEvents.Event.SCREEN_INTERACTIVE -> UsageEventKind.SCREEN_INTERACTIVE
        UsageEvents.Event.SCREEN_NON_INTERACTIVE -> UsageEventKind.SCREEN_NON_INTERACTIVE
        UsageEvents.Event.KEYGUARD_HIDDEN -> UsageEventKind.KEYGUARD_HIDDEN
        else -> null
    }
}
