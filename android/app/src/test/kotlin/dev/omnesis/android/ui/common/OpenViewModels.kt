// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/**
 * The view models a test opened over a real server. A request still under way comes back on the main
 * dispatcher, so [close] waits for all of them; call it before `Dispatchers.resetMain()`. Otherwise
 * the late answer finds no main dispatcher and fails whichever test runs next.
 */
internal class OpenViewModels {
    private val opened = mutableListOf<ViewModel>()

    fun <T : ViewModel> open(model: T): T = model.also { opened += it }

    /** [stopServer] runs once the work is cancelled, so that a request waiting for an answer ends too. */
    fun close(stopServer: () -> Unit) {
        opened.forEach { it.viewModelScope.cancel() }
        stopServer()
        runBlocking { withTimeout(30_000) { opened.map { it.viewModelScope.coroutineContext.job }.joinAll() } }
    }
}
