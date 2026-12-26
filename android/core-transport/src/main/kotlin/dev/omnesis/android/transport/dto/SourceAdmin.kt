// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

// What managing a source that already exists reads and sends: the devices that can host it, the
// answers of a sync and a resync, its coverage watermark, and its one-time history import.

/** A device that can run a source type, as its descriptor lists it. */
@Serializable
data class DescriptorDevice(val id: String, val name: String = "")

/** One answer of `POST /admin/sources/:id/sync`: what a device did with the sync it was sent. */
@Serializable
data class SourceSyncCounts(val triggered: Int? = null, val disabled: Int? = null)

@Serializable
data class SourceSyncMember(
    val deviceId: String,
    val ok: Boolean = false,
    val triggered: Int? = null,
    val error: String? = null,
)

/** [results] carries one row per device of a shared source; a single-host source names [deviceId]. */
@Serializable
data class SourceSyncOutcome(
    val deviceId: String? = null,
    val result: SourceSyncCounts? = null,
    val results: List<SourceSyncMember>? = null,
)

/** Where the sync of a resync went, by each device's answer, and what was deleted first. */
@Serializable
data class SourceResyncOutcome(
    val mode: String? = null,
    /** `stream` when one device's contribution was deleted first, `cursor` when nothing was its own. */
    val scope: String? = null,
    val deviceIds: List<String> = emptyList(),
    val restarting: List<String> = emptyList(),
    val skipped: List<String> = emptyList(),
    val disabled: List<String> = emptyList(),
    /** The [ResyncContent.wire] kind of content it was limited to. */
    val content: String? = null,
    /** False when the source has to be read whole to find [content]. */
    val narrow: Boolean? = null,
)

/** What a source's sync or resync answered, for the line that says where it went. */
sealed interface SourceActionAnswer {
    /** Whether a device that was asked refused, even when others took it. */
    val failedSomewhere: Boolean get() = false

    data class Sync(val outcome: SourceSyncOutcome) : SourceActionAnswer {
        override val failedSomewhere: Boolean get() = outcome.results.orEmpty().any { !it.ok }
    }

    data class Resync(val outcome: SourceResyncOutcome) : SourceActionAnswer
}

/** How far a source's data is known to reach, from `GET /admin/watermarks`. Times are ISO-8601. */
@Serializable
data class SourceWatermark(
    val sourceId: String,
    val guarantee: String = "",
    val semanticTimeThrough: String? = null,
    val observedAt: String? = null,
    val detail: String? = null,
    val generation: Int = 0,
    val committedAt: String? = null,
)

/** A source's own form for importing its full history once, from a file on the computer that runs it. */
@Serializable
data class HistoryImportSpec(
    val label: String = "",
    val description: String? = null,
    val fields: List<HistoryImportField> = emptyList(),
) {
    /** The fields to show for [values]: those with no condition, and those whose condition holds. */
    fun visibleFields(values: Map<String, String>): List<HistoryImportField> =
        fields.filter { field -> field.condition?.let { values[it.field] == it.equals } ?: true }

    /** What the import is started with: the visible fields' values, trimmed, without the empty ones. */
    fun submission(values: Map<String, String>): Map<String, String> =
        visibleFields(values).mapNotNull { field ->
            values[field.key]?.trim()?.takeIf { it.isNotEmpty() }?.let { field.key to it }
        }.toMap()

    /** Whether every required field that shows has a value. */
    fun isComplete(values: Map<String, String>): Boolean {
        val submission = submission(values)
        return visibleFields(values).none { it.required && it.key !in submission }
    }
}

@Serializable
data class HistoryImportField(
    val key: String,
    val label: String = "",
    /** `text`, `select`, `secret`, `directory` or `file`; any other reads as text. */
    val type: String = "text",
    val required: Boolean = false,
    val help: String? = null,
    val options: List<HistoryImportOption> = emptyList(),
    @kotlinx.serialization.SerialName("when") val condition: HistoryImportCondition? = null,
)

@Serializable
data class HistoryImportOption(val value: String, val label: String = "")

@Serializable
data class HistoryImportCondition(val field: String, val equals: String)

@Serializable
data class HistoryImportBody(val values: Map<String, String>)

/** The started import, and the device running it. */
@Serializable
data class HistoryImportStarted(val flowId: String, val deviceId: String? = null)

/** An import as it stands, the first event of its feed. */
@Serializable
data class HistoryImportSnapshot(
    val state: String = "",
    val phase: String? = null,
    val processed: Int? = null,
    val total: Int? = null,
    val detail: String? = null,
    val imported: Int = 0,
    val merged: Int = 0,
    val skipped: Int = 0,
    val errorMessage: String? = null,
)

/** One later event of an import's feed: `progress`, or `complete` once it ended. */
@Serializable
data class HistoryImportUpdate(
    val type: String = "",
    val phase: String? = null,
    val processed: Int? = null,
    val total: Int? = null,
    val detail: String? = null,
    val ok: Boolean = false,
    val imported: Int = 0,
    val merged: Int = 0,
    val skipped: Int = 0,
    val error: String? = null,
)
