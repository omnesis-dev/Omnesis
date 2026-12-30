// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.lifecycle.ViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.client.modelPending
import dev.omnesis.android.transport.dto.ModelPending
import javax.inject.Inject
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest

/** The model that turns documents into what search compares. */
internal const val EMBEDDER_ROLE = "embedder"

/** The roles whose waiting work is shown. */
internal val ENRICHING_ROLES = setOf(EMBEDDER_ROLE, IMAGE_EMBEDDER_ROLE, IMAGE_CAPTIONER_ROLE, "transcriber", "ocr")

/** Follows how much waits for each model that enriches data, while a page about models is open. */
@HiltViewModel
class ModelPendingViewModel internal constructor(
    /** The paired gateway, or null while there is none. */
    private val gateway: () -> AdminClient?,
    /** Whether that gateway counts what waits. One that does not is never asked. */
    private val offered: StateFlow<Boolean>,
    private val busyPollMs: Long = 3_000,
    private val idlePollMs: Long = 30_000,
) : ViewModel() {

    @Inject constructor(session: SessionManager) : this({ session.session?.admin }, session.modelPendingAvailable)

    private val _state = MutableStateFlow<Map<String, ModelPending>>(emptyMap())

    /** What waits, by role; empty until it is known and on a gateway that does not say. */
    val state = _state.asStateFlow()

    /** Reads until cancelled: often while a model is working, and now and then otherwise. */
    suspend fun follow() = offered.collectLatest { counts ->
        if (!counts) _state.value = emptyMap()
        while (counts) {
            read()
            val working = _state.value.values.any { it.phase == ModelPending.Phase.WORKING }
            delay(if (working) busyPollMs else idlePollMs)
        }
    }

    /** A failed read keeps what was last known. */
    private suspend fun read() {
        val admin = gateway() ?: return
        try {
            val roles = admin.modelPending().filter { it.role in ENRICHING_ROLES }.associateBy { it.role }
            if (gateway() === admin) _state.value = roles
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // The next read may succeed.
        }
    }
}
