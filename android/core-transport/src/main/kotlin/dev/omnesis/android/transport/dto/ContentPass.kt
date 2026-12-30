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
    /** What the source says to expect; see [ResyncContentNote]. */
    val note: String? = null,
)

/** What a source says to expect of reading one kind of content again. A note this build does not know says nothing. */
object ResyncContentNote {
    /** All of the source is read again. */
    const val WHOLE_SOURCE = "whole-source"

    /** The service stops serving old files. */
    const val MAY_MISS_EXPIRED = "may-miss-expired"

    /** Pictures inside the text of a message can be left out. */
    const val MAY_MISS_INLINE = "may-miss-inline"

    /** Files the app keeps in the cloud alone, not on the computer, cannot be read. */
    const val MAY_MISS_CLOUD_ONLY = "may-miss-cloud-only"
}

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

    /** Whether it will move on without being asked. */
    val underWay: Boolean get() = this == WAITING || this == RUNNING

    companion object {
        /** A state this build does not know offers nothing to press, so it reads as null. */
        fun of(wire: String): ContentPassState? = entries.firstOrNull { it.name.equals(wire, ignoreCase = true) }
    }
}

/** One entry of a source listing's `contentPasses`: how far reading that content again has come, over all its devices. */
@Serializable
data class ContentPass(
    /** A [ResyncContent.wire] value. */
    val content: String = "",
    /** A [ContentPassState], in lower case. */
    val state: String = "",
    val seen: Int = 0,
    val added: Int = 0,
    /** Items that could not be fetched, [gone] included. */
    val failed: Int = 0,
    /** Of [failed], how many no later pass can fetch either. */
    val gone: Int = 0,
    /** Why it stopped early, in a sentence. A gateway that does not say sends none. */
    val reason: String? = null,
    /** A re-read of the whole source carries it, which goes on to its end. */
    val whole: Boolean = false,
) {
    val passState: ContentPassState? get() = ContentPassState.of(state)

    /** Of [failed], how many another pass may still fetch. */
    val missed: Int get() = (failed - gone).coerceAtLeast(0)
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
    /** Pictures that could not be fetched, [gone] included. */
    val failed: Int = 0,
    /** Of [failed], how many no later pass can fetch either. */
    val gone: Int = 0,
    /** The source is paused, so what is under way goes on only once it is resumed. */
    val paused: Boolean = false,
    /** Why it stopped early, in a sentence. A gateway that does not say sends none. */
    val reason: String? = null,
    /** What the source says to expect; see [ResyncContentNote]. */
    val note: String? = null,
) {
    val passState: ContentPassState? get() = ContentPassState.of(state)

    /** Of [failed], how many another pass may still fetch. */
    val missed: Int get() = (failed - gone).coerceAtLeast(0)

    /** Whether the owner can stop it now. A source read as a whole goes on to its end. */
    val stoppable: Boolean get() = narrow && passState?.underWay == true

    /** Whether the owner can start it now, for the first time or again. */
    val startable: Boolean
        get() = when (passState) {
            ContentPassState.OFFERED, ContentPassState.FAILED -> true
            ContentPassState.DONE -> missed > 0
            else -> false
        }
}

/** The small copies kept of one source's pictures, in `sources` on `GET /admin/image-search`. */
@Serializable
data class PictureCopies(val sourceId: String = "", val images: Int = 0, val bytes: Long = 0)

/** `GET /admin/image-search`: the small copies by source, and the sources whose older pictures can be fetched. */
@Serializable
data class ImageSearchAdmin(
    /** As in [ImageSearchStatus.state]. */
    val state: String = "",
    val sources: List<PictureCopies> = emptyList(),
    /** Null on a gateway that cannot fetch them. */
    val olderPictures: List<OlderPictures>? = null,
    /** The gateway lets the owner delete a source's copies from any device. */
    val deletesCopies: Boolean = false,
)

/** What `DELETE /admin/image-search/copies` answers. */
@Serializable
data class DeletedCopies(val deleted: Int = 0)
