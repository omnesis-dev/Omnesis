// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.transport.dto.DirectAuditSession
import dev.omnesis.android.transport.dto.PrivacyExchangePresentation
import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchActivityWatch
import dev.omnesis.android.transport.dto.WatchAgentActivity
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/*
 * The unified Audit timeline as plain logic: one chronology of Answer exchanges, Direct sessions,
 * watch reviews and watch activity, merged so that no ledger's loaded tail claims an order it has
 * not seen. A port of the portal's `views/audit/timeline.js`, `watches.js`, `watch-review.js` and
 * `access/agent-brand.js`, kept free of Compose so the JVM logic lane covers it.
 */

/** The kinds a reader can narrow the timeline to. */
enum class AuditKind(val label: String) {
    ALL("All activity"),
    ANSWERS("Answers"),
    DIRECT("Direct"),
    WATCHES("Watches"),
}

/** The four ledgers the timeline reads, each paged on its own. */
enum class AuditSource { ANSWER, DIRECT, REVIEWS, WATCHES }

/**
 * A row's quiet status colour, from the privacy outcome palette: [DONE] green (shared, delivered,
 * approved), [KEPT] the amber that also marks review (not shared, declined, waiting for you),
 * [FAILED] red, [WAITING] a hollow ring (in flight), [NEUTRAL] a muted grey dot (withdrawn,
 * expired, unknown).
 */
enum class AuditTone { DONE, KEPT, FAILED, WAITING, NEUTRAL }

/** A dot and a few words: every row's status, drawn quietly the same way. */
data class AuditStatus(val label: String, val tone: AuditTone)

/** One row of the timeline. [at] is epoch milliseconds, 0 when the ledger did not say. */
sealed class AuditTimelineEntry {
    abstract val id: String
    abstract val source: AuditSource
    abstract val at: Long
    abstract val agent: String

    data class Answer(val exchange: PrivacyExchangePresentation) : AuditTimelineEntry() {
        override val id get() = "answer:${exchange.taskId}"
        override val source get() = AuditSource.ANSWER
        override val at get() = exchange.createdAt.coerceAtLeast(0)
        override val agent get() = externalAgentNarrativeName(exchange.externalAgent)
    }

    data class Direct(val session: DirectAuditSession) : AuditTimelineEntry() {
        override val id get() = "direct:${session.id}"
        override val source get() = AuditSource.DIRECT
        override val at get() = (session.lastEventAt.takeIf { it > 0 } ?: session.createdAt).coerceAtLeast(0)
        override val agent get() = directAuditAgentName(session)
    }

    data class Review(val approval: PrivacySubscriptionApprovalSummary) : AuditTimelineEntry() {
        override val id get() = "review:${approval.id}"
        override val source get() = AuditSource.REVIEWS
        override val at get() = approval.createdAt.coerceAtLeast(0)
        override val agent get() = externalAgentNarrativeName(approval.integration)
    }

    data class Activity(val item: WatchAgentActivity) : AuditTimelineEntry() {
        override val id get() = "watch:${item.kind}:${item.id}"
        override val source get() = AuditSource.WATCHES
        override val at get() = item.at.coerceAtLeast(0)
        override val agent get() = externalAgentNarrativeName(item.connection.externalAgent)
    }
}

/**
 * One ledger's loaded rows. [hasMore] says another page can be asked for; [partial] says the
 * loaded rows do not reach the ledger's start (another page, or Direct's capped listing).
 */
data class AuditTimelineStream(
    val source: AuditSource,
    val entries: List<AuditTimelineEntry>,
    val hasMore: Boolean,
    val partial: Boolean = hasMore,
)

/**
 * The merged rows, newest first; the [boundary] instant rows must be newer than to be shown; and
 * the ledgers whose next page could move that boundary, which "Load older activity" asks for.
 */
data class AuditTimelineWindow(
    val entries: List<AuditTimelineEntry>,
    val boundary: Double,
    val next: List<AuditSource>,
)

/**
 * An unrequested page can contain rows newer than another ledger's loaded tail. Withhold those
 * older tails until every participating ledger has passed them. The strict comparison also avoids
 * claiming a complete order across a timestamp tie.
 */
fun auditTimelineWindow(streams: List<AuditTimelineStream>): AuditTimelineWindow {
    var boundary = Double.NEGATIVE_INFINITY
    for (stream in streams) {
        if (!stream.partial) continue
        if (stream.entries.isEmpty()) {
            boundary = Double.POSITIVE_INFINITY
            continue
        }
        boundary = maxOf(boundary, stream.entries.minOf { it.at }.toDouble())
    }
    val entries = streams.flatMap { it.entries }
        .filter { it.at.toDouble() > boundary }
        .sortedWith(compareByDescending<AuditTimelineEntry> { it.at }.thenBy { it.id })
    val next = streams.filter { stream ->
        stream.hasMore && (stream.entries.isEmpty() || stream.entries.minOf { it.at }.toDouble() >= boundary)
    }.map { it.source }
    return AuditTimelineWindow(entries, boundary, next)
}

/** The ledgers a kind reads. */
fun auditKindSources(kind: AuditKind): Set<AuditSource> = when (kind) {
    AuditKind.ALL -> AuditSource.entries.toSet()
    AuditKind.ANSWERS -> setOf(AuditSource.ANSWER)
    AuditKind.DIRECT -> setOf(AuditSource.DIRECT)
    AuditKind.WATCHES -> setOf(AuditSource.REVIEWS, AuditSource.WATCHES)
}

/**
 * The kinds offered: Direct only where the gateway has Direct transcripts, Watches only where
 * Watches is on and at least one watch ledger answered.
 */
fun auditKindOptions(directAvailable: Boolean, watchesAvailable: Boolean): List<AuditKind> =
    AuditKind.entries.filter {
        when (it) {
            AuditKind.DIRECT -> directAvailable
            AuditKind.WATCHES -> watchesAvailable
            else -> true
        }
    }

/** [kind], or All when the gateway does not offer it (a choice made before it went away). */
fun auditEffectiveKind(kind: AuditKind, options: List<AuditKind>): AuditKind =
    if (kind in options) kind else AuditKind.ALL

/**
 * Whether an activity row is shown. A watch-ticket call is the plugin's own plumbing, and a
 * handled firing is told by the Answer row for the question the agent asked about it; both are
 * dropped here as well as by newer gateways, so the timeline reads the same against an older one.
 * A kind this build does not know says nothing it could show.
 */
fun auditWatchActivityVisible(item: WatchAgentActivity): Boolean = when {
    item.kind !in WatchAgentActivity.KNOWN_KINDS -> false
    item.kind == "call" && item.method == "get_watch_ticket" -> false
    item.kind == "outcome" && item.outcome == "handled" -> false
    else -> true
}

/** What the reader narrowed the timeline to, and what is pinned above it. */
data class AuditWatch(val id: String, val subscriptionId: String?, val name: String? = null) {
    fun matches(watch: String?, subscription: String?): Boolean =
        if (!watch.isNullOrBlank()) watch == id else !subscriptionId.isNullOrBlank() && subscription == subscriptionId

    fun includes(entry: AuditTimelineEntry): Boolean = when (entry) {
        is AuditTimelineEntry.Answer -> matches(entry.exchange.watchFiring?.watchId, entry.exchange.watchFiring?.subscriptionId)
        is AuditTimelineEntry.Direct -> false
        is AuditTimelineEntry.Review -> matches(entry.approval.watchId, entry.approval.subscriptionId)
        is AuditTimelineEntry.Activity -> with(entry.item) {
            matches(watch?.watchId?.takeIf { it.isNotBlank() } ?: watchId ?: subject?.watchId, subscriptionId)
        }
    }
}

data class AuditTimelineFilter(
    val kind: AuditKind = AuditKind.ALL,
    /** An agent's narrative name, or null for every agent. */
    val agent: String? = null,
    val outcome: PrivacyFeedFilter = PrivacyFeedFilter.ALL,
    /** Answers pinned as review cards above the feed. */
    val pinnedTaskIds: Set<String> = emptySet(),
)

/**
 * The rows the feed shows, from a window's: the agent filter, the outcome filter on the Answers
 * kind, without what is pinned above (held answers and watch requests waiting for a decision),
 * and without activity rows the timeline does not tell.
 */
fun auditTimelineFeed(entries: List<AuditTimelineEntry>, filter: AuditTimelineFilter): List<AuditTimelineEntry> =
    entries.filter { entry ->
        (filter.agent == null || entry.agent == filter.agent) &&
            when (entry) {
                is AuditTimelineEntry.Answer ->
                    (filter.kind != AuditKind.ANSWERS || privacyFeedFilterMatches(filter.outcome, entry.exchange)) &&
                        entry.exchange.taskId !in filter.pinnedTaskIds
                is AuditTimelineEntry.Review -> entry.approval.status != "pending"
                is AuditTimelineEntry.Activity -> auditWatchActivityVisible(entry.item)
                is AuditTimelineEntry.Direct -> true
            }
    }

/** Every agent named by a loaded row the timeline can show, sorted, for the Agent menu. */
fun auditTimelineAgents(entries: List<AuditTimelineEntry>): Map<String, AuditCaller> =
    entries.filter { it !is AuditTimelineEntry.Activity || auditWatchActivityVisible(it.item) }
        .groupBy({ it.agent }, { auditCaller(it) })
        .toSortedMap()
        .mapValues { (_, callers) ->
            // Resolve a representative mark only for the menu. Rows keep their own identities.
            callers.firstOrNull { it.logo != null }
                ?: callers.firstOrNull { it.deviceKind != null }
                ?: AuditCaller(null, null)
        }

/** A run of rows on one local day, in the order given. A null [date] is a row with no time. */
data class AuditTimelineDay(val date: LocalDate?, val entries: List<AuditTimelineEntry>)

/** Group an already-newest-first list by local calendar day without reordering it. */
fun auditTimelineDays(entries: List<AuditTimelineEntry>, zoneId: ZoneId = ZoneId.systemDefault()): List<AuditTimelineDay> {
    val days = mutableListOf<AuditTimelineDay>()
    for (entry in entries) {
        val date = entry.at.takeIf { it > 0 }?.let { Instant.ofEpochMilli(it).atZone(zoneId).toLocalDate() }
        val last = days.lastOrNull()
        if (last != null && last.date == date) {
            days[days.lastIndex] = last.copy(entries = last.entries + entry)
        } else {
            days += AuditTimelineDay(date, listOf(entry))
        }
    }
    return days
}

/** The empty feed's title and its hint. */
fun auditTimelineEmptyCopy(kind: AuditKind, olderToLoad: Boolean, narrowed: Boolean): Pair<String, String> {
    val title = when {
        olderToLoad || narrowed -> "No matching activity loaded"
        kind == AuditKind.DIRECT -> "No Direct reads recorded"
        kind == AuditKind.ANSWERS -> "Nothing has left this machine"
        else -> "No activity recorded"
    }
    val hint = if (olderToLoad) {
        "Load older activity to look further back."
    } else {
        "Questions, Direct reads and watch activity appear here as agents use Omnesis."
    }
    return title to hint
}

/* ── Answer rows ─────────────────────────────────────────────────────────── */

/** An Answer row's status: its existing outcome label, always drawn quietly. */
fun answerAuditStatus(exchange: PrivacyExchangePresentation): AuditStatus {
    val display = privacyFeedOutcomeDisplay(exchange).outcome
    val tone = when (display.tone) {
        PrivacyTone.RELEASED, PrivacyTone.REDUCED -> AuditTone.DONE
        PrivacyTone.KEPT, PrivacyTone.REVIEW -> AuditTone.KEPT
        PrivacyTone.FAILED -> AuditTone.FAILED
        PrivacyTone.WAITING -> AuditTone.WAITING
    }
    return AuditStatus(display.label, tone)
}

/** The detail an Answer row adds when its question was about a watch firing. */
fun answerAuditDetail(exchange: PrivacyExchangePresentation): String? =
    exchange.watchFiring?.let { "About a watch firing" }

/* ── Direct rows ─────────────────────────────────────────────────────────── */

/** In the All view a Direct session says what kind of row it is: a raw read nobody reviewed. */
val DirectAuditStatus = AuditStatus("Direct · unreviewed", AuditTone.NEUTRAL)

/* ── Watch reviews ───────────────────────────────────────────────────────── */

/** What a review row says the agent did. */
fun watchReviewSentence(approval: PrivacySubscriptionApprovalSummary): String {
    val action = if (approval.revision > 1) "asked to change a watch" else "asked for a watch"
    return "${externalAgentNarrativeName(approval.integration)} $action"
}

/** The condition a review row quotes: Omnesis's reading of what the agent asked for. */
fun watchReviewQuote(approval: PrivacySubscriptionApprovalSummary): String =
    approval.interpretedCondition.summary.trim()
        .ifEmpty { "A new or changed document matches the approved condition" }

/**
 * How a request ended, and who ended it. An undecided request asks; a decision names its decider
 * when the gateway recorded one and otherwise names none; a status this build does not know is
 * said to be unknown.
 */
fun watchReviewStatus(approval: PrivacySubscriptionApprovalSummary): AuditStatus {
    val decision = privacyWatchDecision(approval)
    if (decision == PrivacyWatchDecision.UNKNOWN) return AuditStatus("Unknown", AuditTone.NEUTRAL)
    val display = privacyWatchDecisionDisplay(decision)
    val tone = when (approval.status) {
        "approved" -> AuditTone.DONE
        "expired" -> AuditTone.NEUTRAL
        else -> AuditTone.KEPT
    }
    return AuditStatus(display.label, tone)
}

/* ── Watch activity ──────────────────────────────────────────────────────── */

/** What one activity row says, and the watch it opens when it names one that still exists. */
data class WatchActivityDisplay(
    val sentence: String,
    val status: AuditStatus?,
    val detail: String?,
    val watchId: String?,
)

/** What each call did, and how to say it when the call did not go through. */
private val CALL_LABELS = mapOf(
    "create_watch" to ("created a watch" to "tried to create a watch"),
    "list_watches" to ("listed its watches" to "tried to list its watches"),
    "get_watch" to ("read a watch" to "tried to read a watch"),
    "update_watch" to ("paused or resumed a watch" to "tried to pause or resume a watch"),
    "delete_watch" to ("deleted a watch" to "tried to delete a watch"),
    "test_watch_route" to ("sent a test of a watch's route" to "tried to send a test of a watch's route"),
    "events/list" to ("listed the events it can subscribe to" to "tried to list the events it can subscribe to"),
    "events/subscribe" to ("registered a webhook" to "tried to register a webhook"),
    "events/unsubscribe" to ("removed a webhook" to "tried to remove a webhook"),
)

private val CALL_OUTCOMES = mapOf(
    "refused" to AuditStatus("Refused", AuditTone.KEPT),
    "failed" to AuditStatus("Failed", AuditTone.FAILED),
    "timed_out" to AuditStatus("Timed out", AuditTone.FAILED),
    "cancelled" to AuditStatus("Cancelled", AuditTone.NEUTRAL),
)

/** Why the owner was told about a firing no agent handled. */
private val FOLLOW_UP_REASONS = mapOf(
    "no_route" to "Nothing received it.",
    "gave_up" to "Omnesis could not deliver it.",
    "unhandled" to "No agent asked about it within 30 minutes.",
    "session_closed" to "The app that receives it was away for 10 minutes.",
    "polling_stopped" to "The app that keeps it stopped checking for firings.",
)

/** How a watch is named in a sentence: its label, else the agent's own condition. */
private fun watchName(watch: WatchActivityWatch?): String? {
    val name = watch?.label?.takeIf { it.isNotBlank() } ?: watch?.condition?.takeIf { it.isNotBlank() }
    return name?.let { "“$it”" }
}

/** The action a call took, said with what it was about where the ledger recorded it. */
private fun callAction(item: WatchAgentActivity): String? {
    val ok = item.outcome == "ok"
    val subject = item.subject
    val name = watchName(item.watch)
    return when (item.method) {
        "create_watch" -> when {
            ok && subject?.compiling == true -> "asked for a watch, which was still compiling"
            name != null -> "${if (ok) "created" else "tried to create"} a watch: $name"
            else -> null
        }
        "update_watch" -> {
            if (subject?.instructionsChange == true) {
                return "${if (ok) "asked" else "tried to ask"} to change what ${name ?: "a watch"} does when it fires"
            }
            val paused = subject?.paused ?: return null
            "${if (ok) "" else "tried to "}${if (paused) "pause" else "resume"}${if (ok) "d" else ""} ${name ?: "a watch"}"
        }
        "get_watch" -> name?.let { "${if (ok) "read" else "tried to read"} $it" }
        "events/subscribe", "events/unsubscribe" -> {
            val (done, attempt) = if (item.method == "events/subscribe") "registered" to "register" else "removed" to "remove"
            val scope = when {
                subject?.allWatches == true -> " for all its watches"
                name != null -> " for $name"
                else -> ""
            }
            "${if (ok) done else "tried to $attempt"} a webhook$scope"
        }
        else -> null
    }
}

/** What one activity row says: a sentence, a quiet status, a detail line and the watch it opens. */
fun watchActivityDisplay(item: WatchAgentActivity): WatchActivityDisplay {
    val agent = externalAgentNarrativeName(item.connection.externalAgent)
    val name = watchName(item.watch)
    val watchId = item.watch?.watchId?.takeIf { it.isNotBlank() } ?: item.watchId?.takeIf { it.isNotBlank() }
    when (item.kind) {
        "call" -> {
            val labels = CALL_LABELS[item.method]
            val action = callAction(item) ?: labels?.let { if (item.outcome == "ok") it.first else it.second }
            // The ledger keeps a name it cannot store as written only as its digest.
            val unnamed = item.method?.startsWith("sha256:") != false
            val gone = item.subject?.watchId != null && item.watch == null && item.method != "delete_watch"
            return WatchActivityDisplay(
                sentence = when {
                    action != null -> "$agent $action"
                    unnamed -> "$agent made a watch call"
                    else -> "$agent called ${item.method}"
                },
                status = CALL_OUTCOMES[item.outcome],
                detail = listOfNotNull(
                    item.webhookHost?.let { "Webhook on $it" },
                    if (gone) "That watch no longer exists." else null,
                ).joinToString(" · ").ifEmpty { null },
                watchId = item.watch?.watchId?.takeIf { it.isNotBlank() },
            )
        }
        "outcome" -> return WatchActivityDisplay(
            sentence = name?.let { "Omnesis told you $it fired and no agent handled it" }
                ?: "Omnesis told you no agent handled a firing",
            status = AuditStatus("Not handled", AuditTone.KEPT),
            detail = FOLLOW_UP_REASONS[item.reason],
            watchId = watchId,
        )
        "unsent" -> return WatchActivityDisplay(
            sentence = name?.let { "$it fired, but $agent had no webhook for it" }
                ?: "A watch fired, but $agent had no webhook for it",
            status = AuditStatus("Not sent", AuditTone.FAILED),
            detail = "The agent never subscribed to this watch's events, so nothing was sent.",
            watchId = watchId,
        )
        "decision" -> {
            val approved = item.decision?.contains("approved") == true
            return WatchActivityDisplay(
                sentence = if (approved) {
                    "You approved $agent's new instructions for ${name ?: "a watch"}"
                } else {
                    "You kept the current instructions for ${name ?: "a watch"}"
                },
                status = if (approved) AuditStatus("You approved", AuditTone.DONE) else AuditStatus("You kept them", AuditTone.KEPT),
                detail = null,
                watchId = watchId,
            )
        }
    }
    val terminated = item.deliveryKind == "terminated"
    val sentence = when {
        terminated -> "Omnesis told $agent its webhook ended"
        name != null -> "Omnesis told $agent that $name fired"
        else -> "Omnesis told $agent a watch fired"
    }
    val host = item.webhookHost?.let { "to $it" }
    val link = if (terminated) null else watchId
    fun join(vararg parts: String?) = parts.filterNotNull().joinToString(" · ").ifEmpty { null }
    return when (item.status) {
        "delivered" -> WatchActivityDisplay(
            sentence,
            AuditStatus("Delivered", AuditTone.DONE),
            join(host, (item.attempts ?: 0).takeIf { it > 1 }?.let { "after $it attempts" }),
            link,
        )
        "abandoned" -> WatchActivityDisplay(
            sentence,
            AuditStatus("Not delivered", AuditTone.FAILED),
            join(host, item.lastError),
            link,
        )
        "cancelled" -> WatchActivityDisplay(sentence, AuditStatus("Withdrawn", AuditTone.NEUTRAL), host, link)
        else -> WatchActivityDisplay(
            sentence,
            AuditStatus("Sending", AuditTone.WAITING),
            join(host, item.lastError?.let { "last try: $it" }),
            link,
        )
    }
}

/* ── Agent logos ─────────────────────────────────────────────────────────── */

/**
 * Where an agent's logo comes from. The app carries no agent brand art: a [PortalAsset] is one of
 * the logos the paired gateway's portal serves, a [Provider] one of the model-provider marks the
 * Models screen loads from the same gateway.
 */
sealed class AgentLogo {
    abstract val key: String

    data class PortalAsset(val file: String) : AgentLogo() {
        override val key get() = "agent:$file"
    }

    data class Provider(val providerId: String) : AgentLogo() {
        override val key get() = "provider:$providerId"
    }
}

private val CLAUDE = AgentLogo.PortalAsset("claude.svg")
private val ANTHROPIC = AgentLogo.Provider("anthropic")
private val META = AgentLogo.Provider("meta")
private val OPENAI = AgentLogo.Provider("openai")
private val ANTIGRAVITY = AgentLogo.PortalAsset("antigravity.svg")
private val OPENCLAW = AgentLogo.PortalAsset("openclaw.svg")
private val HERMES = AgentLogo.PortalAsset("hermes.png")

private val AGENT_APP_ALIASES = mapOf(
    "chatgpt" to OPENAI,
    "claude" to CLAUDE,
    "claude apps" to CLAUDE,
    "claude desktop" to CLAUDE,
    "codex" to OPENAI,
    "codex cli" to OPENAI,
    "codex cli rs" to OPENAI,
    "grok" to AgentLogo.Provider("xai"),
    "grok bot" to AgentLogo.Provider("xai"),
    "grokbot" to AgentLogo.Provider("xai"),
    "muse" to META,
    "antigravity" to ANTIGRAVITY,
    "openclaw" to OPENCLAW,
    "hermes" to HERMES,
    "hermes agent" to HERMES,
)

private val AGENT_APP_PATTERNS = listOf(
    Regex("^claude (?:code|cli)\\b") to ANTHROPIC,
    Regex("^muse [0-9]+$") to META,
    Regex("^(?:openai|chatgpt|codex)\\b") to OPENAI,
    Regex("^(?:anthropic|claude)\\b") to CLAUDE,
    Regex("^(?:google )?antigravity\\b") to ANTIGRAVITY,
    Regex("^openclaw\\b") to OPENCLAW,
    Regex("^hermes\\b") to HERMES,
)

private val SEPARATORS = Regex("[\\s_-]+")

/** The logo for the app a caller signed in from, never for an owner-editable connection name. */
fun agentLogoFor(clientName: String?): AgentLogo? {
    val alias = clientName?.trim()?.lowercase()?.replace(SEPARATORS, " ") ?: return null
    if (alias.isEmpty()) return null
    return AGENT_APP_ALIASES[alias] ?: AGENT_APP_PATTERNS.firstOrNull { it.first.containsMatchIn(alias) }?.second
}

/** Who a row's mark is drawn for: the app its caller signed in from, else its device's kind. */
data class AuditCaller(val clientName: String?, val deviceKind: String?) {
    val logo: AgentLogo? = agentLogoFor(clientName)
}

fun auditCaller(identity: PrivacyExternalAgentIdentity): AuditCaller =
    AuditCaller(identity.clientName, identity.deviceKind?.takeIf { it.isNotBlank() })

fun auditCaller(entry: AuditTimelineEntry): AuditCaller = when (entry) {
    is AuditTimelineEntry.Answer -> auditCaller(entry.exchange.externalAgent)
    is AuditTimelineEntry.Direct -> AuditCaller(entry.session.clientName, null)
    is AuditTimelineEntry.Review -> auditCaller(entry.approval.integration)
    is AuditTimelineEntry.Activity -> auditCaller(entry.item.connection.externalAgent)
}

/* ── The screen's model ──────────────────────────────────────────────────── */

/** One ledger as the screen reads it: its rows, its paging, and whether its first read settled. */
data class AuditLedger(
    val source: AuditSource,
    val stream: AuditTimelineStream,
    val loaded: Boolean,
    val error: Throwable?,
    val loadingMore: Boolean = false,
    val loadMoreError: Throwable? = null,
    val stalled: Boolean = false,
    /** Direct only: its listing is full, so it cannot see past its oldest session. */
    val capped: Boolean = false,
)

/** What a ledger is called in "Could not load …". */
fun auditSourceLabel(source: AuditSource): String = when (source) {
    AuditSource.ANSWER -> "answers"
    AuditSource.DIRECT -> "Direct reads"
    AuditSource.REVIEWS -> "watch reviews"
    AuditSource.WATCHES -> "watch activity"
}

/** Everything the Audit pane draws, from the two view models' states and the reader's choices. */
data class AuditTimelineView(
    val options: List<AuditKind>,
    val kind: AuditKind,
    val ledgers: List<AuditLedger>,
    val window: AuditTimelineWindow,
    val feed: List<AuditTimelineEntry>,
    val agents: Map<String, AuditCaller>,
    val pinnedAnswers: List<PrivacyExchangePresentation>,
    val pinnedWatches: List<PrivacySubscriptionApprovalSummary>,
    /** Watches whose agent asked to change their instructions, pinned beside [pinnedWatches]. */
    val pinnedInstructionChanges: List<WatchRecordDto> = emptyList(),
    /** Outcome counts over the Answers kind's rows before the outcome filter. */
    val outcomeCounts: Map<PrivacyFeedFilter, Int>,
) {
    val loaded: Boolean get() = ledgers.all { it.loaded }
    val errors: List<AuditLedger> get() = ledgers.filter { it.error != null }
    private val older: List<AuditLedger> get() = ledgers.filter { it.source in window.next }
    val loadingOlder: Boolean get() = older.any { it.loadingMore }
    val olderError: Throwable? get() = older.firstNotNullOfOrNull { it.loadMoreError }
    val stalled: Boolean get() = ledgers.any { it.stalled }
    val cappedDirect: Boolean get() = ledgers.any { it.capped }
}

fun auditTimelineView(
    state: PrivacyUiState,
    direct: DirectAuditUiState,
    kind: AuditKind,
    agent: String?,
    outcome: PrivacyFeedFilter,
): AuditTimelineView {
    val reviewsOn = state.watchesEnabled && !state.subscriptionApprovalsUnavailable
    val activityOn = state.watchesEnabled && !state.watchActivityUnavailable
    val scope = state.auditWatch
    val options = auditKindOptions(
        directAvailable = scope == null && !direct.unavailable,
        watchesAvailable = reviewsOn || activityOn,
    )
    val effective = auditEffectiveKind(kind, options)
    val wanted = auditKindSources(effective)
    val capped = direct.sessions.size >= DIRECT_AUDIT_SESSION_LIMIT
    val all = buildList {
        add(
            AuditLedger(
                source = AuditSource.ANSWER,
                stream = AuditTimelineStream(
                    AuditSource.ANSWER,
                    state.exchanges.map { AuditTimelineEntry.Answer(it) },
                    hasMore = state.exchangesPaging.canLoadMore,
                    partial = state.exchangesPaging.countIsPartial,
                ),
                loaded = !state.loading,
                error = state.exchangesPaging.refreshError,
                loadingMore = state.exchangesPaging.isLoadingMore,
                loadMoreError = state.exchangesPaging.paginationError,
                stalled = state.exchangesPaging.stoppedBeforeEnd,
            ),
        )
        if (scope == null && !direct.unavailable) {
            add(
                AuditLedger(
                    source = AuditSource.DIRECT,
                    stream = AuditTimelineStream(
                        AuditSource.DIRECT,
                        direct.sessions.map { AuditTimelineEntry.Direct(it) },
                        hasMore = false,
                        partial = capped,
                    ),
                    loaded = !direct.loading || direct.sessions.isNotEmpty(),
                    error = direct.error,
                    capped = capped,
                ),
            )
        }
        if (reviewsOn) {
            add(
                AuditLedger(
                    source = AuditSource.REVIEWS,
                    stream = AuditTimelineStream(
                        AuditSource.REVIEWS,
                        state.subscriptionApprovals.map { AuditTimelineEntry.Review(it) },
                        hasMore = state.subscriptionApprovalsPaging.canLoadMore,
                        partial = state.subscriptionApprovalsPaging.countIsPartial,
                    ),
                    loaded = state.subscriptionApprovalsLoaded,
                    error = state.subscriptionApprovalsPaging.refreshError,
                    loadingMore = state.subscriptionApprovalsPaging.isLoadingMore,
                    loadMoreError = state.subscriptionApprovalsPaging.paginationError,
                    stalled = state.subscriptionApprovalsPaging.stoppedBeforeEnd,
                ),
            )
        }
        if (activityOn) {
            add(
                AuditLedger(
                    source = AuditSource.WATCHES,
                    stream = AuditTimelineStream(
                        AuditSource.WATCHES,
                        state.watchActivity.map { AuditTimelineEntry.Activity(it) },
                        hasMore = state.watchActivityPaging.canLoadMore,
                        partial = state.watchActivityPaging.countIsPartial,
                    ),
                    loaded = state.watchActivityLoaded,
                    error = state.watchActivityPaging.refreshError,
                    loadingMore = state.watchActivityPaging.isLoadingMore,
                    loadMoreError = state.watchActivityPaging.paginationError,
                    stalled = state.watchActivityPaging.stoppedBeforeEnd,
                ),
            )
        }
    }
    val ledgers = all.filter { it.source in wanted }
    val window = auditTimelineWindow(ledgers.map { it.stream })
    // Apply the scope after merging the paging boundaries. Older gateways ignore watchId and
    // reviews and answers still page across all watches. Never show an unrelated row.
    val entries = if (scope == null) window.entries else window.entries.filter(scope::includes)
    val pinnedAnswers = state.pendingReviews.filter {
        scope == null || scope.matches(it.watchFiring?.watchId, it.watchFiring?.subscriptionId)
    }
    val pinned = pinnedAnswers.mapTo(hashSetOf()) { it.taskId }
    val filter = AuditTimelineFilter(kind = effective, agent = agent, outcome = outcome, pinnedTaskIds = pinned)
    val feed = auditTimelineFeed(entries, filter)
    val unfiltered = auditTimelineFeed(entries, filter.copy(outcome = PrivacyFeedFilter.ALL))
    return AuditTimelineView(
        options = options,
        kind = effective,
        ledgers = ledgers,
        window = window,
        feed = feed,
        agents = auditTimelineAgents(all.flatMap { it.stream.entries }.filter { scope == null || scope.includes(it) }),
        pinnedAnswers = pinnedAnswers,
        pinnedWatches = if (reviewsOn) state.pendingWatchRequests.filter {
            scope == null || scope.matches(it.watchId, it.subscriptionId)
        } else emptyList(),
        pinnedInstructionChanges = if (state.watchesEnabled) state.instructionChanges.filter {
            scope == null || scope.id == it.id
        } else emptyList(),
        outcomeCounts = privacyFeedFilterCounts(
            unfiltered.mapNotNull { (it as? AuditTimelineEntry.Answer)?.exchange },
        ),
    )
}
