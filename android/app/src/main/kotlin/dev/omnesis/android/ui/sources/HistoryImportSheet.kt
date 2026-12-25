// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.RemoveCircleOutline
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.client.HistoryImportEvent
import dev.omnesis.android.transport.dto.HistoryImportField
import dev.omnesis.android.transport.dto.HistoryImportSpec
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedMenu
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSheet
import dev.omnesis.android.ui.common.GroupedSheetBody
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.SheetConfirm
import java.text.NumberFormat

/** A source's one-time history import: its own form, then the import as it runs. */
@Composable
internal fun HistoryImportSheet(
    spec: HistoryImportSpec,
    device: String,
    phase: HistoryImportPhase,
    onStart: (Map<String, String>) -> Unit,
    onCancelImport: () -> Unit,
    onDismiss: () -> Unit,
) = GroupedSheet(onDismiss) { HistoryImportSheetBody(spec, device, phase, onStart, onCancelImport, onDismiss) }

@Composable
internal fun HistoryImportSheetBody(
    spec: HistoryImportSpec,
    /** The computer that runs the source, where the form's paths are. */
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
    val filling = phase == HistoryImportPhase.Form
    GroupedSheetBody(
        title = spec.label,
        detail = spec.description?.takeIf { filling && it.isNotBlank() },
        cancelTitle = stringResource(if (filling) R.string.source_admin_cancel else R.string.source_admin_close),
        onCancel = onClose,
        modifier = modifier,
        confirm = SheetConfirm(stringResource(R.string.source_admin_import_start), enabled = spec.isComplete(values)) {
            onStart(spec.submission(values))
        }.takeIf { filling },
    ) {
        when (phase) {
            HistoryImportPhase.Form -> {
                val fields = spec.visibleFields(values)
                val lastPath = fields.lastOrNull { it.type != "select" && it.type != "secret" }?.key
                fields.forEach { field ->
                    val note = stringResource(R.string.source_admin_import_path_note, device).takeIf { field.key == lastPath }
                    RowGroup(footer = listOfNotNull(field.help?.takeIf(String::isNotBlank), note).joinToString("\n").ifEmpty { null }) {
                        row { ImportField(field, values[field.key].orEmpty()) { values = values + (field.key to it) } }
                    }
                }
            }
            is HistoryImportPhase.Running -> {
                RowGroup(footer = stringResource(R.string.source_admin_import_runs_on, device)) { row { RunningImport(phase.progress) } }
                RowGroup {
                    action(text(R.string.source_admin_import_cancel), danger = true, running = phase.cancelling, onClick = onCancelImport)
                }
            }
            is HistoryImportPhase.Done -> Ended(
                stringResource(R.string.source_admin_import_complete),
                Icons.Outlined.CheckCircle,
                c.success,
                listOf(
                    stringResource(R.string.source_admin_import_imported, phase.imported),
                    stringResource(R.string.source_admin_import_merged, phase.merged),
                    stringResource(R.string.source_admin_import_skipped, phase.skipped),
                ).joinToString(" · "),
            )
            is HistoryImportPhase.Failed -> when (val reason = phase.reason) {
                HistoryImportPhase.Reason.Cancelled ->
                    Ended(stringResource(R.string.source_admin_import_cancelled), Icons.Outlined.RemoveCircleOutline, c.textSecondary)
                HistoryImportPhase.Reason.Unknown ->
                    Ended(stringResource(R.string.source_admin_import_unknown), Icons.Outlined.ErrorOutline, c.danger)
                is HistoryImportPhase.Reason.Said -> Ended(
                    reason.message?.takeIf(String::isNotBlank) ?: stringResource(R.string.source_admin_import_did_not_start),
                    Icons.Outlined.ErrorOutline,
                    c.danger,
                )
            }
        }
    }
}

@Composable
private fun Ended(text: String, icon: ImageVector, color: Color, caption: String? = null) = RowGroup {
    row(hasIcon = true) { GroupedRow(text, caption, icon, iconColor = color) }
}

@Composable
private fun RunningImport(progress: HistoryImportEvent.Progress?) = GroupedContent {
    val c = OmTheme.colors
    val processed = progress?.processed
    val total = progress?.total?.takeIf { it > 0 }
    Text(
        progress?.phase?.takeIf(String::isNotBlank)?.let { "$it…" } ?: stringResource(R.string.source_admin_import_starting),
        style = MaterialTheme.typography.bodyLarge,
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
    val numbers = NumberFormat.getIntegerInstance(LocalContext.current.resources.configuration.locales[0])
    Text(
        when {
            processed != null && total != null -> "${numbers.format(processed)} / ${numbers.format(total)}"
            processed != null -> stringResource(R.string.source_admin_import_processed, processed)
            else -> stringResource(R.string.source_admin_import_working)
        },
        style = MaterialTheme.typography.bodyMedium,
        color = c.textSecondary,
    )
    progress?.detail?.takeIf(String::isNotBlank)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
}

@Composable
private fun ImportField(field: HistoryImportField, value: String, onInput: (String) -> Unit) = GroupedContent {
    val label = if (field.required) field.label else "${field.label} ${stringResource(R.string.source_admin_import_optional)}"
    if (field.type == "select") {
        GroupedMenu(
            label,
            selected = field.options.firstOrNull { it.value == value }?.label ?: stringResource(R.string.source_admin_import_choose),
            choices = field.options.map { it.value to it.label.ifBlank { it.value } },
            onSelect = onInput,
        )
    } else {
        GroupedTextField(label, value, onInput, secret = field.type == "secret", keyboardType = KeyboardType.Uri)
    }
}
