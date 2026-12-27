// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.SavedStateHandle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

/** The setup a screen has open, with the scope its work runs in. */
class OpenSetup<F : Any> internal constructor(internal val id: String) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    var flow by mutableStateOf<F?>(null)

    /** Whether the sources changed because of it. */
    var hasChanged by mutableStateOf(false)
}

/**
 * Keeps an open setup while the system has its screen down.
 *
 * A sign-in waits behind a browser, where Android may destroy the activity and build it again on
 * the way back. View models go with the activity, and the sign-in must not.
 */
@Singleton
class SetupKeeper @Inject constructor() {
    /** Whether the activity is stopped without the person having closed it. */
    var isScreenAway = false
    private val kept = mutableMapOf<String, Kept<*>>()
    private val opened = mutableStateListOf<OpenSetup<*>>()

    /** Whether the person is in the middle of a setup, which nothing opens over by itself. */
    val isSettingUp: Boolean get() = opened.any { it.flow != null }

    /** The setup [savedState]'s screen had open before the system took it down, or an empty one. */
    @Suppress("UNCHECKED_CAST")
    fun <F : Any> open(savedState: SavedStateHandle): OpenSetup<F> {
        val id = savedState.get<String>(SETUP_ID) ?: UUID.randomUUID().toString().also { savedState[SETUP_ID] = it }
        // Ids are unique to one screen's saved state, so the type is the one it was kept with.
        return kept.remove(id)?.setup as OpenSetup<F>? ?: OpenSetup<F>(id).also(opened::add)
    }

    /** The view model of [setup] is gone. Unless its screen comes back, [leave] ends what it has open. */
    fun <F : Any> release(setup: OpenSetup<F>, leave: (F) -> Unit) {
        if (setup.flow != null && isScreenAway) {
            kept[setup.id] = Kept(setup, leave)
            return
        }
        end(setup, leave)
    }

    /** The person closed the app's screen, so nothing kept will be opened again. */
    fun abandon() {
        isScreenAway = false
        kept.values.toList().forEach { it.end() }
        kept.clear()
    }

    private fun <F : Any> end(setup: OpenSetup<F>, leave: (F) -> Unit) {
        setup.flow?.let(leave)
        setup.scope.cancel()
        opened.remove(setup)
    }

    private inner class Kept<F : Any>(val setup: OpenSetup<F>, private val leave: (F) -> Unit) {
        fun end() = end(setup, leave)
    }

    private companion object {
        const val SETUP_ID = "open_setup"
    }
}
