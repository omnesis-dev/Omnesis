// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.privacy.externalAgentNarrativeName

/**
 * What every row of the list is made of: what was asked, whole up to two lines, and one quiet line
 * under it. [state] says how it is doing, coloured only when it asks for attention; [attention] is
 * what asks for it, in a sentence.
 */
@Composable
internal fun WatchesListRow(
    title: String,
    facts: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    state: String? = null,
    stateColor: Color = OmTheme.colors.textSecondary,
    attention: String? = null,
    working: Boolean = false,
) {
    val c = OmTheme.colors
    Row(
        modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 56.dp)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (working) OmSpinner(Modifier.size(12.dp), strokeWidth = 1.5.dp)
                Text(
                    buildAnnotatedString {
                        state?.let { withStyle(SpanStyle(color = stateColor)) { append(it) } }
                        if (state != null && facts.isNotEmpty()) append(" · ")
                        append(facts)
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            attention?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = c.warning, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
        }
        Icon(
            Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = null,
            tint = c.textMuted,
            modifier = Modifier.size(20.dp),
        )
    }
}

/**
 * One watch: what it is for, whether it is running, and how often it fired.
 *
 * [waiting] replaces the runtime's status when the watch waits for the owner: a watch whose request
 * is not approved evaluates, but reaches nobody, and calling it running would say it already works.
 */
@Composable
internal fun WatchRow(watch: WatchRecordDto, waiting: WatchWaiting? = null, onClick: () -> Unit) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    WatchesListRow(
        title = watchTitle(watch),
        facts = resources.watchRowFacts(watch),
        onClick = onClick,
        state = when (waiting) {
            WatchWaiting.REQUEST -> stringResource(R.string.watch_waiting_new)
            WatchWaiting.TASK_CONFIRMATION -> stringResource(R.string.watch_waiting_task)
            WatchWaiting.INSTRUCTIONS_CHANGE -> stringResource(R.string.watch_waiting_change)
            null -> resources.watchStatusWord(watch.status)
        },
        stateColor = if (waiting == null && watch.status == "paused") c.warning else c.textSecondary,
        attention = if (waiting == null) resources.watchAttention(watch) else null,
    )
}

/** A watch request waiting for the owner: what it watches for, who asked, and when. */
@Composable
internal fun WatchRequestRow(approval: PrivacySubscriptionApprovalSummary, now: Long, onClick: () -> Unit) {
    val agent = externalAgentNarrativeName(approval.integration)
    val asked = stringResource(R.string.watch_request_asked_by, agent)
    WatchesListRow(
        title = approval.interpretedCondition.summary.ifBlank { agent },
        facts = if (approval.createdAt > 0) "$asked · ${TimeFormat.relative(approval.createdAt, now)}" else asked,
        onClick = onClick,
    )
}

/** A connected app's request still being turned into a watch. Opens the live compile. */
@Composable
internal fun WatchCompilingRow(request: WatchAgentRequestDto, now: Long, onClick: () -> Unit) {
    val asked = stringResource(R.string.watch_compiling_asked, externalAgentNarrativeName(request.externalAgent))
    val detail = compilingDetail(request, now)?.let { stringResource(it.text, *it.args.toTypedArray()) }
    WatchesListRow(
        title = request.title,
        facts = listOfNotNull(asked, detail).joinToString(" · "),
        onClick = onClick,
        working = true,
    )
}

/** A recent request that ended without a watch, and why. Opens its page, where it can be put away. */
@Composable
internal fun WatchNotCompiledRow(request: WatchAgentRequestDto, onClick: () -> Unit) {
    val asked = stringResource(R.string.watch_request_asked_by, externalAgentNarrativeName(request.externalAgent))
    WatchesListRow(
        title = request.title,
        facts = "$asked · ${request.whyNotCompiled ?: stringResource(R.string.watch_not_compiled_fallback)}",
        onClick = onClick,
    )
}
