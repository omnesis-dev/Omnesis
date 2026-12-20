// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.PrivacyAnswerAgentTrace
import dev.omnesis.android.ui.agent.WorkingDots

/**
 * The attempt still running, in the agent-transcript section: the stored
 * attempt's header with working dots where its stop reason would be, and the
 * same tool cards, which appear as the turn makes each call. It starts open,
 * because it is what the owner came to watch.
 */
@Composable
internal fun PrivacyLiveAgentTranscript(
    live: PrivacyAnswerAgentTrace,
    onOpenDocument: (String) -> Unit,
    onOpenPerson: (canonicalId: String, name: String?) -> Unit,
    onOpenUrl: (String) -> Unit,
    catalog: SourceCatalog,
) {
    val c = OmTheme.colors
    var expanded by remember(live.sessionId) { mutableStateOf(true) }
    val calls = remember(live.messages) { agentTraceToolCalls(live) }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable { expanded = !expanded }
                .padding(vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                liveAgentTraceAttemptHeader(live),
                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                color = c.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            WorkingDots(contentDescription = "Attempt in progress")
            Icon(
                Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = if (expanded) "Collapse attempt" else "Expand attempt",
                tint = c.textMuted,
                modifier = Modifier.size(11.dp),
            )
        }
        if (expanded) {
            if (calls.isEmpty()) {
                Text(
                    stringResource(R.string.privacy_live_transcript_waiting),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textMuted,
                )
            } else {
                AgentTraceCallCards(
                    calls = calls,
                    onOpenDocument = onOpenDocument,
                    onOpenPerson = onOpenPerson,
                    onOpenUrl = onOpenUrl,
                    catalog = catalog,
                    pendingNote = "Running…",
                )
            }
            liveAgentTraceOmittedNote(live)?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = c.textMuted)
            }
        }
    }
}
