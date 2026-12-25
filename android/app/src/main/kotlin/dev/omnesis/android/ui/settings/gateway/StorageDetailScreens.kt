// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.StorageCleanupTarget
import dev.omnesis.android.transport.dto.StorageSnapshot
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.transport.settings.MAX_RETENTION_DAYS
import dev.omnesis.android.transport.settings.StorageSourceTotal
import dev.omnesis.android.transport.settings.cleanupTargets
import dev.omnesis.android.transport.settings.retentionDays
import dev.omnesis.android.transport.settings.sourceTotals
import dev.omnesis.android.transport.settings.storageInstant
import dev.omnesis.android.transport.settings.visibleTrims
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.ToggleRow
import dev.omnesis.android.ui.common.ValueRow
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** Cutoffs are days in UTC, which is how the gateway reads them. */
private fun today(): LocalDate = LocalDate.now(ZoneOffset.UTC)

private fun LocalDate.instant(): Instant = atStartOfDay(ZoneOffset.UTC).toInstant()

private fun LocalDate.text(): String = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).format(this)

/** One source's history, how long it is kept, and removing its older part. */
@Composable
internal fun StorageSourceContent(
    sourceId: String,
    state: GatewaySettingsResource.State<StorageSnapshot>,
    catalog: SourceCatalog,
    navigation: GatewaySettingsNavigation,
    actions: StorageActions = StorageActions(),
    initialCutoff: LocalDate = today().minusDays(365),
) {
    var before by remember { mutableStateOf(initialCutoff) }
    var trimming by remember { mutableStateOf(false) }
    var keeping by remember { mutableStateOf<Int?>(null) }
    GatewaySettingsPage(
        catalog.familyLabel(sourceId), "load storage", state, navigation.onBack, actions.retry, navigation.onOpenSettings,
    ) { value ->
        val total = remember(value) { value.sourceTotals().firstOrNull { it.id == sourceId } }
            ?: return@GatewaySettingsPage GroupedSection { NoteRow(stringResource(R.string.gateway_settings_no_source_documents_are_stored)) }
        val busy = state.busy != null
        val jobs = value.visibleTrims(sourceId)
        GroupedSection(footer = stringResource(R.string.gateway_settings_current_storage_grouped_by_source_date)) {
            total.id.substringAfter(':', "").takeIf { it.isNotEmpty() && it != "local" }?.let {
                ValueRow(stringResource(R.string.gateway_settings_account), it)
            }
            ValueRow(stringResource(R.string.gateway_settings_estimated_total), bytes(total.bytes))
            if (total.months.isEmpty()) NoteRow(stringResource(R.string.gateway_settings_no_dated_storage_to_plot))
            else GroupedContent { MonthChart(total.months, before) }
        }
        Retention(value.retentionDays(sourceId), busy, onClear = { actions.retention(sourceId, null) }, onReview = { keeping = it })
        GroupedSection(
            stringResource(R.string.gateway_settings_trim_stored_history),
            stringResource(R.string.gateway_settings_the_estimate_covers_complete_months),
        ) {
            CutoffRow(before) { before = it }
            ValueRow(stringResource(R.string.gateway_settings_estimated_size), bytes(total.estimateBefore(before.instant())))
            ActionRow(stringResource(R.string.gateway_settings_trim), enabled = !busy && jobs.none { it.active }, danger = true) { trimming = true }
            jobs.forEach { job ->
                val text = trimText(job)
                if (job.active || job.cleanupPending == true) WaitingRow(text)
                else NoteRow(text, if (job.state == "failed") Tone.DANGER else Tone.PLAIN)
            }
        }
    }
    keeping?.let { days ->
        Confirm(
            stringResource(R.string.gateway_settings_set_rolling_retention),
            stringResource(R.string.gateway_settings_omnesis_removes_documents_older_than, number(days)),
            stringResource(R.string.gateway_settings_save_rolling_retention),
            onDismiss = { keeping = null },
            onConfirm = { actions.retention(sourceId, days) },
        )
    }
    if (trimming) {
        Confirm(
            stringResource(R.string.gateway_settings_trim_stored_history),
            stringResource(R.string.gateway_settings_every_eligible_document_before_is, before.text()),
            stringResource(R.string.gateway_settings_trim),
            onDismiss = { trimming = false },
            onConfirm = { actions.trim(sourceId, before.instant()) },
        )
    }
}

@Composable
private fun trimText(job: StorageSnapshot.TrimJob): String = when (job.state) {
    "queued" -> stringResource(R.string.gateway_settings_waiting_to_start)
    "running" -> stringResource(R.string.gateway_settings_trimming_documents_removed, number(job.deleted ?: 0))
    "completed" -> stringResource(R.string.gateway_settings_trimmed_documents_removed, number(job.deleted ?: 0))
    "failed" -> job.error ?: stringResource(R.string.gateway_settings_the_trim_failed)
    else -> job.state
}

@Composable
private fun Retention(current: Int?, busy: Boolean, onClear: () -> Unit, onReview: (Int) -> Unit) {
    val saved = current?.toString().orEmpty()
    var days by remember(saved) { mutableStateOf(saved) }
    var problem by remember { mutableStateOf(false) }
    GroupedSection(
        stringResource(R.string.gateway_settings_rolling_retention),
        stringResource(R.string.gateway_settings_omnesis_will_automatically_remove_older),
    ) {
        GroupedContent {
            val wrong = if (problem) stringResource(R.string.gateway_settings_enter_a_number_of_days_from_1_to, number(MAX_RETENTION_DAYS)) else null
            GroupedTextField(
                stringResource(R.string.gateway_settings_days_to_keep),
                days,
                {
                    days = it
                    problem = false
                },
                placeholder = stringResource(R.string.gateway_settings_keep_all_dates),
                keyboardType = KeyboardType.Number,
                problem = wrong,
            )
            wrong?.let { Note(it, Tone.DANGER) }
        }
        ActionRow(stringResource(R.string.gateway_settings_save_rolling_retention), enabled = !busy && days != saved) {
            val count = days.trim().toIntOrNull()?.takeIf { it in 1..MAX_RETENTION_DAYS }
            problem = days.isNotBlank() && count == null
            if (count != null) onReview(count) else if (!problem) onClear()
        }
    }
}

/** One bar per month, oldest first, with the part a trim would remove in another colour. */
@Composable
private fun MonthChart(months: List<StorageSourceTotal.Month>, before: LocalDate) {
    val c = OmTheme.colors
    val bars = remember(months) { monthlyBars(months) }
    val largest = bars.maxOf { it.bytes }.coerceAtLeast(1)
    val cutoff = storageInstant(before.instant()).take(7)
    val label = stringResource(R.string.gateway_settings_storage_by_source_date)
    Row(
        Modifier.fillMaxWidth().height(140.dp).semantics { contentDescription = label },
        horizontalArrangement = Arrangement.spacedBy(if (bars.size > 60) 0.5.dp else 2.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        bars.forEach { bar ->
            Box(
                Modifier.weight(1f).fillMaxHeight((bar.bytes.toFloat() / largest).coerceIn(0f, 1f))
                    .clip(RoundedCornerShape(topStart = 2.dp, topEnd = 2.dp))
                    .background(if (bar.month < cutoff) c.warning else c.accent),
            )
        }
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        val format = remember { DateTimeFormatter.ofPattern("LLL yyyy") }
        Note(YearMonth.parse(bars.first().month).format(format))
        Note(stringResource(R.string.gateway_settings_up_to_a_month, bytes(largest)))
        if (bars.size > 1) Note(YearMonth.parse(bars.last().month).format(format))
    }
}

/** Months without documents are gaps in the chart, so the time axis stays even. */
internal fun monthlyBars(months: List<StorageSourceTotal.Month>): List<StorageSourceTotal.Month> {
    val byMonth = months.associateBy { it.month }
    val last = YearMonth.parse(months.last().month)
    // A stray date centuries ago must not squeeze the rest out of the chart.
    val first = maxOf(YearMonth.parse(months.first().month), last.minusMonths(MAX_BARS - 1))
    return generateSequence(first) { it.plusMonths(1) }.takeWhile { it <= last }
        .map { month -> byMonth[month.toString()] ?: StorageSourceTotal.Month(month.toString(), 0) }.toList()
}

private const val MAX_BARS = 180L

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CutoffRow(before: LocalDate, onChange: (LocalDate) -> Unit) {
    var choosing by remember { mutableStateOf(false) }
    LinkRow(stringResource(R.string.gateway_settings_remove_before_utc), value = before.text()) { choosing = true }
    if (!choosing) return
    val latest = today()
    val picker = rememberDatePickerState(
        initialSelectedDateMillis = before.instant().toEpochMilli(),
        selectableDates = object : SelectableDates {
            override fun isSelectableDate(utcTimeMillis: Long) = utcTimeMillis <= latest.instant().toEpochMilli()

            override fun isSelectableYear(year: Int) = year <= latest.year
        },
    )
    DatePickerDialog(
        onDismissRequest = { choosing = false },
        confirmButton = {
            TextButton(onClick = {
                choosing = false
                picker.selectedDateMillis?.let { onChange(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()) }
            }) { Text(stringResource(R.string.settings_done)) }
        },
        dismissButton = { TextButton(onClick = { choosing = false }) { Text(stringResource(R.string.settings_cancel)) } },
    ) { DatePicker(picker) }
}

/** Removes old backups, chats or Brain run logs once. */
@Composable
internal fun StorageCleanupContent(
    state: GatewaySettingsResource.State<StorageSnapshot>,
    navigation: GatewaySettingsNavigation,
    actions: StorageActions = StorageActions(),
    initialCutoff: LocalDate = today().minusDays(90),
    initialKeepNewest: Boolean = true,
) {
    var target by remember { mutableStateOf(StorageCleanupTarget.BACKUPS) }
    var before by remember { mutableStateOf(initialCutoff) }
    var keepNewest by remember { mutableStateOf(initialKeepNewest) }
    var confirming by remember { mutableStateOf(false) }
    val everyBackup = target == StorageCleanupTarget.BACKUPS && !keepNewest
    val noBackupLeft =
        stringResource(R.string.gateway_settings_this_can_remove_every_completed_backup)
    GatewaySettingsPage(stringResource(R.string.gateway_settings_clean_up), "load storage", state, navigation.onBack, actions.retry, navigation.onOpenSettings) { value ->
        val running = value.cleanupJobs.orEmpty().any { it.target == target.wire && it.active }
        GroupedSection(footer = explanation(target)) {
            ChoiceRow(
                stringResource(R.string.gateway_settings_what_to_remove), value.cleanupTargets(), target, name = { cleanupTitle(it.wire) }, onSelect = { target = it },
            )
            CutoffRow(before) { before = it }
            if (target == StorageCleanupTarget.BACKUPS) {
                ToggleRow(stringResource(R.string.gateway_settings_keep_the_newest_completed_backup), keepNewest) { keepNewest = it }
                if (everyBackup) NoteRow(noBackupLeft, Tone.DANGER)
            }
        }
        GroupedSection {
            ActionRow(stringResource(R.string.gateway_settings_clean_up), enabled = state.busy == null && !running, danger = true) { confirming = true }
            if (running) NoteRow(stringResource(R.string.gateway_settings_a_cleanup_is_already_active_for_this))
        }
    }
    if (confirming) {
        Confirm(
            stringResource(R.string.gateway_settings_remove_everything_before, cleanupTitle(target.wire), before.text()),
            if (everyBackup) noBackupLeft else stringResource(R.string.gateway_settings_deletion_is_permanent_removed_file),
            stringResource(R.string.gateway_settings_remove_permanently),
            onDismiss = { confirming = false },
            onConfirm = { actions.cleanUp(target, before.instant(), keepNewest, navigation.onBack) },
        )
    }
}

@Composable
private fun explanation(target: StorageCleanupTarget): String = when (target) {
    StorageCleanupTarget.BACKUPS ->
        stringResource(R.string.gateway_settings_remove_completed_backups_before_the)
    StorageCleanupTarget.CONVERSATIONS ->
        stringResource(R.string.gateway_settings_remove_chat_history_whose_last_activity)
    StorageCleanupTarget.BRAIN_TRANSCRIPTS ->
        stringResource(R.string.gateway_settings_remove_saved_logs_for_brain_runs_that)
}
