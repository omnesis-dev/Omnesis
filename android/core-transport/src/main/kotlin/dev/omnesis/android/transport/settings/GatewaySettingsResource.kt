// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * What one gateway settings screen has read, and the change it is making.
 *
 * A read that began before a change is dropped when it answers after it, so a screen never goes
 * back to showing the state the change replaced.
 */
class GatewaySettingsResource<T : Any> {
    data class State<T>(
        val value: T? = null,
        /** Why the last read failed. A value read before stays on screen beside it. */
        val loadError: Throwable? = null,
        /** Why the last change was not made. */
        val failure: Throwable? = null,
        /** The change under way. */
        val busy: String? = null,
    )

    private val mutable = MutableStateFlow(State<T>())
    val state = mutable.asStateFlow()
    private var revision = 0

    suspend fun load(read: suspend () -> T) {
        if (mutable.value.busy != null) return
        val started = revision
        try {
            val next = read()
            if (started == revision) mutable.value = mutable.value.copy(value = next, loadError = null)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (started == revision) mutable.value = mutable.value.copy(loadError = error)
        }
    }

    /** Makes one change at a time. The change returns the new state, or null to keep what is shown. */
    suspend fun perform(name: String, change: suspend () -> T?): Boolean {
        if (mutable.value.busy != null) return false
        mutable.value = mutable.value.copy(busy = name, failure = null)
        revision += 1
        return try {
            change()?.let { mutable.value = mutable.value.copy(value = it, loadError = null) }
            true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            mutable.value = mutable.value.copy(failure = error)
            false
        } finally {
            mutable.value = mutable.value.copy(busy = null)
            revision += 1
        }
    }
}
