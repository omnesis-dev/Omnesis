// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto.debug

import kotlinx.serialization.Serializable

// `GET /temporal/window` and `/temporal/items/:id` — the dates the gateway found in the owner's data.

@Serializable
data class CalendarProjection(val sourceId: String? = null, val documentId: String? = null)

@Serializable
data class CalendarMention(
    val sourceId: String? = null,
    val documentId: String? = null,
    val text: String? = null,
    /** The text named a date relative to the document's own, such as "next Tuesday". */
    val relative: Boolean = false,
)

@Serializable
data class CalendarAnnotation(
    val documentIds: List<String> = emptyList(),
    val projectionIds: List<String> = emptyList(),
    val rationale: String? = null,
    val confidence: Double? = null,
)

/** One entry of the calendar. [origin], [kind] and [precision] are kept as the gateway spells them. */
@Serializable
data class CalendarEntry(
    val id: String,
    val label: String = "",
    val origin: String = "",
    val kind: String = "",
    val precision: String = "",
    val start: WireInstant = 0,
    val endExclusive: WireInstant = 0,
    val allDay: Boolean = false,
    val status: String = "",
    val projection: CalendarProjection? = null,
    val mention: CalendarMention? = null,
    val annotation: CalendarAnnotation? = null,
)

@Serializable
data class CalendarMentionCoverage(val unworthyHidden: Boolean = false)

@Serializable
data class CalendarCoverage(val mentions: CalendarMentionCoverage? = null)

@Serializable
data class CalendarPage(
    val items: List<CalendarEntry> = emptyList(),
    val coverage: CalendarCoverage? = null,
    val truncated: Boolean = false,
    val nextCursor: String? = null,
)

@Serializable
data class CalendarEvidence(val documentId: String = "", val quote: String? = null)

@Serializable
data class CalendarItemDetail(val item: CalendarEntry, val evidence: List<CalendarEvidence> = emptyList())
