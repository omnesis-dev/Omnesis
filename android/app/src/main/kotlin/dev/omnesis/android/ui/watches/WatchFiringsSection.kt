// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.res.Resources
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.WatchFiringDto
import dev.omnesis.android.transport.dto.WatchRoute
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.countedHeading
import dev.omnesis.android.ui.document.DocumentRowPicture
import dev.omnesis.android.ui.document.ListRowPicture
import dev.omnesis.android.ui.document.PicturesFor
import dev.omnesis.android.ui.document.rowPicture
import dev.omnesis.android.ui.document.showsDocumentPictures
/**
 * What the watch found, newest first: the latest few, then the rest on demand, so a busy watch does
 * not bury what is under them.
 */
@Composable
internal fun WatchFiringsSection(
    rows: List<WatchFiringRow>,
    /** The firing a notification named. Null when the reader came by hand. */
    targetSeq: Int?,
    /** What was sent could not be read, so the list may be missing some. */
    unreadable: Boolean,
    app: String?,
    route: WatchRoute?,
    catalog: SourceCatalog,
    onOpen: (rowId: String) -> Unit,
) {
    val c = OmTheme.colors
    var showingAll by rememberSaveable { mutableStateOf(false) }
    val target = targetSeq?.let { seq -> rows.indexOfFirst { it.caught?.seq == seq } } ?: -1
    // The latest few, or as many as it takes to reach the notified one.
    val shown = if (showingAll || rows.size <= LATEST + 1) rows else rows.take(maxOf(LATEST, target + 1))
    val heading = stringResource(R.string.watch_firings_heading)
    val showAll = stringResource(R.string.watch_firings_show_all, rows.size)
    val egress = stringResource(R.string.watch_firings_unreadable)
    PicturesFor(shown.mapNotNullTo(mutableSetOf()) { it.caught?.subject()?.first }) {
        RowGroup(header = if (rows.isEmpty()) heading else countedHeading(heading, rows.size)) {
            if (unreadable) outcome(egress, failed = true)
            if (rows.isEmpty()) {
                row {
                    GroupedContent {
                        Text(stringResource(R.string.watch_firings_none), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
                    }
                }
            }
            shown.forEachIndexed { index, firing ->
                row { WatchFiringRowView(firing, fromNotification = index == target, app = app, route = route, catalog = catalog) { onOpen(firing.id) } }
            }
            if (shown.size < rows.size) {
                action(showAll, modifier = Modifier.testTag("watch-firings-all")) { showingAll = true }
            }
        }
    }
}

private const val LATEST = 5

/**
 * One firing, whichever of its two halves this install holds: what it was about, when it fired, and
 * what became of it. Everything else is on the firing's own page, which the row opens.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun WatchFiringRowView(row: WatchFiringRow, fromNotification: Boolean, app: String?, route: WatchRoute?, catalog: SourceCatalog, onClick: () -> Unit) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val reveal = remember { BringIntoViewRequester() }
    if (fromNotification) LaunchedEffect(row.id) { reveal.bringIntoView() }
    val subject = row.caught?.let { resources.watchFiringSubject(it.documents, it.items) }
    val whenFired = if (row.at > 0) TimeFormat.dateTime(row.at) else row.caught?.let { it.noticedAt ?: it.firedAt }.orEmpty()
    val outcome = resources.watchRowOutcome(row, route, app)
    val test = stringResource(R.string.watch_test_firing).takeIf { row.caught?.forced == true }
    Row(
        Modifier.fillMaxWidth()
            .bringIntoViewRequester(reveal)
            .background(if (fromNotification) c.accent.copy(alpha = 0.12f) else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 56.dp)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md)
            .testTag("watch-firing-row"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        val about = row.caught?.subject()
        watchRowIcon(about?.first, about?.second, catalog)?.invoke()
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            if (fromNotification) {
                Text(
                    stringResource(R.string.watch_firing_notified),
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = c.accent,
                )
            }
            Text(
                subject ?: whenFired,
                style = MaterialTheme.typography.bodyLarge,
                color = c.textPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            val quiet = listOfNotNull(whenFired.takeIf { subject != null }, test).joinToString(" · ")
            if (quiet.isNotEmpty() || outcome != null) {
                Text(
                    buildAnnotatedString {
                        append(quiet)
                        outcome?.let {
                            if (quiet.isNotEmpty()) append(" · ")
                            withStyle(SpanStyle(color = if (it.tone == WatchCopyTone.BAD) c.danger else c.textSecondary)) { append(it.label) }
                        }
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
            }
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp))
    }
}

/** The document a firing was about and, when it is named, its source. Null for a clock or a row. */
private fun WatchFiringDto.subject(): Pair<String, String?>? {
    val id = items.firstOrNull()?.docId ?: documents.firstOrNull()?.id ?: return null
    return id to documents.firstOrNull { it.id == id }?.sourceId
}

/** How wide the slot of a [WatchDocumentIcon] is. */
private val WATCH_ICON_SLOT = ListRowPicture

/** What a row's words start after: the slot of its [WatchDocumentIcon], or nothing where documents show no pictures. */
internal val watchIconInset: Dp
    @Composable get() = if (showsDocumentPictures) WATCH_ICON_SLOT else 0.dp

/**
 * What a firing was about, in a slot of one width whatever it holds, so a row's words never move:
 * the document's picture, else its source's icon, else a bell.
 */
@Composable
private fun WatchDocumentIcon(documentId: String?, sourceId: String?, catalog: SourceCatalog) {
    DocumentRowPicture(rowPicture(documentId), WATCH_ICON_SLOT) {
        if (sourceId.isNullOrBlank()) {
            Icon(Icons.Outlined.Notifications, contentDescription = null, tint = OmTheme.colors.textMuted, modifier = Modifier.size(22.dp))
        } else {
            SourceIcon(catalog.iconModel(sourceId), size = 22.dp)
        }
    }
}

/** A [WatchDocumentIcon] for a row to start with, or null where documents show no pictures. */
@Composable
internal fun watchRowIcon(documentId: String?, sourceId: String?, catalog: SourceCatalog): (@Composable () -> Unit)? =
    if (showsDocumentPictures) { { WatchDocumentIcon(documentId, sourceId, catalog) } } else null

/** What became of a firing: the connected app's receipt when the gateway keeps one, else whether anyone was told. */
private fun Resources.watchRowOutcome(row: WatchFiringRow, route: WatchRoute?, app: String?): WatchDeliveryLine? {
    val caught = row.caught ?: return when (row.sent?.deliveryStatus) {
        null -> null
        "failed", "blocked" -> WatchDeliveryLine(getString(R.string.watch_not_delivered), WatchCopyTone.BAD)
        "pending" -> WatchDeliveryLine(getString(R.string.watch_outcome_sending, app ?: getString(R.string.watch_the_app)), WatchCopyTone.NEUTRAL)
        else -> WatchDeliveryLine(getString(R.string.watch_sent_to, app ?: getString(R.string.watch_the_app)), WatchCopyTone.NEUTRAL)
    }
    caught.delivery?.received?.let { return watchFiringOutcome(it, route, lastConnectedAt = null, app = app) }
    return caught.delivery?.let { watchFiringReach(it) }
        ?: row.sent?.let { WatchDeliveryLine(getString(R.string.watch_sent_to, app ?: getString(R.string.watch_the_app)), WatchCopyTone.NEUTRAL) }
}
