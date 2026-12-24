// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.StorageCleanupTarget
import dev.omnesis.android.transport.dto.StorageSnapshot
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.transport.settings.pending
import dev.omnesis.android.transport.settings.retentionDays
import dev.omnesis.android.transport.settings.sourceTotals
import dev.omnesis.android.transport.settings.storageLimitBytes
import dev.omnesis.android.transport.settings.storageLimitText
import dev.omnesis.android.transport.settings.visibleCleanups
import dev.omnesis.android.transport.settings.visibleTrims
import java.time.Instant
import javax.inject.Inject
import java.text.NumberFormat

@HiltViewModel
class StorageViewModel @Inject constructor(session: SessionManager, val catalog: SourceCatalog) :
    GatewaySettingsViewModel<StorageSnapshot>(session) {

    override suspend fun read(client: GatewaySettingsClient): StorageSnapshot {
        session.session?.admin?.let { catalog.ensureLoaded(it) }
        return client.storage()
    }

    val pause: Long get() = if (state.value.value?.pending == true) 2_500 else 30_000

    fun measure() = perform("measure") { it.measureStorage() }

    fun limit(bytes: Long?) = perform("limit") { it.setStorageLimit(bytes) }

    fun retention(sourceId: String, days: Int?) = perform("retention") { it.setStorageRetention(sourceId, days) }

    fun trim(sourceId: String, before: Instant) = perform("trim") {
        it.trimStorage(sourceId, before)
        it.storage()
    }

    fun cleanUp(target: StorageCleanupTarget, before: Instant, keepNewest: Boolean, then: () -> Unit) = perform("cleanup", then) {
        it.startStorageCleanup(target, before, keepNewest)
        it.storage()
    }

    fun cancelCleanup(id: String) = perform("cancel") {
        it.cancelStorageCleanup(id)
        it.storage()
    }
}

/** What the storage screens can ask for. */
internal data class StorageActions(
    val retry: () -> Unit = {},
    val measure: () -> Unit = {},
    val limit: (Long?) -> Unit = {},
    val retention: (String, Int?) -> Unit = { _, _ -> },
    val trim: (String, Instant) -> Unit = { _, _ -> },
    val cleanUp: (StorageCleanupTarget, Instant, Boolean, () -> Unit) -> Unit = { _, _, _, _ -> },
    val cancelCleanup: (String) -> Unit = {},
)

private const val CLEANUP_PAGE = "\u0000cleanup"

@Composable
internal fun StorageScreen(navigation: GatewaySettingsNavigation, vm: StorageViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    /** A source's id, or the clean-up page. */
    var page by rememberSaveable { mutableStateOf<String?>(null) }
    ReadWhileShown(pause = { vm.pause }) { vm.load() }
    BackHandler(page != null) { page = null }
    val actions = remember(vm) {
        StorageActions(vm::retry, vm::measure, vm::limit, vm::retention, vm::trim, vm::cleanUp, vm::cancelCleanup)
    }
    val within = navigation.copy(onBack = { page = null })
    when (val open = page) {
        null -> StorageContent(state, vm.catalog, navigation, actions, onSource = { page = it }, onCleanUp = { page = CLEANUP_PAGE })
        CLEANUP_PAGE -> StorageCleanupContent(state, within, actions)
        else -> StorageSourceContent(open, state, vm.catalog, within, actions)
    }
}

/** What the gateway's data takes on disk, the limit on it, and the ways to make it smaller. */
@Composable
internal fun StorageContent(
    state: GatewaySettingsResource.State<StorageSnapshot>,
    catalog: SourceCatalog,
    navigation: GatewaySettingsNavigation,
    actions: StorageActions = StorageActions(),
    onSource: (String) -> Unit = {},
    onCleanUp: () -> Unit = {},
) = GatewaySettingsPage(
    stringResource(R.string.gateway_settings_storage), "load storage", state, navigation.onBack, actions.retry, navigation.onOpenSettings,
) { value ->
    val busy = state.busy != null
    Pressure(value.pressure)
    Disk(value, busy, actions.measure)
    Limit(value, busy, actions.limit)
    Sources(value, catalog, onSource)
    value.physical?.stores?.takeIf { it.isNotEmpty() }?.let { stores ->
        Section(stringResource(R.string.gateway_settings_on_disk)) { stores.forEach { ValueRow(it.label ?: it.id, bytes(it.bytes)) } }
    }
    Section(stringResource(R.string.gateway_settings_clean_up), stringResource(R.string.gateway_settings_this_is_a_one_off_cleanup_existing)) {
        value.visibleCleanups().forEach { job ->
            CleanupJob(job, busy) { actions.cancelCleanup(job.id) }
            Divider()
        }
        LinkRow(stringResource(R.string.gateway_settings_clean_up_old_files), onClick = onCleanUp)
    }
}

/** Why sync is paused, or about to be. */
@Composable
private fun Pressure(pressure: StorageSnapshot.Pressure) {
    if (pressure.state == "normal") return
    Section {
        val blocked = pressure.state == "blocked"
        Note(
            when (pressure.state) {
                "blocked" -> stringResource(R.string.gateway_settings_storage_protection_is_active)
                "warning" -> stringResource(R.string.gateway_settings_storage_is_getting_low)
                else -> stringResource(R.string.gateway_settings_storage_measurement_is_unavailable)
            },
            if (blocked) Tone.DANGER else Tone.WARNING,
        )
        pressure.reasons.orEmpty().forEach { reason ->
            when (reason) {
                "quota" -> Note(stringResource(R.string.gateway_settings_omnesis_reached_your_storage_limit))
                "disk-used" -> Note(stringResource(R.string.gateway_settings_a_gateway_disk_is_nearly_full))
                "disk-reserve" -> Note(stringResource(R.string.gateway_settings_available_space_is_below_the_safety))
            }
        }
        if (blocked) Note(stringResource(R.string.gateway_settings_sync_and_other_work_that_uses_more))
    }
}

@Composable
private fun Disk(value: StorageSnapshot, busy: Boolean, onMeasure: () -> Unit) = Section {
    val measuring = value.accounting?.refreshing == true
    ValueRow(stringResource(R.string.gateway_settings_omnesis_files), bytes(value.physical?.totalBytes ?: value.pressure.usageBytes))
    value.pressure.volumes.orEmpty().forEach { volume ->
        ValueRow(stringResource(R.string.gateway_settings_gateway_disk), stringResource(R.string.gateway_settings_available_of, bytes(volume.availableBytes), bytes(volume.totalBytes)))
        ShareBar(volume.usedShare, if (value.pressure.state == "normal") OmTheme.colors.accent else OmTheme.colors.warning)
    }
    if (measuring) WaitingRow(stringResource(R.string.gateway_settings_measuring_storage)) else ActionButton(stringResource(R.string.gateway_settings_measure_again), !busy, onClick = onMeasure)
    value.accounting?.error?.let { Note(it, Tone.DANGER) }
}

@Composable
private fun Limit(value: StorageSnapshot, busy: Boolean, onSave: (Long?) -> Unit) {
    val saved = storageLimitText(value.policy?.maxBytes)
    var text by remember(saved) { mutableStateOf(saved) }
    var problem by remember { mutableStateOf(false) }
    val percent = value.policy?.maxDiskUsedPercent
    Section(
        stringResource(R.string.gateway_settings_omnesis_storage_limit),
        listOfNotNull(
            if (value.policy?.maxBytes != null) stringResource(R.string.gateway_settings_sync_pauses_when_omnesis_reaches_this) else null,
            if (percent != null) stringResource(R.string.gateway_settings_disk_protection_is_always_on_sync, NumberFormat.getPercentInstance().format(percent / 100)) else null,
        ).joinToString(" "),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            Field(
                text,
                {
                    text = it
                    problem = false
                },
                label = "GiB",
                placeholder = stringResource(R.string.gateway_settings_no_custom_limit),
                modifier = Modifier.weight(1f),
                keyboard = KeyboardType.Decimal,
                error = problem,
            )
            TextButton(
                onClick = {
                    val limit = storageLimitBytes(text)
                    problem = text.isNotBlank() && limit == null
                    if (!problem) onSave(limit)
                },
                enabled = !busy && text != saved,
            ) { Text(stringResource(R.string.settings_save)) }
        }
        if (problem) Note(stringResource(R.string.gateway_settings_enter_a_positive_storage_limit_or_clear), Tone.DANGER)
    }
}

@Composable
private fun Sources(value: StorageSnapshot, catalog: SourceCatalog, onSource: (String) -> Unit) {
    val totals = remember(value) { value.sourceTotals() }
    val largest = totals.maxOfOrNull { it.bytes }?.coerceAtLeast(1) ?: 1
    val c = OmTheme.colors
    Section(
        stringResource(R.string.gateway_settings_by_source),
        stringResource(R.string.gateway_settings_totals_estimate_stored_documents_vector),
    ) {
        if (totals.isEmpty()) Note(stringResource(R.string.gateway_settings_no_source_documents_are_stored))
        totals.forEachIndexed { position, total ->
            if (position > 0) Divider()
            LinkRow({ onSource(total.id) }) {
                SourceIcon(catalog.iconModel(total.id), size = 26.dp)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
                    ValueRow(catalog.familyLabel(total.id), bytes(total.bytes))
                    // Two accounts of one source share a name.
                    Note(total.id)
                    ShareBar(total.bytes.toFloat() / largest, c.accent)
                    value.retentionDays(total.id)?.let { Note(stringResource(R.string.gateway_settings_keeps_days, number(it))) }
                    if (value.visibleTrims(total.id).any { it.active }) Note(stringResource(R.string.gateway_settings_trimming))
                }
            }
        }
    }
}

/** One clean-up, running or just ended. */
@Composable
private fun CleanupJob(job: StorageSnapshot.CleanupJob, busy: Boolean, onCancel: () -> Unit) {
    val stopping = job.cancelRequested == true
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
            cleanupTitle(job.target),
            style = MaterialTheme.typography.titleSmall,
            color = OmTheme.colors.textPrimary,
            modifier = Modifier.weight(1f),
        )
        if (job.active) OmSpinner(Modifier.size(18.dp), strokeWidth = 2.dp)
    }
    val text = when {
        job.active && stopping -> stringResource(R.string.gateway_settings_stopping_after_the_current_cleanup)
        job.active && job.state == "failed" -> stringResource(R.string.gateway_settings_cleanup_paused_retrying_automatically)
        job.state == "queued" -> stringResource(R.string.gateway_settings_waiting_to_start)
        job.state == "running" -> stringResource(R.string.gateway_settings_cleaning_up)
        job.state == "completed" -> stringResource(R.string.gateway_settings_cleanup_finished)
        job.state == "cancelled" -> stringResource(R.string.gateway_settings_cleanup_cancelled_already_removed_items)
        job.state == "failed" -> job.error ?: stringResource(R.string.gateway_settings_cleanup_failed)
        else -> job.state
    }
    Note(text, if (job.state == "failed" && !job.active) Tone.DANGER else Tone.PLAIN)
    Note(
        stringResource(
            R.string.gateway_settings_removed_protected_checked,
            number(job.removed ?: 0), bytes(job.removedBytesEstimate ?: 0), number(job.kept ?: 0), number(job.scanned ?: 0),
        ),
    )
    if (job.active) ActionButton(stringResource(R.string.gateway_settings_stop_cleanup), !busy && !stopping, danger = true, onClick = onCancel)
}

@Composable
internal fun cleanupTitle(target: String): String = when (StorageCleanupTarget.entries.firstOrNull { it.wire == target }) {
    StorageCleanupTarget.BACKUPS -> stringResource(R.string.gateway_settings_backups)
    StorageCleanupTarget.CONVERSATIONS -> stringResource(R.string.gateway_settings_chat_history)
    StorageCleanupTarget.BRAIN_TRANSCRIPTS -> stringResource(R.string.gateway_settings_brain_run_logs)
    null -> target
}
