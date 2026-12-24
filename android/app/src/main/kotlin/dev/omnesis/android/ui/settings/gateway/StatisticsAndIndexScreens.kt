// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.InstallationStatistics
import dev.omnesis.android.transport.dto.SearchIndexStatus
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.ToggleRow
import dev.omnesis.android.ui.common.ValueRow
import java.text.NumberFormat
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

@HiltViewModel
class InstallationStatisticsViewModel @Inject constructor(session: SessionManager) :
    GatewaySettingsViewModel<InstallationStatistics>(session) {
    override suspend fun read(client: GatewaySettingsClient) = client.installationStatistics()

    fun share(enabled: Boolean) = perform("statistics") { it.setInstallationStatistics(enabled) }
}

@Composable
internal fun InstallationStatisticsScreen(navigation: GatewaySettingsNavigation, vm: InstallationStatisticsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    ReadWhileShown { vm.load() }
    InstallationStatisticsContent(state, navigation, vm::retry, vm::share)
}

/** Whether the gateway shares its once-a-day installation statistics. */
@Composable
internal fun InstallationStatisticsContent(
    state: GatewaySettingsResource.State<InstallationStatistics>,
    navigation: GatewaySettingsNavigation,
    onRetry: () -> Unit = {},
    onShare: (Boolean) -> Unit = {},
) = GatewaySettingsPage(
    stringResource(R.string.gateway_settings_installation_statistics), "load the statistics setting", state, navigation.onBack, onRetry, navigation.onOpenSettings,
) { value ->
    GroupedSection(
        footer = stringResource(R.string.gateway_settings_once_a_day_your_gateway_shares_its) + "\n\n" +
            stringResource(R.string.gateway_settings_your_personal_data_connected_accounts),
    ) {
        ToggleRow(
            stringResource(R.string.gateway_settings_share_installation_statistics),
            value.configuredEnabled ?: value.enabled,
            enabled = state.busy == null && value.forcedDisabled != true,
            onChange = onShare,
        )
        if (value.forcedDisabled == true) NoteRow(stringResource(R.string.gateway_settings_the_gateways_environment_turns_this_off))
        WebLink(stringResource(R.string.gateway_settings_read_about_telemetry), "https://github.com/omnesis-dev/Omnesis/blob/main/TELEMETRY.md")
    }
}

@HiltViewModel
class SearchIndexViewModel @Inject constructor(session: SessionManager) : GatewaySettingsViewModel<SearchIndexStatus>(session) {
    private val mutableStarted = MutableStateFlow(false)

    /** The gateway accepted the last rebuild asked for here. */
    val started = mutableStarted.asStateFlow()

    override suspend fun read(client: GatewaySettingsClient) = client.searchIndex()

    fun rebuild(immediate: Boolean) {
        mutableStarted.value = false
        perform("rebuild", then = { mutableStarted.value = true }) {
            it.rebuildSearchIndex(immediate)
            null
        }
    }
}

@Composable
internal fun SearchIndexScreen(navigation: GatewaySettingsNavigation, vm: SearchIndexViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val started by vm.started.collectAsStateWithLifecycle()
    ReadWhileShown(pause = { 5_000 }) { vm.load() }
    SearchIndexContent(state, started, navigation, vm::retry, vm::rebuild)
}

/** How far the search index is, and rebuilding it. */
@Composable
internal fun SearchIndexContent(
    state: GatewaySettingsResource.State<SearchIndexStatus>,
    started: Boolean,
    navigation: GatewaySettingsNavigation,
    onRetry: () -> Unit = {},
    onRebuild: (Boolean) -> Unit = {},
) {
    var confirming by remember { mutableStateOf(false) }
    GatewaySettingsPage(
        stringResource(R.string.gateway_settings_search_index), "load the search index", state, navigation.onBack, onRetry, navigation.onOpenSettings,
    ) { value ->
        Progress(value)
        GroupedSection(stringResource(R.string.gateway_settings_details)) {
            value.totalGatewayDocs?.let { ValueRow(stringResource(R.string.gateway_settings_documents), number(it)) }
            value.totalIndexErrors?.takeIf { it > 0 }?.let {
                ValueRow(stringResource(R.string.gateway_settings_index_errors), number(it), stringResource(R.string.gateway_settings_index_errors_caption))
            }
            value.model?.name?.let { ValueRow(stringResource(R.string.gateway_settings_embedding_model), it) }
        }
        value.indexVersions?.building?.let { building ->
            GroupedSection(stringResource(R.string.gateway_settings_new_index)) {
                building.percent?.let { GroupedContent { ShareBar((it / 100).toFloat()) } }
                val built = building.docsBuilt
                val total = building.docsTotal
                if (built != null && total != null) ValueRow(stringResource(R.string.gateway_settings_documents), stringResource(R.string.gateway_settings_of, number(built), number(total)))
                building.embedModel?.let { ValueRow(stringResource(R.string.gateway_settings_embedding_model), it) }
            }
        }
        GroupedSection(footer = stringResource(R.string.gateway_settings_rebuild_when)) {
            ActionRow(
                stringResource(R.string.gateway_settings_rebuild_the_search_index),
                enabled = value.enabled != false,
                busy = state.busy != null,
            ) { confirming = true }
            if (started) NoteRow(stringResource(R.string.gateway_settings_the_rebuild_started), Tone.SUCCESS)
        }
    }
    if (confirming) {
        RebuildDialog(onDismiss = { confirming = false }) {
            confirming = false
            onRebuild(it)
        }
    }
}

/** How much of the owner's data search can find, large. */
@Composable
private fun Progress(value: SearchIndexStatus) {
    val c = OmTheme.colors
    val completion = value.completion
    val broken = value.enabled == false || value.state == "disabled" || value.state == "model-missing"
    val done = value.state == "running" && (completion ?: 1f) >= 1f
    Column(Modifier.fillMaxWidth().padding(horizontal = OmSpacing.xs), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        StatusLine(indexState(value), if (broken) c.warning else if (done) c.success else c.accent)
        completion?.let {
            Text(
                NumberFormat.getPercentInstance().format(it),
                style = MaterialTheme.typography.headlineLarge,
                fontWeight = FontWeight.SemiBold,
                color = c.textPrimary,
                modifier = Modifier.semantics { heading() },
            )
            ShareBar(it)
        }
        val indexed = value.totalIndexed
        val total = value.totalGatewayDocs
        if (indexed != null && total != null) Note(stringResource(R.string.gateway_settings_index_progress, number(indexed), number(total)))
    }
}

/** Asks how search behaves until the new index is ready, and starts it. */
@Composable
internal fun RebuildDialog(onDismiss: () -> Unit, onRebuild: (Boolean) -> Unit) {
    val c = OmTheme.colors
    var immediate by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = { Text(stringResource(R.string.gateway_settings_rebuild_the_search_index_2), color = c.textPrimary) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
                Text(stringResource(R.string.gateway_settings_every_document_is_read_again_by_the), color = c.textSecondary)
                Column(Modifier.selectableGroup()) {
                    RebuildChoice(
                        stringResource(R.string.gateway_settings_graceful_recommended),
                        stringResource(R.string.gateway_settings_rebuild_graceful_caption),
                        !immediate,
                    ) { immediate = false }
                    RebuildChoice(
                        stringResource(R.string.gateway_settings_hard_cutover),
                        stringResource(R.string.gateway_settings_search_by_meaning_stops_now_and_only),
                        immediate,
                    ) { immediate = true }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onRebuild(immediate) }) { Text(stringResource(R.string.gateway_settings_rebuild), color = c.accent) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.settings_cancel), color = c.textSecondary) } },
    )
}

@Composable
private fun RebuildChoice(title: String, detail: String, selected: Boolean, onSelect: () -> Unit) {
    val c = OmTheme.colors
    Row(
        Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton, onClick = onSelect).padding(vertical = OmSpacing.sm),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        RadioButton(selected, onClick = null, colors = RadioButtonDefaults.colors(selectedColor = c.accent))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            Text(detail, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
        }
    }
}

@Composable
private fun indexState(value: SearchIndexStatus): String = when (value.state) {
    "running" -> if ((value.completion ?: 1f) < 1f) stringResource(R.string.gateway_settings_indexing) else stringResource(R.string.gateway_settings_up_to_date)
    "spawning" -> stringResource(R.string.gateway_settings_starting)
    "model-missing" -> stringResource(R.string.gateway_settings_embedding_model_missing)
    "disabled" -> stringResource(R.string.gateway_settings_indexer_disabled)
    else -> if (value.enabled == false) stringResource(R.string.gateway_settings_indexer_disabled) else value.state ?: "–"
}
