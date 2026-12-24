// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.SubscriptionFiringDetail
import dev.omnesis.android.transport.dto.WatchDeliveryReceipt
import dev.omnesis.android.transport.dto.WatchFiringDeliveryDto
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringItem
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchRoute
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.classifyGatewayError
import dev.omnesis.android.ui.privacy.externalAgentNarrativeName

/**
 * What is known of one firing, from the three records that hold a part of it: the runtime's
 * ledger, the watch's page, and the firing's own record once it is read.
 */
internal class WatchFiringFacts(
    private val row: WatchFiringRow,
    private val page: WatchPage?,
    private val detail: SubscriptionFiringDetail?,
) {
    val documents: List<WatchFiringDocumentDto> =
        row.caught?.documents?.takeIf { it.isNotEmpty() } ?: detail?.documents.orEmpty()

    val items: List<WatchFiringItem> = row.caught?.items?.takeIf { it.isNotEmpty() } ?: detail?.items.orEmpty()

    /** Each item once: an item's id is unique within its document only. */
    val shownItems: List<WatchFiringItem> = items.distinctBy { it.docId to it.id }

    /** The documents no shown item already opens. */
    val shownDocuments: List<WatchFiringDocumentDto> =
        documents.filterNot { document -> shownItems.any { it.docId == document.id } }

    val app: String? = detail?.connection?.externalAgent?.let(::externalAgentNarrativeName)
        ?: watchAppName(page?.externalAgent, page?.disclosure)

    val firingId: String? = detail?.id?.ifBlank { null } ?: row.sent?.id

    /**
     * In order of authority: the connected app's delivery on the firing itself, the watch's list
     * of its latest firings, the wake outbox, then what the runtime's ledger noted.
     */
    val receipt: WatchDeliveryReceipt? = detail?.connection?.receipt
        ?: page?.delivery?.firings?.firstOrNull { firingId != null && it.firingId == firingId }
        ?: detail?.outbox?.receipt
        ?: row.caught?.delivery?.received

    val route: WatchRoute? = detail?.connection?.let { connection ->
        connection.route?.let { WatchRoute(it, open = connection.streamOpen) }
    } ?: page?.delivery?.route
}

/**
 * One firing in full: what happened, where it went, and what the agent asked Omnesis about it. A
 * firing nothing was sent for shows what the watch's own ledger holds.
 */
@Composable
internal fun WatchFiringContent(
    row: WatchFiringRow,
    page: WatchPage?,
    ui: WatchFiringUi,
    onOpenDocument: (documentId: String, itemId: String?) -> Unit = { _, _ -> },
    onOpenExchange: (conversationId: String, taskId: String) -> Unit = { _, _ -> },
    onRetry: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    val facts = WatchFiringFacts(row, page, ui.detail)
    Column(
        modifier.fillMaxSize().background(c.bgPrimary).verticalScroll(rememberScrollState()).padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Text(
            page?.let { it.request ?: it.label ?: it.name }.orEmpty(),
            style = MaterialTheme.typography.titleMedium,
            color = c.textPrimary,
        )
        if (row.at > 0) Note(stringResource(R.string.watch_fired, TimeFormat.dateTime(row.at)))
        if (row.caught?.forced == true) WatchIndicator(stringResource(R.string.watch_test_firing))
        WhatHappened(row, facts, ui.loading, onOpenDocument)
        WhereItWent(row, page, facts, ui, onRetry)
        ui.detail?.let { WhatTheAgentDid(it.answerTasks, facts.app ?: stringResource(R.string.watch_the_agent), onOpenExchange) }
        Technical(row, facts, ui.detail)
    }
}

@Composable
private fun WhatHappened(
    row: WatchFiringRow,
    facts: WatchFiringFacts,
    loading: Boolean,
    onOpenDocument: (String, String?) -> Unit,
) {
    SectionHeading(stringResource(R.string.watch_what_happened).uppercase())
    val sentence = LocalContext.current.resources.watchFiringSentence(facts.documents, facts.items)
    when {
        sentence != null -> {
            Text(sentence, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textPrimary)
            facts.shownItems.forEach { item ->
                FiringItemRow(item, facts.documents.firstOrNull { it.id == item.docId }) { onOpenDocument(item.docId, item.id) }
            }
            facts.shownDocuments.forEach { document -> FiringDocumentRow(document) { onOpenDocument(document.id, null) } }
        }
        row.caught?.forced == true -> Note(stringResource(R.string.watch_fired_by_hand))
        !loading -> Note(stringResource(R.string.watch_nothing_behind))
    }
}

@Composable
private fun FiringItemRow(item: WatchFiringItem, document: WatchFiringDocumentDto?, onClick: () -> Unit) {
    val c = OmTheme.colors
    Column(
        Modifier.fillMaxWidth().background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
            .clickable(onClick = onClick).padding(OmSpacing.md).testTag("watch-firing-item"),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            Note(item.author?.let { stringResource(R.string.watch_from, it) }.orEmpty(), Modifier.weight(1f))
            item.at?.let { Note(TimeFormat.dateTime(it)) }
        }
        item.excerpt?.let {
            Text(
                it, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary,
                maxLines = 4, overflow = TextOverflow.Ellipsis,
            )
        }
        (item.title ?: document?.title)?.takeIf { it.isNotBlank() }?.let { Note(it) }
    }
}

@Composable
private fun FiringDocumentRow(document: WatchFiringDocumentDto, onClick: () -> Unit) {
    val c = OmTheme.colors
    Row(
        Modifier.fillMaxWidth().background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
            .clickable(onClick = onClick).heightIn(min = 48.dp).padding(horizontal = OmSpacing.md)
            .testTag("watch-firing-document"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            document.title.ifBlank { stringResource(R.string.watch_untitled) },
            style = MaterialTheme.typography.bodyMedium, color = c.accent, maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun WhereItWent(row: WatchFiringRow, page: WatchPage?, facts: WatchFiringFacts, ui: WatchFiringUi, onRetry: () -> Unit) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    SectionHeading(stringResource(R.string.watch_where_it_went).uppercase())
    val receipt = facts.receipt
    when {
        ui.loading -> LoadingRows(style = LoadingStyle.Detail)
        receipt != null -> {
            val outcome = resources.watchFiringOutcome(
                receipt,
                facts.route,
                ui.detail?.connection?.lastConnectedAt ?: page?.delivery?.lastConnectedAt,
                facts.app,
            )
            Text(
                outcome.label,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                color = outcome.tone.tint(),
            )
            outcome.detail?.let { Note(it) }
        }
        row.caught?.delivery != null -> LedgerDelivery(row.caught.delivery ?: return)
        page != null && page.disclosure == null && row.caught != null -> Note(stringResource(R.string.watch_recorded_only))
        else -> Note(stringResource(R.string.watch_not_recorded_where))
    }
    ui.detail?.outbox?.lastError?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.danger) }
    ui.error?.let {
        Text(classifyGatewayError(it), style = MaterialTheme.typography.bodySmall, color = c.warning)
        TextButton(onClick = onRetry, modifier = Modifier.offset(x = -OmSpacing.md)) {
            Text(stringResource(R.string.watch_try_again))
        }
    }
}

/**
 * What the runtime's own ledger says of a delivery that is not a connected app's. It fired and
 * nobody was told is said in full, because it looks the same as a watch that never fired.
 */
@Composable
private fun LedgerDelivery(delivery: WatchFiringDeliveryDto) {
    if (delivery.delivered > 0) {
        Note(stringResource(if (delivery.kind == "agent-wake") R.string.watch_woke_agent else R.string.watch_notified_you))
    } else {
        Text(
            delivery.error?.let { stringResource(R.string.watch_not_delivered_why, it) }
                ?: stringResource(R.string.watch_not_delivered),
            style = MaterialTheme.typography.bodySmall,
            color = OmTheme.colors.danger,
        )
    }
}

@Composable
private fun WhatTheAgentDid(
    tasks: List<SubscriptionFiringDetail.AnswerTask>,
    agent: String,
    onOpenExchange: (String, String) -> Unit,
) {
    val c = OmTheme.colors
    SectionHeading(stringResource(R.string.watch_agent_did, agent).uppercase())
    if (tasks.isEmpty()) Note(stringResource(R.string.watch_agent_did_nothing, agent))
    tasks.forEach { task ->
        val conversation = task.conversationId
        Column(
            Modifier.fillMaxWidth().background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
                .clickable(enabled = conversation != null) { conversation?.let { onOpenExchange(it, task.taskId) } }
                .padding(OmSpacing.md).testTag("watch-firing-question"),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
        ) {
            Text(
                task.question?.let { stringResource(R.string.watch_agent_asked, agent, it.trim()) }
                    ?: stringResource(R.string.watch_outcome_asked, agent),
                style = MaterialTheme.typography.bodyMedium,
                color = c.textPrimary,
            )
            task.createdAt?.let { Note(TimeFormat.dateTime(it)) }
        }
    }
}

@Composable
private fun Technical(row: WatchFiringRow, facts: WatchFiringFacts, detail: SubscriptionFiringDetail?) {
    var open by rememberSaveable { mutableStateOf(false) }
    TextButton(onClick = { open = !open }, modifier = Modifier.offset(x = -OmSpacing.md)) {
        Text(stringResource(R.string.watch_technical))
    }
    if (!open) return
    listOf(
        R.string.watch_firing to facts.firingId,
        R.string.watch_fact_record to (detail?.subscriptionId ?: row.sent?.subscriptionId),
        R.string.watch_fact_event to (row.caught?.seq ?: detail?.seq)?.toString(),
        R.string.watch_fact_route to detail?.connection?.route,
        R.string.watch_fact_state to facts.receipt?.state,
        R.string.watch_fact_outbox to detail?.outbox?.let { listOfNotNull(it.status, it.attempts).joinToString(" · ") },
        R.string.watch_fact_run to detail?.outbox?.localRunId,
    ).forEach { (label, value) ->
        if (!value.isNullOrBlank()) {
            Column {
                Note(stringResource(label))
                SelectionContainer { Text(value, style = monospace(), color = OmTheme.colors.textPrimary) }
            }
        }
    }
}

@Composable
private fun Note(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
}
