// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.JSON_MEDIA
import dev.omnesis.android.transport.http.decodeBody
import dev.omnesis.android.transport.http.getPrivateJson
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import okhttp3.HttpUrl
import okhttp3.RequestBody.Companion.toRequestBody
import java.time.Duration

/** What becomes of a sign-in in this phone's browser when the provider sends it back. */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class SignInReturnOptions(
    /** A redirect to `localhost` is caught: the app listens on that address. */
    @EncodeDefault
    val localhost: String = "caught",
    /** The app opens a sign-in through the provider's registered sign-in page. */
    @EncodeDefault
    val page: Boolean = true,
    /** The ways already tried, as [SignInChallenge.otherWay] gave them. */
    val skip: List<String>? = null,
)

/** What a request to start a sign-in carries. */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class SignInRequest(
    val sourceType: String,
    val deviceId: String,
    /** The account being signed in to again; null when connecting a new one. */
    val accountId: String? = null,
    val params: Map<String, String>? = null,
    /** Credentials that belong to the account being added. */
    val credentials: Map<String, String>? = null,
    /** The kinds of step this app draws. */
    @EncodeDefault
    val renders: List<String> = RENDERED_STEPS,
    @EncodeDefault
    val returns: SignInReturnOptions = SignInReturnOptions(),
) {
    companion object {
        val RENDERED_STEPS = listOf("redirect", "code", "qr", "fields", "widget", "wait")
    }
}

/** A new source, for every account it covers. */
@Serializable
data class AddSourceRequest(
    val deviceId: String,
    val descriptorId: String,
    val accountIds: List<String>,
    val params: Map<String, String>? = null,
    val settings: Map<String, JsonElement>? = null,
)

/** The gateway calls behind adding a source and signing in to one again. */
interface SourceSetupGateway {
    suspend fun sourceOffers(): List<SourceOffer>
    suspend fun listedSources(): List<ListedSource>
    suspend fun hostDevices(): List<HostDevice>

    /** The ids of the sources running on one computer, as it reports them. */
    suspend fun runningSourceIds(deviceId: String): Set<String>

    /** What the computer makes of a value. */
    suspend fun check(name: String, value: String, offerId: String, deviceId: String): ValueVerdict
    suspend fun discoverAccounts(offerId: String, deviceId: String): List<String>
    suspend fun resolveAccount(offerId: String, deviceId: String, params: Map<String, String>): String
    suspend fun credentialsEntries(deviceId: String): List<SourceCredentialsEntry>
    suspend fun saveCredentials(fileKey: String, deviceId: String, fields: Map<String, String>)

    /** The address providers are told to send people back to. */
    suspend fun gatewayOrigin(): String

    suspend fun startSignIn(request: SignInRequest): String
    suspend fun signIn(flowId: String): SignInRecord

    /** [scope] is what the provider's redirect said was granted, from a client that caught it. */
    suspend fun sendSignInCode(flowId: String, code: String, scope: String? = null)
    suspend fun answerSignIn(flowId: String, challengeId: String, answer: Map<String, String>)
    suspend fun sendWidgetResult(flowId: String, token: String, metadata: JsonObject)

    /** Stops a sign-in; [refused] when the provider ended it, and not the person in this app. */
    suspend fun cancelSignIn(flowId: String, refused: SignInReturn.Refused? = null)

    /** Has the computer load the sign-in it just renewed. */
    suspend fun finishSigningInAgain(deviceId: String, providerType: String, accountId: String)

    suspend fun addSource(request: AddSourceRequest): List<String>
    suspend fun joinSource(sourceId: String, deviceId: String, params: Map<String, String>)
    suspend fun changeMemberParams(sourceId: String, deviceId: String, params: Map<String, String>)
    suspend fun changeMode(sourceId: String, mode: String)

    /** Hands a source to another computer, which reads it from then on. */
    suspend fun moveSource(sourceId: String, deviceId: String)
    suspend fun resumeSource(sourceId: String)
}

/** A computer's word on one value, with its objection when it gave one. */
data class ValueVerdict(val valid: Boolean, val problem: String? = null)

/** [languages] is the phone's own, first choice first, for texts a source translated itself. */
class SourceSetupClient(
    private val http: GatewayHttp,
    private val languages: () -> List<String> = { emptyList() },
) : SourceSetupGateway {
    override suspend fun sourceOffers(): List<SourceOffer> {
        val preferred = languages()
        return items(listOf("admin", "source-descriptors")).mapNotNull { SourceOffer.from(it, preferred) }
    }

    override suspend fun listedSources() = items(listOf("admin", "sources")).mapNotNull(ListedSource::from)

    override suspend fun hostDevices() = items(listOf("admin", "devices")).mapNotNull(HostDevice::from)

    override suspend fun runningSourceIds(deviceId: String): Set<String> {
        val snapshot: JsonObject = http.getPrivateJson(listOf("admin", "sources", "snapshot"), mapOf("deviceId" to deviceId))
        return snapshot.child("configured").orEmpty().filterValues { (it as? JsonObject)?.flag("enabled") == true }.keys
    }

    override suspend fun check(name: String, value: String, offerId: String, deviceId: String): ValueVerdict {
        val verdict = send(
            listOf("admin", "sources", "validate-param"),
            texts("deviceId" to deviceId, "descriptorId" to offerId, "paramName" to name, "value" to value),
        )
        return ValueVerdict((verdict["valid"] as? JsonPrimitive)?.booleanOrNull == true, verdict.text("error"))
    }

    override suspend fun discoverAccounts(offerId: String, deviceId: String): List<String> =
        send(listOf("admin", "sources", "discover"), texts("descriptorId" to offerId, "deviceId" to deviceId)).texts("accounts")

    override suspend fun resolveAccount(offerId: String, deviceId: String, params: Map<String, String>): String =
        send(
            listOf("admin", "sources", "resolve-account"),
            buildJsonObject {
                put("deviceId", JsonPrimitive(deviceId))
                put("descriptorId", JsonPrimitive(offerId))
                put("params", texts(params))
            },
        ).required("accountId")

    override suspend fun credentialsEntries(deviceId: String) =
        items(listOf("admin", "credentials"), mapOf("deviceId" to deviceId)).mapNotNull(SourceCredentialsEntry::from)

    override suspend fun saveCredentials(fileKey: String, deviceId: String, fields: Map<String, String>) {
        send(
            listOf("admin", "credentials", fileKey),
            buildJsonObject {
                put("deviceId", JsonPrimitive(deviceId))
                put("fields", texts(fields))
            },
        )
    }

    override suspend fun gatewayOrigin(): String {
        val configured = try {
            http.getPrivateJson<JsonObject>(listOf("admin", "config")).child("config")?.child("gateway")?.text("publicBaseUrl")
        } catch (_: GatewayException) {
            null
        }
        return (configured?.ifEmpty { null } ?: http.baseUrl.toString()).trimEnd('/')
    }

    override suspend fun startSignIn(request: SignInRequest): String =
        decodeBody<JsonObject>(post(listOf("admin", "auth-flows"), OmnesisJson.encodeToString(request))).required("flowId")

    override suspend fun signIn(flowId: String): SignInRecord =
        SignInRecord.from(http.getPrivateJson(flow(flowId))) ?: throw GatewayException.Decoding("sign-in record without a state")

    override suspend fun sendSignInCode(flowId: String, code: String, scope: String?) {
        send(flow(flowId, "code"), texts(listOfNotNull("code" to code, scope?.let { "scope" to it }).toMap()))
    }

    override suspend fun answerSignIn(flowId: String, challengeId: String, answer: Map<String, String>) {
        send(
            flow(flowId, "answer"),
            buildJsonObject {
                put("challengeId", JsonPrimitive(challengeId))
                put("answer", texts(answer))
            },
        )
    }

    override suspend fun sendWidgetResult(flowId: String, token: String, metadata: JsonObject) {
        send(
            flow(flowId, "widget-result"),
            buildJsonObject {
                put("token", JsonPrimitive(token))
                put("metadata", metadata)
            },
        )
    }

    override suspend fun cancelSignIn(flowId: String, refused: SignInReturn.Refused?) {
        send(flow(flowId, "cancel"), if (refused == null) JsonObject(emptyMap()) else texts("reason" to if (refused.denied) "denied" else "failed"))
    }

    override suspend fun finishSigningInAgain(deviceId: String, providerType: String, accountId: String) {
        send(
            listOf("admin", "sources", "reauth-finalize"),
            texts("deviceId" to deviceId, "providerType" to providerType, "accountId" to accountId),
        )
    }

    override suspend fun addSource(request: AddSourceRequest): List<String> =
        decodeBody<JsonObject>(post(listOf("admin", "sources", "add"), OmnesisJson.encodeToString(request))).texts("sourceIds")

    override suspend fun joinSource(sourceId: String, deviceId: String, params: Map<String, String>) {
        send(
            listOf("admin", "sources", sourceId, "members"),
            buildJsonObject {
                put("deviceId", JsonPrimitive(deviceId))
                if (params.isNotEmpty()) put("memberConfig", wrapped(params))
            },
        )
    }

    override suspend fun changeMemberParams(sourceId: String, deviceId: String, params: Map<String, String>) {
        val override = if (params.isEmpty()) JsonObject(emptyMap()) else wrapped(params)
        patch(listOf("admin", "sources", sourceId, "members", deviceId), JsonObject(mapOf("configOverride" to override)))
    }

    override suspend fun changeMode(sourceId: String, mode: String) =
        patch(listOf("admin", "sources", sourceId), texts("multiDeviceMode" to mode))

    override suspend fun moveSource(sourceId: String, deviceId: String) =
        patch(listOf("admin", "sources", sourceId), texts("deviceId" to deviceId))

    override suspend fun resumeSource(sourceId: String) =
        patch(listOf("admin", "sources", sourceId), JsonObject(mapOf("enabled" to JsonPrimitive(true))))

    private fun flow(flowId: String, vararg action: String) = listOf("admin", "auth-flows", flowId) + action

    private fun texts(vararg values: Pair<String, String>) = texts(values.toMap())

    private fun texts(values: Map<String, String>) = JsonObject(values.mapValues { JsonPrimitive(it.value) })

    private fun wrapped(params: Map<String, String>) = JsonObject(mapOf("params" to texts(params)))

    private fun JsonObject.required(name: String): String =
        text(name) ?: throw GatewayException.Decoding("answer without $name")

    private suspend fun items(path: List<String>, query: Map<String, String> = emptyMap()): List<JsonObject> =
        http.getPrivateJson<JsonObject>(path, query).children("items")

    private suspend fun send(path: List<String>, body: JsonObject): JsonObject {
        val reply = post(path, body.toString())
        return if (reply.isBlank()) JsonObject(emptyMap()) else decodeBody(reply)
    }

    /**
     * Most of these are answered by the collector's computer, for which the gateway itself waits
     * up to thirty seconds: this waits longer, so the gateway's own word on it is what arrives.
     */
    private suspend fun post(path: List<String>, body: String): String {
        val url: HttpUrl = http.urlForSegments(path)
        val patient = http.client.newBuilder().callTimeout(COLLECTOR_ANSWER).readTimeout(COLLECTOR_ANSWER).build()
        return http.execute(http.newRequest(url).post(body.toRequestBody(JSON_MEDIA)).build(), patient)
    }

    private suspend fun patch(path: List<String>, body: JsonObject) {
        http.execute(http.newRequest(http.urlForSegments(path)).patch(body.toString().toRequestBody(JSON_MEDIA)).build())
    }

    private companion object {
        val COLLECTOR_ANSWER: Duration = Duration.ofSeconds(45)
    }
}
