// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.StorageCleanupTarget
import dev.omnesis.android.transport.dto.StorageSnapshot
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.transport.settings.StorageAdvice
import dev.omnesis.android.transport.settings.advice
import dev.omnesis.android.transport.settings.pending
import dev.omnesis.android.transport.settings.retentionDays
import dev.omnesis.android.transport.settings.sourceTotals
import dev.omnesis.android.transport.settings.storageLimitBytes
import dev.omnesis.android.transport.settings.storageLimitText
import dev.omnesis.android.transport.settings.visibleCleanups
import dev.omnesis.android.transport.settings.visibleTrims
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.ValueRow
import java.text.NumberFormat
import java.time.Instant
import javax.inject.Inject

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

/** The pages under Storage that are not one source's. */
private const val LIMIT_PAGE = "\u0000limit"
private const val DETAILS_PAGE = "\u0000details"
private const val CLEANUP_PAGE = "\u0000cleanup"

/** Where the rows of the storage page lead. */
internal data class StorageLinks(
    val source: (String) -> Unit = {},
    val limit: () -> Unit = {},
    val details: () -> Unit = {},
    val cleanUp: () -> Unit = {},
)

@Composable
internal fun StorageScreen(navigation: GatewaySettingsNavigation, vm: StorageViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    /** A source's id, or one of the other pages. */
    var page by rememberSaveable { mutableStateOf<String?>(null) }
    ReadWhileShown(pause = { vm.pause }) { vm.load() }
    BackHandler(page != null) { page = null }
    val actions = remember(vm) {
        StorageActions(vm::retry, vm::measure, vm::limit, vm::retention, vm::trim, vm::cleanUp, vm::cancelCleanup)
    }
    val links = remember {
        StorageLinks({ page = it }, { page = LIMIT_PAGE }, { page = DETAILS_PAGE }, { page = CLEANUP_PAGE })
    }
    val within = navigation.copy(onBack = { page = null })
    when (val open = page) {
        null -> StorageContent(state, vm.catalog, navigation, actions, links)
        LIMIT_PAGE -> StorageLimitContent(state, within, actions)
        DETAILS_PAGE -> StorageMeasurementContent(state, within, actions)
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
    links: StorageLinks = StorageLinks(),
) = GatewaySettingsPage(
    stringResource(R.string.gateway_settings_storage), "load storage", state, navigation.onBack, actions.retry, navigation.onOpenSettings,
) { value ->
    Used(value)
    Pressure(value.pressure)
    GroupedSection(
        footer = value.policy?.maxDiskUsedPercent?.let {
            stringResource(R.string.gateway_settings_storage_disk_pause, NumberFormat.getPercentInstance().format(it / 100))
        },
    ) {
        LinkRow(
            stringResource(R.string.gateway_settings_storage_limit),
            value = value.policy?.maxBytes?.let { bytes(it) } ?: stringResource(R.string.gateway_settings_storage_limit_none),
            onClick = links.limit,
        )
        val disks = value.pressure.volumes.orEmpty()
        disks.forEachIndexed { index, volume ->
            GroupedRow(
                if (disks.size > 1) stringResource(R.string.gateway_settings_numbered_disk, number(index + 1))
                else stringResource(R.string.gateway_settings_gateway_disk),
                stringResource(R.string.gateway_settings_storage_disk_free, bytes(volume.availableBytes), bytes(volume.totalBytes)),
            )
        }
    }
    Sources(value, catalog, links.source)
    GroupedSection {
        LinkRow(
            stringResource(R.string.gateway_settings_storage_details),
            stringResource(R.string.gateway_settings_storage_details_caption),
            onClick = links.details,
        )
    }
    GroupedSection(
        stringResource(R.string.gateway_settings_clean_up),
        stringResource(R.string.gateway_settings_this_is_a_one_off_cleanup_existing),
    ) {
        value.visibleCleanups().forEach { job -> CleanupJob(job, state.busy != null) { actions.cancelCleanup(job.id) } }
        LinkRow(stringResource(R.string.gateway_settings_clean_up_old_files), onClick = links.cleanUp)
    }
}

/** What Omnesis takes, large, and how much of the owner's limit that is. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Used(value: StorageSnapshot) {
    val c = OmTheme.colors
    val used = value.physical?.totalBytes ?: value.pressure.usageBytes
    val limit = value.policy?.maxBytes?.takeIf { it > 0 }
    val near = value.pressure.state != "normal"
    Column(Modifier.fillMaxWidth().padding(horizontal = OmSpacing.xs), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            Text(
                bytes(used),
                style = MaterialTheme.typography.headlineLarge,
                fontWeight = FontWeight.SemiBold,
                color = c.textPrimary,
                modifier = Modifier.alignByBaseline().semantics { heading() },
            )
            limit?.let {
                Text(
                    stringResource(R.string.gateway_settings_storage_of_limit, bytes(it)),
                    style = MaterialTheme.typography.bodyLarge,
                    color = c.textSecondary,
                    modifier = Modifier.alignByBaseline(),
                )
            }
        }
        if (limit != null && used != null) ShareBar(used.toFloat() / limit, if (near) c.warning else c.accent)
        if (value.pressure.state != "blocked") {
            Note(
                if (limit == null) stringResource(R.string.gateway_settings_storage_no_limit)
                else stringResource(R.string.gateway_settings_storage_pauses_at_limit),
            )
        }
    }
}

/** Why sync is paused, or about to be. */
@Composable
private fun Pressure(pressure: StorageSnapshot.Pressure) {
    if (pressure.state == "normal") return
    val blocked = pressure.state == "blocked"
    GroupedSection {
        GroupedContent {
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
            pressure.advice().forEach { Note(sentence(it)) }
        }
    }
}

@Composable
private fun sentence(advice: StorageAdvice): String = when (advice) {
    StorageAdvice.Limit -> stringResource(R.string.gateway_settings_storage_limit_advice)
    is StorageAdvice.FreeDisk -> advice.disk?.let {
        stringResource(R.string.gateway_settings_storage_numbered_disk_advice, bytes(advice.bytes), number(it))
    } ?: stringResource(R.string.gateway_settings_storage_disk_advice, bytes(advice.bytes))
    StorageAdvice.ResumesItself -> stringResource(R.string.gateway_settings_storage_resumes_itself)
    StorageAdvice.FreeSpaceOrRaiseLimit -> stringResource(R.string.gateway_settings_sync_and_other_work_that_uses_more)
}

@Composable
private fun Sources(value: StorageSnapshot, catalog: SourceCatalog, onSource: (String) -> Unit) {
    val totals = remember(value) { value.sourceTotals() }
    GroupedSection(stringResource(R.string.gateway_settings_by_source)) {
        if (totals.isEmpty()) NoteRow(stringResource(R.string.gateway_settings_no_source_documents_are_stored))
        totals.forEach { total ->
            val name = catalog.familyLabel(total.id)
            val account = total.id.substringAfter(':', "")
            // The account tells two sources of one kind apart, and says nothing when there is one.
            val shared = totals.count { catalog.familyLabel(it.id) == name } > 1
            val notes = listOfNotNull(
                account.takeIf { shared && it.isNotEmpty() },
                if (value.visibleTrims(total.id).any { it.active }) stringResource(R.string.gateway_settings_trimming) else null,
                value.retentionDays(total.id)?.let { stringResource(R.string.gateway_settings_keeps_days, number(it)) },
            )
            GroupedRow(
                name,
                notes.joinToString(" · ").ifEmpty { null },
                leading = { SourceIcon(catalog.iconModel(total.id), size = 22.dp) },
                value = bytes(total.bytes),
                opensPage = true,
            ) { onSource(total.id) }
        }
    }
}

/** The owner's own limit on what Omnesis may take. */
@Composable
internal fun StorageLimitContent(
    state: GatewaySettingsResource.State<StorageSnapshot>,
    navigation: GatewaySettingsNavigation,
    actions: StorageActions = StorageActions(),
    initialText: String? = null,
) {
    val saved = storageLimitText(state.value?.policy?.maxBytes)
    var text by remember(saved) { mutableStateOf(initialText ?: saved) }
    val limit = storageLimitBytes(text)
    val problem = text.isNotBlank() && limit == null
    GatewaySettingsPage(
        stringResource(R.string.gateway_settings_storage_limit), "load storage", state, navigation.onBack, actions.retry, navigation.onOpenSettings,
        actions = { SaveAction(enabled = state.busy == null && text != saved && !problem, saving = state.busy == "limit") { actions.limit(limit) } },
    ) {
        GroupedSection(
            footer = stringResource(R.string.gateway_settings_storage_pauses_at_limit) + " " + stringResource(R.string.gateway_settings_storage_limit_clear),
        ) {
            GroupedContent {
                val wrong = if (problem) stringResource(R.string.gateway_settings_enter_a_positive_storage_limit_or_clear) else null
                GroupedTextField(
                    stringResource(R.string.gateway_settings_storage_limit_gb),
                    text,
                    { text = it },
                    keyboardType = KeyboardType.Decimal,
                    problem = wrong,
                )
                wrong?.let { Note(it, Tone.DANGER) }
            }
        }
    }
}

/** What each part of the gateway's data takes, and what the sizes do and do not count. */
@Composable
internal fun StorageMeasurementContent(
    state: GatewaySettingsResource.State<StorageSnapshot>,
    navigation: GatewaySettingsNavigation,
    actions: StorageActions = StorageActions(),
) = GatewaySettingsPage(
    stringResource(R.string.gateway_settings_storage_details), "load storage", state, navigation.onBack, actions.retry, navigation.onOpenSettings,
) { value ->
    value.physical?.stores?.takeIf { it.isNotEmpty() }?.let { stores ->
        GroupedSection(stringResource(R.string.gateway_settings_on_disk)) { stores.forEach { ValueRow(it.label ?: it.id, bytes(it.bytes)) } }
    }
    GroupedSection(
        stringResource(R.string.gateway_settings_storage_measurement),
        stringResource(R.string.gateway_settings_storage_measurement_text),
    ) {
        val measuring = value.accounting?.refreshing == true
        ActionRow(
            stringResource(if (measuring) R.string.gateway_settings_measuring_storage else R.string.gateway_settings_measure_again),
            enabled = state.busy == null,
            busy = measuring,
            onClick = actions.measure,
        )
        value.accounting?.error?.let { NoteRow(it, Tone.DANGER) }
    }
}

/** One clean-up, running or just ended. */
@Composable
private fun CleanupJob(job: StorageSnapshot.CleanupJob, busy: Boolean, onCancel: () -> Unit) {
    val stopping = job.cancelRequested == true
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
    val counts = stringResource(
        R.string.gateway_settings_removed_protected_checked,
        number(job.removed ?: 0), bytes(job.removedBytesEstimate ?: 0), number(job.kept ?: 0), number(job.scanned ?: 0),
    )
    if (job.state == "failed" && !job.active) {
        GroupedContent {
            Text(cleanupTitle(job.target), style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary)
            Note(text, Tone.DANGER)
            Note(counts)
        }
    } else if (job.active) {
        WaitingRow(cleanupTitle(job.target), "$text\n$counts")
        ActionRow(stringResource(R.string.gateway_settings_stop_cleanup), enabled = !busy && !stopping, danger = true, onClick = onCancel)
    } else {
        GroupedRow(cleanupTitle(job.target), "$text\n$counts")
    }
}

@Composable
internal fun cleanupTitle(target: String): String = when (StorageCleanupTarget.entries.firstOrNull { it.wire == target }) {
    StorageCleanupTarget.BACKUPS -> stringResource(R.string.gateway_settings_backups)
    StorageCleanupTarget.CONVERSATIONS -> stringResource(R.string.gateway_settings_chat_history)
    StorageCleanupTarget.BRAIN_TRANSCRIPTS -> stringResource(R.string.gateway_settings_brain_run_logs)
    null -> target
}
