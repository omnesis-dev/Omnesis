// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.ConfigNode
import dev.omnesis.android.transport.dto.GatewayConfiguration
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** The configuration editor: the gateway's description of its settings, and the edits held until saved. */
class ConfigurationEditor {
    data class State(
        val schema: ConfigNode? = null,
        val draft: ConfigDraft? = null,
        val loadError: Throwable? = null,
        val failure: Throwable? = null,
        /** Why the gateway refused what is set at a path. */
        val problems: Map<ConfigPath, String> = emptyMap(),
        val saving: Boolean = false,
        val saved: Boolean = false,
        /** The configuration changed elsewhere while there were unsaved edits. */
        val changedElsewhere: Boolean = false,
        val reviewing: Boolean = false,
        /** Counts the times the fields must take their text from the draft again. */
        val generation: Int = 0,
    ) {
        /** Why the gateway refused what is set at [path], or something inside it. */
        fun problem(path: ConfigPath): String? =
            if (path.isEmpty()) null else problems.entries.firstOrNull { it.key.take(path.size) == path }?.value

        internal fun adopt(configuration: GatewayConfiguration): State =
            if (draft?.dirty == true) {
                copy(draft = draft.rebase(configuration), changedElsewhere = changedElsewhere || draft.version != configuration.version)
            } else {
                copy(draft = ConfigDraft(configuration), generation = generation + 1)
            }
    }

    private val mutable = MutableStateFlow(State())
    val state = mutable.asStateFlow()

    suspend fun load(client: GatewaySettingsClient) {
        if (mutable.value.saving) return
        try {
            val (schema, current) = coroutineScope {
                val description = async { client.configurationSchema() }
                val configuration = async { client.configuration() }
                description.await() to configuration.await()
            }
            update { if (saving) this else adopt(current).copy(schema = schema, loadError = null) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            update { copy(loadError = error) }
        }
    }

    fun edit(change: ConfigDraft.() -> ConfigDraft) = update { copy(draft = draft?.change(), saved = false) }

    fun discard() = update {
        copy(draft = draft?.discard(), problems = emptyMap(), failure = null, changedElsewhere = false, generation = generation + 1)
    }

    /** Reads the configuration again before the review, so what is reviewed is what will change. */
    suspend fun review(client: GatewaySettingsClient) {
        if (mutable.value.saving || mutable.value.draft?.canSave != true) return
        update { copy(failure = null) }
        attempt {
            val current = client.configuration()
            update { adopt(current).let { it.copy(reviewing = it.draft?.canSave == true) } }
        }
    }

    fun endReview() = update { copy(reviewing = false) }

    suspend fun save(client: GatewaySettingsClient) {
        val draft = mutable.value.draft?.takeIf { it.canSave && !mutable.value.saving } ?: return
        update { copy(saving = true, failure = null, problems = emptyMap(), saved = false) }
        try {
            attempt {
                // A change made elsewhere since the review is shown before anything is written.
                val current = client.configuration()
                if (current.version != draft.version) {
                    update { adopt(current).copy(changedElsewhere = true) }
                    return@attempt
                }
                val next = client.patchConfiguration(draft.patch)
                update { copy(draft = this.draft?.discard(), changedElsewhere = false, saved = true) }
                // An answer without the configuration is read again rather than guessed.
                val now = if (next.config == null) client.configuration() else next
                update { adopt(now) }
            }
        } finally {
            update { copy(saving = false, reviewing = false) }
        }
    }

    private suspend fun attempt(action: suspend () -> Unit) {
        try {
            action()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            update { copy(failure = error, problems = ConfigDraft.problems(error)) }
        }
    }

    private inline fun update(change: State.() -> State) {
        mutable.value = mutable.value.change()
    }
}
