// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.transport.dto.WatchAgentRequestsDto
import dev.omnesis.android.transport.dto.WatchCompileDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringsDto
import dev.omnesis.android.transport.dto.WatchListDto
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchAgentActivityPage
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SaveWatchHookBody
import dev.omnesis.android.transport.dto.SubscriptionFiringDetail
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
import dev.omnesis.android.transport.dto.WatchCompileRecord
import dev.omnesis.android.transport.dto.WatchHookDestination
import dev.omnesis.android.transport.dto.WatchHookResponse
import dev.omnesis.android.transport.dto.WatchHookSaved
import dev.omnesis.android.transport.dto.WatchHookTest
import dev.omnesis.android.transport.dto.WatchHookTestResponse
import dev.omnesis.android.transport.dto.WatchInstructionsDecision
import dev.omnesis.android.transport.dto.WatchInstructionsState
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchPageResponse
import dev.omnesis.android.transport.dto.WatchPendingDecisions
import dev.omnesis.android.transport.dto.WatchRestampReport
import dev.omnesis.android.transport.dto.WatchRouteTest
import dev.omnesis.android.transport.dto.storedCompileTranscript
import dev.omnesis.android.transport.dto.watchInstructionsState
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.GatewayStepUp
import dev.omnesis.android.transport.http.JSON_MEDIA
import dev.omnesis.android.transport.http.StepUpConfirm
import dev.omnesis.android.transport.http.decodeBody
import dev.omnesis.android.transport.http.deleteSegments
import dev.omnesis.android.transport.http.getJson
import dev.omnesis.android.transport.http.getPrivateJson
import kotlinx.serialization.Serializable
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * The watch runtime's own surface. Mirrors the iOS `WatchesClient`.
 *
 * Admin-scoped: a watch's definition and its firings are the operator's own view of what their
 * index is being asked, which is not something a paired integration is granted.
 *
 * A watch is authored as a DSL document, by an agent or at a terminal, so nothing here writes one.
 * What the owner does with a watch once it exists is here: hold it, let it go on, accept what
 * changed under it, remove it, say where its firings go, and answer what its agent asked for.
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

    /** `GET /admin/watch/watches/:id` — the watch as its own page shows it, with its definition. */
    suspend fun page(watchId: String): WatchPage =
        http.getPrivateJson<WatchPageResponse>(listOf("admin", "watch", "watches", watchId)).watch

    /**
     * `POST …/:id/pause` or `…/resume`. Offered only where the gateway advertises
     * `watchOwnerPause`; 409 for a watch Omnesis itself stopped.
     */
    suspend fun setPaused(watchId: String, paused: Boolean): WatchPage =
        decodeBody<WatchPageResponse>(post(watchPath(watchId, if (paused) "pause" else "resume"))).watch

    /** `DELETE …/:id` — remove the watch and everything the runtime holds for it. */
    suspend fun remove(watchId: String) = http.deleteSegments(watchPath(watchId))

    /**
     * `POST …/:id/restamp` — accept what changed under one stopped watch and resume it. 400 carries
     * the diagnostics when it no longer validates.
     */
    suspend fun restamp(watchId: String) {
        post(watchPath(watchId, "restamp"))
    }

    /** `POST /admin/watch/restamp` — the same for every stopped watch at once. */
    suspend fun restampAll(): WatchRestampReport =
        WatchRestampReport.from(decodeBody<JsonObject>(post(listOf("admin", "watch", "restamp"))))

    /** `POST …/:id/route-test` — send a test firing down the route the app set. */
    suspend fun testRoute(watchId: String): WatchRouteTest =
        WatchRouteTest.from(
            decodeBody<JsonObject>(post(watchPath(watchId, "route-test"))).envelope("test"),
        )

    /** `GET /admin/watch/compiles/:runId` — how an installed watch was compiled. */
    suspend fun compileRecord(runId: String): WatchCompileRecord =
        WatchCompileRecord.from(http.getPrivateJson(listOf("admin", "watch", "compiles", runId)))
            ?: throw GatewayException.Decoding("the compile came back without its record")

    /** One attempt's stored transcript, as the steps the compile page shows. */
    suspend fun compileTranscript(runId: String, fileName: String): List<WatchCompileEntryDto> =
        storedCompileTranscript(
            http.getPrivateJson<JsonObject>(listOf("admin", "watch", "compiles", runId, "transcripts", fileName))
                .envelope("transcript"),
        )

    /**
     * `GET /admin/privacy/subscriptions/:id/firings/:firingId` — one firing in full. 404 when the
     * record or the firing is gone.
     */
    suspend fun firing(subscriptionId: String, firingId: String): SubscriptionFiringDetail =
        SubscriptionFiringDetail.from(
            http.getPrivateJson<JsonObject>(
                listOf("admin", "privacy", "subscriptions", subscriptionId, "firings", firingId),
            ).envelope("firing"),
        )

    /**
     * `DELETE /admin/privacy/subscriptions/:id` — delete an ended watch's record for good. 409
     * while it is neither revoked nor expired.
     */
    suspend fun purgeRecord(subscriptionId: String) =
        http.deleteSegments(listOf("admin", "privacy", "subscriptions", subscriptionId))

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

    /** `GET …/:id/hook` — the watch's own hook. 404 for a watch no connected app keeps. */
    suspend fun hook(watchId: String): WatchHookResponse = http.getPrivateJson(watchPath(watchId, "hook"))

    /**
     * `PUT …/:id/hook` — send the watch's firings to [destination]. The gateway asks for the
     * owner's passkey first; offered only where it takes owner actions from the app
     * (`ownerActions`).
     */
    suspend fun saveHook(watchId: String, destination: WatchHookDestination, confirm: StepUpConfirm): WatchHookSaved {
        val body = when (destination) {
            is WatchHookDestination.Signed -> SaveWatchHookBody(destination)
            is WatchHookDestination.ClaudeTask -> SaveWatchHookBody(destination)
        }
        return decodeBody(
            sendConfirmed(watchPath(watchId, "hook"), confirm) {
                put(OmnesisJson.encodeToString(SaveWatchHookBody.serializer(), body).toRequestBody(JSON_MEDIA))
            },
        )
    }

    /**
     * `POST …/:id/hook/rotate` — a new signing secret, answered once. The old one keeps signing
     * beside it for a day.
     */
    suspend fun rotateHookSecret(watchId: String, confirm: StepUpConfirm): WatchHookSaved =
        decodeBody(
            sendConfirmed(watchPath(watchId, "hook", "rotate"), confirm) { post("{}".toRequestBody(JSON_MEDIA)) },
        )

    /** `POST …/:id/hook/test` — one test through the hook itself, sent now. */
    suspend fun testHook(watchId: String): WatchHookTest =
        decodeBody<WatchHookTestResponse>(post(watchPath(watchId, "hook", "test"))).result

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
        sendConfirmed(watchPath(watchId, "hook", "confirm"), confirm) { post(body.toRequestBody(JSON_MEDIA)) }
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

    private fun watchPath(watchId: String, vararg tail: String): List<String> =
        listOf("admin", "watch", "watches", watchId) + tail

    private suspend fun post(segments: List<String>): String =
        http.execute(http.newRequest(http.urlForSegments(segments)).post("{}".toRequestBody(JSON_MEDIA)).build())

    /** Sends a request the gateway may ask the owner's passkey for, saying this app can run that. */
    private suspend fun sendConfirmed(
        segments: List<String>,
        confirm: StepUpConfirm,
        method: Request.Builder.() -> Request.Builder,
    ): String {
        val request = http.newRequest(http.urlForSegments(segments))
            .apply { GatewayStepUp.APP_HEADERS.forEach { (name, value) -> header(name, value) } }
            .method()
            .build()
        return GatewayStepUp(http, confirm).send(request)
    }

    private fun JsonObject.envelope(key: String): JsonObject =
        this[key] as? JsonObject ?: throw GatewayException.Decoding("the answer came back without its $key")
}
