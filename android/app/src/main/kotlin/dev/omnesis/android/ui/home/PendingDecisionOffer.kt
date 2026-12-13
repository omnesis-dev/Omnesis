// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary

/**
 * A decision waiting for the owner that the app opens on its own while it is in front: a held
 * answer, a watch request, or a change an agent asked for to a watch's instructions. Each is
 * offered once per foreground, under the same rules, one at a time.
 */
sealed interface PendingDecisionOffer {
    /** What the presentation remembers it by; distinct across kinds. */
    val key: String

    data class Answer(val approvalId: String) : PendingDecisionOffer {
        override val key: String get() = answerKey(approvalId)
    }

    data class WatchRequest(val approvalId: String) : PendingDecisionOffer {
        override val key: String get() = watchRequestKey(approvalId)
    }

    /** Opens the watch, whose page leads with the change. */
    data class InstructionChange(val watchId: String) : PendingDecisionOffer {
        override val key: String get() = watchKey(watchId)
    }

    companion object {
        fun answerKey(approvalId: String): String = "answer:$approvalId"
        fun watchRequestKey(approvalId: String): String = "watch-request:$approvalId"
        fun watchKey(watchId: String): String = "watch:$watchId"

        /** A compiling request's page, which hands over to its own decision when it settles. */
        fun compilingKey(watchId: String): String = "compiling:$watchId"

        /** The held answer a key names, or null for any other kind. */
        fun answerId(key: String?): String? = key?.takeIf { it.startsWith("answer:") }?.removePrefix("answer:")
    }
}

/**
 * Everything waiting, in the order it is offered: held answers as the gateway lists them, then
 * watch requests oldest first — the first asked is the first an agent is waiting on — then
 * instruction changes.
 */
internal fun pendingDecisionQueue(
    answers: List<String>,
    watchRequests: List<PrivacySubscriptionApprovalSummary> = emptyList(),
    instructionChanges: List<String> = emptyList(),
): List<PendingDecisionOffer> =
    answers.map(PendingDecisionOffer::Answer) +
        watchRequests.filter { it.status == "pending" && it.id.isNotBlank() }
            .sortedBy { it.createdAt }
            .map { PendingDecisionOffer.WatchRequest(it.id) } +
        instructionChanges.map(PendingDecisionOffer::InstructionChange)

/** The first decision in [queue] not yet presented in this foreground. */
internal fun PendingApprovalPresentation.nextOffer(queue: List<PendingDecisionOffer>): PendingDecisionOffer? {
    val key = nextUnpresented(queue.map { it.key }) ?: return null
    return queue.first { it.key == key }
}

/** The route of a held answer's decision screen. */
internal const val ANSWER_APPROVAL_ROUTE = "privacy/approvals/{approvalId}"

/** The route of a watch request's decision screen. */
internal const val WATCH_REQUEST_ROUTE = "privacy/subscription-approvals/{subscriptionApprovalId}"

/**
 * The route of one watch, which leads with a change to its instructions when one waits. [WATCH_OFFER_ARGUMENT]
 * is "true" when the app opened it on its own to offer that change.
 */
internal const val WATCH_DETAIL_ROUTE = "watches/{watchId}?firingKey={firingKey}&offer={offer}"

/** The watch route's argument saying the page was opened to offer a change to its instructions. */
internal const val WATCH_OFFER_ARGUMENT = "offer"

/** The route that opens a watch, at a firing when one is named, or to offer its instruction change. */
internal fun watchDetailPath(watchId: String, firingKey: String? = null, offer: Boolean = false, encode: (String) -> String): String {
    val query = listOfNotNull(
        firingKey?.let { "firingKey=${encode(it)}" },
        "$WATCH_OFFER_ARGUMENT=true".takeIf { offer },
    )
    return "watches/${encode(watchId)}" + if (query.isEmpty()) "" else query.joinToString("&", prefix = "?")
}

/** The route of a connected app's request while it compiles. */
internal const val WATCH_COMPILING_ROUTE = "watches/compiling/{watchId}"

/**
 * The key of the decision a screen shows, or null for any other screen. While one is in front no
 * other decision opens on top of it, and leaving it offers the next. A compiling request's page
 * counts, since it opens its own decision when it settles. A watch's page counts only when the app
 * opened it to offer a change to its instructions; otherwise reading a watch is not deciding one.
 */
internal fun decisionScreenKey(route: String?, argument: (String) -> String?): String? = when (route) {
    ANSWER_APPROVAL_ROUTE -> argument("approvalId")?.let(PendingDecisionOffer::answerKey)
    WATCH_REQUEST_ROUTE -> argument("subscriptionApprovalId")?.let(PendingDecisionOffer::watchRequestKey)
    WATCH_COMPILING_ROUTE -> argument("watchId")?.let(PendingDecisionOffer::compilingKey)
    WATCH_DETAIL_ROUTE ->
        argument("watchId")?.takeIf { argument(WATCH_OFFER_ARGUMENT) == "true" }?.let(PendingDecisionOffer::watchKey)
    else -> null
}

/** How opening one decision screen relates to the screen in front. */
internal enum class DecisionNavigation {
    /** That decision is already in front. */
    STAY,

    /**
     * Another decision of the same kind is in front. It is replaced rather than reused: a screen
     * reads its decision once, so reusing it would keep showing the first one.
     */
    REPLACE,

    /** Anything else: the decision opens on top. */
    PUSH,
}

/** The first status probe distinguishes an unknown Lab setting at launch from Watches being off. */
internal suspend fun awaitWatchLaunch(enabled: () -> Boolean, awaitProbe: suspend () -> Unit): Boolean {
    if (!enabled()) kotlinx.coroutines.withTimeoutOrNull(10_000L) { awaitProbe() }
    return enabled()
}

internal fun decisionNavigation(
    currentRoute: String?,
    currentId: String?,
    targetRoute: String,
    targetId: String,
    currentFiring: String? = null,
    targetFiring: String? = null,
    offeringChange: Boolean = false,
    targetOffersChange: Boolean = false,
): DecisionNavigation = when {
    currentRoute != targetRoute -> DecisionNavigation.PUSH
    // A notification that names only the watch can be a new task on an already open page.
    // Reopen at the decision even if the reader scrolled down or missed the live update.
    targetRoute == WATCH_DETAIL_ROUTE && targetFiring == null && !targetOffersChange -> DecisionNavigation.REPLACE
    // The watch detail reads its focus from the back stack entry once. A later firing of the
    // same watch, or a request to review its instructions, needs a fresh entry too.
    currentId == targetId && currentFiring == targetFiring && offeringChange == targetOffersChange -> DecisionNavigation.STAY
    else -> DecisionNavigation.REPLACE
}
