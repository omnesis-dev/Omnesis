// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.sources

import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import javax.inject.Inject
import javax.inject.Singleton

/** What one screen did to a source, or found out about it. */
sealed interface SourceChange {
    val sourceId: String

    data class Removed(override val sourceId: String) : SourceChange
    data class Updated(override val sourceId: String) : SourceChange
}

/**
 * Tells the other screens about a source this phone changed. The gateway announces a change only to the devices that
 * host the source, so a phone that manages someone else's source hears nothing over its socket.
 */
@Singleton
class SourceChanges @Inject constructor() {
    private val _events = MutableSharedFlow<SourceChange>(extraBufferCapacity = 16)
    val events = _events.asSharedFlow()

    fun announce(change: SourceChange) {
        _events.tryEmit(change)
    }
}
