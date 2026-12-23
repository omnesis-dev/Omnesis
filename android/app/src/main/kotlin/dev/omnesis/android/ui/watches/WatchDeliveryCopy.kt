// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.res.Resources
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.WatchAgentActivity
import dev.omnesis.android.transport.dto.WatchApprovalRecord
import dev.omnesis.android.transport.dto.WatchAskConnection
import dev.omnesis.android.transport.dto.WatchCompileRecord
import dev.omnesis.android.transport.dto.WatchDeliveryReceipt
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringEstimate
import dev.omnesis.android.transport.dto.WatchFiringItem
import dev.omnesis.android.transport.dto.WatchHook
import dev.omnesis.android.transport.dto.WatchHookTest
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchRestampReport
import dev.omnesis.android.transport.dto.WatchRoute
import dev.omnesis.android.transport.dto.WatchRouteTest
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.privacy.externalAgentNarrativeName
import dev.omnesis.android.ui.privacy.watchActivityDisplay
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/*
 * Where a watch's firings go and what became of each, in the words the portal uses. The gateway
 * tracks a connected app's firings through three states: the app received it, an agent asked
 * Omnesis about it, or the gateway stopped trying. A push stream with no session connected and an
 * app that checks for firings itself both leave a firing waiting, and the route tells them apart.
 */

internal enum class WatchCopyTone { GOOD, ATTENTION, BAD, NEUTRAL }

internal data class WatchDeliveryLine(val label: String, val tone: WatchCopyTone, val detail: String? = null)

private val TIME_OF_DAY = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)

internal fun watchTimeOfDay(epochMillis: Long): String =
    TIME_OF_DAY.format(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()))

/** The connected app a watch belongs to; null for the owner's own watch. */
internal fun watchAppName(agent: PrivacyExternalAgentIdentity?, disclosure: WatchDisclosureDto?): String? =
    agent?.let(::externalAgentNarrativeName) ?: disclosure?.integrationName

/** One sentence naming where a watch's firings go. */
internal fun Resources.watchRouteText(route: WatchRoute?): String {
    val host = route?.host.orEmpty()
    fun either(suspended: Int, otherwise: Int, name: String) =
        getString(if (route?.suspended == true) suspended else otherwise, name)
    return when (route?.kind) {
        "watch_hook" -> either(
            R.string.watch_route_hook_suspended,
            R.string.watch_route_hook,
            if (route.format == "claude_task") {
                getString(R.string.watch_route_claude_task)
            } else {
                getString(R.string.watch_route_own_webhook, host)
            },
        )
        "webhook" -> either(R.string.watch_route_webhook_suspended, R.string.watch_route_webhook, host)
        "hook" -> either(R.string.watch_route_connection_hook_suspended, R.string.watch_route_connection_hook, host)
        "stream" -> getString(if (route.open) R.string.watch_route_stream_open else R.string.watch_route_stream_closed)
        "poll" -> getString(R.string.watch_route_poll)
        else -> getString(R.string.watch_route_none)
    }
}

/** The route in a few words, for the top of the watch's page. */
internal fun Resources.watchRouteSummary(route: WatchRoute?, app: String?): WatchDeliveryLine {
    val name = app ?: getString(R.string.watch_the_app)
    if (route?.suspended == true) {
        return WatchDeliveryLine(getString(R.string.watch_route_summary_suspended), WatchCopyTone.ATTENTION)
    }
    return when (route?.kind) {
        "stream" -> if (route.open) {
            WatchDeliveryLine(getString(R.string.watch_route_summary_connected, name), WatchCopyTone.GOOD)
        } else {
            WatchDeliveryLine(getString(R.string.watch_waiting_for_app, name), WatchCopyTone.ATTENTION)
        }
        "poll" -> WatchDeliveryLine(getString(R.string.watch_route_summary_checks, name), WatchCopyTone.GOOD)
        "watch_hook", "webhook", "hook" -> WatchDeliveryLine(
            route.host?.let { getString(R.string.watch_route_summary_host, it) }
                ?: getString(R.string.watch_route_summary_configured),
            WatchCopyTone.NEUTRAL,
        )
        else -> WatchDeliveryLine(getString(R.string.watch_route_summary_none), WatchCopyTone.ATTENTION)
    }
}

/**
 * What became of one firing: a short status, its tone, and one sentence saying what it means.
 * [route] is where the firing was going, which tells a firing waiting for a session from one in
 * flight.
 */
internal fun Resources.watchFiringOutcome(
    receipt: WatchDeliveryReceipt,
    route: WatchRoute?,
    lastConnectedAt: Long?,
    app: String?,
): WatchDeliveryLine {
    val name = app ?: getString(R.string.watch_the_app)
    fun told(whenTold: Int, otherwise: Int, vararg args: Any) =
        getString(if (receipt.ownerToldAt != null) whenTold else otherwise, *args)
    return when (receipt.state) {
        "sending" -> when {
            route?.kind == "stream" && !route.open -> WatchDeliveryLine(
                getString(R.string.watch_waiting_for_app, name),
                WatchCopyTone.ATTENTION,
                lastConnectedAt?.let { getString(R.string.watch_outcome_no_session_since, watchTimeOfDay(it), name) }
                    ?: getString(R.string.watch_outcome_no_session, name),
            )
            route?.kind == "poll" -> WatchDeliveryLine(
                getString(R.string.watch_outcome_waiting_check, name),
                WatchCopyTone.NEUTRAL,
                getString(R.string.watch_outcome_waiting_check_detail, name),
            )
            else -> WatchDeliveryLine(
                getString(R.string.watch_outcome_sending, name),
                WatchCopyTone.NEUTRAL,
                getString(R.string.watch_outcome_sending_detail),
            )
        }
        "delivered" -> WatchDeliveryLine(
            receipt.deliveredAt?.let { getString(R.string.watch_outcome_received_at, name, watchTimeOfDay(it)) }
                ?: getString(R.string.watch_outcome_received, name),
            WatchCopyTone.GOOD,
            told(R.string.watch_outcome_not_asked_told, R.string.watch_outcome_not_asked, name),
        )
        "handled" -> WatchDeliveryLine(
            receipt.handledAt?.let { getString(R.string.watch_outcome_asked_at, name, watchTimeOfDay(it)) }
                ?: getString(R.string.watch_outcome_asked, name),
            WatchCopyTone.GOOD,
            receipt.deliveredAt?.let { getString(R.string.watch_outcome_asked_received, name, watchTimeOfDay(it)) },
        )
        "gave_up" -> WatchDeliveryLine(
            receipt.gaveUpAt?.let { getString(R.string.watch_outcome_gave_up_at, watchTimeOfDay(it)) }
                ?: getString(R.string.watch_outcome_gave_up),
            WatchCopyTone.BAD,
            told(R.string.watch_outcome_gave_up_told, R.string.watch_outcome_gave_up_detail),
        )
        "no_route" -> WatchDeliveryLine(
            getString(R.string.watch_outcome_nowhere),
            WatchCopyTone.BAD,
            told(R.string.watch_outcome_nowhere_told, R.string.watch_outcome_nowhere_detail),
        )
        "untracked" -> WatchDeliveryLine(
            getString(R.string.watch_outcome_untracked),
            WatchCopyTone.NEUTRAL,
            getString(R.string.watch_outcome_untracked_detail),
        )
        else -> WatchDeliveryLine(
            getString(R.string.watch_outcome_unknown),
            WatchCopyTone.NEUTRAL,
            getString(R.string.watch_outcome_unknown_detail),
        )
    }
}

/** What a route test came back with, as one line. */
internal fun Resources.watchRouteTestLine(test: WatchRouteTest): WatchDeliveryLine {
    if (test.route?.testable != true || test.results.isEmpty()) {
        return WatchDeliveryLine(getString(R.string.watch_test_nothing_sent), WatchCopyTone.BAD)
    }
    val refused = test.results.filterNot { it.delivered }
    if (refused.isNotEmpty()) {
        return WatchDeliveryLine(
            refused.joinToString(" · ") { result ->
                getString(R.string.watch_test_refused, result.host, result.failure?.let { ": $it" }.orEmpty())
            },
            WatchCopyTone.BAD,
        )
    }
    val only = test.results.singleOrNull()
        ?: return WatchDeliveryLine(getString(R.string.watch_test_all_accepted, test.results.size), WatchCopyTone.GOOD)
    return WatchDeliveryLine(
        getString(
            if (test.route?.kind == "hook") R.string.watch_test_hook_accepted else R.string.watch_test_webhook_accepted,
            only.host,
        ),
        WatchCopyTone.GOOD,
    )
}

/** What a test through the watch's own hook came back with, as one line. */
internal fun Resources.watchHookTestLine(test: WatchHookTest, hook: WatchHook): WatchDeliveryLine {
    val name = if (hook.format == "claude_task") {
        getString(R.string.watch_hook_name_task, hook.triggerId.orEmpty())
    } else {
        getString(R.string.watch_hook_name_webhook, hook.host.orEmpty())
    }
    if (test.delivered) return WatchDeliveryLine(getString(R.string.watch_hook_test_accepted, name), WatchCopyTone.GOOD)
    val why = test.failure
        ?: test.status?.let { getString(R.string.watch_hook_test_http, it.toString()) }
        ?: getString(R.string.watch_hook_test_unreachable)
    return WatchDeliveryLine(getString(R.string.watch_hook_test_refused, name, why), WatchCopyTone.BAD)
}

/** How often a watch is expected to fire. Null when the gateway sent no estimate. */
internal fun Resources.watchFiringEstimateText(estimate: WatchFiringEstimate?): String? {
    if (estimate == null) return null
    val perDay = estimate.perDay ?: return getString(R.string.watch_estimate_unknown)
    if (perDay < 0.05) return getString(R.string.watch_estimate_rarely)
    val rate = NumberFormat.getNumberInstance(configuration.locales[0]).apply { maximumFractionDigits = 1 }.format(perDay)
    return listOfNotNull(
        getString(
            if (estimate.basis == "nominations") R.string.watch_estimate_up_to else R.string.watch_estimate_about,
            rate,
        ),
        getString(R.string.watch_estimate_rough).takeIf { estimate.incomplete },
        getString(R.string.watch_estimate_short).takeIf { estimate.shortWindow },
    ).joinToString(" ")
}

/* ── The watch itself ─────────────────────────────────────────────────────── */

/**
 * Whether Omnesis stopped the watch because what it reads changed. An older gateway names no
 * cause, and says so in the note instead.
 */
internal fun watchDrifted(status: String, stoppedCause: String?, note: String?): Boolean = when {
    status != "paused" -> false
    stoppedCause != null -> stoppedCause == "drifted"
    else -> note?.startsWith("the ontology it reads has changed:") == true || note?.startsWith("no longer validates:") == true
}

/**
 * Whether the owner may pause or resume this watch: it runs, or it is held by the owner or the
 * agent rather than by Omnesis.
 */
internal fun watchOwnerPausable(page: WatchPage): Boolean = when {
    page.disclosure?.status == WATCH_PENDING_APPROVAL -> false
    page.status == "active" -> true
    else -> page.status == "paused" && page.stoppedCause == null && !watchDrifted(page.status, null, page.note)
}

/** Who paused a paused watch, when the gateway says. */
internal fun Resources.watchPausedByLabel(page: WatchPage): String? = when {
    page.status != "paused" -> null
    page.pausedBy == "owner" -> getString(R.string.watch_paused_by_you)
    page.pausedBy == "agent" -> getString(R.string.watch_paused_by, watchAgentName(page))
    else -> null
}

private fun Resources.watchAgentName(page: WatchPage): String =
    watchAppName(page.externalAgent, page.disclosure) ?: getString(R.string.watch_the_agent)

/** Only a record that already ended can be deleted. */
internal fun canPurgePrivacySubscription(status: String?): Boolean = status == "revoked" || status == "expired"

/** One line of a watch's story: asked for, decided, changed. [at] is null for an undated one. */
internal data class WatchDecisionEntry(val id: String, val sentence: String, val at: Long?)

/**
 * How the watch came to be and every decision since, oldest first. An agent's own create call
 * repeats its approval request, so it is left out when the approval record tells the same story.
 */
internal fun Resources.watchDecisionEntries(page: WatchPage, activity: List<WatchAgentActivity>): List<WatchDecisionEntry> {
    val approval = page.approval
    val start = if (approval == null) {
        listOf(WatchDecisionEntry("own", getString(R.string.watch_history_added), page.addedAt))
    } else {
        listOfNotNull(
            WatchDecisionEntry("asked", getString(R.string.watch_history_asked, watchAgentName(page)), approval.createdAt),
            watchApprovalSentence(approval)?.let { WatchDecisionEntry("resolved", it, approval.resolvedAt) },
        )
    }
    val since = activity
        .filter { isWatchDecision(it, page.id) && !(approval != null && it.method == "create_watch") }
        .map { WatchDecisionEntry("${it.kind}:${it.id}", watchActivityDisplay(it).sentence, it.at) }
    // Undated entries keep their place after the dated ones.
    return (start + since).sortedBy { it.at ?: Long.MAX_VALUE }
}

private fun Resources.watchApprovalSentence(approval: WatchApprovalRecord): String? = when (approval.status) {
    "approved" -> getString(
        when (approval.resolvedBy) {
            "policy" -> R.string.watch_history_policy_approved
            "hook" -> R.string.watch_history_hook_approved
            else -> R.string.watch_history_you_approved
        },
    )
    "denied" -> getString(R.string.watch_history_denied)
    "expired" -> getString(R.string.watch_history_expired)
    else -> null
}

/** An older gateway answers for every watch, so the rows of others are left out here. */
private fun isWatchDecision(item: WatchAgentActivity, watchId: String): Boolean {
    if ((item.watchId ?: item.subject?.watchId ?: item.watch?.watchId) != watchId) return false
    return when (item.kind) {
        "decision" -> true
        "call" -> item.method == "create_watch" ||
            (item.method == "update_watch" && item.subject?.instructionsChange != null)
        else -> false
    }
}

/** What made a watch fire, in one sentence; null for a firing nothing in the corpus is behind. */
internal fun Resources.watchFiringSentence(
    documents: List<WatchFiringDocumentDto>,
    items: List<WatchFiringItem>,
): String? = when {
    items.size > 1 -> getString(R.string.watch_matched_items, items.size)
    items.size == 1 -> (items[0].title ?: documents.firstOrNull { it.id == items[0].docId }?.title)
        ?.takeIf { it.isNotBlank() }
        ?.let { getString(R.string.watch_matched_item_in, it) }
        ?: getString(R.string.watch_matched_item)
    documents.size > 1 -> getString(R.string.watch_matched_documents, documents.size)
    documents.size == 1 -> documents[0].title.takeIf { it.isNotBlank() }
        ?.let { getString(R.string.watch_matched_named, it) }
        ?: getString(R.string.watch_matched_document)
    else -> null
}

/** What re-stamping every stopped watch did, in one line. */
internal fun Resources.watchRestampSummary(report: WatchRestampReport): String = listOfNotNull(
    getString(R.string.watches_restamped, report.restamped, report.resumed),
    getString(R.string.watches_restamp_refused, report.refused).takeIf { report.refused > 0 },
).joinToString(" ")

/** How a compile ended, in a word or two. */
internal fun Resources.watchCompileOutcome(record: WatchCompileRecord): String = getString(
    when (record.status) {
        "completed" -> R.string.watch_compile_done
        "pending" -> R.string.watch_compile_pending
        else -> when (record.failureCode) {
            "refused" -> R.string.watch_compile_could_not
            "timed_out" -> R.string.watch_compile_timed_out
            "withdrawn" -> R.string.watch_compile_withdrawn
            else -> R.string.watch_compile_failed
        }
    },
)

/* ── The watch's own hook ─────────────────────────────────────────────────── */

/** What the hook's status lines say: its state, its last delivery or error. */
internal fun Resources.watchHookFacts(hook: WatchHook): List<String> = buildList {
    if (hook.awaitingOwner) {
        add(getString(R.string.watch_hook_fact_awaiting))
    } else {
        if (hook.suspended) add(getString(R.string.watch_hook_fact_suspended))
        add(
            hook.lastDeliveryAt?.let { getString(R.string.watch_hook_fact_last_delivery, TimeFormat.dateTime(it)) }
                ?: getString(R.string.watch_hook_fact_no_delivery),
        )
    }
    hook.lastError?.let { add(getString(R.string.watch_hook_fact_last_error, it)) }
    if (hook.previousSecretSigning) add(getString(R.string.watch_hook_fact_previous_secret))
}

/** The connection a Claude task asks Omnesis through. */
internal fun Resources.watchAskConnectionName(hook: WatchHook, choices: List<WatchAskConnection>): String =
    if (hook.askGrantId == null) {
        getString(R.string.watch_hook_own_connection)
    } else {
        choices.firstOrNull { it.grantId == hook.askGrantId }?.name ?: getString(R.string.watch_hook_lost_connection)
    }

/** What removing the hook does, as its confirmation says it. */
internal fun Resources.watchHookRemovalText(hook: WatchHook?): String =
    getString(if (hook?.format == "signed") R.string.watch_hook_removal_signed else R.string.watch_hook_removal)
