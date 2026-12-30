// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

// What the gateway's settings routes answer. States and reasons stay strings, and fields the
// screens can do without are optional, so a gateway that says more or less than this app knows
// still decodes. Mirrors the iOS `GatewaySettingsWire`.

/** `GET /admin/instructions`: the owner's OMNESIS.md. [updatedAt] identifies the version read, in epoch milliseconds. */
@Serializable
data class StandingInstructions(
    val exists: Boolean = false,
    val content: String? = null,
    val updatedAt: Double? = null,
    /** Why the content is not served: `too-large`, or anything else for a file that cannot be read. */
    val problem: String? = null,
    val maxBytes: Int? = null,
)

/** What a one-off clean-up removes. [wire] is the gateway's name for it. */
enum class StorageCleanupTarget(val wire: String) {
    BACKUPS("backups"),
    CONVERSATIONS("conversations"),
    BRAIN_TRANSCRIPTS("brain-transcripts"),
}

/** `GET /admin/storage`. */
@Serializable
data class StorageSnapshot(
    val physical: Physical? = null,
    val logical: Logical? = null,
    val index: Index? = null,
    val pressure: Pressure = Pressure(),
    val policy: Policy? = null,
    val retention: List<Retention>? = null,
    val trimJobs: List<TrimJob>? = null,
    val cleanupJobs: List<CleanupJob>? = null,
    val accounting: Accounting? = null,
) {
    @Serializable
    data class Policy(val maxBytes: Long? = null, val maxDiskUsedPercent: Double? = null)

    @Serializable
    data class Volume(
        val totalBytes: Long = 0,
        val availableBytes: Long = 0,
        /** What to free before growth resumes, while this disk keeps it paused. An older gateway does not say. */
        val bytesToFree: Long? = null,
    ) {
        val usedShare: Float
            get() = if (totalBytes > 0) (1.0 - availableBytes.toDouble() / totalBytes).toFloat().coerceIn(0f, 1f) else 0f
    }

    @Serializable
    data class Pressure(
        /** `normal`, `warning`, `blocked` or `unknown`. */
        val state: String = "unknown",
        val reasons: List<String>? = null,
        val usageBytes: Long? = null,
        val volumes: List<Volume>? = null,
    )

    @Serializable
    data class Physical(val totalBytes: Long? = null, val stores: List<Store>? = null)

    @Serializable
    data class Store(val id: String, val label: String? = null, val bytes: Long? = null)

    @Serializable
    data class Logical(val sources: List<LogicalSource> = emptyList())

    @Serializable
    data class LogicalSource(val sourceId: String, val payloadBytes: Long = 0, val months: List<LogicalMonth>? = null)

    @Serializable
    data class LogicalMonth(val month: String, val payloadBytes: Long = 0)

    @Serializable
    data class Index(val lexicalBytes: Long? = null, val sources: List<IndexSource> = emptyList())

    @Serializable
    data class IndexSource(val sourceId: String, val month: String = "", val textBytes: Long = 0, val embeddingBytes: Long = 0)

    @Serializable
    data class Retention(val sourceId: String, val maxAgeDays: Int? = null)

    @Serializable
    data class TrimJob(
        val id: String,
        val sourceId: String,
        /** `queued`, `running`, `completed`, `cancelled` or `failed`. */
        val state: String,
        val deleted: Int? = null,
        val cleanupPending: Boolean? = null,
        val error: String? = null,
        val updatedAt: Double? = null,
    ) {
        val active: Boolean get() = state == "queued" || state == "running"
    }

    @Serializable
    data class CleanupJob(
        val id: String,
        val target: String,
        val state: String,
        val scanned: Int? = null,
        val removed: Int? = null,
        @SerialName("protected") val kept: Int? = null,
        val removedBytesEstimate: Long? = null,
        val cancelRequested: Boolean? = null,
        val hasPendingRemoval: Boolean? = null,
        val error: String? = null,
        val updatedAt: Double? = null,
    ) {
        /** A failed clean-up with something left to remove is tried again by the gateway. */
        val active: Boolean
            get() = state == "queued" || state == "running" || (state == "failed" && hasPendingRemoval == true)
    }

    @Serializable
    data class Accounting(val refreshing: Boolean? = null, val error: String? = null)
}

/** `GET /admin/fleet/host-update`: what an update would do, and the one running or last run. */
@Serializable
data class HostUpdateSnapshot(val plan: Plan? = null, val operation: Operation? = null) {
    @Serializable
    data class Plan(
        val id: String,
        val currentVersion: String,
        val targetVersion: String,
        val supported: Boolean? = null,
        val unsupportedReason: String? = null,
    )

    @Serializable
    data class Operation(
        val targetVersion: String,
        /** `queued`, `running`, `succeeded` or `failed`. */
        val state: String,
        val detail: String? = null,
    ) {
        val active: Boolean get() = state == "queued" || state == "running"
    }
}

/** `GET /admin/telemetry`. */
@Serializable
data class InstallationStatistics(
    /** Whether the gateway reports now. */
    val enabled: Boolean = false,
    /** What the configuration says, which the gateway's environment can overrule. */
    val configuredEnabled: Boolean? = null,
    val forcedDisabled: Boolean? = null,
)

/** The parts of `GET /index/stats` the search index screen shows. */
@Serializable
data class SearchIndexStatus(
    val enabled: Boolean? = null,
    val state: String? = null,
    val totalIndexed: Int? = null,
    val totalIndexErrors: Int? = null,
    val totalGatewayDocs: Int? = null,
    val model: Model? = null,
    val indexVersions: Versions? = null,
) {
    @Serializable
    data class Model(val name: String? = null)

    @Serializable
    data class Versions(val building: Building? = null)

    @Serializable
    data class Building(
        val embedModel: String? = null,
        val docsBuilt: Int? = null,
        val docsTotal: Int? = null,
        val percent: Double? = null,
    )

    /** The share of documents the index is done with, 0 to 1. Never 1 before the last one. */
    val completion: Float?
        get() {
            val total = totalGatewayDocs?.takeIf { it > 0 } ?: return null
            val done = (totalIndexed ?: 0) + (totalIndexErrors ?: 0)
            return (kotlin.math.floor(done * 100.0 / total) / 100).toFloat().coerceIn(0f, 1f)
        }
}

/** `GET /admin/brain/sweeps`, and the answer to every change to one. */
@Serializable
data class SweepList(
    val items: List<Sweep> = emptyList(),
    val laneEnabled: Boolean? = null,
    val issues: List<Issue>? = null,
    val digestWindowConflicts: List<Conflict>? = null,
) {
    @Serializable
    data class Stats(
        val runs: Int? = null,
        val observationsNoted: Int? = null,
        val loopsCreated: Int? = null,
        val loopsTouched: Int? = null,
        val annotationsCreated: Int? = null,
        val promptTokens: Long? = null,
        val completionTokens: Long? = null,
        val lastRunAt: String? = null,
    )

    @Serializable
    data class Sweep(
        val id: String,
        val name: String = id,
        val enabled: Boolean = false,
        val cadenceHours: Double = 24.0,
        val at: String? = null,
        val anchorExplicit: Boolean? = null,
        val hasSystemVersion: Boolean? = null,
        val modified: Boolean? = null,
        val steeringPrompt: String? = null,
        val temporalAnnotationPrimeDays: Double? = null,
        val stats: Stats? = null,
    ) {
        /** Whether the owner's file holds this sweep's wording, so it can be edited here. */
        val editable: Boolean get() = modified == true || hasSystemVersion != true

        /** The scheduler counts whole days. */
        val days: Int get() = Math.round(cadenceHours / 24).toInt().coerceAtLeast(1)
    }

    @Serializable
    data class Issue(val file: String = "", val message: String = "")

    @Serializable
    data class Conflict(val id: String)
}

/** `GET /admin/config`: the owner's overrides. A setting left at its default is absent. */
@Serializable
data class GatewayConfiguration(val config: JsonObject? = null, val version: Int? = null)

/** One node of `GET /admin/config/schema`. */
@Serializable
data class ConfigNode(
    val key: String? = null,
    val path: List<String> = emptyList(),
    /** `object`, `record`, or the kind of a single setting. */
    val kind: String,
    val description: String? = null,
    /** Set where another screen owns the setting, so the editor leaves it alone. */
    val ownedBy: Ownership? = null,
    val children: List<ConfigNode>? = null,
    /** What each entry of a record holds. */
    val value: ConfigNode? = null,
    val constraints: Constraints? = null,
    val options: List<JsonElement>? = null,
    @SerialName("default") val defaultValue: JsonElement? = null,
    val unsetDescription: String? = null,
) {
    @Serializable
    data class Constraints(
        val int: Boolean? = null,
        val min: Double? = null,
        val exclusiveMin: Double? = null,
        val max: Double? = null,
    )

    @Serializable
    data class Ownership(val page: String? = null, val reason: String? = null)
}

/** `GET /admin/remote-access`. */
@Serializable
data class RemoteAccess(
    val first: String? = null,
    val features: Features? = null,
    val publicBaseUrl: PublicAddress? = null,
    val mcpAddresses: List<McpAddress>? = null,
    /** Set when the gateway kept the old choice, with why. */
    val mcpRefusal: Refusal? = null,
) {
    /** [tailscaleEmbed]: the gateway can join the owner's Tailscale network as a device of its own. */
    @Serializable
    data class Features(val tailscaleEmbed: Boolean? = null)

    @Serializable
    data class PublicAddress(
        val configured: String? = null,
        /** The gateway's environment fixes the address, so it cannot be changed here. */
        val setByEnvironment: Boolean? = null,
        /** Which way in the address belongs to: `relay`, `tailnet`, `host`, or none of them. */
        val way: String? = null,
    )

    @Serializable
    data class McpAddress(
        /** `home`, `relay`, `tailnet`, `host` or `domain`. */
        val id: String,
        val url: String? = null,
        val urls: List<String>? = null,
        /** `off`, `private`, `public` or `on`. */
        val reach: String = "off",
        val choices: List<String>? = null,
        val available: Boolean? = null,
        /** Tailscale has not opened the public address yet. */
        val opening: Boolean? = null,
    ) {
        /** The MCP endpoint at each address it answers on. */
        val endpoints: List<String> get() = (urls ?: listOfNotNull(url)).map { "${it.trimEnd('/')}/mcp" }

        /** Agents that connect only on port 443 cannot use an address that names another. */
        val namesPort: Boolean get() = url?.let { runCatching { java.net.URI(it).port }.getOrNull() }?.let { it != -1 } == true
    }

    /** [command]: what to run on the gateway's computer when Omnesis could not make the change itself. */
    @Serializable
    data class Refusal(val reason: String? = null, val command: String? = null)
}

/** `POST /admin/remote-access/check-address`. */
@Serializable
data class AddressCheck(val url: String, val ok: Boolean = false, val steps: List<Step>? = null) {
    /** [id]: `resolves`, `certificate` or `answers`. */
    @Serializable
    data class Step(val id: String, val ok: Boolean = false, val detail: String? = null)
}

/** `GET /admin/remote-access/host-tailscale`: the Tailscale app on the gateway's computer. */
@Serializable
data class HostTailscale(
    /** `available`, `missing`, `stopped`, `unsupported` or something this app does not know. */
    val state: String,
    val reason: String? = null,
    val url: String? = null,
    val port: Int? = null,
    /** It carries this gateway's address now. */
    val servesGateway: Boolean? = null,
    /** The portal and devices without Tailscale reach the gateway from the Internet through it. */
    val publicGateway: Boolean? = null,
    val publicMcp: Boolean? = null,
    val blocked: String? = null,
)

/** The answer to starting or stopping it. Not [ok]: the command to run on that computer instead. */
@Serializable
data class HostTailscaleResult(val ok: Boolean = false, val reason: String? = null, val command: String? = null)

/** `GET /admin/tailscale`: the gateway's own device on the owner's Tailscale network. */
@Serializable
data class TailscaleDevice(
    val enabled: Boolean = false,
    val helper: Helper? = null,
    val connection: String? = null,
    val deviceName: String? = null,
    val node: Node? = null,
    val url: String? = null,
    val owner: Owner? = null,
    val certificate: Certificate? = null,
    val signInUrl: String? = null,
    @SerialName("public") val publicMcp: PublicMcp? = null,
    val joinPolicy: String? = null,
) {
    @Serializable
    data class Helper(val state: String? = null, val reason: String? = null)

    /** [naming]: `taken`, `renamed` or `pending` while the device is not called what was asked for. */
    @Serializable
    data class Node(val name: String? = null, val dnsName: String? = null, val naming: String? = null)

    @Serializable
    data class Owner(val displayName: String? = null, val login: String? = null)

    /** [reason]: `pending`, `https-disabled` or `magicdns-disabled`. */
    @Serializable
    data class Certificate(val source: String? = null, val reason: String? = null, val error: String? = null)

    /** [state]: `off`, `starting`, `needs-enable`, `on` or `unavailable`. */
    @Serializable
    data class PublicMcp(
        val wanted: Boolean? = null,
        val state: String? = null,
        val url: String? = null,
        val enableUrl: String? = null,
        val reason: String? = null,
    )
}

/** One change to the gateway's own Tailscale device. */
sealed interface TailscaleDeviceChange {
    data class Enable(val enabled: Boolean) : TailscaleDeviceChange
    data object SignIn : TailscaleDeviceChange
    data object SignOut : TailscaleDeviceChange
    data class Name(val name: String) : TailscaleDeviceChange
}

/** `GET /admin/inference/codex/runtime/update`. */
@Serializable
data class CodexRuntimeUpdate(val plan: Plan? = null, val operation: Operation? = null) {
    /** [action]: `none`, `update`, `repair` or `external`. */
    @Serializable
    data class Plan(
        val action: String? = null,
        val currentVersion: String? = null,
        val canUpdate: Boolean? = null,
        val reason: String? = null,
    )

    @Serializable
    data class Operation(
        val state: String,
        val toVersion: String? = null,
        val activeTurns: Int? = null,
        val reason: String? = null,
        val newModels: List<String>? = null,
    ) {
        val finished: Boolean get() = state in setOf("complete", "failed", "rolled-back", "canceled")

        /** The gateway stops an update only before the new runtime takes over. */
        val cancellable: Boolean get() = state in setOf("checking", "downloading", "verifying")
    }

    val working: Boolean get() = operation != null && !operation.finished
}

/**
 * `GET /admin/inference/backends/:key/attestation`: what the gateway checked about a
 * confidential backend's enclave.
 */
@Serializable
data class BackendAttestation(
    /** `verified`, `failed` or `pending`. */
    val state: String,
    val enclaveHost: String? = null,
    val configRepo: String? = null,
    val releaseTag: String? = null,
    val releaseDigest: String? = null,
    val enclaveFingerprint: String? = null,
    val verifiedAt: String? = null,
    val steps: Map<String, Step>? = null,
    val error: String? = null,
    val verifier: Verifier? = null,
    /** The provider's verification document, kept whole for the owner to save. */
    val report: JsonElement? = null,
) {
    /** [status]: `success`, `failed` or `pending`. */
    @Serializable
    data class Step(val status: String? = null, val error: String? = null)

    @Serializable
    data class Verifier(val name: String? = null, val version: String? = null)
}

/** Claude Code on the gateway's computer, run under the sign-in its owner made there. */
@Serializable
data class ClaudeCodeBackendStatus(
    val installed: Boolean? = null,
    /** `ok`, `unreachable` or `probing`. */
    val status: String = "unreachable",
    val loggedIn: Boolean? = null,
    val runtime: Runtime? = null,
    val models: List<String>? = null,
    val modelDetails: List<Model>? = null,
    val modelRoles: Map<String, List<String>>? = null,
    val reason: String? = null,
) {
    @Serializable
    data class Runtime(val version: String? = null, val supported: Boolean? = null, val reason: String? = null)

    @Serializable
    data class Model(val id: String, val name: String? = null)

    enum class State { READY, CHECKING, NOT_INSTALLED, OUTDATED, SIGNED_OUT, UNAVAILABLE }

    val state: State
        get() = when {
            status == "ok" && loggedIn == true -> State.READY
            status == "probing" -> State.CHECKING
            installed != true -> State.NOT_INSTALLED
            runtime?.supported == false -> State.OUTDATED
            loggedIn == true -> State.UNAVAILABLE
            else -> State.SIGNED_OUT
        }

    /** The models that can serve a capability, in the order Claude Code lists them. */
    fun modelsFor(role: String): List<Model> {
        if (state != State.READY) return emptyList()
        val details = modelDetails?.takeIf { it.isNotEmpty() } ?: models.orEmpty().map { Model(it) }
        return details.filter { modelRoles?.get(it.id)?.contains(role) == true }
    }
}
