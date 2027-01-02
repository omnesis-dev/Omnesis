// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement

/*
 * One watch as its own page reads it (`GET /admin/watch/watches/:id`), and the records the page's
 * actions answer with. Every field is read leniently (see LenientJson.kt).
 */

/** Where a watch's firings go now, as a connected app's watch reports it. */
data class WatchRoute(
    /** `watch_hook`, `webhook`, `hook`, `stream`, `poll` or `none`. */
    val kind: String,
    val host: String? = null,
    /** For a `watch_hook`: `signed` or `claude_task`. */
    val format: String? = null,
    val suspended: Boolean = false,
    /** For a `stream`: whether a session of the app is connected now. */
    val open: Boolean = false,
) {
    /** Whether a test reaches something on this route. */
    val testable: Boolean get() = kind == "webhook" || kind == "hook"

    companion object {
        internal fun from(value: JsonObject): WatchRoute? = value.text("kind")?.let { kind ->
            WatchRoute(kind, value.text("host"), value.text("format"), value.flag("suspended"), value.flag("open"))
        }
    }
}

/** What became of one firing sent to a connected app. Times are epoch milliseconds. */
data class WatchDeliveryReceipt(
    /** `sending`, `delivered`, `handled`, `gave_up`, `no_route` or `untracked`. */
    val state: String,
    val firingId: String? = null,
    val deliveredAt: Long? = null,
    val handledAt: Long? = null,
    val gaveUpAt: Long? = null,
    val ownerToldAt: Long? = null,
) {
    companion object {
        internal fun from(value: JsonObject): WatchDeliveryReceipt? = value.text("state")?.let { state ->
            WatchDeliveryReceipt(
                state = state,
                firingId = value.text("firingId"),
                deliveredAt = value.instant("deliveredAt"),
                handledAt = value.instant("handledAt"),
                gaveUpAt = value.instant("gaveUpAt"),
                ownerToldAt = value.instant("ownerToldAt"),
            )
        }

        /** The same receipt as the runtime's own record of a firing names its instants. */
        internal fun fromLedger(value: JsonObject): WatchDeliveryReceipt? = value.text("state")?.let { state ->
            WatchDeliveryReceipt(
                state = state,
                deliveredAt = value.instant("receivedAt"),
                handledAt = value.instant("askedAt"),
                gaveUpAt = value.instant("gaveUpAt"),
            )
        }
    }
}

/** How often a watch is expected to fire, judged on recent history. */
data class WatchFiringEstimate(
    /** Null when there is too little history to say. */
    val perDay: Double?,
    /** `nominations` for a judged watch, whose rate is an upper bound. */
    val basis: String? = null,
    val incomplete: Boolean = false,
    val shortWindow: Boolean = false,
) {
    companion object {
        internal fun from(value: JsonObject) = WatchFiringEstimate(
            perDay = value.number("perDay"),
            basis = value.text("basis"),
            incomplete = (value.int("unavailableRevisions") ?: 0) > 0,
            shortWindow = value.number("shortWindowDays") != null,
        )
    }
}

/** Where a connected app's watch delivers, and what became of its latest firings. */
data class WatchPageDelivery(
    val route: WatchRoute?,
    val lastConnectedAt: Long? = null,
    val firings: List<WatchDeliveryReceipt> = emptyList(),
    val firingEstimate: WatchFiringEstimate? = null,
) {
    companion object {
        internal fun from(value: JsonObject) = WatchPageDelivery(
            route = value["route"].asObject?.let(WatchRoute::from),
            lastConnectedAt = value.instant("lastConnectedAt"),
            firings = value.list("firings", WatchDeliveryReceipt::from),
            firingEstimate = value["firingEstimate"].asObject?.let(WatchFiringEstimate::from),
        )
    }
}

/** One thing a watch reads that changed under it. */
data class WatchDriftEntry(
    /** The change in the gateway's words, else by the names it carries. */
    val text: String,
    val kind: String? = null,
    /** What the owner calls the thing that changed. Null where it has no name, and from a gateway that only sends its own words. */
    val name: String? = null,
    /** Document types the watch now also takes from a source, and those it no longer can. */
    val added: List<String> = emptyList(),
    val removed: List<String> = emptyList(),
) {
    companion object {
        internal fun from(value: JsonObject): WatchDriftEntry? {
            val text = value.text("label")
                ?: listOfNotNull(value.text("target"), value.text("field")).joinToString(" · ").ifEmpty { return null }
            return WatchDriftEntry(text, value.text("kind"), value.text("name"), value.texts("added"), value.texts("removed"))
        }
    }
}

/** Why a watch stopped when what it reads changed under it. */
data class WatchDrift(
    /** Whether the watch could run as it is, so that it only needs its owner's OK. False when something it reads is gone. */
    val validates: Boolean = true,
    val changedEntries: List<WatchDriftEntry> = emptyList(),
    val diagnostics: List<String> = emptyList(),
) {
    companion object {
        internal fun from(value: JsonObject) = WatchDrift(
            validates = "validates" !in value || value.flag("validates"),
            changedEntries = value.list("changedEntries", WatchDriftEntry::from),
            diagnostics = value.list("diagnostics") { it.text("message") },
        )
    }
}

/** Who decided the watch's request, and when. */
data class WatchApprovalRecord(
    /** `pending`, `approved`, `denied` or `expired`. */
    val status: String,
    /** `owner`, `policy` or `hook`. Null while it waits, and where nobody is recorded. */
    val resolvedBy: String? = null,
    val createdAt: Long? = null,
    val resolvedAt: Long? = null,
) {
    companion object {
        internal fun from(value: JsonObject): WatchApprovalRecord? = value.text("status")?.let { status ->
            WatchApprovalRecord(status, value.text("resolvedBy"), value.instant("createdAt"), value.instant("resolvedAt"))
        }
    }
}

/** The whole of one watch, for its page. */
@Serializable(with = WatchPageSerializer::class)
data class WatchPage(
    val id: String,
    val name: String = "",
    val status: String = "",
    val label: String? = null,
    val request: String? = null,
    val note: String? = null,
    val addedAt: Long? = null,
    /** Why Omnesis itself stopped it (`drifted`), when it did. */
    val stoppedCause: String? = null,
    /** Who paused it: `owner` or `agent`. Null while it runs, and on a gateway that does not say. */
    val pausedBy: String? = null,
    val compileRunId: String? = null,
    /** The record of what this watch may tell an integration. Null when it tells nobody anything. */
    val disclosure: WatchDisclosureDto? = null,
    /** The decision on the watch's request; null for a watch the owner added. */
    val approval: WatchApprovalRecord? = null,
    /** The connected app the watch belongs to. */
    val externalAgent: PrivacyExternalAgentIdentity? = null,
    val delivery: WatchPageDelivery? = null,
    val drift: WatchDrift? = null,
    /** The definition the runtime runs, as sent. */
    val definition: JsonElement? = null,
) {
    companion object {
        private inline fun <reified T> JsonObject.decoded(key: String): T? =
            this[key].asObject?.let { runCatching { OmnesisJson.decodeFromJsonElement<T>(it) }.getOrNull() }

        internal fun from(value: JsonObject): WatchPage {
            val disclosure = value["disclosure"].asObject
            return WatchPage(
                id = value.text("id").orEmpty(),
                name = value.text("name").orEmpty(),
                status = value.text("status").orEmpty(),
                label = value.text("label"),
                request = value.text("request"),
                note = value.text("note"),
                addedAt = value.instant("addedAt"),
                stoppedCause = value.text("stoppedCause"),
                pausedBy = value.text("pausedBy"),
                compileRunId = value.text("compileRunId"),
                disclosure = value.decoded<WatchDisclosureDto>("disclosure"),
                approval = disclosure?.get("approval").asObject?.let(WatchApprovalRecord::from),
                externalAgent = disclosure?.decoded<PrivacyExternalAgentIdentity>("externalAgent"),
                delivery = value["delivery"].asObject?.let(WatchPageDelivery::from),
                drift = value["drift"].asObject?.let(WatchDrift::from),
                definition = value["dsl"]?.takeUnless { it is JsonNull },
            )
        }
    }
}

object WatchPageSerializer : ReadOnlyJson<WatchPage>("WatchPage", { WatchPage.from(it.asObject ?: JsonObject(emptyMap())) })

@Serializable
data class WatchPageResponse(val watch: WatchPage)

/** One item a firing was about: a message of a chat, a turn of a transcript. */
data class WatchFiringItem(
    val id: String,
    val docId: String,
    val at: Long? = null,
    val author: String? = null,
    val excerpt: String? = null,
    val title: String? = null,
) {
    companion object {
        internal fun from(value: JsonObject): WatchFiringItem? {
            val id = value.text("id") ?: return null
            val docId = value.text("docId") ?: return null
            return WatchFiringItem(
                id, docId, value.instant("at"), value.text("author"), value.text("excerpt"), value.text("title"),
            )
        }
    }
}

object WatchFiringItemsSerializer : ReadOnlyJson<List<WatchFiringItem>>(
    "WatchFiringItems",
    { value -> (value as? JsonArray)?.mapNotNull { it.asObject?.let(WatchFiringItem::from) }.orEmpty() },
)

object WatchLedgerReceiptSerializer : ReadOnlyJson<WatchDeliveryReceipt?>(
    "WatchLedgerReceipt",
    { value -> value.asObject?.let(WatchDeliveryReceipt::fromLedger) },
)

/* ── The watch's own hook ─────────────────────────────────────────────────── */

/** Where the owner sends a watch's firings. */
sealed interface WatchHookDestination {
    /** A Standard Webhooks receiver; the gateway makes the signing secret. */
    data class Signed(val url: String) : WatchHookDestination

    /** A Claude scheduled task, fired at its trigger address with its token. */
    data class ClaudeTask(val url: String, val token: String, val askGrantId: String?) : WatchHookDestination {
        /** The token authorises whoever holds it, so it is never printed. */
        override fun toString(): String = "ClaudeTask(url=$url)"
    }
}

/** `PUT …/:id/hook`. Absent fields are not sent. */
@Serializable
internal data class SaveWatchHookBody(
    val format: String,
    val url: String,
    val token: String? = null,
    val askGrantId: String? = null,
) {
    constructor(destination: WatchHookDestination.Signed) : this("signed", destination.url)
    constructor(destination: WatchHookDestination.ClaudeTask) :
        this("claude_task", destination.url, destination.token, destination.askGrantId)
}

/**
 * A saved hook, with the signing secret when the gateway made one: it is answered once and never
 * again.
 */
@Serializable
data class WatchHookSaved(val hook: WatchHook, val secret: String? = null) {
    override fun toString(): String = "WatchHookSaved(hook=$hook)"
}

/** What one test through the hook came back with. */
@Serializable
data class WatchHookTest(val delivered: Boolean = false, val status: Int? = null, val failure: String? = null)

@Serializable
data class WatchHookTestResponse(val result: WatchHookTest)

/** What a test through the watch's route came back with. */
data class WatchRouteTest(val route: WatchRoute?, val results: List<Result>) {
    data class Result(val host: String, val delivered: Boolean, val failure: String? = null)

    companion object {
        internal fun from(value: JsonObject) = WatchRouteTest(
            route = value["route"].asObject?.let(WatchRoute::from),
            results = value.list("results") { result ->
                result.text("host")?.let { Result(it, result.flag("delivered"), result.text("failure")) }
            },
        )
    }
}

/** What re-stamping every stopped watch did. */
data class WatchRestampReport(val restamped: Int, val resumed: Int, val refused: Int) {
    companion object {
        internal fun from(value: JsonObject): WatchRestampReport {
            val restamped = value.list("restamped") { it }
            return WatchRestampReport(restamped.size, restamped.count { it.flag("resumed") }, value.list("refused") { it }.size)
        }
    }
}

/* ── One firing in full ───────────────────────────────────────────────────── */

/**
 * One firing as the record that authorised it kept it: what it saw, where it went, and what the
 * agent asked Omnesis about it.
 */
data class SubscriptionFiringDetail(
    val id: String,
    val subscriptionId: String? = null,
    val seq: Int? = null,
    val documents: List<WatchFiringDocumentDto> = emptyList(),
    val items: List<WatchFiringItem> = emptyList(),
    val connection: Connection? = null,
    val outbox: Outbox? = null,
    val answerTasks: List<AnswerTask> = emptyList(),
) {
    /** A connected app's delivery, with the route it took. */
    data class Connection(
        val receipt: WatchDeliveryReceipt,
        val route: String? = null,
        val streamOpen: Boolean = false,
        val lastConnectedAt: Long? = null,
        val externalAgent: PrivacyExternalAgentIdentity? = null,
    )

    /** The wake outbox of an agent integration. */
    data class Outbox(
        val status: String,
        val attempts: Int? = null,
        val acceptedAt: Long? = null,
        val lastError: String? = null,
        val localRunId: String? = null,
    ) {
        /** The outbox read as a delivery: an accepted wake is a received one. */
        val receipt: WatchDeliveryReceipt
            get() = when (status) {
                "delivered" -> WatchDeliveryReceipt("delivered", deliveredAt = acceptedAt)
                "failed" -> WatchDeliveryReceipt("gave_up")
                else -> WatchDeliveryReceipt("sending")
            }
    }

    /** A question the agent asked about this firing. */
    data class AnswerTask(
        val taskId: String,
        val conversationId: String? = null,
        val question: String? = null,
        val status: String = "",
        val createdAt: Long? = null,
    )

    companion object {
        internal fun from(value: JsonObject) = SubscriptionFiringDetail(
            id = value.text("id").orEmpty(),
            subscriptionId = value.text("subscriptionId"),
            seq = value.int("seq"),
            documents = value.list("evidenceDocuments") { document ->
                document.text("id")?.let {
                    WatchFiringDocumentDto(it, document.text("title").orEmpty(), document.text("sourceId").orEmpty())
                }
            },
            items = value.list("items", WatchFiringItem::from),
            connection = value["connectionDelivery"].asObject?.let { delivery ->
                WatchDeliveryReceipt.from(delivery)?.let { receipt ->
                    Connection(
                        receipt = receipt,
                        route = delivery.text("route"),
                        streamOpen = delivery.flag("streamOpen"),
                        lastConnectedAt = delivery.instant("lastConnectedAt"),
                        externalAgent = delivery["connection"].asObject?.get("externalAgent").asObject
                            ?.let { runCatching { OmnesisJson.decodeFromJsonElement<PrivacyExternalAgentIdentity>(it) }.getOrNull() },
                    )
                }
            },
            outbox = value["delivery"].asObject?.let { outbox ->
                outbox.text("status")?.let { status ->
                    Outbox(
                        status, outbox.int("attempts"), outbox.instant("acceptedAt"),
                        outbox.text("lastError"), outbox.text("localRunId"),
                    )
                }
            },
            answerTasks = value.list("answerTasks") { task ->
                task.text("taskId")?.let {
                    AnswerTask(
                        it, task.text("conversationId"), task.text("question"),
                        task.text("status").orEmpty(), task.instant("createdAt"),
                    )
                }
            },
        )
    }
}

/* ── How it was compiled ──────────────────────────────────────────────────── */

/** How a watch was compiled, as the ledger keeps it once the compile is over. */
data class WatchCompileRecord(
    val request: String?,
    /** `completed`, `pending` or `failed`. */
    val status: String,
    val failureCode: String? = null,
    /** The `backend/model` it ran on; null when nothing recorded it. */
    val model: String? = null,
    val startedAt: Long? = null,
    /** Why it could not be compiled, one sentence each. */
    val refusals: List<String> = emptyList(),
    /** The stored transcripts, one per attempt. Empty once they are no longer kept. */
    val attempts: List<Attempt> = emptyList(),
) {
    data class Attempt(val fileName: String, val attempt: Int? = null)

    companion object {
        internal fun from(value: JsonObject): WatchCompileRecord? {
            val compile = value["compile"].asObject ?: return null
            return WatchCompileRecord(
                request = compile.text("request"),
                status = compile.text("status").orEmpty(),
                failureCode = compile.text("failureCode"),
                model = compile.text("model"),
                startedAt = compile.instant("startedAt"),
                refusals = compile.list("refusals") { it.text("sentence") },
                attempts = value.list("transcripts") { item ->
                    item.text("fileName")?.let { Attempt(it, item.int("attempt")) }
                },
            )
        }
    }
}

/** The longest text one step shows, as the gateway bounds a live one. */
private const val MAX_STEP_CHARS = 4000

/**
 * A stored transcript as the steps a live compile shows: the agent's events in order, with one
 * message's streamed pieces joined back together.
 */
internal fun storedCompileTranscript(transcript: JsonObject): List<WatchCompileEntryDto> {
    class Step(val kind: String, val key: String?, val text: StringBuilder)

    val steps = mutableListOf<Step>()
    fun step(kind: String, text: String, key: String? = null) {
        val last = steps.lastOrNull()
        if (key != null && last?.key == key) last.text.append(text) else steps += Step(kind, key, StringBuilder(text))
    }
    fun compact(value: JsonElement?): String = when (value) {
        null, is JsonNull -> ""
        is JsonPrimitive -> value.content
        else -> value.toString()
    }

    val tools = mutableMapOf<String, String>()
    transcript.list("events") { it }.forEach { event ->
        val payload = event["payload"].asObject ?: return@forEach
        when (event.text("type")) {
            "agent.user.message" ->
                step(if (steps.none { it.kind == "request" }) "request" else "feedback", compact(payload["text"]))
            "agent.text.delta" -> step("reply", compact(payload["delta"]), "reply:${payload.text("messageId")}")
            "agent.thinking.delta" -> step("thinking", compact(payload["delta"]), "thinking:${payload.text("messageId")}")
            "agent.tool.start" -> {
                val tool = payload.text("tool").orEmpty()
                payload.text("toolCallId")?.let { tools[it] = tool }
                step("tool_call", "$tool ${payload.text("argsSummary") ?: compact(payload["args"])}")
            }
            "agent.tool.result" -> {
                val result = compact(payload["result"])
                step("tool_result", tools[payload.text("toolCallId")]?.let { "$it: $result" } ?: result)
            }
            "agent.error" -> step("error", compact(payload["message"]))
        }
    }
    if (steps.none { it.kind == "reply" }) transcript.text("finalText")?.let { step("reply", it) }
    return steps.map { it.kind to it.text.toString().trim() }
        .filter { (_, text) -> text.isNotEmpty() }
        .mapIndexed { index, (kind, text) ->
            WatchCompileEntryDto(seq = index, kind = kind, text = if (text.length > MAX_STEP_CHARS) text.take(MAX_STEP_CHARS) + "…" else text)
        }
}
