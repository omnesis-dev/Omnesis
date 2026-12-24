// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.AccessConnectionHook
import dev.omnesis.android.transport.dto.AccessConnectionHookSaved
import dev.omnesis.android.transport.dto.AccessConnectionHookTest
import dev.omnesis.android.transport.dto.AccessHostCheck
import dev.omnesis.android.transport.dto.AccessHostIdentity
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessLevelTarget
import dev.omnesis.android.transport.dto.AgentTailscaleAddress
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.GatewayStepUp
import dev.omnesis.android.transport.http.JSON_MEDIA
import dev.omnesis.android.transport.http.StepUpConfirm
import dev.omnesis.android.transport.http.decodeBody
import dev.omnesis.android.transport.http.getBytes
import dev.omnesis.android.transport.http.getPrivateJson
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Managing the agents connected to the gateway: the connections themselves, the agent hosts some of them
 * call for, and the addresses a new one is made at. A `confirm` runs the owner's passkey confirmation when
 * the gateway asks for it ([GatewayStepUp]).
 */
class AccessConnectionsClient(private val http: GatewayHttp) {
    suspend fun rename(connectionId: String, name: String) {
        send("PATCH", listOf("admin", "access", "principals", connectionId)) { put("name", name) }
    }

    /** Ends the connection's access. Answers false when it was already removed. */
    suspend fun remove(connectionId: String): Boolean {
        val body = send("POST", listOf("portal", "api", "access", "revoke")) {
            put("kind", "principal")
            put("id", connectionId)
        }
        return decodeBody<Revoked>(body).revoked
    }

    /** The gateway refuses with `stale-revision` when the connection or the level changed since it was read. */
    suspend fun move(connectionId: String, target: AccessLevelTarget, expectedGrantRevision: Int) {
        send("PUT", connection(connectionId, "level")) {
            when (target) {
                is AccessLevelTarget.Existing -> {
                    put("levelId", target.id)
                    put("expectedLevelRevision", target.revision)
                }
                is AccessLevelTarget.New -> putJsonObject("newLevel") { put("name", target.name) }
            }
            put("expectedGrantRevision", expectedGrantRevision)
        }
    }

    /** Puts an integration on an access level, or on none, which refuses its questions. */
    suspend fun setIntegrationLevel(deviceId: String, level: AccessLevelSummary?, confirm: StepUpConfirm?) {
        send("PUT", listOf("admin", "access", "devices", deviceId, "level"), confirm = confirm) {
            putLevel(level?.id)
            level?.let { put("expectedLevelRevision", it.revision) }
        }
    }

    /** The certificate a computer at home trusts this gateway by, as PEM text. */
    suspend fun gatewayCertificate(): ByteArray =
        http.getBytes(listOf("portal", "api", "access", "certificate"), accept = "*/*")

    suspend fun allowHomeNetworkAgents(confirm: StepUpConfirm?) {
        send("PATCH", listOf("admin", "remote-access"), confirm = confirm) { putJsonObject("mcp") { put("home", "on") } }
    }

    suspend fun tailscaleAddress(): AgentTailscaleAddress = http.getPrivateJson(listOf("admin", "tailscale"))

    /** A gateway that predates agent hosts answers 404. */
    suspend fun hostIdentity(): AccessHostIdentity = http.getPrivateJson(listOf("admin", "access", "host-identity"))

    /** Reads the keys an agent host publishes, before anything depends on them. */
    suspend fun checkHost(issuer: String): AccessHostCheck =
        decodeBody(send("POST", listOf("admin", "access", "host-identity", "check")) { put("issuer", issuer) })

    /** Binds the connection to a host. Naming another host or address removes every agent level and default. */
    suspend fun bindHost(connectionId: String, issuer: String, audience: String) {
        send("PUT", connection(connectionId, "host-identity")) {
            put("issuer", issuer)
            put("audience", audience)
        }
    }

    suspend fun unbindHost(connectionId: String, confirm: StepUpConfirm?) {
        send("DELETE", connection(connectionId, "host-identity"), confirm = confirm)
    }

    /** Gives one agent a level for the person it acts for; null denies it. */
    suspend fun setHostAgent(connectionId: String, person: String, agent: String, levelId: String?, confirm: StepUpConfirm?) {
        send("PUT", connection(connectionId, "host-agents"), confirm = confirm) {
            put("person", person)
            put("agent", agent)
            putLevel(levelId)
        }
    }

    /**
     * Removes an agent's own entry. The gateway refuses with `default-would-apply` when that would hand the
     * agent its person's default, unless [acceptingDefault] says that is meant.
     */
    suspend fun removeHostAgent(id: String, acceptingDefault: Boolean, confirm: StepUpConfirm?) {
        val query = if (acceptingDefault) mapOf("fallback" to "default") else emptyMap()
        send("DELETE", listOf("admin", "access", "host-agents", id), query, confirm)
    }

    suspend fun setHostDefault(connectionId: String, person: String, levelId: String, confirm: StepUpConfirm?) {
        send("PUT", connection(connectionId, "host-agent-default"), confirm = confirm) {
            put("person", person)
            put("levelId", levelId)
        }
    }

    suspend fun clearHostDefault(connectionId: String, person: String) {
        send("DELETE", connection(connectionId, "host-agent-default"), mapOf("person" to person))
    }

    /** The connection's watch hook, or null when it has none. A 404 while Watches is off and none is set. */
    suspend fun hook(connectionId: String): AccessConnectionHook? =
        http.getPrivateJson<HookReply>(connection(connectionId, "hook")).hook

    suspend fun setHook(connectionId: String, url: String, confirm: StepUpConfirm?): AccessConnectionHookSaved =
        decodeBody(send("PUT", connection(connectionId, "hook"), confirm = confirm) { put("url", url) })

    /** Replaces the signing secret. The old one keeps signing beside it for a day. */
    suspend fun rotateHook(connectionId: String, confirm: StepUpConfirm?): AccessConnectionHookSaved =
        decodeBody(send("POST", connection(connectionId, "hook", "rotate"), confirm = confirm))

    suspend fun testHook(connectionId: String): AccessConnectionHookTest =
        decodeBody<HookTestReply>(send("POST", connection(connectionId, "hook", "test"))).result

    suspend fun removeHook(connectionId: String) {
        send("DELETE", connection(connectionId, "hook"))
    }

    @Serializable
    private data class Revoked(val revoked: Boolean = true)

    @Serializable
    private data class HookReply(val hook: AccessConnectionHook? = null)

    @Serializable
    private data class HookTestReply(val result: AccessConnectionHookTest)

    private fun connection(id: String, vararg leaf: String) = listOf("admin", "access", "connections", id) + leaf

    /** `null` is the choice of no level, so it is always written out. */
    private fun JsonObjectBuilder.putLevel(id: String?) {
        if (id == null) put("levelId", JsonNull) else put("levelId", id)
    }

    /** Sends one change and returns the 2xx body. A POST without fields goes out as `{}`. */
    private suspend fun send(
        method: String,
        path: List<String>,
        query: Map<String, String> = emptyMap(),
        confirm: StepUpConfirm? = null,
        fields: (JsonObjectBuilder.() -> Unit)? = null,
    ): String {
        val json: JsonObject? = fields?.let { buildJsonObject(it) }
        val body = json?.toString()?.toRequestBody(JSON_MEDIA) ?: if (method == "POST") "{}".toRequestBody(JSON_MEDIA) else null
        val request = http.newRequest(http.urlForSegments(path, query)).method(method, body).build()
        return if (confirm == null) http.execute(request) else GatewayStepUp(http, confirm).send(request)
    }
}
