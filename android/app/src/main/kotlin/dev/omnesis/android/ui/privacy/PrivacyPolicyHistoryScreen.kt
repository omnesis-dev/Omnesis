// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.transport.dto.PrivacyPolicyVersion
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScaffold
import dev.omnesis.android.ui.settings.gateway.GroupedColumn
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** Every saved version of one policy, newest first. */
@Composable
internal fun PrivacyPolicyHistory(state: PrivacyPolicyUiState, actions: PrivacyPolicyActions) {
    val versions = state.versions
    GatewaySettingsScaffold(stringResource(R.string.policy_history), actions.back) { modifier ->
        when {
            versions != null -> GroupedColumn(modifier) {
                state.versionsError?.let { RefreshFailedGroup(it) }
                GroupedSection {
                    if (versions.isEmpty()) GroupedRow(stringResource(R.string.policy_history_empty), stringResource(R.string.policy_history_empty_body))
                    versions.forEach { version ->
                        val current = version == versions.first() && version.revision == state.policy?.revision
                        VersionRow(version, current) { actions.openVersion(version.familyVersion) }
                    }
                    if (state.olderVersionsBefore != null) {
                        ActionRow(stringResource(R.string.policy_history_older), busy = state.loadingVersions) { actions.loadVersions(true) }
                    }
                }
            }
            state.versionsError != null -> GatewayErrorView(
                "load the version history", state.versionsError, onRetry = { actions.loadVersions(false) }, onOpenSettings = actions.openSettings, modifier = modifier,
            )
            else -> LoadingView(modifier, style = LoadingStyle.List, label = stringResource(R.string.policy_history_loading))
        }
    }
}

@Composable
private fun VersionRow(version: PrivacyPolicyVersion, isCurrent: Boolean, onClick: () -> Unit) = LinkRow(
    stringResource(R.string.policy_version, version.familyVersion),
    listOfNotNull(privacyPolicyVersionAction(version).text(), version.createdAt?.let { savedAt(it) }).joinToString(" · "),
    value = if (isCurrent) stringResource(R.string.policy_version_current) else null,
    onClick = onClick,
)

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
    GatewaySettingsScaffold(
        stringResource(R.string.policy_version, opened.version),
        actions.back,
        actions = {
            if (restorable) PolicyBarAction(stringResource(R.string.policy_restore), enabled = !state.busy, busy = state.busy) { confirming = true }
        },
    ) { modifier ->
        when {
            text != null -> {
                val comparison = rememberPolicyComparison(text, current)
                LazyColumn(modifier, contentPadding = PaddingValues(OmSpacing.lg)) {
                    item("choice") {
                        Column(Modifier.padding(bottom = OmSpacing.xl), verticalArrangement = Arrangement.spacedBy(OmSpacing.xl)) {
                            state.notice?.takeIf { it.failed }?.let { PolicyNoticeGroup(it) }
                            PolicyChoice(listOf(false to R.string.policy_version_text, true to R.string.policy_version_changes), selected = showChanges) { showChanges = it }
                        }
                    }
                    if (showChanges) policyDiff(comparison) else item("text") { GroupedSection { PrivacyPolicyText(text) } }
                }
            }
            opened.error != null -> GatewayErrorView(
                "load this version", opened.error, onRetry = { actions.loadVersion(opened.version) }, onOpenSettings = actions.openSettings, modifier = modifier,
            )
            else -> LoadingView(modifier, style = LoadingStyle.Detail, label = stringResource(R.string.policy_loading))
        }
    }
    if (confirming) Confirm(
        stringResource(R.string.policy_restore_title, opened.version),
        stringResource(if (state.draft != null) R.string.policy_restore_dirty_body else R.string.policy_restore_body),
        stringResource(R.string.policy_restore_confirm), danger = state.draft != null, onDismiss = { confirming = false }, onConfirm = actions.restore,
    )
}
