// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import dev.omnesis.android.transport.sourcesetup.AddSourceRequest
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInRequest
import dev.omnesis.android.transport.sourcesetup.SignInReturn
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsEntry
import dev.omnesis.android.transport.sourcesetup.SourceSetupGateway
import dev.omnesis.android.transport.sourcesetup.ValueVerdict
import kotlinx.serialization.json.JsonObject

/** A gateway that plays back a fixed catalogue and a list of sign-in records. It keeps what was asked of it. */
class ScriptedSetupGateway(var catalogue: SetupCatalogue = SetupCatalogue()) : SourceSetupGateway {
    var running: Set<String> = emptySet()
    var objections: Map<String, String> = emptyMap()
    var accounts: List<String> = emptyList()
    var resolvedAccount = "local"
    var credentials: List<SourceCredentialsEntry> = emptyList()

    /** The records a sign-in goes through; the last one stays. */
    var records: List<Result<SignInRecord>> = emptyList()

    /** Failures by call name, thrown instead of answering. */
    var failures: Map<String, Exception> = emptyMap()

    /** Runs inside [startSignIn], before the flow id is handed back. */
    var whileStarting: () -> Unit = {}

    /** Runs inside [signIn], while the gateway is still answering. */
    var whileReading: () -> Unit = {}

    /** Runs inside [sendSignInCode], while the code is on its way. */
    var whileSendingCode: suspend () -> Unit = {}
    val calls = mutableListOf<String>()
    val signInRequests = mutableListOf<SignInRequest>()
    val added = mutableListOf<AddSourceRequest>()

    private fun call(name: String, detail: String = "") {
        calls += "$name $detail".trim()
        failures[name]?.let { throw it }
    }

    private fun text(values: Map<String, String>) = values.toSortedMap().map { "${it.key}=${it.value}" }.joinToString(",")

    override suspend fun sourceOffers() = catalogue.offers.also { call("offers") }

    override suspend fun listedSources() = catalogue.sources.also { call("sources") }

    override suspend fun hostDevices() = catalogue.devices.also { call("devices") }

    override suspend fun runningSourceIds(deviceId: String) = running.also { call("running", deviceId) }

    override suspend fun check(name: String, value: String, offerId: String, deviceId: String): ValueVerdict {
        call("check", "$name=$value")
        return ValueVerdict(name !in objections, objections[name])
    }

    override suspend fun discoverAccounts(offerId: String, deviceId: String) = accounts.also { call("discover", offerId) }

    override suspend fun resolveAccount(offerId: String, deviceId: String, params: Map<String, String>) =
        resolvedAccount.also { call("resolve", text(params)) }

    override suspend fun credentialsEntries(deviceId: String) = credentials.also { call("credentials") }

    override suspend fun saveCredentials(fileKey: String, deviceId: String, fields: Map<String, String>) =
        call("save", "$fileKey ${text(fields)}")

    override suspend fun gatewayOrigin() = "https://gateway.example.org"

    override suspend fun startSignIn(request: SignInRequest): String {
        signInRequests += request
        call("start")
        whileStarting()
        return "flow-${signInRequests.size}"
    }

    override suspend fun signIn(flowId: String): SignInRecord {
        call("read")
        whileReading()
        val record = records.firstOrNull() ?: return SignInRecord()
        if (records.size > 1) records = records.drop(1)
        return record.getOrThrow()
    }

    override suspend fun sendSignInCode(flowId: String, code: String, scope: String?) {
        whileSendingCode()
        call("code", listOfNotNull(code, scope).joinToString(" "))
    }

    override suspend fun answerSignIn(flowId: String, challengeId: String, answer: Map<String, String>) =
        call("answer", "$challengeId ${text(answer)}")

    override suspend fun sendWidgetResult(flowId: String, token: String, metadata: JsonObject) = call("widget", token)

    override suspend fun cancelSignIn(flowId: String, refused: SignInReturn.Refused?) =
        call("cancel", listOfNotNull(flowId, refused?.let { if (it.denied) "denied" else "failed" }).joinToString(" "))

    override suspend fun finishSigningInAgain(deviceId: String, providerType: String, accountId: String) =
        call("finish", "$deviceId $providerType $accountId")

    override suspend fun addSource(request: AddSourceRequest): List<String> {
        added += request
        call("add", request.accountIds.joinToString(","))
        return request.accountIds.map { "${request.descriptorId}:$it" }
    }

    override suspend fun joinSource(sourceId: String, deviceId: String, params: Map<String, String>) =
        call("join", "$sourceId $deviceId ${text(params)}".trim())

    override suspend fun changeMemberParams(sourceId: String, deviceId: String, params: Map<String, String>) =
        call("member", "$sourceId $deviceId ${text(params)}".trim())

    override suspend fun changeMode(sourceId: String, mode: String) = call("mode", "$sourceId $mode")

    override suspend fun moveSource(sourceId: String, deviceId: String) = call("move", "$sourceId $deviceId")

    override suspend fun resumeSource(sourceId: String) = call("resume", sourceId)
}
