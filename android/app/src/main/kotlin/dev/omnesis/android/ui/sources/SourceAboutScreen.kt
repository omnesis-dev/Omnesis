// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.transport.dto.SourceWatermark
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.gatewayActionError

/** The technical facts about a source: what it is called inside Omnesis, where it runs, and how far its data reaches. */
@Composable
fun SourceAboutScreen(onBack: () -> Unit, onOpenSettings: () -> Unit = {}, vm: SourceDetailViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(vm) { vm.loadCoverage() }
    SourceAboutContent(state, onBack, onRetry = { vm.load(); vm.loadCoverage() }, onOpenSettings = onOpenSettings)
}

@Composable
fun SourceAboutContent(state: Loadable<SourceDetailUi>, onBack: () -> Unit, onRetry: () -> Unit = {}, onOpenSettings: () -> Unit = {}) {
    SourcePage(stringResource(R.string.source_detail_about), onBack) { modifier ->
        when (state) {
            Loadable.Loading -> LoadingView(modifier, style = LoadingStyle.Detail)
            is Loadable.Error -> GatewayErrorView(
                context = "load this source",
                error = state.throwable,
                onRetry = onRetry,
                onOpenSettings = onOpenSettings,
                modifier = modifier,
            )
            is Loadable.Content -> SourcePageColumn(modifier) {
                Facts(state.value)
                state.value.coverage?.let { Coverage(it) }
            }
        }
    }
}

@Composable
private fun Facts(detail: SourceDetailUi) = RowGroup {
    formatTimeAgo(detail.lastSyncAt)?.let { value(text(R.string.source_detail_last_sync), it) }
    detail.percentIndexed?.let { value(text(R.string.source_detail_indexed), "${it.toInt()}%") }
    value(
        text(if (detail.archived) R.string.source_detail_data_from else R.string.source_detail_runs_on),
        if (detail.isInternal) "Omnesis" else detail.hostDevices.joinToString(", ") { it.name ?: shortDeviceId(it.id) },
    )
    if (detail.accountId != "local") value(text(R.string.source_detail_account), detail.accountId)
    value(text(R.string.source_detail_type), detail.type)
    value(text(R.string.source_detail_source_id), detail.sourceId)
}

/** How far the source's data is known to reach. */
@Composable
private fun Coverage(coverage: Loadable<SourceWatermark?>) {
    val mark = (coverage as? Loadable.Content)?.value
    RowGroup(
        header = stringResource(R.string.source_admin_coverage_title),
        footer = mark?.let {
            listOfNotNull(coverageGuarantee(it)?.let { id -> stringResource(id) }, it.detail?.takeIf(String::isNotBlank)).joinToString(" ")
        }?.takeIf(String::isNotEmpty),
    ) {
        when (coverage) {
            Loadable.Loading -> note(text(R.string.add_source_checking))
            is Loadable.Error -> note(text(R.string.source_admin_coverage_unavailable, gatewayActionError(coverage.throwable)))
            is Loadable.Content -> if (mark == null) {
                note(text(R.string.source_admin_coverage_none))
            } else {
                mark.semanticTimeThrough?.let { value(text(R.string.source_admin_coverage_through), formatTimeAgo(it) ?: it) }
                mark.observedAt?.let { value(text(R.string.source_admin_coverage_observed), formatTimeAgo(it) ?: it) }
                mark.committedAt?.let { value(text(R.string.source_admin_coverage_updated), formatTimeAgo(it) ?: it) }
            }
        }
    }
}
