// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.SourceRemediation
import dev.omnesis.android.transport.dto.SourceSyncStatus
import dev.omnesis.android.transport.sourcesetup.ListedSource
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.roundToInt

/**
 * A sign-in on one computer that has lapsed or is about to, with every source it feeds. Signing in
 * once renews them all.
 */
data class SignInAgainGroup(
    val providerType: String,
    val accountId: String,
    val deviceId: String,
    val sourceIds: List<String>,
    /** The type whose sign-in is run; any of the group would do. */
    val sourceType: String,
    /** Set while the sign-in still works, with when it stops when known. */
    val isExpiring: Boolean = false,
    val expiresAt: Instant? = null,
) {
    internal val signInKey get() = "$providerType:$accountId@$deviceId"
}

/** A fix to carry out on one computer, with the sources waiting for it. */
data class RemediationGroup(val deviceId: String?, val remediation: SourceRemediation, val sourceIds: List<String>)

/** A device that lost its access, with the sources that wait for it to be paired again. */
data class ReconnectGroup(val device: DeviceRecord, val sourceIds: List<String>)

/** What needs the person's attention, read out of the sources' statuses. */
data class SourceAttention(
    /** Nothing else can be fixed on these devices first, so their sources are in no other group for them. */
    val reconnects: List<ReconnectGroup> = emptyList(),
    val lapsed: List<SignInAgainGroup> = emptyList(),
    val expiring: List<SignInAgainGroup> = emptyList(),
    val remediations: List<RemediationGroup> = emptyList(),
) {
    val isEmpty: Boolean get() = reconnects.isEmpty() && lapsed.isEmpty() && expiring.isEmpty() && remediations.isEmpty()

    companion object {
        /** [devices] are all the gateway lists, among them the ones it says to pair again. */
        fun of(
            sources: List<ListedSource>,
            statuses: Map<String, SourceSyncStatus>,
            devices: List<DeviceRecord> = emptyList(),
        ): SourceAttention {
            val all = sources.flatMap { reports(it, statuses[it.id]) }
            val entries = all.reachable(devices)
            val lapsed = groups(entries, "needs-auth")
            val needed = lapsed.mapTo(HashSet()) { it.signInKey }
            return SourceAttention(
                reconnects = reconnects(all, devices),
                lapsed = lapsed,
                expiring = groups(entries, "auth-expiring").filter { it.signInKey !in needed },
                remediations = remediations(entries),
            )
        }

        /**
         * The sign-in behind [sourceId] on one of its computers, whether or not it has lapsed; null
         * when the source does not run on one.
         */
        fun signInBehind(
            sourceId: String,
            sources: List<ListedSource>,
            statuses: Map<String, SourceSyncStatus>,
            devices: List<DeviceRecord> = emptyList(),
        ): SignInAgainGroup? {
            val entries = sources.flatMap { reports(it, statuses[it.id]) }.reachable(devices)
            val own = entries.filter { it.source.id == sourceId && it.provider != null }
            val chosen = own.firstOrNull { it.status.state == "needs-auth" } ?: own.firstOrNull { it.status.state == "auth-expiring" }
                ?: own.firstOrNull()
            return chosen?.let { groupAround(it, entries) }
        }

        /** One computer's word on one source. */
        private class Report(val source: ListedSource, val status: SourceSyncStatus, parent: SourceSyncStatus, deviceId: String?) {
            val deviceId = deviceId?.ifEmpty { null }
            val consentExpiresAt = status.consentExpiresAt ?: parent.consentExpiresAt
            val provider = (status.providerId ?: parent.providerId)
                ?.split(':', limit = 2)?.takeIf { it.size == 2 }?.let { (type, account) -> type to account }
        }

        private fun reports(source: ListedSource, status: SourceSyncStatus?): List<Report> {
            if (status == null) return emptyList()
            val members = status.members.orEmpty()
            if (members.isEmpty()) return listOf(Report(source, status, status, status.deviceId ?: source.deviceId))
            return members.map { Report(source, it, status, it.deviceId) }
        }

        private fun List<Report>.reachable(devices: List<DeviceRecord>): List<Report> {
            val lost = devices.filter { it.isToPairAgain }.mapTo(HashSet()) { it.id }
            return filter { it.deviceId !in lost }
        }

        private fun reconnects(entries: List<Report>, devices: List<DeviceRecord>): List<ReconnectGroup> =
            devices.filter { it.isToPairAgain }.sortedWith(compareBy({ it.name }, { it.id })).mapNotNull { device ->
                entries.filter { it.deviceId == device.id && it.status.state in WAITING_STATES }
                    .map { it.source.id }.distinct().sorted()
                    .takeIf { it.isNotEmpty() }?.let { ReconnectGroup(device, it) }
            }

        /** What a source says while it waits for the person. */
        private val WAITING_STATES = setOf("error", "needs-auth", "auth-expiring")

        private fun groups(entries: List<Report>, state: String): List<SignInAgainGroup> =
            entries.filter { it.status.state == state }.mapNotNull { groupAround(it, entries) }
                .groupBy { it.signInKey }.values
                .map { same -> same.first().copy(expiresAt = same.mapNotNull { it.expiresAt }.minOrNull()) }
                .sortedBy { it.signInKey }

        /** Every source that shares [entry]'s provider account on its computer. */
        private fun groupAround(entry: Report, entries: List<Report>): SignInAgainGroup? {
            val provider = entry.provider ?: return null
            val deviceId = entry.deviceId ?: return null
            val siblings = entries.filter { it.provider == provider && it.deviceId == deviceId }.map { it.source }
            val isExpiring = entry.status.state == "auth-expiring"
            return SignInAgainGroup(
                providerType = provider.first,
                accountId = provider.second,
                deviceId = deviceId,
                sourceIds = siblings.map { it.id }.distinct().sorted(),
                sourceType = siblings.minOf { it.type },
                isExpiring = isExpiring,
                expiresAt = entry.consentExpiresAt?.takeIf { isExpiring }?.let(SourceMoment::instant),
            )
        }

        private fun remediations(entries: List<Report>): List<RemediationGroup> =
            entries.filter { it.status.state == "error" && it.status.remediation != null }
                .groupBy { Triple(it.deviceId.orEmpty(), it.status.remediation?.summary.orEmpty(), it.status.remediation?.executable.orEmpty()) }
                .toSortedMap(compareBy({ it.first }, { it.second }, { it.third })).values
                .mapNotNull { same ->
                    same.first().status.remediation?.let { fix ->
                        RemediationGroup(same.first().deviceId, fix, same.map { it.source.id }.distinct().sorted())
                    }
                }
    }
}

/** Moments as the gateway writes them. */
object SourceMoment {
    /** Reads a full timestamp, or a bare day as the day it is here. */
    fun instant(text: String): Instant? =
        runCatching { OffsetDateTime.parse(text).toInstant() }.getOrNull()
            ?: runCatching { LocalDate.parse(text).atStartOfDay(ZoneId.systemDefault()).toInstant() }.getOrNull()

    fun day(instant: Instant, locale: Locale): String =
        DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG).withLocale(locale).withZone(ZoneId.systemDefault()).format(instant)

    /** How long to wait, in round units; null when there is nothing to wait for. */
    fun wait(milliseconds: Double?): Words? {
        if (milliseconds == null || !milliseconds.isFinite() || milliseconds <= 0) return null
        val minutes = ceil(milliseconds.coerceAtMost(1e12) / 60_000).toInt()
        val hours = (minutes / 60.0).roundToInt()
        return when {
            minutes <= 1 -> words(R.string.add_source_wait_minute)
            minutes < 60 -> words(R.string.add_source_wait_minutes, minutes)
            hours <= 1 -> words(R.string.add_source_wait_hour)
            else -> words(R.string.add_source_wait_hours, hours)
        }
    }
}
