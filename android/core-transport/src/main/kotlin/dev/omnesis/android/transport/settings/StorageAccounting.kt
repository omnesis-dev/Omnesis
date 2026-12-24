// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.dto.StorageCleanupTarget
import dev.omnesis.android.transport.dto.StorageSnapshot
import java.text.DecimalFormat
import java.text.NumberFormat
import java.text.ParsePosition
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

private val INSTANT = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).withZone(ZoneOffset.UTC)
private val MONTH = Regex("\\d{4}-(0[1-9]|1[0-2])")
private const val GIBIBYTE = 1_073_741_824.0

const val MAX_RETENTION_DAYS = 36_500

/** The gateway takes cutoffs as UTC instants with milliseconds. */
fun storageInstant(instant: Instant): String = INSTANT.format(instant)

/** What one source's documents take, with their share of the search index. */
data class StorageSourceTotal(val id: String, val bytes: Long, /** Dated months only, oldest first. */ val months: List<Month>) {
    /** [month] is `yyyy-MM`. */
    data class Month(val month: String, val bytes: Long)

    /**
     * What the whole months before [cutoff] hold. The month the cutoff falls in has no daily
     * breakdown, so it is not counted.
     */
    fun estimateBefore(cutoff: Instant): Long {
        val month = storageInstant(cutoff).take(7)
        return months.filter { it.month < month }.sumOf { it.bytes }
    }
}

/**
 * Each source's documents, vectors, indexed text and share of the keyword index, largest first.
 * A source with a retention setting or a trim keeps its row after its documents are gone.
 */
fun StorageSnapshot.sourceTotals(): List<StorageSourceTotal> {
    val bytes = mutableMapOf<String, Double>()
    val months = mutableMapOf<String, MutableMap<String, Double>>()
    fun add(source: String, month: String, amount: Double) {
        months.getOrPut(source) { mutableMapOf() }.merge(month, amount, Double::plus)
    }
    for (source in logical?.sources.orEmpty()) {
        bytes.merge(source.sourceId, source.payloadBytes.toDouble(), Double::plus)
        for (month in source.months.orEmpty()) add(source.sourceId, month.month, month.payloadBytes.toDouble())
    }
    val indexed = index?.sources.orEmpty()
    val text = indexed.sumOf { it.textBytes.toDouble() }
    val shared = (index?.lexicalBytes ?: 0).coerceAtLeast(0).toDouble()
    for (row in indexed) {
        val share = if (text > 0) shared * row.textBytes / text else 0.0
        val amount = row.embeddingBytes + row.textBytes + share
        bytes.merge(row.sourceId, amount, Double::plus)
        add(row.sourceId, row.month, amount)
    }
    val ids = bytes.keys + retention.orEmpty().map { it.sourceId } + trimJobs.orEmpty().map { it.sourceId }
    return ids.map { id ->
        StorageSourceTotal(
            id,
            Math.round(bytes[id] ?: 0.0),
            months[id].orEmpty().filterKeys(MONTH::matches).toSortedMap()
                .map { (month, amount) -> StorageSourceTotal.Month(month, Math.round(amount)) },
        )
    }.sortedWith(compareByDescending(StorageSourceTotal::bytes).thenBy(StorageSourceTotal::id))
}

fun StorageSnapshot.retentionDays(sourceId: String): Int? = retention?.firstOrNull { it.sourceId == sourceId }?.maxAgeDays

/** The trims under way for a source, and the last one that ended. */
fun StorageSnapshot.visibleTrims(sourceId: String): List<StorageSnapshot.TrimJob> {
    val jobs = trimJobs.orEmpty().filter { it.sourceId == sourceId }
    return jobs.filter { it.active } + listOfNotNull(jobs.filterNot { it.active }.maxByOrNull { it.updatedAt ?: 0.0 })
}

/** Clean-ups under way, and the last one that ended for each kind. */
fun StorageSnapshot.visibleCleanups(): List<StorageSnapshot.CleanupJob> =
    cleanupJobs.orEmpty().groupBy { it.target }.toSortedMap().values.flatMap { jobs ->
        jobs.filter { it.active } + listOfNotNull(jobs.filterNot { it.active }.maxByOrNull { it.updatedAt ?: 0.0 })
    }

/** What can be cleaned up: the kinds this gateway stores. */
fun StorageSnapshot.cleanupTargets(): List<StorageCleanupTarget> {
    val stored = physical?.stores.orEmpty().map { it.id }
    return StorageCleanupTarget.entries
        .filter { (if (it == StorageCleanupTarget.BRAIN_TRANSCRIPTS) "transcripts" else it.wire) in stored }
        .ifEmpty { listOf(StorageCleanupTarget.BACKUPS, StorageCleanupTarget.CONVERSATIONS) }
}

/** Something the gateway is still doing, which the screen follows closely. */
val StorageSnapshot.pending: Boolean
    get() = accounting?.refreshing == true || trimJobs.orEmpty().any { it.active || it.cleanupPending == true } ||
        cleanupJobs.orEmpty().any { it.active }

/** The limit typed in GiB, in the reader's own number format; null when it is not a positive size. */
fun storageLimitBytes(text: String, locale: Locale = Locale.getDefault()): Long? {
    val trimmed = text.trim()
    val position = ParsePosition(0)
    val value = NumberFormat.getNumberInstance(locale).parse(trimmed, position)?.toDouble()
    if (value == null || position.index != trimmed.length || value <= 0 || value > 8_388_607) return null
    return Math.round(value * GIBIBYTE).takeIf { it > 0 }
}

fun storageLimitText(bytes: Long?, locale: Locale = Locale.getDefault()): String {
    if (bytes == null) return ""
    val format = NumberFormat.getNumberInstance(locale) as? DecimalFormat ?: return (bytes / GIBIBYTE).toString()
    format.isGroupingUsed = false
    format.maximumFractionDigits = 2
    return format.format(bytes / GIBIBYTE)
}
