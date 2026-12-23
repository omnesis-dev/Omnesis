// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.OmnesisPill
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.PillColors
import dev.omnesis.android.transport.dto.PrivacyPolicyVersion
import dev.omnesis.android.ui.common.GatewayErrorView
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** Every saved version of one policy, newest first. */
@Composable
internal fun PrivacyPolicyHistory(state: PrivacyPolicyUiState, actions: PrivacyPolicyActions) {
    PolicyScaffold(title = stringResource(R.string.policy_history), onBack = actions.back) { padding ->
        val versions = state.versions
        when {
            versions != null -> LazyColumn(
                Modifier.padding(padding).fillMaxSize(),
                contentPadding = PaddingValues(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
            ) {
                state.versionsError?.let { error ->
                    item("error") { PrivacyBanner(privacyErrorMessage(error), PrivacyBannerKind.ERROR) }
                }
                if (versions.isEmpty()) {
                    item("empty") {
                        PrivacyEmptyState(
                            title = stringResource(R.string.policy_history_empty),
                            message = stringResource(R.string.policy_history_empty_body),
                        )
                    }
                }
                items(versions, key = { it.familyVersion }) { version ->
                    val current = version == versions.first() && version.revision == state.policy?.revision
                    VersionRow(version, current) { actions.openVersion(version.familyVersion) }
                    HorizontalDivider(color = OmTheme.colors.borderLight)
                }
                if (state.olderVersionsBefore != null) {
                    item("older") {
                        PolicyAction(stringResource(R.string.policy_history_older), enabled = !state.loadingVersions) {
                            actions.loadVersions(true)
                        }
                    }
                }
            }
            state.versionsError != null -> GatewayErrorView(
                context = "load the version history",
                error = state.versionsError,
                onRetry = { actions.loadVersions(false) },
                onOpenSettings = actions.openSettings,
                modifier = Modifier.padding(padding),
            )
            else -> LoadingView(
                Modifier.padding(padding),
                style = LoadingStyle.List,
                label = stringResource(R.string.policy_history_loading),
            )
        }
    }
}

@Composable
private fun VersionRow(version: PrivacyPolicyVersion, isCurrent: Boolean, onClick: () -> Unit) {
    val c = OmTheme.colors
    val saved = version.createdAt?.let { savedAt(it) }
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    stringResource(R.string.policy_version, version.familyVersion),
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = c.textPrimary,
                )
                if (isCurrent) {
                    OmnesisPill(
                        stringResource(R.string.policy_version_current),
                        PillColors(c.accent.copy(alpha = 0.15f), c.accent),
                    )
                }
            }
            PolicyHint(listOfNotNull(privacyPolicyVersionAction(version).text(), saved).joinToString(" · "))
        }
        Icon(
            Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = null,
            tint = c.textMuted,
            modifier = Modifier.size(20.dp),
        )
    }
}

/** When a version was saved, as the phone's language writes dates. */
@Composable
private fun savedAt(epochMillis: Long): String {
    val locale = LocalConfiguration.current.locales[0]
    return remember(epochMillis, locale) {
        DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
            .withLocale(locale)
            .withZone(ZoneId.systemDefault())
            .format(Instant.ofEpochMilli(epochMillis))
    }
}

/** One saved version: its text, or what the current policy changed since. It can be made current again. */
@Composable
internal fun PrivacyPolicyVersionPage(
    state: PrivacyPolicyUiState,
    actions: PrivacyPolicyActions,
    startOnChanges: Boolean = false,
) {
    val opened = state.opened ?: return
    val text = opened.text
    val current = state.policy?.policy.orEmpty()
    var showChanges by rememberSaveable { mutableStateOf(startOnChanges) }
    var confirming by rememberSaveable { mutableStateOf(false) }
    val restorable = text != null && text != current && state.editability == PrivacyPolicyEditability.ALLOWED
    PolicyScaffold(
        title = stringResource(R.string.policy_version, opened.version),
        onBack = actions.back,
        actions = {
            if (restorable) {
                PolicyBarAction(
                    stringResource(R.string.policy_restore),
                    enabled = !state.busy,
                    busy = state.busy,
                    onClick = { confirming = true },
                )
            }
        },
    ) { padding ->
        when {
            text != null -> {
                val comparison = rememberPolicyComparison(text, current)
                LazyColumn(
                    Modifier.padding(padding).fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
                ) {
                    item("choice") {
                        Column(
                            Modifier.padding(bottom = OmSpacing.md),
                            verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
                        ) {
                            state.notice?.let { PolicyNoticeBanner(it) }
                            PolicyChoice(
                                listOf(false to R.string.policy_version_text, true to R.string.policy_version_changes),
                                selected = showChanges,
                            ) { showChanges = it }
                        }
                    }
                    if (showChanges) policyDiff(comparison) else item("text") { PrivacyPolicyText(text) }
                }
            }
            opened.error != null -> GatewayErrorView(
                context = "load this version",
                error = opened.error,
                onRetry = { actions.loadVersion(opened.version) },
                onOpenSettings = actions.openSettings,
                modifier = Modifier.padding(padding),
            )
            else -> LoadingView(
                Modifier.padding(padding),
                style = LoadingStyle.Detail,
                label = stringResource(R.string.policy_loading),
            )
        }
    }
    if (confirming) {
        PolicyDialog(
            title = stringResource(R.string.policy_restore_title, opened.version),
            confirm = stringResource(R.string.policy_restore_confirm),
            destructive = state.draft != null,
            onConfirm = { confirming = false; actions.restore() },
            onDismiss = { confirming = false },
        ) {
            Text(
                stringResource(
                    if (state.draft != null) R.string.policy_restore_dirty_body else R.string.policy_restore_body,
                ),
            )
        }
    }
}
