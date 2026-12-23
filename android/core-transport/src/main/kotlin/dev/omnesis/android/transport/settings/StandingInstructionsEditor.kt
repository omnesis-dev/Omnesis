// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.StandingInstructions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The owner's OMNESIS.md while it is being edited. A draft outlives the screen, a failed save and a
 * version saved elsewhere: only discarding it, or saving it, ends it.
 */
class StandingInstructionsEditor(initial: State = State()) {
    data class State(
        val latest: StandingInstructions? = null,
        val text: String = "",
        /** The text the draft is compared with. */
        val original: String = "",
        val loadError: Throwable? = null,
        val failure: Throwable? = null,
        val working: Boolean = false,
        /** The file changed elsewhere since this edit began; the next save replaces that version. */
        val conflicted: Boolean = false,
        val saved: Boolean = false,
        /** No file yet: the editor opens once the owner chooses to write one. */
        val writing: Boolean = false,
    ) {
        val dirty: Boolean get() = text != original

        /** A file whose content is not served can only be deleted. */
        val editable: Boolean get() = latest != null && latest.problem == null && (latest.exists || writing)
        val bytes: Int get() = text.toByteArray().size
        val overLimit: Boolean get() = latest?.maxBytes?.let { bytes > it } == true
        val canSave: Boolean get() = editable && dirty && !working && !overLimit

        internal fun adopt(next: StandingInstructions) =
            copy(latest = next, original = next.content.orEmpty(), text = next.content.orEmpty(), writing = false)
    }

    private val mutable = MutableStateFlow(initial)
    val state = mutable.asStateFlow()

    fun beginWriting() = update { copy(writing = true, text = TEMPLATE) }

    fun type(text: String) = update { copy(text = text) }

    fun discard() = update {
        copy(text = original, conflicted = false, failure = null, writing = writing && latest?.exists == true)
    }

    /** Reads the file. A draft stays as it is, and is saved over the version it started from. */
    suspend fun load(client: GatewaySettingsClient) {
        if (mutable.value.working) return
        try {
            val next = client.standingInstructions()
            update {
                when {
                    working -> this
                    // A file that already says what the draft says is no conflict.
                    dirty && next.content != text -> copy(latest = next, loadError = null, conflicted = conflicted || next.updatedAt != latest?.updatedAt)
                    else -> adopt(next).copy(loadError = null)
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            update { copy(loadError = error) }
        }
    }

    suspend fun save(client: GatewaySettingsClient) {
        val sent = mutable.value.takeIf { it.canSave } ?: return
        change(client) {
            val next = client.saveStandingInstructions(sent.text, sent.latest?.updatedAt)
            // Words typed while the save was under way stay, and count as unsaved.
            update { adopt(next).copy(original = sent.text, text = text, saved = true) }
        }
    }

    suspend fun delete(client: GatewaySettingsClient) {
        val current = mutable.value.takeUnless { it.working } ?: return
        change(client) {
            val next = client.deleteStandingInstructions(current.latest?.updatedAt)
            update { adopt(next) }
        }
    }

    private suspend fun change(client: GatewaySettingsClient, action: suspend () -> Unit) {
        update { copy(working = true, failure = null, saved = false) }
        try {
            action()
            update { copy(conflicted = false) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if ((error as? GatewayException.ServerError)?.status == 409) takeCurrentVersion(client) else update { copy(failure = error) }
        } finally {
            update { copy(working = false) }
        }
    }

    /** Takes the current version as the one the next save replaces, and says so. The draft stays. */
    private suspend fun takeCurrentVersion(client: GatewaySettingsClient) {
        update { copy(conflicted = true) }
        val current = try {
            client.standingInstructions()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return
        }
        update { adopt(current).copy(text = text, writing = true) }
    }

    private inline fun update(change: State.() -> State) {
        mutable.value = mutable.value.change()
    }

    companion object {
        /** The first lines of a new file. */
        const val TEMPLATE =
            "# OMNESIS.md\n\nStanding instructions for my Omnesis agent.\n\n## About me\n\n\n## How I want answers\n\n\n## Conventions\n"

        private var kept: Pair<String, StandingInstructionsEditor>? = null

        /** The editor for the gateway this phone is paired with. Pairing with another starts afresh. */
        @Synchronized
        fun shared(gateway: String): StandingInstructionsEditor {
            kept?.takeIf { it.first == gateway }?.let { return it.second }
            return StandingInstructionsEditor().also { kept = gateway to it }
        }
    }
}
