// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.transport.dto.WatchAgentRequestsDto
import dev.omnesis.android.transport.dto.WatchCompileDocumentDto
import dev.omnesis.android.transport.dto.WatchDetailDto
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchFiringsDto
import dev.omnesis.android.transport.dto.WatchListDto
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchAgentActivityPage
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.WatchHookResponse
import dev.omnesis.android.transport.dto.WatchInstructionsDecision
import dev.omnesis.android.transport.dto.WatchInstructionsState
import dev.omnesis.android.transport.dto.WatchPendingDecisions
import dev.omnesis.android.transport.dto.watchInstructionsState
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.GatewayStepUp
import dev.omnesis.android.transport.http.JSON_MEDIA
import dev.omnesis.android.transport.http.StepUpConfirm
import dev.omnesis.android.transport.http.decodeBody
import dev.omnesis.android.transport.http.getJson
import dev.omnesis.android.transport.http.getPrivateJson
import kotlinx.serialization.Serializable
import okhttp3.RequestBody.Companion.toRequestBody
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject

/**
 * The watch runtime's read surface. Mirrors the iOS `WatchesClient`.
 *
 * Admin-scoped: a watch's definition and its firings are the operator's own
 * view of what their index is being asked, which is not something a paired
 * integration is granted.
 *
 * Reads, plus the owner's answers to what an agent asked for. A watch is
 * created by asking for one in conversation or from the CLI, and removed the
 * same way; a phone that could delete one from a list would be the easiest
 * place to do it by accident. The writes are the owner's answer to a change an
 * agent asked for to what its watch does when it fires, and to a Claude task an
 * agent supplied as its watch's destination, which wait for the owner wherever
 * they are.
 */
class WatchesClient(private val http: GatewayHttp) {

    /** `GET /admin/watch/watches` — every watch the runtime is running. */
    suspend fun list(): List<WatchRecordDto> =
        http.getJson<WatchListDto>("admin/watch/watches").watches

    /**
     * `GET /admin/watch/watches/:id/firings` — what one watch has said.
     *
     * Oldest first, as the runtime recorded them; the screen sorts. `limit`
     * bounds the read because every firing carries a decoded payload and a
     * watch that has run for a week has a great many.
     */
    suspend fun firings(watchId: String, limit: Int = 50): WatchFiringsDto = http.getPrivateJson(
        listOf("admin", "watch", "watches", watchId, "firings"),
        mapOf("limit" to limit.toString()),
    )

    /**
     * `GET /admin/watch/watches/:id` — the spec the runtime is actually
     * running, pretty-printed.
     *
     * Only the `dsl` is returned. The surrounding record is the same status, note and
     * disclosure the screen already shows in its own words, and printing it again as raw JSON
     * buries the definition the reader opened this for.
     *
     * Rendered as text rather than parsed: the DSL is the runtime's contract,
     * not the app's, and a phone that decoded it into a typed shape would have
     * to be upgraded in step with every change to the language.
     */
    suspend fun definition(watchId: String): String {
        val dsl = readWatch(watchId).watch.jsonObject["dsl"]
            ?: throw IllegalStateException("the watch came back without its definition")
        return PRETTY.encodeToString(JsonElement.serializer(), dsl)
    }

    /**
     * The record of what this watch may tell an integration, from the same single-watch read.
     *
     * Null when the watch discloses nothing — the operator asked for it themselves and nothing
     * outside Omnesis hears when it fires.
     */
    suspend fun disclosure(watchId: String): WatchDisclosureDto? {
        val disclosure = readWatch(watchId).watch.jsonObject["disclosure"] ?: return null
        if (disclosure is JsonNull) return null
        return LENIENT.decodeFromJsonElement(WatchDisclosureDto.serializer(), disclosure)
    }

    /**
     * `GET /admin/watch/agents/activity` — what connected agents did with watches and what Omnesis
     * delivered to them, newest first, one cursor page at a time. A gateway with Watches off, or
     * one that predates the activity ledger, answers 404; the caller reads that as no activity
     * to show, never as a failure.
     */
    suspend fun agentActivity(limit: Int = 50, cursor: String? = null, watchId: String? = null): WatchAgentActivityPage =
        http.getPrivateJson(
            listOf("admin", "watch", "agents", "activity"),
            buildMap {
                put("limit", limit.coerceIn(1, 200).toString())
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
                watchId?.takeIf { it.isNotBlank() }?.let { put("watchId", it) }
            },
        )

    suspend fun hook(watchId: String): WatchHookResponse =
        http.getPrivateJson(listOf("admin", "watch", "watches", watchId, "hook"))

    /**
     * `GET /admin/watch/watches/:id/instructions` — what the watch says to do when it fires, and
     * a change waiting for the owner. 404 for a watch no connected app keeps, and on a gateway
     * without the surface; the caller reads that as nothing to decide. The read says this app runs
     * the passkey step-up, so the change's `stepUpRequired` answers for the approval it would send.
     */
    suspend fun instructions(watchId: String): WatchInstructionsState =
        watchInstructionsState(
            http.getPrivateJson<JsonElement>(
                listOf("admin", "watch", "watches", watchId, "instructions"),
                emptyMap(),
                GatewayStepUp.APP_HEADERS,
            ),
        )

    /**
     * `POST /admin/watch/watches/:id/instructions/decide` — approve the change or keep the current
     * instructions, naming the change the owner read.
     *
     * Approving loosens what a firing tells the agent, so a gateway that requires a step-up for
     * this request asks for the owner's passkey first (428 `STEP_UP_REQUIRED`), whatever the app
     * says; an approval therefore always says this app confirms (`X-Omnesis-App-Step-Up`) and runs
     * [confirm] on the gateway's page when asked. Keeping never asks. A 404 means the change no
     * longer waits: the agent asked for another, or it was decided elsewhere.
     */
    suspend fun decideInstructions(
        watchId: String,
        changeId: String,
        decision: WatchInstructionsDecision,
        confirm: StepUpConfirm,
    ): WatchInstructionsState {
        val body = OmnesisJson.encodeToString(
            DecideBody.serializer(),
            DecideBody(changeId = changeId, decision = decision.wire),
        )
        val stepUp = confirm.takeIf { decision == WatchInstructionsDecision.APPROVE }
        val request = http.newRequest(
            http.urlForSegments(listOf("admin", "watch", "watches", watchId, "instructions", "decide")),
        ).apply { if (stepUp != null) GatewayStepUp.APP_HEADERS.forEach { (name, value) -> header(name, value) } }
            .post(body.toRequestBody(JSON_MEDIA)).build()
        val answer = if (stepUp == null) http.execute(request) else GatewayStepUp(http, stepUp).send(request)
        return watchInstructionsState(decodeBody<JsonElement>(answer))
    }

    /**
     * `POST /admin/watch/watches/:id/hook/confirm` — confirm the Claude task an agent supplied as
     * the watch's destination, so its firings reach the task. [askGrantId] names the connection
     * allowed to ask about each firing; null keeps the one the agent named.
     *
     * Confirming starts delivering to an address outside the gateway, so a gateway that requires a
     * step-up for it asks for the owner's passkey first (428 `STEP_UP_REQUIRED`); the request says
     * this app confirms (`X-Omnesis-App-Step-Up`) and runs [confirm] on the gateway's page when
     * asked. A 404 means no task waits any more: it was confirmed or removed elsewhere.
     */
    suspend fun confirmTask(watchId: String, confirm: StepUpConfirm, askGrantId: String? = null) {
        val body = OmnesisJson.encodeToString(ConfirmTaskBody.serializer(), ConfirmTaskBody(askGrantId))
        val request = http.newRequest(
            http.urlForSegments(listOf("admin", "watch", "watches", watchId, "hook", "confirm")),
        ).apply { GatewayStepUp.APP_HEADERS.forEach { (name, value) -> header(name, value) } }
            .post(body.toRequestBody(JSON_MEDIA)).build()
        GatewayStepUp(http, confirm).send(request)
    }

    /**
     * `DELETE /admin/watch/watches/:id/hook` — remove the watch's delivery address, which is how
     * the owner declines a Claude task an agent supplied. Removing only narrows what a watch
     * delivers, so it never asks for a passkey. A 404 means the watch has no hook any more.
     *
     * [awaitingHookId] names the waiting task the owner saw, so a task confirmed meanwhile stays
     * (409 `TASK_NOT_AWAITING`); null, from a gateway that does not show it, removes whatever hook
     * the watch has.
     */
    suspend fun removeTask(watchId: String, awaitingHookId: String? = null) {
        val url = http.urlForSegments(
            listOf("admin", "watch", "watches", watchId, "hook"),
            awaitingHookId?.let { mapOf("awaitingHookId" to it) } ?: emptyMap(),
        )
        http.execute(http.newRequest(url).delete().build())
    }

    /**
     * `GET /admin/watch/agents/requests` — connected apps' watch requests that are not a watch yet:
     * still compiling, or ended without one. A gateway with Watches off, or one that predates the
     * route, answers 404, which reads as none.
     */
    suspend fun agentRequests(): List<WatchAgentRequestDto> = try {
        http.getPrivateJson<WatchAgentRequestsDto>(listOf("admin", "watch", "agents", "requests")).requests
    } catch (_: GatewayException.NotFound) {
        emptyList()
    }

    /**
     * `GET /admin/watch/watches/:id/compile` — the compile's transcript so far. Null once the
     * gateway holds nothing for the watch (never compiled here, a restart, long finished) and on
     * a gateway without the route.
     */
    suspend fun compile(watchId: String): WatchCompileDocumentDto? = try {
        http.getPrivateJson(listOf("admin", "watch", "watches", watchId, "compile"))
    } catch (_: GatewayException.NotFound) {
        null
    }

    /** `GET /admin/watch/pending-decisions` — how many decisions wait across Watches. */
    suspend fun pendingDecisions(): WatchPendingDecisions =
        http.getPrivateJson(listOf("admin", "watch", "pending-decisions"))

    @Serializable
    private data class DecideBody(val changeId: String, val decision: String)

    /** `{}` keeps the connection the agent named; a null [askGrantId] is omitted. */
    @Serializable
    private data class ConfirmTaskBody(val askGrantId: String? = null)

    private suspend fun readWatch(watchId: String): WatchDetailDto =
        http.getPrivateJson(listOf("admin", "watch", "watches", watchId))

    private companion object {
        val PRETTY = Json { prettyPrint = true }
        val LENIENT = Json { ignoreUnknownKeys = true }
    }
}
