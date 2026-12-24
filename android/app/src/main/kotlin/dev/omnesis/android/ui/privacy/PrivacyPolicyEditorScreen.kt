// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import java.text.NumberFormat

/**
 * Edits one policy's Markdown. Going back keeps the draft; only discarding it or saving it ends it.
 */
@Composable
internal fun PrivacyPolicyEditor(state: PrivacyPolicyUiState, actions: PrivacyPolicyActions) {
    val c = OmTheme.colors
    // The field owns what is typed and reports it, so the cursor never waits for the draft to come back.
    var text by remember { mutableStateOf(state.editedText) }
    var discarding by rememberSaveable { mutableStateOf(false) }
    PolicyScaffold(
        title = stringResource(R.string.policy_edit),
        onBack = actions.back,
        actions = {
            PolicyBarAction(stringResource(R.string.policy_review), enabled = state.canReview, onClick = actions.review)
        },
    ) { padding ->
        Column(
            Modifier
                .padding(padding)
                .consumeWindowInsets(padding)
                .imePadding()
                .fillMaxSize()
                .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.sm),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            if (state.draftIsStale) StaleDraftBanner()
            OutlinedTextField(
                value = text,
                onValueChange = { text = it; actions.write(it) },
                label = { Text(stringResource(R.string.policy_editor_label)) },
                textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace, color = c.textPrimary),
                modifier = Modifier.fillMaxWidth().weight(1f).testTag("policy.editor"),
            )
            if (text.length > PrivacyPolicyLimits.TEXT) {
                val limit = NumberFormat.getIntegerInstance().format(PrivacyPolicyLimits.TEXT)
                Text(
                    stringResource(R.string.policy_too_long, limit),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.warning,
                )
            }
            if (state.draft != null) {
                PolicyAction(stringResource(R.string.policy_discard), danger = true) { discarding = true }
            }
        }
    }
    if (discarding) {
        PolicyDialog(
            title = stringResource(R.string.policy_discard_title),
            confirm = stringResource(R.string.policy_discard),
            cancel = stringResource(R.string.policy_keep_editing),
            destructive = true,
            onConfirm = { discarding = false; actions.discard() },
            onDismiss = { discarding = false },
        ) { Text(stringResource(R.string.policy_discard_body)) }
    }
}

/** Says a draft was started on text that has since changed, so the review is against the newer text. */
@Composable
private fun StaleDraftBanner() =
    PrivacyBanner(stringResource(R.string.policy_draft_stale), PrivacyBannerKind.WARNING)

/** The last step before a policy changes: every changed line, and the access the change reaches. */
@Composable
internal fun PrivacyPolicyReview(state: PrivacyPolicyUiState, actions: PrivacyPolicyActions) {
    val comparison = rememberPolicyComparison(state.policy?.policy.orEmpty(), state.editedText)
    PolicyScaffold(
        title = stringResource(R.string.policy_review_changes),
        onBack = actions.back,
        actions = {
            PolicyBarAction(stringResource(R.string.policy_save), enabled = state.canSave, busy = state.busy, onClick = actions.save)
        },
    ) { padding ->
        LazyColumn(
            Modifier.padding(padding).fillMaxSize(),
            contentPadding = PaddingValues(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        ) {
            item("before") {
                Column(
                    Modifier.padding(bottom = OmSpacing.lg),
                    verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
                ) {
                    if (state.draftIsStale) StaleDraftBanner()
                    state.notice?.let { PolicyNoticeBanner(it) }
                    PrivacySectionHeading(stringResource(R.string.policy_affected_title))
                    AffectedAccess(state, actions.retryAccess)
                    PrivacySectionHeading(stringResource(R.string.policy_changes))
                }
            }
            policyDiff(comparison)
        }
    }
}

/** The levels and connections the policy reviews answers for. */
@Composable
private fun AffectedAccess(state: PrivacyPolicyUiState, onRetry: () -> Unit) {
    val overview = state.overview
    val familyId = state.familyId
    when {
        overview != null && familyId != null -> {
            val access = remember(overview, familyId) { PrivacyPolicyAffectedAccess.of(overview, familyId) }
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                PolicyParagraph(
                    stringResource(if (access.isEmpty) R.string.policy_affected_none else R.string.policy_affected_note),
                )
                access.levels.forEach { level ->
                    AffectedRow(
                        level.name,
                        if (level.users.isEmpty()) stringResource(R.string.policy_affected_level_unused)
                        else stringResource(R.string.policy_affected_level, level.users.joinToString()),
                    )
                }
                access.connections.forEach { AffectedRow(it, stringResource(R.string.policy_affected_connection)) }
            }
        }
        state.loadingAccess -> PolicyHint(stringResource(R.string.policy_affected_checking))
        else -> Column {
            PolicyParagraph(stringResource(R.string.policy_affected_error))
            PolicyAction(stringResource(R.string.access_action_try_again), onClick = onRetry)
        }
    }
}

@Composable
private fun AffectedRow(name: String, detail: String) {
    Column {
        Text(
            name,
            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
            color = OmTheme.colors.textPrimary,
        )
        PolicyHint(detail)
    }
}
