// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import dev.omnesis.android.transport.dto.ImageSearchStatus
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf

/**
 * Seam through which the photos feature (settings UI, the sync worker, the
 * media-observer job) reaches the live gateway session without depending on
 * the app's composition root. The app binds it to the current session; both
 * accessors return null while unpaired (callers then skip).
 */
interface PhotosSessionProvider {
    /** The active session's sync coordinator, or null while unpaired. */
    fun coordinator(): PhotosSyncCoordinator?

    /** The active pairing's gateway-assigned device id, or null while unpaired. */
    fun deviceId(): String?

    /** Whether the gateway's owner turned Image Understanding on. Small copies are offered, sent and spoken of only then. */
    val imageUnderstanding: Flow<Boolean> get() = flowOf(false)

    /** Whether, and how far, the gateway can find pictures by what they show; null when it cannot say or takes no copies. */
    val imageSearch: Flow<ImageSearchStatus?> get() = flowOf(null)

    /** Whether the gateway can write descriptions of pictures, which outlive the copies they were written from. */
    val describesImages: Flow<Boolean> get() = flowOf(false)

    /** Read [imageUnderstanding] and [imageSearch] again. False when the gateway could not be asked, which leaves the last value. */
    suspend fun refreshImageSearch(): Boolean = true
}
