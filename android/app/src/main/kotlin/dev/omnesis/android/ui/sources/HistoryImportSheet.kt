// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.client.HistoryImportEvent
import dev.omnesis.android.transport.dto.HistoryImportField
import dev.omnesis.android.transport.dto.HistoryImportSpec

/** A source's one-time history import: its own form, then the import as it runs. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HistoryImportSheet(
    spec: HistoryImportSpec,
    device: String,
    phase: HistoryImportPhase,
    onStart: (Map<String, String>) -> Unit,
    onCancelImport: () -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = OmTheme.colors.bgPrimary,
    ) {
        HistoryImportSheetBody(spec, device, phase, onStart, onCancelImport, onDismiss)
    }
}

@Composable
internal fun HistoryImportSheetBody(
    spec: HistoryImportSpec,
    device: String,
    phase: HistoryImportPhase,
    onStart: (Map<String, String>) -> Unit,
    onCancelImport: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    initialValues: Map<String, String> = emptyMap(),
) {
    val c = OmTheme.colors
    var values by rememberSaveable { mutableStateOf(initialValues) }
    Column(
        modifier
            .fillMaxWidth()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OmSpacing.lg)
            .padding(bottom = OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Text(spec.label, style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
        spec.description?.takeIf(String::isNotBlank)?.let { Note(it) }
        when (phase) {
            HistoryImportPhase.Form -> {
                spec.visibleFields(values).forEach { field ->
                    ImportField(field, values[field.key].orEmpty()) { values = values + (field.key to it) }
                }
                Note(stringResource(R.string.source_admin_import_path_note, device))
                SheetActions(
                    confirm = stringResource(R.string.source_admin_import_start),
                    destructive = false,
                    enabled = spec.isComplete(values),
                    onConfirm = { onStart(spec.submission(values)) },
                    onCancel = onClose,
                )
            }
            is HistoryImportPhase.Running -> {
                RunningImport(phase.progress)
                Note(stringResource(R.string.source_admin_import_runs_on, device))
                CloseRow {
                    TextButton(onClick = onCancelImport, enabled = !phase.cancelling) {
                        Text(stringResource(R.string.source_admin_import_cancel), color = if (phase.cancelling) c.textMuted else c.danger)
                    }
                }
            }
            is HistoryImportPhase.Done -> {
                Text(stringResource(R.string.source_admin_import_complete), fontSize = 15.sp, color = c.success)
                Text(
                    listOf(
                        stringResource(R.string.source_admin_import_imported, phase.imported),
                        stringResource(R.string.source_admin_import_merged, phase.merged),
                        stringResource(R.string.source_admin_import_skipped, phase.skipped),
                    ).joinToString(" · "),
                    fontSize = 14.sp,
                    color = c.textPrimary,
                )
                CloseButton(onClose)
            }
            is HistoryImportPhase.Failed -> {
                Text(
                    when (val reason = phase.reason) {
                        HistoryImportPhase.Reason.Cancelled -> stringResource(R.string.source_admin_import_cancelled)
                        HistoryImportPhase.Reason.Unknown -> stringResource(R.string.source_admin_import_unknown)
                        is HistoryImportPhase.Reason.Said ->
                            reason.message?.takeIf(String::isNotBlank) ?: stringResource(R.string.source_admin_import_did_not_start)
                    },
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                    color = if (phase.reason == HistoryImportPhase.Reason.Cancelled) c.textPrimary else c.danger,
                )
                CloseButton(onClose)
            }
        }
    }
}

@Composable
private fun RunningImport(progress: HistoryImportEvent.Progress?) {
    val c = OmTheme.colors
    val processed = progress?.processed
    val total = progress?.total?.takeIf { it > 0 }
    Text(
        progress?.phase?.takeIf(String::isNotBlank)?.let { "$it…" } ?: stringResource(R.string.source_admin_import_starting),
        fontSize = 15.sp,
        color = c.textPrimary,
    )
    val label = stringResource(R.string.source_admin_import_progress)
    val bar = Modifier.fillMaxWidth().semantics { contentDescription = label }
    when {
        processed != null && total != null -> LinearProgressIndicator(
            progress = { (processed.toFloat() / total).coerceIn(0f, 1f) },
            modifier = bar,
            color = c.accent,
            trackColor = c.border,
        )
        // An endless animation never settles in a still render.
        LocalInspectionMode.current ->
            LinearProgressIndicator(progress = { 0.3f }, modifier = bar, color = c.accent, trackColor = c.border)
        else -> LinearProgressIndicator(modifier = bar, color = c.accent, trackColor = c.border)
    }
    Text(
        when {
            processed != null && total != null -> "$processed / $total"
            processed != null -> stringResource(R.string.source_admin_import_processed, processed)
            else -> stringResource(R.string.source_admin_import_working)
        },
        fontSize = 13.sp,
        color = c.textSecondary,
    )
    progress?.detail?.takeIf(String::isNotBlank)?.let { Note(it) }
}

@Composable
private fun ImportField(field: HistoryImportField, value: String, onInput: (String) -> Unit) {
    val c = OmTheme.colors
    val label = if (field.required) field.label else "${field.label} ${stringResource(R.string.source_admin_import_optional)}"
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        if (field.type == "select") {
            Text(label, fontSize = 14.sp, color = c.textPrimary)
            ChoiceDropdown(
                selected = field.options.firstOrNull { it.value == value }?.label ?: stringResource(R.string.source_admin_import_choose),
                choices = field.options.map { it.value to it.label.ifBlank { it.value } },
                enabled = true,
                onSelect = onInput,
            )
        } else {
            val secret = field.type == "secret"
            OutlinedTextField(
                value = value,
                onValueChange = onInput,
                label = { Text(label) },
                singleLine = true,
                visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(
                    keyboardType = if (secret) KeyboardType.Password else KeyboardType.Uri,
                    autoCorrectEnabled = false,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        field.help?.takeIf(String::isNotBlank)?.let { Note(it) }
    }
}

@Composable
private fun Note(text: String) {
    Text(text, fontSize = 13.sp, lineHeight = 18.sp, color = OmTheme.colors.textSecondary)
}

@Composable
private fun CloseButton(onClose: () -> Unit) = CloseRow {
    TextButton(onClick = onClose) { Text(stringResource(R.string.source_admin_close), color = OmTheme.colors.accent) }
}

@Composable
private fun CloseRow(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) { content() }
}
