// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

// Reading a source again for one kind of content only: its pictures, or its PDFs.

/** The kind of content a resync in place can be limited to. */
enum class ResyncContent(val wire: String) {
    PICTURES("pictures"),
    PDFS("pdfs"),
}

/** One entry of a source listing's `resyncContents`. */
@Serializable
data class ResyncContentOffer(
    /** A [ResyncContent.wire] value. */
    val content: String = "",
    /** The source can look for that content alone; otherwise all of it is read again. */
    val narrow: Boolean = false,
)

/** How far reading one kind of content again has come. */
enum class ContentPassState {
    /** Not asked for yet. */
    OFFERED,

    /** Asked for; the source has not started. */
    WAITING,
    RUNNING,
    DONE,
    FAILED,
    ;

    /** Whether it can be stopped, and will move on without being asked. */
    val underWay: Boolean get() = this == WAITING || this == RUNNING

    companion object {
        /** A state this build does not know offers nothing to press, so it reads as null. */
        fun of(wire: String): ContentPassState? = entries.firstOrNull { it.name.equals(wire, ignoreCase = true) }
    }
}

/** One source on `GET /admin/image-search`'s `olderPictures`. */
@Serializable
data class OlderPictures(
    val sourceId: String = "",
    val narrow: Boolean = false,
    /** A [ContentPassState], in lower case. */
    val state: String = "",
    val seen: Int = 0,
    val added: Int = 0,
    /** What the source says to expect: [NOTE_WHOLE_SOURCE] or [NOTE_MAY_MISS_EXPIRED]. */
    val note: String? = null,
) {
    val passState: ContentPassState? get() = ContentPassState.of(state)

    companion object {
        const val NOTE_WHOLE_SOURCE = "whole-source"
        const val NOTE_MAY_MISS_EXPIRED = "may-miss-expired"
    }
}

/** `GET /admin/image-search`, of which the app reads the sources whose older pictures can be fetched. */
@Serializable
data class ImageSearchAdmin(val olderPictures: List<OlderPictures> = emptyList())
