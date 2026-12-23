// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.AddressCheck
import dev.omnesis.android.transport.dto.BackendAttestation
import dev.omnesis.android.transport.dto.CloudRelayStatus
import dev.omnesis.android.transport.dto.CodexRuntimeUpdate
import dev.omnesis.android.transport.dto.ConfigNode
import dev.omnesis.android.transport.dto.GatewayConfiguration
import dev.omnesis.android.transport.dto.HostTailscale
import dev.omnesis.android.transport.dto.HostTailscaleResult
import dev.omnesis.android.transport.dto.HostUpdateSnapshot
import dev.omnesis.android.transport.dto.InstallationStatistics
import dev.omnesis.android.transport.dto.RemoteAccess
import dev.omnesis.android.transport.dto.SearchIndexStatus
import dev.omnesis.android.transport.dto.StandingInstructions
import dev.omnesis.android.transport.dto.StorageCleanupTarget
import dev.omnesis.android.transport.dto.StorageSnapshot
import dev.omnesis.android.transport.dto.SweepList
import dev.omnesis.android.transport.dto.TailscaleDevice
import dev.omnesis.android.transport.dto.TailscaleDeviceChange
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.GatewayStepUp
import dev.omnesis.android.transport.http.JSON_MEDIA
import dev.omnesis.android.transport.http.StepUpConfirm
import dev.omnesis.android.transport.http.decodeBody
import dev.omnesis.android.transport.settings.SweepDraft
import dev.omnesis.android.transport.settings.storageInstant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.RequestBody.Companion.toRequestBody
import java.time.Instant

/**
 * The gateway's own settings: standing instructions, storage, updates, statistics, the search
 * index, sweeps, the configuration and how the gateway is reached. A route the gateway does not
 * have answers [dev.omnesis.android.transport.GatewayException.NotFound], which the screens show as
 * "needs a newer gateway". Mirrors the iOS `AdminClient+GatewaySettings`.
 */
class GatewaySettingsClient(private val http: GatewayHttp) {

    /**
     * One JSON request, returning the 2xx body. Dynamic values are whole [segments], encoded once.
     * [confirm] runs the owner's passkey confirmation when the gateway asks for it. Bodies are built
     * as JSON, so a null the gateway acts on is written out.
     */
    private suspend fun send(
        method: String,
        segments: List<String>,
        body: JsonObject? = null,
        confirm: StepUpConfirm? = null,
    ): String {
        val request = http.newRequest(http.urlForSegments(segments))
            .header("Cache-Control", "no-store")
            .method(method, body?.toString()?.toRequestBody(JSON_MEDIA))
            .build()
        return if (confirm == null) http.execute(request) else GatewayStepUp(http, confirm).send(request)
    }

    private suspend inline fun <reified T> call(
        method: String,
        path: String,
        body: JsonObject? = null,
        noinline confirm: StepUpConfirm? = null,
    ): T = decodeBody(send(method, path.split('/'), body, confirm))

    private fun body(build: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject(build)

    // Standing instructions

    suspend fun standingInstructions(): StandingInstructions = call("GET", "admin/instructions")

    /**
     * [expectedUpdatedAt] is the version this edit started from; null says "there was no file".
     * A version changed elsewhere answers 409 and writes nothing.
     */
    suspend fun saveStandingInstructions(content: String, expectedUpdatedAt: String?): StandingInstructions =
        call("PUT", "admin/instructions", body { put("content", content); put("expectedUpdatedAt", expectedUpdatedAt) })

    suspend fun deleteStandingInstructions(expectedUpdatedAt: String?): StandingInstructions =
        call("DELETE", "admin/instructions", body { put("expectedUpdatedAt", expectedUpdatedAt) })

    // Storage

    suspend fun storage(): StorageSnapshot = call("GET", "admin/storage")

    suspend fun measureStorage(): StorageSnapshot = call("POST", "admin/storage/refresh", body())

    /** Null removes the limit; the disk protection stays. */
    suspend fun setStorageLimit(maxBytes: Long?): StorageSnapshot =
        call("PATCH", "admin/storage/policy", body { put("maxBytes", maxBytes) })

    /** Null keeps every date. */
    suspend fun setStorageRetention(sourceId: String, maxAgeDays: Int?): StorageSnapshot =
        call("PATCH", "admin/storage/retention", body { put("sourceId", sourceId); put("maxAgeDays", maxAgeDays) })

    suspend fun trimStorage(sourceId: String, before: Instant) {
        send("POST", listOf("admin", "storage", "trim", "jobs"), body { put("sourceId", sourceId); put("before", storageInstant(before)) })
    }

    /** [keepNewest] applies to backups only. */
    suspend fun startStorageCleanup(target: StorageCleanupTarget, before: Instant, keepNewest: Boolean) {
        send(
            "POST",
            listOf("admin", "storage", "cleanup", "jobs"),
            body {
                put("target", target.wire)
                put("before", storageInstant(before))
                if (target == StorageCleanupTarget.BACKUPS) put("keepNewest", keepNewest)
            },
        )
    }

    suspend fun cancelStorageCleanup(id: String) {
        send("POST", listOf("admin", "storage", "cleanup", "jobs", id, "cancel"), body())
    }

    // Updating the gateway's host

    suspend fun hostUpdate(): HostUpdateSnapshot = call("GET", "admin/fleet/host-update")

    /** Starts exactly the reviewed plan; a plan that no longer stands is refused with 409. */
    suspend fun startHostUpdate(planId: String): HostUpdateSnapshot.Operation? =
        call<HostUpdateSnapshot>("POST", "admin/fleet/host-update", body { put("planId", planId) }).operation

    @Serializable
    private data class Health(val version: String? = null)

    /** The version the gateway answering now runs. */
    suspend fun runningGatewayVersion(): String? = call<Health>("GET", "health").version

    // Installation statistics

    suspend fun installationStatistics(): InstallationStatistics = call("GET", "admin/telemetry")

    /** Choosing here is also the answer to the portal's notice, so it is recorded as answered. */
    suspend fun setInstallationStatistics(enabled: Boolean): InstallationStatistics {
        patchConfiguration(body { putJsonObject("telemetry") { put("enabled", enabled); put("acknowledged", true) } })
        return installationStatistics()
    }

    // Search index

    suspend fun searchIndex(): SearchIndexStatus = call("GET", "index/stats")

    suspend fun rebuildSearchIndex(immediate: Boolean) {
        send("POST", listOf("admin", "index", "rebuild"), body { put("mode", if (immediate) "hard" else "graceful") })
    }

    // Sweeps. Every change answers the whole list again.

    suspend fun sweeps(): SweepList = call("GET", "admin/brain/sweeps")

    suspend fun saveSweep(draft: SweepDraft): SweepList = decodeBody(send("PUT", sweep(draft.id), draft.body()))

    suspend fun forkSweep(id: String): SweepList = decodeBody(send("POST", sweep(id) + "fork", body()))

    suspend fun setSweepEnabled(id: String, enabled: Boolean): SweepList =
        decodeBody(send("POST", sweep(id) + "enabled", body { put("enabled", enabled) }))

    suspend fun deleteSweepFile(id: String): SweepList = decodeBody(send("DELETE", sweep(id)))

    private fun sweep(id: String) = listOf("admin", "brain", "sweeps", id)

    // Configuration

    suspend fun configuration(): GatewayConfiguration = call("GET", "admin/config")

    suspend fun configurationSchema(): ConfigNode = call("GET", "admin/config/schema")

    /** A merge patch: null removes a setting, so its default applies again. */
    suspend fun patchConfiguration(patch: JsonObject): GatewayConfiguration = call("PATCH", "admin/config", patch)

    // Connectivity

    suspend fun relayStatus(): CloudRelayStatus = call("GET", "admin/cloud-relay")

    suspend fun remoteAccess(): RemoteAccess = call("GET", "admin/remote-access")

    /** Which way in a newly paired device is given: `tailscale` or `relay`. */
    suspend fun setFirstWay(way: String): RemoteAccess = call("PATCH", "admin/remote-access", body { put("first", way) })

    suspend fun setMcpReach(address: String, reach: String, confirm: StepUpConfirm): RemoteAccess =
        call("PATCH", "admin/remote-access", body { putJsonObject("mcp") { put(address, reach) } }, confirm)

    suspend fun setNewDevicePolicy(policy: String, confirm: StepUpConfirm) {
        call<JsonElement>("PUT", "admin/remote-access/new-devices", body { put("policy", policy) }, confirm)
    }

    suspend fun checkAddress(url: String): AddressCheck =
        call("POST", "admin/remote-access/check-address", body { put("url", url) })

    /** Null stops using an address of the owner's own. */
    suspend fun setOwnAddress(url: String?) {
        patchConfiguration(body { putJsonObject("gateway") { put("publicBaseUrl", url) } })
    }

    suspend fun hostTailscale(): HostTailscale = call("GET", "admin/remote-access/host-tailscale")

    suspend fun publishHostTailscale(open: Boolean, confirm: StepUpConfirm): HostTailscaleResult =
        call("POST", "admin/remote-access/host-tailscale/publish", body { put("public", open) }, confirm)

    suspend fun unpublishHostTailscale(): HostTailscaleResult =
        call("POST", "admin/remote-access/host-tailscale/unpublish", body())

    suspend fun tailscaleDevice(): TailscaleDevice = call("GET", "admin/tailscale")

    suspend fun changeTailscaleDevice(change: TailscaleDeviceChange, confirm: StepUpConfirm): TailscaleDevice = when (change) {
        is TailscaleDeviceChange.Enable -> call("POST", "admin/tailscale/enable", body { put("enabled", change.enabled) }, confirm)
        TailscaleDeviceChange.SignIn -> call("POST", "admin/tailscale/sign-in", body(), confirm)
        TailscaleDeviceChange.SignOut -> call("POST", "admin/tailscale/sign-out", body(), confirm)
        is TailscaleDeviceChange.Name -> call("PATCH", "admin/tailscale/settings", body { put("deviceName", change.name) }, confirm)
    }

    // Model providers

    suspend fun refreshAnthropicModels() {
        send("POST", listOf("admin", "inference", "anthropic", "refresh"), body())
    }

    suspend fun refreshClaudeCodeModels() {
        send("POST", listOf("admin", "inference", "claude-code", "refresh"), body())
    }

    suspend fun codexRuntimeUpdate(): CodexRuntimeUpdate = call("GET", CODEX_RUNTIME)

    suspend fun startCodexRuntimeUpdate(): CodexRuntimeUpdate = call("POST", CODEX_RUNTIME, body())

    suspend fun cancelCodexRuntimeUpdate(): CodexRuntimeUpdate = call("DELETE", CODEX_RUNTIME)

    /** [verifyAgain] has the gateway check the enclave now; otherwise its last verification is read. */
    suspend fun backendAttestation(key: String, verifyAgain: Boolean): BackendAttestation {
        val segments = listOf("admin", "inference", "backends", key, "attestation")
        return decodeBody(if (verifyAgain) send("POST", segments, body()) else send("GET", segments))
    }

    private companion object {
        const val CODEX_RUNTIME = "admin/inference/codex/runtime/update"
    }
}
