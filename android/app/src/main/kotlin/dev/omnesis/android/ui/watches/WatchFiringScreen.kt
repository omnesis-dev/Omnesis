// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.SubscriptionFiringDetail
import dev.omnesis.android.transport.dto.WatchDeliveryReceipt
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringItem
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchRoute
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.classifyGatewayError
import dev.omnesis.android.ui.common.countedHeading
import dev.omnesis.android.ui.document.PicturesFor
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
 * One firing in full: what it matched, where it went, and what the agent asked Omnesis about it. A
 * firing nothing was sent for shows what the watch's own ledger holds.
 */
@Composable
internal fun WatchFiringContent(
    row: WatchFiringRow,
    page: WatchPage?,
    ui: WatchFiringUi,
    catalog: SourceCatalog = SourceCatalog(),
    onOpenDocument: (documentId: String, itemId: String?) -> Unit = { _, _ -> },
    onOpenExchange: (conversationId: String, taskId: String) -> Unit = { _, _ -> },
    onRetry: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val facts = WatchFiringFacts(row, page, ui.detail)
    GroupedPage(modifier) {
        FiringHeader(row, facts)
        WhatItMatched(row, facts, ui.loading, catalog, onOpenDocument)
        (page?.request ?: page?.label ?: page?.name)?.takeIf { it.isNotBlank() }?.let { asked ->
            RowGroup(header = stringResource(R.string.watch_title)) {
                row { GroupedContent { Text(asked, style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary) } }
            }
        }
        DeliveryAndActivity(row, page, facts, ui, onOpenExchange, onRetry)
        Technical(row, facts, ui.detail)
    }
}

/** The matched words lead, as they are what the reader came for; without any, the moment it fired does. */
@Composable
private fun FiringHeader(row: WatchFiringRow, facts: WatchFiringFacts) {
    val subject = LocalContext.current.resources.watchFiringSubject(facts.documents, facts.items)
    val fired = if (row.at > 0) stringResource(R.string.watch_fired, TimeFormat.dateTime(row.at)) else null
    PageHeader(subject ?: fired ?: stringResource(R.string.watch_firing)) {
        listOfNotNull(
            if (row.caught?.forced == true) stringResource(R.string.watch_fired_by_hand) else null,
            fired.takeIf { subject != null },
            // A firing carries the time of the thing it is about, which can be months from when Omnesis noticed it.
            row.caught?.let(::firingSubjectDate)?.let { stringResource(R.string.watch_firing_subject_date, it) },
        ).forEach { Text(it, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textSecondary) }
    }
}

@Composable
private fun WhatItMatched(row: WatchFiringRow, facts: WatchFiringFacts, loading: Boolean, catalog: SourceCatalog, onOpenDocument: (String, String?) -> Unit) {
    val heading = stringResource(R.string.watch_what_matched)
    val untitled = stringResource(R.string.watch_untitled)
    val count = facts.shownItems.size + facts.shownDocuments.size
    if (count == 0) {
        if (loading || row.caught?.forced == true) return
        RowGroup(header = heading) {
            row { GroupedContent { Quiet(stringResource(R.string.watch_nothing_behind)) } }
        }
        return
    }
    PicturesFor((facts.shownItems.map { it.docId } + facts.shownDocuments.map { it.id }).toSet()) {
        RowGroup(header = if (count > 1) countedHeading(heading, count) else heading) {
            facts.shownItems.forEach { item ->
                row(leading = WATCH_ICON_SLOT) {
                    FiringItemRow(item, facts.documents.firstOrNull { it.id == item.docId }, showsExcerpt = count > 1, catalog) {
                        onOpenDocument(item.docId, item.id)
                    }
                }
            }
            facts.shownDocuments.forEach { document ->
                row(leading = WATCH_ICON_SLOT) {
                    GroupedRow(
                        title = document.title.ifBlank { untitled },
                        modifier = Modifier.testTag("watch-firing-document"),
                        leading = { WatchDocumentIcon(document.id, document.sourceId, catalog) },
                        opensPage = true,
                        onClick = { onOpenDocument(document.id, null) },
                    )
                }
            }
        }
    }
}

/**
 * One item behind a firing: the document it sits in, who wrote it and when. Its words are said once,
 * so a lone item leaves them to the page's heading.
 */
@Composable
private fun FiringItemRow(
    item: WatchFiringItem,
    document: WatchFiringDocumentDto?,
    showsExcerpt: Boolean,
    catalog: SourceCatalog,
    onClick: () -> Unit,
) {
    val where = (item.title ?: document?.title)?.takeIf { it.isNotBlank() }
    val origin = listOfNotNull(item.author?.let { stringResource(R.string.watch_from, it) }, item.at?.let(TimeFormat::dateTime))
    val excerpt = item.excerpt?.takeIf { showsExcerpt && it.isNotBlank() }
    GroupedRow(
        title = excerpt ?: where ?: stringResource(R.string.watch_matched_item),
        caption = (listOfNotNull(where.takeIf { excerpt != null }) + origin).joinToString(" · ").ifEmpty { null },
        modifier = Modifier.testTag("watch-firing-item"),
        leading = { WatchDocumentIcon(item.docId, document?.sourceId, catalog) },
        opensPage = true,
        onClick = onClick,
    )
}

/** Where the firing went, then what the agent asked Omnesis about it. */
@Composable
private fun DeliveryAndActivity(
    row: WatchFiringRow,
    page: WatchPage?,
    facts: WatchFiringFacts,
    ui: WatchFiringUi,
    onOpenExchange: (String, String) -> Unit,
    onRetry: () -> Unit,
) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val outcome = facts.receipt?.let {
        resources.watchFiringOutcome(it, facts.route, ui.detail?.connection?.lastConnectedAt ?: page?.delivery?.lastConnectedAt, facts.app)
    }
        ?: row.caught?.delivery?.let { resources.watchFiringReach(it) }
        ?: if (page != null && page.disclosure == null && row.caught != null) {
            WatchDeliveryLine(stringResource(R.string.watch_recorded_only), WatchCopyTone.NEUTRAL, stringResource(R.string.watch_recorded_only_detail))
        } else {
            WatchDeliveryLine(stringResource(R.string.watch_not_recorded_where), WatchCopyTone.NEUTRAL)
        }
    val agent = facts.app ?: stringResource(R.string.watch_the_agent)
    val failure = ui.error?.let { classifyGatewayError(it) }
    val again = stringResource(R.string.watch_try_again)
    RowGroup(header = stringResource(R.string.watch_delivery_activity)) {
        row {
            if (ui.loading) {
                GroupedContent { LoadingRows(style = LoadingStyle.Detail) }
            } else {
                GroupedRow(outcome.label, outcome.detail, titleColor = if (outcome.tone == WatchCopyTone.BAD) c.danger else c.textPrimary)
            }
        }
        ui.detail?.answerTasks?.let { tasks ->
            if (tasks.isEmpty()) row { GroupedContent { Quiet(stringResource(R.string.watch_agent_did_nothing, agent)) } }
            tasks.forEach { task ->
                row {
                    val conversation = task.conversationId
                    GroupedRow(
                        task.question?.let { stringResource(R.string.watch_agent_asked, agent, it.trim()) }
                            ?: stringResource(R.string.watch_outcome_asked, agent),
                        task.createdAt?.let(TimeFormat::dateTime),
                        modifier = Modifier.testTag("watch-firing-question"),
                        opensPage = conversation != null,
                        onClick = conversation?.let { { onOpenExchange(it, task.taskId) } },
                    )
                }
            }
        }
        failure?.let {
            outcome(it, failed = true)
            action(again, icon = Icons.Outlined.Refresh, onClick = onRetry)
        }
    }
}

@Composable
private fun Technical(row: WatchFiringRow, facts: WatchFiringFacts, detail: SubscriptionFiringDetail?) {
    var open by rememberSaveable { mutableStateOf(false) }
    val title = stringResource(R.string.watch_technical)
    val shown = listOf(
        R.string.watch_firing to facts.firingId,
        R.string.watch_fact_record to (detail?.subscriptionId ?: row.sent?.subscriptionId),
        R.string.watch_fact_event to (row.caught?.seq ?: detail?.seq)?.toString(),
        R.string.watch_fact_route to detail?.connection?.route,
        R.string.watch_fact_state to facts.receipt?.state,
        R.string.watch_fact_last_error to (detail?.outbox?.lastError ?: row.caught?.delivery?.error),
        R.string.watch_fact_outbox to detail?.outbox?.let { listOfNotNull(it.status, it.attempts).joinToString(" · ") },
        R.string.watch_fact_run to detail?.outbox?.localRunId,
    ).filterNot { it.second.isNullOrBlank() }
    RowGroup {
        details(title, open, Modifier.testTag("watch-firing-technical")) { open = !open }
        if (open) row { GroupedContent { shown.forEach { (label, value) -> TechnicalFact(stringResource(label), value.orEmpty()) } } }
    }
}

@Composable
private fun Quiet(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textSecondary)
