// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.HostUpdateSnapshot
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Follows an update of the gateway's own computer. The gateway restarts in the middle, so a
 * dropped connection is expected, and only the version it reports afterwards says it is updated.
 */
class HostUpdateTracker(private val now: () -> Long = System::currentTimeMillis) {
    sealed interface Phase {
        data object Idle : Phase

        /** The gateway was asked to start and has not confirmed it yet. */
        data class Starting(val target: String) : Phase
        data class Updating(val target: String, val reconnecting: Boolean) : Phase
        data class Updated(val version: String) : Phase

        /** The updater finished, yet the gateway still answers with another version. */
        data class NotRunning(val target: String, val running: String?) : Phase
        data class Failed(val target: String, val detail: String?) : Phase

        /** The gateway did not come back in time. */
        data class Unreachable(val target: String) : Phase
    }

    data class State(
        val plan: HostUpdateSnapshot.Plan? = null,
        val version: String? = null,
        val loaded: Boolean = false,
        val loadError: Throwable? = null,
        val failure: Throwable? = null,
        val phase: Phase = Phase.Idle,
        /** The update the owner is asked to confirm, read again just before asking. */
        val confirming: HostUpdateSnapshot.Plan? = null,
    ) {
        val following: Boolean get() = phase is Phase.Starting || phase is Phase.Updating
    }

    private val mutable = MutableStateFlow(State())
    val state = mutable.asStateFlow()
    private var lastHeard = now()
    private var finishedAt: Long? = null

    suspend fun load(client: GatewaySettingsClient) {
        if (mutable.value.following) return
        attempt({ copy(loadError = it) }) {
            val snapshot = client.hostUpdate()
            val version = client.runningGatewayVersion() ?: mutable.value.version
            update { copy(plan = snapshot.plan, version = version, loaded = true, loadError = null) }
            val phase = mutable.value.phase
            if (phase is Phase.Unreachable) {
                update { copy(phase = if (version == phase.target) Phase.Updated(phase.target) else Phase.Idle) }
            }
            val operation = snapshot.operation ?: return@attempt
            if (operation.active) {
                follow(operation, client)
            } else if (mutable.value.phase == Phase.Idle && operation.state == "failed" && operation.targetVersion != version) {
                update { copy(phase = Phase.Failed(operation.targetVersion, operation.detail)) }
            }
        }
    }

    /** Reads the plan again, so what is confirmed is what will run. */
    suspend fun review(client: GatewaySettingsClient) {
        if (mutable.value.following) return
        update { copy(failure = null) }
        attempt({ copy(failure = it) }) {
            val snapshot = client.hostUpdate()
            update { copy(plan = snapshot.plan) }
            val operation = snapshot.operation
            if (operation?.active == true) follow(operation, client)
            else update { copy(confirming = snapshot.plan?.takeIf { it.supported != false }) }
        }
    }

    fun dismiss() = update { copy(confirming = null) }

    suspend fun start(plan: HostUpdateSnapshot.Plan, client: GatewaySettingsClient) {
        if (mutable.value.following) return
        lastHeard = now()
        finishedAt = null
        update { copy(failure = null, confirming = null, phase = Phase.Starting(plan.targetVersion)) }
        try {
            client.startHostUpdate(plan.id)?.let { follow(it, client) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (refused(error)) {
                update { copy(phase = Phase.Idle, failure = error) }
            } else {
                // The connection dropped. The update may have started and be restarting the gateway.
                update { copy(phase = Phase.Updating(plan.targetVersion, reconnecting = true)) }
            }
        }
    }

    /** One look at the update under way; [run] calls it every couple of seconds. */
    suspend fun poll(client: GatewaySettingsClient) {
        val target = when (val phase = mutable.value.phase) {
            is Phase.Starting -> phase.target
            is Phase.Updating -> phase.target
            else -> return
        }
        try {
            val snapshot = client.hostUpdate()
            lastHeard = now()
            update { copy(plan = snapshot.plan) }
            // No record of an update: it never started, unless the gateway already moved on.
            snapshot.operation?.let { follow(it, client) } ?: conclude(target, client)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            update {
                copy(phase = if (now() - lastHeard > PATIENCE_MS) Phase.Unreachable(target) else Phase.Updating(target, reconnecting = true))
            }
        }
    }

    /** Follows the update while the screen is shown. */
    suspend fun run(client: GatewaySettingsClient) {
        while (mutable.value.following) {
            poll(client)
            delay(2_000)
        }
    }

    /**
     * Whether the gateway itself said no, so nothing started. A proxy or the relay answering for a
     * gateway that is already gone, or an answer cut short, says nothing about the update.
     */
    private fun refused(error: Exception): Boolean = when (error) {
        is GatewayException.ServerError -> error.status != 502 && error.status != 504
        is GatewayException.Unauthorized, is GatewayException.Forbidden, is GatewayException.NotFound -> true
        else -> false
    }

    private suspend fun follow(operation: HostUpdateSnapshot.Operation, client: GatewaySettingsClient) {
        lastHeard = now()
        when (operation.state) {
            "succeeded" -> conclude(operation.targetVersion, client)
            "failed" -> update { copy(phase = Phase.Failed(operation.targetVersion, operation.detail)) }
            else -> update { copy(phase = Phase.Updating(operation.targetVersion, reconnecting = false)) }
        }
    }

    /** The updater is done; the version the gateway reports decides whether the update is. */
    private suspend fun conclude(target: String, client: GatewaySettingsClient) {
        val running = try {
            client.runningGatewayVersion()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return update { copy(phase = Phase.Updating(target, reconnecting = true)) }
        }
        update { copy(version = running ?: version) }
        if (running == target) return update { copy(phase = Phase.Updated(target), plan = null) }
        // The gateway may still be on its way down to restart.
        val since = finishedAt ?: now().also { finishedAt = it }
        update {
            copy(phase = if (now() - since > SETTLING_MS) Phase.NotRunning(target, running) else Phase.Updating(target, reconnecting = false))
        }
    }

    private suspend fun attempt(failed: State.(Throwable) -> State, action: suspend () -> Unit) {
        try {
            action()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            update { failed(error) }
        }
    }

    private inline fun update(change: State.() -> State) {
        mutable.value = mutable.value.change()
    }

    companion object {
        /** How long the gateway may stay away, or keep its old version, before the screen says so. */
        const val PATIENCE_MS = 900_000L
        const val SETTLING_MS = 90_000L
    }
}
